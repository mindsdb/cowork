import { describe, expect, it, vi } from 'vitest';
import {
  NOT_ON_THIS_COMPUTER,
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

describe('runComputerAction', () => {
  it('answers an unknown action or bad arguments in words', async () => {
    await expect(runComputerAction('format_disk', {}, deps())).resolves.toBe('There is no action called format_disk.');
    // Starting a call goes through operate_computer now (computer-nav.ts).
    await expect(runComputerAction('call_contact', { name: 'A', confirmed: true }, deps())).resolves.toBe('There is no action called call_contact.');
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
