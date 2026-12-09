import { usesMacShortcuts } from '../../lib/shortcutLabel';

/** Control chords in a Mac terminal belong to the shell's line editor. */
export function factoryTerminalOwnsControl(event: KeyboardEvent): boolean {
  if (!event.ctrlKey || event.metaKey || !usesMacShortcuts()) return false;
  const source = event.composedPath()[0] ?? event.target;
  const target = source instanceof Element ? source : document.activeElement;
  return !!target?.closest('.xterm, .factory-agent__terminal, .factory-workspace__terminal');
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
