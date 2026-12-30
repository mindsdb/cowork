import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../shared/ipc-channels';
import { bindWorkspaceClose, registerWorkspaceIpc, WorkspaceStore } from './workspace';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (key: string, handler: (...args: unknown[]) => unknown) => handlers.set(key, handler) },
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
    const captureClose = vi.fn();
    registerWorkspaceIpc(() => window, () => ({ root, orgId: null }), captureClose);
    const ipc = (channel: string, senderFrame: unknown, ...args: unknown[]) => handlers.get(channel)!({ senderFrame }, ...args);
    const first = ipc(IPC.FACTORY_WORKSPACE_READ, mainFrame) as { scope: string };
    const second = ipc(IPC.FACTORY_WORKSPACE_READ, mainFrame) as { scope: string };
    expect(() => ipc(IPC.FACTORY_WORKSPACE_SAVE, mainFrame, first.scope, layout)).toThrow('changed account');
    for (const frame of [null, {}]) {
      expect(() => ipc(IPC.FACTORY_WORKSPACE_READ, frame)).toThrow('refused');
      expect(() => ipc(IPC.FACTORY_WORKSPACE_SAVE, frame, second.scope, layout)).toThrow('refused');
      expect(() => ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, frame, true)).toThrow('refused');
    }
    expect(captureClose).not.toHaveBeenCalled();
    for (const invalid of [[1, false], [true]]) expect(() => ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, mainFrame, ...invalid)).toThrow('Invalid');
    ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, mainFrame, true, false);
    expect(captureClose).toHaveBeenCalledExactlyOnceWith(true, false);
  });
});

it('claims native Cmd+W once per press while Factory is active and releases it on navigation', () => {
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  const setActive = bindWorkspaceClose({ webContents } as unknown as BrowserWindow, 'darwin');
  function key(overrides: object = {}) {
    const event = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', event, { type: 'keyDown', key: 'w', meta: true, ...overrides });
    return event.preventDefault.mock.calls.length;
  }
  expect(key()).toBe(0);
  setActive(true, false);
  expect(key()).toBe(1);
  for (const free of [{ key: 'n' }, { meta: false }, { shift: true }, { alt: true }, { control: true }, { isComposing: true }]) {
    expect(key(free)).toBe(0);
  }
  expect(key({ isAutoRepeat: true })).toBe(1);
  expect(key({ type: 'keyUp' })).toBe(1);
  expect(webContents.send.mock.calls).toEqual([[IPC.FACTORY_WORKSPACE_CLOSE_TAB]]);
  setActive(false, false);
  expect(key()).toBe(0);
  setActive(true, false);
  webContents.emit('did-navigate');
  expect(key()).toBe(0);
});

it.each(['linux', 'win32'] as const)('claims Ctrl+W on %s until the window turns it off for a focused terminal, and never Ctrl+Shift+W', platform => {
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  const setActive = bindWorkspaceClose({ webContents } as unknown as BrowserWindow, platform);
  const key = (overrides: object = {}) => {
    const event = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', event, { type: 'keyDown', key: 'w', control: true, ...overrides });
    return event.preventDefault.mock.calls.length;
  };
  setActive(true, false);
  expect(key()).toBe(1);
  expect(key({ shift: true })).toBe(0);
  setActive(false, true);
  expect(key()).toBe(0);
  setActive(true, false);
  expect(key()).toBe(1);
  expect(webContents.send).toHaveBeenCalledTimes(2);
});

it('makes Ctrl+Shift+V a full paste off a Mac while a terminal has focus, and leaves it alone elsewhere', () => {
  const pastes = (platform: NodeJS.Platform, terminalFocused: boolean, overrides: object = {}) => {
    const webContents = Object.assign(new EventEmitter(), { send: vi.fn(), paste: vi.fn() });
    bindWorkspaceClose({ webContents } as unknown as BrowserWindow, platform)(!terminalFocused, terminalFocused);
    const event = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', event, { type: 'keyDown', key: 'V', control: true, shift: true, ...overrides });
    expect(event.preventDefault).toHaveBeenCalledTimes(webContents.paste.mock.calls.length);
    return webContents.paste.mock.calls.length;
  };
  expect(pastes('linux', true)).toBe(1);
  expect(pastes('win32', true)).toBe(1);
  expect(pastes('darwin', true)).toBe(0);
  expect(pastes('linux', false)).toBe(0);
  for (const free of [{ shift: false }, { alt: true }, { meta: true }, { key: 'C' }, { type: 'keyUp' }, { isComposing: true }]) {
    expect(pastes('linux', true, free)).toBe(0);
  }
});
