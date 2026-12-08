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

/**
 * `onCross({ kind, text, range })` takes an edit over a selection across
 * leaves: kind 'replace' (typing, deleting, cutting; `text` replaces the
 * selection), 'split' (Enter) or 'paste' (`text` is what was pasted).
 * Returns `{ context, rootProps }`: the value for EditRootContext and the
 * root element's key, input and paste handlers.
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
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return undefined;
    const caretMoved = () => {
      const active = document.activeElement;
      if (!active || !root.contains(active)) return;
      const span = selectionSpan(root);
      // A leaf focused on its own (a test DOM) keeps the caret while its selection catches up.
      moveCaretTo(known(span.leaf) ?? (span.cross ? null : known(active)));
    };
    const onFocusIn = (e) => {
      const leaf = known(leafOf(e.target));
      if (leaf) moveCaretTo(leaf);
      else caretMoved();
    };
    const onFocusOut = (e) => {
      if (!root.contains(e.relatedTarget)) moveCaretTo(null);
    };
    // Every edit of the root's text passes here, keyboard or not (cut, the Edit
    // menu, a phone's keyboard): over a selection across leaves it becomes ops.
    const onBeforeInput = (e) => {
      const type = e.inputType || '';
      if (type.startsWith('history') || !ours(e)) return;
      if (type === 'insertFromDrop' || type === 'deleteByDrag') {
        // Text dragged within the page would move under React's feet.
        e.preventDefault();
        return;
      }
      const span = selectionSpan(root);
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
    return () => {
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
    const span = selectionSpan(rootRef.current);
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

  const onInput = (e) => {
    if (!ours(e)) return;
    // The caret is where it was at the key that typed this.
    const leaf = known(leafOf(e.target)) ?? current.current;
    if (leaf) handlersOf(leaf)?.input(e);
  };

  const onPaste = (e) => {
    if (!ours(e)) return;
    const span = selectionSpan(rootRef.current);
    if (span.cross) {
      e.preventDefault();
      emit('paste', span.range, e.clipboardData?.getData('text/plain') ?? '');
      return;
    }
    const leaf = leafFor(e, span);
    if (leaf) handlersOf(leaf)?.paste(e);
    else e.preventDefault();
  };

  return { context: enabled ? context : null, rootProps: enabled ? { onKeyDown, onInput, onPaste } : EMPTY };
}
