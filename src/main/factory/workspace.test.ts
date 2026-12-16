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
const left = { history: [{ kind: 'workItem', id: 'w1' }, findings], index: 1 };
const right = { history: [page('plan')], index: 0 };
const layout = { panes: [left, right], splitFraction: 0.4, activePane: 1 };

describe('the saved workspace', () => {
  it('round-trips both panes with their histories, and separates stores in the account file', () => {
    let orgId: string | null = null;
    const store = new WorkspaceStore(() => ({ root, orgId }));
    const first = store.read();
    expect(first.layout).toBeNull();
    store.save(first.scope, { ...layout, mode: 'factory' });
    orgId = 'new-org';
    expect(() => store.save(first.scope, layout)).toThrow('changed account');
    const second = store.read();
    expect(second.layout).toBeNull();
    store.save(second.scope, { ...layout, mode: 'code', activePane: 0, splitFraction: .6 });
    orgId = null;
    const relaunch = new WorkspaceStore(() => ({ root, orgId }));
    expect(relaunch.read().layout).toMatchObject({ mode: 'factory', activePane: 1, splitFraction: .4 });
    expect(relaunch.read().layout?.panes).toEqual([
      { history: [{ kind: 'workItem', id: 'w1' }, { kind: 'page', id: 'findings', heading: 'doc-doc-tools', fallbackHeading: 'doc-tools' }], index: 1 },
      { history: [{ kind: 'page', id: 'plan' }], index: 0 },
    ]);
    expect(JSON.parse(readFileSync(path.join(root, 'factory-workspace.json'), 'utf8')).version).toBe(2);
    expect(readFileSync(path.join(root, 'factory-workspace.json'), 'utf8')).not.toContain('Do not store titles');
    expect(() => relaunch.save(first.scope, layout)).toThrow('changed account');
    orgId = 'new-org';
    expect(relaunch.read().layout?.mode).toBe('code');
  });

  it('preserves the last good file on invalid input or an unreadable file', () => {
    const store = new WorkspaceStore(() => ({ root, orgId: null }));
    const { scope } = store.read();
    store.save(scope, layout);
    const file = path.join(root, 'factory-workspace.json');
    const saved = readFileSync(file, 'utf8');
    for (const wrong of [
      { ...layout, activePane: 2 },
      { ...layout, mode: 'unknown' },
      { ...layout, panes: [...layout.panes, layout.panes[0]] },
      { ...layout, panes: [{ ...left, index: 2 }] },
      { ...layout, panes: [{ history: [], index: 0 }] },
      { ...layout, panes: [{ history: Array.from({ length: 51 }, () => page('long')), index: 0 }] },
      { ...layout, panes: [{ tabs: [{ key: 'page:plan', history: [page('plan')], index: 0 }], active: 'page:plan' }], recent: ['page:plan'] },
    ]) expect(() => store.save(scope, wrong)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(saved);
    writeFileSync(file, '{"version":3}');
    expect(() => store.save(scope, layout)).toThrow();
    expect(() => store.read()).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{"version":3}');
  });

  it('reads a file of saved tabs as no layout, so the window opens as on a first launch', () => {
    const file = path.join(root, 'factory-workspace.json');
    const tabs = { panes: [{ tabs: [{ key: 'page:plan', history: [page('plan')], index: 0 }], active: 'page:plan' }],
      activePane: 0, splitFraction: .5, recent: ['page:plan'] };
    writeFileSync(file, JSON.stringify({ version: 1, workspaces: [{ orgId: null, layout: tabs }] }));
    const store = new WorkspaceStore(() => ({ root, orgId: null }));
    const { scope, layout: saved } = store.read();
    expect(saved).toBeNull();
    store.save(scope, layout);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 2, workspaces: [{ orgId: null }] });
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
    ipc(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, mainFrame, true);
    expect(captureClose).toHaveBeenCalledWith(true);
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
  setActive(true);
  expect(key()).toBe(1);
  for (const free of [{ key: 'n' }, { meta: false }, { shift: true }, { alt: true }, { control: true }, { isComposing: true }]) {
    expect(key(free)).toBe(0);
  }
  expect(key({ isAutoRepeat: true })).toBe(1);
  expect(key({ type: 'keyUp' })).toBe(1);
  expect(webContents.send.mock.calls).toEqual([[IPC.FACTORY_WORKSPACE_CLOSE_PANE]]);
  setActive(false);
  expect(key()).toBe(0);
  setActive(true);
  webContents.emit('did-navigate');
  expect(key()).toBe(0);
});
