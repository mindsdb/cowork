import {
  normalizeLineBreaks, splitFileText, splitLines, withoutLastLineBreak, type LineSeparator,
} from '../../components/markdown/markdownEditorText';

/* A run of lines on one text, 1-based and inclusive. An empty run sits just
   before line `from`, so its `to` is `from - 1`. */
export interface LineRange {
  from: number;
  to: number;
}

/* One paragraph, or run of lines, that both sides changed from the base in
   different ways. */
export interface MergeClash {
  /* Lines of the merge's own `text`, where the draft's lines stay. An empty
     range where the draft deleted them. */
  draft: LineRange;
  /* Lines of the newer version. An empty range where it deleted them. */
  theirs: LineRange;
  /* The base's text there, line breaks included. */
  base: string;
}

export interface MergeResult {
  /* The draft with every change only the newer version made, and the draft's
     own lines at each clash. */
  text: string;
  /* In order. A clean merge has none. */
  clashes: MergeClash[];
}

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

/* The most pairs of blocks that one stretch of changes compares by their
   words. Past it, as when a side rewrites more than 100 paragraphs in a row,
   the stretch keeps the line diff's own alignment. */
export const MERGE_MAX_BLOCK_PAIRS = 10_000;

/* How alike two blocks are, from 0 to 1, before they read as one block that
   a side edited. */
const ALIKE = 0.3;

/* How much of the words that one block lost must be in another block before
   they read as moved there, or how much of a whole block must be such words
   before it reads as split off. */
const MOVED = 0.6;

/* How many words in a row, as a block had them, read as a phrase that moved
   out of it. Single words such as "the" and "it" go out of one block and into
   another in ordinary edits. A block that lost only three words lost a phrase
   when they stood in a row, so a sentence of three words can move. Fewer can
   be two edits that happen to fit, as where "in progress" goes down a table
   by one row. */
const PHRASE_WORDS = 4;
const SHORT_PHRASE_WORDS = 3;

/* How much of a block must be words that another block lost, two of them still
   in a row, before it reads as split off and reworded. Below this share, new
   paragraphs that happen to use some of those words read as split off too. */
const REWORDED = 0.4;
const REWORDED_ROW = 2;

/* The most times a merge runs. Its answer stays the same from the second run
   on for nearly every page, and from the fourth for the rest that tests
   found, so this only ends a page whose answer would never settle. */
const MERGE_MAX_PASSES = 6;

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
  /* What the side made of the base's lines there. */
  lines: readonly string[];
}

/* Changes the merge settles together, in order, and the base's lines that
   they cover. */
interface MergeRegion {
  base: LineSpan;
  changes: SideChange[];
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

function changeEnd(change: LineChange): number {
  return change.baseStart + change.baseLength;
}

/* Changes in a row, and the lines between them, as one. */
function joinChanges(changes: readonly LineChange[]): LineChange {
  const first = changes[0];
  const last = changes[changes.length - 1];
  return {
    baseStart: first.baseStart,
    baseLength: changeEnd(last) - first.baseStart,
    sideStart: first.sideStart,
    sideLength: last.sideStart + last.sideLength - first.sideStart,
  };
}

function blank(line: string): boolean {
  return line.trim() === '';
}

/* A list item or a table row. Like a heading, it starts a block of its own,
   whatever stands above it. */
const ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)|^\s*\|/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const FENCE = /^(?:```|~~~)/;

/* Whether one block of Markdown ends and another starts between lines[at - 1]
   and lines[at]: at an end of the text, beside a blank line, above a list
   item, a table row or a heading, and below a heading. It reads single
   lines, so a line in a code block that looks like one of these counts too. */
export function blockEdge(lines: readonly string[], at: number): boolean {
  if (at <= 0 || at >= lines.length) return true;
  const above = lines[at - 1];
  const below = lines[at];
  return blank(above) || blank(below) || ITEM.test(below) || HEADING.test(below) || HEADING.test(above);
}

/* The blocks of a run of lines, without the blank lines between them. */
function blocksOf(lines: readonly string[]): LineSpan[] {
  const blocks: LineSpan[] = [];
  lines.forEach((line, at) => {
    if (blank(line)) return;
    if (blockEdge(lines, at)) blocks.push({ from: at, to: at + 1 });
    else blocks[blocks.length - 1].to = at + 1;
  });
  return blocks;
}

/* A word, or one character of Chinese or Japanese, which write no spaces
   between words. */
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}\p{N}])+/gu;

/* The words of a block in lower case, each with how often it occurs. */
interface WordCount {
  counts: Map<string, number>;
  total: number;
  /* The block's words as they stand, also after withoutWords() took some out
     of the counts. */
  order: readonly string[];
}

function countWords(lines: readonly string[]): WordCount {
  const counts = new Map<string, number>();
  const order = Array.from(lines.join('\n').toLowerCase().matchAll(WORD), ([word]) => word);
  for (const word of order) counts.set(word, (counts.get(word) ?? 0) + 1);
  return { counts, total: order.length, order };
}

function sharedWords(a: WordCount, b: WordCount): number {
  let shared = 0;
  for (const [word, count] of a.counts) shared += Math.min(count, b.counts.get(word) ?? 0);
  return shared;
}

function withoutWords(words: WordCount, taken: WordCount): WordCount {
  const counts = new Map<string, number>();
  let total = 0;
  for (const [word, count] of words.counts) {
    const left = count - (taken.counts.get(word) ?? 0);
    if (left <= 0) continue;
    counts.set(word, left);
    total += left;
  }
  return { counts, total, order: words.order };
}

/* How alike two blocks are, by the words they share, from 0 to 1. Two blocks
   that hold no word, such as two rules, are alike. */
function likeness(a: WordCount, b: WordCount): number {
  const total = a.total + b.total;
  return total === 0 ? 1 : (2 * sharedWords(a, b)) / total;
}

/* old[was] of the base and now[is] of one side read as one block that the
   side edited. */
interface BlockMatch {
  was: number;
  is: number;
}

/* Matches the base's blocks with one side's, in order, so that the matched
   blocks have the most in common. */
function matchBlocks(old: readonly WordCount[], now: readonly WordCount[]): BlockMatch[] {
  const alike = old.map(a => now.map(b => {
    const by = likeness(a, b);
    return by > ALIKE ? by : 0;
  }));
  /* best[was][is] is the most that the blocks from these two on have in
     common, and matched() is the most when these two match. */
  const best = Array.from({ length: old.length + 1 }, () => new Float64Array(now.length + 1));
  const matched = (was: number, is: number) => (alike[was][is] > 0 ? alike[was][is] + best[was + 1][is + 1] : 0);
  for (let was = old.length - 1; was >= 0; was -= 1) {
    for (let is = now.length - 1; is >= 0; is -= 1) {
      best[was][is] = Math.max(best[was + 1][is], best[was][is + 1], matched(was, is));
    }
  }
  const matches: BlockMatch[] = [];
  let was = 0;
  let is = 0;
  while (was < old.length && is < now.length) {
    /* A match comes as early as it can, as in lineChanges(), so both sides'
       diffs place a block they both added at the same spot. */
    if (alike[was][is] > 0 && best[was][is] === matched(was, is)) {
      matches.push({ was, is });
      was += 1;
      is += 1;
    } else if (best[was][is] === best[was + 1][is]) was += 1;
    else is += 1;
  }
  return matches;
}

/* Whether `length` of the words `lost`, which stood in a row, are in the block
   that gained the words `gained` in the same order. Words that the side wrote
   between them don't count against it. */
function holdsRow(gained: WordCount, lost: WordCount, length: number): boolean {
  const there = ` ${gained.order.filter(word => lost.counts.has(word)).join(' ')} `;
  return lost.order.some((_, at) => at + length <= lost.order.length && there.includes(` ${lost.order.slice(at, at + length).join(' ')} `));
}

/* Whether a phrase moved from the block that lost the words `lost` to the one
   that gained the words `gained`: most of the lost words are there, and
   enough of them in a row. */
function phraseMoved(lost: WordCount, gained: WordCount): boolean {
  return sharedWords(lost, gained) >= MOVED * lost.total
    && holdsRow(gained, lost, lost.total > SHORT_PHRASE_WORDS ? PHRASE_WORDS : SHORT_PHRASE_WORDS);
}

/* The blocks that `whole` became on the other text, when that text split it:
   blocks[at], which it matches, and each block of `free` around it that took
   words blocks[at] lost. Those are most of the block's own words, or part of
   them with two in a row, as where the side also reworded the block, or a
   phrase and most of the lost ones, as where it also wrote a new sentence
   beside them. The span takes in what stands between the blocks, such as a
   heading put above the second half. */
function splitParts(whole: WordCount, blocks: readonly WordCount[], at: number, free: LineSpan): LineSpan {
  const span: LineSpan = { from: at, to: at + 1 };
  let lost = withoutWords(whole, blocks[at]);
  const splitOff = (block: WordCount) => {
    const taken = sharedWords(block, lost);
    const mostOfBlock = taken > 0 && taken >= MOVED * block.total;
    const reworded = taken >= REWORDED * block.total && holdsRow(block, lost, REWORDED_ROW);
    if (!mostOfBlock && !reworded && !phraseMoved(lost, block)) return false;
    lost = withoutWords(lost, block);
    return true;
  };
  for (let below = at + 1; below < free.to; below += 1) if (splitOff(blocks[below])) span.to = below + 1;
  for (let above = at - 1; above >= free.from; above -= 1) if (splitOff(blocks[above])) span.from = above;
  return span;
}

/* Lines of the base, and the lines that one side made of them. */
interface LinePair {
  base: LineSpan;
  side: LineSpan;
}

/* The blocks of a run of the base's lines beside what one side made of each,
   in order. A block that the side split in two pairs with both parts, two
   blocks that it joined pair with the one, and two blocks between which it
   moved a phrase (see phraseMoved()) pair as one. Otherwise a clash could
   hold one of the two while the other joins, and the text would hold the
   phrase twice or not at all. Blocks that pair with nothing were added or
   removed. */
function pairBlocks(base: readonly string[], side: readonly string[]): LinePair[] {
  const old = blocksOf(base);
  const now = blocksOf(side);
  if (old.length * now.length > MERGE_MAX_BLOCK_PAIRS) return [];
  const linesOf = (blocks: readonly LineSpan[], span: LineSpan): LineSpan => ({ from: blocks[span.from].from, to: blocks[span.to - 1].to });
  const wordsOf = (lines: readonly string[], span: LineSpan) => countWords(lines.slice(span.from, span.to));
  const textOf = (lines: readonly string[], span: LineSpan) => lines.slice(span.from, span.to).join('\n').trim();
  const oldWords = old.map(block => wordsOf(base, block));
  const nowWords = now.map(block => wordsOf(side, block));
  const matches = matchBlocks(oldWords, nowWords);
  const moved = (from: BlockMatch, to: BlockMatch) => phraseMoved(
    withoutWords(oldWords[from.was], nowWords[from.is]), withoutWords(nowWords[to.is], oldWords[to.was]),
  );
  const pairs: LinePair[] = [];
  /* The first block after the pairs so far. */
  let was = 0;
  let is = 0;
  matches.forEach((match, index) => {
    const before = matches[index - 1];
    const next = matches[index + 1] ?? { was: old.length, is: now.length };
    const freeOld: LineSpan = { from: was, to: next.was };
    const freeNow: LineSpan = { from: is, to: next.is };
    /* The side's blocks are looked for twice, the second time by the words of
       all the base's blocks found. When most of a paragraph moves to the next
       one, what stays of it matches nothing by its own words. */
    const parts = splitParts(oldWords[match.was], nowWords, match.is, freeNow);
    const from = splitParts(wordsOf(side, linesOf(now, parts)), oldWords, match.was, freeOld);
    /* A line joined to this block without a space can leave no word of its own
       there, as a short heading does, so it is looked for by its text. */
    const kept = textOf(base, old[match.was]);
    const joined = textOf(side, linesOf(now, parts));
    const holds = (at: number, edge: 'startsWith' | 'endsWith') => {
      const line = textOf(base, old[at]);
      return joined[edge](line) && !kept[edge](line);
    };
    if (from.from > freeOld.from && holds(from.from - 1, 'startsWith')) from.from -= 1;
    if (from.to < freeOld.to && holds(from.to, 'endsWith')) from.to += 1;
    const to = splitParts(wordsOf(base, linesOf(old, from)), nowWords, match.is, freeNow);
    was = from.to;
    is = to.to;
    const pair: LinePair = { base: linesOf(old, from), side: linesOf(now, to) };
    if (before && (moved(before, match) || moved(match, before))) {
      const above = pairs[pairs.length - 1];
      above.base.to = pair.base.to;
      above.side.to = pair.side.to;
    } else pairs.push(pair);
  });
  return pairs;
}

/* Groups changes, in the base's order, that have no unchanged text between
   them: nothing at all, or only blank lines. */
function stretches<T extends LineChange>(changes: readonly T[], base: readonly string[]): T[][] {
  const groups: T[][] = [];
  let end = 0;
  for (const change of changes) {
    if (groups.length > 0 && base.slice(end, change.baseStart).every(blank)) groups[groups.length - 1].push(change);
    else groups.push([change]);
    end = Math.max(end, changeEnd(change));
  }
  return groups;
}

/* lineChanges() with each stretch of changes matched again, block by block.
   A line diff takes a blank line for a match as readily as a line of text,
   so it reads a paragraph added above an edited one as a rewrite of the
   edited one. Here the addition is one change and the edit another, and
   neighboring blocks that a side edited are a change each, also list items
   and table rows with no blank line between them. The blocks of one pair are
   one change, also where the side kept the blank line between them. */
export function blockChanges(base: readonly string[], side: readonly string[]): LineChange[] {
  return stretches(lineChanges(base, side), base).flatMap(stretch => {
    const all = joinChanges(stretch);
    const old = base.slice(all.baseStart, changeEnd(all));
    const now = side.slice(all.sideStart, all.sideStart + all.sideLength);
    const changes: LineChange[] = [];
    let was = 0;
    let is = 0;
    const changesTo = (oldEnd: number, nowEnd: number): LineChange[] => {
      const found = lineChanges(old.slice(was, oldEnd), now.slice(is, nowEnd)).map(change => ({
        ...change, baseStart: all.baseStart + was + change.baseStart, sideStart: all.sideStart + is + change.sideStart,
      }));
      was = oldEnd;
      is = nowEnd;
      return found;
    };
    for (const pair of pairBlocks(old, now)) {
      changes.push(...changesTo(pair.base.from, pair.side.from));
      const inside = changesTo(pair.base.to, pair.side.to);
      if (inside.length > 0) changes.push(joinChanges(inside));
    }
    changes.push(...changesTo(old.length, now.length));
    return changes;
  });
}

/* One side's changes from the base. Blank lines that the side removes at the
   base's end are a change apart from the last paragraph's, so where the side
   also rewrites or removes that paragraph, what the other side wrote on those
   blank lines stays out of the clash. */
function sideChanges(base: readonly string[], lines: readonly string[], side: MergeSide): SideChange[] {
  const textEnd = base.reduce((end, line, at) => (blank(line) ? end : at + 1), 0);
  return blockChanges(base, lines).flatMap((change): LineChange[] => {
    if (change.baseStart >= textEnd || changeEnd(change) <= textEnd) return [change];
    return [
      { ...change, baseLength: textEnd - change.baseStart },
      { baseStart: textEnd, baseLength: changeEnd(change) - textEnd, sideStart: change.sideStart + change.sideLength, sideLength: 0 },
    ];
  }).map(change => ({ ...change, side, lines: lines.slice(change.sideStart, change.sideStart + change.sideLength) }));
}

/* One side's changes, with each paragraph added below a blank line that the
   other side removes moved above that line. Both places give the side's own
   text. Below the line, the addition would stand inside the other side's
   deletion and clash with it, as when one side adds a paragraph above the
   last one and the other deletes the last one with the blank line before it. */
function aboveRemovedLines(own: readonly SideChange[], others: readonly SideChange[], base: readonly string[]): SideChange[] {
  return own.map(change => {
    const above = change.baseStart - 1;
    const inside = others.some(other => other.baseStart === above && changeEnd(other) > change.baseStart);
    const last = change.lines[change.lines.length - 1];
    if (change.baseLength > 0 || !inside || !blank(base[above]) || last !== base[above]) return change;
    return { ...change, baseStart: above, sideStart: change.sideStart - 1, lines: [last, ...change.lines.slice(0, -1)] };
  });
}

/* Where the region's base lines fall on one side: moved by the lines the side
   added or removed before the region, and stretched by its changes inside. */
function sideSpan({ base, changes }: MergeRegion, side: MergeSide, shift: number): SideSpan {
  const own = changes.filter(change => change.side === side);
  const delta = own.reduce((sum, change) => sum + change.sideLength - change.baseLength, 0);
  return { from: base.from + shift, to: base.to + shift + delta, changed: own.length > 0 };
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

function lineRange(span: LineSpan): LineRange {
  return { from: span.from + 1, to: span.to };
}

function lineSpan(range: LineRange): LineSpan {
  return { from: range.from - 1, to: range.to };
}

/* Whether the lines [from, to) hold no text, as at a point where both sides
   only insert lines. */
function noText(lines: readonly string[], { from, to }: LineSpan): boolean {
  return lines.slice(from, to).every(blank);
}

/* A line that holds a word and opens no code block. Blocks with nothing in
   common share the other lines, such as blank ones, rules and code fences. */
const TEXT_LINE = /^(?!\s*(?:```|~~~)).*[\p{L}\p{N}]/u;

/* Whether two runs of lines hold a line in common that `counts`, which
   joining both would write twice. */
function shareLine(a: readonly string[], b: readonly string[], counts: (line: string) => boolean): boolean {
  const lines = new Set(a.filter(counts));
  return b.some(line => lines.has(line));
}

function shareText(a: readonly string[], b: readonly string[]): boolean {
  return shareLine(a, b, line => TEXT_LINE.test(line));
}

/* Whether a change that starts no earlier than the region belongs to it: it
   overlaps the region, or it touches the region inside a paragraph, or the
   base has only blank lines from the region's start to the change's end, so
   the merge has to pick the order of what the two sides write there. At the
   edge of a block of text, a change that only touches the region stays
   apart. */
function meets(region: MergeRegion, change: SideChange, base: readonly string[]): boolean {
  if (change.baseStart < region.base.to || noText(base, { from: region.base.from, to: changeEnd(change) })) return true;
  return change.baseStart === region.base.to && !blockEdge(base, change.baseStart);
}

/* Regions in a row, and the base's lines between them, as one. */
function joinRegions(regions: readonly MergeRegion[]): MergeRegion {
  return {
    base: { from: regions[0].base.from, to: regions[regions.length - 1].base.to },
    changes: regions.flatMap(region => region.changes),
  };
}

/* Whether both sides made one and the same change in the region. */
function agreed({ changes }: MergeRegion): boolean {
  if (changes.length !== 2) return false;
  const [a, b] = changes;
  return a.baseStart === b.baseStart && a.baseLength === b.baseLength && sameLines(a.lines, b.lines);
}

/* The lines that one side adds in a region. None where both sides made the
   same change, which the merge writes once. */
function addedLines(region: MergeRegion, side: MergeSide): string[] {
  return agreed(region) ? [] : region.changes.filter(change => change.side === side).flatMap(change => change.lines);
}

/* Whether a line of text that one side adds in one region is a line that the
   other side adds in the other. */
function repeatsText(a: MergeRegion, b: MergeRegion): boolean {
  return shareText(addedLines(a, 'draft'), addedLines(b, 'theirs')) || shareText(addedLines(a, 'theirs'), addedLines(b, 'draft'));
}

/* The regions of a stretch of both sides' changes, in the base's order.
   Regions that would write one line twice, as when one side puts a paragraph
   above an edited one and the other puts the same paragraph below it, are
   one region with whatever stands between them. */
function stretchRegions(stretch: readonly SideChange[], base: readonly string[]): MergeRegion[] {
  const regions: MergeRegion[] = [];
  for (const change of stretch) {
    const last = regions[regions.length - 1];
    if (last && meets(last, change, base)) {
      last.base.to = Math.max(last.base.to, changeEnd(change));
      last.changes.push(change);
    } else regions.push({ base: { from: change.baseStart, to: changeEnd(change) }, changes: [change] });
  }
  const added = (side: MergeSide) => regions.flatMap(region => addedLines(region, side));
  if (!shareText(added('draft'), added('theirs'))) return regions;
  const settled: MergeRegion[] = [];
  for (const region of regions) {
    const first = settled.findIndex(each => repeatsText(each, region));
    settled.push(first === -1 ? region : joinRegions([...settled.splice(first), region]));
  }
  return settled;
}

interface JoinInput {
  base: readonly string[];
  /* The base's line that both sides write above, in a run of blank lines or
     at a point where both only insert lines. */
  at: number;
  /* The base's line right below that place. */
  below: number;
  /* What each side writes there. */
  draft: readonly string[];
  theirs: readonly string[];
  separator: LineSeparator;
  /* Whether the draft's lines there are its last ones. */
  draftEnds: boolean;
}

/* What both sides write at one place that holds no text, in order, the draft's
   first. A blank line parts the two, so no paragraph of one side runs on in
   the other's, and the user's words never stand in a section that the newer
   version adds. Two list items or table rows go line under line, and so do
   lines inside one paragraph. Lines that go on in the block above the place,
   as a new row of the table there does, stay with it, above the other side's
   new blocks. The user's lines that run on into the block below, as a new
   first item of the list there does, stay with that one, below what the newer
   version writes. */
function joinInOrder({ base, at, below: next, draft, theirs, separator, draftEnds }: JoinInput): string[] {
  const runsOn = (lines: readonly string[]) => lines.length > 0 && !blank(lines[lines.length - 1]) && !blank(base[next] ?? '');
  const lastBlock = draft.reduce((start, line, index) => (blank(line) ? index + 1 : start), 0);
  const startsBlock = lastBlock > 0 || blank(base[at - 1] ?? '');
  if (startsBlock && theirs.length > 0 && runsOn(draft) && !runsOn(theirs)) {
    const above = joinInOrder({ base, at, below: next, draft: draft.slice(0, lastBlock), theirs, separator, draftEnds: false });
    return [...above, ...draft.slice(lastBlock)];
  }
  /* How many of a side's lines go on in the block above. Once they do, a list's
     further items and its indented lines go on below a blank line too. */
  const goesOn = (lines: readonly string[]) => {
    if (blank(base[at - 1] ?? '')) return 0;
    const end = lines.findIndex((line, index) => {
      if (!blank(line)) return HEADING.test(line) || FENCE.test(line);
      const next = lines.slice(index).find(each => !blank(each)) ?? '';
      return index === 0 || !(ITEM.test(next) || /^\s/.test(next));
    });
    return end === -1 ? lines.length : end;
  };
  let blockStart = Math.max(0, at - 1);
  while (!blockEdge(base, blockStart)) blockStart -= 1;
  const parted = (above: readonly string[], below: readonly string[]) => {
    if (above.length === 0 || below.length === 0 || blank(below[0]) || !blockEdge(base, at)) return below;
    /* The last block above can start in the base, as where the user adds a
       line to the list item there. */
    const lines = [...base.slice(blockStart, at), ...above];
    const blocks = blocksOf(lines);
    const items = ITEM.test(lines[blocks[blocks.length - 1].from]) && ITEM.test(below[0]);
    return items ? below : [separator, ...below];
  };
  const mine = goesOn(draft);
  const yours = goesOn(theirs);
  const joined = [...draft.slice(0, mine), ...parted(draft.slice(0, mine), theirs.slice(0, yours)), ...draft.slice(mine)];
  const rest = theirs.slice(yours);
  if (draft.length === 0 || !blank(draft[draft.length - 1])) return [...joined, ...parted(draft, rest)];
  /* The draft's own blank lines part the two. At its end the user's next words
     go on the empty line below them, so another one goes under that line. */
  const text = rest.findIndex(line => !blank(line));
  if (text === -1) return joined;
  return [...joined, ...(draftEnds ? [separator, separator] : []), ...rest.slice(text)];
}

/* The text's lines, with the separator after a last line that has no line
   break, so every line compares and writes with one. */
function closedLines(text: string, separator: LineSeparator, endsWithBreak: boolean): string[] {
  return splitLines(text === '' || endsWithBreak ? text : text + separator);
}

/* The text's lines without the line breaks that end them. */
function bareLines(lines: readonly string[]): string[] {
  return lines.map(withoutLastLineBreak);
}

/* A clash on bare lines of the merge's text and of the newer version, grown
   over the equal lines around it to the edges of its block. */
function grownClash(text: readonly string[], theirs: readonly string[], clash: MergeClash): { draft: LineSpan; theirs: LineSpan } {
  const mine = lineSpan(clash.draft);
  const yours = lineSpan(clash.theirs);
  /* Whether a side's lines go on past an end of the clash in the same block.
     A side with no line there has no say. */
  const goesOn = (lines: readonly string[], span: LineSpan, at: number) => span.from === span.to || !blockEdge(lines, at);
  while (mine.from > 0 && yours.from > 0 && text[mine.from - 1] === theirs[yours.from - 1]
    && goesOn(text, mine, mine.from) && goesOn(theirs, yours, yours.from)) {
    mine.from -= 1;
    yours.from -= 1;
  }
  while (mine.to < text.length && yours.to < theirs.length && text[mine.to] === theirs[yours.to]
    && goesOn(text, mine, mine.to) && goesOn(theirs, yours, yours.to)) {
    mine.to += 1;
    yours.to += 1;
  }
  return { draft: mine, theirs: yours };
}

/* The clash's lines grown over the equal lines around it to the edges of its
   block, for drawing: a paragraph broken over several lines shows whole
   where the two sides changed only one of them. It stops at a blank line, at
   a line that starts a block of its own and at a line the two texts don't
   share. */
export function clashBlock(text: string, theirs: string, clash: MergeClash): { draft: LineRange; theirs: LineRange } {
  const grown = grownClash(bareLines(splitLines(text)), bareLines(splitLines(splitFileText(theirs).text)), clash);
  return { draft: lineRange(grown.draft), theirs: lineRange(grown.theirs) };
}

/* Joins clashes whose blocks (see clashBlock()) overlap, which are clashes in
   one paragraph with only equal lines between them, so no line of the text
   shows in two clashes. The lines between go into the clash's base as the
   newer version holds them, which is how sharedText() keeps them. */
function clashPerBlock(clashes: readonly MergeClash[], text: readonly string[], theirs: readonly string[]): MergeClash[] {
  if (clashes.length < 2) return [...clashes];
  const mine = bareLines(text);
  const yours = bareLines(theirs);
  const joined: MergeClash[] = [];
  for (const clash of clashes) {
    const above = joined[joined.length - 1];
    const upper = above && grownClash(mine, yours, above);
    const lower = grownClash(mine, yours, clash);
    if (upper && (upper.draft.to > lower.draft.from || upper.theirs.to > lower.theirs.from)) {
      joined[joined.length - 1] = {
        draft: { from: above.draft.from, to: clash.draft.to },
        theirs: { from: above.theirs.from, to: clash.theirs.to },
        base: above.base + theirs.slice(above.theirs.to, clash.theirs.from - 1).join('') + clash.base,
      };
    } else joined.push(clash);
  }
  return joined;
}

/* The newer version with each open clash's lines put back to its base.
   Merging from it brings the same clashes back and nothing else, since every
   other change of that version is in the draft already. It is only a base for
   the merge, so it leaves out the byte order mark, and every line ends with
   that version's most common line break. */
export function sharedText(theirs: string, clashes: readonly Pick<MergeClash, 'theirs' | 'base'>[]): string {
  const { text, separator } = splitFileText(theirs);
  const parts = splitLines(text);
  for (const clash of [...clashes].reverse()) {
    const { from, to } = lineSpan(clash.theirs);
    parts.splice(from, to - from, clash.base);
  }
  /* Lines put back below a last line that has no line break start on a line
     of their own. */
  return parts.filter(part => part !== '').map((part, index, all) => {
    const lines = normalizeLineBreaks(part, separator);
    return index === all.length - 1 || lines.endsWith(separator) ? lines : lines + separator;
  }).join('');
}

/* One pass of threeWayMerge(). It compares the texts with every line break
   turned into the separator, so a version saved with \n merges into a \r\n
   file, and a stray break that the editor keeps inside a draft's line is no
   change. That keeps each text's line count, so a clash's line numbers fit
   the texts as given. The merged text writes each line as the side it comes
   from holds it, except that a newer version that breaks its lines another
   way than the file does gives its lines the separator. */
function mergeOnce(args: MergeInput): MergeResult {
  const { separator } = args;
  const theirFile = splitFileText(args.theirs);
  const draftText = normalizeLineBreaks(args.draft, separator);
  const baseText = normalizeLineBreaks(splitFileText(args.base).text, separator);
  const theirText = normalizeLineBreaks(theirFile.text, separator);
  const draftEnds = draftText.endsWith(separator);
  const baseEnds = baseText.endsWith(separator);
  const theirsEnds = theirText.endsWith(separator);
  /* Whether the text ends with a line break merges as a flag, so an append
     below a last line that has none is no change to that line. The side that
     changed it from the base wins, and two sides that both did agree. */
  let endsWithBreak = draftEnds !== baseEnds ? draftEnds : theirsEnds;
  const draft = closedLines(draftText, separator, draftEnds);
  const base = closedLines(baseText, separator, baseEnds);
  const theirs = closedLines(theirText, separator, theirsEnds);
  /* The lines as written, which map one to one onto the compared lines. */
  const draftAsWritten = closedLines(args.draft, separator, draftEnds);
  const theirsAsWritten = theirFile.separator === separator ? closedLines(theirFile.text, separator, theirsEnds) : theirs;
  /* Where changes start on one line, the insertions there come first, as
     they do in each side's text. */
  const draftChanges = sideChanges(base, draft, 'draft');
  const theirChanges = sideChanges(base, theirs, 'theirs');
  const changes = [...aboveRemovedLines(draftChanges, theirChanges, base), ...aboveRemovedLines(theirChanges, draftChanges, base)]
    .sort((x, y) => x.baseStart - y.baseStart || Number(x.baseLength > 0) - Number(y.baseLength > 0));
  const merged: string[] = [];
  const write = (lines: readonly string[], span: LineSpan) => {
    for (let at = span.from; at < span.to; at += 1) {
      /* A blank line's \n under a line that ends with \r would read as one
         line break with it. */
      const glued = lines[at] === '\n' && merged[merged.length - 1]?.endsWith('\r');
      merged.push(glued ? '\r\n' : lines[at]);
    }
  };
  const clashes: MergeClash[] = [];
  /* The draft's lines passed so far. */
  let passed = 0;
  let draftShift = 0;
  let theirsShift = 0;
  for (const region of stretches(changes, base).flatMap(stretch => stretchRegions(stretch, base))) {
    const span = region.base;
    const mine = sideSpan(region, 'draft', draftShift);
    const yours = sideSpan(region, 'theirs', theirsShift);
    draftShift = mine.to - span.to;
    theirsShift = yours.to - span.to;
    /* The lines before the region, which neither side changed. */
    write(draftAsWritten, { from: passed, to: mine.from });
    passed = mine.to;
    const draftLines = draft.slice(mine.from, mine.to);
    const theirLines = theirs.slice(yours.from, yours.to);
    if (!yours.changed || sameLines(draftLines, theirLines)) {
      write(draftAsWritten, mine);
    } else if (!mine.changed) {
      write(theirsAsWritten, yours);
    } else if (noText(base, span) && !shareLine(draftLines, theirLines, line => !blank(line))) {
      /* A shared fence or rule keeps the two from joining, unlike in changes
         apart from each other. Written twice at one place, a fence that
         closes an open code block would open another one. */
      const joined = joinInOrder({
        base, at: span.from, below: span.to, separator, draftEnds: mine.to === draft.length,
        draft: draftAsWritten.slice(mine.from, mine.to), theirs: theirsAsWritten.slice(yours.from, yours.to),
      });
      write(joined, { from: 0, to: joined.length });
    } else {
      const was = base.slice(span.from, span.to).join('');
      const last = span.to === base.length && yours.to === theirs.length;
      clashes.push({
        draft: { from: merged.length + 1, to: merged.length + draftLines.length },
        theirs: lineRange(yours),
        base: last && !baseEnds ? withoutLastLineBreak(was) : was,
      });
      write(draftAsWritten, mine);
      /* A clash at the end of the base and of the newer version keeps the
         draft's own ending. */
      if (last) endsWithBreak = draftEnds;
    }
  }
  write(draftAsWritten, { from: passed, to: draftAsWritten.length });
  const text = merged.join('');
  return { text: endsWithBreak ? text : withoutLastLineBreak(text), clashes: clashPerBlock(clashes, merged, theirs) };
}

function sameRange(a: LineRange, b: LineRange): boolean {
  return a.from === b.from && a.to === b.to;
}

function sameResult(a: MergeResult, b: MergeResult): boolean {
  return a.text === b.text && a.clashes.length === b.clashes.length && a.clashes.every((clash, index) => {
    const other = b.clashes[index];
    return sameRange(clash.draft, other.draft) && sameRange(clash.theirs, other.theirs) && clash.base === other.base;
  });
}

/* Joins the newer version's changes into the draft against the base. The text
   holds every change that only one side made, a change both made the same way
   once, and the draft's lines wherever the two clash.
   Two changes clash when they overlap, or touch inside one paragraph, and are
   not the same. Changes that only touch at the edge of a block (see
   blockEdge()) join. Where both sides write at one point, or among the same
   blank lines, both join as paragraphs of their own, the draft's first (see
   joinInOrder()), so a note the user adds at the end of a page and an agent's
   append there both stay, unless the two share a line that is not blank.
   Changes apart from each other clash where joining both would write one line
   of text twice (see stretchRegions()).
   As in any diff3, text that one side moved past unchanged text counts as
   removed in one place and added in the other. So the other side's edit to a
   moved paragraph or list item clashes with nothing, and the moved copy is in
   the text beside it. A sentence moved that far into a paragraph that the
   other side edited is only in that clash. And a paragraph that both sides
   add in places with unchanged text between them is in the text twice.
   Where one side splits a paragraph and rewrites about half the words or
   more, one half can read as a new paragraph and stand outside the clash. The
   same goes for two paragraphs that one side joins and rewrites as much: the
   one the other side left alone can read as removed.
   A clash's line numbers count lines as splitLines() does, on the merge's
   own text and on the newer version.
   The merge runs again from sharedText() until nothing changes, since a base
   that holds the joined changes can align the lines around a clash another
   way. A draft restored with its open clashes merges from that text, so it
   opens with this same result. */
export function threeWayMerge(args: MergeInput): MergeResult {
  let result = mergeOnce(args);
  for (let pass = 1; pass < MERGE_MAX_PASSES && result.clashes.length > 0; pass += 1) {
    const again = mergeOnce({ ...args, base: sharedText(args.theirs, result.clashes), draft: result.text });
    if (sameResult(again, result)) break;
    result = again;
  }
  return result;
}
