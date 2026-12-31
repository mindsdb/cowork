import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import {
  Annotation, ChangeSet, EditorState, StateField, Transaction, type AnnotationType, type ChangeDesc, type Extension, type StateEffect,
  type Text,
} from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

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

/* A position in the text and how far down the window its row's top is. */
interface RowPlace {
  pos: number;
  top: number;
}

/* The editor's own scroller and every element around it, the innermost
   first. The last one is the page's root element, which scrolls the window. */
function elementsAround(view: EditorView): HTMLElement[] {
  const elements: HTMLElement[] = [];
  for (let element: HTMLElement | null = view.scrollDOM; element; element = element.parentElement) elements.push(element);
  return elements;
}

/* The row that `changes` must leave where it is on screen, at its position
   after them: the caret's row, with the caret at `caretAfter` by then, or
   the first row on screen when the caret is off screen. Text inserted right
   at the first row goes above it. Null when no row is on screen, as in an
   editor that `display: none` hides. */
function rowToHold(
  view: EditorView, scrollers: readonly HTMLElement[], changes: ChangeDesc, caretAfter: number,
): RowPlace | null {
  const text = view.contentDOM.getBoundingClientRect();
  const boxes = scrollers.map(scroller => scroller.getBoundingClientRect());
  const top = Math.max(text.top, ...boxes.map(box => box.top));
  const bottom = Math.min(text.bottom, ...boxes.map(box => box.bottom));
  if (top >= bottom) return null;
  const caret = view.coordsAtPos(view.state.selection.main.head);
  if (caret && caret.bottom > top && caret.top < bottom) return { pos: caretAfter, top: caret.top };
  const first = view.posAtCoords({ x: text.left, y: top + 1 }, false);
  const row = view.coordsAtPos(first);
  return row && { pos: changes.mapPos(first, 1), top: row.top };
}

/* Puts another writer's changes into the text in one transaction outside the
   undo history, with the user's caret and the user's row on screen kept.

   Text inserted right at the caret goes after it, as CodeMirror maps a
   selection. The text's start is the exception: no line above it can carry
   the new text, so the caret there moves past the insertion and the next key
   lands in the user's own line. An empty text holds no such line, and its
   caret stays at the start.

   A selection keeps the words it holds that the changes leave alone. When it
   lies inside one replaced stretch, CodeMirror maps its start past its end,
   and the next key would delete what lies between the two. The selection
   then becomes a caret at the start of the new words.

   The transaction asks CodeMirror to scroll the row to its place, so it
   draws the text around the row even when the changes move the row far away.
   CodeMirror also scrolls the elements around the editor, and the window,
   when the innermost scroller has nowhere to go or no reason to move. So
   once the change is laid out, each of them goes back to where it was. Then
   the scrollers bring the row back, from the inside out: each one gives what
   it can of the way that is left, so an outer one moves only when the ones
   inside it can't bring the row back.

   That runs at once, so a second join in the same task starts from a row
   that is in its place. It runs again in a microtask, when React has put the
   widgets' content in and before any key the user presses, unless the text
   has changed again by then. */
export function dispatchJoin(view: EditorView, given: EditorJoin['changes'], effects: readonly StateEffect<unknown>[]) {
  const { doc, selection: { main } } = view.state;
  const changes = view.state.changes(given);
  const annotations = [Transaction.addToHistory.of(false), joinsVersion.of(true)];
  const mapped = main.map(changes);
  const pastStart = main.to === 0 && doc.length > 0 ? changes.mapPos(0, 1) : 0;
  /* Where the caret goes, or null for the selection as CodeMirror maps it. */
  const caret = pastStart > 0 ? pastStart : mapped.from > mapped.to ? mapped.to : null;
  const selection = caret === null ? undefined : { anchor: caret };
  const around = elementsAround(view);
  const scrollers = around.filter(element => /auto|scroll/.test(getComputedStyle(element).overflowY));
  const row = rowToHold(view, scrollers, changes, caret ?? mapped.head);
  /* An editor as tall as its text never scrolls itself, and an element
     around it does, such as a side column. */
  const scrolling = scrollers.find(scroller => scroller.scrollHeight > scroller.clientHeight) ?? view.scrollDOM;
  const places = around.map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  const toRow = row
    ? [EditorView.scrollIntoView(row.pos, { y: 'start', yMargin: row.top - scrolling.getBoundingClientRect().top })] : [];
  view.dispatch({ changes, selection, effects: [...effects, ...toRow], annotations });
  if (!row) return;
  const joined = view.state.doc;
  const hold = () => {
    /* With a measure asked for, reading a position makes CodeMirror lay the
       change out and scroll first. That measure also takes in the height of
       widget content that came in since the last one. Otherwise the next
       frame's measure would find it and scroll by it a second time. */
    view.requestMeasure();
    view.coordsAtPos(row.pos);
    for (const { element, top, left } of places) {
      element.scrollTop = top;
      element.scrollLeft = left;
    }
    for (const scroller of scrollers) {
      const now = view.coordsAtPos(row.pos);
      if (now) scroller.scrollTop += now.top - row.top;
    }
  };
  hold();
  queueMicrotask(() => { if (view.state.doc === joined) hold(); });
}

/* A stretch of text, from one position to another. */
interface Span {
  from: number;
  to: number;
}

/* Words that a join puts inside a line, at their place in the text after it. */
interface JoinedWords extends Span {
  /* The text before the join that the words belong to: what they replace, or
     else the character on each side of the place where they go in. */
  within: Span;
}

/* The words that a join puts inside lines that hold text. What holds a line
   break, or goes on a blank line, is a line of the other writer's own. */
function joinedWords({ startState: { doc }, changes }: Transaction): JoinedWords[] {
  const words: JoinedWords[] = [];
  changes.iterChanges((fromA, toA, from, to, inserted) => {
    if (inserted.length === 0 || inserted.lines > 1 || doc.lineAt(fromA).text.trim() === '') return;
    words.push({ from, to, within: fromA < toA ? { from: fromA, to: toA } : { from: fromA - 1, to: toA + 1 } });
  });
  return words;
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

/* Whether `changes` take out all the text in a range. */
function takesOut(changes: ChangeDesc, { from, to }: Span): boolean {
  let all = false;
  changes.iterChangedRanges((start, end) => { all ||= start <= from && end >= to; });
  return all;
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
