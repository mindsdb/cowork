import { createElement } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ensureSyntaxTree, language, syntaxTree, type Language } from '@codemirror/language';
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

import MarkdownEditor from '../MarkdownEditor';
import { MarkdownContent } from '../MarkdownContent';
import { findBlocks, liveBlocks, needsWordSection, type LiveBlock } from './blocks';
import { caretRules } from './caretRules';
import { userCaret } from './caretSpan';
import { drawnBlocks, sourceRanges } from './sourceRanges';
import { BlockWidget, type BlockContent } from './widgets';
import { createWidgetHost, widgetHost } from './widgetHost';

const FENCE = '\u0060'.repeat(3);

/* The Markdown language of an editor opened with `frontmatter`, taken from a
   mounted editor, so the tests parse with the editor's own frontmatter
   parser. Read once. */
let frontmatterLanguage: Language | null = null;

function markdownWithFrontmatter(): Extension {
  if (!frontmatterLanguage) {
    const { unmount } = render(createElement(MarkdownEditor, {
      initialText: '', separator: '\n', docKey: 'blocks', onChange: vi.fn(), onSave: vi.fn(), ariaLabel: 'Markdown', frontmatter: true,
    }));
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    frontmatterLanguage = (dom && EditorView.findFromDOM(dom)?.state.facet(language)) ?? null;
    unmount();
  }
  if (!frontmatterLanguage) throw new Error('No editor view mounted.');
  return frontmatterLanguage.extension;
}

function extensions(separator = '\n'): Extension[] {
  return [EditorState.lineSeparator.of(separator), markdownWithFrontmatter(), userCaret, liveBlocks, caretRules];
}

/* A state over `doc`, parsed whole: every text here is short enough for
   the first parse to reach its end. */
function stateOf(doc: string, separator = '\n'): EditorState {
  const state = EditorState.create({ doc, extensions: extensions(separator) });
  expect(syntaxTree(state).length).toBe(state.doc.length);
  return state;
}

function nodeNames(state: EditorState): string[] {
  const names: string[] = [];
  syntaxTree(state).iterate({ enter: node => { names.push(node.name); } });
  return names;
}

/* The block widgets the field draws, by kind and range. */
function drawn(state: EditorState): { kind: string; from: number; to: number; content: BlockContent }[] {
  const out: { kind: string; from: number; to: number; content: BlockContent }[] = [];
  state.field(liveBlocks).between(0, state.doc.length, (from, to, deco: Decoration) => {
    const widget = deco.spec.widget;
    if (widget instanceof BlockWidget) out.push({ kind: widget.content.kind, from, to, content: widget.content });
  });
  return out;
}

/* The range of whole lines from the line that starts with `first` to the
   first line after it that starts with `last`, or of that one line alone. */
function lines(doc: string, first: string, last?: string): { from: number; to: number } {
  const from = doc.indexOf(first);
  const lastStart = last === undefined ? from : doc.indexOf(last, doc.indexOf('\n', from) + 1);
  const end = doc.indexOf('\n', lastStart);
  return { from, to: end < 0 ? doc.length : end };
}

const PAGE = [
  '---', 'title: Plan', 'tags:', '  - a', '---',
  '', '# Plan', '',
  `${FENCE}mermaid`, 'graph TD', '  A --> B', FENCE,
  '',
  '~~~mermaid', 'graph LR', '~~~',
  '',
  '| a | b |', '| :-: | --: |', '| 1 | 2 |',
  '',
  '![Chart](images/chart.png "Weekly")',
  '',
  '## Needs your word', '', '- [q1] Is 100 runs too slow?', '', '## Next', '',
].join('\n');

const PROPERTIES = lines(PAGE, '---', '---');
const MERMAID = lines(PAGE, `${FENCE}mermaid`, FENCE);
const TILDE_MERMAID = lines(PAGE, '~~~mermaid', '~~~');
const TABLE = lines(PAGE, '| a | b |', '| 1 | 2 |');
const IMAGE = lines(PAGE, '![Chart]');
const NEEDS_WORD = lines(PAGE, '## Needs your word', '- [q1]');

describe('findBlocks', () => {
  it('finds each closed kind, from its first line start to its last line end', () => {
    expect(findBlocks(stateOf(PAGE))).toEqual<LiveBlock[]>([
      { kind: 'properties', ...PROPERTIES },
      { kind: 'mermaid', ...MERMAID },
      { kind: 'mermaid', ...TILDE_MERMAID },
      { kind: 'table', ...TABLE },
      { kind: 'image', ...IMAGE },
      { kind: 'needsWord', ...NEEDS_WORD },
    ]);
  });

  it('reads what each widget draws from the block', () => {
    const contents = drawn(stateOf(PAGE)).map(block => block.content);
    expect(contents[0]).toEqual({ kind: 'properties', source: PAGE.slice(PROPERTIES.from, PROPERTIES.to), fields: 2 });
    expect(contents[4]).toEqual({
      kind: 'image', source: PAGE.slice(IMAGE.from, IMAGE.to), src: 'images/chart.png', alt: 'Chart', title: 'Weekly',
    });
    expect(contents[5]).toEqual({ kind: 'needsWord', source: PAGE.slice(NEEDS_WORD.from, NEEDS_WORD.to), definitions: '' });
  });

  it('gives a table and Needs your word the link definitions they use, from anywhere on the page, and no footnote', () => {
    const doc = [
      '[Plan  A]: https://example.test/plan "The plan"', '',
      '| a | b |', '| - | - |', '| [run log][log] | see[^1] |', '',
      '## Needs your word', '', '- [q1] Is [the plan][plan a] fine?', '',
      '## End', '', '> [log]: <https://example.test/a log>', '', '[unused]: https://example.test/no', '', '[^1]: Note.', '',
    ].join('\n');
    const definitions = drawn(stateOf(doc)).map(({ content }) => ('definitions' in content ? content.definitions : null));
    expect(definitions).toEqual(['[log]: <https://example.test/a log>', '[Plan  A]: https://example.test/plan "The plan"']);
  });

  it('draws the table again when a definition it uses changes', () => {
    const doc = '| a |\n| - |\n| [run][log] |\n\n[log]: /one\n';
    const next = stateOf(doc).update({ changes: { from: doc.indexOf('one'), to: doc.indexOf('one') + 3, insert: 'two' } }).state;
    expect(drawn(next)[0].content).toMatchObject({ definitions: '[log]: /two' });
  });

  it.each([
    ['a table', '$$\na | b\n--|--\n1 | 2\n$$\n'],
    ['a table between blank lines', 'x\n\n$$\n\n| a | b |\n| - | - |\n\n$$\n'],
    ['an image', '$$\n\n![x](y.png)\n\n$$\n'],
    ['a Needs your word section', '$$\n\n## Needs your word\n\n- [q1] Fine?\n\n$$\n'],
  ])('leaves %s inside display math as source', (_name, doc) => {
    expect(findBlocks(stateOf(doc))).toEqual([]);
  });

  it.each([
    ['closed display math', '$$\nx\n$$\n\n| a |\n| - |\n'],
    ['a list item that opens math and never closes it', '- $$ a month\n\nText.\n\n| a |\n| - |\n'],
  ])('draws a table after %s', (_name, doc) => {
    expect(findBlocks(stateOf(doc)).map(({ kind }) => kind)).toEqual(['table']);
  });

  it('draws a table whose first cell holds math', () => {
    expect(findBlocks(stateOf('$$x$$ | b\n--|--\n1 | 2\n')).map(({ kind }) => kind)).toEqual(['table']);
  });

  it('leaves a fence that never closes as source', () => {
    const state = stateOf(`# Title\n\n${FENCE}mermaid\ngraph TD\n  A --> B\n`);
    expect(nodeNames(state)).toContain('FencedCode');
    expect(findBlocks(state)).toEqual([]);
  });

  it('leaves front matter that never closes as source', () => {
    const state = stateOf('---\ntitle: Plan\nThe page starts here.\n');
    expect(nodeNames(state)).toContain('Frontmatter');
    expect(findBlocks(state)).toEqual([]);
  });

  it('keeps drawing the blocks under a front matter whose closing line is deleted', () => {
    const doc = ['---', 'title: Plan', '---', '# Plan', '', '| a | b |', '| - | - |', '| 1 | 2 |', ''].join('\n');
    const state = stateOf(doc);
    const close = state.doc.line(3);
    const next = state.update({ changes: { from: close.from, to: close.to + 1 }, userEvent: 'delete' }).state;
    if (!ensureSyntaxTree(next, next.doc.length, 5_000)) throw new Error('The text did not parse.');
    const settled = next.update({}).state;
    expect(findBlocks(settled).map(block => block.kind)).toEqual(['table']);
    expect(nodeNames(settled)).toEqual(expect.arrayContaining(['Frontmatter', 'ATXHeading1', 'Table']));
  });

  it('leaves a page that opens with a plain three-dash rule as source', () => {
    expect(findBlocks(stateOf('---\n\nThe page starts here.\n'))).toEqual([]);
    expect(findBlocks(stateOf('---\n\n---\n\nText\n'))).toEqual([]);
    expect(findBlocks(stateOf('Text\n\n---\n\nMore\n'))).toEqual([]);
  });

  it('reads a rule and a setext heading that read as prose as Markdown', () => {
    const state = stateOf('---\nIntro\n---\n\nBody\n');
    expect(nodeNames(state)).not.toContain('Frontmatter');
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['HorizontalRule', 'SetextHeading2']));
    expect(findBlocks(state)).toEqual([]);
  });

  it('leaves a heading and a list between two rules as Markdown, with no Properties block', () => {
    const state = stateOf('---\n## Next steps\n- Ship it\n- Write docs\n---\n\nMore\n');
    expect(nodeNames(state)).not.toContain('Frontmatter');
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['HorizontalRule', 'ATXHeading2', 'BulletList']));
    expect(findBlocks(state)).toEqual([]);
  });

  it('draws a closed block with a YAML comment as Properties, and counts its keys', () => {
    const doc = '---\n# note\ntitle: Plan\n---\n\nBody\n';
    expect(drawn(stateOf(doc)).map(block => block.content)).toEqual([
      { kind: 'properties', source: '---\n# note\ntitle: Plan\n---', fields: 1 },
    ]);
  });

  it('draws only top-level blocks, so a table in a list and a fence in a quote stay as source', () => {
    const state = stateOf(['- item', '', '  | a | b |', '  | - | - |', '  | 1 | 2 |', '', `> ${FENCE}mermaid`, '> graph TD', `> ${FENCE}`, ''].join('\n'));
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['Table', 'FencedCode']));
    expect(findBlocks(state)).toEqual([]);
  });

  it('leaves an image alone in a list item as source, and draws no block for it', () => {
    const doc = '- An item.\n\n- ![nested image](images/n.png)\n';
    const state = stateOf(doc);
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['BulletList', 'Image']));
    expect(findBlocks(state)).toEqual([]);
    expect(drawn(state)).toEqual([]);
  });

  it('leaves HTML comments, on a line of their own or across lines, as source with no block', () => {
    const doc = '<!-- a note -->\n\nText <!-- inline --> here.\n\n<!-- key:value -->\n\n<!--\nmulti\nline\n-->\n';
    const state = stateOf(doc);
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['CommentBlock', 'Comment']));
    expect(findBlocks(state)).toEqual([]);
    expect(drawn(state)).toEqual([]);
  });

  it('includes the Needs your word heading on a CRLF line of a file that breaks lines with LF', () => {
    const doc = 'a\rb\n\n## Needs your word\r\n\n- [q1] Is it fast?\n\n## Next\n';
    const state = stateOf(doc);
    const block = findBlocks(state).find(found => found.kind === 'needsWord');
    expect(block).toEqual({ kind: 'needsWord', ...lines(doc, '## Needs your word', '- [q1]') });
  });

  it('draws the Needs your word box from the slice the widget renders', () => {
    const doc = '# Findings\n\n## Needs your word\r\n\n- [q1] Is it fast?\n\n## Next\n';
    const content = drawn(stateOf(doc)).find(block => block.kind === 'needsWord')?.content;
    if (!content) throw new Error('No Needs your word block.');
    const { container } = render(createElement(MarkdownContent, { text: content.source, reader: true }));
    expect(container.querySelector('[data-needs-word="open"]')).not.toBeNull();
  });

  it('leaves a Needs your word heading that is not a top-level heading as source', () => {
    /* An HTML block holds the heading's line until the blank line under it. */
    const state = stateOf('<div>\n## Needs your word\n\n- [q1] Is it fast?\n</div>\n\n## Other\n');
    expect(findBlocks(state).map(block => block.kind)).not.toContain('needsWord');
  });

  it('leaves a Needs your word section with nothing under its heading as source', () => {
    const state = stateOf('# T\n\n## Needs your word\n\n\n## Next\n');
    expect(findBlocks(state)).toEqual([]);
  });

  /* lezer parses a table or a fence whole once it starts it, so the first
     parse either holds a block whole or doesn't reach it. */
  it('finds no block past the first parse, and finds it once the parse reaches it', () => {
    const filler = 'A line of filler text for the first parse.\n\n'.repeat(120);
    const doc = `${filler}| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter.\n`;
    const state = EditorState.create({ doc, extensions: extensions() });
    const tableFrom = doc.indexOf('| a |');
    expect(syntaxTree(state).length).toBeLessThan(tableFrom);
    expect(findBlocks(state)).toEqual([]);
    if (!ensureSyntaxTree(state, state.doc.length, 5_000)) throw new Error('The text did not parse.');
    const settled = state.update({}).state;
    expect(findBlocks(settled)).toEqual([{ kind: 'table', from: tableFrom, to: doc.indexOf('\n\nAfter.') }]);
  });

  it('reads blocks again from a text that breaks lines with CRLF', () => {
    const doc = PAGE.replace(/\n/g, '\r\n');
    const state = stateOf(doc, '\r\n');
    expect(findBlocks(state).map(block => block.kind)).toEqual(['properties', 'mermaid', 'mermaid', 'table', 'image', 'needsWord']);
  });
});

describe('liveBlocks', () => {
  it('draws every closed block while no user caret is set, even with the caret at the text start', () => {
    expect(drawn(stateOf(PAGE)).map(block => block.kind)).toEqual(['properties', 'mermaid', 'mermaid', 'table', 'image', 'needsWord']);
  });

  it('shows a block as source while a caret code put there reaches strictly inside it', () => {
    /* No filter runs, as when the parse finds the block after the caret was placed. */
    const state = stateOf(PAGE).update({ selection: { anchor: TABLE.from + 3 }, filter: false }).state;
    expect(state.field(userCaret)).toBeNull();
    expect(state.selection.main.head).toBe(TABLE.from + 3);
    expect(drawn(state).map(block => block.kind)).not.toContain('table');
    const atEdge = stateOf(PAGE).update({ selection: { anchor: TABLE.from }, filter: false }).state;
    expect(drawn(atEdge).map(block => block.kind)).toContain('table');
  });

  it('shows a block as source while the user caret touches it', () => {
    const state = stateOf(PAGE).update({ selection: { anchor: TABLE.from + 3 }, userEvent: 'select.pointer' }).state;
    expect(findBlocks(state).map(block => block.kind)).toContain('table');
    expect(drawn(state).map(block => block.kind)).toEqual(['properties', 'mermaid', 'mermaid', 'image', 'needsWord']);
  });

  it('closes the block again once the user caret leaves it', () => {
    const inside = stateOf(PAGE).update({ selection: { anchor: TABLE.from }, userEvent: 'select.pointer' }).state;
    const after = inside.update({ selection: { anchor: IMAGE.to + 1 }, userEvent: 'select.pointer' }).state;
    expect(drawn(after).map(block => block.kind)).toContain('table');
  });

  it('shows a block as source while another extension needs its text, and draws it again after', () => {
    const state = stateOf(PAGE);
    const needs = (from: number, to: number) => state.update({ effects: StateEffect.appendConfig.of(sourceRanges.of([{ from, to }])) }).state;
    const inside = needs(TABLE.from + 3, TABLE.from + 5);
    expect(drawn(inside).map(block => block.kind)).toEqual(['properties', 'mermaid', 'mermaid', 'image', 'needsWord']);
    expect(drawn(inside.update({ effects: StateEffect.reconfigure.of(extensions()) }).state).map(block => block.kind)).toContain('table');
    expect(drawn(needs(TABLE.to, TABLE.to + 1)).map(block => block.kind)).not.toContain('table');
    expect(drawn(needs(TABLE.from - 1, TABLE.from)).map(block => block.kind)).not.toContain('table');
    expect(drawn(needs(TABLE.to + 1, TABLE.to + 2)).map(block => block.kind)).toContain('table');
  });

  it('shows a block as source for a place between its lines, and not for one at its ends', () => {
    const at = (pos: number) => (
      drawn(stateOf(PAGE).update({ effects: StateEffect.appendConfig.of(sourceRanges.of([{ from: pos, to: pos }])) }).state).map(block => block.kind));
    expect(at(TABLE.from + 3)).not.toContain('table');
    expect(at(TABLE.from)).toContain('table');
    expect(at(TABLE.to)).toContain('table');
  });

  it('tells the other extensions which blocks it draws, and null where no preview draws', () => {
    const state = stateOf(PAGE);
    expect(state.facet(drawnBlocks)).toBe(state.field(liveBlocks));
    expect(EditorState.create({ doc: PAGE }).facet(drawnBlocks)).toBeNull();
  });
});

describe('the caret rules around blocks', () => {
  it('moves a caret code puts on a closed block to the start of the line after it', () => {
    const state = stateOf(PAGE);
    for (const at of [MERMAID.from, MERMAID.from + 5, MERMAID.to]) {
      const next = state.update({ selection: { anchor: at } }).state;
      expect(next.selection.main.head).toBe(MERMAID.to + 1);
      expect(next.sliceDoc()).toBe(PAGE);
    }
  });

  it('leaves a caret the user puts there, and draws that block as source', () => {
    const next = stateOf(PAGE).update({ selection: { anchor: MERMAID.from }, userEvent: 'select.pointer' }).state;
    expect(next.selection.main.head).toBe(MERMAID.from);
    expect(drawn(next).map(block => block.from)).not.toContain(MERMAID.from);
  });

  it('moves the caret of a whole-text replace, which sets no user event, out of the block it lands in', () => {
    const state = stateOf(PAGE).update({ selection: { anchor: TABLE.from }, userEvent: 'select.pointer' }).state;
    const next = state.update({ changes: { from: 0, to: state.doc.length, insert: PAGE }, selection: { anchor: TABLE.from } }).state;
    expect(next.selection.main.head).toBe(TABLE.to + 1);
    expect(next.sliceDoc()).toBe(PAGE);
    expect(drawn(next).map(block => block.kind)).toContain('table');
  });

  it('reads the blocks of the replaced text, not the old one, when a whole-text replace moves them', () => {
    const state = stateOf(PAGE).update({ selection: { anchor: TABLE.from }, userEvent: 'select.pointer' }).state;
    const shifted = `New.\n\n${PAGE}`;
    const offset = shifted.length - PAGE.length;
    /* The kept offset lands on the moved table's first line. Read against
       the old text's blocks, it would sit inside the old table and move to
       a line that is inside the moved table. */
    const at = TABLE.from + offset;
    const next = state.update({ changes: { from: 0, to: state.doc.length, insert: shifted }, selection: { anchor: at } }).state;
    expect(next.selection.main.head).toBe(TABLE.to + offset + 1);
    expect(next.sliceDoc()).toBe(shifted);
  });

  it('moves a caret in a block that ends the text to the block end, and shows that block as source', () => {
    const doc = 'Intro\n\n| a | b |\n| - | - |\n| 1 | 2 |';
    const next = stateOf(doc).update({ selection: { anchor: doc.indexOf('| a') } }).state;
    expect(next.selection.main.head).toBe(doc.length);
    expect(next.field(userCaret)).toBeNull();
    expect(findBlocks(next).map(block => block.kind)).toEqual(['table']);
    expect(drawn(next)).toEqual([]);
  });

  it('moves a caret past two closed blocks on adjacent lines', () => {
    const image = '---\ntitle: x\n---\n![alt](a.png)\n\nBody.\n';
    const afterImage = stateOf(image).update({ selection: { anchor: 0 } }).state;
    expect(findBlocks(afterImage).map(block => block.kind)).toEqual(['properties', 'image']);
    expect(afterImage.selection.main.head).toBe(image.indexOf('\n\nBody.') + 1);

    const table = `# T\n${FENCE}mermaid\ngraph TD\n${FENCE}\n| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter\n`;
    const afterTable = stateOf(table).update({ selection: { anchor: table.indexOf(FENCE) } }).state;
    expect(findBlocks(afterTable).map(block => block.kind)).toEqual(['mermaid', 'table']);
    expect(afterTable.selection.main.head).toBe(table.indexOf('\n\nAfter') + 1);
    expect(afterTable.sliceDoc()).toBe(table);
  });

  it('leaves a caret outside every block alone', () => {
    const at = PAGE.indexOf('\n\n# Plan') + 1;
    expect(stateOf(PAGE).update({ selection: { anchor: at } }).state.selection.main.head).toBe(at);
  });
});

describe('needsWordSection', () => {
  const DOC = ['# Findings', '', 'Summary text.', '', '## Needs your word', '', '- [q1] Is it fast?', '', '## Next', ''].join('\n');

  function withSection(doc: string): EditorState {
    return EditorState.create({ doc, extensions: [extensions(), needsWordSection] });
  }

  function settledAfter(state: EditorState, changes: { from: number; to?: number; insert?: string }): EditorState {
    const next = state.update({ changes, userEvent: 'input.type' }).state;
    if (!ensureSyntaxTree(next, next.doc.length, 5_000)) throw new Error('The text did not parse.');
    return next.update({}).state;
  }

  const needsWord = (state: EditorState) => findBlocks(state).find(block => block.kind === 'needsWord') ?? null;

  it('keeps the section it read through an edit inside a line with no heading, fence or comment', () => {
    const state = withSection(DOC);
    const at = DOC.indexOf('Summary') + 3;
    const next = settledAfter(state, { from: at, insert: 'x' });
    expect(next.field(needsWordSection)).toBe(state.field(needsWordSection));
    expect(needsWord(next)).toEqual({ kind: 'needsWord', ...lines(next.sliceDoc(), '## Needs your word', '- [q1]') });
  });

  it('reads the section again after a line break moves its heading', () => {
    const state = withSection(DOC);
    const next = settledAfter(state, { from: DOC.indexOf('Summary'), insert: 'One.\n' });
    expect(next.field(needsWordSection)).toEqual({ heading: 6, end: 10 });
    expect(needsWord(next)).toEqual({ kind: 'needsWord', ...lines(next.sliceDoc(), '## Needs your word', '- [q1]') });
  });

  it('reads the section again after an edit on its heading line', () => {
    const state = withSection(DOC);
    const heading = DOC.indexOf('## Needs your word');
    const next = settledAfter(state, { from: heading, to: heading + 1 });
    expect(next.field(needsWordSection)).toBeNull();
    expect(needsWord(next)).toBeNull();
  });

  it('reads the section again after an edit that opens a fence above it', () => {
    const state = withSection(DOC);
    const at = DOC.indexOf('Summary');
    const next = settledAfter(state, { from: at, to: at + 'Summary text.'.length, insert: '~~~' });
    expect(next.field(needsWordSection)).toBeNull();
    expect(needsWord(next)).toBeNull();
  });

  it('reads the section again after an edit of an indent or a list mark ends a fence’s item sooner or later', () => {
    /* The fence below the first item ends with it, so the section below shows. Without its mark, that line starts no
       item, and the fence runs on over the section. */
    const doc = '- Ran:\n  ```sh\n  npm test\n\n' + DOC;
    const state = withSection(doc);
    expect(state.field(needsWordSection)).toEqual({ heading: 9, end: 13 });
    const hidden = settledAfter(state, { from: 0, to: 2 });
    expect(hidden.field(needsWordSection)).toBeNull();
    expect(needsWord(hidden)).toBeNull();
    const shown = settledAfter(hidden, { from: 0, insert: '- ' });
    expect(shown.field(needsWordSection)).toEqual({ heading: 9, end: 13 });

    /* A line of the block typed at the margin ends the item, so the fence line below it opens a block of its own. */
    const closed = '- ```sh\n  npm test\n  ```\n\n' + DOC;
    const read = withSection(closed);
    expect(read.field(needsWordSection)).toEqual({ heading: 9, end: 13 });
    expect(settledAfter(read, { from: closed.indexOf('  npm'), to: closed.indexOf('npm') }).field(needsWordSection)).toBeNull();
    /* A letter typed in the same line moves nothing. */
    expect(settledAfter(read, { from: closed.indexOf('test'), insert: 'x' }).field(needsWordSection)).toBe(read.field(needsWordSection));
  });
});

describe('BlockWidget', () => {
  const content: BlockContent = { kind: 'table', source: '| a |\n| - |', definitions: '' };

  it('compares kind, source and definitions', () => {
    expect(new BlockWidget(content).eq(new BlockWidget({ ...content }))).toBe(true);
    expect(new BlockWidget(content).eq(new BlockWidget({ kind: 'mermaid', source: content.source }))).toBe(false);
    expect(new BlockWidget(content).eq(new BlockWidget({ ...content, source: '| b |\n| - |' }))).toBe(false);
    expect(new BlockWidget(content).eq(new BlockWidget({ ...content, definitions: '[a]: /b' }))).toBe(false);
  });

  it('lets drops and presses outside its controls reach the editor, and keeps the rest', () => {
    const widget = new BlockWidget(content);
    const root = document.createElement('div');
    root.className = 'cm-lp-widget';
    const button = root.appendChild(document.createElement('button'));
    const cell = root.appendChild(document.createElement('span'));
    document.body.appendChild(root);
    const press = (target: Element) => {
      const event = new MouseEvent('mousedown', { bubbles: true });
      target.dispatchEvent(event);
      return event;
    };
    expect(widget.ignoreEvent(new Event('drop'))).toBe(false);
    expect(widget.ignoreEvent(new Event('dragover'))).toBe(false);
    expect(widget.ignoreEvent(press(cell))).toBe(false);
    expect(widget.ignoreEvent(press(button))).toBe(true);
    expect(widget.ignoreEvent(new KeyboardEvent('keydown'))).toBe(true);
    root.remove();
  });

  it('mounts its content on the widget host, and a click opens its source with a selection only', () => {
    const doc = '# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter\n';
    const host = createWidgetHost();
    let changes = 0;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [extensions(), widgetHost.of(host), EditorView.updateListener.of((update) => { if (update.docChanged) changes += 1; })],
      }),
      parent: document.body,
    });
    const block = view.dom.querySelector<HTMLElement>('.cm-lp-block[data-lp-kind="table"]');
    if (!block) throw new Error('No table widget drawn.');
    expect(block.getAttribute('aria-label')).toBe('Table');
    expect(host.snapshot().has(block)).toBe(true);
    block.click();
    expect(view.state.selection.main.head).toBe(doc.indexOf('| a'));
    expect(view.dom.querySelector('.cm-lp-block')).toBeNull();
    expect(host.snapshot().size).toBe(0);
    expect(changes).toBe(0);
    expect(view.state.sliceDoc()).toBe(doc);
    view.destroy();
  });

  it('names a Properties block with its count of fields', () => {
    const doc = '---\ntitle: Plan\n---\n\nBody\n';
    const view = new EditorView({ state: EditorState.create({ doc, extensions: extensions() }), parent: document.body });
    expect(view.dom.querySelector('.cm-lp-block')?.getAttribute('aria-label')).toBe('Properties · 1 field');
    view.destroy();
  });
});
