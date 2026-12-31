import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Range, type Text, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

import { lineMarker } from '../markdownEditorFlash';
import { looksLikeYamlKey, yamlFrontmatterEnd } from '../markdownEditorText';
import { readNeedsYourWord } from '../needsYourWord';
import { caretTouches, pointerGesture, settledSelection, userCaret } from './caretSpan';
import { definitionsIn, linkDefinitions, type LinkDefinition } from './linkDefinitions';
import { mathIn } from './inlineMarks';
import { drawnBlocks, sourceRanges } from './sourceRanges';
import { BlockWidget, type BlockContent } from './widgets';

/* The blocks live preview draws as widgets. Only top-level blocks count: a
   table, a Mermaid fence or an image inside a list item or a quote stays as
   source, because a widget there would also hide the item's marker or the
   quote's `>` on each of its lines. A block inside display math stays as
   source too, since the reader draws the math. */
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

export type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];

/* A text's blocks, with what each draws, and the same blocks alone. */
interface BlockScan {
  doc: Text;
  found: readonly FoundBlock[];
  blocks: readonly LiveBlock[];
}

/* Where the text's "Needs your word" section starts and ends, as lines
   counted from 1, readNeedsYourWord's `heading` and `end`. */
interface SectionLines {
  heading: number;
  end: number;
}

const blockScans = /*@__PURE__*/ new WeakMap<Tree, BlockScan>();
const sectionsByText = /*@__PURE__*/ new WeakMap<Text, SectionLines | null>();

/* The range of whole lines from the line that holds `from` to the line that
   holds `to`. A node that ends at a line's start ends on the line before. */
function lineRange(doc: Text, from: number, to: number): { from: number; to: number } {
  const first = doc.lineAt(from);
  const last = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to);
  return { from: first.from, to: last.to };
}

/* A closed frontmatter block whose lines read as YAML and hold a YAML key
   (yamlFrontmatterEnd), so it counts at least one field.
   The editor's parser ends a block that never closes, or that holds a line
   that isn't YAML, after its YAML lines, and that block stays as source:
   the reader shows a rule and Markdown there. */
function propertiesBlock(state: EditorState, node: SyntaxNode): FoundBlock | null {
  const { doc } = state;
  const range = lineRange(doc, node.from, node.to);
  const lines: string[] = [];
  for (let number = doc.lineAt(range.from).number; number <= doc.lineAt(range.to).number; number += 1) {
    lines.push(doc.line(number).text);
  }
  if (yamlFrontmatterEnd(lines) !== lines.length) return null;
  const fields = lines.filter(looksLikeYamlKey).length;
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
  return { kind: 'table', ...range, content: { kind: 'table', source: state.sliceDoc(range.from, range.to), definitions: '' } };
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
  const title = titleNode && titleNode.to - titleNode.from >= 2 ? state.sliceDoc(titleNode.from + 1, titleNode.to - 1) : null;
  const range = lineRange(state.doc, node.from, node.to);
  return {
    kind: 'image', ...range,
    content: {
      kind: 'image', source: state.sliceDoc(range.from, range.to),
      src, alt: state.sliceDoc(marks[0].to, marks[1].from), title,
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
function readSection(doc: Text): SectionLines | null {
  const cached = sectionsByText.get(doc);
  if (cached !== undefined) return cached;
  const lines: string[] = [];
  for (const iter = doc.iterLines(); !iter.next().done;) lines.push(needsWordLine(iter.value));
  const section = readNeedsYourWord(lines.join('\n'));
  const found = section ? { heading: section.heading, end: section.end } : null;
  sectionsByText.set(doc, found);
  return found;
}

/* What a line needs for readNeedsYourWord to read the section's bounds from
   it: a heading's `#`, a fence's backtick or tilde, or an HTML comment's
   `<!--` or `-->`. */
const SECTION_SIGNS = /[#`~<>]/;

/* The characters of a line's indent and list marks, from the line's start. */
const LINE_START = /^[\s0-9.)*+-]*/;

/* Whether both lines end and open the same list items: they start alike, and
   text follows in both or in neither. A fence in a list item ends with it. */
function keepsItems(before: string, after: string): boolean {
  const [start] = LINE_START.exec(before) ?? [''];
  return LINE_START.exec(after)?.[0] === start && (before.length > start.length) === (after.length > start.length);
}

/* Whether a change leaves the section's heading and end lines where they
   were: it adds and removes no line break, no line it touches holds a
   SECTION_SIGNS character before or after the change, and each line's indent
   and list marks stay. */
function keepsSection(tr: Transaction): boolean {
  let keeps = true;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (!keeps) return;
    const before = tr.startState.doc.lineAt(fromA);
    const after = tr.newDoc.lineAt(fromB);
    keeps = inserted.lines === 1 && toA <= before.to && !SECTION_SIGNS.test(before.text) && !SECTION_SIGNS.test(after.text)
      && keepsItems(before.text, after.text);
  });
  return keeps;
}

/* The section's lines, read again only after a change that can move them,
   so typing in a paragraph of a long page doesn't read the whole text on
   every key. */
export const needsWordSection = /*@__PURE__*/ StateField.define<SectionLines | null>({
  create: state => readSection(state.doc),
  update: (section, tr) => (!tr.docChanged || keepsSection(tr) ? section : readSection(tr.newDoc)),
});

/* The section from the field, or read from the text in a state without it. */
function sectionOf(state: EditorState): SectionLines | null {
  const kept = state.field(needsWordSection, false);
  return kept === undefined ? readSection(state.doc) : kept;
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
  const section = sectionOf(state);
  if (!section || !headings.has(section.heading)) return null;
  let last = Math.min(section.end - 1, doc.lines);
  while (last > section.heading && !doc.line(last).text.trim()) last -= 1;
  if (last === section.heading) return null;
  const from = doc.line(section.heading).from;
  const to = doc.line(last).to;
  return { kind: 'needsWord', from, to, content: { kind: 'needsWord', source: state.sliceDoc(from, to), definitions: '' } };
}

/* Whether display math that opens above `pos` runs on past it. Math that
   opens in a list item or a quote ends with it in the reader, and mathIn
   reads it on to a closing `$$` or the text's end, so it doesn't count. */
function insideMath(state: EditorState, pos: number): boolean {
  return mathIn(state, pos, pos).some(({ from, to }) =>
    from < pos && to > pos && !state.sliceDoc(state.doc.lineAt(from).from, from).trim());
}

/* The blocks with the page's link definitions given to each table and
   section that uses one. The definitions are read only when one can. */
function withDefinitions(state: EditorState, tree: Tree, blocks: readonly FoundBlock[]): readonly FoundBlock[] {
  let definitions: readonly LinkDefinition[] | null = null;
  return blocks.map((block) => {
    const { content } = block;
    if (!('definitions' in content) || !content.source.includes('[')) return block;
    definitions ??= linkDefinitions(state, tree);
    return { ...block, content: { ...content, definitions: definitionsIn(content.source, definitions) } };
  });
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
    if (!block && node.name !== 'ATXHeading2') continue;
    if (insideMath(state, node.from)) continue;
    if (block) blocks.push(block);
    else headings.add(state.doc.lineAt(node.from).number);
  }
  const needsWord = needsWordBlock(state, headings);
  if (!needsWord) return blocks;
  /* The section's box draws the blocks inside it. */
  return [...blocks.filter(block => block.to < needsWord.from), needsWord, ...blocks.filter(block => block.from > needsWord.to)];
}

function scanBlocks(state: EditorState, tree: Tree): BlockScan {
  const cached = blockScans.get(tree);
  if (cached && cached.doc === state.doc) return cached;
  const found = withDefinitions(state, tree, readBlocks(state, tree));
  const scan: BlockScan = { doc: state.doc, found, blocks: found.map(({ kind, from, to }) => ({ kind, from, to })) };
  blockScans.set(tree, scan);
  return scan;
}

/* The closed blocks live preview draws as widgets, in order, from the
   state's own tree or from `tree`, such as a longer one ensureSyntaxTree
   parsed. Read once per text and parse. */
export function findBlocks(state: EditorState, tree: Tree = syntaxTree(state)): readonly LiveBlock[] {
  return scanBlocks(state, tree).blocks;
}

/* Whether another extension needs to see the block as written: one of its
   ranges touches the block, or an empty one lies inside it. */
function neededAsSource(state: EditorState, { from, to }: LiveBlock): boolean {
  return state.facet(sourceRanges).some(range => (
    range.from < range.to ? range.from <= to && range.to >= from : range.from > from && range.from < to));
}

/* A block shows its source while the user's caret or selection touches it.
   Typing must never land in text that doesn't show, so it also shows it
   while any selection reaches strictly inside it, which happens when the
   parse finds the block after code put the caret there, and while a caret
   sits at the end of a block that ends the text, which no caret can get
   past without a change to the text. A page consisting of one block keeps
   its preview until the user places a caret (caretTouches). While the main button is down, the
   selection from before the press counts (settledSelection). A block also
   shows its source while another extension needs to see it. */
export function showsSource(state: EditorState, block: LiveBlock): boolean {
  if (caretTouches(state, block.from, block.to)) return true;
  if (neededAsSource(state, block)) return true;
  const endsText = block.from > 0 && block.to === state.doc.length;
  return settledSelection(state).ranges.some(range => (range.from < block.to && range.to > block.from)
    || (endsText && range.head === block.to));
}

function drawBlocks(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const marker = state.field(lineMarker, false);
  for (const block of scanBlocks(state, syntaxTree(state)).found) {
    if (showsSource(state, block)) continue;
    const target = marker && marker.from >= block.from && marker.from <= block.to ? marker.line : undefined;
    const widget = new BlockWidget(block.content, state.doc.lineAt(block.from).number, target);
    ranges.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
  }
  return Decoration.set(ranges);
}

/* The block widgets. Block decorations can't come from a view plugin, so
   they come from this field, which draws again when the text, its parse,
   the selection, the press, the user's caret or a range that must show its
   source changes. */
export const liveBlocks = /*@__PURE__*/ StateField.define<DecorationSet>({
  create: drawBlocks,
  update(value, tr) {
    const changed = tr.docChanged || tr.startState.selection !== tr.state.selection
      || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      || tr.startState.field(lineMarker, false) !== tr.state.field(lineMarker, false)
      || tr.startState.field(pointerGesture, false) !== tr.state.field(pointerGesture, false)
      || tr.startState.field(userCaret, false) !== tr.state.field(userCaret, false)
      || tr.startState.facet(sourceRanges) !== tr.state.facet(sourceRanges);
    return changed ? drawBlocks(tr.state) : value;
  },
  provide: field => [EditorView.decorations.from(field), drawnBlocks.from(field)],
});

/* Where a caret that lands in `block` goes: the start of the line after it,
   so typing there starts a new line of text, or the block's end when the
   block ends the text. */
function pastBlock(doc: Text, block: LiveBlock): number {
  const last = doc.lineAt(block.to);
  return last.number < doc.lines ? doc.line(last.number + 1).from : block.to;
}

/* Where a caret at `pos` goes so that it sits in no closed block: past the
   block that holds it, and on past each block that starts where that one's
   next line does. A block that ends the text leaves the caret at its end,
   where showsSource may open it. `blocks` is findBlocks' list, in order. */
export function pastBlocks(doc: Text, blocks: readonly LiveBlock[], pos: number): number {
  let at = pos;
  for (const block of blocks) {
    if (block.from > at) break;
    if (at <= block.to) at = pastBlock(doc, block);
  }
  return at;
}
