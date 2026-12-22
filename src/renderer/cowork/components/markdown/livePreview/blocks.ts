import { syntaxTree } from '@codemirror/language';
import {
  EditorSelection, EditorState, StateField, Transaction, type Range, type SelectionRange, type Text,
} from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

import { FRONTMATTER_CLOSE } from '../markdownEditorText';
import { readNeedsYourWord, type NeedsYourWordSection } from '../needsYourWord';
import { caretTouches, userCaret } from './caretSpan';
import { BlockWidget, type BlockContent } from './widgets';

/* The blocks live preview draws as widgets. Only top-level blocks count: a
   table, a Mermaid fence or an image inside a list item or a quote stays as
   source, because a widget there would also hide the item's marker or the
   quote's `>` on each of its lines. */
export type LiveBlockKind = 'properties' | 'mermaid' | 'image' | 'table' | 'needsWord';

export interface LiveBlock {
  kind: LiveBlockKind;
  /* The start of the block's first line. */
  from: number;
  /* The end of the block's last line. A carriage return that ends the line
     in a file that breaks lines with a line feed stays inside. */
  to: number;
}

/* A block and what its widget draws. */
interface FoundBlock extends LiveBlock {
  content: BlockContent;
}

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];

/* The lines of a frontmatter block that reads as YAML: a key and a colon at
   the line's start, a list item, or an indented line under either. */
const YAML_KEY = /^[^\s#:-][^:]*:(?:[ \t\r]|$)/;
const YAML_ITEM = /^[ \t]*-(?:[ \t\r]|$)/;
const YAML_INDENTED = /^[ \t]+\S/;
/* CommonMark's backslash escapes: a backslash before ASCII punctuation. */
const BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g;

/* A text's blocks, with what each draws, and the same blocks alone. */
interface BlockScan {
  doc: Text;
  found: readonly FoundBlock[];
  blocks: readonly LiveBlock[];
}

const blockScans = /*@__PURE__*/ new WeakMap<Tree, BlockScan>();
const needsWordSections = /*@__PURE__*/ new WeakMap<Text, NeedsYourWordSection | null>();

/* The range of whole lines from the line that holds `from` to the line that
   holds `to`. A node that ends at a line's start ends on the line before. */
function lineRange(doc: Text, from: number, to: number): { from: number; to: number } {
  const first = doc.lineAt(from);
  const last = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to);
  return { from: first.from, to: last.to };
}

function withoutCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/* A closed frontmatter block whose lines read as YAML. One that never closes
   runs to the text's end, and one whose lines read as prose, such as
   `---`, `Intro`, `---`, is a rule and a heading in the reader, so both
   stay as source. */
function propertiesBlock(state: EditorState, node: SyntaxNode): FoundBlock | null {
  const { doc } = state;
  const range = lineRange(doc, node.from, node.to);
  const first = doc.lineAt(range.from);
  const last = doc.lineAt(range.to);
  if (last.number === first.number || !FRONTMATTER_CLOSE.test(last.text)) return null;
  let fields = 0;
  let lines = 0;
  for (let number = first.number + 1; number < last.number; number += 1) {
    const text = withoutCarriageReturn(doc.line(number).text);
    if (!text.trim()) continue;
    lines += 1;
    if (YAML_KEY.test(text)) fields += 1;
    else if (!YAML_ITEM.test(text) && !YAML_INDENTED.test(text)) return null;
  }
  if (!lines) return null;
  return { kind: 'properties', ...range, content: { kind: 'properties', source: state.sliceDoc(range.from, range.to), fields } };
}

/* A closed fence, of backticks or tildes, whose info string's first word is
   `mermaid`, as the reader gives the fence the class `language-mermaid`.
   A fence that never closes runs to the text's end and stays as source. */
function mermaidBlock(state: EditorState, node: SyntaxNode): FoundBlock | null {
  if (node.getChildren('CodeMark').length < 2 || node.lastChild?.name !== 'CodeMark') return null;
  const info = node.getChild('CodeInfo');
  if (!info || state.sliceDoc(info.from, info.to).trim().split(/\s/)[0] !== 'mermaid') return null;
  const range = lineRange(state.doc, node.from, node.to);
  return { kind: 'mermaid', ...range, content: { kind: 'mermaid', source: state.sliceDoc(range.from, range.to) } };
}

function tableBlock(state: EditorState, node: SyntaxNode): FoundBlock {
  const range = lineRange(state.doc, node.from, node.to);
  return { kind: 'table', ...range, content: { kind: 'table', source: state.sliceDoc(range.from, range.to) } };
}

function unescape(text: string): string {
  return text.replace(BACKSLASH_ESCAPE, '$1');
}

/* A paragraph whose only content is one inline image, `![alt](src "title")`,
   which the reader draws as a standalone image. A reference image,
   `![alt][ref]`, needs its definition and stays as source. */
function imageBlock(state: EditorState, node: SyntaxNode): FoundBlock | null {
  const image = node.firstChild;
  if (!image || image.name !== 'Image' || image.nextSibling) return null;
  if (state.sliceDoc(node.from, image.from).trim() || state.sliceDoc(image.to, node.to).trim()) return null;
  const url = image.getChild('URL');
  const marks = image.getChildren('LinkMark');
  if (!url || marks.length < 2) return null;
  const written = state.sliceDoc(url.from, url.to);
  const src = written.startsWith('<') && written.endsWith('>') ? written.slice(1, -1) : written;
  const titleNode = image.getChild('LinkTitle');
  const title = titleNode && titleNode.to - titleNode.from >= 2 ? unescape(state.sliceDoc(titleNode.from + 1, titleNode.to - 1)) : null;
  const range = lineRange(state.doc, node.from, node.to);
  return {
    kind: 'image', ...range,
    content: {
      kind: 'image', source: state.sliceDoc(range.from, range.to),
      src: unescape(src), alt: unescape(state.sliceDoc(marks[0].to, marks[1].from)), title,
    },
  };
}

function topLevelBlock(state: EditorState, node: SyntaxNode): FoundBlock | null {
  switch (node.name) {
    case 'Frontmatter': return propertiesBlock(state, node);
    case 'FencedCode': return mermaidBlock(state, node);
    case 'Table': return tableBlock(state, node);
    case 'Paragraph': return imageBlock(state, node);
    default: return null;
  }
}

/* A line as readNeedsYourWord reads it, so its lines are the editor's lines.
   It splits on CRLF, a lone CR and LF. The lines join with a line feed, so a
   carriage return that ends a line joins it into one CRLF break and stays,
   which keeps a heading on a CRLF line exact. Every other carriage return
   or line feed inside a line becomes a space. */
function needsWordLine(line: string): string {
  if (!line.includes('\r') && !line.includes('\n')) return line;
  const endsWithReturn = line.endsWith('\r');
  const body = (endsWithReturn ? line.slice(0, -1) : line).replace(/[\r\n]/g, ' ');
  return endsWithReturn ? `${body}\r` : body;
}

/* The text's "Needs your word" section, read once per text. */
function needsWordSection(doc: Text): NeedsYourWordSection | null {
  const cached = needsWordSections.get(doc);
  if (cached !== undefined) return cached;
  const lines: string[] = [];
  for (const iter = doc.iterLines(); !iter.next().done;) lines.push(needsWordLine(iter.value));
  const section = readNeedsYourWord(lines.join('\n'));
  needsWordSections.set(doc, section);
  return section;
}

/* The "Needs your word" section from its heading to its last line that
   holds text. The range holds the heading, because the reader's
   rehypeNeedsYourWord draws the box only for Markdown that holds it. The
   reader draws the box only when the heading is a top-level heading, so
   `headings` holds the lines of the top-level level-2 headings. A section
   with nothing under its heading stays as source. */
function needsWordBlock(state: EditorState, headings: ReadonlySet<number>): FoundBlock | null {
  if (!headings.size) return null;
  const { doc } = state;
  const section = needsWordSection(doc);
  if (!section || !headings.has(section.heading)) return null;
  let last = Math.min(section.end - 1, doc.lines);
  while (last > section.heading && !doc.line(last).text.trim()) last -= 1;
  if (last === section.heading) return null;
  const from = doc.line(section.heading).from;
  const to = doc.line(last).to;
  return { kind: 'needsWord', from, to, content: { kind: 'needsWord', source: state.sliceDoc(from, to) } };
}

/* The closed blocks of the text, in order, none overlapping. It walks only
   the top-level nodes of the tree. While the parse has not reached the
   text's end, the last node it holds may be cut short, so a node that
   reaches the parse's end waits for the next parse. */
function readBlocks(state: EditorState, tree: Tree): readonly FoundBlock[] {
  const blocks: FoundBlock[] = [];
  const headings = new Set<number>();
  const partial = tree.length < state.doc.length;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (partial && node.to >= tree.length) break;
    const block = topLevelBlock(state, node);
    if (block) blocks.push(block);
    else if (node.name === 'ATXHeading2') headings.add(state.doc.lineAt(node.from).number);
  }
  const needsWord = needsWordBlock(state, headings);
  if (!needsWord) return blocks;
  /* The section's box draws the blocks inside it. */
  return [...blocks.filter(block => block.to < needsWord.from), needsWord, ...blocks.filter(block => block.from > needsWord.to)];
}

function scanBlocks(state: EditorState): BlockScan {
  const tree = syntaxTree(state);
  const cached = blockScans.get(tree);
  if (cached && cached.doc === state.doc) return cached;
  const found = readBlocks(state, tree);
  const scan: BlockScan = { doc: state.doc, found, blocks: found.map(({ kind, from, to }) => ({ kind, from, to })) };
  blockScans.set(tree, scan);
  return scan;
}

/* The closed blocks live preview draws as widgets, in order. Read once per
   text and parse. */
export function findBlocks(state: EditorState): readonly LiveBlock[] {
  return scanBlocks(state).blocks;
}

/* A block shows its source while the user's caret or selection touches it.
   It also shows it while any selection reaches strictly inside it. That
   happens only when the parse finds the block after caretOutOfBlocks let
   the caret through, and typing must never land in text that doesn't show. */
function showsSource(state: EditorState, block: LiveBlock): boolean {
  if (caretTouches(state, block.from, block.to)) return true;
  return state.selection.ranges.some(range => range.from < block.to && range.to > block.from);
}

function drawBlocks(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const block of scanBlocks(state).found) {
    if (showsSource(state, block)) continue;
    ranges.push(Decoration.replace({ widget: new BlockWidget(block.content), block: true }).range(block.from, block.to));
  }
  return Decoration.set(ranges);
}

/* The block widgets. Block decorations can't come from a view plugin, so
   they come from this field, which draws again when the text, its parse,
   the selection or the user's caret changes. */
export const liveBlocks = /*@__PURE__*/ StateField.define<DecorationSet>({
  create: drawBlocks,
  update(value, tr) {
    const changed = tr.docChanged || tr.startState.selection !== tr.state.selection
      || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      || tr.startState.field(userCaret, false) !== tr.state.field(userCaret, false);
    return changed ? drawBlocks(tr.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

/* Where a caret that lands in `block` goes: the start of the line after it,
   so typing there starts a new line of text, or the block's end when the
   block ends the text. */
function pastBlock(doc: Text, block: LiveBlock): number {
  const last = doc.lineAt(block.to);
  return last.number < doc.lines ? doc.line(last.number + 1).from : block.to;
}

function outsideBlocks(doc: Text, blocks: readonly LiveBlock[], pos: number): number {
  for (const block of blocks) {
    if (block.from > pos) break;
    if (pos <= block.to) return pastBlock(doc, block);
  }
  return pos;
}

/* A caret a caller puts at the start of a line, such as the editor's
   initialLine or revealLine, can land on a closed block's first line, where
   typing would go into text that doesn't show and break the block. A
   selection that a transaction sets without a user event, and that ends in
   a closed block, from its first line's start to its last line's end, moves
   out to pastBlock(). It changes the selection only, never the text. */
export const caretOutOfBlocks = /*@__PURE__*/ EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.annotation(Transaction.userEvent) !== undefined) return tr;
  const state = tr.docChanged ? tr.state : tr.startState;
  const { blocks } = scanBlocks(state);
  if (!blocks.length) return tr;
  const { doc } = state;
  let moved = false;
  const ranges = tr.selection.ranges.map((range): SelectionRange => {
    const anchor = outsideBlocks(doc, blocks, range.anchor);
    const head = range.empty ? anchor : outsideBlocks(doc, blocks, range.head);
    if (anchor === range.anchor && head === range.head) return range;
    moved = true;
    return EditorSelection.range(anchor, head);
  });
  if (!moved) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});
