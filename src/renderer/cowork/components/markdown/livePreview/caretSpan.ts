import { syntaxTree } from '@codemirror/language';
import { EditorSelection, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state';
import { ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';

import { joinsVersion } from '../editorJoin';

/* A span of the text, from one position to another, both counted as
   CodeMirror counts them: one per line break, whatever the separator. */
export interface CaretRange {
  from: number;
  to: number;
}

/* The user events that put the user's caret somewhere: a click or an arrow
   key, typing, a paste, a delete, an undo or a redo, and a move of text by
   a drag or by Ctrl-T on a Mac. `input` covers `input.paste` and
   `input.type.compose`, and `move` covers `move.drop` and `move.character`. */
const USER_EVENTS: readonly string[] = ['select', 'input', 'delete', 'undo', 'redo', 'move'];

function movedByUser(tr: Transaction): boolean {
  return USER_EVENTS.some(event => tr.isUserEvent(event));
}

/* Whether one change replaces the whole text, as a join does with a version
   that shares no line with it. The change maps every old position to the
   start, so a caret mapped through it would land on the first block. */
function replacesWholeText(tr: Transaction): boolean {
  let whole = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === tr.startState.doc.length) whole = true;
  });
  return whole;
}

/* A press of a mouse button in the editor. `held` says it is the main
   button's, which selects text until it comes up. */
export const pointerPress = /*@__PURE__*/ StateEffect.define<{ held: boolean }>();
/* The main button came up. */
export const pointerRelease = /*@__PURE__*/ StateEffect.define<null>();

/* The latest press of a mouse button, with the caret and the selection from
   before it. */
interface PointerGesture {
  /* Whether the main button is still down. */
  held: boolean;
  caret: readonly CaretRange[] | null;
  selection: EditorSelection;
  /* Whether the held press set a selection, which becomes the user's caret
     once the button comes up. */
  selected: boolean;
}

/* A press's selection, as CodeMirror dispatches it: on the press, and again
   on each pointer move and each drag scroll until the button comes up. */
function setByPointer(tr: Transaction): boolean {
  return tr.isUserEvent('select.pointer') && !tr.docChanged;
}

/* The latest press. While the button is down, live preview draws the marks
   and the blocks as they were before the press: CodeMirror reads the
   pointer's place again on every move, so a mark or a block that opened
   under the pointer would move the text there and turn a click into a
   selection. Any other transaction that sets a selection or changes the
   text ends a press whose button is up, and moves what a held one keeps. */
export const pointerGesture = /*@__PURE__*/ StateField.define<PointerGesture | null>({
  create: () => null,
  update(gesture, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(pointerPress)) continue;
      const { held } = effect.value;
      return { held, caret: tr.startState.field(userCaret, false) ?? null, selection: tr.startState.selection, selected: false };
    }
    if (!gesture) return null;
    if (tr.effects.some(effect => effect.is(pointerRelease))) return { ...gesture, held: false };
    if (setByPointer(tr)) return gesture.held && !gesture.selected ? { ...gesture, selected: true } : gesture;
    if (!tr.docChanged && !tr.selection) return gesture;
    if (!gesture.held) return null;
    return {
      held: true,
      caret: tr.state.field(userCaret, false) ?? null,
      selection: tr.selection ? tr.newSelection : gesture.selection.map(tr.changes),
      selected: gesture.selected && !tr.selection,
    };
  },
});

/* Whether a held press set the selection, so the user's caret takes it once
   the button comes up. */
export function caretWaits(state: EditorState): boolean {
  const gesture = state.field(pointerGesture, false);
  return !!gesture && gesture.held && gesture.selected;
}

/* The selection live preview opens blocks for: the state's own, or the one
   from before the press while the main button is down. */
export function settledSelection(state: EditorState): EditorSelection {
  const gesture = state.field(pointerGesture, false);
  return gesture?.held ? gesture.selection : state.selection;
}

function selectionRanges(selection: EditorSelection): readonly CaretRange[] {
  return selection.ranges.map(range => ({ from: range.from, to: range.to }));
}

/* Where the user last put the caret, one range per selection range, or null
   while the caret sits where code put it. Live preview reveals the marks and
   opens the blocks this touches, and nothing else, so opening the editor at a
   line and the outline's revealLine each leave every mark hidden and every
   block closed. Edits that come with no user event
   carry it along as they carry the selection, so text that another writer
   adds right after the caret draws as it reads. A join that sets a selection
   keeps the caret with the user's place in the text: past what it adds at the
   text's start, or at the start of the words that replace the selected ones.
   So the user's caret goes there too. A press of the main button moves it
   once the button comes up (pointerGesture). */
export const userCaret = StateField.define<readonly CaretRange[] | null>({
  create: () => null,
  update(value, tr) {
    if (tr.startState.field(pointerGesture, false)?.held) {
      if (setByPointer(tr)) return value;
      if (tr.effects.some(effect => effect.is(pointerRelease))) {
        return caretWaits(tr.startState) ? selectionRanges(tr.state.selection) : value;
      }
    }
    if (movedByUser(tr)) return selectionRanges(tr.state.selection);
    if ((tr.selection && !tr.annotation(joinsVersion)) || replacesWholeText(tr)) return null;
    if (!value || !tr.docChanged) return value;
    if (tr.selection) return selectionRanges(tr.state.selection);
    return value.map((range) => {
      const { from, to } = EditorSelection.range(range.from, range.to).map(tr.changes);
      return { from, to };
    });
  },
});

/* Whether any of the ranges meets [from, to], ends included, so a caret
   just after a closing mark still counts as inside its span. */
export function rangesTouch(ranges: readonly CaretRange[] | null, from: number, to: number): boolean {
  return !!ranges && ranges.some(range => range.from <= to && range.to >= from);
}

/* Whether any of the user's caret ranges meets [from, to], as rangesTouch reads it. */
export function caretTouches(state: EditorState, from: number, to: number): boolean {
  return rangesTouch(state.field(userCaret, false) ?? null, from, to);
}

/* A ViewPlugin that draws `build`'s decorations over the visible ranges. It
   builds them again from the syntax tree when the text, the viewport, the
   selection, the user's caret or the parse changes, so a line that stops
   being a heading loses its look in the same update. It leaves them alone
   while an input method composes, since redrawing beside a composition can
   break it in Chromium, and builds them once the composition ends. */
export function caretDecorations(build: (state: EditorState, ranges: readonly CaretRange[]) => DecorationSet) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    /* Set while a composition holds back a rebuild. */
    stale = false;
    destroyed = false;

    constructor(view: EditorView) {
      this.decorations = build(view.state, view.visibleRanges);
    }

    update(update: ViewUpdate) {
      const changed = update.docChanged || update.viewportChanged || update.selectionSet
        || update.startState.field(userCaret, false) !== update.state.field(userCaret, false)
        || syntaxTree(update.startState) !== syntaxTree(update.state);
      if (!changed && !this.stale) return;
      if (update.view.composing) {
        this.decorations = this.decorations.map(update.changes);
        this.stale = true;
        return;
      }
      this.stale = false;
      this.decorations = build(update.state, update.view.visibleRanges);
    }

    destroy() {
      this.destroyed = true;
    }
  }, {
    decorations: plugin => plugin.decorations,
    eventObservers: {
      /* The composition's last change usually arrives just after this event
         and rebuilds the decorations. When none comes, an empty transaction,
         with no change and no selection, asks for the rebuild. */
      compositionend(_event, view) {
        setTimeout(() => {
          if (this.stale && !this.destroyed && !view.composing) view.dispatch({});
        });
      },
    },
  });
}
