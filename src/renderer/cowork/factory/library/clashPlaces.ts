import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
  ChangeSet, EditorState, MapMode, StateEffect, StateField, Text, type ChangeDesc, type Extension, type StateEffectType, type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { wellFormed } from '../../components/markdown/markdownEditorText';
import { sourceRanges } from '../../components/markdown/livePreview/sourceRanges';
import type { PageVersion } from './pages';
import type { SourceRange } from './renderedSource';
import { textEdits } from './savedText';
import { blockEdge } from './threeWayMerge';

/* The open clashes, where each one's lines sit as the text changes, and the
   edit that settles one with the other side's lines. clashView.tsx draws
   them. */

/* A clash in the open text: a paragraph that the user and a newer version
   both changed. It shows in place, as an amber line with its buttons over
   two columns. The user's lines stay the editor's own lines, in the left
   column, and the other side's lines are a widget in the right one. */
export interface ShownClash {
  /* Stays the same while the clash is open. */
  id: string;
  /* The start of the first of the user's lines and the end of the last, as
     positions in the document. */
  from: number;
  to: number;
  /* The user deleted the paragraph, and no line is the user's. `from` and
     `to` are then the start of the line it stood before, the text's end, or
     the start of the next clash on a line that the user joined. */
  empty: boolean;
  /* The other side's lines, without their line breaks. None when that side
     deleted them. */
  theirs: readonly string[];
  /* The newer version. */
  version: PageVersion;
  /* What else of that version is in the text. */
  merged: MergedChanges;
}

export type MergedChanges = { kind: 'none' } | { kind: 'some' } | { kind: 'sections'; headings: readonly string[] };

/* What the editor's state knows of where a clash stands. */
interface ClashPlace {
  empty: boolean;
  /* The user's paragraph: the text the clash opened with, or the first block
     the user wrote in its place, without what the user has written at its ends
     since. Where it has no text, it is the clash's whole place. */
  own: SourceRange;
  /* The paragraph and all that has been written at its ends. */
  zone: SourceRange;
}

interface OpenClash extends ShownClash, ClashPlace {}

/* The line breaks around the first blank line that has text under it, with that
   text's first character, and all of a text down to the end of its last blank
   line that has text over it. */
const TEXT_BELOW = /\n[^\S\n]*\n\s*\S/;
const TEXT_ABOVE = /^[\s\S]*\S\s*\n[^\S\n]*\n/;

/* The text in [from, to] without the white space around it, or null where
   there is none. */
function textIn(doc: Text, { from, to }: SourceRange): SourceRange | null {
  const text = doc.sliceString(from, to);
  const start = text.search(/\S/);
  return start < 0 ? null : { from: from + start, to: from + text.trimEnd().length };
}

/* The clash at `place`, in `doc`. Text at an end of the user's paragraph is the
   user's side of the clash too, also on a line of its own. Text that a blank
   line parts from the paragraph is a paragraph beside it, and outside the
   clash. Only the text as it stands decides that, so a new paragraph is outside
   whether the user types it, pastes it or brings it back by undo. */
function clashAt(clash: ShownClash, place: ClashPlace, doc: Text): OpenClash {
  const { own, zone } = place;
  const text = textIn(doc, own);
  if (!text) return { ...clash, ...place, from: own.from, to: own.to };
  const above = TEXT_ABOVE.exec(doc.sliceString(zone.from, text.from));
  const below = TEXT_BELOW.exec(doc.sliceString(text.to, zone.to));
  return { ...clash, ...place, from: above ? zone.from + above[0].length : zone.from, to: below ? text.to + below.index : zone.to };
}

/* The place of a clash that holds just `zone`. */
function placeIn(doc: Text, zone: SourceRange): ClashPlace {
  return { empty: false, own: textIn(doc, zone) ?? zone, zone };
}

/* The first block of the text in a range, up to a blank line, or the whole
   range where it has no text. */
function firstBlock(doc: Text, range: SourceRange): SourceRange {
  const text = textIn(doc, range);
  const below = text && TEXT_BELOW.exec(doc.sliceString(text.from, text.to));
  return below ? { from: text.from, to: text.from + below.index } : text ?? range;
}

/* The place between two lines for a clash with no line of the user's: `at`, or
   the end of the line that holds it, as a line's start or the text's end. */
function betweenLines(doc: Text, at: number): SourceRange {
  const line = doc.lineAt(at);
  const place = at === line.from ? at : Math.min(line.to + 1, doc.length);
  return { from: place, to: place };
}

/* What `changes` leave of the user's paragraph, without what they write at an
   end of it or over one. Undo mostly brings an end of the paragraph itself
   back, so what it writes there belongs to the paragraph when it holds no line
   break, and lostPlaces() keeps every other case. */
function ownAfter(own: SourceRange, changes: ChangeDesc, doc: Text, isUndone: boolean): SourceRange {
  let from = changes.mapPos(own.from);
  let to = changes.mapPos(own.to);
  changes.iterChangedRanges((start, end, newStart, newEnd) => {
    const belongs = isUndone && !doc.sliceString(newStart, newEnd).includes('\n');
    if (start <= own.from && end >= own.from) from = belongs ? newStart : newEnd;
    if (start <= own.to && end >= own.to) to = belongs ? newEnd : newStart;
  });
  return { from, to };
}

/* A clash's place after `changes`, which end in `doc`. Text written at either
   end of what the clash holds is the user's, so the ends move apart around it.
   A change that takes the whole paragraph with a line break beside it leaves no
   line of the user's, as a triple click and Delete do. */
function placeAfter(clash: OpenClash, changes: ChangeDesc, doc: Text, isUndone: boolean): ClashPlace {
  const around = ({ from, to }: SourceRange): SourceRange => ({ from: changes.mapPos(from, -1), to: changes.mapPos(to, 1) });
  const held = around(clash);
  const zone = around(clash.zone);
  const between = (at: number): ClashPlace => ({ empty: true, own: betweenLines(doc, at), zone });
  if (clash.empty) return between(held.from);
  const own = ownAfter(clash.own, changes, doc, isUndone);
  if (textIn(doc, own)) return { empty: false, own, zone };
  /* Nothing is left of the paragraph itself. */
  if (held.from < held.to) return { empty: false, own: firstBlock(doc, held), zone };
  let tookBefore = false;
  let tookAfter = false;
  changes.iterChangedRanges((start, end) => {
    if (start > clash.from || end < clash.to) return;
    tookBefore ||= start < clash.from;
    tookAfter ||= end > clash.to;
  });
  if (tookAfter) return between(held.from);
  /* The user cleared the text, and its line is still there. */
  const line = doc.lineAt(held.from);
  if (!tookBefore && line.length === 0) return { empty: false, own: held, zone };
  /* The paragraph stood under the text that this line holds now. */
  return between(Math.min(line.to + 1, doc.length));
}

/* The place of a clash after Use Build's has replaced the lines of another
   one, over it or `below` it. Those lines are the other side's now, so the
   place ends where they start, or starts where they end. */
function placeBeside(clash: OpenClash, changes: ChangeDesc, doc: Text, below: boolean): ClashPlace {
  let from = changes.mapPos(clash.from, below ? 1 : -1);
  let to = changes.mapPos(clash.to, below ? 1 : -1);
  changes.iterChangedRanges((_fromA, _toA, start, end) => {
    from = below ? Math.max(from, end) : Math.min(from, start);
    to = below ? Math.max(to, end) : Math.min(to, start);
  });
  const zone = { from, to };
  /* A line whose text the user cleared is still there. */
  const isCleared = !clash.empty && doc.lineAt(from).length === 0;
  if (from === to && !isCleared) return { empty: true, own: betweenLines(doc, from), zone };
  return placeIn(doc, zone);
}

/* The clashes with none after the start of the next one. A paragraph deleted
   between two texts that the user joined into one line has its place where
   they meet, which is no line's start. */
function inOrder(clashes: readonly OpenClash[]): readonly OpenClash[] {
  const ordered = [...clashes];
  for (let index = ordered.length - 2; index >= 0; index -= 1) {
    const { from } = ordered[index + 1];
    if (ordered[index].empty && ordered[index].from > from) ordered[index] = { ...ordered[index], from, to: from, own: { from, to: from } };
  }
  return ordered;
}

/* Replaces every shown clash. They come in the text's order. */
export const setClashes: StateEffectType<readonly ShownClash[]> = StateEffect.define<readonly ShownClash[]>({
  map: (clashes, changes) => clashes.map(clash => ({ ...clash, from: changes.mapPos(clash.from, -1), to: changes.mapPos(clash.to, 1) })),
});
const clashClosed = StateEffect.define<string>();

function openedClash(clash: ShownClash, doc: Text): OpenClash {
  return { ...clash, ...placeIn(doc, { from: clash.from, to: clash.to }), empty: clash.empty };
}

/* Where `tr` leaves each clash that was open before it. */
function movedClashes(tr: Transaction): readonly OpenClash[] {
  const { startState, changes, newDoc, effects } = tr;
  const clashes = openIn(startState);
  if (changes.empty) return clashes;
  const isUndone = tr.isUserEvent('undo');
  const closed = effects.find(effect => effect.is(clashClosed))?.value;
  const closedAt = clashes.findIndex(clash => clash.id === closed);
  return clashes.map((clash, index) => clashAt(
    clash, closedAt < 0 ? placeAfter(clash, changes, newDoc, isUndone) : placeBeside(clash, changes, newDoc, index > closedAt), newDoc,
  ));
}

/* An end of a range before a change, for the change's undo. */
interface LostEdge {
  /* Its position in the text that the undo leaves. */
  back: number;
  /* Where it is in the text that the undo starts from: the start of what the
     change wrote there, or the same place in the text the change left alone. */
  at: number;
  /* `at` counts back from the text's end, for a place after the change. The
     rest of a composition moves it no further then. */
  isAfter: boolean;
}

interface LostRange {
  from: LostEdge;
  to: LostEdge;
}

/* The place of a clash before a change, for the change's undo. */
interface LostPlace {
  id: string;
  empty: boolean;
  own: LostRange;
  zone: LostRange;
}

/* Undo and redo give a clash back the lines it had before the change they
   take back. CodeMirror maps the effect through a change outside the undo
   history, which moves both positions by as much, and what the undo writes then
   goes in after what that change wrote at the same place. */
const placeRestored = StateEffect.define<LostPlace>({
  map(lost, changes) {
    const moved = ({ back, at, isAfter }: LostEdge): LostEdge => {
      const place = isAfter ? changes.length - at : at;
      const now = changes.mapPos(place, 1);
      return { back: back + now - place, at: isAfter ? changes.newLength - now : now, isAfter };
    };
    const range = ({ from, to }: LostRange): LostRange => ({ from: moved(from), to: moved(to) });
    return { ...lost, own: range(lost.own), zone: range(lost.zone) };
  },
});

/* Where an undo that ends in `doc` leaves a clash whose place it brings back.
   A version may have taken text that the change wrote over the clash, and the
   place then comes out before the text's start, or its end before its start. */
function restoredPlace({ empty, own, zone }: LostPlace, doc: Text): ClashPlace {
  const range = ({ from, to }: LostRange): SourceRange => {
    const start = Math.max(0, from.back);
    return { from: start, to: Math.max(start, to.back) };
  };
  return { empty, own: empty ? betweenLines(doc, range(own).from) : range(own), zone: range(zone) };
}

const openClashes = StateField.define<readonly OpenClash[]>({
  create: () => [],
  update(_clashes, tr) {
    let next = movedClashes(tr);
    for (const effect of tr.effects) {
      if (effect.is(setClashes)) next = effect.value.map(clash => openedClash(clash, tr.newDoc));
      else if (effect.is(clashClosed)) next = next.filter(clash => clash.id !== effect.value);
      else if (effect.is(placeRestored)) {
        const lost = effect.value;
        next = next.map(clash => (clash.id === lost.id ? clashAt(clash, restoredPlace(lost, tr.newDoc), tr.newDoc) : clash));
      }
    }
    return tr.docChanged ? inOrder(next) : next;
  },
  provide: field => sourceRanges.from(field),
});

function openIn(state: EditorState): readonly OpenClash[] {
  return state.field(openClashes, false) ?? [];
}

/* The clashes the editor shows, in the text's positions now. */
export function shownClashes(state: EditorState): readonly ShownClash[] {
  return openIn(state);
}

/* A deletion can take a clash's lines and more, and no position tells where
   they were once undo writes them again. So this gives the place of each
   clash that mapping back from `after`, its places after `tr`, would miss. A
   change that takes a line break of the zone or beside it always counts:
   the history can join it with the next change, and then one undo writes back
   what both took. The later changes of a composition write over what its first
   one wrote, and that one gives the place for all of them. What takes an undo
   back is a redo, which moves a place as the change itself did. */
function lostPlaces(tr: Transaction, after: readonly OpenClash[]): LostPlace[] {
  const isCompositionGoingOn = tr.isUserEvent('input.type.compose') && !tr.isUserEvent('input.type.compose.start');
  if (!tr.docChanged || isCompositionGoingOn) return [];
  const { doc } = tr.startState;
  const lostEdge = (edge: number): LostEdge => {
    let at = tr.changes.mapPos(edge);
    let isAfter = false;
    tr.changes.iterChangedRanges((start, end, newStart) => {
      if (start <= edge && edge <= end) at = newStart;
      isAfter ||= end < edge;
    });
    return { back: edge, at: isAfter ? tr.newDoc.length - at : at, isAfter };
  };
  const lostRange = ({ from, to }: SourceRange): LostRange => ({ from: lostEdge(from), to: lostEdge(to) });
  return openIn(tr.startState).flatMap(({ id, empty, own, zone }) => {
    const kept = after.find(clash => clash.id === id);
    if (!kept) return [];
    const back = placeAfter(kept, tr.changes.invertedDesc, doc, !tr.isUserEvent('undo'));
    let tookBreak = false;
    tr.changes.iterChangedRanges((start, end) => {
      tookBreak ||= start <= zone.to && end >= zone.from && doc.sliceString(start, end).includes('\n');
    });
    /* The paragraph may come back with what the user has typed on its line. */
    const isOwnBack = back.own.from <= own.from && back.own.to >= own.to;
    const isZoneBack = back.zone.from === zone.from && back.zone.to === zone.to;
    if (isOwnBack && isZoneBack && !tookBreak) return [];
    return [{ id, empty, own: lostRange(own), zone: lostRange(zone) }];
  });
}

/* Such a change carries those places in its undo. It is an undo step of its
   own, because the history maps the effects of a change that joins a step
   through the changes already in it, and these don't stand in that text. A
   composition always joins its own changes into one step, and it only writes
   where its first one did, so nothing else may join them. */
const restorePlaces: Extension = [
  invertedEffects.of(tr => lostPlaces(tr, openIn(tr.state)).map(lost => placeRestored.of(lost))),
  EditorState.transactionExtender.of((tr) => {
    const isComposed = openIn(tr.startState).length > 0 && tr.isUserEvent('input.type.compose');
    return isComposed || lostPlaces(tr, movedClashes(tr)).length > 0 ? { annotations: isolateHistory.of('full') } : null;
  }),
];

/* The place in `theirs` for a caret at `at` in the user's lines: the same one
   where both sides hold the text right before it, or else the text right after
   it, and otherwise the end. */
function caretInTheirs(mine: Text, theirs: Text, at: number): number {
  const changes = ChangeSet.of(textEdits(mine, theirs), mine.length);
  return (at > 0 ? changes.mapPos(at, -1, MapMode.TrackBefore) : null) ?? changes.mapPos(at, 1, MapMode.TrackAfter)
    ?? theirs.toString().trimEnd().length;
}

/* The user's own undoable edit that puts the other side's lines in place of
   the user's, and closes that clash. The lines go in as whole lines, also when
   the user has deleted the paragraph or joined it to the text beside it. A
   caret in the user's lines goes to its place in the new ones. They hold
   exactly what the other side saved, so the filters that repair the user's
   typing don't see the edit. Null when the clash isn't open. */
export function takeTheirs(state: EditorState, id: string): TransactionSpec | null {
  const clash = shownClashes(state).find(shown => shown.id === id);
  if (!clash) return null;
  const { doc } = state;
  let { from, to } = clash;
  const theirs = clash.theirs.map(wellFormed);
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  /* The text the lines meet at a side where the user's own have no line break,
     or on both sides when the user's have no text. */
  let over: string | null = null;
  let under: string | null = null;
  if (from > first.from) over = doc.sliceString(first.from, from);
  else if (first.number > 1 && from === to) over = doc.line(first.number - 1).text;
  if (to < last.to || clash.empty) under = doc.sliceString(to, last.to);
  else if (last.number < doc.lines && from === to) under = doc.line(last.number + 1).text;
  const lines: string[] = [];
  let caret: number | null = null;
  if (theirs.length > 0) {
    if (from > first.from) lines.push('');
    /* A blank line keeps them from reading as one block with that text. */
    if (over !== null && !blockEdge([over, ...theirs], 1)) lines.push('');
    const { head } = state.selection.main;
    /* Each line put in above the new ones is one line break. */
    if (head >= from && head <= to) caret = from + lines.length + caretInTheirs(doc.slice(from, to), Text.of(theirs), head - from);
    lines.push(...theirs);
    if (under !== null && !blockEdge([...theirs, under], theirs.length)) lines.push('');
    if (to < last.to || (clash.empty && from === first.from)) lines.push('');
  } else if (!clash.empty && from === first.from && to === last.to) {
    /* Deleted lines take one of the line breaks around them along. */
    if (to < doc.length) to += 1;
    else if (from > 0) from -= doc.sliceString(from - 2, from) === '\r\n' ? 2 : 1;
  }
  return {
    changes: { from, to, insert: lines.length > 0 ? Text.of(lines) : Text.empty },
    selection: caret === null ? undefined : { anchor: caret },
    effects: clashClosed.of(id),
    annotations: isolateHistory.of('full'),
    userEvent: 'input',
    filter: false,
  };
}

export const clashPlaces: Extension = [openClashes, restorePlaces];
