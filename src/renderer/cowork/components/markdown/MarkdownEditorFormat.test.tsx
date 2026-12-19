import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';

import MarkdownEditor, { type MarkdownEditorHandle, type MarkdownEditorProps } from './MarkdownEditor';

/* The editor's format toolbar, keys and paste, on the shared component
   mounted alone, with no Library page around it. */

const LABEL = 'Markdown';
/* CodeMirror reads Mod as Cmd on macOS and as Ctrl elsewhere, from the platform it runs on. */
const MAC = /Mac/.test(navigator.platform);
const NAMES = ['Heading', 'Bold', 'Italic', 'Quote', 'Code', 'Link', 'Bulleted list', 'Numbered list', 'Task list'];

function renderEditor(given: Partial<MarkdownEditorProps> = {}) {
  const handle = createRef<MarkdownEditorHandle>();
  const props: MarkdownEditorProps = {
    initialText: '', separator: '\n', docKey: 'pg_1', onChange: vi.fn(), onSave: vi.fn(), ariaLabel: LABEL, ...given,
  };
  const result = render(<MarkdownEditor ref={handle} {...props} />);
  const text = () => {
    if (!handle.current) throw new Error('The editor has no handle.');
    return handle.current.getText();
  };
  return { ...result, text };
}

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

function content(): HTMLElement {
  return screen.getByRole('textbox', { name: LABEL });
}

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses, so these tests never
   move the real focus: the editor's focus() is a spy that records the hand
   back. */
let focusEditor: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  focusEditor = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
});

function select(from: number, to: number) {
  editorView().dispatch({ selection: { anchor: from, head: to } });
}

function selectedText(): string {
  const { from, to } = editorView().state.selection.main;
  return editorView().state.sliceDoc(from, to);
}

function pressKey(init: KeyboardEventInit, target: Element = content()): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, view: window, ...init });
  target.dispatchEvent(event);
  return event;
}

/* Cmd with the letter on macOS, Ctrl elsewhere. */
function pressMod(letter: string): KeyboardEvent {
  return pressKey({ key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), ctrlKey: !MAC, metaKey: MAC });
}

function toolbar(): HTMLElement {
  return screen.getByRole('toolbar', { name: 'Format' });
}

function button(name: string): HTMLElement {
  return within(toolbar()).getByRole('button', { name });
}

/* A press on a toolbar button as the browser sends it: mousedown, then click. */
function press(name: string): MouseEvent {
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  button(name).dispatchEvent(down);
  fireEvent.click(button(name));
  return down;
}

function paste(data: Record<string, string>) {
  fireEvent.paste(content(), {
    clipboardData: { types: Object.keys(data), getData: (type: string) => data[type] ?? '' },
  });
}

afterEach(() => {
  document.title = '';
  vi.restoreAllMocks();
});

describe('The Markdown editor\'s format toolbar', () => {
  it('shows nine buttons in order, as one Tab stop the arrow keys move through', () => {
    renderEditor({ initialText: 'Text' });
    const buttons = within(toolbar()).getAllByRole('button');
    expect(buttons.map(element => element.getAttribute('aria-label'))).toEqual(NAMES);
    expect(buttons.filter(element => element.tabIndex === 0)).toHaveLength(1);
    expect(buttons[0].tabIndex).toBe(0);
    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons[1].tabIndex).toBe(0);
    expect(buttons[0].tabIndex).toBe(-1);
    fireEvent.keyDown(buttons[1], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(buttons[8]);
    fireEvent.keyDown(buttons[8], { key: 'Home' });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('sits inside the editor\'s border, above the source', () => {
    renderEditor({ initialText: 'Text' });
    const editor = document.querySelector('.cm-editor');
    expect(editor?.contains(toolbar())).toBe(true);
    expect(toolbar().compareDocumentPosition(content()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names each key in its button', () => {
    renderEditor();
    expect(button('Bold').getAttribute('aria-keyshortcuts')).toBe(MAC ? 'Meta+B' : 'Control+B');
    expect(button('Link').getAttribute('aria-keyshortcuts')).toBe(MAC ? 'Meta+K' : 'Control+K');
    expect(button('Heading').hasAttribute('aria-keyshortcuts')).toBe(false);
  });

  it('bolds the selection on a click, keeps it selected and the focus in the text, and one undo reverts it', () => {
    const { text } = renderEditor({ initialText: 'The fixture resets the clock before each run.' });
    select(12, 28);
    const down = press('Bold');
    expect(down.defaultPrevented).toBe(true);
    expect(text()).toBe('The fixture **resets the clock** before each run.');
    expect(selectedText()).toBe('resets the clock');
    /* The mousedown kept the focus where it was, and the click gave it back to the editor. */
    expect(focusEditor).toHaveBeenCalled();
    press('Bold');
    expect(text()).toBe('The fixture resets the clock before each run.');
    pressMod('z');
    expect(text()).toBe('The fixture **resets the clock** before each run.');
  });

  it('runs Italic, Code and Link from their keys', () => {
    const { text } = renderEditor({ initialText: 'resets the clock' });
    select(0, 16);
    expect(pressMod('i').defaultPrevented).toBe(true);
    expect(text()).toBe('_resets the clock_');
    pressMod('z');
    pressMod('e');
    expect(text()).toBe('`resets the clock`');
    pressMod('z');
    select(0, 16);
    pressMod('k');
    expect(text()).toBe('[resets the clock](url)');
    expect(selectedText()).toBe('url');
    select(0, 0);
    pressMod('b');
    expect(text()).toBe('****[resets the clock](url)');
  });

  it('puts list marks on the selected lines from the toolbar', () => {
    const { text } = renderEditor({ initialText: 'one\r\ntwo', separator: '\r\n' });
    select(0, 7);
    press('Numbered list');
    expect(text()).toBe('1. one\r\n2. two');
    press('Task list');
    expect(text()).toBe('- [ ] one\r\n- [ ] two');
  });

  it('continues a list on Enter and nests an item on Tab', () => {
    const { text } = renderEditor({ initialText: '1. Run the login test' });
    select(21, 21);
    pressKey({ key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(text()).toBe('1. Run the login test\n2. ');
    press('Bulleted list');
    pressKey({ key: 'Tab', code: 'Tab', keyCode: 9 });
    expect(text()).toBe('1. Run the login test\n   - ');
    pressKey({ key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
    expect(text()).toBe('1. Run the login test\n- ');
  });

  it('types h, n and ] as letters', () => {
    renderEditor({ initialText: '' });
    select(0, 0);
    for (const key of ['h', 'n', ']']) expect(pressKey({ key }).defaultPrevented).toBe(false);
  });
});

describe('A read-only Markdown editor', () => {
  it('shows no toolbar, and its format keys leave the text as it is', () => {
    const { text } = renderEditor({ initialText: 'Fixed text', readOnly: true });
    expect(screen.queryByRole('toolbar')).toBeNull();
    select(0, 5);
    pressMod('b');
    expect(text()).toBe('Fixed text');
  });
});

describe('Pasting into the Markdown editor', () => {
  it('turns a web page\'s formatting into Markdown with the file\'s own line break', () => {
    const { text } = renderEditor({ initialText: 'Start\r\n', separator: '\r\n' });
    /* A position counts the CRLF as one. */
    select(6, 6);
    paste({
      'text/plain': 'A bold word\nFirst\nNested',
      'text/html': '<p>A <b>bold</b> <a href="https://docs.mindsdb.com">word</a></p><ul><li>First<ul><li>Nested</li></ul></li></ul>',
    });
    expect(text()).toBe('Start\r\nA **bold** [word](https://docs.mindsdb.com)\r\n\r\n- First\r\n  - Nested');
  });

  it('runs nothing and loads no image from pasted HTML', () => {
    const { text } = renderEditor({ initialText: '' });
    select(0, 0);
    paste({
      'text/plain': 'Hi there',
      'text/html': '<p>Hi <b>there</b> <img src=x onerror="document.title=\'ran\'"></p><script>document.title=\'ran\'</script>',
    });
    expect(text()).toBe('Hi **there**');
    expect(document.title).not.toBe('ran');
    expect(document.querySelector('img, script')).toBeNull();
  });

  it('pastes plain text, and HTML with no formatting, as the plain text', () => {
    const { text } = renderEditor({ initialText: '' });
    select(0, 0);
    paste({ 'text/plain': 'one\ntwo\nthree', 'text/html': '<p>one</p><p>two</p><p>three</p>' });
    expect(text()).toBe('one\ntwo\nthree');
  });

  it('pastes as plain text inside a code block and an inline code span', () => {
    const html = { 'text/plain': 'const a = 1;', 'text/html': '<pre>const a = 1;</pre>' };
    const { text } = renderEditor({ initialText: '```\n\n```\nRun `x` now.' });
    select(4, 4);
    paste(html);
    expect(text()).toBe('```\nconst a = 1;\n```\nRun `x` now.');
    const x = text().indexOf('`x`') + 1;
    select(x, x + 1);
    paste({ 'text/plain': 'the docs', 'text/html': '<a href="https://docs.mindsdb.com">the docs</a>' });
    expect(text()).toBe('```\nconst a = 1;\n```\nRun `the docs` now.');
    const word = text().indexOf('docs');
    select(word, word + 4);
    paste({ 'text/plain': 'https://docs.mindsdb.com' });
    expect(text()).toBe('```\nconst a = 1;\n```\nRun `the https://docs.mindsdb.com` now.');
  });

  it('pastes a copied address as typed when the clipboard also holds its link', () => {
    const { text } = renderEditor({ initialText: 'See ' });
    const link = { 'text/plain': 'https://docs.mindsdb.com', 'text/html': '<a href="https://docs.mindsdb.com">https://docs.mindsdb.com</a>' };
    select(4, 4);
    paste(link);
    expect(text()).toBe('See https://docs.mindsdb.com');
    select(4, text().length);
    paste(link);
    expect(text()).toBe('See https://docs.mindsdb.com');
  });

  it('pastes a copy from a code editor as its plain text', () => {
    const { text } = renderEditor({ initialText: '' });
    select(0, 0);
    paste({
      'text/plain': 'const a = 1;', 'text/html': '<div><b>const</b> a = 1;</div>', 'vscode-editor-data': '{}',
    });
    expect(text()).toBe('const a = 1;');
  });
});
