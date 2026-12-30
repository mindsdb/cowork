// Where the caret goes when someone else splits or joins the block it is in:
// along with the words it was in, wherever they are now.
import { blockPlainText } from '../docModel';
import { diffText, lengthOf, movedBy, sliceOf } from './textEdit';

const blocksOf = (doc, tabId) => doc.tabs.find((t) => t.id === tabId)?.blocks || [];

/**
 * `caret`: `{ id, offset }`, characters into the plain text of block `id` in
 * `before`. `steps`: what others did to the tab since. `own`: the pairs of blocks
 * this person's edits on their way split or join (docQueue's `joins`), which both
 * docs show already. Null when others neither split nor joined the block, or the
 * caret stays in it.
 */
export function followCaret({ before, after, steps, own = [] }, tabId, { id, offset }) {
  // The blocks the text of this one came from or went to.
  const kin = new Set([id]);
  const theirs = (steps[tabId] || []).map((s) => ('split' in s ? [s.split, s.block.id] : 'merge' in s ? [s.merge, s.to] : null)).filter(Boolean);
  const pairs = [...theirs, ...own];
  for (let size = 0; size < kin.size;) {
    size = kin.size;
    for (const pair of pairs) if (pair.some((b) => kin.has(b))) pair.forEach((b) => kin.add(b));
  }
  if (!theirs.some((pair) => pair.some((b) => kin.has(b)))) return null;
  const read = (doc) => blocksOf(doc, tabId).filter((b) => kin.has(b.id)).map((b) => ({ id: b.id, text: blockPlainText(b) }));
  const was = read(before);
  const now = read(after);
  const at = was.slice(0, was.findIndex((b) => b.id === id)).map((b) => b.text).join('').length + offset;
  const text = (list) => list.map((b) => b.text).join('');
  const moved = movedBy(diffText(text(was), text(now)), lengthOf(text(was).slice(0, at)), false);
  let left = sliceOf(text(now), 0, moved).length;
  for (const [i, block] of now.entries()) {
    // Between two of them it stays with the one it was in.
    const ends = left === block.text.length && now[i + 1]?.id !== id;
    if (left < block.text.length || ends) return block.id === id ? null : { id: block.id, offset: left };
    left -= block.text.length;
  }
  return null;
}
