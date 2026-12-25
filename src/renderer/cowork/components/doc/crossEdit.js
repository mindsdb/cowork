// One editable root over a tab's blocks, so a selection can run from the middle
// of one block into another: a selection that starts inside an editable element
// cannot leave it, so blocks that were each their own editable could only ever
// be selected one at a time. Each text field is a leaf inside the root (marked
// `data-doc-leaf` with its field, `text` or `title`); everything else in it is
// contenteditable="false": the gutter (BlockGutter), list marks, the to-do box
// and the callout icon (TextBlock), and each non-text block's `.doc-island`
// (DocCanvas). The browser is never left to edit across leaves: an edit over a
// selection that spans them becomes doc ops here.
import { oneLine } from './canvasOps';
import { escapeMd, makeBlock, rangeToInline } from './docModel';

export const LEAF = '[data-doc-leaf]';

/** What `range` inside a leaf holds, in the field's own form: a callout's title is plain text, a text field inline Markdown. */
export const leafValue = (field, range) => (field === 'text' ? rangeToInline(range) : range.toString());

/** `node` if it is an element, else its parent element. */
export const elementOf = (node) => (node && (node.nodeType === 1 ? node : node.parentElement)) || null;

/** The leaf (text field) `node` sits in, or null. */
export function leafOf(node) {
  return elementOf(node)?.closest(LEAF) || null;
}

/**
 * The element the focus goes to for `el`: the outermost editable it inherits
 * editing from. `stop`, an editable known to be the outermost, ends the walk early.
 */
export function editingHost(el, stop = null) {
  let host = el;
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const v = p.getAttribute('contenteditable');
    if (v === 'false') break;
    if (v !== null) host = p;
    if (p === stop) break;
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
  if (editingHost(elementOf(range.commonAncestorContainer), root) !== root) return {};
  const start = leafOf(range.startContainer);
  if (start && start === leafOf(range.endContainer)) return { leaf: start, range };
  if (range.collapsed) return { range };
  return { cross: true, range };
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
 * `split` (Enter) keeps what followed the selection in a block of its own,
 * instead of joining it to the first. Blocks the selection covers whole go,
 * and a field it covers whole inside a block that stays (a callout's body
 * after its title) is emptied. A callout's title is plain text, never
 * Markdown, and nothing from another block joins into it.
 *
 * Returns `{ ops, write, focus, first }`: `write` is what each field changed then
 * holds (`{ id, field, text }`), `focus` where the caret goes (`{ id, field, where }`,
 * or null), `first` the block the edit lands in; null when nothing changes.
 * `together` as in canvasOps: a line split or joined is an op of its own.
 */
export function crossEditPlan(root, range, { text = '', split = false, together = false } = {}) {
  const leaves = [...root.querySelectorAll(LEAF)].filter((el) => range.intersectsNode(el));
  const startLeaf = leafOf(range.startContainer);
  const endLeaf = leafOf(range.endContainer);
  const first = startLeaf ?? leaves[0];
  const last = endLeaf ?? leaves.at(-1);
  const covered = [...root.querySelectorAll('[data-block-id]')].filter((el) => covers(range, el)).map((el) => el.dataset.blockId);

  if (!first) return covered.length ? { ops: [{ op: 'delete', target: covered }], write: [], focus: null } : null;

  const headRange = document.createRange();
  headRange.selectNodeContents(first);
  if (first === startLeaf) headRange.setEnd(range.startContainer, range.startOffset);
  else headRange.collapse(true);
  const tailRange = document.createRange();
  tailRange.selectNodeContents(last);
  const endInLast = last === endLeaf;
  if (endInLast) tailRange.setStart(range.endContainer, range.endOffset);
  else tailRange.collapse(false);

  const fieldOf = (el) => ({ id: blockIdOf(el), field: el.dataset.docLeaf });
  const a = fieldOf(first);
  const z = fieldOf(last);
  const plain = (who) => who.field !== 'text';
  // Each side in its own field's form: inline Markdown for text, plain for a title.
  const head = leafValue(a.field, headRange);
  const typed = plain(a) ? oneLine(text) : escapeMd(text);
  const tail = endInLast ? leafValue(z.field, tailRange) : '';
  const tailAsText = endInLast && plain(z) ? escapeMd(tail) : tail;

  const ops = [];
  const write = [];
  // What comes after the blocks covered whole have gone: only neighbours join.
  let join = null;
  const drop = new Set(covered.filter((id) => id !== a.id && id !== z.id));
  let focus = { ...a, where: headRange.toString().length + text.length };
  const set = (who, value) => {
    write.push({ ...who, text: value });
    const prior = ops.find((op) => op.op === 'update' && op.id === who.id);
    if (prior) prior.set[who.field] = value;
    else ops.push({ op: 'update', id: who.id, set: { [who.field]: value } });
  };
  // Fields between the first and the last that a block kept still holds.
  leaves.slice(leaves.indexOf(first) + 1, leaves.indexOf(last)).map(fieldOf)
    .filter((who) => !drop.has(who.id))
    .forEach((who) => set(who, ''));

  const joins = first !== last && a.id !== z.id && !split && a.field === 'text' && z.field === 'text';
  if (joins && together) {
    set(a, head + typed);
    set(z, tail);
    write.splice(-2, 2, { ...a, text: head + typed + tail });
    join = { op: 'merge', from: z.id, to: a.id };
  } else if (first === last && split && together && !plain(a)) {
    const { text: _text, ...block } = makeBlock('paragraph');
    ops.push({ op: 'split', id: a.id, before: head + typed, after: tail, block });
    write.push({ ...a, text: head + typed });
    focus = { id: block.id, field: 'text', where: 0 };
  } else if (first === last || joins || (!endInLast && a.id !== z.id)) {
    // One field takes the edit; a last block selected to its end, or joined, goes.
    if (first === last) set(a, head + typed + (split ? '' : tail));
    else set(a, head + typed + (joins ? tail : ''));
    if (first !== last && a.id !== z.id) drop.add(z.id);
    if (split) {
      // Enter: what followed the selection starts a paragraph of its own.
      const nb = makeBlock('paragraph', { text: first === last ? tailAsText : '' });
      ops.push({ op: 'insert', position: { after: a.id }, blocks: [nb] });
      focus = { id: nb.id, field: 'text', where: 0 };
    }
  } else {
    // Each side keeps what is left of it: Enter, a title, or a callout's title and body.
    set(a, head + typed);
    set(z, tail);
    if (split) focus = { ...z, where: 0 };
  }
  const joined = join ? [join] : [];
  if (!drop.size) return { ops: [...ops, ...joined], write, focus, first: a.id };
  // A field emptied in a block that then goes needs no update of its own.
  const kept = ops.filter((op) => op.op !== 'update' || !drop.has(op.id));
  return { ops: [...kept, { op: 'delete', target: [...drop] }, ...joined], write, focus, first: a.id };
}
