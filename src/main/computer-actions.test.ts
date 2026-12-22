import { describe, expect, it, vi } from 'vitest';
import {
  namesSameApp,
  APP_CATALOG_MS,
  NOT_ON_THIS_COMPUTER,
  appNames,
  createAppCatalog,
  resolveApp,
  isOwnApp,
  matchApp,
  normalizeAppName,
  openApp,
  registerComputerActions,
  runComputerAction,
  type ComputerDeps,
  type InstalledApp,
} from './computer-actions';
import { IPC } from '../shared/ipc-channels';
import { darwinPlatform, parseBundleIds } from './computer-platform-darwin';
import type { ExecFile } from './computer-platform';

const FOLDERS: Record<string, string[]> = {
  '/Applications': ['zoom.us.app', 'Slack.app', 'Microsoft Teams.app', 'Visual Studio Code.app', 'Google Chrome.app', 'Notes.txt'],
  '/Applications/Utilities': [],
  '/Users/me/Applications': ['Linear.app'],
  '/System/Applications': ['Calendar.app', 'Notes.app', 'FaceTime.app', 'Calculator.app'],
  '/System/Applications/Utilities': ['Terminal.app'],
};

type DepsOverrides = Partial<ComputerDeps> & { execFile?: ReturnType<typeof vi.fn>; listDir?: (dir: string) => Promise<string[]> };

/* A Mac's pieces (computer-platform-darwin.ts) over fake folders and a fake execFile. */
function deps(overrides: DepsOverrides = {}): ComputerDeps & { execFile: ReturnType<typeof vi.fn>; listDir: (dir: string) => Promise<string[]> } {
  const { execFile = vi.fn(async () => ({ stdout: '', stderr: '' })), listDir = async (dir: string) => FOLDERS[dir] ?? [], ...rest } = overrides;
  return {
    platform: darwinPlatform({ home: '/Users/me', listDir, execFile: execFile as unknown as ExecFile }),
    execFile,
    listDir,
    ...rest,
  };
}

const apps = (names: string[]): InstalledApp[] => names.map((name) => ({ name, path: `/Applications/${name}.app` }));

describe('normalizeAppName', () => {
  it.each([
    ['Zoom', 'zoom'],
    ['zoom.us.app', 'zoom us'],
    ['the Slack app', 'slack'],
    ['  Microsoft   Teams ', 'microsoft teams'],
  ])('%j -> %j', (given, expected) => {
    expect(normalizeAppName(given)).toBe(expected);
  });
});

describe('matchApp', () => {
  const installed = apps(['zoom.us', 'Slack', 'Microsoft Teams', 'Visual Studio Code', 'Calendar', 'Notes', 'Google Chrome', 'Google Docs']);
  it.each([
    ['Zoom', 'zoom.us'],
    ['zoom.us', 'zoom.us'],
    ['slack', 'Slack'],
    ['Slack.app', 'Slack'],
    ['teams', 'Microsoft Teams'],
    ['visual studio', 'Visual Studio Code'],
    ['calendar', 'Calendar'],
    ['chrome', 'Google Chrome'],
    ['slak', 'Slack'],
    ['calender', 'Calendar'],
  ])('%j opens %j', (asked, name) => {
    expect(matchApp(asked, installed)).toEqual({ app: expect.objectContaining({ name }) });
  });

  it('asks which one when the closest matches tie', () => {
    const match = matchApp('google', installed);
    expect('ambiguous' in match && match.ambiguous.map((a) => a.name)).toEqual(['Google Chrome', 'Google Docs']);
  });

  it.each(['', 'photoshop', 'z', 'note pad'])('finds nothing for %j', (asked) => {
    expect(matchApp(asked, installed)).toEqual({ none: true });
  });
});

describe('openApp', () => {
  it('opens the installed bundle by its path, with execFile and no shell', async () => {
    const d = deps();
    await expect(openApp('Zoom', d)).resolves.toBe('Opened Zoom.');
    expect(d.execFile).toHaveBeenCalledWith('open', ['-a', '/Applications/zoom.us.app'], expect.any(Object));
  });

  it('notes where the person is before an app opens over it, and still opens when that fails (go back, ENG-5770 overnight)', async () => {
    const order: string[] = [];
    const d = deps({ beforeOpen: async () => { order.push('noted'); }, execFile: vi.fn(async () => { order.push('opened'); return { stdout: '', stderr: '' }; }) });
    await expect(openApp('Zoom', d)).resolves.toBe('Opened Zoom.');
    // The last execFile is the open (the ones before it read the installed apps).
    expect(order.slice(-2)).toEqual(['noted', 'opened']);
    const failing = deps({ beforeOpen: () => { throw new Error('no helper'); } });
    await expect(openApp('Zoom', failing)).resolves.toBe('Opened Zoom.');
  });

  it('finds apps in ~/Applications and /System/Applications', async () => {
    const d = deps();
    await expect(openApp('linear', d)).resolves.toBe('Opened Linear.');
    await expect(openApp('terminal', d)).resolves.toBe('Opened Terminal.');
    expect(d.execFile).toHaveBeenLastCalledWith('open', ['-a', '/System/Applications/Utilities/Terminal.app'], expect.any(Object));
  });

  it('never passes what was said to open when no app matches', async () => {
    const d = deps();
    await expect(openApp('rm -rf ~; Photoshop', d)).resolves.toBe("I couldn't find an app called rm -rf ~; Photoshop on this Mac.");
    expect(d.execFile).not.toHaveBeenCalledWith('open', expect.anything(), expect.anything());
  });

  it('says when it did not open', async () => {
    const d = deps({ execFile: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(openApp('slack', d)).resolves.toBe("Slack didn't open.");
  });

  it('only works where the OS has its pieces (a Mac, a PC)', async () => {
    const d = deps({ platform: null });
    await expect(openApp('slack', d)).resolves.toBe(NOT_ON_THIS_COMPUTER);
    expect(d.execFile).not.toHaveBeenCalled();
  });
});

describe('runComputerAction', () => {
  it('answers an unknown action or bad arguments in words', async () => {
    await expect(runComputerAction('format_disk', {}, deps())).resolves.toBe('There is no action called format_disk.');
    // Starting a call goes through operate_computer now (computer-nav.ts).
    await expect(runComputerAction('call_contact', { name: 'A', confirmed: true }, deps())).resolves.toBe('There is no action called call_contact.');
    await expect(runComputerAction('open_app', null, deps())).resolves.toBe('Which app? Ask the person for its name.');
  });
});

describe('this app itself', () => {
  it.each(['Cowork', 'MindsHub Cowork', 'mindshub', 'Anton', 'the app', 'Cowork.app'])('%j is this app', (name) => {
    expect(isOwnApp(name)).toBe(true);
  });
  it('knows the running app by its own names, Electron in a dev run', () => {
    expect(isOwnApp('Electron')).toBe(false);
    expect(isOwnApp('Electron', ['Electron'])).toBe(true);
    expect(isOwnApp('Acme Desk', ['Acme Desk'])).toBe(true);
    expect(isOwnApp('Slack', ['Electron'])).toBe(false);
  });

  it('open_app with its name shows and focuses its own window, never `open -a` or the helper', async () => {
    const showApp = vi.fn();
    const d = deps({ showApp, appName: 'MindsHub Cowork', ownNames: ['Electron'] });
    await expect(openApp('Cowork', d)).resolves.toBe('MindsHub Cowork is in front.');
    await expect(openApp('Electron', d)).resolves.toBe('MindsHub Cowork is in front.');
    expect(showApp).toHaveBeenCalledTimes(2);
    expect(d.execFile).not.toHaveBeenCalled();
  });

  it('show_cowork brings its window to the front, and says so when it cannot', async () => {
    const showApp = vi.fn();
    await expect(runComputerAction('show_cowork', {}, deps({ showApp, appName: 'MindsHub Cowork' }))).resolves.toBe('MindsHub Cowork is in front.');
    expect(showApp).toHaveBeenCalled();
    await expect(runComputerAction('show_cowork', {}, deps())).resolves.toBe(NOT_ON_THIS_COMPUTER);
    await expect(runComputerAction('show_cowork', {}, deps({ showApp: () => { throw new Error('gone'); } }))).resolves.toBe("Cowork didn't come to the front.");
  });
});

describe('registerComputerActions', () => {
  function setup() {
    let handler: ((event: unknown, ...args: unknown[]) => Promise<string>) | null = null;
    const ipc = { handle: vi.fn((channel: string, fn: typeof handler) => { expect(channel).toBe(IPC.COMPUTER_ACTION); handler = fn; }) };
    const mainFrame = { id: 'main' };
    const win = { isDestroyed: () => false, webContents: { mainFrame } };
    const d = deps();
    registerComputerActions(ipc as never, () => win as never, () => d);
    return { call: (frame: unknown, ...args: unknown[]) => handler!({ senderFrame: frame }, ...args), mainFrame, d };
  }

  it("runs for the app's main frame", async () => {
    const { call, mainFrame, d } = setup();
    await expect(call(mainFrame, 'open_app', { name: 'slack' })).resolves.toBe('Opened Slack.');
    expect(d.execFile).toHaveBeenCalledWith('open', ['-a', '/Applications/Slack.app'], expect.any(Object));
  });

  it('refuses any other frame', async () => {
    const { call, d } = setup();
    await expect(call({ id: 'preview' }, 'open_app', { name: 'slack' })).rejects.toThrow('refused');
    await expect(call(null, 'open_app', { name: 'slack' })).rejects.toThrow('refused');
    expect(d.execFile).not.toHaveBeenCalled();
  });
});

describe('the installed apps (a cached catalog)', () => {
  const MDFIND = [
    '/Applications/zoom.us.app   kMDItemCFBundleIdentifier = us.zoom.xos',
    '/System/Applications/Calendar.app   kMDItemCFBundleIdentifier = "com.apple.iCal"',
    '/Applications/Xcode.app/Contents/Applications/Simulator.app   kMDItemCFBundleIdentifier = com.apple.iphonesimulator',
    '/Applications/Odd.app   kMDItemCFBundleIdentifier = (null)',
  ].join('\n');

  it('reads bundle ids from Spotlight', () => {
    const ids = parseBundleIds(MDFIND);
    expect(ids.get('/Applications/zoom.us.app')).toBe('us.zoom.xos');
    expect(ids.get('/System/Applications/Calendar.app')).toBe('com.apple.iCal');
    expect(ids.has('/Applications/Odd.app')).toBe(false);
  });

  it('lists the app folders and Finder with bundle ids, reads once, and again after 10 minutes', async () => {
    let t = 0;
    const listDir = vi.fn(async (dir: string) => FOLDERS[dir] ?? []);
    const d = deps({ listDir, execFile: vi.fn(async () => ({ stdout: MDFIND, stderr: '' })) });
    const catalog = createAppCatalog(d.platform, () => t);
    const list = await catalog.list();
    expect(d.execFile).toHaveBeenCalledWith('mdfind', ['-attr', 'kMDItemCFBundleIdentifier', expect.any(String)], { timeout: 3_000 });
    expect(list.find((a) => a.name === 'zoom.us')).toMatchObject({ bundle: 'us.zoom.xos' });
    expect(list.find((a) => a.name === 'Finder')).toMatchObject({ bundle: 'com.apple.finder' });
    expect(list.some((a) => a.name === 'Simulator')).toBe(false);
    const reads = listDir.mock.calls.length;
    await catalog.list();
    expect(listDir.mock.calls.length).toBe(reads);
    t += APP_CATALOG_MS + 1;
    await catalog.list();
    expect(listDir.mock.calls.length).toBeGreaterThan(reads);
  });

  it('still lists names when Spotlight fails, and nothing without an OS platform', async () => {
    const list = await createAppCatalog(deps({ execFile: vi.fn(async () => { throw new Error('timeout'); }) }).platform).list();
    expect(list.find((a) => a.name === 'Slack')).toEqual({ name: 'Slack', path: '/Applications/Slack.app' });
    expect(await createAppCatalog(null).list()).toEqual([]);
  });

  it('names apps as people say them, for the operator', () => {
    expect(appNames(apps(['zoom.us', 'Clock', 'Notes']))).toEqual(['Clock', 'Notes', 'Zoom']);
  });

  it("resolves the server's or the person's name to one app with its bundle id; none or several otherwise", () => {
    const installed = [
      { name: 'Clock', path: '/System/Applications/Clock.app', bundle: 'com.apple.clock' },
      { name: 'zoom.us', path: '/Applications/zoom.us.app', bundle: 'us.zoom.xos' },
      { name: 'Google Chrome', path: '/Applications/Google Chrome.app' },
      { name: 'Google Docs', path: '/Applications/Google Docs.app' },
    ];
    expect(resolveApp('clock', installed)).toEqual({ app: { name: 'Clock', bundle: 'com.apple.clock' } });
    expect(resolveApp('Zoom', installed)).toEqual({ app: { name: 'Zoom', bundle: 'us.zoom.xos' } });
    expect(resolveApp('ZOOM.US', installed)).toEqual({ app: { name: 'Zoom', bundle: 'us.zoom.xos' } });
    expect(resolveApp('Alarms', installed)).toEqual({ none: true });
    expect(resolveApp('google', installed)).toEqual({ ambiguous: ['Google Chrome', 'Google Docs'] });
  });

  it('open_app reads the catalog, not the folders, when it has one', async () => {
    const listDir = vi.fn(async () => []);
    const catalog = { list: vi.fn(async () => [{ name: 'Clock', path: '/System/Applications/Clock.app' }]) };
    const d = deps({ listDir, catalog });
    await expect(openApp('clock', d)).resolves.toBe('Opened Clock.');
    expect(d.execFile).toHaveBeenCalledWith('open', ['-a', '/System/Applications/Clock.app'], { timeout: 15_000 });
    expect(listDir).not.toHaveBeenCalled();
    await expect(openApp('alarm clock radio', d)).resolves.toBe("I couldn't find an app called alarm clock radio on this Mac.");
  });
});

describe('namesSameApp: is the app the helper read the one asked for?', () => {
  it.each([
    ['Word', 'Microsoft Word', 'winword.exe', true],
    ['winword.exe', 'Microsoft Word', 'winword.exe', true],
    ['zoom.us', 'zoom.us', 'us.zoom.xos', true],
    ['us.zoom.xos', 'zoom.us', 'us.zoom.xos', true],
    ['Teams', 'Microsoft Teams', '', true],
    ['', 'Notepad', 'notepad.exe', true],
    ['Word', 'Notepad', 'notepad.exe', false],
    // Never by a prefix or a slip in hearing: an app that isn't running reads as the front one.
    ['Note', 'Notepad', 'notepad.exe', false],
    ['Maps', 'Mail', 'com.apple.mail', false],
  ])('%s against %s (%s): %s', (asked, app, bundle, same) => {
    expect(namesSameApp(asked, app, bundle)).toBe(same);
  });

  it("tries without a vendor word only when the OS asks for it (Windows), so a Mac's matching is as it was", () => {
    const apps = [{ name: 'Word', path: 'w' }];
    expect(matchApp('Microsoft Word', apps)).toEqual({ none: true });
    expect(matchApp('Microsoft Word', apps, { dropVendor: true })).toEqual({ app: apps[0] });
    expect(matchApp('Microsoft', [{ name: 'Edge', path: 'e' }], { dropVendor: true })).toEqual({ none: true });
  });
});
