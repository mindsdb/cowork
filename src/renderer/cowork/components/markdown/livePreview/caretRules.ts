import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import {
  EditorSelection, EditorState, Prec, Transaction, type Extension, type SelectionRange,
} from '@codemirror/state';
import { keymap, ViewPlugin, type Command, type EditorView, type ViewUpdate } from '@codemirror/view';

import { findBlocks, pastBlocks, type LiveBlock, type Tree } from './blocks';
import { caretTouches, userCaret } from './caretSpan';
import { replacedRanges, type ReplacedRange } from './inlineMarks';

/* Where live preview lets a caret rest, so a typed key lands in text that
   shows. Every rule here moves the selection only and never changes the
   text.

   - A caret code puts down, such as the editor's initialLine, the outline's
     revealLine, a merge's replaceText or the caret a view opens with, moves
     past every closed block that holds it, out of a hidden mark it sits
     strictly inside, and past the hidden marks that start its line.
   - A click before a line's first word, while the line's marks hide, moves
     past those marks, as the reader's text starts there.
   - ArrowDown and ArrowUp stop at a closed block's near edge and open it,
     where CodeMirror would step over its widget. */

/* The marks that start a line and hide while the caret is off the line: an
   ATX heading's `#`, a quote's `>`, a bullet and a task's box. */
const LINE_MARKS: ReadonlySet<string> = /*@__PURE__*/ new Set(['HeaderMark', 'QuoteMark', 'ListMark', 'TaskMarker']);

/* How far past a code-placed caret's line the filter parses before it reads
   the blocks, so a block that starts there is whole in the tree, and how
   long that parse may take. A block the parse doesn't reach in time waits
   for the background parse, which codeCaretFollowsParse watches. */
const PARSE_AHEAD = 20_000;
const PARSE_BUDGET_MS = 50;

function isBlank(char: string): boolean {
  return char === ' ' || char === '\t';
}

/* How far the line's leading marks reach while they hide: past its indent,
   each hidden heading, quote or list mark that starts where the one before
   ends, and the space after a bullet or a task's box, which draw as
   widgets. The line's start when no such mark starts the line. `replaced`
   is replacedRanges' list for the line. */
function leadingMarksEnd(
  state: EditorState, tree: Tree, line: { from: number; to: number }, replaced: readonly ReplacedRange[],
): number {
  let at = line.from;
  while (at < line.to && isBlank(state.sliceDoc(at, at + 1))) at += 1;
  let last: ReplacedRange | null = null;
  for (const range of replaced) {
    if (range.from < at) continue;
    if (range.from > at || !LINE_MARKS.has(tree.resolveInner(range.from, 1).name)) break;
    at = range.to;
    last = range;
  }
  if (!last) return line.from;
  return last.widget && isBlank(state.sliceDoc(at, at + 1)) ? at + 1 : at;
}

/* Where a caret that code puts at `pos` goes: past every closed block that
   holds it, then to the end of a hidden range it sits strictly inside, such
   as a link's URL that replaceText's kept offset lands in, then past the
   hidden marks at its line's start, such as an outline jump's caret before
   a heading's `## `. */
function codeCaretAt(state: EditorState, tree: Tree, blocks: readonly LiveBlock[], pos: number): number {
  const at = pastBlocks(state.doc, blocks, pos);
  const line = state.doc.lineAt(at);
  const replaced = replacedRanges(state, line.from, line.to, null, tree);
  const inside = replaced.find(range => range.from < at && at < range.to);
  const out = inside ? inside.to : at;
  return Math.max(out, leadingMarksEnd(state, tree, line, replaced));
}

/* The selection code set, moved by codeCaretAt, or null when no range
   moves. A range that selects text keeps its ends out of closed blocks
   only. */
function codeSelection(state: EditorState, selection: EditorSelection, tree: Tree): EditorSelection | null {
  const blocks = findBlocks(state, tree);
  let moved = false;
  const ranges = selection.ranges.map((range): SelectionRange => {
    const anchor = range.empty ? codeCaretAt(state, tree, blocks, range.anchor) : pastBlocks(state.doc, blocks, range.anchor);
    const head = range.empty ? anchor : pastBlocks(state.doc, blocks, range.head);
    if (anchor === range.anchor && head === range.head) return range;
    moved = true;
    return EditorSelection.range(anchor, head);
  });
  return moved ? EditorSelection.create(ranges, selection.mainIndex) : null;
}

/* The state's tree parsed at least PARSE_AHEAD past the selection's last
   line, when the budget allows, so a block below the first parse's 3,000
   characters is known before the caret is placed. */
function parsedTree(state: EditorState, selection: EditorSelection): Tree {
  const last = Math.max(...selection.ranges.map(range => range.to));
  const upto = Math.min(state.doc.length, state.doc.lineAt(last).to + PARSE_AHEAD);
  return ensureSyntaxTree(state, upto, PARSE_BUDGET_MS) ?? syntaxTree(state);
}

/* A click's caret, moved past the hidden marks at its line's start, or null
   when no range moves. A range that selects text stays, and so does a
   caret on a line the user's caret was already on, whose marks show. */
function pointerSelection(state: EditorState, selection: EditorSelection): EditorSelection | null {
  const tree = syntaxTree(state);
  const caret = state.field(userCaret, false) ?? null;
  let moved = false;
  const ranges = selection.ranges.map((range): SelectionRange => {
    if (!range.empty) return range;
    const line = state.doc.lineAt(range.head);
    if (caretTouches(state, line.from, line.to)) return range;
    const lead = leadingMarksEnd(state, tree, line, replacedRanges(state, line.from, line.to, caret, tree));
    if (range.head >= lead) return range;
    moved = true;
    return EditorSelection.cursor(lead);
  });
  return moved ? EditorSelection.create(ranges, selection.mainIndex) : null;
}

/* Applies the caret rules to each transaction that sets a selection. A
   transaction with any other user event, such as typing or an arrow key,
   keeps the selection it set. */
const caretFilter = /*@__PURE__*/ EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  let selection: EditorSelection | null;
  if (tr.isUserEvent('select.pointer') && !tr.docChanged) {
    selection = pointerSelection(tr.startState, tr.selection);
  } else if (tr.annotation(Transaction.userEvent) !== undefined) {
    return tr;
  } else {
    const state = tr.docChanged ? tr.state : tr.startState;
    selection = codeSelection(state, tr.selection, parsedTree(state, tr.selection));
  }
  return selection ? [tr, { selection, sequential: true }] : tr;
});

/* The background parse can reach a closed block, or a line's marks, after
   code put the caret there and the filter's parse ran out of budget. When
   the tree grows while the caret still sits where code put it, the caret
   moves as the filter would have moved it. The move waits for a microtask,
   since a view refuses a dispatch inside its own update. */
const codeCaretFollowsParse = /*@__PURE__*/ ViewPlugin.fromClass(class {
  private queued = false;
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  update(update: ViewUpdate) {
    if (this.queued || syntaxTree(update.startState) === syntaxTree(update.state)) return;
    if (update.state.field(userCaret, false) !== null) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      const { state } = this.view;
      if (this.destroyed || state.field(userCaret, false) !== null) return;
      const selection = codeSelection(state, state.selection, syntaxTree(state));
      if (selection) this.view.dispatch({ selection });
    });
  }

  destroy() {
    this.destroyed = true;
  }
});

/* The block the caret's default vertical move from `head` to `target` steps
   over or onto: the first one below `head` for a move down, the last one
   above it for a move up. A lone caret outside a block never opens it, so
   any such block is closed. */
function blockCrossed(state: EditorState, head: number, target: number, forward: boolean): LiveBlock | null {
  let crossed: LiveBlock | null = null;
  for (const block of findBlocks(state)) {
    if (forward && block.from > head && block.from <= target) return block;
    if (!forward && block.to < head && block.to >= target) crossed = block;
  }
  return crossed;
}

/* ArrowDown or ArrowUp. CodeMirror moves a caret past a block widget, which
   holds no text, so the arrow keys could never open a closed block. Where
   the default move from a lone caret would cross a closed block, the caret
   stops at the block's near edge with a select event, so the block opens
   as source, as a click on it does. Any other move is the default's. */
function verticalIntoBlock(forward: boolean): Command {
  return (view) => {
    const { state } = view;
    const range = state.selection.main;
    if (state.selection.ranges.length > 1 || !range.empty) return false;
    const block = blockCrossed(state, range.head, view.moveVertically(range, forward).head, forward);
    if (!block) return false;
    view.dispatch({ selection: { anchor: forward ? block.from : block.to }, userEvent: 'select', scrollIntoView: true });
    return true;
  };
}

export const cursorIntoBlockDown: Command = /*@__PURE__*/ verticalIntoBlock(true);
export const cursorIntoBlockUp: Command = /*@__PURE__*/ verticalIntoBlock(false);

/* The caret rules: the filter, the watch on the background parse, and the
   arrow keys, ahead of the editor's own. */
export const caretRules: Extension = [
  caretFilter,
  codeCaretFollowsParse,
  /*@__PURE__*/ Prec.high(keymap.of([
    { key: 'ArrowDown', run: cursorIntoBlockDown },
    { key: 'ArrowUp', run: cursorIntoBlockUp },
  ])),
];
