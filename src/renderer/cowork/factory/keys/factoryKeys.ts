import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { shortcutKey } from '../../../../shared/letter-key';
import { usesMacShortcuts } from '../../lib/shortcutLabel';

/** Whether `target` is in a terminal's own screen, where its keys go to the
    process. The Terminal panel's header and an agent's find bar are outside. */
function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.xterm, .factory-agent__terminal') !== null;
}

/** Whether a press is a Control chord in a terminal off a Mac. Plain Control
    chords belong to the process there, as Control does on a Mac, and the
    Factory's own chords take Shift too: Ctrl+Shift+W closes the tab. */
export function factoryTerminalTakesShift(event: KeyboardEvent): boolean {
  if (!event.ctrlKey || event.metaKey || usesMacShortcuts()) return false;
  const source = event.composedPath()[0] ?? event.target;
  return isTerminalTarget(source instanceof Element ? source : document.activeElement);
}

/** Control chords belong to a surface that runs a line editor of its own. A
    terminal is one such surface: Ctrl-B and Ctrl-N move in the shell's line
    editor. On a Mac, where only Command chords reach the Factory's shortcuts,
    CodeMirror's content (.cm-content), as in the Library's Markdown editor,
    counts as a terminal too, since its standard keymap binds the same
    chords to emacs motions, such as Ctrl-N for the next line. Off a Mac it
    binds none of them, so they reach the Factory from there. */
export function factoryTerminalOwnsControl(event: KeyboardEvent): boolean {
  if (!event.ctrlKey || event.metaKey) return false;
  if (!usesMacShortcuts()) return !event.shiftKey && factoryTerminalTakesShift(event);
  const source = event.composedPath()[0] ?? event.target;
  const target = source instanceof Element ? source : document.activeElement;
  return !!target?.closest('.xterm, .factory-agent__terminal, .factory-workspace__terminal, .cm-content');
}

/** Whether `focused` is in a terminal that owns plain Ctrl chords, Ctrl+W among
    them: off a Mac alone, since a Mac closes the tab with Command+W. */
export function terminalOwnsCtrlKeys(focused: EventTarget | null): boolean {
  return !usesMacShortcuts() && isTerminalTarget(focused);
}

/* The Factory's keys that type another character with Shift, by their place,
   unless a layout has a Latin letter there, as bepo has W and Z at the brackets. */
const SHIFTED_KEYS: ReadonlyMap<string, string> = new Map([
  ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['BracketLeft', '['], ['BracketRight', ']'],
]);

/** The key of a Factory chord, in lower case, the same with Shift as without.
    Off a Mac a letter reads as the app menu reads it (shortcutKey), since a
    Cyrillic layout types its own letters with Ctrl too. An input method's
    press, whose keyCode is 229, is no letter. */
export function factoryChordKey(event: KeyboardEvent): string {
  const shifted = event.shiftKey && !/^[a-z]$/i.test(event.key) && SHIFTED_KEYS.get(event.code);
  if (shifted) return shifted;
  return usesMacShortcuts() || event.keyCode === 229 ? event.key.toLowerCase() : shortcutKey(event);
}

/** Whether a press is a letter chord with plain Ctrl in a terminal off a Mac,
    which belongs to the process. The app menu closes the window on Ctrl+W,
    quits on Ctrl+Q and reloads on Ctrl+R. It reads the letter from the
    keyCode, as xterm and the menu do, so a mark at a letter's place, such as
    Dvorak's semicolon, is none, and a character AltGr types is none. */
export function terminalOwnsLetterChord(event: KeyboardEvent): boolean {
  return !usesMacShortcuts() && !event.altKey && !event.getModifierState('AltGraph') && factoryTerminalOwnsControl(event)
    && event.keyCode >= 65 && event.keyCode <= 90;
}

/* The letters the Markdown editor's keymap binds with Mod for formatting:
   bold, italic, code and link. */
const EDITOR_FORMAT_KEYS: ReadonlySet<string> = new Set(['b', 'i', 'e', 'k']);

/** A format chord, Cmd or Ctrl with one of the Markdown editor's format
    letters, belongs to the editor while the key comes from inside its
    editable content, on every platform. A read-only editor's content has
    contenteditable="false", and there the Factory keeps its keys. */
export function factoryEditorOwnsFormatKey(event: KeyboardEvent): boolean {
  if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return false;
  if (!EDITOR_FORMAT_KEYS.has(factoryChordKey(event))) return false;
  const source = event.composedPath()[0] ?? event.target;
  const target = source instanceof Element ? source : document.activeElement;
  return target?.closest('.cm-content')?.getAttribute('contenteditable') === 'true';
}

/* Text entry, including a terminal's input surface, owns its keystrokes. A
   row checkbox remains part of the list's keyboard navigation. */
export function isFactoryField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('textarea, select, [role="textbox"], [role="combobox"], .xterm, .factory-agent__terminal')) return true;
  if (target.closest('input:not([type="checkbox"]):not([type="button"]):not([type="submit"]):not([type="reset"])')) return true;
  const editable = target.closest('[contenteditable]');
  return !!editable && editable.getAttribute('contenteditable')?.toLowerCase() !== 'false';
}

/** Factory's own navigation outside its view: the key bar, the mode
    switcher, the side bar and the destinations. */
export const FACTORY_NAV = '[data-factory-key-bar], .workspace-mode-switcher, .factory-sidebar, [data-factory-inbox-sidebar], [data-factory-destination]';

const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"]';

export function isVisibleKeyTarget(element: Element): boolean {
  if (element.closest(HIDDEN)) return false;
  if (element.checkVisibility) return element.checkVisibility({ checkVisibilityCSS: true });
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

/** A nonmodal dialog owns keys only while focus is inside it. A dialog with
    the attribute `exceptWith` owns none. */
export function dialogOwnsFactoryKeys(target: EventTarget | null, exceptWith?: string): boolean {
  const counts = (dialog: Element | null | undefined) => !!dialog && !(exceptWith && dialog.hasAttribute(exceptWith));
  if (target instanceof Element && counts(target.closest(DIALOG))) return true;
  if (counts(document.activeElement?.closest(DIALOG))) return true;
  return Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]')).some(element => counts(element) &&
    (element.getAttribute('aria-modal') === 'true' || element.matches(':modal')) && isVisibleKeyTarget(element));
}

export function acceptsFactoryShortcut(event: KeyboardEvent, allowRepeat = false): boolean {
  if (event.defaultPrevented || (event.repeat && !allowRepeat) || event.isComposing || event.keyCode === 229) return false;
  const target = event.composedPath()[0] ?? event.target;
  if (isFactoryField(target) || isFactoryField(document.activeElement)) return false;
  if (target instanceof Element && target.closest(HIDDEN + ', [role="menu"], [role="listbox"]')) return false;
  return !dialogOwnsFactoryKeys(target);
}

/** Runs `remind` for a plain Z in a Library page, and keeps the key from the
    handlers above. */
export function remindOnZ(event: ReactKeyboardEvent, remind: () => void) {
  if (event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey
    || !acceptsFactoryShortcut(event.nativeEvent)) return;
  event.preventDefault();
  event.stopPropagation();
  remind();
}
