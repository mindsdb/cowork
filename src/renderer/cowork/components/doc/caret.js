// Caret and selection helpers for contentEditable blocks.
import { htmlToInline, rangeToInline } from './docModel';
import { editingHost } from './crossEdit';

function selectionIn(el) {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  return { sel, range };
}

/** Plain-text offset of the caret within `el` (selection start). */
export function caretOffset(el) {
  const hit = selectionIn(el);
  if (!hit) return null;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(hit.range.startContainer, hit.range.startOffset);
  return pre.toString().length;
}

export function caretState(el) {
  const hit = selectionIn(el);
  if (!hit) return { has: false, collapsed: true, atStart: false, atEnd: false };
  const len = (el.textContent || '').length;
  const start = caretOffset(el);
  const endRange = document.createRange();
  endRange.selectNodeContents(el);
  endRange.setEnd(hit.range.endContainer, hit.range.endOffset);
  const end = endRange.toString().length;
  return { has: true, collapsed: hit.range.collapsed, atStart: start === 0 && hit.range.collapsed, atEnd: end === len && hit.range.collapsed, start, end, len };
}

/** Is the caret on the first / last visual line of `el`? (for ArrowUp/Down hops) */
export function caretOnEdgeLine(el, edge) {
  const hit = selectionIn(el);
  if (!hit || !hit.range.collapsed) return false;
  const rects = hit.range.getClientRects();
  const box = el.getBoundingClientRect();
  const rect = rects.length ? rects[0] : null;
  if (!rect || (rect.top === 0 && rect.bottom === 0)) {
    const s = caretState(el);
    return edge === 'top' ? s.atStart : s.atEnd;
  }
  const lineH = parseFloat(getComputedStyle(el).lineHeight) || 22;
  return edge === 'top' ? rect.top - box.top < lineH * 0.8 : box.bottom - rect.bottom < lineH * 0.8;
}

/** Inline Markdown before and after the caret (selection is deleted first). */
export function splitAtCaret(el) {
  const hit = selectionIn(el);
  if (!hit) return { before: htmlToInline(el), after: '' };
  if (!hit.range.collapsed) hit.range.deleteContents();
  const head = document.createRange();
  head.selectNodeContents(el);
  head.setEnd(hit.range.startContainer, hit.range.startOffset);
  const tail = document.createRange();
  tail.selectNodeContents(el);
  tail.setStart(hit.range.startContainer, hit.range.startOffset);
  return { before: rangeToInline(head), after: rangeToInline(tail) };
}

/**
 * Focus a text field. One inside the canvas's editable root takes no focus of
 * its own (a real browser ignores it): the root does.
 */
export function focusField(el) {
  el.focus({ preventScroll: true });
  if (document.activeElement !== el) editingHost(el)?.focus({ preventScroll: true });
}

/** Place the caret at 'start' | 'end' | a plain-text offset, or select it 'all'. */
export function placeCaret(el, where = 'end') {
  if (!el) return;
  focusField(el);
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  if (where === 'all') {
    range.selectNodeContents(el);
  } else if (where === 'start' || where === 0) {
    range.selectNodeContents(el);
    range.collapse(true);
  } else if (where === 'end' || typeof where !== 'number') {
    range.selectNodeContents(el);
    range.collapse(false);
  } else {
    let remaining = where;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    let placed = false;
    while (node) {
      const len = node.nodeValue.length;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= len;
      node = walker.nextNode();
    }
    if (!placed) {
      range.selectNodeContents(el);
      range.collapse(false);
    }
  }
  sel.removeAllRanges();
  sel.addRange(range);
  const rect = el.getBoundingClientRect();
  const scroller = el.closest('.doc-scroll');
  if (scroller) {
    const box = scroller.getBoundingClientRect();
    if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) el.scrollIntoView({ block: 'nearest' });
  }
}

/** The node and offset in `el` at the plain-text offset `at`. */
function pointAt(el, at) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { length } = node.nodeValue;
    if (left <= length) return [node, left];
    left -= length;
  }
  return [el, el.childNodes.length];
}

/** Whether keys go to the page `el` is in. The selection says nothing of it: it stays there when a button is clicked. */
export function hasFocus(el) {
  const active = document.activeElement;
  return !!active && active !== document.body && active.contains(el);
}

/**
 * Run `write`, which replaces what `el` holds, and put each end of the selection
 * that was in it at `moved(offset, after)`. `after`: words put in exactly there stay
 * before it, as at the start of selected words. The scroll stays as it is, and so does the focus:
 * setting the selection would take it, so it is only set where the focus already is.
 */
export function keepSelection(el, write, moved) {
  const sel = window.getSelection();
  const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
  const ends = !range ? [] : [[sel.anchorNode, sel.anchorOffset], [sel.focusNode, sel.focusOffset]].map(([node, offset]) => {
    if (!el.contains(node)) return { point: [node, offset] };
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(node, offset);
    return { at: before.toString().length, after: !range.collapsed && node === range.startContainer && offset === range.startOffset };
  });
  write();
  if (!ends.some((end) => 'at' in end) || !hasFocus(el)) return;
  const [[anchor, from], [focus, to]] = ends.map((end) => end.point ?? pointAt(el, moved(end.at, end.after)));
  sel.setBaseAndExtent(anchor, from, focus, to);
}

/** Wrap the current selection (inside `el`) in an inline element. */
export function wrapSelection(el, tag, attrs = {}) {
  const hit = selectionIn(el);
  if (!hit || hit.range.collapsed) return false;
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  try {
    node.appendChild(hit.range.extractContents());
    hit.range.insertNode(node);
    hit.sel.removeAllRanges();
    const after = document.createRange();
    after.selectNodeContents(node);
    hit.sel.addRange(after);
    return true;
  } catch {
    return false;
  }
}

const COMMANDS = { bold: 'bold', italic: 'italic', strike: 'strikeThrough' };

/** Bold, italic, strike or code on the selection inside `el`, as an edit the editable commits. */
export function applyInlineFormat(kind, el) {
  if (kind !== 'code') {
    document.execCommand(COMMANDS[kind]);
    return;
  }
  // No browser command for code: wrap by hand and say the text changed.
  if (wrapSelection(el, 'code')) el.dispatchEvent(new Event('input', { bubbles: true }));
}
