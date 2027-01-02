import { createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import * as language from '@codemirror/language';
import { EditorView, keymap } from '@codemirror/view';

/* Lets one test stand for a page too long to parse in the menu's budget. */
vi.mock('@codemirror/language', async (importOriginal) => {
  const original = await importOriginal<typeof language>();
  return { ...original, ensureSyntaxTree: vi.fn(original.ensureSyntaxTree) };
});
vi.mock('../../factory/library/mermaid/LibraryMermaid', () => ({
  LibraryMermaid: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import { changeLocale } from '../../../lib/i18n';
import { BLOCK_ROWS } from './blockMenu';
import LivePreviewEditor from './livePreviewEditor';
import { findBlocks } from './livePreview/blocks';
import { pageImagePaste, PendingPastes } from '../../factory/library/pageImagePaste';
import { editorImagePhrases, type PageImageUploadResult } from '../../factory/library/imageIntake';
import MarkdownEditor, { type MarkdownEditorHandle } from './MarkdownEditor';
import type { LineSeparator } from './markdownEditorText';

/* The menu's rows by their English names, in the menu's order. */
const NAMES = ['Heading', 'Bulleted list', 'Numbered list', 'Checklist', 'Code block', 'Quote', 'Table', 'Diagram', 'Image'];

interface Opened {
  view: EditorView;
  editor: MarkdownEditorHandle;
  onKeyDown: ReturnType<typeof vi.fn>;
}

interface OpenOptions {
  separator?: LineSeparator;
  preview?: boolean;
  frontmatter?: boolean;
}

/* Opens `text` with the user's caret at its `‸`, or at its end without one. */
function open(text: string, { separator = '\n', preview = true, frontmatter = true }: OpenOptions = {}): Opened {
  const at = text.indexOf('‸');
  const before = at < 0 ? text : text.slice(0, at);
  const handle = createRef<MarkdownEditorHandle>();
  const onKeyDown = vi.fn();
  const Editor = preview ? LivePreviewEditor : MarkdownEditor;
  const props = {
    initialText: text.replace('‸', ''), separator, docKey: 'pg_1', onChange: vi.fn(), onSave: vi.fn(),
    ariaLabel: 'Markdown', frontmatter,
  };
  render(<div role="presentation" onKeyDown={onKeyDown}><Editor ref={handle} {...props} /></div>);
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view || !handle.current) throw new Error('No editor view is mounted.');
  act(() => view.dispatch({ selection: { anchor: view.state.toText(before).length }, userEvent: 'select.pointer' }));
  return { view, editor: handle.current, onKeyDown };
}

/* Types `text` one character at a time, as a keyboard does. */
function type(view: EditorView, text: string, userEvent = 'input.type') {
  for (const character of text) {
    act(() => view.dispatch(view.state.replaceSelection(character), { userEvent, scrollIntoView: true }));
  }
}

function press(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  const keyCode = { Enter: 13, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, Backspace: 8 }[key];
  return fireEvent.keyDown(view.contentDOM, { key, keyCode, ...init });
}

const list = () => screen.queryByRole('listbox', { name: 'Blocks' });
const rows = () => screen.queryAllByRole('option').map(row => row.querySelector('span')?.textContent);
const activeRow = () => screen.queryAllByRole('option').find(row => row.getAttribute('aria-selected') === 'true')
  ?.querySelector('span')?.textContent;
const caret = (view: EditorView) => view.state.selection.main.head;

/* Picks the row named `name` with the keyboard and answers the text with the caret as `‸`. */
function choose(view: EditorView, editor: MarkdownEditorHandle, name: string): string {
  for (let step = 0; activeRow() !== name; step += 1) {
    if (step > NAMES.length) throw new Error(`No row ${name}`);
    press(view, 'ArrowDown');
  }
  press(view, 'Enter');
  expect(list()).toBeNull();
  const separator = view.state.lineBreak;
  const head = view.state.doc.sliceString(0, caret(view), separator);
  expect(editor.getText().startsWith(head)).toBe(true);
  return `${head}‸${editor.getText().slice(head.length)}`;
}

afterEach(async () => {
  cleanup();
  await act(async () => { await changeLocale('en'); });
});

describe('opening the block menu', () => {
  it('lists nine blocks with their Markdown under a "/" typed on an empty line, the first one active', () => {
    const { view } = open('Above\n\n‸');
    expect(list()).toBeNull();
    type(view, '/');
    expect(rows()).toEqual(NAMES);
    expect(screen.getAllByRole('option').map(row => row.querySelector('kbd')?.textContent))
      .toEqual(['##', '-', '1.', '- [ ]', '```', '>', '| |', '```mermaid', '![]()']);
    expect(activeRow()).toBe('Heading');
    expect(screen.getByText(/^↑↓ to choose/)).toHaveTextContent(
      '↑↓ to choose · ↵ to add · Esc to close. The Markdown on the right starts the same block.');
    expect(view.dom.querySelector('.cm-block-menu-placeholder')).toHaveTextContent('Type to filter blocks');
    expect(view.state.sliceDoc()).toBe('Above\n\n/');
  });

  it('names the menu to a screen reader from the text box, and takes the names away when it closes', () => {
    const { view } = open('');
    const box = screen.getByRole('textbox', { name: 'Markdown' });
    type(view, '/');
    press(view, 'ArrowDown');
    expect(box).toHaveAttribute('aria-controls', list()?.id);
    expect(box).toHaveAttribute('aria-haspopup', 'listbox');
    expect(box).toHaveAttribute('aria-autocomplete', 'list');
    expect(box).not.toHaveAttribute('aria-expanded');
    const active = screen.getByRole('option', { selected: true });
    expect(box).toHaveAttribute('aria-activedescendant', active.id);
    expect(active).toHaveAccessibleName('Bulleted list');
    press(view, 'Escape');
    for (const name of ['aria-controls', 'aria-haspopup', 'aria-autocomplete', 'aria-activedescendant']) {
      expect(box).not.toHaveAttribute(name);
    }
  });

  it.each([
    ['after a word', 'and'],
    ['before a word', '‸or'],
    ['on a line of spaces', '  '],
    ['in a list item', '- '],
    ['in a quote', '> '],
    ['in a fence', '```\n‸\n```'],
    ['in an unclosed fence', 'Text\n\n```js\n'],
    ['between indented code lines', '    a\n‸\n    b'],
    ['in display math', '$$\n‸\n$$'],
    ['in an HTML comment', '<!--\n‸\n-->'],
    ['in an HTML block', '<pre>\n‸\n</pre>'],
    ['in a processing instruction', '<?php\n‸\n?>'],
    ['in front matter', '---\ntitle: A\n‸\nid: 1\n---\n'],
    ['between a list item and its own indented text', '1. a\n‸\n    more'],
    ['between a list item and its nested list', '- a\n‸\n  - b'],
  ])('types a plain "/" %s', (_where, text) => {
    const { view } = open(text);
    type(view, '/');
    expect(list()).toBeNull();
    press(view, 'Escape');
    expect(view.state.sliceDoc()).toContain('/');
  });

  it('types a plain "/" in a fence far down a page whose parse has not reached it', () => {
    const { view } = open(`${'A line of prose.\n\n'.repeat(1_200)}\`\`\`\n‸\n\`\`\`\n`);
    type(view, '/');
    expect(list()).toBeNull();
  });

  it('types a plain "/" where the parse can\'t reach the line in time, since the line might be code', () => {
    const { view } = open('');
    const parse = vi.mocked(language.ensureSyntaxTree);
    const reached = parse.getMockImplementation();
    parse.mockReturnValue(null);
    type(view, '/');
    if (reached) parse.mockImplementation(reached);
    expect(list()).toBeNull();
    press(view, 'Backspace');
    type(view, '/');
    expect(list()).toBeInTheDocument();
  });

  it.each([
    ['at the top of the text', '‸\n\nBelow'],
    ['between two list items', '- a\n\n‸\n\n- b'],
    ['under a fence', '```\na\n```\n‸'],
    ['under front matter', '---\ntitle: A\n---\n‸'],
  ])('opens %s', (_where, text) => {
    const { view } = open(text);
    type(view, '/');
    expect(list()).toBeInTheDocument();
  });

  it('opens for no "/" that is pasted, composed or typed over a selection', () => {
    const { view } = open('word\n\n');
    for (const userEvent of ['input.paste', 'input.type.compose', 'input']) {
      type(view, '/', userEvent);
      expect(list()).toBeNull();
      act(() => view.dispatch({ changes: { from: 6, to: 7 } }));
    }
    cleanup();
    /* A selection made upward ends on the empty line. */
    const { view: selected } = open('\nword');
    act(() => selected.dispatch({ selection: { anchor: 5, head: 0 } }));
    type(selected, '/');
    expect(list()).toBeNull();
    expect(selected.state.sliceDoc()).toBe('/');
  });

  it('opens in no editor without live preview, and in no read-only one', () => {
    const { view } = open('', { preview: false });
    type(view, '/');
    expect(list()).toBeNull();
    cleanup();
    render(<LivePreviewEditor initialText="" separator={'\n'} docKey="pg_1" onChange={vi.fn()} onSave={vi.fn()}
      ariaLabel="Markdown" readOnly />);
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    const readOnly = dom ? EditorView.findFromDOM(dom) : null;
    if (!readOnly) throw new Error('No editor view is mounted.');
    type(readOnly, '/');
    expect(list()).toBeNull();
  });
});

describe('writing a block', () => {
  it.each([
    ['Heading', '## ‸'],
    ['Bulleted list', '- ‸'],
    ['Numbered list', '1. ‸'],
    ['Checklist', '- [ ] ‸'],
    ['Code block', '```\n‸\n```'],
    ['Quote', '> ‸'],
    ['Table', '| ‸ |  |\n| --- | --- |'],
    ['Diagram', '```mermaid\n‸\n```'],
    ['Image', '![](‸)'],
  ])('writes %s in place of the "/", with the caret where its text goes, and one undo brings the "/" back', (name, written) => {
    const { view, editor } = open('Above\n\n‸\n\nBelow');
    type(view, '/');
    expect(choose(view, editor, name)).toBe(`Above\n\n${written}\n\nBelow`);
    act(() => { undo(view); });
    expect(editor.getText()).toBe('Above\n\n/\n\nBelow');
    expect(list()).toBeNull();
    act(() => { redo(view); });
    expect(editor.getText()).toBe(`Above\n\n${written.replace('‸', '')}\n\nBelow`);
  });

  it('writes the lines of a CRLF file with CRLF', () => {
    const { view, editor } = open('Above\r\n\r\n‸\r\nBelow', { separator: '\r\n' });
    type(view, '/dia');
    expect(choose(view, editor, 'Diagram')).toBe('Above\r\n\r\n```mermaid\r\n‸\r\n```\r\n\r\nBelow');
  });

  it.each([
    ['under a paragraph', 'Text\n‸', 'Table', 'Text\n\n| ‸ |  |\n| --- | --- |'],
    ['over a paragraph', '‸\nText', 'Heading', '## ‸\n\nText'],
    ['between a table and a paragraph', '| a |\n| - |\n‸\nText', 'Quote', '| a |\n| - |\n\n> ‸\n\nText'],
    ['beside a line of spaces', 'Text\n  \n‸\n\t\nText', 'Quote', 'Text\n  \n> ‸\n\t\nText'],
    ['a bullet under a bullet', '- a\n‸', 'Bulleted list', '- a\n- ‸'],
    ['a checklist item under a bullet', '* a\n‸', 'Checklist', '* a\n* [ ] ‸'],
    ['a bullet under a checked item', '- [x] a\n‸', 'Bulleted list', '- [x] a\n- ‸'],
    ['a bullet between two starred items', '* a\n‸\n* b', 'Bulleted list', '* a\n* ‸\n* b'],
    ['a bullet over a starred item', '‸\n* b', 'Bulleted list', '* ‸\n* b'],
    ['a number under the third of a list', '3) c\n‸', 'Numbered list', '3) c\n4) ‸'],
    ['a number under a nested list', '1. a\n   1. b\n   2. c\n‸', 'Numbered list', '1. a\n   1. b\n   2. c\n2. ‸'],
    ['a number under a bullet nested in a number', '1. a\n   - b\n‸', 'Numbered list', '1. a\n   - b\n2. ‸'],
    ['a bullet under a bullet nested in a number', '1. a\n   - b\n‸', 'Bulleted list', '1. a\n   - b\n\n- ‸'],
    ['a bullet under the second line of an item', '* a\nmore\n‸', 'Bulleted list', '* a\nmore\n* ‸'],
    ['a bullet under a quoted item', '> - a\n‸', 'Bulleted list', '> - a\n\n- ‸'],
    ['a bullet under a dash still being typed', '-\n‸', 'Bulleted list', '-\n\n- ‸'],
    ['a bullet under a numbered item', '1. a\n‸', 'Bulleted list', '1. a\n\n- ‸'],
    ['a numbered item over a second one', '‸\n2) b', 'Numbered list', '1) ‸\n2) b'],
    ['a numbered item over a later one', '‸\n5. b', 'Numbered list', '4. ‸\n5. b'],
    ['a numbered item over a first one', '‸\n1. b', 'Numbered list', '1. ‸\n1. b'],
    ['a numbered item under a bullet', '- a\n‸', 'Numbered list', '- a\n\n1. ‸'],
    ['a heading under a bullet', '- a\n‸', 'Heading', '- a\n\n## ‸'],
    ['a bullet under a rule', '---\n‸', 'Bulleted list', '---\n\n- ‸'],
  ])('sets the block apart by a blank line only where a neighbor would join it: %s', (_where, text, name, written) => {
    const { view, editor } = open(text, { frontmatter: false });
    type(view, '/');
    expect(choose(view, editor, name)).toBe(written);
  });

  it.each([
    ['1. a\n2. b\n3. c\n‸', 'Numbered list'],
    ['3) c\n‸', 'Numbered list'],
    ['‸\n2) b', 'Numbered list'],
    ['* a\n‸\n* b', 'Bulleted list'],
    ['+ a\n‸', 'Checklist'],
    ['1. a\n   - b\n‸', 'Numbered list'],
  ])('keeps one list where a list row joins it: %j and %s', (text, name) => {
    const { view, editor } = open(text);
    type(view, '/');
    choose(view, editor, name);
    type(view, 'x');
    const page = language.ensureSyntaxTree(view.state, view.state.doc.length, 5_000)?.topNode;
    expect([...(page?.getChildren('BulletList') ?? []), ...(page?.getChildren('OrderedList') ?? [])]).toHaveLength(1);
  });

  it('leaves indented text below a list row to the item, as Markdown reads it across a blank line', () => {
    const { view, editor } = open('‸\n    more');
    type(view, '/');
    expect(choose(view, editor, 'Bulleted list')).toBe('- ‸\n\n    more');
    type(view, 'x');
    const tree = language.ensureSyntaxTree(view.state, view.state.doc.length, 5_000);
    expect(tree?.topNode.getChildren('CodeBlock')).toHaveLength(0);
    expect(tree?.topNode.getChild('BulletList')?.to).toBe(view.state.doc.length);
  });

  it.each([
    ['a carriage return in an LF file, with the caret before it', 'A\n‸\r\nB', '\n', 'A\n/\r\nB'],
    ['a carriage return in an LF file, with the caret after it', 'A\n\r‸\nB', '\n', 'A\n/\r\nB'],
    ['a line feed in a CRLF file', 'A\r\nB\r\n‸\n\r\nC', '\r\n', 'A\r\nB\r\n/\n\r\nC'],
  ] as const)('opens on an empty line that holds %s', (_what, text, separator, typed) => {
    const { view, editor } = open(text, { separator });
    type(view, '/');
    expect(editor.getText()).toBe(typed);
    expect(rows()).toEqual(NAMES);
  });

  it('keeps a carriage return left on the line out of the block, which draws as a table', () => {
    const { view, editor } = open('Above\n\n‸\r\n\nBelow\n');
    type(view, '/tab');
    expect(rows()).toEqual(['Table']);
    press(view, 'Enter');
    expect(editor.getText()).toBe('Above\n\n|  |  |\n| --- | --- |\n\r\n\nBelow\n');
    language.ensureSyntaxTree(view.state, view.state.doc.length, 5_000);
    expect(findBlocks(view.state).map(block => block.kind)).toEqual(['table']);
  });

  it('reads the nearest line of a neighbor that holds another file\'s line break', () => {
    const { view, editor } = open('Text\r- b\n‸\n- c\rText');
    type(view, '/');
    expect(choose(view, editor, 'Bulleted list')).toBe('Text\r- b\n- ‸\n- c\rText');
  });

  it('writes the row a click picks, and lets no press in the menu take the focus from the text', () => {
    const { view, editor } = open('');
    type(view, '/');
    const quote = screen.getByRole('option', { name: 'Quote' });
    expect(fireEvent.mouseDown(quote)).toBe(false);
    fireEvent.click(quote);
    expect(editor.getText()).toBe('> ');
  });

  it('undoes the text typed after a block first, and then the block', () => {
    const { view, editor } = open('');
    type(view, '/quo');
    press(view, 'Enter');
    type(view, 'Said');
    act(() => { undo(view); });
    expect(editor.getText()).toBe('> ');
    act(() => { undo(view); });
    expect(editor.getText()).toBe('/quo');
  });

  it('writes the active row on Tab', () => {
    const { view, editor } = open('');
    type(view, '/quo');
    press(view, 'Tab');
    expect(editor.getText()).toBe('> ');
  });

  /* Every row around nine kinds of neighbor: about 2 s alone, so past Vitest's 5 s default on a loaded runner. */
  it('gives the text back byte for byte after each row and one undo, around neighbors of every kind', () => {
    const neighbors = ['', 'Text', '- a', '1. a', '| a |\n| - |', '```\na\n```', '> a', '  ', '# A'];
    let opened = 0;
    for (const [index, above] of neighbors.entries()) {
      for (const [turn, row] of BLOCK_ROWS.entries()) {
        const below = neighbors[(index + turn) % neighbors.length];
        const { view, editor } = open(`${above}\n‸\n${below}`, { frontmatter: false });
        type(view, '/');
        if (list()) {
          opened += 1;
          press(view, 'ArrowUp');
          while (screen.getByRole('option', { selected: true }).querySelector('kbd')?.textContent !== row.hint) press(view, 'ArrowUp');
          press(view, 'Enter');
          const written = editor.getText();
          expect(written.startsWith(`${above}\n`)).toBe(true);
          expect(written.endsWith(`\n${below}`)).toBe(true);
          /* A numbered item goes on from the "1." above it. */
          const lines = row.list === 'numberedList' && above === '1. a' ? ['2.'] : row.lines;
          expect(written.slice(above.length + 1, written.length - below.length - 1).trim()).toBe(lines.join('\n').trim());
          act(() => { undo(view); });
        }
        expect(editor.getText()).toBe(`${above}\n/\n${below}`);
        cleanup();
      }
    }
    expect(opened).toBe(neighbors.length * BLOCK_ROWS.length);
  }, 20_000);
});

/* The Markdown a row shows starts the row's block with no menu. A table's
   one row reads as a table once its alignment row follows. */
describe('typing a row\'s Markdown', () => {
  it.each([
    ['## ', 'ATXHeading2'],
    ['- ', 'BulletList'],
    ['1. ', 'OrderedList'],
    ['- [ ] ', 'Task'],
    ['```\n', 'FencedCode'],
    ['> ', 'Blockquote'],
    ['| |\n| - |\n', 'Table'],
    ['```mermaid\n', 'FencedCode'],
    ['![]()', 'Image'],
  ])('starts the block with "%s"', (markdown, node) => {
    const { view } = open('Above\n\n');
    type(view, `${markdown}x`);
    expect(list()).toBeNull();
    const tree = language.ensureSyntaxTree(view.state, view.state.doc.length, 5_000);
    const names: string[] = [];
    tree?.iterate({ from: 'Above\n\n'.length, enter: found => { names.push(found.name); } });
    expect(names).toContain(node);
    expect(BLOCK_ROWS.some(row => markdown.startsWith(row.hint))).toBe(true);
  });
});

describe('filtering', () => {
  it('shows the rows whose name holds what is typed, and all of them again without it', () => {
    const { view } = open('');
    type(view, '/LIST');
    expect(rows()).toEqual(['Bulleted list', 'Numbered list', 'Checklist']);
    expect(view.dom).toHaveClass('cm-block-menu-filtered');
    for (let count = 0; count < 4; count += 1) press(view, 'Backspace');
    expect(view.state.sliceDoc()).toBe('/');
    expect(rows()).toEqual(NAMES);
    expect(view.dom).not.toHaveClass('cm-block-menu-filtered');
  });

  it.each([
    ['task', ['Checklist']],
    ['to-do', ['Checklist']],
    ['todo', ['Checklist']],
    ['checkbox', ['Checklist']],
    ['mermaid', ['Diagram']],
    ['code b', ['Code block']],
  ])('finds a row by "%s"', (query, found) => {
    const { view } = open('');
    type(view, `/${query}`);
    expect(rows()).toEqual(found);
  });

  it.each([
    ['ta', 'Table'],
    ['i', 'Image'],
    ['T', 'Table'],
    ['co', 'Code block'],
    ['list', 'Bulleted list'],
    ['task', 'Checklist'],
  ])('makes the first row whose name starts with "%s" active, or the first row', (query, name) => {
    const { view } = open('');
    type(view, `/${query}`);
    expect(activeRow()).toBe(name);
  });

  it('starts from the first row again when the filter changes, and only then', () => {
    const { view } = open('Above\n\n‸');
    type(view, '/');
    press(view, 'ArrowDown');
    act(() => view.dispatch({ changes: { from: 0, insert: 'New ' } }));
    expect(activeRow()).toBe('Bulleted list');
    type(view, 'l');
    expect(activeRow()).toBe('Bulleted list');
    press(view, 'ArrowDown');
    expect(activeRow()).toBe('Numbered list');
    type(view, 'i');
    expect(activeRow()).toBe('Bulleted list');
  });

  it('hides while nothing matches, gives Enter back to the text, and shows again when a letter goes', () => {
    const { view } = open('');
    type(view, '/tablx');
    expect(list()).toBeNull();
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-controls');
    press(view, 'Backspace');
    expect(rows()).toEqual(['Table']);
    type(view, 'x');
    press(view, 'Enter');
    expect(view.state.sliceDoc()).toBe('/tablx\n');
    expect(list()).toBeNull();
  });

  it('reads a space right after the "/" as prose', () => {
    const { view } = open('');
    type(view, '/ ');
    expect(list()).toBeNull();
  });

  it.each([
    ['ja', '表', '表'],
    ['zh-CN', '表格', '表格'],
    ['ja', 'table', '表'],
    ['zh-CN', 'code', '代码块'],
  ] as const)('finds a row in %s by "%s", in the user\'s language and in English', async (locale, query, name) => {
    await act(async () => { await changeLocale(locale); });
    const { view } = open('');
    type(view, `/${query}`);
    expect(rows()).toEqual([name]);
  });
});

describe('keys in the open menu', () => {
  it('moves around both ends with the arrows', () => {
    const { view } = open('');
    type(view, '/');
    press(view, 'ArrowUp');
    expect(activeRow()).toBe('Image');
    press(view, 'ArrowDown');
    expect(activeRow()).toBe('Heading');
    expect(caret(view)).toBe(1);
  });

  it('moves with Ctrl-N and Ctrl-P on a Mac, ahead of the keys that move the caret', () => {
    const { view } = open('');
    type(view, '/');
    const pressMac = (key: string) => {
      const run = view.state.facet(keymap).flat().find(binding => binding.mac === key)?.run;
      act(() => { expect(run?.(view)).toBe(true); });
    };
    pressMac('Ctrl-n');
    expect(activeRow()).toBe('Bulleted list');
    pressMac('Ctrl-p');
    pressMac('Ctrl-p');
    expect(activeRow()).toBe('Image');
    expect(caret(view)).toBe(1);
  });

  it('keeps the arrows in the menu beside a drawn table, whose edge they would open', () => {
    const { view } = open('| a |\n| - |\n\n‸\n\n| b |\n| - |');
    type(view, '/');
    const at = caret(view);
    press(view, 'ArrowDown');
    press(view, 'ArrowUp');
    press(view, 'ArrowUp');
    expect(caret(view)).toBe(at);
    expect(activeRow()).toBe('Image');
  });

  it('writes the row the pointer moved to, and leaves the active row alone when the pointer only rests on one', () => {
    const { view, editor } = open('');
    type(view, '/');
    const table = screen.getByRole('option', { name: 'Table' });
    fireEvent.mouseEnter(table);
    fireEvent.mouseOver(table);
    expect(activeRow()).toBe('Heading');
    fireEvent.mouseMove(table);
    expect(activeRow()).toBe('Table');
    press(view, 'Enter');
    expect(editor.getText()).toBe('|  |  |\n| --- | --- |');
  });

  it('closes on Escape, keeps the "/", stays closed through more typing, and hides that Escape from the page', () => {
    const { view, onKeyDown } = open('');
    type(view, '/');
    press(view, 'Escape');
    expect(list()).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    type(view, 'ta');
    expect(list()).toBeNull();
    expect(view.state.sliceDoc()).toBe('/ta');
    press(view, 'Escape');
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('opens again for a new "/" once the line is empty', () => {
    const { view } = open('');
    type(view, '/');
    press(view, 'Escape');
    press(view, 'Backspace');
    type(view, '/');
    expect(rows()).toEqual(NAMES);
  });
});

describe('closing the menu', () => {
  let opened: Opened;
  beforeEach(() => {
    opened = open('Above\n\n‸\n\nBelow');
    type(opened.view, '/ta');
    expect(rows()).toEqual(['Checklist', 'Table']);
  });

  it.each<[string, (view: EditorView) => void]>([
    ['the caret moves into the filter', view => view.dispatch({ selection: { anchor: 8 } })],
    ['the caret leaves the line', view => view.dispatch({ selection: { anchor: 0 } })],
    ['a range is selected', view => view.dispatch({ selection: { anchor: 7, head: 10 } })],
    ['the "/" goes', view => view.dispatch({ changes: { from: 7, to: 10 }, userEvent: 'delete' })],
    ['a paste on the line', view => view.dispatch(view.state.replaceSelection('b'), { userEvent: 'input.paste' })],
    ['a change of the line that no one typed', view => view.dispatch({ changes: { from: 10, insert: 'b' }, selection: { anchor: 11 } })],
    ['the whole text is replaced', view => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: 'Above\n\n/ta\n\nBelow' }, selection: { anchor: 10 },
    })],
  ])('closes when %s', (_what, change) => {
    act(() => change(opened.view));
    expect(list()).toBeNull();
  });

  it('closes when an undo takes back part of the filter and leaves the "/"', () => {
    const { view } = opened;
    act(() => view.dispatch({ annotations: isolateHistory.of('full') }));
    type(view, 'b');
    expect(rows()).toEqual(['Table']);
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe('Above\n\n/ta\n\nBelow');
    expect(list()).toBeNull();
  });

  it('stays open, on its own line, through a change elsewhere', () => {
    act(() => opened.view.dispatch({ changes: { from: 0, insert: 'One more line\n' } }));
    act(() => opened.view.dispatch({ changes: { from: opened.view.state.doc.length, insert: ' and more' } }));
    expect(rows()).toEqual(['Checklist', 'Table']);
    expect(choose(opened.view, opened.editor, 'Table')).toBe('One more line\nAbove\n\n| ‸ |  |\n| --- | --- |\n\nBelow and more');
  });

  it('closes when the text loses the focus', async () => {
    act(() => opened.view.focus());
    expect(list()).toBeInTheDocument();
    vi.useFakeTimers();
    act(() => opened.view.contentDOM.blur());
    act(() => { vi.advanceTimersByTime(50); });
    vi.useRealTimers();
    expect(list()).toBeNull();
  });
});

it('exempts the popup from the desktop window\'s drag region and draws it in the editor', () => {
  const { view } = open('');
  type(view, '/');
  const popup = view.dom.querySelector<HTMLElement>('.cm-block-menu');
  if (!popup) throw new Error('No popup');
  expect(within(popup).getAllByRole('option')).toHaveLength(NAMES.length);
  const css = Array.from(document.querySelectorAll('style'), style => style.textContent).join('\n')
    + Array.from(document.adoptedStyleSheets ?? [], sheet => Array.from(sheet.cssRules, rule => rule.cssText).join('\n')).join('\n');
  expect(css).toMatch(/\.cm-block-menu \{[^}]*-webkit-app-region: no-drag/);
});

describe('on a line that waits for a pasted image', () => {
  /* Opens the editor with the page's image paste and one upload the test answers. */
  function openWithPaste() {
    let answer: (result: PageImageUploadResult) => void = () => {};
    const upload = () => new Promise<PageImageUploadResult>((resolve) => { answer = resolve; });
    const handle = createRef<MarkdownEditorHandle>();
    render(<LivePreviewEditor ref={handle} initialText={'Above\n\n\n\nBelow'} separator={'\n'} docKey="pg_1" onChange={vi.fn()}
      onSave={vi.fn()} ariaLabel="Markdown" extensions={[pageImagePaste({
        upload, phrases: action => editorImagePhrases('page', action), pastes: new PendingPastes(), closedText: () => {},
      })]} />);
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view || !handle.current) throw new Error('No editor view is mounted.');
    act(() => view.dispatch({ selection: { anchor: 'Above\n\n'.length } }));
    const paste = () => act(() => {
      const file = new File([new Uint8Array(8)], 'x.png', { type: 'image/png' });
      fireEvent.paste(view.contentDOM, { clipboardData: {
        files: [file], types: ['Files'], getData: () => '',
        items: [{ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} }],
      } });
    });
    const store = () => act(async () => {
      answer({ ok: true, link: '../images/a.png' });
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    return { view, editor: handle.current, paste, store };
  }

  it('types a plain "/" while the image uploads', async () => {
    const { view, editor, paste, store } = openWithPaste();
    paste();
    expect(screen.getByRole('status')).toHaveTextContent('Saving image');
    type(view, '/code');
    expect(list()).toBeNull();
    await store();
    expect(editor.getText()).toBe('Above\n\n![x](../images/a.png)/code\n\nBelow');
  });

  it('closes the open menu, so Enter breaks the line and writes no fence the link would join', () => {
    const { view, editor, paste } = openWithPaste();
    type(view, '/code');
    expect(rows()).toEqual(['Code block']);
    paste();
    expect(list()).toBeNull();
    press(view, 'Enter');
    expect(editor.getText()).toBe('Above\n\n/code\n\n\nBelow');
  });
});
