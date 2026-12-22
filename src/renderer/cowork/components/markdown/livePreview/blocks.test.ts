import { createElement } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { language, syntaxTree, type Language } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

import MarkdownEditor from '../MarkdownEditor';
import { MarkdownContent } from '../MarkdownContent';
import { caretOutOfBlocks, findBlocks, liveBlocks, type LiveBlock } from './blocks';
import { userCaret } from './caretSpan';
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
  return [EditorState.lineSeparator.of(separator), markdownWithFrontmatter(), userCaret, liveBlocks, caretOutOfBlocks];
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
    expect(contents[5]).toEqual({ kind: 'needsWord', source: PAGE.slice(NEEDS_WORD.from, NEEDS_WORD.to) });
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

  it('leaves a page that opens with a plain three-dash rule as source', () => {
    expect(findBlocks(stateOf('---\n\nThe page starts here.\n'))).toEqual([]);
    expect(findBlocks(stateOf('---\n\n---\n\nText\n'))).toEqual([]);
    expect(findBlocks(stateOf('Text\n\n---\n\nMore\n'))).toEqual([]);
  });

  it('leaves a rule and a setext heading that read as prose as source', () => {
    const state = stateOf('---\nIntro\n---\n\nBody\n');
    expect(nodeNames(state)).toContain('Frontmatter');
    expect(findBlocks(state)).toEqual([]);
  });

  it('draws only top-level blocks, so a table in a list and a fence in a quote stay as source', () => {
    const state = stateOf(['- item', '', '  | a | b |', '  | - | - |', '  | 1 | 2 |', '', `> ${FENCE}mermaid`, '> graph TD', `> ${FENCE}`, ''].join('\n'));
    expect(nodeNames(state)).toEqual(expect.arrayContaining(['Table', 'FencedCode']));
    expect(findBlocks(state)).toEqual([]);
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
});

describe('caretOutOfBlocks', () => {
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

  it('moves a caret in a block that ends the text to the block end', () => {
    const doc = 'Intro\n\n| a | b |\n| - | - |\n| 1 | 2 |';
    const next = stateOf(doc).update({ selection: { anchor: doc.indexOf('| a') } }).state;
    expect(next.selection.main.head).toBe(doc.length);
  });

  it('leaves a caret outside every block alone', () => {
    const at = PAGE.indexOf('# Plan');
    expect(stateOf(PAGE).update({ selection: { anchor: at } }).state.selection.main.head).toBe(at);
  });
});

describe('BlockWidget', () => {
  const content: BlockContent = { kind: 'table', source: '| a |\n| - |' };

  it('compares kind and source only', () => {
    expect(new BlockWidget(content).eq(new BlockWidget({ ...content }))).toBe(true);
    expect(new BlockWidget(content).eq(new BlockWidget({ kind: 'mermaid', source: content.source }))).toBe(false);
    expect(new BlockWidget(content).eq(new BlockWidget({ kind: 'table', source: '| b |\n| - |' }))).toBe(false);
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
