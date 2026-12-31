import type { RenderedSegment, TextRange } from './anchorResolver';
import { lineChanges } from './threeWayMerge';
import { offsetsToRange } from './traySelection';

/* The words that differ between two short texts, and the paint that marks
   them. The Linear sync's clash and the editor's clash both show them. */

/* One change between two texts, as offsets in each. A side that has no word
   of it holds an empty range. */
export interface WordChange {
  left: TextRange;
  right: TextRange;
}

// Compare whole words and punctuation; character alignment can turn "429" versus "404" into
// a changed "4", even when the second sentence containing "404" is unchanged.
const WORD_OR_PUNCTUATION = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*|[^\s]/gu;

export function wordChanges(a: string, b: string): WordChange[] {
  const left = [...a.matchAll(WORD_OR_PUNCTUATION)];
  const right = [...b.matchAll(WORD_OR_PUNCTUATION)];
  function span(words: RegExpExecArray[], from: number, length: number, addedOrRemoved: boolean): TextRange {
    if (!length) return { start: 0, end: 0 };
    let to = from + length;
    // Prefer a whole inserted sentence to an equally valid diff that borrows its first word
    // from the following sentence ("A ... . A ..."). Both align exactly the same words.
    if (addedOrRemoved && from > 0 && words[from - 1][0] === words[to - 1][0]
      && (from === 1 || /^[.!?。！？]$/u.test(words[from - 2][0]))) {
      from--;
      to--;
    }
    return { start: words[from].index, end: words[to - 1].index + words[to - 1][0].length };
  }
  return lineChanges(left.map(word => word[0]), right.map(word => word[0])).map(change => ({
    left: span(left, change.baseStart, change.baseLength, !change.sideLength),
    right: span(right, change.sideStart, change.sideLength, !change.baseLength),
  }));
}

/* Paints ranges of a rendered text with the CSS highlight `name`, without
   touching the reader's links, comments or anchors, and returns the call
   that takes this paint off again. A browser without CSS highlights paints
   nothing. */
export function paintWords(name: string, segments: readonly RenderedSegment[], words: readonly TextRange[]): () => void {
  if (typeof Highlight !== 'function' || !globalThis.CSS?.highlights) return () => {};
  const painted: Range[] = [];
  for (const offsets of words) {
    if (offsets.start === offsets.end) continue;
    const range = offsetsToRange(segments, offsets);
    if (!range) continue;
    const highlight = CSS.highlights.get(name) ?? new Highlight();
    highlight.add(range);
    CSS.highlights.set(name, highlight);
    painted.push(range);
  }
  return () => {
    for (const range of painted) {
      const highlight = CSS.highlights.get(name);
      highlight?.delete(range);
      if (!highlight?.size) CSS.highlights.delete(name);
    }
  };
}
