import type { ReactNode } from 'react';
import { language, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { ViewPlugin, WidgetType, type EditorView, type ViewUpdate } from '@codemirror/view';
import { previewLinks, type WidgetHostStore } from '../../components/markdown/livePreview/widgetHost';
import type { TextRange } from './anchorResolver';
import { ClashLine, RemovedClash, TheirColumn, YourHead } from './ClashParts';
import type { MergedChanges, ShownClash } from './clashPlaces';
import { readRenderedSource, renderedToSource, type SourceRange } from './renderedSource';
import { wordChanges } from './wordChanges';

/* What the widgets of a clash draw: its amber line, the headings and the other
   side's column, with the words that differ. clashView.tsx places them. */

/* Blocks whose lines mean nothing alone, or that the reader draws from more
   than the lines a clash holds. */
const LITERAL_BLOCKS: ReadonlySet<string> = new Set([
  'Table', 'FencedCode', 'CodeBlock', 'Frontmatter', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock',
]);

type Tree = ReturnType<typeof syntaxTree>;

/* Whether [from, to], which are whole lines, holds text of such a block, or
   lies inside one when it is empty. */
export function inLiteralBlock(tree: Tree, from: number, to: number): boolean {
  let found = false;
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (LITERAL_BLOCKS.has(node.name) && node.from < to && node.to > from) found = true;
      return !found;
    },
  });
  return found;
}

/* Whether the lines hold such a block when they are read alone, as the
   editor's own parser reads them. */
export function holdsLiteralBlock(state: EditorState, lines: string): boolean {
  const parser = state.facet(language)?.parser;
  return !!parser && inLiteralBlock(parser.parse(lines), 0, lines.length);
}

/* The words that differ between the two sides: the user's as ranges of
   their own lines, and the other side's as offsets in the text its column
   shows. */
export interface ClashWords {
  mine: string;
  theirs: string;
  asSource: boolean;
  yours: readonly SourceRange[];
  others: readonly TextRange[];
}

/* The mark that joins an added part to the words before it. */
export const JOINING_MARK = /^[\s,;:.!?，、。；：！？]+(?=\S)/u;

function withoutJoiningMark(text: string, { start, end }: TextRange): TextRange {
  return { start: start + (JOINING_MARK.exec(text.slice(start, end))?.[0].length ?? 0), end };
}

/* Both sides are compared as they show: as the reader's text, or as written
   where the columns show the source. */
export function compareSides(mine: string, theirs: string, asSource: boolean): ClashWords {
  /* A line can end in a stray carriage return. As a space it still counts as
     one character, where readRenderedSource would join it to the line break. */
  const read = asSource ? null : readRenderedSource(mine.replaceAll('\r', ' '));
  const left = read?.rendered.text ?? mine;
  const right = asSource ? theirs : readRenderedSource(theirs).rendered.text;
  const changes = mine && theirs ? wordChanges(left, right) : [];
  return {
    mine, theirs, asSource,
    yours: changes.flatMap((change) => {
      const words = withoutJoiningMark(left, change.left);
      if (words.start === words.end) return [];
      const place = read ? renderedToSource(read, words) : { from: words.start, to: words.end };
      return place ?? [];
    }),
    others: changes.map(change => withoutJoiningMark(right, change.right)),
  };
}

export type ClashPart = 'line' | 'box' | 'theirs' | 'head' | 'removed';

/* The heading that names the user's column, for the group around it. */
export function headId(id: string): string {
  return `library-clash-yours-${encodeURIComponent(id)}`;
}

/* What every widget of one clash draws from. */
export interface DrawnClash {
  host: WidgetHostStore | null;
  clash: ShownClash;
  merged: MergedChanges;
  /* Null for a clash that shows only its amber line. */
  words: ClashWords | null;
  /* Text or another clash stands right over this one, with no blank line
     between. */
  close: boolean;
  /* The row of the frame's grid that the columns end over. */
  endRow: number;
}

/* One of the widgets a clash draws. Every one stands before the user's first
   line, or before the line that follows a deleted paragraph: CodeMirror reads
   an edit at a line's end back without its line break when a block widget
   stands after that line. */
export class ClashWidget extends WidgetType {
  private readonly key: string;

  constructor(private readonly part: ClashPart, private readonly drawn: DrawnClash) {
    super();
    const { clash: { id, version }, merged, words, close, endRow } = drawn;
    const says = part === 'line' || part === 'removed' ? [merged, close] : null;
    const shows = part === 'theirs' || part === 'removed' ? [words?.theirs, words?.asSource, words?.others] : null;
    this.key = JSON.stringify([part, id, version, says, shows, endRow]);
  }

  eq(other: ClashWidget): boolean {
    return other.key === this.key;
  }

  private node(view: EditorView): ReactNode {
    const { clash: { id, version }, merged, words } = this.drawn;
    const line = { id, version, merged, view };
    const side = {
      version, theirs: words?.theirs ?? '', asSource: words?.asSource ?? false, changed: words?.others ?? [], view,
      onLibraryLink: view.state.facet(previewLinks).onLibraryLink,
    };
    switch (this.part) {
      case 'line': return <ClashLine {...line} />;
      case 'box': return null;
      case 'head': return <YourHead id={headId(id)} />;
      case 'theirs': return <TheirColumn id={id} {...side} />;
      case 'removed': return <RemovedClash {...line} {...side} />;
    }
  }

  private draw(el: HTMLElement, view: EditorView) {
    const { host, close, endRow } = this.drawn;
    el.style.setProperty('--library-clash-end', String(endRow));
    el.classList.toggle('library-clash-part--close', close && (this.part === 'line' || this.part === 'removed'));
    host?.mount(el, this.node(view));
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = `library-clash-part library-clash-part--${this.part}`;
    el.dataset.clashPart = `${this.part} ${this.drawn.clash.id}`;
    const room = view.plugin(widgetHeights)?.heights.get(el.dataset.clashPart);
    if (room) el.style.setProperty('--library-clash-room', `${room}px`);
    this.draw(el, view);
    return el;
  }

  /* The column keeps its element, and a selection in it, while the user
     types and only the marked words change. */
  updateDOM(el: HTMLElement, view: EditorView, from: ClashWidget): boolean {
    if (from.part !== this.part || from.drawn.clash.id !== this.drawn.clash.id) return false;
    this.draw(el, view);
    return true;
  }

  /* A press on the line or in the column leaves the caret where it is. A
     drop still reaches the editor, as it does over live preview's blocks. */
  ignoreEvent(event: Event): boolean {
    return event.type !== 'dragover' && event.type !== 'drop';
  }

  destroy(el: HTMLElement) {
    this.drawn.host?.unmount(el);
  }
}

/* Keeps the height each widget last drew at, for when it scrolls back into view. */
export const widgetHeights = ViewPlugin.fromClass(class {
  readonly heights = new Map<string, number>();

  constructor(private readonly view: EditorView) {}

  update({ geometryChanged, view }: ViewUpdate) {
    if (geometryChanged) view.requestMeasure({ key: this, read: () => this.readHeights() });
  }

  /* The other side's column stands beside the lines without a box around it
     (clash-view.css), and its own element has the height then. */
  private readHeights() {
    for (const el of this.view.contentDOM.querySelectorAll<HTMLElement>('.library-clash-part')) {
      const name = el.dataset.clashPart;
      const content = el.firstElementChild;
      if (name && content) this.heights.set(name, el.offsetHeight || content.getBoundingClientRect().height);
    }
  }
});
