/*
 * Tells which words of a draft its saved version already holds, and where.
 * A note quotes a saved version, while the user selects words on the draft
 * and sees each mark there, so a selection goes from the draft to the saved
 * text, and a passage comes back from it.
 *
 * Both texts are documentText()'s, so every place is a position in an
 * editor's document.
 */
import { presentableDiff } from '@codemirror/merge';

import type { SourceRange } from './renderedSource';
import { lineChanges } from './threeWayMerge';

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

function lineStarts(lines: readonly string[]): number[] {
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1);
  return starts;
}

/* The draft's changes, in order. The lines are matched first and the words
   only inside the lines that changed. A word diff of the whole text gives
   up after a few edits far apart, and then reads most of an unchanged page
   as changed. */
function textChanges(saved: string, draft: string): TextChange[] {
  if (saved === draft) return [];
  const savedLines = saved.split('\n');
  const draftLines = draft.split('\n');
  const savedStarts = lineStarts(savedLines);
  const draftStarts = lineStarts(draftLines);
  return lineChanges(savedLines, draftLines).flatMap(run => {
    const savedFrom = savedStarts[run.baseStart];
    const draftFrom = draftStarts[run.sideStart];
    const savedRun = saved.slice(savedFrom, savedStarts[run.baseStart + run.baseLength]);
    const draftRun = draft.slice(draftFrom, draftStarts[run.sideStart + run.sideLength]);
    return presentableDiff(savedRun, draftRun, { scanLimit: WORD_SCAN_LIMIT }).map(change => ({
      savedFrom: savedFrom + change.fromA,
      savedTo: savedFrom + change.toA,
      draftFrom: draftFrom + change.fromB,
      draftTo: draftFrom + change.toB,
    }));
  });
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
  const changes = textChanges(saved, draft);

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
        if (draftTo > from || (draftFrom === draftTo && draftFrom > from)) return null;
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
