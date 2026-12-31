import { syntaxTree } from '@codemirror/language';
import {
  StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Range, type RangeSet,
} from '@codemirror/state';
import { BlockWrapper, Decoration, EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view';
import { drawnBlocks, NO_PASSAGE } from '../../components/markdown/livePreview/sourceRanges';
import { widgetHost } from '../../components/markdown/livePreview/widgetHost';
import { clashPlaces, setClashes, shownClashes } from './clashPlaces';
import {
  ClashWidget, compareSides, headId, holdsLiteralBlock, inLiteralBlock, widgetHeights, type ClashPart, type ClashWords, type DrawnClash,
} from './clashWidgets';
import './clash-view.css';

export { ClashActionsContext, type ClashActions } from './ClashParts';
export { setClashes, shownClashes, takeTheirs, type MergedChanges, type ShownClash } from './clashPlaces';

/* Clashes in the editor: for each, two columns under an amber line. This file
   lays them out and draws them again as the text changes. clashPlaces.ts holds
   the clashes and where they sit, and clashWidgets.tsx what each widget
   draws. */

/* CodeMirror draws the page to 500 px above the visible part, about 21 rows,
   and the clash's widgets go with the user's first line. A paragraph of
   several lines whose columns run on further than that would lose the other
   side's column while its last lines still show, so it shows only the amber
   line. A one-line paragraph fills its column and stays drawn at any length. */
const MAX_ROWS = 18;
/* About how many characters fit a row in a column 300 px wide. */
const ROW_CHARACTERS = 40;

function rowsOf(text: string): number {
  return text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / ROW_CHARACTERS)), 0);
}

function tooTall(mine: string, theirs: string): boolean {
  return mine.includes('\n') && Math.max(rowsOf(mine), rowsOf(theirs)) > MAX_ROWS;
}

/* What the editor draws for its clashes. */
interface ClashDrawing {
  /* Each clash's compared words, by its id, so an edit elsewhere on the page
     compares nothing again. */
  words: ReadonlyMap<string, ClashWords>;
  decorations: DecorationSet;
  frames: RangeSet<BlockWrapper>;
  /* An input method composes. The drawing then only moves with the text,
     since a change beside a composition can break it in Chromium. */
  composing: boolean;
}

const changedWord = Decoration.mark({ class: 'library-clash__word' });
/* A line of text right under a clash, which no blank line sets off. */
const lineBelow = Decoration.line({ class: 'library-clash__below' });
/* CodeMirror estimates the height of the lines it hasn't drawn from the first
   short line it finds with nothing but text in it. The lines that carry a
   clash's padding or fill its column are taller than their text, so this mark
   around the text keeps them out of that. It has no style. */
const paddedText = Decoration.mark({ class: 'library-clash__padded', inclusive: true });

/* The element around a clash's lines and widgets, which lays out its columns
   as a grid. It starts at the user's first line of text and also holds the
   line under the last one, since what another extension draws under the last
   line, such as a pasted image's block, is a widget before that next line. So
   clashes on lines right after each other share one. */
interface ClashFrame {
  from: number;
  to: number;
  /* The number of its first line. */
  top: number;
  /* The clash whose heading names the element. */
  named: string;
  /* The last clash in it: where its lines start, and the number of the last. */
  lastFrom: number;
  last: number;
  /* The row of each clash's last line. */
  lastRows: number[];
}

/* The rows of a frame from one line to the next: the line's own, then one for
   each widget that another extension draws under it, and from PART_ROW on the
   widgets of a clash that starts at the next line. An empty row has no height. */
const LINE_ROWS = 100;
const PART_ROW = 50;

function rowOf(frame: ClashFrame, line: number): number {
  return (line - frame.top + 1) * LINE_ROWS;
}

/* Every row is as tall as what stands in it. Where the other side's column is
   the taller one, only the row of the user's last line grows with it. */
function rowSizes({ lastRows }: ClashFrame): string {
  let next = 1;
  return lastRows.map((row) => {
    const sizes = `repeat(${row - next}, minmax(min-content, 0)) min-content`;
    next = row + 1;
    return sizes;
  }).join(' ');
}

function drawClashes(state: EditorState, before: ReadonlyMap<string, ClashWords>): ClashDrawing {
  const { doc } = state;
  const tree = syntaxTree(state);
  const host = state.facet(widgetHost);
  const blocks = state.facet(drawnBlocks);
  const words = new Map<string, ClashWords>();
  const decorations: Range<Decoration>[] = [];
  const frames: ClashFrame[] = [];
  const isText = (number: number) => number >= 1 && number <= doc.lines && /\S/.test(doc.line(number).text);
  const clashes = shownClashes(state);
  clashes.forEach((clash, index) => {
    /* Without the white space at its end. Where the user deleted the paragraph
       with its blank line, the merge brings that line along, and under a
       column whose text ends in a line break, Chromium writes the first
       character of a composition twice. */
    const theirs = clash.theirs.join('\n').trimEnd();
    const first = doc.lineAt(clash.from);
    const last = doc.lineAt(clash.to).number;
    /* The columns start at the user's first line of text. CodeMirror builds a
       frame anew when a composition starts on an empty line that is its
       first, and that breaks the composition. */
    let top = first.number;
    while (top < last && !isText(top)) top += 1;
    const hasText = !clash.empty && isText(top);
    const mine = hasText ? doc.sliceString(clash.from, clash.to, '\n') : '';
    const start = hasText ? doc.line(top) : first;
    const { from } = start;
    /* Text deleted at the page's end stood after its last line. */
    const atEnd = clash.from > from && clash.from === doc.length;
    let frame = frames.at(-1);
    /* The clash above, when the user joined this paragraph to its last line,
       or deleted it there. That clash's columns hold the line, so this one
       shows over them, under that clash's amber line. */
    const shared = frame && !atEnd && frame.last >= start.number ? frame : null;
    const over = index > 0 ? clashes[index - 1] : null;
    const underClash = over !== null && (shared ? over.empty : over.to >= (over.empty ? from : from - 1));
    const drawn: DrawnClash = {
      host, clash, words: null, endRow: 0,
      close: underClash || (!shared && isText(atEnd ? first.number : start.number - 1)),
      /* Only the first clash on the page says what else is merged in. */
      merged: index === 0 ? clash.merged : { kind: 'none' },
    };
    const put = (part: ClashPart, side: number, at = from) => {
      decorations.push(Decoration.widget({ widget: new ClashWidget(part, drawn), block: true, side }).range(at));
    };
    /* Another clash on that line brings the room itself. */
    const setOff = (number: number) => {
      if (!isText(number) || clashes[index + 1]?.from === doc.line(number).from) return;
      const below = doc.line(number);
      decorations.push(lineBelow.range(below.from), paddedText.range(below.from, below.to));
    };
    if (hasText && (shared || tooTall(mine, theirs))) {
      put('line', -5, shared?.lastFrom);
      for (let number = top; number <= last; number += 1) {
        decorations.push(Decoration.line({ class: NO_PASSAGE }).range(doc.line(number).from));
      }
      return;
    }
    const asSource = blocks === null || inLiteralBlock(tree, clash.from, clash.to) || holdsLiteralBlock(state, theirs);
    const known = before.get(clash.id);
    drawn.words = known && known.mine === mine && known.theirs === theirs && known.asSource === asSource
      ? known : compareSides(mine, theirs, asSource);
    words.set(clash.id, drawn.words);
    if (!hasText) {
      /* A pasted image's block under the page's last line comes first. */
      if (atEnd) {
        put('removed', 2, clash.from);
      } else {
        put('removed', -5, shared?.lastFrom);
        if (!shared) setOff(first.number);
      }
      return;
    }
    if (!frame || from > frame.to) {
      frame = { from, to: from, top, named: clash.id, lastFrom: from, last, lastRows: [] };
      frames.push(frame);
    }
    frame.to = last < doc.lines ? doc.line(last + 1).from : clash.to;
    frame.lastFrom = from;
    frame.last = last;
    frame.lastRows.push(rowOf(frame, last));
    drawn.endRow = rowOf(frame, last) + PART_ROW;
    put('line', -5);
    put('box', -4);
    put('theirs', -3);
    put('head', -2);
    for (let number = top; number <= last; number += 1) {
      const line = doc.line(number);
      const names = ['library-clash__yours', NO_PASSAGE];
      if (number === top) names.push('library-clash__yours-first');
      if (number === last) names.push('library-clash__yours-last');
      if (asSource) names.push('library-clash__source');
      decorations.push(Decoration.line({ class: names.join(' ') }).range(line.from));
      if (line.length > 0) decorations.push(paddedText.range(line.from, line.to));
    }
    setOff(last + 1);
    for (const range of drawn.words.yours) decorations.push(changedWord.range(clash.from + range.from, clash.from + range.to));
  });
  for (const frame of frames) {
    for (let number = frame.top; number <= doc.lines && doc.line(number).from <= frame.to; number += 1) {
      const style = `--library-clash-row: ${rowOf(frame, number)}`;
      decorations.push(Decoration.line({ attributes: { style } }).range(doc.line(number).from));
    }
  }
  return {
    words, composing: false,
    decorations: Decoration.set(decorations, true),
    frames: BlockWrapper.set(frames.map(frame => BlockWrapper.create({
      tagName: 'div',
      attributes: {
        class: 'library-clash', role: 'group', 'aria-labelledby': headId(frame.named), style: `grid-template-rows: ${rowSizes(frame)}`,
      },
    }).range(frame.from, frame.to))),
  };
}

function movedDrawing({ words, decorations, frames }: ClashDrawing, changes: ChangeDesc): ClashDrawing {
  return { words, composing: true, decorations: decorations.map(changes), frames: frames.map(changes) };
}

const compositionOver = StateEffect.define<null>();

/* The clashes as the editor draws them, drawn again when a clash, the text,
   its parse or live preview changes. */
const clashDrawing = StateField.define<ClashDrawing>({
  create: state => drawClashes(state, new Map()),
  update(drawing, tr) {
    const { startState, state } = tr;
    const clashes = shownClashes(state);
    if (clashes.length === 0 && shownClashes(startState).length === 0) return drawing;
    if (tr.isUserEvent('input.type.compose')) return movedDrawing(drawing, tr.changes);
    const over = tr.docChanged || tr.effects.some(effect => effect.is(compositionOver) || effect.is(setClashes));
    if (drawing.composing && !over) return drawing;
    const changed = drawing.composing || shownClashes(startState) !== clashes || syntaxTree(startState) !== syntaxTree(state)
      || startState.facet(drawnBlocks) !== state.facet(drawnBlocks);
    return changed ? drawClashes(state, drawing.words) : drawing;
  },
  provide: field => [
    EditorView.decorations.from(field, drawing => drawing.decorations),
    EditorView.blockWrappers.from(field, drawing => drawing.frames),
  ],
});

/* Gives what stands in a frame its row, and has the clashes drawn again once a
   composition is over. */
const clashLayout = ViewPlugin.fromClass(class {
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  /* Gives each widget in a frame its row, after what stands over it. A block
     that live preview draws there stands in place of the line under the last
     clash. Any other extension's widget under a line of the user's belongs to
     the user's column. */
  docViewUpdate() {
    for (const frame of this.view.contentDOM.querySelectorAll('.library-clash')) {
      let line = 0;
      let row = 0;
      let isYours = false;
      for (const el of frame.children) {
        if (!(el instanceof HTMLElement)) continue;
        if (el.classList.contains('cm-line')) {
          line = Number(el.style.getPropertyValue('--library-clash-row'));
          row = line;
          isYours = el.classList.contains('library-clash__yours');
          continue;
        }
        const isPart = el.classList.contains('library-clash-part');
        const isDrawn = el.classList.contains('cm-lp-block');
        row = isDrawn ? line + LINE_ROWS : Math.max(row + 1, isPart ? line + PART_ROW : 0);
        el.style.setProperty('--library-clash-row', String(row));
        el.classList.toggle('library-clash__under-yours', isYours && !isPart && !isDrawn);
      }
    }
    /* A block stays in the text when its clash closes, and CodeMirror takes the
       frame from around it. */
    for (const el of this.view.contentDOM.querySelectorAll('.library-clash__under-yours')) {
      if (!el.parentElement?.classList.contains('library-clash')) el.classList.remove('library-clash__under-yours');
    }
  }

  /* CodeMirror reads the composition's last change just after its end. */
  composed() {
    setTimeout(() => {
      if (this.destroyed || this.view.composing || !this.view.state.field(clashDrawing).composing) return;
      this.view.dispatch({ effects: compositionOver.of(null) });
    });
  }

  destroy() {
    this.destroyed = true;
  }
}, {
  eventObservers: {
    compositionend() {
      this.composed();
    },
  },
});

export const clashView: Extension = [
  clashPlaces,
  clashDrawing,
  widgetHeights,
  clashLayout,
  EditorView.editorAttributes.of({ class: 'library-clash-editor' }),
];
