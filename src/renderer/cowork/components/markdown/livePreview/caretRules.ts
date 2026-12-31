import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, Transaction, type Extension, type SelectionRange } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin, type Command, type ViewUpdate } from '@codemirror/view';

import { joinsVersion } from '../editorJoin';
import { openMarkdownHref, readerLinkKind } from '../markdownReader';
import { findBlocks, pastBlocks, showsSource, type LiveBlock, type Tree } from './blocks';
import { caretWaits, pointerGesture, pointerPress, pointerRelease, rangesTouch, userCaret } from './caretSpan';
import { replacedRanges, type ReplacedRange } from './inlineMarks';
import { previewLinks } from './widgetHost';

/* Where live preview lets a caret rest, so a typed key lands in text that
   shows. Every rule here moves the selection only and never changes the
   text.

   - A caret code puts down, such as the editor's initialLine, the outline's
     revealLine, a merge's replaceText or the caret a view opens with, moves
     past every closed block that holds it, out of a hidden mark it sits
     strictly inside, and past the hidden marks that start its line. A
     caret in or just after a heading's hidden closing `##` moves before it.
   - A click before a line's first word, on a line whose marks hid when the
     press began, moves past those marks, as the reader's text starts there.
   - A press and a move that both stay in one closed block are a click on it.
   - ArrowDown and ArrowUp, and Ctrl-N and Ctrl-P on a Mac, stop at a closed
     block's near edge and open it, where CodeMirror would step over its
     widget. */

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

/* The first position from `at` up to `to` that holds no space or tab. */
function pastBlanks(state: EditorState, at: number, to: number): number {
  let pos = at;
  while (pos < to && isBlank(state.sliceDoc(pos, pos + 1))) pos += 1;
  return pos;
}

/* How far the line's leading marks reach while they hide: past its indent,
   each hidden heading, quote or list mark that starts where the one before
   ends or after the blanks that follow it, as in `- ## ` or `>  - `, and
   the space after a bullet or a task's box, which draw as widgets. Blanks
   that no such mark follows stay before the caret's place, since they
   show. The line's start when no such mark starts the line. `replaced` is
   replacedRanges' list for the line. */
function leadingMarksEnd(
  state: EditorState, tree: Tree, line: { from: number; to: number }, replaced: readonly ReplacedRange[],
): number {
  let next = pastBlanks(state, line.from, line.to);
  let last: ReplacedRange | null = null;
  for (const range of replaced) {
    if (range.from < next) continue;
    if (range.from > next || !LINE_MARKS.has(tree.resolveInner(range.from, 1).name)) break;
    last = range;
    next = pastBlanks(state, range.to, line.to);
  }
  if (!last) return line.from;
  return last.widget && isBlank(state.sliceDoc(last.to, last.to + 1)) ? last.to + 1 : last.to;
}

/* Whether a hidden range is a heading's closing `##` with the blanks before
   it. It ends its line, and a key typed after it would turn the `##` into
   heading text. */
function closesHeading(tree: Tree, line: { from: number; to: number }, range: ReplacedRange): boolean {
  if (range.to !== line.to) return false;
  const mark = tree.resolveInner(range.to, -1);
  return mark.name === 'HeaderMark' && mark.parent !== null && mark.from > mark.parent.from;
}

/* Where a caret that code puts at `pos` goes: past every closed block that
   holds it, then before a heading's hidden closing `##` it sits in or just
   after, or to the end of any other hidden range it sits strictly inside,
   such as a link's URL that replaceText's kept offset lands in, then past
   the hidden marks at its line's start, such as an outline jump's caret
   before a heading's `## `. */
function codeCaretAt(state: EditorState, tree: Tree, blocks: readonly LiveBlock[], pos: number): number {
  const at = pastBlocks(state.doc, blocks, pos);
  const line = state.doc.lineAt(at);
  const replaced = replacedRanges(state, line.from, line.to, null, tree);
  const closing = replaced.find(range => range.from < at && at <= range.to && closesHeading(tree, line, range));
  const inside = replaced.find(range => range.from < at && at < range.to);
  const out = closing ? closing.from : inside ? inside.to : at;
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

function linkAt(target: EventTarget | null): string | undefined {
  return target instanceof Element ? target.closest<HTMLElement>('[data-lp-href]')?.dataset.lpHref : undefined;
}

/* Tells pointerGesture when a press begins and when its button comes up. DOM
   handlers run before CodeMirror's own mousedown handler, so the press is
   known before its first select.pointer. The button can come up outside the
   editor, so the document's events end the press, and a pointer that moves
   with no button down ends one whose mouseup never came, as a drag of text
   or a menu leaves it. */
const pointerPresses = /*@__PURE__*/ ViewPlugin.fromClass(class {
  private held = false;
  private linkPress: { x: number; y: number; anchor?: number } | null = null;
  private dragged = false;

  constructor(private readonly view: EditorView) {}

  open(target: EventTarget | null): boolean {
    const href = linkAt(target);
    if (!href) return false;
    const links = this.view.state.facet(previewLinks);
    const kind = readerLinkKind(href, links.readerPageId);
    if (kind === 'library') links.onLibraryLink?.(href);
    if (kind === 'external') openMarkdownHref(href);
    return true;
  }

  click(event: MouseEvent): boolean {
    return event.button === 0 && !event.shiftKey && !this.dragged && this.open(event.target);
  }

  press(event: MouseEvent): boolean {
    this.release();
    this.held = event.button === 0;
    this.dragged = false;
    this.linkPress = this.held && !event.shiftKey && linkAt(event.target) ? { x: event.clientX, y: event.clientY } : null;
    this.view.dispatch({ effects: pointerPress.of({ held: this.held }) });
    if (!this.held) return false;
    const doc = this.view.contentDOM.ownerDocument;
    doc.addEventListener('mouseup', this.release);
    doc.addEventListener('mousemove', this.moved);
    /* Stop the editor's mousedown before it focuses or places a caret.
       A drag that starts on the link can still select its text. */
    return !!this.linkPress;
  }

  private readonly moved = (event: MouseEvent) => {
    if (event.buttons === 0) return this.release();
    if (!this.linkPress) return;
    const next = { x: event.clientX, y: event.clientY };
    if (!this.dragged && Math.hypot(next.x - this.linkPress.x, next.y - this.linkPress.y) < 4) return;
    this.dragged = true;
    this.linkPress.anchor ??= this.view.posAtCoords(this.linkPress, false);
    const head = this.view.posAtCoords(next, false);
    this.view.focus();
    this.view.dispatch({ selection: { anchor: this.linkPress.anchor, head }, userEvent: 'select.pointer', scrollIntoView: true });
  };

  private readonly release = () => {
    if (!this.held) return;
    this.destroy();
    this.view.dispatch({ effects: pointerRelease.of(null) });
  };

  destroy() {
    this.held = false;
    const doc = this.view.contentDOM.ownerDocument;
    doc.removeEventListener('mouseup', this.release);
    doc.removeEventListener('mousemove', this.moved);
  }
}, {
  eventHandlers: {
    mousedown(event) { return this.press(event); },
    click(event) { return this.click(event); },
    keydown(event) { return event.key === 'Enter' && !event.isComposing && this.open(event.target); },
  },
});

/* Whether a range covers exactly one closed block, as a press and a move
   that both stay in the block make it: CodeMirror reads the block's upper
   half as its start and its lower half as its end, so a small move across
   its middle would select the whole block. */
function overOneBlock(state: EditorState, tree: Tree, range: SelectionRange): boolean {
  return !range.empty && findBlocks(state, tree)
    .some(block => block.from === range.from && block.to === range.to && !showsSource(state, block));
}

/* A click's selection, with a range over exactly one closed block made a
   caret where the press began, and each caret, or range, that falls before
   the hidden marks at its line's start moved to just past them, or null
   when no range moves. The marks count as hidden when they hid as the
   current press began, or, with no press under way, when they hide now. A
   range that reaches the line's text stays, and so does a click on a line
   whose marks show. */
function pointerSelection(state: EditorState, selection: EditorSelection): EditorSelection | null {
  const tree = syntaxTree(state);
  const gesture = state.field(pointerGesture, false) ?? null;
  const caret = gesture ? gesture.caret : state.field(userCaret, false) ?? null;
  const ranges = selection.ranges.map((selected): SelectionRange => {
    const range = overOneBlock(state, tree, selected) ? EditorSelection.cursor(selected.anchor) : selected;
    const line = state.doc.lineAt(range.from);
    if (rangesTouch(caret, line.from, line.to)) return range;
    const lead = leadingMarksEnd(state, tree, line, replacedRanges(state, line.from, line.to, caret, tree));
    return range.to >= lead ? range : EditorSelection.cursor(lead);
  });
  const moved = ranges.some((range, index) => range !== selection.ranges[index]);
  return moved ? EditorSelection.create(ranges, selection.mainIndex) : null;
}

/* Applies the caret rules to each transaction that sets a selection. A
   transaction with any other user event, such as typing or an arrow key,
   keeps the selection it set. So does a join, whose selection is the user's
   own, moved only as far as the join's changes make it. */
const caretFilter = /*@__PURE__*/ EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.annotation(joinsVersion)) return tr;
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

/* Whether the caret still sits where code put it. */
function caretFromCode(state: EditorState): boolean {
  return state.field(userCaret, false) === null && !caretWaits(state);
}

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
    if (!caretFromCode(update.state)) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      const { state } = this.view;
      if (this.destroyed || !caretFromCode(state)) return;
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

/* A key that moves the caret a line down or up. CodeMirror moves a caret
   past a block widget, which holds no text, so these keys could never open
   a closed block. Where the default move from a lone caret would cross a
   closed block, the caret stops at the block's near edge with a select
   event, so the block opens as source, as a click on it does. Any other
   move is the default's. */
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

/* The caret rules: the filter with the press it reads, the watch on the
   background parse, and the keys that move a line down or up, ahead of the
   editor's own. */
export const caretRules: Extension = [
  pointerGesture,
  /*@__PURE__*/ Prec.high(pointerPresses),
  caretFilter,
  codeCaretFollowsParse,
  /*@__PURE__*/ Prec.high(keymap.of([
    { key: 'ArrowDown', run: cursorIntoBlockDown },
    { key: 'ArrowUp', run: cursorIntoBlockUp },
    { mac: 'Ctrl-n', run: cursorIntoBlockDown },
    { mac: 'Ctrl-p', run: cursorIntoBlockUp },
  ])),
];
