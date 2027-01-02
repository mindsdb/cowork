/*
 * The Terminal panel's two keys, one shared table for the window's key
 * handler and its hints, the in-app browser's keys (browser-view.ts) and
 * View › Terminal (user-terminal-wiring.ts). A Mac uses Cmd+J and Cmd+T.
 * Elsewhere Ctrl+J and Ctrl+T belong to the shell, so the panel uses Ctrl+`
 * and Ctrl+Shift+`.
 */

export type UserTerminalChord = 'toggle' | 'new';

/* The key pressed with Cmd on a Mac and with Ctrl elsewhere. */
export interface UserTerminalKey {
  readonly key: string;
  readonly shift: boolean;
}

const MAC_KEYS: Readonly<Record<UserTerminalChord, UserTerminalKey>> = {
  toggle: { key: 'J', shift: false },
  new: { key: 'T', shift: false },
};

const CTRL_KEYS: Readonly<Record<UserTerminalChord, UserTerminalKey>> = {
  toggle: { key: '`', shift: false },
  new: { key: '`', shift: true },
};

export function userTerminalKey(chord: UserTerminalChord, mac: boolean): UserTerminalKey {
  return (mac ? MAC_KEYS : CTRL_KEYS)[chord];
}

/* The parts of a key press the check reads, named as a DOM key event names them. */
export type CtrlChordPress = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/* Which of the panel's keys a press is off a Mac, or null. It matches the
   key by its place, since Shift, and some layouts, make it type another
   character. */
export function ctrlTerminalChord({ code, ctrlKey, metaKey, shiftKey, altKey }: CtrlChordPress): UserTerminalChord | null {
  if (code !== 'Backquote' || !ctrlKey || metaKey || altKey) return null;
  return shiftKey ? 'new' : 'toggle';
}
