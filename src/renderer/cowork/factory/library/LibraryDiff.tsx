import { useEffect, useId, useRef } from 'react';
import { getChunks, mergeViewSiblings, MergeView, type DiffConfig } from '@codemirror/merge';
import {
  EditorState, RangeSetBuilder, StateEffect, StateField, type EditorStateConfig, type Extension, type Text,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { useTranslation } from '../../../lib/i18n';

export interface DiffSide {
  /* Names the version, already translated by the caller. */
  label: string;
  text: string;
}

export interface LibraryDiffProps {
  /* The left side. */
  before: DiffSide;
  /* The right side. */
  after: DiffSide;
}

/* MergeView's own default, a scan limit of 500, gives up early on long pages:
   when three or more edits spread over more than about 16,000 characters, it
   can mark everything from the first edit to the last as one change. A time
   limit instead keeps separate edits apart on long pages, and still stops a
   full rewrite of a long page from holding the window for more than about
   half a second. */
export const LIBRARY_DIFF_CONFIG: DiffConfig = { timeout: 250 };

/* The canvas's diff: 12.5px mono, a removed line tinted and lettered red on
   the left, an added line green on the right, through the theme variables so
   dark mode follows. The changed words inside a line are marked deeper. */
const diffTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--ink-2)', fontSize: '12.5px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.7' },
  '.cm-content': { padding: '10px 0' },
  '.cm-line': { padding: '0 12px' },
  '&.cm-merge-b': { borderInlineStart: '1px solid var(--line)' },
  '&.cm-merge-a .cm-changedLine': { backgroundColor: 'var(--danger-bg)', color: 'var(--danger-text)' },
  '&.cm-merge-b .cm-changedLine': { backgroundColor: 'var(--ok-bg)', color: 'var(--success-text)' },
  '&.cm-merge-a .cm-changedText': { background: 'color-mix(in srgb, var(--danger) 24%, transparent)', borderRadius: '2px' },
  '&.cm-merge-b .cm-changedText': { background: 'color-mix(in srgb, var(--ok) 24%, transparent)', borderRadius: '2px' },
  '&.cm-merge-a .cm-changedLine.cm-unchangedLine, &.cm-merge-b .cm-changedLine.cm-unchangedLine': {
    backgroundColor: 'transparent', color: 'var(--ink-2)',
  },
  '.cm-foldedLines': {
    display: 'block', width: '100%', boxSizing: 'border-box', margin: '0', padding: '3px 12px',
    border: 'none', borderBlock: '1px solid var(--line)', backgroundColor: 'var(--surface-2)',
    color: 'var(--ink-3)', font: 'inherit', fontFamily: 'var(--font-body)', fontSize: '11.5px',
    textAlign: 'start', cursor: 'pointer',
  },
  '.cm-foldedLines:hover': { color: 'var(--ink-2)' },
  '.cm-foldedLines:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
  /* The region around both sides draws the ring when the text has focus. */
  '&.cm-focused': { outline: 'none' },
});

/* MergeView joins two changes that sit one line apart into one chunk and
   tints every line in it. A blank line counts as that one line, so edits to
   two Markdown paragraphs would draw as one change. This class takes the
   tint off each line inside a chunk that no change touches. */
const unchangedLine = Decoration.line({ class: 'cm-unchangedLine' });

function untouchedLineStarts(state: EditorState): number[] {
  const found = getChunks(state);
  if (!found) return [];
  const isA = found.side === 'a';
  const starts: number[] = [];
  for (const chunk of found.chunks) {
    const from = isA ? chunk.fromA : chunk.fromB;
    const to = Math.min(isA ? chunk.toA : chunk.toB, state.doc.length);
    const spans = chunk.changes.map(change =>
      isA ? [from + change.fromA, from + change.toA] : [from + change.fromB, from + change.toB]);
    for (let pos = from; pos < to;) {
      const line = state.doc.lineAt(pos);
      /* A change touches a line when it covers the line's text or its line
         break, or, when it is empty on this side, sits on the line. */
      const touched = spans.some(([start, end]) => start < end
        ? start <= line.to && end > line.from
        : start >= line.from && start <= line.to);
      if (!touched) starts.push(line.from);
      pos = line.to + 1;
    }
  }
  return starts;
}

/* MergeView adds its chunks after it creates each side's state, so this
   reads them again whenever they change. */
const untouchedLines = StateField.define<number[]>({
  create: untouchedLineStarts,
  update: (starts, tr) => getChunks(tr.state)?.chunks === getChunks(tr.startState)?.chunks
    ? starts : untouchedLineStarts(tr.state),
  provide: field => EditorView.decorations.from(field, starts => Decoration.set(starts.map(at => unchangedLine.range(at)))),
});

/* Each change keeps one line of text as context on each side. Blank lines
   don't count, so the context above a rewritten paragraph is its heading, not
   the blank line between them. A run of unchanged lines folds into one row
   only when it hides at least two lines of text, since a row in place of one
   line saves nothing. Its label still counts every line it hides. */
const CONTEXT_LINES = 1;
const MIN_FOLDED_TEXT_LINES = 2;

/* Opens one run of unchanged lines, named by its place among the runs: the
   run before the first change is 0, the one after it 1, and so on. Both sides
   hold the same runs in the same order, so one number opens it on both. */
const openRun = StateEffect.define<number>();

/* A folded run, drawn as a button so the keyboard reaches it too. The same
   run shows on both sides, so only the right side's row takes a Tab stop; the
   left one still opens on a click and a screen reader still reads it. */
class FoldedRun extends WidgetType {
  constructor(readonly run: number, readonly label: string, readonly tabStop: boolean) {
    super();
  }

  eq(other: FoldedRun): boolean {
    return other.run === this.run && other.label === this.label && other.tabStop === this.tabStop;
  }

  /* One 11.5px line at the scroller's 1.7 line height, its padding and its
     borders, so a row not drawn yet takes its real height. */
  get estimatedHeight(): number {
    return 28;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-foldedLines';
    button.textContent = this.label;
    if (!this.tabStop) button.tabIndex = -1;
    button.addEventListener('click', () => {
      const pair = mergeViewSiblings(view);
      for (const side of pair ? [pair.a, pair.b] : [view]) side.dispatch({ effects: openRun.of(this.run) });
      /* Opening the run removes this button, so keep focus in the diff. */
      view.dom.closest<HTMLElement>('section')?.focus({ preventScroll: true });
    });
    return button;
  }
}

/* Walks from `line` by `step` (1 down, -1 up) past CONTEXT_LINES lines of
   text and the blank lines among them, and returns the next line, the first
   one a fold may hide. */
function pastContext(doc: Text, line: number, step: 1 | -1): number {
  let at = line;
  for (let kept = 0; kept < CONTEXT_LINES && at >= 1 && at <= doc.lines; at += step) {
    if (doc.line(at).text.trim()) kept++;
  }
  return at;
}

/* How many of the lines from `first` to `last` hold text. */
function textLines(doc: Text, first: number, last: number): number {
  let count = 0;
  for (let at = first; at <= last; at++) if (doc.line(at).text.trim()) count++;
  return count;
}

function foldedRuns(state: EditorState, opened: ReadonlySet<number>, label: (count: number) => string): DecorationSet {
  const found = getChunks(state);
  if (!found) return Decoration.none;
  const isA = found.side === 'a';
  const { doc } = state;
  const rows = new RangeSetBuilder<Decoration>();
  /* The first line after the previous change, or the page's first line. */
  let afterChange = 1;
  for (let run = 0; run <= found.chunks.length; run++) {
    const chunk = found.chunks[run];
    const first = run === 0 ? 1 : pastContext(doc, afterChange, 1);
    const last = chunk ? pastContext(doc, doc.lineAt(isA ? chunk.fromA : chunk.fromB).number - 1, -1) : doc.lines;
    const count = last - first + 1;
    if (!opened.has(run) && textLines(doc, first, last) >= MIN_FOLDED_TEXT_LINES) {
      rows.add(doc.line(first).from, doc.line(last).to,
        Decoration.replace({ widget: new FoldedRun(run, label(count), !isA), block: true }));
    }
    if (!chunk) break;
    afterChange = doc.lineAt(Math.min(doc.length, isA ? chunk.toA : chunk.toB)).number;
  }
  return rows.finish();
}

/* Folds each run of unchanged lines. MergeView adds its chunks after it
   creates each side's state, so the rows are drawn again when they change. */
function foldUnchanged(label: (count: number) => string): Extension {
  const opened = StateField.define<ReadonlySet<number>>({
    create: () => new Set(),
    update: (runs, tr) => tr.effects.reduce<ReadonlySet<number>>(
      (next, effect) => (effect.is(openRun) ? new Set(next).add(effect.value) : next), runs),
  });
  const rows = StateField.define<DecorationSet>({
    create: state => foldedRuns(state, state.field(opened), label),
    update: (deco, tr) => tr.state.field(opened) === tr.startState.field(opened)
      && getChunks(tr.state)?.chunks === getChunks(tr.startState)?.chunks
      ? deco : foldedRuns(tr.state, tr.state.field(opened), label),
    provide: field => EditorView.decorations.from(field),
  });
  return [opened, rows];
}

/* One read-only side, named by its header so a label change needs no new view.
   The right side's text takes the diff's Tab stop, as its folded rows do, so
   the keyboard reaches the text and scrolls the region from it. */
function sideConfig(text: string, headerId: string, foldLabel: (count: number) => string, tabStop: boolean): EditorStateConfig {
  return {
    doc: text,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of(tabStop ? { 'aria-labelledby': headerId, tabindex: '0' } : { 'aria-labelledby': headerId }),
      diffTheme,
      untouchedLines,
      foldUnchanged(foldLabel),
    ],
  };
}

/* Two versions of a page's Markdown side by side, `before` on the left and
   `after` on the right. Changed lines are tinted and the changed words inside
   them are marked, and each run of unchanged lines folds into a row that
   opens on a click. The region is as tall as the longer side, up to the
   height its parent gives it, and then scrolls with both headers kept in view. */
export function LibraryDiff({ before, after }: LibraryDiffProps) {
  const beforeId = useId();
  const afterId = useId();
  const { t } = useTranslation('factoryLibrary');
  const parentRef = useRef<HTMLDivElement>(null);

  /* A new text on either side builds a new view, so the view never keeps a
     text the props no longer hold. */
  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    const foldLabel = (count: number) => t('diff.unchangedLines', { count });
    const view = new MergeView({
      a: sideConfig(before.text, beforeId, foldLabel, false),
      b: sideConfig(after.text, afterId, foldLabel, true),
      parent,
      highlightChanges: true,
      gutter: false,
      diffConfig: LIBRARY_DIFF_CONFIG,
    });
    return () => view.destroy();
  }, [before.text, after.text, beforeId, afterId, t]);

  const headerClass = 'm-0 px-3 py-1.5 break-words font-body text-[11.5px] font-semibold text-ink-3';
  return (
    <section aria-labelledby={`${beforeId} ${afterId}`} tabIndex={-1}
      className="min-h-0 overflow-auto rounded-[10px] border border-solid border-line bg-surface select-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent has-[.cm-content:focus-visible]:outline has-[.cm-content:focus-visible]:outline-2 has-[.cm-content:focus-visible]:outline-accent">
      <div className="sticky top-0 z-10 grid grid-cols-2 border-0 border-b border-solid border-line bg-surface-2">
        <h2 id={beforeId} className={headerClass}>{before.label}</h2>
        <h2 id={afterId} className={`${headerClass} border-0 border-l border-solid border-line`}>{after.label}</h2>
      </div>
      <div ref={parentRef} />
    </section>
  );
}
