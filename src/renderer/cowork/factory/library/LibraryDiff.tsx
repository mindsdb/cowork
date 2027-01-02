import { useEffect, useId, useRef } from 'react';
import { getChunks, mergeViewSiblings, MergeView, type DiffConfig } from '@codemirror/merge';
import {
  EditorState, RangeSetBuilder, StateEffect, StateField, type EditorStateConfig, type Extension, type Text,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { useTranslation } from '../../../lib/i18n';
import type { LineRange } from './threeWayMerge';

export interface DiffSide {
  /* Names the version, already translated by the caller. */
  label: string;
  text: string;
}

/* The lines each side marks as clashes, 1-based and inclusive. */
export interface DiffMarks {
  before: LineRange[];
  after: LineRange[];
}

export interface LibraryDiffProps {
  /* The left side. */
  before: DiffSide;
  /* The right side. */
  after: DiffSide;
  /* Clashes to mark. A new marks object builds a new view, as a new text
     does, so a caller keeps the same one between renders. */
  marks?: DiffMarks;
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
  /* No ligatures, so `-->` reads as the file's three characters. */
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontVariantLigatures: 'none', lineHeight: '1.7' },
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
  /* A clash line takes a warning tint and a 2 px start border over either
     tint above, and gives the border's width back from its padding. */
  '&.cm-merge-a .cm-line.cm-clashLine, &.cm-merge-b .cm-line.cm-clashLine': {
    backgroundColor: 'var(--warning-bg)', color: 'var(--warning-text)',
    borderInlineStart: '2px solid var(--warning)', paddingInlineStart: '10px',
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

/* The lines a fold may hide between two changes, `first` to `last` on this
   side, and the run's place among the runs. Two changes that sit close
   together leave a run with no line in it, where `first` passes `last`. */
interface UnchangedRun {
  run: number;
  first: number;
  last: number;
}

/* Every run of unchanged lines past the context each change keeps, from the
   one before the first change to the one after the last. */
function unchangedRuns(state: EditorState): UnchangedRun[] {
  const found = getChunks(state);
  if (!found) return [];
  const isA = found.side === 'a';
  const { doc } = state;
  const runs: UnchangedRun[] = [];
  /* The first line after the previous change, or the page's first line. */
  let afterChange = 1;
  for (let run = 0; run <= found.chunks.length; run++) {
    const chunk = found.chunks[run];
    const first = run === 0 ? 1 : pastContext(doc, afterChange, 1);
    const last = chunk ? pastContext(doc, doc.lineAt(isA ? chunk.fromA : chunk.fromB).number - 1, -1) : doc.lines;
    runs.push({ run, first, last });
    if (!chunk) break;
    afterChange = doc.lineAt(Math.min(doc.length, isA ? chunk.toA : chunk.toB)).number;
  }
  return runs;
}

function foldedRuns(state: EditorState, opened: ReadonlySet<number>, label: (count: number) => string): DecorationSet {
  const found = getChunks(state);
  if (!found) return Decoration.none;
  const isA = found.side === 'a';
  const { doc } = state;
  const rows = new RangeSetBuilder<Decoration>();
  for (const { run, first, last } of unchangedRuns(state)) {
    const count = last - first + 1;
    if (!opened.has(run) && textLines(doc, first, last) >= MIN_FOLDED_TEXT_LINES) {
      rows.add(doc.line(first).from, doc.line(last).to,
        Decoration.replace({ widget: new FoldedRun(run, label(count), !isA), block: true }));
    }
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

/* The lines a side's clashes cover, each mapped to whether it is the first
   line of its clash. An empty range sits just before line `from`, so it marks
   line `from`, the line before which the other side's lines sit. Past the
   page's last line, it marks the last line. */
function clashLines(doc: Text, ranges: readonly LineRange[]): Map<number, boolean> {
  const lines = new Map<number, boolean>();
  const onPage = (line: number) => Math.min(Math.max(line, 1), doc.lines);
  for (const { from, to } of ranges) {
    const first = onPage(from);
    const last = to < from ? first : onPage(to);
    for (let line = first; line <= last; line++) lines.set(line, line === first || (lines.get(line) ?? false));
  }
  return lines;
}

const clashLine = Decoration.line({ class: 'cm-clashLine' });

/* The words a screen reader reads before a clash's first line, which no one
   sees. A name on the line itself would be read by none: the line has no
   role, and a reader reads a text box's lines as their text. */
class ClashLabel extends WidgetType {
  constructor(readonly label: string) {
    super();
  }

  eq(other: ClashLabel): boolean {
    return other.label === this.label;
  }

  toDOM(): HTMLElement {
    const words = document.createElement('span');
    /* The label is for a screen reader, so a copy of the side leaves it out. */
    words.className = 'sr-only select-none';
    words.textContent = this.label + ' ';
    return words;
  }
}

/* Marks each clash's lines, and puts its label before its first line for a
   screen reader. The sides are read only, so the marks never move. */
function clashMarks(ranges: readonly LineRange[], label: string): Extension {
  const labelWidget = Decoration.widget({ widget: new ClashLabel(label), side: -1 });
  return StateField.define<DecorationSet>({
    create: ({ doc }) => Decoration.set(Array.from(clashLines(doc, ranges), ([line, first]) => {
      const from = doc.line(line).from;
      return first ? [clashLine.range(from), labelWidget.range(from)] : [clashLine.range(from)];
    }).flat(), true),
    update: marks => marks,
    provide: field => EditorView.decorations.from(field),
  });
}

/* The runs of unchanged lines that hold a marked line on this side. */
function runsHoldingMarks(state: EditorState, ranges: readonly LineRange[]): number[] {
  const marked = [...clashLines(state.doc, ranges).keys()];
  return unchangedRuns(state)
    .filter(({ first, last }) => marked.some(line => line >= first && line <= last))
    .map(({ run }) => run);
}

/* One read-only side, named by its header so a label change needs no new view.
   The right side's text takes the diff's Tab stop, as its folded rows do, so
   the keyboard reaches the text and scrolls the region from it. */
function sideConfig(
  text: string, headerId: string, foldLabel: (count: number) => string, tabStop: boolean, marked: Extension,
): EditorStateConfig {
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
      marked,
    ],
  };
}

/* Two versions of a page's Markdown side by side, `before` on the left and
   `after` on the right. Changed lines are tinted and the changed words inside
   them are marked, and each run of unchanged lines folds into a row that
   opens on a click. Each clash in `marks` is tinted on its side, and a run
   that holds a marked line on either side stays open on both. The region is
   as tall as the longer side, up to the height its parent gives it, and then
   scrolls with both headers kept in view. */
export function LibraryDiff({ before, after, marks }: LibraryDiffProps) {
  const beforeId = useId();
  const afterId = useId();
  const { t } = useTranslation('factoryLibrary');
  const parentRef = useRef<HTMLDivElement>(null);

  /* A new text or new marks on either side build a new view, so the view
     never keeps a text or a mark the props no longer hold. */
  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    const foldLabel = (count: number) => t('diff.unchangedLines', { count });
    const clashLabel = t('edit.clash.mark');
    const beforeMarks = marks?.before ?? [];
    const afterMarks = marks?.after ?? [];
    const view = new MergeView({
      a: sideConfig(before.text, beforeId, foldLabel, false, clashMarks(beforeMarks, clashLabel)),
      b: sideConfig(after.text, afterId, foldLabel, true, clashMarks(afterMarks, clashLabel)),
      parent,
      highlightChanges: true,
      gutter: false,
      diffConfig: LIBRARY_DIFF_CONFIG,
    });
    /* The sides hold the same runs, so a run opens on both, as a click opens it. */
    const kept = new Set([...runsHoldingMarks(view.a.state, beforeMarks), ...runsHoldingMarks(view.b.state, afterMarks)]);
    if (kept.size) {
      for (const side of [view.a, view.b]) side.dispatch({ effects: Array.from(kept, run => openRun.of(run)) });
    }
    return () => view.destroy();
  }, [before.text, after.text, beforeId, afterId, t, marks]);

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
