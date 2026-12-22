import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { computerOsOf, computerPlatform, platformHelperBinaryPath, type ExecFile } from './computer-platform';
import { darwinPlatform } from './computer-platform-darwin';
import { readFileSync } from 'fs';
import { matchApp, openApp } from './computer-actions';
import {
  isAppId,
  launchStartApp,
  parseStartApps,
  START_APPS_COMMAND,
  win32HelperBinaryPath,
  taskbarDarkFrom,
  PERSONALIZE_KEY,
  win32Platform,
  WINDOWS_APP_MATCH,
  windowsKeys,
  windowsRefusesChord,
} from './computer-platform-win32';
import { isRefusedChord, talkShortcutChoices, isTalkShortcut, TALK_SHORTCUT_CHOICES } from '../shared/computer-contract';

describe('computerPlatform: one implementation per OS with a helper', () => {
  it('has a Mac and a PC, and nothing elsewhere', () => {
    expect(computerOsOf('darwin')).toBe('darwin');
    expect(computerOsOf('win32')).toBe('win32');
    expect(computerOsOf('linux')).toBeNull();
    expect(computerPlatform('darwin')?.os).toBe('darwin');
    expect(computerPlatform('win32')?.os).toBe('win32');
    expect(computerPlatform('linux')).toBeNull();
    expect(platformHelperBinaryPath('linux', { packaged: true, resourcesPath: '/r', appPath: '/a', exists: () => true })).toBeNull();
  });

  it('a Mac keeps its keys, shortcut, permissions and System Settings panes', () => {
    const mac = darwinPlatform({});
    expect(mac.noun).toBe('Mac');
    expect(mac.defaultTalkShortcut).toBe('ctrl+space');
    expect(mac.talkShortcutChoices).toEqual(TALK_SHORTCUT_CHOICES);
    expect(mac.asks).toEqual(['screen', 'accessibility', 'microphone']);
    expect(mac.privacyPaneUrl('accessibility')).toMatch(/^x-apple\.systempreferences:.*Privacy_Accessibility$/);
    expect(mac.mapKeys(['cmd', 'shift', 't'])).toEqual(['cmd', 'shift', 't']);
    expect(mac.refusesChord(['ctrl', 'shift', 'escape'])).toBe(false);
    expect(mac.templateTrayIcons).toBe(true);
    expect(mac.toHelperRect({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(mac.fromHelperPoint({ x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
  });

  it('a PC asks only for the microphone, in Windows Settings, and talks on Ctrl+Alt+Space', () => {
    const pc = win32Platform({});
    expect(pc.noun).toBe('PC');
    expect(pc.defaultTalkShortcut).toBe('ctrl+alt+space');
    expect(pc.asks).toEqual(['microphone']);
    expect(pc.privacyPaneUrl('microphone')).toBe('ms-settings:privacy-microphone');
    expect(pc.privacyPaneUrl('screen')).toBeNull();
    expect(pc.privacyPaneUrl('accessibility')).toBeNull();
    expect(pc.templateTrayIcons).toBe(false);
    expect(talkShortcutChoices('win32')).toEqual(pc.talkShortcutChoices);
    expect(isTalkShortcut('cmd+shift+space', 'win32')).toBe(false);
    expect(isTalkShortcut('cmd+shift+space')).toBe(true);
    expect(isTalkShortcut('ctrl+alt+space', 'win32')).toBe(true);
  });

  it("the microphone: a Mac asks Electron's prompt; a PC reads what Windows allows", async () => {
    const ask = vi.fn(async () => true);
    expect(await darwinPlatform({ askForMediaAccess: ask }).askMicrophone()).toBe(true);
    expect(ask).toHaveBeenCalledWith('microphone');
    expect(await win32Platform({ microphoneStatus: () => 'granted' }).askMicrophone()).toBe(true);
    expect(await win32Platform({ microphoneStatus: () => 'denied' }).askMicrophone()).toBe(false);
  });
});

describe('Windows keys', () => {
  it.each([
    [['cmd', 'l'], ['ctrl', 'l']],
    [['command', 'shift', 't'], ['ctrl', 'shift', 't']],
    [['cmd', 'ctrl', 'c'], ['ctrl', 'c']],
    [['fn', 'f5'], ['f5']],
    [['option', 'tab'], ['alt', 'tab']],
    [['Return'], ['return']],
    [['win', 'e'], ['win', 'e']],
    [['Windows', 'd'], ['win', 'd']],
    [['super', 'r'], ['win', 'r']],
    [['shift', 'delete'], ['shift', 'delete']],
    [['backspace'], ['backspace']],
  ])('%j presses %j', (keys, expected) => {
    expect(windowsKeys(keys)).toEqual(expected);
  });

  it('refuses Task Manager, Ctrl+Alt+Delete and Win+L, on top of the contract', () => {
    expect(windowsRefusesChord(['ctrl', 'shift', 'escape'])).toBe(true);
    expect(windowsRefusesChord(windowsKeys(['cmd', 'shift', 'esc']))).toBe(true);
    expect(windowsRefusesChord(['ctrl', 'alt', 'del'])).toBe(true);
    expect(windowsRefusesChord(['ctrl', 'alt', 'forwarddelete'])).toBe(true);
    // On Windows "delete" is the Delete key (anton's win32 names); Backspace is nothing special.
    expect(windowsRefusesChord(['ctrl', 'alt', 'delete'])).toBe(true);
    expect(windowsRefusesChord(['ctrl', 'alt', 'backspace'])).toBe(false);
    expect(windowsRefusesChord(['win', 'l'])).toBe(true);
    expect(windowsRefusesChord(['windows', 'shift', 'l'])).toBe(true);
    expect(windowsRefusesChord(['win', 'e'])).toBe(false);
    expect(windowsRefusesChord(['ctrl', 'escape'])).toBe(false);
    expect(windowsRefusesChord(['ctrl', 'l'])).toBe(false);
    // The contract's refusals still run first, on its own names.
    expect(isRefusedChord(['cmd', 'alt', 'escape'])).toBe(true);
    // A Mac's next-window key (the switch step's cmd+`) is sent.
    expect(isRefusedChord(['cmd', '`'])).toBe(false);
  });
});

describe('the Windows helper binary', () => {
  it('is in resources\\computer-helper when packaged, the build output in a run from the repository', () => {
    expect(win32HelperBinaryPath({ packaged: true, resourcesPath: '/App/resources', appPath: '/x', exists: () => true }))
      .toBe(path.join('/App/resources', 'computer-helper', 'CoworkComputerHelper.exe'));
    const files = new Set(['/repo/package.json', path.join('/repo', 'build', 'computer-helper-windows', 'CoworkComputerHelper.exe')]);
    expect(win32HelperBinaryPath({ packaged: false, resourcesPath: '/r', appPath: '/repo/dist/main/main', exists: (f) => files.has(f) }))
      .toBe(path.join('/repo', 'build', 'computer-helper-windows', 'CoworkComputerHelper.exe'));
    expect(win32HelperBinaryPath({ packaged: true, resourcesPath: '/r', appPath: '/a', exists: () => false })).toBeNull();
    expect(platformHelperBinaryPath('win32', { packaged: true, resourcesPath: '/r', appPath: '/a', exists: () => true })).toMatch(/CoworkComputerHelper\.exe$/);
  });
});

describe("Windows' installed apps (the Start menu)", () => {
  const START_APPS = JSON.stringify([
    { Name: 'Notepad', AppID: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
    { Name: 'Slack', AppID: 'com.squirrel.slack.slack' },
    { Name: 'Uninstall Slack', AppID: 'com.squirrel.slack.uninstall' },
    { Name: 'notepad', AppID: 'Other!App' },
    { Name: '', AppID: 'x' },
    { Name: 'Bad', AppID: 'a"b' },
    { Name: 'Zoom', AppID: 'C:\\Users\\me\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe' },
  ]);

  it("reads Get-StartApps' names and ids, without uninstallers, doubles or odd ids", () => {
    expect(parseStartApps(START_APPS)).toEqual([
      // An AppUserModelID is no name the helper reads a running app by: the app goes by its name.
      { name: 'Notepad', path: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
      { name: 'Slack', path: 'com.squirrel.slack.slack' },
      // An .exe entry: the helper reads the running app by its exe name.
      { name: 'Zoom', path: 'C:\\Users\\me\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe', bundle: 'zoom.exe' },
    ]);
    // One app is one object, not a list.
    expect(parseStartApps(JSON.stringify({ Name: 'Paint', AppID: 'Paint!App' }))).toEqual([{ name: 'Paint', path: 'Paint!App' }]);
    expect(parseStartApps('not json')).toEqual([]);
    // PowerShell writes UTF-8, so a name outside the console's code page reads back whole.
    expect(START_APPS_COMMAND.startsWith('[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false);')).toBe(true);
    expect(parseStartApps(JSON.stringify([{ Name: '微信', AppID: 'Tencent.WeChat!App' }]))).toEqual([{ name: '微信', path: 'Tencent.WeChat!App' }]);
    expect(parseStartApps('')).toEqual([]);
    expect(isAppId('a\u0000b')).toBe(false);
  });

  it('lists them through PowerShell, with execFile and no shell, and nothing when it fails', async () => {
    const execFile = vi.fn(async () => ({ stdout: START_APPS, stderr: '' }));
    const pc = win32Platform({ execFile: execFile as unknown as ExecFile });
    expect((await pc.readApps()).map((a) => a.name)).toEqual(['Notepad', 'Slack', 'Zoom']);
    expect(execFile).toHaveBeenCalledWith('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', START_APPS_COMMAND], { timeout: 15_000 });
    const failing = win32Platform({ execFile: (async () => { throw new Error('no powershell'); }) as ExecFile });
    expect(await failing.readApps()).toEqual([]);
  });

  it('opens one through shell:AppsFolder, taking explorer.exe exiting 1 as opened', async () => {
    const execFile = vi.fn(async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); });
    await launchStartApp(execFile as unknown as ExecFile, { name: 'Notepad', path: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' });
    expect(execFile).toHaveBeenCalledWith('explorer.exe', ['shell:AppsFolder\\Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'], { timeout: 15_000 });
    const broken = vi.fn(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
    await expect(launchStartApp(broken as unknown as ExecFile, { name: 'X', path: 'X!App' })).rejects.toThrow('ENOENT');
    await expect(launchStartApp(execFile as unknown as ExecFile, { name: 'X', path: 'a"b' })).rejects.toThrow('bad app id');
  });
});

describe('screen space', () => {
  it("converts between Electron's DIPs and the Windows helper's pixels, and passes through without Electron's conversion", () => {
    const pc = win32Platform({
      screen: {
        dipToScreenRect: (_w, r) => ({ x: r.x * 2, y: r.y * 2, width: r.width * 2, height: r.height * 2 }),
        screenToDipPoint: (p) => ({ x: p.x / 2, y: p.y / 2 }),
      },
    });
    expect(pc.toHelperRect({ x: 10, y: 20, width: 30, height: 40 })).toEqual({ x: 20, y: 40, width: 60, height: 80 });
    expect(pc.fromHelperPoint({ x: 100, y: 50 })).toEqual({ x: 50, y: 25 });
    expect(win32Platform({}).fromHelperPoint({ x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
  });
});

/* The same fixture drives the Windows helper's AppMatchTests, so main and the helper pick alike. */
describe("Windows' app matching, on a Start menu fixture", () => {
  type Case = { asked: string; app?: string; ambiguous?: string[]; none?: boolean };
  const fixture = JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', 'start-menu-apps.json'), 'utf8')) as { apps: unknown[]; cases: Case[] };
  // As the platform reads them, minus parseStartApps' own uninstaller filter (the helper has none).
  const apps = fixture.apps.map((row) => {
    const { Name, AppID } = row as { Name: string; AppID: string };
    return { name: Name, path: AppID };
  });

  it.each(fixture.cases)('$asked', (c) => {
    const match = matchApp(c.asked, apps, WINDOWS_APP_MATCH);
    if (c.app) expect('app' in match && match.app.name).toBe(c.app);
    else if (c.ambiguous) expect('ambiguous' in match && match.ambiguous.map((a) => a.name).sort()).toEqual([...c.ambiguous].sort());
    else expect(match).toEqual({ none: true });
  });

  it('prefers an app over its uninstaller, and leaves a Mac\'s matching as it was', () => {
    const listed = [{ name: 'Zoom', path: 'z', bundle: 'z' }, { name: 'Uninstall Zoom', path: 'u', bundle: 'u' }];
    expect(matchApp('zoom', listed, WINDOWS_APP_MATCH)).toEqual({ app: listed[0] });
    expect(matchApp('uninstall zoom', listed, WINDOWS_APP_MATCH)).toEqual({ app: listed[1] });
    const family = [{ name: 'Google Chrome', path: 'a' }, { name: 'Google Chrome Canary', path: 'b' }];
    expect(matchApp('chrome', family)).toEqual({ ambiguous: family });
    expect(matchApp('chrome', family, WINDOWS_APP_MATCH)).toEqual({ app: family[0] });
    expect(darwinPlatform({}).appMatch).toEqual({});
  });

  it('opens "Edge" on a PC, and names the candidates when a name fits several', async () => {
    const execFile = vi.fn(async () => ({ stdout: JSON.stringify(fixture.apps), stderr: '' })) as unknown as ExecFile;
    const platform = win32Platform({ execFile });
    expect(await openApp('Edge', { platform })).toBe('Opened Microsoft Edge.');
    expect(execFile).toHaveBeenLastCalledWith('explorer.exe', ['shell:AppsFolder\\MSEdge'], expect.anything());
    expect(await openApp('Git', { platform })).toBe('More than one app matches Git: Git GUI, Git Bash. Ask the person which one.');
    expect(await openApp('Spotify', { platform })).toBe("I couldn't find an app called Spotify on this PC.");
  });
});

describe("main's Windows processes", () => {
  it('start the helper, its probe, PowerShell and explorer.exe without a console window', () => {
    const source = readFileSync(path.join(__dirname, 'app.ts'), 'utf8');
    expect(source).toContain("spawnProcess(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })");
    expect(source).toContain("{ ...options, encoding: 'utf8', windowsHide: true }");
    expect(source).toContain("['--probe'], { timeout: 3_000, encoding: 'utf8', windowsHide: true }");
  });
});

describe("the tray's ink on Windows", () => {
  it("follows the taskbar's theme (SystemUsesLightTheme), not the apps'", async () => {
    const out = (v: string) => `\r\nHKEY_CURRENT_USER\\...\\Personalize\r\n    SystemUsesLightTheme    REG_DWORD    0x${v}\r\n\r\n`;
    expect(taskbarDarkFrom(out('0'))).toBe(true);
    expect(taskbarDarkFrom(out('1'))).toBe(false);
    expect(taskbarDarkFrom('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
    const execFile = vi.fn(async () => ({ stdout: out('0'), stderr: '' })) as unknown as ExecFile;
    expect(await win32Platform({ execFile }).taskbarDark()).toBe(true);
    expect(execFile).toHaveBeenCalledWith('reg.exe', ['query', PERSONALIZE_KEY, '/v', 'SystemUsesLightTheme'], { timeout: 5_000 });
    const failing = vi.fn(async () => { throw new Error('no reg'); }) as unknown as ExecFile;
    expect(await win32Platform({ execFile: failing }).taskbarDark()).toBeNull();
    expect(await darwinPlatform({}).taskbarDark()).toBeNull();
  });
});
