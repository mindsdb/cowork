import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron';

/*
 * Whether an IPC message came from the main window's top-level frame. A
 * subframe, another window, a destroyed window or a sender whose frame is gone
 * gets false. app.ts (isTerminalWindow) and browser-host.ts (fromMainFrame)
 * hold the same check for their own channels.
 */
export function fromMainWindowTopFrame(
  event: Pick<IpcMainInvokeEvent | IpcMainEvent, 'senderFrame'>,
  window: BrowserWindow | null,
): boolean {
  return !!window && !window.isDestroyed() && !!event.senderFrame && event.senderFrame === window.webContents.mainFrame;
}
