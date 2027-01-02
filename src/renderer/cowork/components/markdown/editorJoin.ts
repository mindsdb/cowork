import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import {
  Annotation, ChangeSet, EditorState, StateField, Text, Transaction, type AnnotationType, type ChangeDesc, type Extension,
  type StateEffect, type TransactionSpec,
} from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

import { selectionInCode } from './markdownCommands';
import type { LineSeparator } from './markdownEditorText';

/* Marks the transaction that merges another writer's version into the open
   text, so nothing takes it for the user's typing. */
export const joinsVersion: AnnotationType<true> = /*@__PURE__*/ Annotation.define<true>();

/* Another writer's changes to the open text. */
export interface EditorJoin {
  /* Positions in the current document. */
  changes: readonly { from: number; to: number; insert: Text }[];
  /* The line break the text joins its lines with once the changes are in. */
  separator: LineSeparator;
  /* Effects for the same transaction, with positions in the changed document. */
  effects?: readonly StateEffect<unknown>[];
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/* A stretch of text, from one position to another. */
interface Span {
  from: number;
  to: number;
}

/* A position in the text and how far down the window its row's top is. */
interface RowPlace {
  pos: number;
  top: number;
}

/* How far the editor's own scroller and every element around it are scrolled,
   the innermost first. The last one is the page's root element, which scrolls
   the window. */
interface ScrollPlaces {
  places: readonly { element: HTMLElement; top: number; left: number }[];
  /* Those of them that can scroll up and down. */
  scrollers: readonly HTMLElement[];
}

function scrollPlaces(view: EditorView): ScrollPlaces {
  const around: HTMLElement[] = [];
  for (let element: HTMLElement | null = view.scrollDOM; element; element = element.parentElement) around.push(element);
  return {
    places: around.map(element => ({ element, top: element.scrollTop, left: element.scrollLeft })),
    scrollers: around.filter(element => /auto|scroll/.test(getComputedStyle(element).overflowY)),
  };
}

/* Whether `changes` take out all the text in a range. */
function takesOut(changes: ChangeDesc, { from, to }: Span): boolean {
  let all = false;
  changes.iterChangedRanges((start, end) => { all ||= start <= from && end >= to; });
  return all;
}

/* Whether `changes` change what a line holds, other than by text that goes in
   at its start or its end. */
function changesLine(changes: ChangeDesc, { from, to }: Span): boolean {
  let changed = false;
  changes.iterChangedRanges((start, end) => { changed ||= start < to && end > from; });
  return changed;
}

/* The part of the window that shows the text, or null when none of it is on
   screen, as in an editor that `display: none` hides. */
interface TextBox {
  left: number;
  top: number;
  bottom: number;
}

function textBox(view: EditorView, { scrollers }: ScrollPlaces): TextBox | null {
  const text = view.contentDOM.getBoundingClientRect();
  const boxes = [text, ...scrollers.map(scroller => scroller.getBoundingClientRect())];
  const top = Math.max(...boxes.map(box => box.top));
  const bottom = Math.min(...boxes.map(box => box.bottom));
  return top < bottom ? { left: text.left, top, bottom } : null;
}

/* The caret's row when it is on screen, or null. */
function caretRow(view: EditorView, { top, bottom }: TextBox): { top: number } | null {
  const caret = view.coordsAtPos(view.state.selection.main.head);
  return caret && caret.bottom > top && caret.top < bottom ? caret : null;
}

/* Whether the text is on screen without the caret, so the next key would go
   where the user isn't looking. */
export function isCaretOffScreen(view: EditorView): boolean {
  const box = textBox(view, scrollPlaces(view));
  return box !== null && caretRow(view, box) === null;
}

/* The row that `tr` must leave where it is on screen, at its position after
   it: the caret's row, or the first one on screen that holds text when the
   caret is off screen or the focus is outside the editor. A note's box and the
   selection's toolbar are in the editor, beside the row they are about. A join
   can take that row's text away, and then the first row that it leaves alone
   stays, or else what comes after the top row takes its place. A blank line
   holds nothing to take, and the user's own change takes no row away, since
   what it puts there is what the user looks for. Text inserted right at a row
   goes above it. With no caret to hold and nothing scrolled, no row stays: the
   user is at the top, and a new text shows from its top. */
function rowToHold(view: EditorView, box: TextBox, { scrollers }: ScrollPlaces, tr: Transaction): RowPlace | null {
  const { left, top, bottom } = box;
  const { doc, selection: { main: { head } } } = tr.startState;
  const joined = tr.annotation(joinsVersion) ? tr.changes : ChangeSet.empty(doc.length);
  const caretLine = doc.lineAt(head);
  const caret = view.dom.contains(view.root.activeElement) ? caretRow(view, box) : null;
  if (caret && (isBlank(caretLine.text) || !takesOut(joined, caretLine))) {
    return { pos: tr.newSelection.main.head, top: caret.top };
  }
  if (scrollers.every(scroller => scroller.scrollTop <= 0)) return null;
  const first = view.posAtCoords({ x: left, y: top + 1 }, false);
  const last = view.posAtCoords({ x: left, y: bottom - 1 }, false);
  let held = first;
  for (let line = doc.lineAt(first); line.from <= last; line = doc.line(line.number + 1)) {
    if (!isBlank(line.text) && !changesLine(joined, line)) {
      held = Math.max(first, line.from);
      break;
    }
    if (line.number === doc.lines) break;
  }
  const row = view.coordsAtPos(held);
  return row && { pos: tr.changes.mapPos(held, 1), top: row.top };
}

/* Puts every element around the editor back to where it was scrolled. */
function scrollBack({ places }: ScrollPlaces) {
  for (const { element, top, left } of places) {
    element.scrollTop = top;
    element.scrollLeft = left;
  }
}

/* Puts the scrollers back to where they were. Then they bring the row back,
   when there is one, from the inside out: each one gives what it can of the way
   that is left, so an outer one moves only when the ones inside it can't bring
   the row back.

   With a measure asked for, reading a position makes CodeMirror lay out the
   last change and scroll first. That measure also takes in the height of
   widget content that came in since the last one. Otherwise the next frame's
   measure would find it and scroll by it a second time. */
function holdRow(view: EditorView, places: ScrollPlaces, row: RowPlace | null) {
  view.requestMeasure();
  view.coordsAtPos(row?.pos ?? 0);
  scrollBack(places);
  if (!row) return;
  for (const scroller of places.scrollers) {
    const now = view.coordsAtPos(row.pos);
    if (now) scroller.scrollTop += now.top - row.top;
  }
}

/* Dispatches a transaction with the user's row on screen kept where it is. A
   widget as tall as the screen, such as a clash in a narrow pane, can have the
   user's text below it. When the user closes it, that text comes up into view.

   CodeMirror then scrolls the row to its place, so it draws the text around
   the row even when the changes move the row far away. The scroll has a
   transaction of its own, since CodeMirror cuts a scroll that comes with a
   change to the length the text had before it.

   CodeMirror also scrolls the elements around the editor, and the window,
   when the innermost scroller has nowhere to go or no reason to move. So
   holdRow() puts each of them right once the change is laid out.

   That runs at once, so a second change in the same task starts from a row
   that is in its place, as when the user closes a clash and what they typed
   is merged first. It runs again in a microtask, when React has put the
   widgets' content in and before any key the user presses, unless the text
   has changed again by then. */
export function dispatchInPlace(view: EditorView, spec: TransactionSpec) {
  const tr = view.state.update(spec);
  const places = scrollPlaces(view);
  const box = textBox(view, places);
  if (!box) {
    view.dispatch(spec);
    return;
  }
  const held = rowToHold(view, box, places, tr);
  const row = !held || held.top < box.bottom || tr.annotation(joinsVersion) ? held : { ...held, top: box.top };
  view.dispatch(spec);
  if (row) {
    /* An editor as tall as its text never scrolls itself, and an element
       around it does, such as a side column. */
    const scrolling = places.scrollers.find(scroller => scroller.scrollHeight > scroller.clientHeight) ?? view.scrollDOM;
    view.dispatch({ effects: EditorView.scrollIntoView(row.pos, { y: 'start', yMargin: row.top - scrolling.getBoundingClientRect().top }) });
  }
  const changed = view.state.doc;
  holdRow(view, places, row);
  queueMicrotask(() => { if (view.state.doc === changed) holdRow(view, places, row); });
}

/* Takes note of the user's row on screen, or the first one, and of how far
   everything around the editor is scrolled. The answer puts them back, once
   what stands over the editor has changed, or once a hidden editor shows
   again: what scrolls around it forgets its place while the editor's text is
   gone. Without its text as it was, the row is no longer at its position, so
   only the scrollers go back.

   A text that nobody has put the caret in or scrolled has no row to keep: it
   shows from its start, under what comes in over it. */
export function keepPlace(view: EditorView): () => void {
  /* Reading a position makes CodeMirror scroll first where a key just asked it
     to, so the places below are the ones the user sees next. */
  view.coordsAtPos(view.state.selection.main.head);
  const places = scrollPlaces(view);
  const { doc } = view.state;
  const box = textBox(view, places);
  const row = box && rowToHold(view, box, places, view.state.update({}));
  const holdBelow = () => {
    if (!row || view.state.doc !== doc) return;
    holdRow(view, places, row);
    /* What came in over the editor can cover the row, or have gone from there.
       The first row on screen goes down and up with the editor's top. The
       caret's row only moves down when it would show less than it did. */
    const below = row.top - box.top;
    const shown = textBox(view, places)?.top ?? box.top;
    const isCaret = row.pos === view.state.selection.main.head;
    const top = isCaret ? Math.max(row.top, shown + Math.min(0, below)) : shown + below;
    if (top !== row.top) holdRow(view, places, { ...row, top });
  };
  return () => {
    /* This comes first, since CodeMirror draws only the text that the
       scrollers show. */
    scrollBack(places);
    holdBelow();
    /* An editor that shows again draws its tables anew, and React puts their
       content in after this. */
    queueMicrotask(holdBelow);
  };
}

/* Puts another writer's changes into the text in one transaction outside the
   undo history, with the user's caret and the user's row on screen kept.

   Text inserted right at the caret goes after it, as CodeMirror maps a
   selection. The text's start is the exception: no line above it can carry
   the new text, so the caret there moves past the insertion and the next key
   lands in the user's own line. An empty text holds no such line, and its
   caret stays at the start.

   Text can take the place of the caret's blank line, as where the new text
   ends without a line break. The caret then goes to the end of that text, so
   the next key doesn't land in front of the other writer's words.

   A selection keeps the words it holds that the changes leave alone. When it
   lies inside one replaced stretch, CodeMirror maps its start past its end,
   and the next key would delete what lies between the two. The selection
   then becomes a caret at the start of the new words. */
export function dispatchJoin(view: EditorView, given: EditorJoin['changes'], effects: readonly StateEffect<unknown>[]) {
  const { doc, selection: { main } } = view.state;
  const changes = view.state.changes(given);
  const annotations = [Transaction.addToHistory.of(false), joinsVersion.of(true)];
  const mapped = main.map(changes);
  const pastStart = main.to === 0 && doc.length > 0 ? changes.mapPos(0, 1) : 0;
  const line = changes.apply(doc).lineAt(mapped.head);
  const lineTaken = main.empty && doc.length > 0 && isBlank(doc.lineAt(main.head).text) && !isBlank(line.text);
  /* Where the caret goes, or null for the selection as CodeMirror maps it. */
  const caret = pastStart > 0 ? pastStart : lineTaken ? line.to : mapped.from > mapped.to ? mapped.to : null;
  const selection = caret === null ? undefined : { anchor: caret };
  dispatchInPlace(view, { changes, selection, effects, annotations });
}

/* Words that a join puts inside lines of text, at their place in the text
   after it, with the line breaks and the marks between them. */
interface JoinedWords extends Span {
  /* The text before the join that the words belong to: what they replace, or
     else the character on each side of the place where they go in. A list
     mark can also belong to the rest of its line. */
  within: Span;
}

/* A mark that starts a list item, a quote or a heading, with no text after it. */
const LONE_MARK = /^[ \t]*(?:#{1,6}|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?)[ \t]*$/;

/* Whether `changes` put in more than three quarters of a line of the text
   after them. */
function isMostlyNew({ from, to }: Span, changes: ChangeSet): boolean {
  let added = 0;
  changes.iterChangedRanges((_fromA, _toA, start, end) => { added += Math.max(0, Math.min(to, end) - Math.max(from, start)); });
  return added > (to - from) * 0.75;
}

/* The words that a join puts inside lines that hold text. What goes on a blank
   line is the other writer's own. In a piece of several lines, so is each line
   that is mostly new, since another writer's line can share a word with the
   text it goes into. Such lines keep the line breaks of the piece, and only
   what it puts on its first and on its last line can be words. A piece with no
   such line is words as a whole, its line breaks too. */
function joinedWords({ startState: { doc }, changes, newDoc }: Transaction): JoinedWords[] {
  const words: JoinedWords[] = [];
  changes.iterChanges((fromA, toA, from, to, inserted) => {
    const start = doc.lineAt(fromA);
    if (isBlank(start.text)) return;
    const end = doc.lineAt(toA).to;
    const lines = inserted.toJSON();
    const last = lines.length - 1;
    const firstLine = newDoc.lineAt(from).number;
    const own = lines.map((text, index) => last > 0 && !isBlank(text) && isMostlyNew(newDoc.line(firstLine + index), changes));
    const hasOwn = own.includes(true);
    const lastFrom = hasOwn ? to - lines[last].length : from;
    const around = fromA < toA ? { from: fromA, to: toA } : { from: fromA - 1, to: toA + 1 };
    /* A mark belongs to the rest of the line that it starts. */
    const isMark = !own[last] && toA < end && (last > 0 || fromA === start.from) && LONE_MARK.test(lines[last]);
    if (isMark) words.push({ from: lastFrom, to, within: { from: toA, to: end } });
    if (hasOwn) {
      if (!own[0]) words.push({ from, to: from + lines[0].length, within: around });
      if (!own[last] && !isMark) words.push({ from: lastFrom, to, within: around });
    } else {
      words.push({ from, to, within: around });
    }
  });
  return words.filter(word => word.from < word.to);
}

function deletion(spans: readonly Span[], length: number): ChangeSet {
  return ChangeSet.of(spans.map(({ from, to }) => ({ from, to })), length);
}

/* What `deleted` takes out, with stretches that touch as one. */
function spansOf(deleted: ChangeDesc): Span[] {
  const spans: Span[] = [];
  deleted.iterChangedRanges((from, to) => { spans.push({ from, to }); });
  return spans;
}

/* What is left of `spans` after `changes`, without the text put inside them. */
function spansAfter(spans: readonly Span[], changes: ChangeDesc): Span[] {
  return spansOf(deletion(spans, changes.length).mapDesc(changes));
}

/* One step of the undo history, or of what redo brings back. */
interface HistoryStep {
  /* The change that takes the step back, as the history holds it. It starts
     from the text that the steps after this one leave. */
  back: ChangeDesc;
  /* The words in that text that joins put inside, or in place of, text that
     this step and the ones after it take out. */
  words: readonly Span[];
}

/* The deletion of the words that go when `changes` take a step back: those that
   stand right beside what the changes take out or put back. */
function wordsWith(changes: ChangeDesc, words: readonly Span[]): ChangeSet {
  const beside = spansOf(deletion(words, changes.length)).filter(({ from, to }) => changes.touchesRange(from, to));
  return deletion(beside, changes.length);
}

/* The steps after a change that isn't in the history, moved as the history
   moves them, with the words that the change put in. */
function stepsAfter(steps: readonly HistoryStep[], changes: ChangeDesc, joined: readonly JoinedWords[]): HistoryStep[] {
  const next: HistoryStep[] = [];
  /* The change, and the words it put in, as they are in each step's text. */
  let change = changes;
  let added = joined;
  /* What the steps so far take back, from the text before the change. */
  let taken: ChangeDesc = ChangeSet.empty(changes.length);
  for (const { back, words } of [...steps].reverse()) {
    taken = taken.composeDesc(back);
    /* A join can also put its words inside the words of an earlier one. */
    const all = taken.composeDesc(deletion(spansAfter(words, back), back.newLength));
    const moved = back.mapDesc(change);
    next.push({ back: moved, words: [...spansAfter(words, change), ...added.filter(word => takesOut(all, word.within))] });
    added = added.map(word => ({ ...word, from: moved.mapPos(word.from, 1), to: moved.mapPos(word.to, -1) }));
    change = change.mapDesc(back, true);
  }
  return next.reverse();
}

/* Whether two changes to one text change the same places in it. */
function sameChanges(one: ChangeDesc, other: ChangeDesc): boolean {
  const places = (changes: ChangeDesc) => {
    const ends: number[] = [];
    changes.iterChangedRanges((from, to, fromAfter, toAfter) => { ends.push(from, to, fromAfter, toAfter); });
    return ends.join();
  };
  return places(one) === places(other);
}

/* The steps under the last one, once `changes` have taken that one back with
   the words that go with it. */
function stepsUnder(steps: readonly HistoryStep[], changes: ChangeDesc): HistoryStep[] {
  const last = steps.at(-1);
  if (!last) return [];
  const gone = wordsWith(last.back, last.words);
  const isAsHeld = sameChanges(gone.composeDesc(last.back.mapDesc(gone)), changes);
  /* CodeMirror can put text back on the other side of joined words than `back`
     has it. The steps under it then go by where the text really went. */
  const moved = isAsHeld ? gone.mapDesc(last.back) : last.back.invertedDesc.composeDesc(changes);
  return stepsAfter(steps.slice(0, -1), moved, []);
}

/* Each list ends with the step that the next undo, or the next redo, takes back. */
interface HistorySteps {
  done: readonly HistoryStep[];
  undone: readonly HistoryStep[];
}

/* The steps after a transaction that changes the text. */
function stepsNow({ done, undone }: HistorySteps, tr: Transaction): HistorySteps {
  const { changes } = tr;
  if (tr.annotation(Transaction.addToHistory) === false) {
    const words = tr.annotation(joinsVersion) ? joinedWords(tr) : [];
    return { done: stepsAfter(done, changes, words), undone: stepsAfter(undone, changes, words) };
  }
  const step: HistoryStep = { back: changes.invertedDesc, words: [] };
  if (tr.isUserEvent('undo')) return { done: stepsUnder(done, changes), undone: [...undone, step] };
  if (tr.isUserEvent('redo')) return { done: [...done, step], undone: stepsUnder(undone, changes) };
  const last = done.at(-1);
  const depth = undoDepth(tr.state);
  if (last && depth === done.length) {
    /* The history made the change part of its last step. */
    const grown = { back: step.back.composeDesc(last.back), words: spansAfter(last.words, changes) };
    return { done: [...done.slice(0, -1), grown], undone: [] };
  }
  /* The history drops its first steps once there are many. */
  return { done: [...done, step].slice(-depth), undone: [] };
}

/* The steps of the undo history, one for one as CodeMirror holds them. Its
   history has no place for the words of a join, and would leave them behind
   when it takes out the text around them. */
const historySteps = /*@__PURE__*/ StateField.define<HistorySteps>({
  create: () => ({ done: [], undone: [] }),
  update(steps, tr) {
    const { done, undone } = tr.docChanged ? stepsNow(steps, tr) : steps;
    /* The history drops its last steps where nothing of them is left. */
    return { done: done.slice(0, undoDepth(tr.state)), undone: undone.slice(0, redoDepth(tr.state)) };
  },
});

/* A change that cuts into joined words is an undo step of its own. As part of
   the step that the words go with, its undo would bring the cut part back. */
const cutsAreSteps = /*@__PURE__*/ EditorState.transactionExtender.of((tr) => {
  const words = tr.startState.field(historySteps).done.at(-1)?.words ?? [];
  let cuts = false;
  tr.changes.iterChangedRanges((start, end) => { cuts ||= words.some(({ from, to }) => start < to && end > from); });
  return cuts && !tr.annotation(joinsVersion) ? { annotations: isolateHistory.of('before') } : null;
});

/* What undo and redo need to know of the joins. */
export const joinedText: Extension = [historySteps, cutsAreSteps];

/* An undo or a redo with the joined words that go with its step. It is one
   transaction, so the redo of an undo brings the same words back in the same
   place. Any other transaction comes back as it is.

   CodeMirror runs no transaction filter on an undo, and the undo carries the
   history's older steps, ready for the text that it leaves. So the words go
   out first, in a state that nothing shows, and the undo of that state has
   the older steps for the text without the words. They are an annotation of
   the undo, which its type doesn't show and the spread carries over. */
export function withJoinedWords(tr: Transaction): Transaction {
  const isUndo = tr.isUserEvent('undo');
  if (!isUndo && !tr.isUserEvent('redo')) return tr;
  const { done, undone } = tr.startState.field(historySteps);
  const words = wordsWith(tr.changes, (isUndo ? done : undone).at(-1)?.words ?? []);
  if (words.empty) return tr;
  const { state } = tr.startState.update({ changes: words, annotations: Transaction.addToHistory.of(false), filter: false });
  let whole = tr;
  (isUndo ? undo : redo)({
    state,
    dispatch: (step) => { whole = tr.startState.update({ changes: words }, { ...step, sequential: true, filter: false }); },
  });
  return whole;
}

/* How long after a composition's end CodeMirror still takes a change as the
   composition's last one. */
const COMPOSITION_END_MS = 50;

/* Tells when an input method has finished. CodeMirror can put a
   composition's last change into the text a moment after the composition
   ends. That change makes an update, and the first update that finds nothing
   composing ends the wait. When no change comes, two looks in a row that
   find nothing composing end it. A timer looks while anyone waits, since no
   event tells of every end: Chrome on Android sends `compositionend` to
   CodeMirror's EditContext and not to the page. The wait also ends when the
   view closes. */
export const compositionWait = /*@__PURE__*/ ViewPlugin.fromClass(class {
  private waiting: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly view: EditorView) {}

  settled(): Promise<void> {
    if (!this.view.compositionStarted) return Promise.resolve();
    return new Promise(resolve => {
      if (this.waiting.push(resolve) === 1) this.look(false);
    });
  }

  update() {
    if (!this.view.compositionStarted) this.release();
  }

  destroy() {
    this.release();
  }

  /* `ended` says whether the look before this one found nothing composing. */
  private look(ended: boolean) {
    this.timer = setTimeout(() => {
      const idle = !this.view.compositionStarted;
      if (idle && ended) this.release();
      else this.look(idle);
    }, COMPOSITION_END_MS);
  }

  private release() {
    clearTimeout(this.timer);
    for (const resolve of this.waiting.splice(0)) resolve();
  }
});

/* The text of the line with that number, or '' where the text has no such line. */
function lineText(doc: Text, number: number): string {
  return number >= 1 && number <= doc.lines ? doc.line(number).text : '';
}

/* Where the user's next text would run on in a line that a join put right
   beside the caret. Null on a side where it would not. */
interface JoinedPlaces {
  /* Under a joined line: the start of the caret's blank line, or the end of a
     line of text that took the place of that line. */
  above: number | null;
  /* Over a joined line: the end of the caret's line. */
  below: number | null;
}

const NO_PLACES: JoinedPlaces = { above: null, below: null };

/* The places right after a join. There are none in code, or with text
   selected, since the next text then takes that text's place. A line beside
   the caret can be one that the join wrote, or one that comes next once the
   join has taken blank lines out. When it is the line that the caret stood
   beside before, the user chose to write there, unless it follows from
   `places`, the ones after the join before. */
function placesAfterJoin(places: JoinedPlaces, { startState, changes, state, newDoc, newSelection: { main } }: Transaction): JoinedPlaces {
  if (!main.empty || selectionInCode(state)) return NO_PLACES;
  const line = newDoc.lineAt(main.head);
  const was = startState.doc.lineAt(startState.selection.main.head);
  const stays = (at: number | null) => at !== null && at >= was.from && at <= was.to;
  const tookLine = !isBlank(line.text);
  if (tookLine && !stays(places.above) && !isBlank(was.text)) return NO_PLACES;
  const runsOn = (step: -1 | 1, at: number | null) => {
    if (isBlank(lineText(newDoc, line.number + step))) return false;
    if (stays(at) || isBlank(lineText(startState.doc, was.number + step))) return true;
    const beside = newDoc.lineAt(changes.mapPos(startState.doc.line(was.number + step).from, 1)).number;
    return step < 0 ? beside < line.number - 1 : beside > line.number + 1;
  };
  return {
    above: tookLine ? line.to : runsOn(-1, places.above) ? line.from : null,
    below: runsOn(1, places.below) ? line.to : null,
  };
}

/* The user's text right at each place: after `above` on its line, and before
   `below` on its line. */
function textAt(doc: Text, { above, below }: JoinedPlaces): { after: string; before: string } {
  return {
    after: above === null ? '' : doc.sliceString(above, doc.lineAt(above).to),
    before: below === null ? '' : doc.sliceString(Math.max(doc.lineAt(below).from, above ?? 0), below),
  };
}

/* The places after `changes`, with text that goes in there between the two. */
function placesThrough({ above, below }: JoinedPlaces, changes: ChangeDesc): JoinedPlaces {
  return {
    above: above === null ? null : changes.mapPos(above, -1),
    below: below === null ? null : changes.mapPos(below, 1),
  };
}

/* Those places, until the user chooses another or this one: by a click, a move
   of the caret or a deletion right there. Typing leaves them, so they hold
   again once an undo has taken the typing back. */
const joinedPlaces = /*@__PURE__*/ StateField.define<JoinedPlaces>({
  create: () => NO_PLACES,
  update(places, tr) {
    const next = placesThrough(places, tr.changes);
    /* Text right at a place is what an input method composes, and its blank
       lines come once it has finished. */
    const { after, before } = textAt(tr.startState.doc, places);
    if (tr.isUserEvent('input.type.compose') || !isBlank(after + before)) return next;
    if (tr.annotation(joinsVersion)) return placesAfterJoin(places, tr);
    if (!tr.docChanged) return tr.selection ? NO_PLACES : places;
    const touches = [places.above, places.below].some(at => at !== null && tr.changes.touchesRange(at));
    const keepsPlace = ['input', 'undo', 'redo'].some(event => tr.isUserEvent(event)) || !touches;
    const now = textAt(tr.newDoc, next);
    return keepsPlace && isBlank(now.after + now.before) ? next : NO_PLACES;
  },
});

/* Text that goes in at one position. */
interface Insertion {
  from: number;
  insert: Text;
}

/* The changes that part the user's text at the places from the lines it would
   run on in. None where no text is there, as after Enter, and where an undo
   has left a blank line beside it, or no line. */
function blankLinesAt(doc: Text, places: JoinedPlaces): Insertion[] {
  const { above, below } = places;
  const { after, before } = textAt(doc, places);
  const lines: Insertion[] = [];
  if (above !== null && !isBlank(after)) {
    const { from, number } = doc.lineAt(above);
    if (above > from) lines.push({ from: above, insert: Text.of(['', '', '']) });
    else if (!isBlank(lineText(doc, number - 1))) lines.push({ from: above, insert: Text.of(['', '']) });
  }
  if (below !== null && !isBlank(before) && !isBlank(lineText(doc, doc.lineAt(below).number + 1))) {
    lines.push({ from: below, insert: Text.of(['', '']) });
  }
  return lines;
}

/* The user's first text there, typed, pasted or put there by a format, takes
   its blank lines along in the same transaction, so one undo takes all of it
   back. */
const textTakesBlankLines = /*@__PURE__*/ EditorState.transactionFilter.of((tr) => {
  if (!tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return tr;
  const changes = blankLinesAt(tr.newDoc, placesThrough(tr.startState.field(joinedPlaces), tr.changes));
  return changes.length > 0 ? [tr, { changes, sequential: true }] : tr;
});

/* A line put in above the text that an input method composes can end the
   composition, so composed text gets its blank lines once the input method has
   finished. CodeMirror makes a change with this user event part of the undo
   step before it, however long ago that was. */
const composedTextTakesBlankLines = /*@__PURE__*/ EditorView.updateListener.of(({ view }) => {
  const changes = () => blankLinesAt(view.state.doc, view.state.field(joinedPlaces));
  if (changes().length === 0) return;
  void view.plugin(compositionWait)?.settled().then(() => {
    view.dispatch({ changes: changes(), userEvent: 'input.type.compose' });
  });
});

/* A click on the caret's own place moves nothing, so CodeMirror makes no
   transaction of it. It chooses the place all the same. */
const clickChoosesPlace = /*@__PURE__*/ EditorView.domEventObservers({
  mousedown(_event, view) {
    const { state } = view;
    const { above, below } = state.field(joinedPlaces);
    if (above !== null || below !== null) view.dispatch({ selection: state.selection, userEvent: 'select' });
  },
});

/* Keeps the user's next words a paragraph of their own when a join has put
   text right where the user's blank line was, or right beside it. The blank
   lines around them come with the words and not with the join, so no version
   is saved with a line that nobody wrote. */
export const paragraphBesideJoined: Extension = [
  joinedPlaces, textTakesBlankLines, composedTextTakesBlankLines, clickChoosesPlace,
];
