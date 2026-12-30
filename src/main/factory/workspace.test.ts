import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../shared/ipc-channels';
import { setUserTerminalAvailable } from './user-terminal-keys';
import { bindWorkspaceClose, registerWorkspaceIpc, WorkspaceStore } from './workspace';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, handler: (...args: unknown[]) => unknown) => handlers.set(key, handler) },
  Menu: { getApplicationMenu: () => null },
}));

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'factory-workspace-'));
  handlers.clear();
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const page = (id: string) => ({ kind: 'page', id, title: 'Do not store titles' });
/* A page a Markdown link opened at a heading keeps both readings of its fragment. */
const findings = { ...page('findings'), heading: 'doc-doc-tools', fallbackHeading: 'doc-tools' };
const home = { key: 'home', history: [page('plan')], index: 0 };
const item = { key: 'workItem:w1', history: [{ kind: 'workItem', id: 'w1' }, { ...findings, workItemId: 'w1' }], index: 1 };
const layout = { tabs: [home, item], activeTab: item.key };

describe('the saved workspace', () => {
  it('round-trips tab order, active selection and history separately for each organization', () => {
    let orgId: string | null = null;
    const store = new WorkspaceStore(() => ({ root, orgId }));
    const first = store.read();
    expect(first.layout).toBeNull();
    store.save(first.scope, { ...layout, mode: 'factory', closed: ['do not keep closed tabs'] });
    orgId = 'new-org';
    expect(() => store.save(first.scope, layout)).toThrow('changed account');
    const second = store.read();
    expect(second.layout).toBeNull();
    store.save(second.scope, { ...layout, mode: 'code', activeTab: 'home' });
    orgId = null;
    const relaunch = new WorkspaceStore(() => ({ root, orgId }));
    expect(relaunch.read().layout).toEqual({ mode: 'factory', activeTab: item.key, tabs: [
      { key: 'home', history: [{ kind: 'page', id: 'plan' }], index: 0 },
      { key: item.key, history: [{ kind: 'workItem', id: 'w1' },
        { kind: 'page', id: 'findings', workItemId: 'w1', heading: 'doc-doc-tools', fallbackHeading: 'doc-tools' }], index: 1 },
    ] });
    const contents = readFileSync(path.join(root, 'factory-workspace.json'), 'utf8');
    expect(JSON.parse(contents).version).toBe(3);
    expect(contents).not.toContain('Do not store titles');
    expect(contents).not.toContain('closed');
    expect(() => relaunch.save(first.scope, layout)).toThrow('changed account');
    orgId = 'new-org';
    expect(relaunch.read().layout).toMatchObject({ mode: 'code', activeTab: 'home' });
  });

  it('preserves the last good file on invalid input or an unreadable file', () => {
    const store = new WorkspaceStore(() => ({ root, orgId: null }));
    const { scope } = store.read();
    store.save(scope, layout);
    const file = path.join(root, 'factory-workspace.json');
    const saved = readFileSync(file, 'utf8');
    for (const wrong of [
      { ...layout, activeTab: 'absent' }, { ...layout, mode: 'unknown' },
      { ...layout, tabs: [item, home] }, { ...layout, tabs: [item] },
      { ...layout, tabs: [home, item, item] }, { ...layout, tabs: [home, { ...item, key: 'workItem:w2' }] },
      { ...layout, tabs: [home, { ...item, index: 2 }] }, { ...layout, tabs: [home, { ...item, history: [] }] },
      { ...layout, tabs: [{ ...home, history: Array.from({ length: 51 }, () => page('long')) }, item] },
    ]) expect(() => store.save(scope, wrong)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(saved);
    writeFileSync(file, '{"version":4}');
    expect(() => store.save(scope, layout)).toThrow();
    expect(() => store.read()).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{"version":4}');
  });

  it.each([
    [1, { panes: [{ tabs: [{ key: 'page:plan', history: [page('plan')], index: 0 }], active: 'page:plan' }], activePane: 0, splitFraction: .5 }],
    [2, { panes: [{ history: [page('plan')], index: 0 }], activePane: 0, splitFraction: .5 }],
  ])('starts fresh with version %s and can save the new tab layout', (version, legacy) => {
    const file = path.join(root, 'factory-workspace.json');
    writeFileSync(file, JSON.stringify({ version, workspaces: [{ orgId: null, layout: legacy }] }));
    const store = new WorkspaceStore(() => ({ root, orgId: null }));
    const { scope, layout: saved } = store.read();
    expect(saved).toBeNull();
    store.save(scope, layout);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 3, workspaces: [{ orgId: null }] });
  });

  it('refuses callers outside the current top frame and refreshes leases on every read', () => {
    const mainFrame = {};
    const window = { isDestroyed: () => false, webContents: { mainFrame } } as unknown as BrowserWindow;
    const keys = { captureClose: vi.fn(), terminalFocused: vi.fn() };
    registerWorkspaceIpc(() => window, () => ({ root, orgId: null }), () => keys);
    const ipc = (channel: string, senderFrame: unknown, ...args: unknown[]) => handlers.get(channel)!({ senderFrame }, ...args);
    const first = ipc(IPC.FACTORY_WORKSPACE_READ, mainFrame) as { scope: string };
    const second = ipc(IPC.FACTORY_WORKSPACE_READ, mainFrame) as { scope: string };
    expect(() => ipc(IPC.FACTORY_WORKSPACE_SAVE, mainFrame, first.scope, layout)).toThrow('changed account');
    for (const frame of [null, {}]) {
      expect(() => ipc(IPC.FACTORY_WORKSPACE_READ, frame)).toThrow('refused');
      expect(() => ipc(IPC.FACTORY_WORKSPACE_SAVE, frame, second.scope, layout)).toThrow('refused');
      expect(() => ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, frame, true)).toThrow('refused');
      expect(() => ipc(IPC.FACTORY_WORKSPACE_TERMINAL_FOCUSED, frame, true)).toThrow('refused');
    }
    for (const channel of [IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, IPC.FACTORY_WORKSPACE_TERMINAL_FOCUSED]) {
      for (const invalid of [[1], []]) expect(() => ipc(channel, mainFrame, ...invalid)).toThrow('Invalid');
    }
    expect(keys.captureClose).not.toHaveBeenCalled();
    expect(keys.terminalFocused).not.toHaveBeenCalled();
    ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, mainFrame, true);
    expect(keys.captureClose).toHaveBeenCalledExactlyOnceWith(true);
    ipc(IPC.FACTORY_WORKSPACE_TERMINAL_FOCUSED, mainFrame, true);
    expect(keys.terminalFocused).toHaveBeenCalledExactlyOnceWith(true);
  });
});

/* A window whose keys main reads, and one press of a key on it: whether main
   kept the key from the page and the menu. */
function boundWindow(platform: NodeJS.Platform) {
  const mainFrame = {};
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn(), paste: vi.fn(), mainFrame, focusedFrame: mainFrame as object | null });
  const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow;
  const keys = bindWorkspaceClose(window, platform);
  const press = (input: object) => {
    const event = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', event, { type: 'keyDown', code: '', ...input });
    return event.preventDefault.mock.calls.length > 0;
  };
  return { webContents, keys, press };
}

it('claims native Cmd+W once per press while Factory is active and releases it on navigation', () => {
  const { webContents, keys, press } = boundWindow('darwin');
  const key = (overrides: object = {}) => press({ key: 'w', meta: true, ...overrides });
  expect(key()).toBe(false);
  keys.captureClose(true);
  expect(key()).toBe(true);
  for (const free of [{ key: 'n' }, { meta: false }, { shift: true }, { alt: true }, { control: true }, { isComposing: true }]) {
    expect(key(free)).toBe(false);
  }
  expect(key({ isAutoRepeat: true })).toBe(true);
  expect(key({ type: 'keyUp' })).toBe(true);
  expect(webContents.send.mock.calls).toEqual([[IPC.FACTORY_WORKSPACE_CLOSE_TAB]]);
  keys.captureClose(false);
  expect(key()).toBe(false);
  keys.captureClose(true);
  webContents.emit('did-navigate');
  expect(key()).toBe(false);
});

it.each(['linux', 'win32'] as const)('claims Ctrl+W on %s while Factory shows and no terminal has focus, and never Ctrl+Shift+W', platform => {
  const { webContents, keys, press } = boundWindow(platform);
  const key = (overrides: object = {}) => press({ key: 'w', code: 'KeyW', control: true, ...overrides });
  keys.captureClose(true);
  expect(key()).toBe(true);
  expect(key({ shift: true })).toBe(false);
  keys.terminalFocused(true);
  expect(key()).toBe(false);
  /* Factory's hooks and the terminal's report in any order. */
  keys.captureClose(false);
  keys.captureClose(true);
  expect(key()).toBe(false);
  keys.terminalFocused(false);
  expect(key()).toBe(true);
  expect(webContents.send).toHaveBeenCalledTimes(2);
});

it('reads W and V off a Mac by the letter, or by its place on a layout without Latin letters', () => {
  const { webContents, keys, press } = boundWindow('linux');
  keys.captureClose(true);
  /* W on Russian, Hebrew and Dvorak keyboards; the key at its place on
     Dvorak, right-handed Dvorak and AZERTY types a comma, a 6 and a Z. */
  for (const [key, code, taken] of [['ц', 'KeyW', true], ["'", 'KeyW', true], ['w', 'Comma', true], [',', 'KeyW', false], ['6', 'KeyW', false], ['z', 'KeyW', false]] as const) {
    expect(press({ key, code, control: true }), key).toBe(taken);
  }
  keys.terminalFocused(true);
  expect(press({ key: 'М', code: 'KeyV', control: true, shift: true })).toBe(true);
  /* On bepo, Shift types a colon at V's place. */
  for (const key of ['K', ':']) expect(press({ key, code: 'KeyV', control: true, shift: true }), key).toBe(false);
  expect(webContents.paste).toHaveBeenCalledOnce();
});

it('makes Ctrl+Shift+V a full paste off a Mac wherever a terminal has focus, and leaves it alone elsewhere', () => {
  const pastes = (platform: NodeJS.Platform, terminalFocused: boolean, factoryShows: boolean, overrides: object = {}) => {
    const { webContents, keys, press } = boundWindow(platform);
    keys.captureClose(factoryShows);
    keys.terminalFocused(terminalFocused);
    const kept = press({ key: 'V', code: 'KeyV', control: true, shift: true, ...overrides });
    expect(kept).toBe(webContents.paste.mock.calls.length > 0);
    return webContents.paste.mock.calls.length;
  };
  for (const factoryShows of [true, false]) {
    expect(pastes('linux', true, factoryShows)).toBe(1);
    expect(pastes('win32', true, factoryShows)).toBe(1);
    expect(pastes('darwin', true, factoryShows)).toBe(0);
    expect(pastes('linux', false, factoryShows)).toBe(0);
  }
  for (const free of [{ shift: false }, { alt: true }, { meta: true }, { key: 'C', code: 'KeyC' }, { type: 'keyUp' }, { isComposing: true }]) {
    expect(pastes('linux', true, false, free)).toBe(0);
  }
});

describe('Ctrl+` pressed inside a frame off a Mac', () => {
  const chord = { key: '`', code: 'Backquote', control: true };
  afterEach(() => setUserTerminalAvailable(false));

  it('asks the window to toggle the Terminal once per press, and leaves a press outside a frame to the window', () => {
    setUserTerminalAvailable(true);
    const { webContents, press } = boundWindow('linux');
    /* The window's own handler takes the key on the page itself. */
    expect(press(chord)).toBe(false);
    webContents.focusedFrame = null;
    expect(press(chord)).toBe(false);
    expect(webContents.send).not.toHaveBeenCalled();
    webContents.focusedFrame = {};
    expect(press(chord)).toBe(true);
    expect(press({ ...chord, isAutoRepeat: true })).toBe(true);
    expect(press({ ...chord, type: 'keyUp' })).toBe(false);
    expect(webContents.send.mock.calls).toEqual([[IPC.USER_TERMINAL_TOGGLE]]);
    /* A German keyboard's dead key at the same place, not its Ö. */
    expect(press({ ...chord, key: 'Dead' })).toBe(true);
    expect(press({ key: 'ö', code: 'Semicolon', control: true })).toBe(false);
    /* On a Mac the new tab key does nothing in a frame, and here too. */
    expect(press({ ...chord, shift: true })).toBe(false);
    expect(webContents.send).toHaveBeenCalledTimes(2);
  });

  it('does nothing while the window shows no Terminal, and on a Mac, whose menu has the key', () => {
    const { webContents, press } = boundWindow('linux');
    webContents.focusedFrame = {};
    expect(press(chord)).toBe(false);
    setUserTerminalAvailable(true);
    const mac = boundWindow('darwin');
    mac.webContents.focusedFrame = {};
    expect(mac.press(chord)).toBe(false);
    expect(mac.press({ key: 'j', code: 'KeyJ', meta: true })).toBe(false);
    expect(webContents.send).not.toHaveBeenCalled();
    expect(mac.webContents.send).not.toHaveBeenCalled();
  });
});
