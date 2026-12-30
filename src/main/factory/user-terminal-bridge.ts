import type { IpcRenderer, IpcRendererEvent } from 'electron';

import { hostedAgentsRun, type TerminalChunk } from '../../shared/factory-launch';
import { IPC } from '../../shared/ipc-channels';
import type { UserTerminalBridge, UserTerminalList } from '../../shared/user-terminal';

/* The preload's `userTerminal` member (preload.ts), or null where terminal
   tabs don't run (hostedAgentsRun). The renderer reaches it only through
   platform/host.ts. */
export function userTerminalBridge(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>,
  platform: { platform: string; arch: string } = process,
): UserTerminalBridge | null {
  if (!hostedAgentsRun(platform.platform, platform.arch)) return null;
  function subscribe<A extends unknown[]>(channel: string, callback: (...args: A) => void): () => void {
    const listener = (_event: IpcRendererEvent, ...args: unknown[]) => callback(...(args as A));
    ipc.on(channel, listener);
    return () => { ipc.removeListener(channel, listener); };
  }
  return {
    list: () => ipc.invoke(IPC.USER_TERMINAL_LIST),
    restoredCount: () => ipc.invoke(IPC.USER_TERMINAL_RESTORED_COUNT),
    open: (folder) => ipc.invoke(IPC.USER_TERMINAL_OPEN, folder),
    restart: (id) => ipc.invoke(IPC.USER_TERMINAL_RESTART, id),
    close: (id) => ipc.invoke(IPC.USER_TERMINAL_CLOSE, id),
    rename: (id, name) => ipc.invoke(IPC.USER_TERMINAL_RENAME, id, name),
    foreground: (id) => ipc.invoke(IPC.USER_TERMINAL_FOREGROUND, id),
    page: (id, run, after) => ipc.invoke(IPC.USER_TERMINAL_PAGE, id, run, after),
    write: (id, data) => { void ipc.invoke(IPC.USER_TERMINAL_INPUT, id, data); },
    resize: (id, cols, rows) => { void ipc.invoke(IPC.USER_TERMINAL_RESIZE, id, cols, rows); },
    chooseFolder: () => ipc.invoke(IPC.USER_TERMINAL_CHOOSE_FOLDER),
    settings: () => ipc.invoke(IPC.USER_TERMINAL_SETTINGS_GET),
    changeSettings: (change) => ipc.invoke(IPC.USER_TERMINAL_SETTINGS_SET, change),
    setAvailable: (available) => { void ipc.invoke(IPC.USER_TERMINAL_AVAILABLE, available); },
    focusWindow: () => { void ipc.invoke(IPC.USER_TERMINAL_FOCUS_WINDOW); },
    onData: (callback) => subscribe<[string, number, TerminalChunk]>(IPC.USER_TERMINAL_DATA, callback),
    onChanged: (callback) => subscribe<[UserTerminalList]>(IPC.USER_TERMINAL_CHANGED, callback),
    onToggle: (callback) => subscribe<[]>(IPC.USER_TERMINAL_TOGGLE, callback),
    onNewTab: (callback) => subscribe<[]>(IPC.USER_TERMINAL_NEW_TAB, callback),
    onShowTab: (callback) => subscribe<[string]>(IPC.USER_TERMINAL_SHOW_TAB, callback),
  };
}
