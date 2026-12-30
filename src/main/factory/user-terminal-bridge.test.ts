import { describe, expect, it, vi } from 'vitest';
import type { IpcRendererEvent } from 'electron';

import { IPC } from '../../shared/ipc-channels';
import { userTerminalBridge } from './user-terminal-bridge';

type Listener = (event: IpcRendererEvent, ...args: unknown[]) => void;

function fakeIpc() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    invoke: vi.fn(async () => null),
    on: vi.fn((channel: string, listener: Listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)?.add(listener);
    }),
    removeListener: vi.fn((channel: string, listener: Listener) => { listeners.get(channel)?.delete(listener); }),
  };
}

const APPLE_SILICON = { platform: 'darwin', arch: 'arm64' };

describe('userTerminalBridge', () => {
  it.each([
    ['darwin', 'x64'], ['win32', 'x64'], ['win32', 'arm64'],
  ])('is absent on %s/%s, where terminal tabs do not run', (platform, arch) => {
    expect(userTerminalBridge(fakeIpc() as never, { platform, arch })).toBeNull();
  });

  it.each([
    ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64'],
  ])('is there on %s/%s', (platform, arch) => {
    expect(userTerminalBridge(fakeIpc() as never, { platform, arch })).not.toBeNull();
  });

  it('sends the start call with the folder alone', async () => {
    const ipc = fakeIpc();
    const bridge = userTerminalBridge(ipc as never, APPLE_SILICON)!;
    await bridge.open('/tmp');
    expect(ipc.invoke).toHaveBeenCalledWith(IPC.USER_TERMINAL_OPEN, '/tmp');
  });

  it('invokes one channel per call', async () => {
    const ipc = fakeIpc();
    const bridge = userTerminalBridge(ipc as never, APPLE_SILICON)!;
    await bridge.list();
    await bridge.restoredCount();
    await bridge.restart('t1');
    await bridge.close('t1');
    await bridge.rename('t1', 'auth');
    await bridge.foreground('t1');
    await bridge.page('t1', 2, 10);
    bridge.write('t1', 'ls\r');
    bridge.resize('t1', 120, 40);
    await bridge.chooseFolder();
    await bridge.settings();
    await bridge.changeSettings({ screenReaderMode: true });
    bridge.setAvailable(true);
    bridge.focusWindow();
    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.USER_TERMINAL_LIST],
      [IPC.USER_TERMINAL_RESTORED_COUNT],
      [IPC.USER_TERMINAL_RESTART, 't1'],
      [IPC.USER_TERMINAL_CLOSE, 't1'],
      [IPC.USER_TERMINAL_RENAME, 't1', 'auth'],
      [IPC.USER_TERMINAL_FOREGROUND, 't1'],
      [IPC.USER_TERMINAL_PAGE, 't1', 2, 10],
      [IPC.USER_TERMINAL_INPUT, 't1', 'ls\r'],
      [IPC.USER_TERMINAL_RESIZE, 't1', 120, 40],
      [IPC.USER_TERMINAL_CHOOSE_FOLDER],
      [IPC.USER_TERMINAL_SETTINGS_GET],
      [IPC.USER_TERMINAL_SETTINGS_SET, { screenReaderMode: true }],
      [IPC.USER_TERMINAL_AVAILABLE, true],
      [IPC.USER_TERMINAL_FOCUS_WINDOW],
    ]);
  });

  it('subscribes to pushed events and unsubscribes', () => {
    const ipc = fakeIpc();
    const bridge = userTerminalBridge(ipc as never, APPLE_SILICON)!;
    const onData = vi.fn();
    const stop = bridge.onData(onData);
    const event = {} as IpcRendererEvent;
    for (const listener of ipc.listeners.get(IPC.USER_TERMINAL_DATA) ?? []) listener(event, 't1', 1, { seq: 1, data: 'x' });
    expect(onData).toHaveBeenCalledWith('t1', 1, { seq: 1, data: 'x' });
    stop();
    expect(ipc.listeners.get(IPC.USER_TERMINAL_DATA)?.size).toBe(0);
    const onToggle = vi.fn();
    bridge.onToggle(onToggle);
    for (const listener of ipc.listeners.get(IPC.USER_TERMINAL_TOGGLE) ?? []) listener(event);
    expect(onToggle).toHaveBeenCalledTimes(1);
    const onNewTab = vi.fn();
    const stopNewTab = bridge.onNewTab(onNewTab);
    for (const listener of ipc.listeners.get(IPC.USER_TERMINAL_NEW_TAB) ?? []) listener(event);
    expect(onNewTab).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledTimes(1);
    stopNewTab();
    expect(ipc.listeners.get(IPC.USER_TERMINAL_NEW_TAB)?.size).toBe(0);
    const onShowTab = vi.fn();
    const stopShowTab = bridge.onShowTab?.(onShowTab);
    for (const listener of ipc.listeners.get(IPC.USER_TERMINAL_SHOW_TAB) ?? []) listener(event, 't3');
    expect(onShowTab.mock.calls).toEqual([['t3']]);
    stopShowTab?.();
    expect(ipc.listeners.get(IPC.USER_TERMINAL_SHOW_TAB)?.size).toBe(0);
  });
});
