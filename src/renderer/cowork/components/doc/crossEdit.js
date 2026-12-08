// One editable root over a tab's blocks, so a selection can run from the middle
// of one block into another: a selection that starts inside an editable element
// cannot leave it, so blocks that were each their own editable could only ever
// be selected one at a time. Each text field is a leaf inside the root (marked
// `data-doc-leaf` with its field, `text` or `title`); everything else in the page
// is contenteditable="false". The browser is never left to edit across leaves:
// an edit over a selection that spans them becomes doc ops here.
import { htmlToInline } from './docModel';

export const LEAF = '[data-doc-leaf]';

const elementOf = (node) => (node && (node.nodeType === 1 ? node : node.parentElement)) || null;

/** The leaf (text field) `node` sits in, or null. */
export function leafOf(node) {
  return elementOf(node)?.closest(LEAF) || null;
}

/** The element the focus goes to for `el`: the outermost editable it inherits editing from. */
export function editingHost(el) {
  let host = el;
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const v = p.getAttribute('contenteditable');
    if (v === null) continue;
    if (v === 'false') break;
    host = p;
  }
  return host;
}

/**
 * Where the selection is within `root`: `{ leaf, range }` when it sits in one
 * leaf, `{ cross: true, range }` when it spans past one, `{ range }` for a
 * caret outside every leaf, `{}` when it is not in the root.
 */
export function selectionSpan(root, sel = typeof window !== 'undefined' ? window.getSelection() : null) {
  if (!root || !sel || sel.rangeCount === 0) return {};
  const range = sel.getRangeAt(0);
  // A table cell or a code block in the page is an editable of its own: its selections are its own.
  if (editingHost(elementOf(range.commonAncestorContainer)) !== root) return {};
  const start = leafOf(range.startContainer);
  if (start && start === leafOf(range.endContainer)) return { leaf: start, range };
  if (range.collapsed) return { range };
  return { cross: true, range };
}

/** Inline Markdown of what `range` holds. */
function inlineOf(range) {
  const wrap = document.createElement('div');
  wrap.appendChild(range.cloneContents());
  return htmlToInline(wrap);
}

/** Inline Markdown of typed text: its marks escaped, as the leaf would serialise them. */
export function inlineOfText(text) {
  const wrap = document.createElement('div');
  wrap.textContent = text;
  return htmlToInline(wrap);
}

function covers(range, el) {
  const r = document.createRange();
  r.selectNode(el);
  return range.compareBoundaryPoints(Range.START_TO_START, r) <= 0 && range.compareBoundaryPoints(Range.END_TO_END, r) >= 0;
}

const blockIdOf = (el) => el.closest('[data-block-id]')?.dataset.blockId;

/**
 * The doc change for an edit over `range`, a selection across blocks in `root`:
 * the selection goes and plain `text` (maybe empty) takes its place.
 * `split` (Enter) keeps the last block apart, with what followed the selection,
 * instead of joining it to the first. Blocks the selection covers whole go.
 *
 * Returns `{ ops, write, discard, focus }` for DocCanvas's perform: `write` the
 * text fields to set on the page now, `discard` the blocks whose typed text no
 * longer counts, `focus` where the caret goes; null when nothing changes.
 */
export function crossEditPlan(root, range, { text = '', split = false } = {}) {
  const leaves = [...root.querySelectorAll(LEAF)].filter((el) => range.intersectsNode(el));
  const startLeaf = leafOf(range.startContainer);
  const endLeaf = leafOf(range.endContainer);
  const first = startLeaf && leaves.includes(startLeaf) ? startLeaf : leaves[0];
  const last = endLeaf && leaves.includes(endLeaf) ? endLeaf : leaves.at(-1);
  const covered = [...root.querySelectorAll('[data-block-id]')].filter((el) => covers(range, el)).map((el) => el.dataset.blockId);

  if (!first) {
    return covered.length ? { ops: [{ op: 'delete', target: covered }], write: [], discard: covered, focus: null } : null;
  }

  const headRange = document.createRange();
  headRange.selectNodeContents(first);
  if (first === startLeaf) headRange.setEnd(range.startContainer, range.startOffset);
  else headRange.collapse(true);
  const tailRange = document.createRange();
  tailRange.selectNodeContents(last);
  const endInLast = last === endLeaf;
  if (endInLast) tailRange.setStart(range.endContainer, range.endOffset);
  else tailRange.collapse(false);

  const head = inlineOf(headRange);
  const tail = inlineOf(tailRange);
  const typed = text ? inlineOfText(text) : '';
  const caret = headRange.toString().length + text.length;
  const a = { id: blockIdOf(first), field: first.dataset.docLeaf };
  const z = { id: blockIdOf(last), field: last.dataset.docLeaf };

  const ops = [];
  const write = [];
  const drop = new Set(covered.filter((id) => id !== a.id && id !== z.id));
  let focus = { id: a.id, field: a.field, where: caret };

  const set = (who, value) => {
    const prior = ops.find((op) => op.op === 'update' && op.id === who.id);
    if (prior) prior.set[who.field] = value;
    else ops.push({ op: 'update', id: who.id, set: { [who.field]: value } });
    write.push({ id: who.id, field: who.field, text: value });
  };

  if (first === last) {
    set(a, head + typed + tail);
  } else if (a.id === z.id) {
    // A callout's title and its body: two fields of one block, each keeps its side.
    set(a, head + typed);
    set(z, tail);
    if (split) focus = { id: z.id, field: z.field, where: 0 };
  } else if (!endInLast || (z.field === 'text' && !split)) {
    // The last block joins the first (or was selected to its end): it goes.
    set(a, head + typed + (endInLast ? tail : ''));
    drop.add(z.id);
  } else {
    set(a, head + typed);
    set(z, tail);
    if (split) focus = { id: z.id, field: z.field, where: 0 };
  }
  if (drop.size) ops.push({ op: 'delete', target: [...drop] });
  return { ops, write, discard: [...drop], focus, first: a.id };
}

