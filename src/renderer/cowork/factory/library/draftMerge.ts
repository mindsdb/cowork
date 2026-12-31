import type { ChangeDesc, Text } from '@codemirror/state';

import {
  breaksLinesWith, normalizeLineBreaks, splitFileText, splitLines, withoutLastLineBreak, yamlFrontmatterEnd, type EditorText,
} from '../../components/markdown/markdownEditorText';
import type { MergedChanges, ShownClash } from './clashPlaces';
import { markdownHeadings } from './markdownHeadings';
import { wholeTextClash } from './mergeBase';
import type { ClashPart } from './pageDraft';
import type { PageVersion } from './pages';
import type { TextEdit } from './savedText';
import { clashBlock, sharedText, threeWayMerge, type MergeClash } from './threeWayMerge';

/* The merge of a draft and a newer version as files, and where its clashes
   stand in the editor's document. pageJoins.ts reads the versions, and writes
   what this answers into the editor. */

/* What a merge of the draft and a newer version leaves. */
export interface DraftMerge {
  file: EditorText;
  /* In order, with the draft's lines in `file`. */
  clashes: readonly MergeClash[];
}

/*
 * Merges a newer version, as stored, into the draft from the text both build
 * on. A `base` of null says that no version is known to be under both. Then
 * any line that the newer version lacks may be one the user saved, so the
 * draft stays as it is and clashes as a whole.
 *
 * The byte order mark and the line break merge too: the draft takes the newer
 * version's where it kept the base's. Its lines keep their own breaks, unless
 * the newer version breaks no line the way the draft's file does. That version
 * rewrote every break in the file, and so the draft takes the new one on
 * every line.
 */
export function mergeVersion(draft: EditorText, base: EditorText | null, newer: string): DraftMerge {
  const theirs = splitFileText(newer);
  if (base === null) {
    return { file: draft, clashes: draft.text === theirs.text ? [] : [wholeTextClash(draft.text, theirs.text)] };
  }
  const separator = draft.separator === base.separator ? theirs.separator : draft.separator;
  const bom = draft.bom === base.bom ? theirs.bom : draft.bom;
  const isRewritten = separator !== draft.separator && !breaksLinesWith(theirs.text, draft.separator);
  const { text, clashes } = threeWayMerge({
    base: base.text, draft: isRewritten ? normalizeLineBreaks(draft.text, separator) : draft.text, theirs: newer, separator,
  });
  return { file: { text, separator, bom }, clashes };
}

/*
 * The base to merge the draft and a version from again while they clash:
 * that version, with the older text back at each clash. The same merge then
 * gives the same clashes, and the draft's own changes stay changes. Null for
 * a clash over the whole page, where no text is known to be under both, and for
 * stored parts that name lines the version doesn't have. No merge can use
 * those. Text that both sides added at one place has no older text either, but
 * its base is the page without it.
 */
export function clashBase(newer: string, parts: readonly ClashPart[]): EditorText | null {
  const file = splitFileText(newer);
  const count = splitLines(file.text).length;
  const isWholePage = ({ theirs, base }: ClashPart) => base === '' && theirs.from === 1 && theirs.to === count;
  if (parts.some(part => isWholePage(part) || part.theirs.to > count)) return null;
  return { ...file, text: sharedText(newer, parts) };
}

/* Where each clash of the merge stands in `doc`, the editor's document of the
   merge's text. The merge counts a line at every line break, and the document
   only at the file's own, so the places go through the text's offsets. */
export function clashPlacesIn(
  doc: Text, { file, clashes }: DraftMerge, newer: { version: PageVersion; body: string }, merged: MergedChanges,
): Omit<ShownClash, 'id'>[] {
  const { text, separator } = file;
  const starts = [0];
  for (const line of splitLines(text)) {
    starts.push(starts[starts.length - 1] + line.length - (line.endsWith(separator) ? separator.length - 1 : 0));
  }
  const theirText = splitFileText(newer.body).text;
  const theirLines = splitLines(theirText).map(withoutLastLineBreak);
  return clashes.map(clash => {
    const { draft, theirs } = clashBlock(text, theirText, clash);
    const empty = draft.to < draft.from;
    const from = starts[draft.from - 1];
    return {
      from, to: empty ? from : doc.lineAt(starts[draft.to - 1]).to, empty,
      theirs: theirLines.slice(theirs.from - 1, theirs.to), version: newer.version, merged,
    };
  });
}

/* The clashes with the id of the one that was open in the same place before
   `changes`, so what the editor shows of it stays, and a button the user
   pressed still names it. The others get a new id. */
export function withKeptIds(places: readonly Omit<ShownClash, 'id'>[], before: readonly ShownClash[], changes: ChangeDesc): ShownClash[] {
  const open = before.map(({ id, from, to }) => ({ id, from: changes.mapPos(from, -1), to: changes.mapPos(to, 1) }));
  return places.map(place => {
    const overlap = (other: { from: number; to: number }) => Math.min(other.to, place.to) - Math.max(other.from, place.from);
    let nearest = -1;
    open.forEach((other, index) => {
      if (overlap(other) >= 0 && (nearest < 0 || overlap(other) > overlap(open[nearest]))) nearest = index;
    });
    const [kept] = nearest < 0 ? [] : open.splice(nearest, 1);
    return { ...place, id: kept?.id ?? crypto.randomUUID() };
  });
}

/* Whether live preview reads the block that opens the text as front matter: a
   block that closes, whose lines read as YAML. One that never closes would run
   to the text's end and take every line under it, and `---`, `Intro`, `---` is
   a rule and a heading in the reader. */
export function opensWithFrontmatter(text: string): boolean {
  return yamlFrontmatterEnd(splitLines(text).map(withoutLastLineBreak)) > 0;
}

/* The most sections that the line over a clash names. */
const MAX_NAMED_SECTIONS = 3;

/* What a join brought into the text beside its clashes, whose lines stay the
   draft's: nothing, the sections its edits are in, or only that it brought
   something, where a change stands under no heading or they are many. `next`
   is the document after the edits. */
export function mergedChanges(doc: Text, next: Text, edits: readonly TextEdit[], file: EditorText): MergedChanges {
  const headings = markdownHeadings(file.text, file.separator, { frontmatter: opensWithFrontmatter(file.text) });
  const named = new Set<string>();
  let moved = 0;
  let isNamed = true;
  let isAny = false;
  for (const { from, to, insert } of edits) {
    const start = from + moved;
    moved += insert.length - (to - from);
    if (!/\S/.test(doc.sliceString(from, to) + insert.toString())) continue;
    isAny = true;
    /* An inserted line starts with the line break before it. */
    const text = start + Math.max(0, insert.toString().search(/\S/));
    const line = next.lineAt(text).number;
    const heading = headings.filter(above => above.line <= line).at(-1);
    if (heading?.label) named.add(heading.label);
    else isNamed = false;
  }
  if (!isAny) return { kind: 'none' };
  return isNamed && named.size <= MAX_NAMED_SECTIONS ? { kind: 'sections', headings: [...named] } : { kind: 'some' };
}
