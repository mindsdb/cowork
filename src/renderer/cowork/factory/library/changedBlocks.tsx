import { useContext } from 'react';
import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState, type Extension, type Range, type Text as DocumentText, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { joinsVersion } from '../../components/markdown/editorJoin';
import { definitionsIn, linkDefinitions } from '../../components/markdown/livePreview/linkDefinitions';
import { widgetHost, type WidgetHostStore } from '../../components/markdown/livePreview/widgetHost';
import { useTranslation } from '../../../lib/i18n';
import { useNow } from '../inbox/useNow';
import { readRenderedSegments } from './anchorResolver';
import { ClashActionsContext } from './ClashParts';
import { shownClashes } from './clashPlaces';
import { drawnBlock } from './editorSurface';
import type { PageVersion } from './pages';
import { readRenderedSource, sourceToRendered, type SourceRange } from './renderedSource';
import type { TextEdit } from './savedText';
import { useVersionLabels } from './versionLabels';
import './changed-blocks.css';

/* The blocks that a newer version changed in the open text: an amber rule
   beside each one, and a label before its first changed word that says who
   changed it and when. A block is a paragraph, a heading, the text of a list
   item, a whole table or a whole code block. What live preview draws as one
   block, such as the "Needs your word" section, gets one rule and one label. */

/* What a join brought in: the version, and the ranges it changed, as
   positions in the text after the join. */
export interface VersionChanges {
  version: PageVersion;
  ranges: readonly SourceRange[];
}

/* Marks the blocks that hold the ranges. The join's own transaction carries
   it. A range with no word in it marks nothing. */
export const markChanged = StateEffect.define<VersionChanges>({
  map: ({ version, ranges }, changes) => ({
    version, ranges: ranges.map(({ from, to }) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) })),
  }),
});

/* The ranges of the new text that `edits` write, for markChanged. The edits
   come in the text's order, as textEdits() gives them. */
export function changedRanges(edits: readonly TextEdit[]): SourceRange[] {
  let moved = 0;
  return edits.map(({ from, to, insert }) => {
    const start = from + moved;
    moved += insert.length - (to - from);
    return { from: start, to: start + insert.length };
  });
}

/* Text of a version, where it is in the document now. */
interface ChangedText extends SourceRange {
  version: PageVersion;
}

type Tree = ReturnType<typeof syntaxTree>;

/* The nodes that hold blocks. Each other node beside or in them is a block,
   or a mark before one. */
const CONTAINERS: ReadonlySet<string> = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem']);
/* What stands before a block's words and isn't one of them. */
const BLOCK_MARKS: ReadonlySet<string> = new Set([
  'ListMark', 'TaskMarker', 'QuoteMark', 'HeaderMark', 'CodeMark', 'CodeInfo', 'TableDelimiter',
]);

/* The block that the line at `at` belongs to, as whole lines. A line that the
   tree has no block for is its own, such as a blank line between two blocks,
   an empty list item or a line that isn't parsed yet. */
function blockAt(tree: Tree, doc: DocumentText, at: number): SourceRange {
  const line = doc.lineAt(at);
  const blocks: SourceRange[] = [];
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: ({ name, from, to }) => {
      if (CONTAINERS.has(name)) return true;
      if (!BLOCK_MARKS.has(name)) blocks.push({ from: doc.lineAt(from).from, to: doc.lineAt(to).to });
      return false;
    },
  });
  return blocks[0] ?? { from: line.from, to: line.to };
}

/* The blocks on the lines that `range` touches. */
function blocksOn(tree: Tree, doc: DocumentText, { from, to }: SourceRange): SourceRange[] {
  const blocks: SourceRange[] = [];
  for (let at = from; at <= to;) {
    const block = blockAt(tree, doc, at);
    blocks.push(block);
    at = block.to + 1;
  }
  return blocks;
}

/* The blocks that a change by the user edits, in the text before it. A block
   beside the change is edited when it isn't the same lines afterwards, as when
   the user types a line right under a paragraph. A new line between two blocks
   edits neither. */
function editedBlocks({ startState, state, changes }: Transaction): SourceRange[] {
  const { doc } = startState;
  const edited: SourceRange[] = [];
  changes.iterChangedRanges((from, to) => {
    const lines = { from: Math.max(0, doc.lineAt(from).from - 1), to: Math.min(doc.length, doc.lineAt(to).to + 1) };
    for (const block of blocksOn(syntaxTree(startState), doc, lines)) {
      const start = changes.mapPos(block.from, 1);
      const end = changes.mapPos(block.to, -1);
      const now = blockAt(syntaxTree(state), state.doc, start);
      if ((from < block.to && to > block.from) || now.from !== start || now.to !== end) edited.push(block);
    }
  });
  return edited;
}

/* What is left of a version's text outside a block. */
function outside(text: ChangedText, block: SourceRange): ChangedText[] {
  return [{ ...text, to: Math.min(text.to, block.from) }, { ...text, from: Math.max(text.from, block.to) }]
    .filter(({ from, to }) => from < to);
}

/* The text that the versions joined so far changed, in the order they
   joined. The user's edit of a block takes that block's text out, also when
   the edit is an undo, and nothing puts it back. */
const changedTexts = StateField.define<readonly ChangedText[]>({
  create: () => [],
  update(texts, tr) {
    let next = texts;
    if (tr.docChanged && next.length > 0) {
      if (!tr.annotation(joinsVersion)) {
        for (const block of editedBlocks(tr)) next = next.flatMap(text => outside(text, block));
      }
      next = next.map(text => ({ ...text, from: tr.changes.mapPos(text.from, 1), to: tr.changes.mapPos(text.to, -1) }));
    }
    for (const effect of tr.effects) {
      if (effect.is(markChanged)) {
        const { version, ranges } = effect.value;
        next = [...next, ...ranges.map(range => ({ ...range, version }))];
      }
    }
    return next;
  },
});

/* The first words that the newest version to change a block changed there, or
   null when none did. */
function newestChange(state: EditorState, block: SourceRange): ChangedText | null {
  let newest: ChangedText | null = null;
  for (const text of state.field(changedTexts)) {
    const from = Math.max(text.from, block.from);
    const to = Math.min(text.to, block.to);
    if (from >= to || newest?.version.version === text.version.version) continue;
    const word = state.doc.sliceString(from, to).search(/\S/);
    if (word >= 0) newest = { ...text, from: from + word, to };
  }
  return newest;
}

/* The mark that joins an added part to the words before it. */
const JOINING_MARK = /^[\s,;:.!?，、。；：！？]+(?=\S)/u;
/* Inline text that a label would break, so it stands before all of it. */
const WHOLE: ReadonlySet<string> = new Set([
  'Link', 'Image', 'InlineCode', 'Strikethrough', 'Autolink', 'URL', 'HTMLTag', 'Entity',
]);

/* Where the label of a change goes: before the change's first word, which can
   start before the change, and after the marks that open the block's lines. */
function labelPlace(state: EditorState, { from, to }: SourceRange, block: SourceRange): number {
  const { doc } = state;
  const tree = syntaxTree(state);
  let at = from + (JOINING_MARK.exec(doc.sliceString(from, to))?.[0].length ?? 0);
  at = state.wordAt(at)?.from ?? at;
  let node = tree.resolveInner(at, 1);
  while (BLOCK_MARKS.has(node.name)) {
    at = node.to + doc.sliceString(node.to, block.to).search(/\S|$/);
    node = tree.resolveInner(at, 1);
  }
  for (let around: typeof node | null = node; around; around = around.parent) {
    if (WHOLE.has(around.name)) at = around.from;
  }
  return at;
}

const MINUTE = 60_000;

/* "Build, just now:", and later "Build, 4 min ago:". */
function ChangeLabel({ version }: { version: PageVersion }) {
  const { t } = useTranslation('factoryLibrary');
  const actions = useContext(ClashActionsContext);
  const { who, when } = useVersionLabels({ agent: actions?.agent ?? null, writerSessionId: actions?.writerSessionId ?? null });
  const now = useNow();
  const isNew = now - Date.parse(version.created_at) < MINUTE;
  const words = t('join.changed', { who: who(version), when: isNew ? t('common.justNow', { ns: 'app' }) : when(version, now) });
  return <>{words} </>;
}

/* The element that holds a label. anchorResolver.ts skips its class. */
function labelElement(): HTMLElement {
  const el = document.createElement('span');
  el.className = 'library-changed__label';
  return el;
}

/* The label in a line of text. */
class LabelWidget extends WidgetType {
  constructor(private readonly version: PageVersion, private readonly host: WidgetHostStore | null) {
    super();
  }

  eq(other: LabelWidget): boolean {
    return other.version.version === this.version.version;
  }

  toDOM(): HTMLElement {
    const el = labelElement();
    this.host?.mount(el, <ChangeLabel version={this.version} />);
    return el;
  }

  /* A press on the label reaches the editor, which puts the caret in the
     text beside it. */
  ignoreEvent(): boolean {
    return false;
  }

  destroy(el: HTMLElement) {
    this.host?.unmount(el);
  }
}

function drawLines(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const tree = syntaxTree(state);
  const host = state.facet(widgetHost);
  const clashes = shownClashes(state);
  const blocks = new Map<number, SourceRange>();
  for (const text of state.field(changedTexts)) {
    for (const block of blocksOn(tree, doc, text)) blocks.set(block.from, block);
  }
  const decorations: Range<Decoration>[] = [];
  for (const block of blocks.values()) {
    const change = newestChange(state, block);
    if (!change) continue;
    if (clashes.some(clash => clash.from < block.to && clash.to > block.from)) continue;
    const last = doc.lineAt(block.to).number;
    for (let number = doc.lineAt(block.from).number; number <= last; number += 1) {
      const { from } = doc.line(number);
      const names = ['library-changed'];
      if (from === block.from) names.push('library-changed--first');
      if (number === last) names.push('library-changed--last');
      decorations.push(Decoration.line({ class: names.join(' ') }).range(from));
    }
    decorations.push(Decoration.widget({ widget: new LabelWidget(change.version, host), side: -1 }).range(labelPlace(state, change, block)));
  }
  return Decoration.set(decorations, true);
}

/* What the label of a block that live preview draws says, and where it goes. */
interface DrawnChange {
  version: PageVersion;
  /* The Markdown that the block draws, and the label's place in it. */
  source: string;
  at: number;
}

/* The same as WHOLE, among the elements the reader draws. */
const DRAWN_WHOLE = 'a, :not(pre) > code, del, .katex, [role="img"]';

/* The element or the place in a text node that shows the word at a change's
   place, or null for a block that doesn't show the words of its Markdown, such
   as an image or the folded Properties. */
function drawnPlace(block: HTMLElement, { source, at }: DrawnChange): { node: Node; offset: number } | null {
  const written = readRenderedSource(source);
  const { rendered, segments } = readRenderedSegments(block);
  if (rendered.text !== written.rendered.text) return null;
  const words = sourceToRendered(written, { from: at, to: source.length });
  const segment = words && segments.find(({ start, length }) => start + length > words.start);
  if (!segment) return null;
  let { node } = segment;
  for (let el = node.parentElement; el && el !== block; el = el.parentElement) if (el.matches(DRAWN_WHOLE)) node = el;
  return { node, offset: segment.nodeStart + words.start - segment.start };
}

const RULE_CLASSES = ['library-changed', 'library-changed--first', 'library-changed--last'];

/* The rule and the label of a block that live preview draws. React draws the
   block's content and knows nothing of the label, which stands inside it. So
   a label within a text node cuts that node in two, and when React has drawn
   the content again, the label comes out and goes in again before the next
   paint. */
class DrawnBlockLabel {
  private readonly label = labelElement();
  private change: DrawnChange | null = null;
  /* The halves of the text node that the label cut. React knows the first. */
  private cut: { head: Text; tail: Text } | null = null;
  private readonly redrawn = new MutationObserver(records => this.put(records));

  constructor(private readonly block: HTMLElement, private readonly host: WidgetHostStore | null) {
    block.classList.add(...RULE_CLASSES);
    this.redrawn.observe(block, { childList: true, characterData: true, subtree: true });
  }

  show(change: DrawnChange) {
    if (this.change?.version.version === change.version.version && this.change.source === change.source) return;
    this.change = change;
    this.host?.mount(this.label, <ChangeLabel version={change.version} />);
    this.put(this.redrawn.takeRecords());
  }

  remove() {
    this.takeOut(this.redrawn.takeRecords());
    this.redrawn.disconnect();
    this.host?.unmount(this.label);
    this.block.classList.remove(...RULE_CLASSES);
  }

  private put(records: readonly MutationRecord[]) {
    this.takeOut(records);
    const place = this.change && drawnPlace(this.block, this.change);
    if (!place) this.block.prepend(this.label);
    else if (place.node instanceof Text) {
      this.cut = { head: place.node, tail: place.node.splitText(place.offset) };
      this.cut.tail.before(this.label);
    } else place.node.parentNode?.insertBefore(this.label, place.node);
    this.label.classList.toggle('library-changed__label--over', this.label.parentElement === this.block);
    /* These changes are its own. */
    this.redrawn.takeRecords();
  }

  /* Takes the label out and joins the text node again, unless React has
     written the whole text into its first half since. */
  private takeOut(records: readonly MutationRecord[]) {
    if (this.cut) {
      const { head, tail } = this.cut;
      if (!records.some(({ type, target }) => type === 'characterData' && target === head)) head.appendData(tail.data);
      tail.remove();
      this.cut = null;
    }
    this.label.remove();
  }
}

/* Draws the rules and the labels. */
const changedDrawing = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  private readonly drawn = new Map<HTMLElement, DrawnBlockLabel>();

  constructor(private readonly view: EditorView) {
    this.decorations = drawLines(view);
  }

  /* While an input method composes, the lines' marks only move with the text,
     since a change beside a composition can break it in Chromium. */
  update({ changes, view }: ViewUpdate) {
    this.decorations = view.composing ? this.decorations.map(changes) : drawLines(view);
  }

  docViewUpdate() {
    const { state } = this.view;
    const tree = syntaxTree(state);
    const shown = new Set<HTMLElement>();
    for (const el of this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-block')) {
      const block = drawnBlock(this.view, this.view.posAtDOM(el));
      const change = block && newestChange(state, block);
      if (!change) continue;
      const lines = state.doc.sliceString(block.from, block.to);
      const definitions = definitionsIn(lines, linkDefinitions(state, tree));
      /* As live preview gives it to the reader (widgets.tsx). */
      const source = definitions ? `${definitions}\n\n${lines}` : lines;
      const label = this.drawn.get(el) ?? new DrawnBlockLabel(el, state.facet(widgetHost));
      label.show({ version: change.version, source, at: source.length - lines.length + labelPlace(state, change, block) - block.from });
      this.drawn.set(el, label);
      shown.add(el);
    }
    for (const [el, label] of this.drawn) {
      if (shown.has(el)) continue;
      label.remove();
      this.drawn.delete(el);
    }
  }
}, {
  decorations: plugin => plugin.decorations,
  eventObservers: {
    /* CodeMirror reads the composition's last change just after its end, and
       nothing may change then. An empty update draws the lines again. */
    compositionend(_event, view) {
      setTimeout(() => view.dispatch({}));
    },
  },
});

export const changedBlocks: Extension = [
  changedTexts,
  changedDrawing,
  EditorView.editorAttributes.of({ class: 'library-changed-editor' }),
];
