import {
  Annotation, Transaction, type AnnotationType, type ChangeDesc, type StateEffect, type Text,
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
