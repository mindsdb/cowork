// "Copy as Markdown": which blocks a selection copies, as the page shows them.
// The server writes them as Markdown and HTML (docApi fetchDocClipboard), so
// the editor keeps no copy of the format; this only decides what to send.
import { LEAF } from './crossEdit';
import { isTextBlock, rangeToInline } from './docModel';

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
 * The blocks of `blocks` that `range` (a selection in `root`) touches, in
 * order, as the server's clipboard route takes them. A text block keeps its
 * type and holds the text the page shows within the selection: an edge block
 * only its selected words, and text typed but not yet saved. A text block the
 * selection only touches, holding none of its words (a selection that ends at
 * the start of the next block), is left out. Any other block (table, chart,
 * code, image) goes whole. `keepEmpty` keeps a text block with no words.
 */
export function selectionBlocks(root, range, blocks, { keepEmpty = false } = {}) {
  const out = [];
  for (const b of blocks) {
    const el = root.querySelector(`[data-block-id="${CSS.escape(b.id)}"]`);
    if (!el || !range.intersectsNode(el)) continue;
    // The server's stamps are the doc's, not the copy's.
    const copy = { ...b };
    delete copy.v;
    delete copy.by;
    if (!isTextBlock(b)) {
      out.push(copy);
      continue;
    }
    let words = false;
    for (const leaf of el.querySelectorAll(LEAF)) {
      const field = leaf.dataset.docLeaf;
      const part = partOf(leaf, range);
      // A callout's title is plain text; every other field is inline Markdown.
      const value = !part ? '' : field === 'text' ? rangeToInline(part) : part.toString();
      copy[field] = value;
      if (value.trim()) words = true;
    }
    if (words || keepEmpty) out.push(copy);
  }
  return out;
}

/** The whole of block `id` as the page shows it, for its menu's "Copy as Markdown". */
export function blockCopy(root, id, blocks) {
  const el = root?.querySelector(`[data-block-id="${CSS.escape(id)}"]`);
  const b = blocks.find((x) => x.id === id);
  if (!el || !b) return [];
  const range = document.createRange();
  range.selectNode(el);
  return selectionBlocks(root, range, [b], { keepEmpty: true });
}
