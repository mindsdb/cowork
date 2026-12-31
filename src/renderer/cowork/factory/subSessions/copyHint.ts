import { shiftShortcut, shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';

/* Copy's keys: in a terminal off macOS, Ctrl+C stops the program, so Copy takes Shift too. */
export function copyHint(terminal = false): string {
  return terminal && !usesMacShortcuts() ? shiftShortcut('C') : shortcut('C');
}
