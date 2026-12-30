import { host } from '../../platform/host';

// Platform-aware modifier symbol for keyboard hints. Mac uses ⌘ glyph,
// Windows/Linux use Ctrl+ literal.
export function usesMacShortcuts(): boolean {
  return host.isMac() || /Mac|iPhone|iPod|iPad/.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
}
/** A modifier as a key cap draws it. `mod` is the shortcut key, Cmd on a Mac
 *  and Ctrl elsewhere. */
export function modifierCap(modifier: 'mod' | 'shift' | 'control'): string {
  const mac = usesMacShortcuts();
  switch (modifier) {
    case 'mod': return mac ? '⌘' : 'Ctrl';
    case 'shift': return mac ? '⇧' : 'Shift';
    case 'control': return mac ? '⌃' : 'Ctrl';
  }
}
/** Whether an event holds the key a shortcut starts with: Cmd on a Mac, Ctrl elsewhere. */
export function holdsCommand(event: { readonly metaKey: boolean; readonly ctrlKey: boolean }): boolean {
  return usesMacShortcuts() ? event.metaKey : event.ctrlKey;
}
/** The hint for Cmd/Ctrl plus a key, as the side bars show it: "⌘N" or "Ctrl+N".
 *  It reads the platform when called, so importing this module, as the key
 *  checks that share it do, reads nothing. */
export function shortcut(key: string): string {
  return usesMacShortcuts() ? '⌘' + key : 'Ctrl+' + key;
}
/** The hint for Cmd/Ctrl and Shift plus a key: "⌘⇧H" or "Ctrl+Shift+H". */
export function shiftShortcut(key: string): string {
  return shortcut(`${usesMacShortcuts() ? '⇧' : 'Shift+'}${key}`);
}
/** A hint written off a Mac, such as "Ctrl+Shift+H", as a Mac shows it: "⌘⇧H".
 *  A row off a Mac measures its own wider hint against it. */
export function macHint(hint: string): string {
  return hint.replace('Ctrl+', '⌘').replace('Shift+', '⇧');
}
/** Cmd/Ctrl plus a key as an `aria-keyshortcuts` value: "Meta+Enter" or "Control+Enter". */
export function shortcutAria(key: string): string {
  return `${usesMacShortcuts() ? 'Meta' : 'Control'}+${key}`;
}
/** The chord with Shift as an `aria-keyshortcuts` value. */
export function shiftShortcutAria(key: string): string {
  return `${usesMacShortcuts() ? 'Meta' : 'Control'}+Shift+${key}`;
}
