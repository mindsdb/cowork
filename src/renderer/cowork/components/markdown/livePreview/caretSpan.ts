import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Transaction } from '@codemirror/state';
import { ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';

/* A span of the text, from one position to another, both counted as
   CodeMirror counts them: one per line break, whatever the separator. */
export interface CaretRange {
  from: number;
  to: number;
}

/* The user events that put the user's caret somewhere: a click or an arrow
   key, typing, a paste, a delete, an undo or a redo, and a drag that moves
   text. `input` covers `input.paste` and `input.type.compose`. */
const USER_EVENTS: readonly string[] = ['select', 'input', 'delete', 'undo', 'redo', 'move.drop'];

function movedByUser(tr: Transaction): boolean {
  return USER_EVENTS.some(event => tr.isUserEvent(event));
}

/* Whether one change replaces the whole text, as the editor's replaceText
   does. The change maps every old position to the start, so a caret mapped
   through it would land on the first block. */
function replacesWholeText(tr: Transaction): boolean {
  let whole = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === tr.startState.doc.length) whole = true;
  });
  return whole;
}

/* Where the user last put the caret, one range per selection range, or null
   while the caret sits where code put it. Live preview reveals the marks and
   opens the blocks this touches, and nothing else, so opening the editor at a
   line, the outline's revealLine and a merge's replaceText each leave every
   mark hidden and every block closed. Edits that come with no user event
   carry it along. */
export const userCaret = StateField.define<readonly CaretRange[] | null>({
  create: () => null,
  update(value, tr) {
    if (movedByUser(tr)) return tr.state.selection.ranges.map(range => ({ from: range.from, to: range.to }));
    if (tr.selection || replacesWholeText(tr)) return null;
    if (!value || !tr.docChanged) return value;
    return value.map(range => ({ from: tr.changes.mapPos(range.from, -1), to: tr.changes.mapPos(range.to, 1) }));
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
