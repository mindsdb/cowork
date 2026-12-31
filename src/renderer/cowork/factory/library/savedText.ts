/*
 * Tells which words of a draft its saved version already holds, and where.
 * A note quotes a saved version, while the user selects words on the draft
 * and sees each mark there, so a selection goes from the draft to the saved
 * text, and a passage comes back from it. mapSavedText() reads both as
 * documentText()'s, so every place is a position in an editor's document.
 *
 * textEdits() uses the same diff to turn an open document into a merged one.
 */
import { presentableDiff } from '@codemirror/merge';
import type { Text } from '@codemirror/state';

import type { SourceRange } from './renderedSource';
import { blockChanges } from './threeWayMerge';

/* One stretch the draft changed: [savedFrom, savedTo) of the saved text
   became [draftFrom, draftTo) of the draft. */
interface TextChange {
  savedFrom: number;
  savedTo: number;
  draftFrom: number;
  draftTo: number;
}

/* How far the word diff looks for matching text before it takes a run of
   changed lines as one change. Such a run is a few lines, so the limit is
   met only on a line rewritten in many places. */
const WORD_SCAN_LIMIT = 500;

/* Where each line starts, then where a line after the last would. */
function lineStarts(lines: readonly string[]): number[] {
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1);
  return starts;
}

/* Stands for a line feed inside a line, as an editor's line of a \r\n file
   can hold, so the word diff never takes it for a line break. Unicode keeps
   this code point for a program's own use, so no page's text holds it. It is
   one UTF-16 unit, and unlike a surrogate it is no half of another character,
   which the word diff could match it with. */
const STRAY_LINE_FEED = '\uFDD0';

/* Lines [from, from + length) as one text for the word diff. */
function runText(lines: readonly string[], from: number, length: number): string {
  return lines.slice(from, from + length).map(line => `${line.replaceAll('\n', STRAY_LINE_FEED)}\n`).join('');
}

/* The draft's changes, in order. The lines are matched first and the words
   only inside the lines that changed. A word diff of the whole text gives
   up after a few edits far apart, and then reads most of an unchanged page
   as changed. */
function textChanges(savedLines: readonly string[], draftLines: readonly string[]): TextChange[] {
  const savedStarts = lineStarts(savedLines);
  const draftStarts = lineStarts(draftLines);
  const changes: TextChange[] = [];
  for (const run of blockChanges(savedLines, draftLines)) {
    const savedAt = savedStarts[run.baseStart];
    const draftAt = draftStarts[run.sideStart];
    const savedRun = runText(savedLines, run.baseStart, run.baseLength);
    const draftRun = runText(draftLines, run.sideStart, run.sideLength);
    for (const { fromA, toA, fromB, toB } of presentableDiff(savedRun, draftRun, { scanLimit: WORD_SCAN_LIMIT })) {
      const last = changes[changes.length - 1];
      if (last && last.savedTo === savedAt + fromA && last.draftTo === draftAt + fromB) {
        last.savedTo = savedAt + toA;
        last.draftTo = draftAt + toB;
      } else {
        changes.push({ savedFrom: savedAt + fromA, savedTo: savedAt + toA, draftFrom: draftAt + fromB, draftTo: draftAt + toB });
      }
    }
  }
  /* Every line is compared with a line break after it, and the last line of
     a text has none. So a change that takes in the end leaves that break
     out, and lines added or removed there start with the break before them. */
  const last = changes[changes.length - 1];
  if (last && last.savedTo === savedStarts[savedLines.length]) {
    if (last.savedFrom === last.savedTo || last.draftFrom === last.draftTo) {
      last.savedFrom -= 1;
      last.draftFrom -= 1;
    }
    last.savedTo -= 1;
    last.draftTo -= 1;
  }
  return changes;
}

/* One small change that turns one document into another. `insert` is
   CodeMirror's Text, so a stray line break inside a line stays inside it. */
export interface TextEdit {
  from: number;
  to: number;
  insert: Text;
}

/* textChanges() between two documents, as edits of the first. */
function lineEdits(from: Text, to: Text, changes: readonly TextChange[]): TextEdit[] {
  return changes.map(({ savedFrom, savedTo, draftFrom, draftTo }) => {
    const wholeLines = (savedFrom === savedTo || draftFrom === draftTo)
      && from.lineAt(savedTo).from === savedTo && to.lineAt(draftTo).from === draftTo;
    /* Lines below an empty last line start with the break that ends it, so
       they go in there already, and a caret on that line stays on it. */
    const belowLast = savedTo === from.length && to.lineAt(draftFrom).to === draftFrom;
    /* Text between two changes is in both documents, so what stands before
       whole lines is the break that ends the line above. */
    const up = wholeLines && !belowLast && savedFrom > 0 ? 1 : 0;
    return { from: savedFrom - up, to: savedTo - up, insert: to.slice(draftFrom - up, draftTo - up) };
  });
}

/* The changes that turn the document `from` into `to`, in order, down to the
   words inside a changed line. Dispatched outside the undo history, they
   keep each undo step whose words they leave alone, and the caret stays with
   the user's words.
   Whole lines go in, or out, from the end of the line above, so a caret at
   the start of a line stays with that line when a paragraph goes in above
   it. A paragraph above the first line has no line above and goes in at the
   very start, where a caret would stay above it. The editor's join() moves
   such a caret past it.
   Where a newer version's lines take the place of a saved blank line at the
   end of the open text, a caret on that line goes to the new last line, and
   no blank line goes in for it, since that would save a version nobody
   wrote. The editor puts one in with the text that the user enters there
   next. */
export function textEdits(from: Text, to: Text): TextEdit[] {
  const changes = textChanges(from.toJSON(), to.toJSON());
  /* What goes in at an empty last line: below it, where the other document
     still has the empty line in its place, or else above it. */
  const atLast = from.lines > 1 && from.line(from.lines).length === 0
    ? changes.find(change => change.savedFrom === from.length) : undefined;
  if (!atLast || to.lineAt(atLast.draftFrom).length === 0) return lineEdits(from, to, changes);
  /* The line diff can match the empty line with a blank line inside the new
     lines, such as the one under an appended heading, and a caret there
     would end up among them. So the last lines of the two documents are
     taken as one line, and only the lines above them are compared. */
  const last = to.line(to.lines);
  const oldLines = from.slice(0, from.length - 1);
  const newLines = to.slice(0, last.from - 1);
  const above = lineEdits(oldLines, newLines, textChanges(oldLines.toJSON(), newLines.toJSON()));
  return last.length === 0 ? above : [...above, { from: from.length, to: from.length, insert: to.slice(last.from, last.to) }];
}

export interface SavedTextMap {
  /* Where the saved text holds the draft's `range`, or null when the draft
     changed any of it. Null can also mean that the diff gave up on lines
     changed in many places, so a caller takes it as "not saved yet", never
     as proof that the words are new. */
  toSaved(range: SourceRange): SourceRange | null;
  /* Where the draft shows the saved text's `range`, or null when the draft
     holds nothing of it. A range the draft changed in part keeps the rest. */
  toDraft(range: SourceRange): SourceRange | null;
  /* The place in the draft nearest a place of the saved text. */
  placeInDraft(at: number): number;
}

export function mapSavedText(saved: string, draft: string): SavedTextMap {
  const changes = textChanges(saved.split('\n'), draft.split('\n'));

  /* Moves a place of the saved text to the draft. A place inside a change
     goes to the change's end for a range's start, and to its start for a
     range's end, so the range keeps only text both hold. */
  const place = (at: number, edge: 'start' | 'end'): number => {
    let shift = 0;
    for (const { savedFrom, savedTo, draftFrom, draftTo } of changes) {
      if (edge === 'start' ? savedFrom > at : savedFrom >= at) break;
      if (edge === 'start' ? savedTo > at : savedTo >= at) return edge === 'start' ? draftTo : draftFrom;
      shift = draftTo - savedTo;
    }
    return at + shift;
  };

  return {
    toSaved({ from, to }) {
      let shift = 0;
      for (const { savedTo, draftFrom, draftTo } of changes) {
        if (draftFrom >= to) break;
        if (draftTo > from) return null;
        shift = savedTo - draftTo;
      }
      return { from: from + shift, to: to + shift };
    },
    toDraft({ from, to }) {
      const start = place(from, 'start');
      const end = place(to, 'end');
      return start < end ? { from: start, to: end } : null;
    },
    placeInDraft: at => place(at, 'start'),
  };
}
