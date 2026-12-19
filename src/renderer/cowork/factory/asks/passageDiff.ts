/*
 * What a replaced passage changes, by whole lines: the lines both texts
 * start with and the ones both end with, around each text's own lines. A
 * Linear update replaces one passage, so one run of changed lines in each
 * text says all of it, and nothing here looks for the shortest diff.
 */

/** One text of the two, whole: `start`, `changed` and `end` in order. */
export interface PassageSide {
  start: string[];
  changed: string[];
  end: string[];
}

export interface PassageDiff {
  before: PassageSide;
  after: PassageSide;
}

/* An empty text has no lines, where a split would give it one. */
function linesOf(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

export function passageDiff(before: string, after: string): PassageDiff {
  const old = linesOf(before);
  const next = linesOf(after);
  const shorter = Math.min(old.length, next.length);
  let start = 0;
  while (start < shorter && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  const side = (lines: string[]): PassageSide => ({
    start: lines.slice(0, start), changed: lines.slice(start, lines.length - end), end: lines.slice(lines.length - end),
  });
  return { before: side(old), after: side(next) };
}
