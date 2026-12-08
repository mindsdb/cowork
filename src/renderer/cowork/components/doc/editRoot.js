// The editable root over a tab's blocks (see crossEdit.js). With one root the
// browser sends every key, input and paste to the root and keeps the focus on
// it, so this hands each event to the leaf the caret is in, and tells a leaf
// when the caret comes into it and leaves it: the leaves see no focus or blur
// of their own. An edit over a selection that spans leaves goes to `onCross`.
import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { formatShortcut } from './canvasOps';
import { placeCaret } from './caret';
import { editingHost, leafOf, selectionSpan } from './crossEdit';

/** What a leaf registers with: `register(el, handlersRef)` and `hasCaret(el)`; null outside a root. */
export const EditRootContext = createContext(null);
export const useEditRoot = () => useContext(EditRootContext);

const EMPTY = {};
// What a click in a non-editable part of the page still belongs to.
const CONTROLS = 'button, a[href], input, textarea, select, label, [role="button"], [role="checkbox"], [role="menuitem"], [tabindex], svg[role]';

/**
 * `onCross({ kind, text, range })` takes an edit over a selection across
 * leaves: kind 'replace' (typing, deleting, cutting; `text` replaces the
 * selection), 'split' (Enter) or 'paste' (`text` is what was pasted).
 * Returns `{ context, rootProps }`: the value for EditRootContext and the
 * root element's key, input, paste and mouse-down handlers.
 */
export function useEditableRoot(rootRef, { enabled, onCross }) {
  const leaves = useRef(new Map());
  const current = useRef(null);
  const cross = useRef(onCross);
  useLayoutEffect(() => { cross.current = onCross; });
  const emit = (kind, range, text = '') => cross.current({ kind, text, range });

  /** `el` if it is a leaf registered here, else null. */
  const known = (el) => (el && leaves.current.has(el) ? el : null);
  const handlersOf = (el) => leaves.current.get(el)?.current;
  const moveCaretTo = (to) => {
    const from = current.current;
    if (from === to) return;
    current.current = to;
    if (from) handlersOf(from)?.blur();
    if (to) handlersOf(to)?.focus();
  };

  const context = useMemo(() => ({
    register(el, handlersRef) {
      leaves.current.set(el, handlersRef);
      return () => {
        leaves.current.delete(el);
        if (current.current === el) current.current = null;
      };
    },
    hasCaret: (el) => current.current === el,
  }), []);

  /** The root's own events: one from a table cell or a code block in the page is not. */
  const ours = (e) => editingHost(e.target, rootRef.current) === rootRef.current;

  /** The leaf an event is for: the one it was sent to, else the one the caret is in. */
  const leafFor = (e, span) => known(leafOf(e.target)) ?? known(span.leaf);

  // Before paint, like the leaves' registration: no input may reach the root unguarded.
  /**
   * Bring the caret's leaf up to date with the live selection. selectionchange
   * comes as a task of its own, after a key typed right behind a click or an
   * Enter: every event syncs first, so it never goes to the leaf before.
   */
  const sync = () => {
    const root = rootRef.current;
    const active = document.activeElement;
    if (!root || !active || !root.contains(active)) return null;
    const span = selectionSpan(root);
    // A leaf focused on its own (a test DOM) keeps the caret while its selection catches up.
    moveCaretTo(known(span.leaf) ?? (span.cross ? null : known(active)));
    return span;
  };

  // Only refs are read in here, so it attaches once per root.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return undefined;
    const caretMoved = () => { sync(); };
    const onFocusIn = (e) => {
      const leaf = known(leafOf(e.target));
      if (leaf) moveCaretTo(leaf);
      else caretMoved();
    };
    const onFocusOut = (e) => {
      if (!root.contains(e.relatedTarget)) moveCaretTo(null);
    };
    // A drag that starts in the page: its drop is refused, a drop from elsewhere lands in one field.
    let dragging = false;
    const onDragStart = () => { dragging = true; };
    const onDragEnd = () => { dragging = false; };
    // Every edit of the root's text passes here, keyboard or not (cut, the Edit
    // menu, a phone's keyboard): over a selection across leaves it becomes ops.
    const onBeforeInput = (e) => {
      const type = e.inputType || '';
      if (type.startsWith('history') || !ours(e)) return;
      if (type === 'deleteByDrag' || type === 'insertFromDrop') {
        // Text dragged within the page would move under React's feet; text
        // dropped from elsewhere lands only inside one field.
        const at = e.getTargetRanges?.()[0];
        const leaf = at && known(leafOf(at.startContainer));
        if (dragging || type === 'deleteByDrag' || !leaf || !leaf.contains(at.endContainer)) e.preventDefault();
        return;
      }
      const span = sync() ?? selectionSpan(root);
      if (span.cross) {
        e.preventDefault();
        if (type === 'insertParagraph') emit('split', span.range);
        else if (type.startsWith('delete')) emit('replace', span.range);
        else if (type.startsWith('insert') && type !== 'insertCompositionText' && type !== 'insertFromPaste') {
          emit('replace', span.range, e.data ?? e.dataTransfer?.getData('text/plain') ?? '');
        }
        return;
      }
      const leaf = leafFor(e, span);
      // A caret between blocks types into no field.
      if (!leaf) { e.preventDefault(); return; }
      // Enter is the leaf's own key handler's; the browser would split the leaf itself.
      if (type === 'insertParagraph') { e.preventDefault(); return; }
      if (type === 'insertLineBreak' && handlersOf(leaf)?.singleLine) { e.preventDefault(); return; }
      if (type.startsWith('delete')) {
        // A delete at a leaf's edge would join it to its neighbour's markup: the
        // leaf's key handler merges blocks as ops, or nothing happens.
        const ranges = e.getTargetRanges?.() || [];
        if (ranges.some((r) => !leaf.contains(r.startContainer) || !leaf.contains(r.endContainer))) e.preventDefault();
      }
    };
    document.addEventListener('selectionchange', caretMoved);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('beforeinput', onBeforeInput);
    root.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragend', onDragEnd);
    return () => {
      root.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragend', onDragEnd);
      document.removeEventListener('selectionchange', caretMoved);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('beforeinput', onBeforeInput);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, rootRef]);

  const onKeyDown = (e) => {
    // Not a return on defaultPrevented: the pane takes Cmd+B, I and K from the
    // app's shortcuts that way, and the leaf still formats with them.
    if (!ours(e)) return;
    const span = sync() ?? selectionSpan(rootRef.current);
    if (span.cross) {
      // A composition cannot be cancelled: the selection goes before it starts.
      if (e.isComposing || e.keyCode === 229) emit('replace', span.range);
      // No formatting or indenting across blocks; the edits are beforeinput's.
      else if (e.key === 'Tab' || formatShortcut(e)) e.preventDefault();
      return;
    }
    const leaf = leafFor(e, span);
    if (!leaf) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a' && span.range?.toString() !== leaf.textContent) {
      // Select all takes the block's text first, then everything.
      e.preventDefault();
      placeCaret(leaf, 'all');
      return;
    }
    handlersOf(leaf)?.keyDown(e);
  };

  // A click on a list mark, a callout's icon or a block's empty margin is not on
  // text: the browser would put the caret at the first spot it can edit, the
  // top of the page. It goes to the start of that block's text instead; a click
  // on a non-text block takes the caret out of the page, as before the root.
  const onMouseDown = (e) => {
    const root = rootRef.current;
    const island = e.button === 0 ? e.target.closest?.('[contenteditable="false"]') : null;
    if (!island || !root.contains(island) || leafOf(island)) return;
    const own = e.target.closest('[contenteditable="true"]');
    if ((own && island.contains(own)) || e.target.closest(CONTROLS)) return;
    e.preventDefault();
    const leaf = known(island.closest('[data-block-id]')?.querySelector('[data-doc-leaf="text"]'));
    if (leaf) placeCaret(leaf, 'start');
    else if (document.activeElement === root) root.blur();
  };

  const onInput = (e) => {
    if (!ours(e)) return;
    sync();
    const leaf = known(leafOf(e.target)) ?? current.current;
    if (leaf) handlersOf(leaf)?.input(e);
  };

  const onPaste = (e) => {
    if (!ours(e)) return;
    const span = sync() ?? selectionSpan(rootRef.current);
    if (span.cross) {
      e.preventDefault();
      emit('paste', span.range, e.clipboardData?.getData('text/plain') ?? '');
      return;
    }
    const leaf = leafFor(e, span);
    if (leaf) handlersOf(leaf)?.paste(e);
    else e.preventDefault();
  };

  return { context: enabled ? context : null, rootProps: enabled ? { onKeyDown, onInput, onPaste, onMouseDown } : EMPTY };
}
