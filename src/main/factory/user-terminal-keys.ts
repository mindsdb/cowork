/*
 * The Terminal's window chords (user-terminal-chords.ts), Cmd+J and Cmd+T on a
 * Mac and Ctrl+` and Ctrl+Shift+` elsewhere, pressed while the in-app browser
 * has focus. The browser is a WebContents of its own, so the main
 * window's key handler never sees its keys. The browser's before-input-event
 * (browser-view.ts) hands the chord here, and while the window shows the
 * Terminal, main sends it to the main window's top frame on the channel the
 * window already listens on: the first as View › Terminal's toggle, the second
 * as a new tab.
 */

import { Menu, type BrowserWindow, type Input } from 'electron';

import { IPC } from '../../shared/ipc-channels';
import { ctrlTerminalChord, type UserTerminalChord } from '../../shared/user-terminal-chords';

export const USER_TERMINAL_MENU_ID = 'view-user-terminal';

/* Which of the panel's keys a press is off a Mac, or null. */
export function ctrlChordOf(input: Input): UserTerminalChord | null {
  return ctrlTerminalChord({ code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt });
}

let shown = false;

/* The window reports whether it shows the Terminal (user-terminal-wiring.ts). */
export function setUserTerminalAvailable(available: boolean): void {
  shown = available;
}

export function userTerminalAvailable(): boolean {
  return shown;
}

/* A new document in the main window hasn't reported yet, so the browser
   keeps both chords and View › Terminal hides until the new document's Dock
   reports that it shows the Terminal. */
export function resetUserTerminalAvailable(): void {
  setUserTerminalAvailable(false);
  const item = Menu.getApplicationMenu()?.getMenuItemById(USER_TERMINAL_MENU_ID);
  if (item) item.visible = false;
}

/* Takes a Terminal chord pressed outside the window's own page while the
   window shows the Terminal, and sends it to the window unless it is a held
   key's repeat. True when the chord is the Terminal's, so the view keeps the
   key from its page. */
export function takeUserTerminalChord(window: BrowserWindow | null, chord: UserTerminalChord, repeat: boolean): boolean {
  if (!shown || !window || window.isDestroyed()) return false;
  if (!repeat) window.webContents.send(chord === 'toggle' ? IPC.USER_TERMINAL_TOGGLE : IPC.USER_TERMINAL_NEW_TAB);
  return true;
}
