// The editable root over a tab's blocks (see crossEdit.js). With one root the
// browser sends every key, input and paste to the root and keeps the focus on
// it, so this hands each event to the leaf the caret is in, and tells a leaf
// when the caret comes into it and leaves it: the leaves see no focus or blur
// of their own. An edit over a selection that spans leaves goes to `onCross`.
import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { formatShortcut } from './canvasOps';
import { placeCaret } from './caret';
import { editingHost, elementOf, leafOf, selectionSpan } from './crossEdit';

/** What a leaf registers with: `register(el, handlersRef)` and `hasCaret(el)`; null outside a root.
 * @typedef {{ register: (el: HTMLElement, handlersRef: import('react').RefObject<object>) => () => void, hasCaret: (el: HTMLElement) => boolean }} EditRoot */
export const EditRootContext = createContext(/** @type {EditRoot | null} */ (null));
export const useEditRoot = () => useContext(EditRootContext);

const EMPTY = {};
const TABBABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
// What a click in a non-editable part of the page still belongs to.
const CONTROLS = 'button, a[href], input, textarea, select, label, [role="button"], [role="checkbox"], [role="menuitem"], [tabindex], svg[role]';

/**
 * `onCross({ kind, text, range, files })` takes an edit over a selection
 * across leaves: kind 'replace' (typing, deleting, cutting; `text` replaces
 * the selection), 'split' (Enter) or 'paste' (`text` is what was pasted,
 * `files` the images on the clipboard).
 * Returns `{ context, rootProps }`: the value for EditRootContext and the
 * root element's key, mouse, input, paste and cut handlers.
 */
export function useEditableRoot(rootRef, { enabled, onCross }) {
  const leaves = useRef(new Map());
  const current = useRef(/** @type {HTMLElement | null} */ (null));
  const cross = useRef(onCross);
  useLayoutEffect(() => { cross.current = onCross; });
  const emit = (kind, range, text = '', files = []) => cross.current({ kind, text, range, files });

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

  /**
   * The root's own events: one from a table cell or a code block in the page is
   * not, nor one from a control that is not text (the to-do box), whatever it sits under.
   */
  const ours = (e) => {
    const root = rootRef.current;
    const island = e.target.closest?.('[contenteditable="false"]');
    if (island && root?.contains(island) && !leafOf(island)) return false;
    return editingHost(e.target, root) === root;
  };

  /** The leaf an event is for: the one it was sent to, else the one the caret is in. */
  const leafFor = (e, span) => known(leafOf(e.target)) ?? known(span.leaf);

  /**
   * Bring the caret's leaf up to date with the live selection. selectionchange
   * comes as a task of its own, after a key typed right behind a click or an
   * Enter: every event syncs first, so it never goes to the leaf before. A
   * caret the browser left outside every field (beside a to-do box) goes into
   * its block's text, at the side it was on; the span then says `moved`.
   */
  const sync = () => {
    const root = rootRef.current;
    const active = document.activeElement;
    if (!root || !active || !root.contains(active)) return null;
    let span = selectionSpan(root);
    // A control or a table cell in the page has the focus: no field has the caret.
    if (active !== root && !known(active)) {
      moveCaretTo(null);
      return span;
    }
    const into = active === root && span.range && !span.leaf && !span.cross ? fieldBeside(root, span.range) : null;
    if (into) {
      placeCaret(into.leaf, into.where);
      span = { ...selectionSpan(root), moved: true };
    }
    // A leaf focused on its own (a test DOM) keeps the caret while its selection catches up.
    moveCaretTo(known(span.leaf) ?? (span.cross ? null : known(active)));
    return span;
  };

  /** The text field of the block a stray caret is in, and the side of it the caret is on. */
  const fieldBeside = (root, range) => {
    const block = elementOf(range.startContainer)?.closest('[data-block-id]');
    const leaf = block && root.contains(block) ? known(block.querySelector('[data-doc-leaf="text"]')) : null;
    if (!leaf) return null;
    const all = document.createRange();
    all.selectNodeContents(leaf);
    return { leaf, where: range.compareBoundaryPoints(Range.START_TO_START, all) <= 0 ? 'start' : 'end' };
  };

  // Before paint, like the leaves' registration: no input may reach the root
  // unguarded. Only refs are read in here, so it attaches once per root.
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
    // Reset by any drag's end, and by the next press: a dragend from a node that
    // left the page meanwhile (an agent's edit) never reaches the document.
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
        else if (type === 'insertLineBreak') emit('replace', span.range, '\n');
        else if (type.startsWith('delete')) emit('replace', span.range);
        else if (type.startsWith('insert') && type !== 'insertCompositionText' && type !== 'insertFromPaste') {
          emit('replace', span.range, e.data ?? e.dataTransfer?.getData('text/plain') ?? '');
        }
        return;
      }
      const leaf = leafFor(e, span);
      // A caret between blocks types into no field.
      if (!leaf) { e.preventDefault(); return; }
      if (span.moved) {
        // The browser would still type where the caret was: type it where it is now.
        e.preventDefault();
        if ((type === 'insertText' || type === 'insertReplacementText') && e.data) document.execCommand('insertText', false, e.data);
        return;
      }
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
    // An input method may start composing with no keydown 229 first (a phone's keyboard).
    const onCompositionStart = () => {
      const span = selectionSpan(root);
      if (span.cross) emit('replace', span.range);
    };
    document.addEventListener('selectionchange', caretMoved);
    root.addEventListener('compositionstart', onCompositionStart);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('beforeinput', onBeforeInput);
    root.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragend', onDragEnd);
    document.addEventListener('mousedown', onDragEnd, true);
    return () => {
      document.removeEventListener('mousedown', onDragEnd, true);
      root.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragend', onDragEnd);
      document.removeEventListener('selectionchange', caretMoved);
      root.removeEventListener('compositionstart', onCompositionStart);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('beforeinput', onBeforeInput);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, rootRef]);

  const onKeyDown = (e) => {
    const root = rootRef.current;
    const plainTab = e.key === 'Tab' && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (plainTab && e.target !== root && !leafOf(e.target) && root.contains(e.target)) {
      // From a control in the page the browser's own Tab can land on the root,
      // which then sends it straight back: step past the root instead.
      if (tabFrom(e.target, e.shiftKey, root)) e.preventDefault();
      return;
    }
    // Not a return on defaultPrevented: the pane takes Cmd+B, I and K from the
    // app's shortcuts that way, and the leaf still formats with them.
    const selectAll = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a';
    if (!ours(e)) {
      // A field of its own in a block (a table's cell) keeps select-all to
      // itself: the browser would take the whole doc, for the next key to replace.
      const host = editingHost(e.target, root);
      if (selectAll && host && host !== root && host.isContentEditable) {
        e.preventDefault();
        placeCaret(host, 'all');
      }
      return;
    }
    const span = sync() ?? selectionSpan(root);
    if (span.cross) {
      // A composition cannot be cancelled: the selection goes before it starts.
      if (e.isComposing || e.keyCode === 229) emit('replace', span.range);
      // No formatting or indenting across blocks; the edits are beforeinput's.
      else if (e.key === 'Tab' || formatShortcut(e)) e.preventDefault();
      return;
    }
    const leaf = leafFor(e, span);
    if (!leaf) return;
    if (selectAll && span.range?.toString() !== leaf.textContent) {
      // Select all takes the block's text first, then everything.
      e.preventDefault();
      placeCaret(leaf, 'all');
      return;
    }
    handlersOf(leaf)?.keyDown(e);
    // Tab the block did not take moves on from the caret's block. Left to the
    // browser it starts from the root, which is where the focus is: the top.
    if (plainTab && !e.defaultPrevented) {
      e.preventDefault();
      tabFrom(leaf, e.shiftKey, root);
    }
  };

  // A click on a list mark, a callout's icon or a block's empty margin is not on
  // text: the browser would put the caret at the first spot it can edit, the
  // top of the page. It goes to the start of that block's text instead; a click
  // on a non-text block takes the caret out of the page, as before the root.
  // So text outside every field (a chart's labels) is not selected by mouse,
  // nor a field that is not editable now (a block the agent is editing): the
  // browser would put the caret in the next field, and typing would go there.
  const onMouseDown = (e) => {
    const root = rootRef.current;
    if (e.button === 0 && e.detail >= 3 && known(leafOf(e.target))) {
      // A triple-click (and a fourth) takes the block's text. Left to the browser, the gutter
      // at each block's start collapses it to the start of the block.
      e.preventDefault();
      placeCaret(leafOf(e.target), 'all');
      return;
    }
    const island = e.button === 0 ? e.target.closest?.('[contenteditable="false"]') : null;
    if (!island || !root.contains(island) || known(leafOf(island))) return;
    const own = e.target.closest('[contenteditable="true"]');
    if ((own && island.contains(own)) || e.target.closest(CONTROLS)) return;
    e.preventDefault();
    const leaf = known(island.closest('[data-block-id]')?.querySelector('[data-doc-leaf="text"]'));
    if (leaf) placeCaret(leaf, 'start');
    else if (document.activeElement === root) root.blur();
  };

  // A double-click past a block's last word selects the break into the next
  // block (a word to the browser, now that one host holds both): keep it in the field clicked.
  const onDoubleClick = (e) => {
    const leaf = known(leafOf(e.target));
    const sel = window.getSelection();
    if (!leaf || !sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (leaf.contains(range.startContainer) && leaf.contains(range.endContainer)) return;
    const kept = range.cloneRange();
    if (!leaf.contains(kept.startContainer)) kept.setStart(leaf, 0);
    if (!leaf.contains(kept.endContainer)) kept.setEnd(leaf, leaf.childNodes.length);
    sel.removeAllRanges();
    sel.addRange(kept);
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
      const images = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      emit('paste', span.range, e.clipboardData?.getData('text/plain') ?? '', images);
      return;
    }
    const leaf = leafFor(e, span);
    if (leaf) handlersOf(leaf)?.paste(e);
    else e.preventDefault();
  };

  // The clipboard gets the selected DOM's plain text, which holds only text
  // blocks whole: a cut across a table, chart, code block or any block that is
  // not text (a divider aside) would delete what it cannot keep.
  const onCut = (e) => {
    if (!ours(e)) return;
    const root = rootRef.current;
    const span = sync() ?? selectionSpan(root);
    const lossy = (el) => !el.closest('.doc-block--divider') && span.range.intersectsNode(el);
    if (span.cross && [...root.querySelectorAll('.doc-island')].some(lossy)) e.preventDefault();
  };

  return { context: enabled ? context : null, rootProps: enabled ? { onKeyDown, onMouseDown, onDoubleClick, onInput, onPaste, onCut } : EMPTY };
}

/**
 * Focus the next (or, `back`, the previous) place Tab stops at after `from`,
 * never the root nor a field in it; false when none takes the focus.
 */
function tabFrom(from, back, root) {
  const all = [...document.querySelectorAll(TABBABLE)].filter((el) => el !== root && !el.closest('[data-doc-leaf]')
    && !el.contains(from) && el.checkVisibility?.() !== false);
  const after = (el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
  for (const to of back ? all.filter((el) => !after(el)).reverse() : all.filter(after)) {
    to.focus();
    if (document.activeElement === to) return true;
  }
  return false;
}
