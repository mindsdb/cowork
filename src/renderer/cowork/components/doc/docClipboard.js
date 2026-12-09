// "Copy as Markdown": which blocks a selection copies, as the page shows them.
// The server writes them as Markdown and HTML (docApi fetchDocClipboard), so
// the editor keeps no copy of the format; this only decides what to send.
import { LEAF, leafValue } from './crossEdit';
import { isTextBlock } from './docModel';

/** The part of `leaf` that `range` covers, or null when it covers none of it. */
function partOf(leaf, range) {
  if (!range.intersectsNode(leaf)) return null;
  const part = document.createRange();
  part.selectNodeContents(leaf);
  if (part.compareBoundaryPoints(Range.START_TO_START, range) < 0) part.setStart(range.startContainer, range.startOffset);
  if (part.compareBoundaryPoints(Range.END_TO_END, range) > 0) part.setEnd(range.endContainer, range.endOffset);
  return part;
}

/**
 * Whether `range` holds any of a non-text block, not only its edge: a drag
 * let go at the top of a table, or begun after its last cell, touches the
 * block without taking any of it. Icons and buttons are chrome, not content.
 */
function holdsSome(el, range) {
  if (!el.contains(range.startContainer) && !el.contains(range.endContainer)) return true;
  const part = partOf(el, range)?.cloneContents();
  if (!part) return false;
  part.querySelectorAll('[aria-hidden="true"], button').forEach((n) => n.remove());
  return !!part.textContent.trim() || !!part.querySelector('img, svg, canvas');
}

/**
 * Block `b` (shown as `el`) as `range` covers it: a text block keeps its type
 * and holds the text the page shows within the range, text typed but not yet
 * saved included; any other block goes whole. `words` is false for a block
 * the range holds none of.
 */
function shown(el, b, range) {
  if (!isTextBlock(b)) return { copy: b, words: holdsSome(el, range) };
  const copy = { ...b };
  let words = false;
  for (const leaf of el.querySelectorAll(LEAF)) {
    const part = partOf(leaf, range);
    const value = part ? leafValue(leaf.dataset.docLeaf, part) : '';
    copy[leaf.dataset.docLeaf] = value;
    if (value.trim()) words = true;
  }
  return { copy, words };
}

/**
 * The blocks of `blocks` that `range` (a selection in `root`) touches, in
 * order, as the server's clipboard route takes them: an edge block holds only
 * its selected words, and a block the selection only touches (one that ends
 * at the start of the next block) is left out.
 */
export function selectionBlocks(root, range, blocks) {
  const touched = new Map([...root.querySelectorAll('[data-block-id]')]
    .filter((el) => range.intersectsNode(el))
    .map((el) => [el.dataset.blockId, el]));
  return blocks.flatMap((b) => {
    const el = touched.get(b.id);
    if (!el) return [];
    const { copy, words } = shown(el, b, range);
    return words ? [copy] : [];
  });
}

/** The whole of block `b` as the page shows it, for its menu's "Copy as Markdown"; none for an empty one. */
export function blockCopy(root, b) {
  const el = root?.querySelector(`[data-block-id="${CSS.escape(b.id)}"]`);
  if (!el) return [];
  const range = document.createRange();
  range.selectNode(el);
  const { copy, words } = shown(el, b, range);
  return words ? [copy] : [];
}
