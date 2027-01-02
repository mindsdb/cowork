/*
 * Maps between a DOM range in the reader and offsets in the page's rendered
 * text, as readRenderedSegments reads them. A selection becomes the offsets
 * anchorFromRange takes, and a resolved anchor's offsets become the range a
 * mark covers. Text the rendered text leaves out, such as a code card's
 * header or a block's line button, has no segment, so a selection over it
 * counts only the page's own words.
 */
import type { RenderedSegment, TextRange } from './anchorResolver';

/* Where a segment's first and last characters sit in the DOM. A diagram's
   words cover its whole element. */
function segmentStart(segment: RenderedSegment): [Node, number] {
  return [segment.node, segment.atom ? 0 : segment.nodeStart];
}

function segmentEnd(segment: RenderedSegment): [Node, number] {
  return [segment.node, segment.atom ? segment.node.childNodes.length : segment.nodeStart + segment.length];
}

/* The first index in [0, count) for which `test` holds, or `count`, for a
   test that holds from some index on. */
function firstWhere(count: number, test: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/* The rendered-text offsets of the page's words that `range` covers, or null
   when it covers none, as a selection of only a line button does. A range
   edge inside a word cuts the word there. */
export function rangeToOffsets(segments: readonly RenderedSegment[], range: Range): TextRange | null {
  try {
    /* Segments run in document order, so the covered ones are a run: from
       the first that ends after the range starts to the last that starts
       before it ends. */
    const from = firstWhere(segments.length, index => range.comparePoint(...segmentEnd(segments[index])) >= 0);
    const to = firstWhere(segments.length, index => range.comparePoint(...segmentStart(segments[index])) > 0);
    let start = -1;
    let end = -1;
    for (let index = from; index < to; index += 1) {
      const segment = segments[index];
      let low = 0;
      let high = segment.length;
      if (!segment.atom) {
        if (range.startContainer === segment.node) low = Math.max(low, range.startOffset - segment.nodeStart);
        if (range.endContainer === segment.node) high = Math.min(high, range.endOffset - segment.nodeStart);
      }
      if (low >= high) continue;
      if (start === -1) start = segment.start + low;
      end = segment.start + high;
    }
    return start === -1 ? null : { start, end };
  } catch {
    /* comparePoint throws for a range in another document or shadow tree. */
    return null;
  }
}

/* A DOM range over `offsets` of the rendered text, or null when no word lies
   in them. An offset in the space between two words moves to the word after
   it at the start, and to the word before it at the end. */
export function offsetsToRange(segments: readonly RenderedSegment[], offsets: TextRange): Range | null {
  const first = firstWhere(segments.length, index => segments[index].start + segments[index].length > offsets.start);
  const last = firstWhere(segments.length, index => segments[index].start >= offsets.end) - 1;
  if (first >= segments.length || last < first) return null;
  const head = segments[first];
  const tail = segments[last];
  const document = head.node.ownerDocument;
  if (!document) return null;
  const range = document.createRange();
  if (head.atom) range.setStartBefore(head.node);
  else range.setStart(head.node, head.nodeStart + Math.max(0, offsets.start - head.start));
  if (tail.atom) range.setEndAfter(tail.node);
  else range.setEnd(tail.node, tail.nodeStart + Math.min(tail.length, offsets.end - tail.start));
  return range;
}
