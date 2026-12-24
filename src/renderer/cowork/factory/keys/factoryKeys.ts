import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { usesMacShortcuts } from '../../lib/shortcutLabel';

/** On a Mac, Control chords belong to a surface that runs a line editor of
    its own, and only Command chords reach the Factory's shortcuts. A terminal
    is one such surface: Ctrl-B and Ctrl-N move in the shell's line editor.
    CodeMirror's content (.cm-content), as in the Library's Markdown editor,
    counts as a terminal here too, since its standard keymap binds the same
    chords to emacs motions, such as Ctrl-N for the next line. */
export function factoryTerminalOwnsControl(event: KeyboardEvent): boolean {
  if (!event.ctrlKey || event.metaKey || !usesMacShortcuts()) return false;
  const source = event.composedPath()[0] ?? event.target;
  const target = source instanceof Element ? source : document.activeElement;
  return !!target?.closest('.xterm, .factory-agent__terminal, .factory-workspace__terminal, .cm-content');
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
  if (!EDITOR_FORMAT_KEYS.has(event.key.toLowerCase())) return false;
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

/** A nonmodal dialog owns keys only while focus is inside it. */
export function dialogOwnsFactoryKeys(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest(DIALOG)) return true;
  if (document.activeElement?.closest(DIALOG)) return true;
  return Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]')).some(element =>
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
