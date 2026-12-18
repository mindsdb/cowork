import { describe, expect, it, vi } from 'vitest';
import {
  ACCESSIBILITY_SETTINGS,
  ASK_FIRST,
  NOT_ON_THIS_COMPUTER,
  ZOOM_CALL_SCRIPT,
  callContact,
  matchApp,
  normalizeAppName,
  openApp,
  registerComputerActions,
  runComputerAction,
  type ComputerDeps,
  type InstalledApp,
} from './computer-actions';
import { IPC } from '../shared/ipc-channels';

const FOLDERS: Record<string, string[]> = {
  '/Applications': ['zoom.us.app', 'Slack.app', 'Microsoft Teams.app', 'Visual Studio Code.app', 'Google Chrome.app', 'Notes.txt'],
  '/Applications/Utilities': [],
  '/Users/me/Applications': ['Linear.app'],
  '/System/Applications': ['Calendar.app', 'Notes.app', 'FaceTime.app', 'Calculator.app'],
  '/System/Applications/Utilities': ['Terminal.app'],
};

function deps(overrides: Partial<ComputerDeps> = {}): ComputerDeps & { execFile: ReturnType<typeof vi.fn> } {
  return {
    platform: 'darwin',
    home: '/Users/me',
    listDir: async (dir) => FOLDERS[dir] ?? [],
    execFile: vi.fn(async () => ({ stdout: '', stderr: '' })),
    isTrusted: () => true,
    appName: 'MindsHub Cowork',
    dryRun: true,
    ...overrides,
  } as ComputerDeps & { execFile: ReturnType<typeof vi.fn> };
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

  it('finds apps in ~/Applications and /System/Applications', async () => {
    const d = deps();
    await expect(openApp('linear', d)).resolves.toBe('Opened Linear.');
    await expect(openApp('terminal', d)).resolves.toBe('Opened Terminal.');
    expect(d.execFile).toHaveBeenLastCalledWith('open', ['-a', '/System/Applications/Utilities/Terminal.app'], expect.any(Object));
  });

  it('never passes what was said to open when no app matches', async () => {
    const d = deps();
    await expect(openApp('rm -rf ~; Photoshop', d)).resolves.toBe("There's no app called rm -rf ~; Photoshop.");
    expect(d.execFile).not.toHaveBeenCalled();
  });

  it('says when it did not open', async () => {
    const d = deps({ execFile: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(openApp('slack', d)).resolves.toBe("Slack didn't open.");
  });

  it('only works on a Mac', async () => {
    const d = deps({ platform: 'win32' });
    await expect(openApp('slack', d)).resolves.toBe(NOT_ON_THIS_COMPUTER);
    expect(d.execFile).not.toHaveBeenCalled();
  });
});

describe('callContact', () => {
  it('refuses until the person said yes', async () => {
    const d = deps();
    await expect(callContact({ app: 'zoom', name: 'Alejandro' }, d)).resolves.toBe(ASK_FIRST);
    await expect(callContact({ app: 'zoom', name: 'Alejandro', confirmed: 'true' }, d)).resolves.toBe(ASK_FIRST);
    expect(d.execFile).not.toHaveBeenCalled();
  });

  it('passes the name to the script as an argument, never inside it', async () => {
    const d = deps({ execFile: vi.fn(async () => ({ stdout: 'dry-run\n', stderr: '' })) });
    const name = 'Alejandro" & do shell script "touch /tmp/x';
    const said = await callContact({ app: 'zoom', name, confirmed: true }, d);
    expect(said).toMatch(/^Dry run: found .* and stopped before starting the call\.$/);
    expect(d.execFile).toHaveBeenCalledWith('osascript', ['-e', ZOOM_CALL_SCRIPT, name, '1'], expect.any(Object));
    expect(ZOOM_CALL_SCRIPT).not.toContain('Alejandro');
  });

  it('starts the call when not a dry run', async () => {
    const d = deps({ dryRun: false, execFile: vi.fn(async () => ({ stdout: 'found', stderr: '' })) });
    await expect(callContact({ app: 'zoom', name: 'Alejandro', confirmed: true }, d)).resolves.toBe('Calling Alejandro on Zoom.');
    expect(d.execFile.mock.calls[0][1][3]).toBe('0');
  });

  it('without Accessibility, says how to grant it and opens the settings page', async () => {
    const d = deps({ isTrusted: () => false });
    const said = await callContact({ app: 'zoom', name: 'Alejandro', confirmed: true }, d);
    expect(said).toContain('Privacy & Security, then Accessibility, turn on MindsHub Cowork');
    expect(d.execFile).toHaveBeenCalledWith('open', [ACCESSIBILITY_SETTINGS], expect.any(Object));
    expect(d.execFile).not.toHaveBeenCalledWith('osascript', expect.anything(), expect.anything());
  });

  it('reads a refusal of assistive access from osascript the same way', async () => {
    const d = deps({ execFile: vi.fn(async () => { throw Object.assign(new Error('x'), { stderr: 'osascript is not allowed assistive access. (-1728)' }); }) });
    await expect(callContact({ app: 'zoom', name: 'Alejandro', confirmed: true }, d)).resolves.toContain('Accessibility');
  });

  it.each([
    ['no-window', 'not signed in'],
    ['no-button', "couldn't find its call button"],
    ['???', "couldn't use Zoom"],
  ])('explains %j', async (stdout, words) => {
    const d = deps({ execFile: vi.fn(async () => ({ stdout, stderr: '' })) });
    await expect(callContact({ app: 'zoom', name: 'Alejandro', confirmed: true }, d)).resolves.toContain(words);
  });

  it('only knows Zoom, and needs it installed', async () => {
    await expect(callContact({ app: 'facetime', name: 'A', confirmed: true }, deps())).resolves.toContain('only start calls in Zoom');
    const noZoom = deps({ listDir: async () => ['Slack.app'] });
    await expect(callContact({ app: 'zoom', name: 'A', confirmed: true }, noZoom)).resolves.toBe("Zoom isn't installed on this computer.");
  });

  it('only works on a Mac', async () => {
    await expect(callContact({ app: 'zoom', name: 'A', confirmed: true }, deps({ platform: 'linux' }))).resolves.toBe(NOT_ON_THIS_COMPUTER);
  });
});

describe('runComputerAction', () => {
  it('answers an unknown action or bad arguments in words', async () => {
    await expect(runComputerAction('format_disk', {}, deps())).resolves.toBe('There is no action called format_disk.');
    await expect(runComputerAction('open_app', null, deps())).resolves.toBe('Which app? Ask the person for its name.');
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
