import {
  normalizeLineBreaks, splitFileText, splitLines, withoutLastLineBreak, type LineSeparator,
} from '../../components/markdown/markdownEditorText';

/* A run of lines on one text, 1-based and inclusive. An empty run sits just
   before line `from`, so its `to` is `from - 1`. */
export interface LineRange {
  from: number;
  to: number;
}

/* Lines that the draft and the newer version both changed from the base, in
   different ways, located on the draft and on the newer version. */
export interface MergeClash {
  draft: LineRange;
  theirs: LineRange;
}

export type MergeResult = { ok: true; text: string } | { ok: false; clashes: MergeClash[] };

export interface MergeInput {
  /* The version the draft and the newer version both build on, as stored:
     the draft's base, or an older version when the newer one was saved from
     before it (see mergeBase()). */
  base: string;
  /* The window's draft, as the editor holds it: without the file's byte
     order mark. */
  draft: string;
  /* The newer version, saved while the draft was open, as stored. */
  theirs: string;
  /* The file's line separator, which the lines taken from the newer version
     take. */
  separator: LineSeparator;
}

/* The most line edits, an added or a removed line each, that one diff aligns
   exactly. Past it, the diff reports everything from the side's first changed
   line to its last as one change, which can turn a join into a clash but
   never merges wrong text. A bound on edits rather than on time keeps a
   merge's answer the same on every machine. The walk back keeps about
   (edits + 1)² numbers, 16 MB at this bound. */
export const MERGE_MAX_EDITS = 2_000;

/* Lines [from, to) of one text, 0-based. */
interface LineSpan {
  from: number;
  to: number;
}

/* The base's lines [baseStart, baseStart + baseLength) became one side's
   lines [sideStart, sideStart + sideLength), 0-based. */
interface LineChange {
  baseStart: number;
  baseLength: number;
  sideStart: number;
  sideLength: number;
}

type MergeSide = 'draft' | 'theirs';

interface SideChange extends LineChange {
  side: MergeSide;
}

/* Where a merge region falls on one side, and whether that side changed it. */
interface SideSpan extends LineSpan {
  changed: boolean;
}

/* Lines [a, a + length) of one text equal lines [b, b + length) of the other. */
interface SharedRun {
  a: number;
  b: number;
  length: number;
}

/* Myers' greedy diff. Entry d holds, for each diagonal k = x - y in [-d, d],
   the furthest line x of `a` reached with d edits, at index k + d. The texts
   differ by as many edits as there are entries. Null when they differ by
   more than MERGE_MAX_EDITS. */
function myersTrace(a: readonly string[], b: readonly string[]): Int32Array[] | null {
  const max = Math.min(a.length + b.length, MERGE_MAX_EDITS);
  const offset = max + 1;
  const furthest = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && furthest[offset + k - 1] < furthest[offset + k + 1]);
      let x = down ? furthest[offset + k + 1] : furthest[offset + k - 1] + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      furthest[offset + k] = x;
      if (x >= a.length && y >= b.length) return trace;
    }
    trace.push(furthest.slice(offset - d, offset + d + 1));
  }
  return null;
}

/* Walks Myers' trace back from the end of both texts and returns the runs of
   lines they share, in order. */
function sharedRuns(a: readonly string[], b: readonly string[], trace: readonly Int32Array[]): SharedRun[] {
  const runs: SharedRun[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length; d > 0; d -= 1) {
    const before = trace[d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && before[k - 1 + d - 1] < before[k + 1 + d - 1]);
    const fromK = down ? k + 1 : k - 1;
    const fromX = before[fromK + d - 1];
    /* After the edit, a run of shared lines leads to (x, y). */
    const runX = down ? fromX : fromX + 1;
    if (x > runX) runs.push({ a: runX, b: runX - k, length: x - runX });
    x = fromX;
    y = fromX - fromK;
  }
  if (x > 0) runs.push({ a: 0, b: 0, length: x });
  return runs.reverse();
}

/* The one change reported past the edit bound: from the first line the two
   texts differ on to the last. */
function wholeChange(base: readonly string[], side: readonly string[], start: number): LineChange {
  let baseEnd = base.length;
  let sideEnd = side.length;
  while (baseEnd > start && sideEnd > start && base[baseEnd - 1] === side[sideEnd - 1]) {
    baseEnd -= 1;
    sideEnd -= 1;
  }
  return { baseStart: start, baseLength: baseEnd - start, sideStart: start, sideLength: sideEnd - start };
}

/* The runs of changed lines from the base to one side. Lines the two share
   at the start match first, so a few edits on a long page cost little, and
   Myers' diff aligns the rest. Both take a shared line as soon as they reach
   it, so the draft's diff and the newer version's place a paragraph they both
   added on the same side of the blank line beside it. The lines the two share
   at the end bound only the change reported past the edit bound. Matched from
   the end, they could place that paragraph on the other side of the blank
   line, with an unchanged line between the two sides' changes, and the merge
   would write it twice. */
export function lineChanges(base: readonly string[], side: readonly string[]): LineChange[] {
  let start = 0;
  while (start < base.length && start < side.length && base[start] === side[start]) start += 1;
  if (start === base.length && start === side.length) return [];
  const a = base.slice(start);
  const b = side.slice(start);
  const trace = myersTrace(a, b);
  if (!trace) return [wholeChange(base, side, start)];
  const changes: LineChange[] = [];
  let x = 0;
  let y = 0;
  /* An empty run at the end of both texts closes the last change. */
  for (const run of [...sharedRuns(a, b, trace), { a: a.length, b: b.length, length: 0 }]) {
    if (run.a > x || run.b > y) {
      changes.push({ baseStart: start + x, baseLength: run.a - x, sideStart: start + y, sideLength: run.b - y });
    }
    x = run.a + run.length;
    y = run.b + run.length;
  }
  return changes;
}

function onSide(changes: readonly LineChange[], side: MergeSide): SideChange[] {
  return changes.map((change) => ({ ...change, side }));
}

/* Where the region's base lines fall on one side: moved by the lines the side
   added or removed before the region, and stretched by its changes inside. */
function sideSpan(region: readonly SideChange[], side: MergeSide, base: LineSpan, shift: number): SideSpan {
  const own = region.filter((change) => change.side === side);
  const delta = own.reduce((sum, change) => sum + change.sideLength - change.baseLength, 0);
  return { from: base.from + shift, to: base.to + shift + delta, changed: own.length > 0 };
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

function lineRange(span: LineSpan): LineRange {
  return { from: span.from + 1, to: span.to };
}

/* Whether each side only inserted lines in the region, at its one base
   point, and changed no base line there. Each side's changes have an
   unchanged line between them, so such a region holds one insertion from
   each side. */
function insertsOnly(region: readonly SideChange[]): boolean {
  return region.length === 2 && region.every((change) => change.baseLength === 0);
}

/* Whether two insertions hold a line of text in common, which joining both
   would write twice. Blank lines do not count, since Markdown puts one
   around every paragraph. */
function shareText(a: readonly string[], b: readonly string[]): boolean {
  const lines = new Set(a.filter((line) => line.trim() !== ''));
  return b.some((line) => lines.has(line));
}

/* The text's lines, with the separator after a last line that has no line
   break, so every line compares and writes with one. */
function closedLines(text: string, separator: LineSeparator, endsWithBreak: boolean): string[] {
  return splitLines(text === '' || endsWithBreak ? text : text + separator);
}

/* Joins the newer version's changes into the draft, line by line against the
   base. Changes with an unchanged base line between them join, and a change
   both sides made the same way joins once. Changes that overlap or meet with
   no unchanged line between them clash unless they are the same, with one
   exception: when both sides only insert lines at the same point, and neither
   changes a base line there, both insertions join, the draft's lines first,
   then the newer version's. So a note the user adds at the end of a page and
   an agent's append there both stay. Two such insertions that hold a line of
   text in common still clash, since joining both would write that line
   twice, as when the user copied the agent's paragraph and wrote another
   beside it. A base line both sides changed, and a change that touches
   another in any other way, clash too. A clash merges nothing: the result
   lists every clash, located on the draft and on the newer version.
   The merge compares the texts with every line break turned into the file's
   separator, so a version saved with \n merges into a \r\n file. It compares
   the draft that way too: the editor keeps a mixed-break file's other line
   breaks inside its lines, and compared as written, each such line would
   read as the draft's change and clash with any newer change beside it. The
   separator keeps every text's line count, so a clash's line numbers stay
   those of the texts as given. The merged text writes each line it takes
   from the draft as the draft holds it, line break included. It writes each
   line it takes from the newer version as that version holds it too, when
   the version breaks its lines as the file does, so a mixed-break file keeps
   the breaks no one changed. A version that breaks its lines another way,
   such as an agent's \n save into a \r\n file, gives its lines the
   separator.
   A text whose last line has no line break compares as if that line ended
   with the separator, and whether each text ends with a line break merges
   as a flag: the side that changed it from the base wins, and two sides
   that both changed it agree. So an append after a last line without a line
   break is an insertion, not a change to that line, and the merged text
   ends with a line break exactly when the merged flag says so.
   A stored version keeps the file's leading byte order mark, and the editor
   keeps that mark as a flag beside the text. The merge drops it from the
   base and the newer version, so their first line compares with the draft's,
   and the merged text never starts with it.
   As in any diff3, node-diff3's included, a paragraph that both sides added
   at one place joins twice when one side also removed the paragraph beside
   it. That side's diff reads the addition as a rewrite of the removed
   paragraph, the other side's reads it as new lines, and an unchanged blank
   line between the two changes lets both join. */
export function threeWayMerge(args: MergeInput): MergeResult {
  const { separator } = args;
  const theirFile = splitFileText(args.theirs);
  /* Each text with every line break turned into the separator, so it ends
     with the separator exactly when it ends with a line break. */
  const draftText = normalizeLineBreaks(args.draft, separator);
  const baseText = normalizeLineBreaks(splitFileText(args.base).text, separator);
  const theirText = normalizeLineBreaks(theirFile.text, separator);
  const draftEnds = draftText.endsWith(separator);
  const baseEnds = baseText.endsWith(separator);
  const theirsEnds = theirText.endsWith(separator);
  /* The side that changed the final line break from the base wins. Two sides
     that both changed it hold the same flag. */
  const endsWithBreak = draftEnds !== baseEnds ? draftEnds : theirsEnds;
  const draft = closedLines(draftText, separator, draftEnds);
  const base = closedLines(baseText, separator, baseEnds);
  const theirs = closedLines(theirText, separator, theirsEnds);
  /* The draft's lines as written, which map one to one onto its compared lines. */
  const draftAsWritten = closedLines(args.draft, separator, draftEnds);
  /* The newer version's lines as it writes them, which map one to one onto its compared lines. */
  const theirsAsWritten = theirFile.separator === separator ? closedLines(theirFile.text, separator, theirsEnds) : theirs;
  const changes = [...onSide(lineChanges(base, draft), 'draft'), ...onSide(lineChanges(base, theirs), 'theirs')]
    .sort((x, y) => x.baseStart - y.baseStart);
  const blocks: string[] = [];
  const clashes: MergeClash[] = [];
  /* The draft's lines written so far. */
  let written = 0;
  let draftShift = 0;
  let theirsShift = 0;
  let next = 0;
  while (next < changes.length) {
    /* A region takes each change that overlaps or meets the ones before it. */
    const span: LineSpan = { from: changes[next].baseStart, to: changes[next].baseStart };
    const region: SideChange[] = [];
    while (next < changes.length && changes[next].baseStart <= span.to) {
      const change = changes[next];
      span.to = Math.max(span.to, change.baseStart + change.baseLength);
      region.push(change);
      next += 1;
    }
    const mine = sideSpan(region, 'draft', span, draftShift);
    const yours = sideSpan(region, 'theirs', span, theirsShift);
    draftShift = mine.to - span.to;
    theirsShift = yours.to - span.to;
    /* The lines before the region, which neither side changed. */
    blocks.push(draftAsWritten.slice(written, mine.from).join(''));
    written = mine.to;
    const draftLines = draft.slice(mine.from, mine.to);
    const theirLines = theirs.slice(yours.from, yours.to);
    if (!yours.changed || sameLines(draftLines, theirLines)) {
      blocks.push(draftAsWritten.slice(mine.from, mine.to).join(''));
    } else if (!mine.changed) {
      blocks.push(theirsAsWritten.slice(yours.from, yours.to).join(''));
    } else if (insertsOnly(region) && !shareText(draftLines, theirLines)) {
      blocks.push(
        draftAsWritten.slice(mine.from, mine.to).join(''),
        theirsAsWritten.slice(yours.from, yours.to).join(''),
      );
    } else {
      clashes.push({ draft: lineRange(mine), theirs: lineRange(yours) });
    }
  }
  blocks.push(draftAsWritten.slice(written).join(''));
  if (clashes.length) return { ok: false, clashes };
  const text = blocks.join('');
  return { ok: true, text: endsWithBreak ? text : withoutLastLineBreak(text) };
}
