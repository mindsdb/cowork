import { userTerminalKey, type UserTerminalChord } from '../../../shared/user-terminal-chords';
import { shiftShortcut, shortcut, usesMacShortcuts } from '../lib/shortcutLabel';

/* The hint for one of the Terminal panel's keys: "⌘J" on a Mac, "Ctrl+`"
   elsewhere. */
export function terminalShortcut(chord: UserTerminalChord): string {
  const { key, shift } = userTerminalKey(chord, usesMacShortcuts());
  return shift ? shiftShortcut(key) : shortcut(key);
}

/* The same key as an `aria-keyshortcuts` value off a Mac. On a Mac the
   buttons carry none, and their names hold the hint. */
export function terminalShortcutAria(chord: UserTerminalChord): string | undefined {
  if (usesMacShortcuts()) return undefined;
  const { key, shift } = userTerminalKey(chord, false);
  return `Control+${shift ? 'Shift+' : ''}${key}`;
}
