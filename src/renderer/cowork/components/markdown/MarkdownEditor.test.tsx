import { createRef, useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  cursorLineEnd, deleteCharBackward, deleteCharForward, deleteToLineEnd, transposeChars, undo, undoDepth,
} from '@codemirror/commands';
import { ensureSyntaxTree, language } from '@codemirror/language';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { Parser, TreeFragment } from '@lezer/common';

import { DEFAULT_CUSTOM_THEME, deriveCustomColors } from '../../../lib/customTheme';
import { markdownHeadings } from '../../factory/library/markdownHeadings';
import MarkdownEditor, { type MarkdownEditorHandle, type MarkdownEditorProps } from './MarkdownEditor';
import { normalizeLineBreaks, splitFileText, type LineSeparator } from './markdownEditorText';

const LABEL = 'Markdown';
/* CodeMirror reads Mod as Cmd on macOS and as Ctrl elsewhere, from the platform it runs on. */
const MAC = /Mac/.test(navigator.platform);

function renderEditor(given: Partial<MarkdownEditorProps> = {}) {
  const handle = createRef<MarkdownEditorHandle>();
  const props: MarkdownEditorProps = {
    initialText: '', separator: '\n', docKey: 'pg_1', onChange: vi.fn(), onSave: vi.fn(), ariaLabel: LABEL, ...given,
  };
  const result = render(<MarkdownEditor ref={handle} {...props} />);
  const rerenderWith = (changed: Partial<MarkdownEditorProps>) =>
    result.rerender(<MarkdownEditor ref={handle} {...props} {...changed} />);
  const editor = (): MarkdownEditorHandle => {
    if (!handle.current) throw new Error('The editor has no handle.');
    return handle.current;
  };
  return { ...result, props, rerenderWith, editor };
}

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

function content(name = LABEL): HTMLElement {
  return screen.getByRole('textbox', { name });
}

/* A keydown on the text as a browser builds one, with the fields CodeMirror reads. */
function pressKey(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, view: window, ...init });
  content().dispatchEvent(event);
  return event;
}

function pressSave(): KeyboardEvent {
  return pressKey({ key: 's', code: 'KeyS', keyCode: 83, ctrlKey: !MAC, metaKey: MAC });
}

function pressUndo(): KeyboardEvent {
  return pressKey({ key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: !MAC, metaKey: MAC });
}

function pressEnter(): KeyboardEvent {
  return pressKey({ key: 'Enter', code: 'Enter', keyCode: 13 });
}

/* A paste as CodeMirror reads it: the clipboard's plain text. */
function paste(text: string) {
  fireEvent.paste(content(), {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') },
  });
}

/* A drag of [from, to) inside an editor whose separator is a line feed,
   dropped at `at`, as CodeMirror's drop handler applies it: the dragged text
   passes the clipboard input filter, and one transaction deletes it and
   inserts it at the drop. */
function dragMove(view: EditorView, from: number, to: number, at: number) {
  const text = normalizeLineBreaks(view.state.sliceDoc(from, to), '\n');
  const changes = view.state.changes([{ from, to }, { from: at, insert: text }]);
  view.dispatch({
    changes, selection: { anchor: changes.mapPos(at, -1), head: changes.mapPos(at, 1) }, userEvent: 'move.drop',
  });
}

/* A cut as CodeMirror's cut handler applies it: the selection, or with none
   the caret's whole line and its line break. */
function cut(view: EditorView) {
  const { state } = view;
  const ranges = state.selection.ranges.filter(range => !range.empty).map(({ from, to }) => ({ from, to }));
  if (ranges.length === 0) {
    const line = state.doc.lineAt(state.selection.main.head);
    ranges.push({ from: line.from, to: Math.min(state.doc.length, line.to + 1) });
  }
  view.dispatch({ changes: ranges, scrollIntoView: true, userEvent: 'delete.cut' });
}

/* Typed text as CodeMirror's DOM input applies it at the selection: each input
   handler may take the insert over, and the plain insert runs when none does. */
function typeText(text: string) {
  const view = editorView();
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true });
  if (!view.state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, insert))) {
    view.dispatch(insert());
  }
}

/* A key spec in one form: its modifiers in a fixed order, then the key, with
   an upper-case letter read as Shift and the letter. `mod` is what Mod means. */
function canonicalKey(spec: string, mod: 'Ctrl' | 'Meta'): string {
  const parts = spec.split(/-(?!$)/);
  let name = parts.pop() ?? '';
  const mods = new Set<string>();
  for (const part of parts) {
    if (/^(cmd|meta|m)$/i.test(part)) mods.add('Meta');
    else if (/^a(lt)?$/i.test(part)) mods.add('Alt');
    else if (/^(c|ctrl|control)$/i.test(part)) mods.add('Ctrl');
    else if (/^s(hift)?$/i.test(part)) mods.add('Shift');
    else if (/^mod$/i.test(part)) mods.add(mod);
  }
  if (name.length === 1 && name !== name.toLowerCase()) {
    mods.add('Shift');
    name = name.toLowerCase();
  }
  return [...['Alt', 'Ctrl', 'Meta', 'Shift'].filter(modifier => mods.has(modifier)), name].join('-');
}

/* Every key the view's keymaps bind, on every platform, with Mod read both ways. */
function boundKeys(view: EditorView): string[] {
  const keys = new Set<string>();
  for (const binding of view.state.facet(keymap).flat()) {
    for (const spec of [binding.key, binding.mac, binding.win, binding.linux]) {
      if (!spec) continue;
      for (const mod of ['Ctrl', 'Meta'] as const) {
        keys.add(canonicalKey(spec, mod));
        if (binding.shift) keys.add(canonicalKey(`Shift-${spec}`, mod));
      }
    }
  }
  return [...keys];
}

describe('MarkdownEditor keeps the file text', () => {
  it.each<[string, string, LineSeparator, number]>([
    ['LF', '# Title\n\nOne line.\n', '\n', 4],
    ['CRLF', '# Title\r\n\r\nOne line.\r\n', '\r\n', 4],
  ])('reads a %s page back exactly, before and after an edit', (_name, text, separator, lines) => {
    const { editor } = renderEditor({ initialText: text, separator });
    expect(editorView().state.doc.lines).toBe(lines);
    expect(editor().getText()).toBe(text);
    editorView().dispatch({ changes: { from: 2, to: 7, insert: 'Heading' } });
    expect(editor().getText()).toBe(text.replace('Title', 'Heading'));
  });

  it('keeps a stray line feed inside a CRLF line, drawn as a placeholder', () => {
    const text = '# Notes\r\nfirst\nsecond\r\n';
    const { editor } = renderEditor({ initialText: text, separator: '\r\n' });
    expect(editorView().state.doc.lines).toBe(3);
    expect(content().querySelectorAll('.cm-specialChar')).toHaveLength(1);
    expect(editor().getText()).toBe(text);
  });

  it('reports each change with the whole text, joined with the separator', () => {
    const onChange = vi.fn();
    renderEditor({ initialText: 'a\r\nb', separator: '\r\n', onChange });
    editorView().dispatch({ changes: { from: 1, insert: '!' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('a!\r\nb');
  });

  it('replaces the whole text in one change that one undo reverts, keeping its line breaks', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'a\r\nb', separator: '\r\n', onChange });
    const view = editorView();
    view.dispatch({ changes: { from: view.state.doc.length, insert: '!' }, userEvent: 'input.type' });
    /* A merged page: the lone line feed after y comes from the file, and a
       merge keeps it, so the editor does too. */
    editor().replaceText('x\r\ny\nz\r\n');
    expect(editor().getText()).toBe('x\r\ny\nz\r\n');
    expect(view.state.doc.lines).toBe(3);
    expect(onChange).toHaveBeenLastCalledWith('x\r\ny\nz\r\n');
    /* The typing just before stays its own undo step. */
    undo(view);
    expect(editor().getText()).toBe('a\r\nb!');
    undo(view);
    expect(editor().getText()).toBe('a\r\nb');
  });

  it('starts a new undo history when it replaces the text with resetHistory, so undo keeps the new text', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'draft\n', onChange });
    const view = editorView();
    view.dispatch({ changes: { from: 5, insert: ' typed' }, userEvent: 'input.type' });
    editor().replaceText('merged\n', { resetHistory: true });
    expect(onChange).toHaveBeenLastCalledWith('merged\n');
    expect(undoDepth(view.state)).toBe(0);
    expect(undo(view)).toBe(false);
    pressUndo();
    expect(editor().getText()).toBe('merged\n');
    /* The new history records what comes after. */
    view.dispatch({ changes: { from: 6, insert: '!' }, userEvent: 'input.type' });
    pressUndo();
    expect(editor().getText()).toBe('merged\n');
    expect(onChange).toHaveBeenLastCalledWith('merged\n');
  });

  it('keeps its scroll place when it replaces the whole text', () => {
    /* jsdom lays nothing out, so the view never scrolls here. A full
       replacement maps the view's scroll anchor to the first line, and the
       snapshot taken before it is what keeps the view where it was, so the
       test checks that the change carries that snapshot. */
    const { editor } = renderEditor({ initialText: 'a\nb\nc' });
    const view = editorView();
    const snapshot = vi.spyOn(view, 'scrollSnapshot');
    const dispatch = vi.spyOn(view, 'dispatch');
    editor().replaceText('a\nB\nc');
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toMatchObject({ effects: snapshot.mock.results[0].value });
    expect(editor().getText()).toBe('a\nB\nc');
  });

  it('opens on a text replaced after its handle exists and before its view does', () => {
    /* The handle is set in the layout phase, and the view is built after
       it, as when a merge's reads resolve while the editor mounts. */
    const handle = createRef<MarkdownEditorHandle>();
    function MergesAsItMounts() {
      useLayoutEffect(() => { handle.current?.replaceText('merged\n'); }, []);
      return <MarkdownEditor ref={handle} initialText={'draft\n'} separator={'\n'} docKey="pg_1" onChange={vi.fn()}
        onSave={vi.fn()} ariaLabel={LABEL} />;
    }
    render(<MergesAsItMounts />);
    expect(editorView().state.sliceDoc()).toBe('merged\n');
    expect(handle.current?.getText()).toBe('merged\n');
  });

  it('swaps a lone surrogate for U+FFFD in its opening text and in a replaced text', () => {
    const { editor } = renderEditor({ initialText: 'a\ud83db \ud83d\ude00' });
    expect(editor().getText()).toBe('a\uFFFDb \ud83d\ude00');
    editor().replaceText('x\ude00y\ud83d');
    expect(editor().getText()).toBe('x\uFFFDy\uFFFD');
  });

  it('opens on a replaced text with its lone surrogate swapped, before its view exists', () => {
    const handle = createRef<MarkdownEditorHandle>();
    function MergesAsItMounts() {
      useLayoutEffect(() => { handle.current?.replaceText('merged \ud83d\n'); }, []);
      return <MarkdownEditor ref={handle} initialText={'draft\n'} separator={'\n'} docKey="pg_1" onChange={vi.fn()}
        onSave={vi.fn()} ariaLabel={LABEL} />;
    }
    render(<MergesAsItMounts />);
    expect(editorView().state.sliceDoc()).toBe('merged \uFFFD\n');
  });

  it('swaps a pasted lone surrogate for U+FFFD, and reports the swapped text', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'Notes: ', onChange });
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    paste('\ud83d');
    expect(editor().getText()).toBe('Notes: \uFFFD');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('Notes: \uFFFD');
    expect(view.state.selection.main.head).toBe('Notes: \uFFFD'.length);
    /* One undo takes the paste and its repair back together. */
    undo(view);
    expect(editor().getText()).toBe('Notes: ');
  });

  it('swaps a typed or dropped lone surrogate, and one an edit leaves beside its other half', () => {
    const { editor } = renderEditor({ initialText: 'a \ud83d\ude00 b' });
    const view = editorView();
    view.dispatch({ selection: { anchor: 1 } });
    typeText('\ude00');
    expect(editor().getText()).toBe('a\uFFFD \ud83d\ude00 b');
    view.dispatch({ changes: { from: 0, insert: '\ud83d' }, userEvent: 'input.drop' });
    expect(editor().getText()).toBe('\uFFFDa\uFFFD \ud83d\ude00 b');
    /* A deletion that splits the pair leaves its first half alone. */
    view.dispatch({ changes: { from: 5, to: 6 }, userEvent: 'delete.selection' });
    expect(editor().getText()).toBe('\uFFFDa\uFFFD \uFFFD b');
  });

  it('leaves a whole pair beside an edit as it is, as when typing changes only its second half', () => {
    const { editor } = renderEditor({ initialText: '\ud83d\ude00' });
    const view = editorView();
    view.dispatch({ changes: { from: 2, insert: 'x' }, userEvent: 'input.type' });
    view.dispatch({ changes: { from: 0, insert: 'y' }, userEvent: 'input.type' });
    expect(editor().getText()).toBe('y\ud83d\ude00x');
    /* The browser's text diff can replace only the second half of U+1F600 to make U+1F603. */
    view.dispatch({ changes: { from: 2, to: 3, insert: '\ude03' }, userEvent: 'input.type' });
    expect(editor().getText()).toBe('y\ud83d\ude03x');
  });

  it('returns the opening text before an edit, and the last text after it closes', () => {
    const { editor, unmount } = renderEditor({ initialText: 'a\r\nb', separator: '\r\n' });
    /* A cleanup that saves on leave reads through a handle it captured. */
    const captured = editor();
    expect(captured.getText()).toBe('a\r\nb');
    editorView().dispatch({ changes: { from: 1, insert: '!' } });
    unmount();
    expect(document.querySelector('.cm-editor')).toBeNull();
    expect(captured.getText()).toBe('a!\r\nb');
  });

  it("turns pasted line feeds into the page's own CRLF", () => {
    const { editor } = renderEditor({ initialText: 'a\r\nb', separator: '\r\n' });
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    paste('x\ny\nz');
    expect(editor().getText()).toBe('a\r\nbx\r\ny\r\nz');
    expect(view.state.doc.lines).toBe(4);
  });

  it('links selected words to a pasted URL, and pastes it as typed with nothing selected', () => {
    const { editor } = renderEditor({ initialText: 'See the docs.' });
    editorView().dispatch({ selection: { anchor: 8, head: 12 } });
    paste('https://example.com/docs');
    expect(editor().getText()).toBe('See the [docs](https://example.com/docs).');
    editorView().dispatch({ selection: { anchor: editorView().state.doc.length } });
    paste('https://example.com');
    expect(editor().getText()).toBe('See the [docs](https://example.com/docs).https://example.com');
  });

  it('starts the next number on Enter after a numbered item, and renumbers nothing after it', () => {
    const { editor } = renderEditor({ initialText: '1. a\r\n2. b', separator: '\r\n' });
    editorView().dispatch({ selection: { anchor: 4 } });
    const event = pressKey({ key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(event.defaultPrevented).toBe(true);
    expect(editor().getText()).toBe('1. a\r\n2. \r\n2. b');
  });

  it.each<[string, string, LineSeparator, number, string]>([
    ['keeps a stray CR on a blank line and adds no space', 'Intro\n\r\nBody\n', '\n', 7, 'Intro\n\r\n\nBody\n'],
    ['keeps the stray CR just after the caret', 'One\r\nTwo', '\n', 3, 'One\n\r\nTwo'],
    ['adds one line break between brackets', 'Call run() now.', '\n', 9, 'Call run(\n) now.'],
    ['adds no space after an inner U+FEFF', 'Intro\n﻿# Part two', '\n', 7, 'Intro\n﻿\n# Part two'],
    ['keeps the spaces after the caret', 'a  b', '\n', 1, 'a\n  b'],
    ['starts the new line with the tabs and spaces before the caret', '\t  a\r\nb', '\r\n', 4, '\t  a\r\n\t  \r\nb'],
    ['continues a list item at its indent', '\t  - a\r\nb', '\r\n', 6, '\t  - a\r\n\t  - \r\nb'],
    ['copies no indent past the caret', '    x', '\n', 2, '  \n    x'],
    ['clears a line that holds only spaces and tabs, and starts the new line empty', '- a\r\n \t \r\nb', '\r\n', 7,
      '- a\r\n\r\n\r\nb'],
    ['clears a line of only whitespace wherever the caret sits in it', 'a\n    \nb', '\n', 4, 'a\n\n\nb'],
  ])('on Enter, %s', (_name, initialText, separator, caret, expected) => {
    const { editor } = renderEditor({ initialText, separator });
    editorView().dispatch({ selection: { anchor: caret } });
    const event = pressEnter();
    expect(event.defaultPrevented).toBe(true);
    expect(editor().getText()).toBe(expected);
  });

  it('leaves no trailing whitespace when Enter follows Enter after an indented line', () => {
    const { editor } = renderEditor({ initialText: '  a\nb\n' });
    const view = editorView();
    view.dispatch({ selection: { anchor: 3 } });
    pressEnter();
    expect(editor().getText()).toBe('  a\n  \nb\n');
    pressEnter();
    pressEnter();
    expect(editor().getText()).toBe('  a\n\n\n\nb\n');
    expect(view.state.selection.main.head).toBe('  a\n\n\n'.length);
  });

  it('adds the same line break on Shift-Enter, and replaces only the selection', () => {
    const { editor } = renderEditor({ initialText: '  ab (cd) ef' });
    editorView().dispatch({ selection: { anchor: 6, head: 8 } });
    pressKey({ key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true });
    expect(editor().getText()).toBe('  ab (\n  ) ef');
    expect(editorView().state.selection.main.head).toBe(9);
  });

  it.each<[string, string, string]>([
    ['one of two leading tabs', '\t\t- b', '\t- b'],
    ['one indent unit of four spaces', '    - b', '  - b'],
    ['the one space there is', ' - b', '- b'],
    ['nothing before a stray CR or a no-break space', '\r- b\n c', '\r- b\n c'],
  ])('on Shift-Tab, removes %s and nothing else', (_name, initialText, expected) => {
    const { editor } = renderEditor({ initialText });
    const view = editorView();
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    pressKey({ key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
    expect(editor().getText()).toBe(expected);
  });

  it('gives a line back on Tab and then Shift-Tab', () => {
    const { editor } = renderEditor({ initialText: '- a\r\n- b', separator: '\r\n' });
    editorView().dispatch({ selection: { anchor: 7 } });
    pressKey({ key: 'Tab', code: 'Tab', keyCode: 9 });
    expect(editor().getText()).toBe('- a\r\n  - b');
    pressKey({ key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true });
    expect(editor().getText()).toBe('- a\r\n- b');
    expect(editorView().state.selection.main.head).toBe(7);
  });

  it.each<[string, string, string]>([
    ['the > that ends an opening tag', '<div', '>'],
    ['the / that starts a closing tag', '<div>x<', '/'],
  ])('closes no HTML tag when the user types %s', (_name, initialText, typed) => {
    const { editor } = renderEditor({ initialText });
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    typeText(typed);
    expect(editor().getText()).toBe(initialText + typed);
  });

  it('opens a new initialText only when docKey changes, with a new undo history', () => {
    const { editor, rerenderWith } = renderEditor({ initialText: 'First page', docKey: 'pg_1' });
    editorView().dispatch({ changes: { from: 10, insert: ', edited' } });
    rerenderWith({ initialText: 'First page, read again' });
    expect(editor().getText()).toBe('First page, edited');
    rerenderWith({ initialText: 'Second page\r\nLine two', separator: '\r\n', docKey: 'pg_2' });
    expect(editor().getText()).toBe('Second page\r\nLine two');
    expect(editorView().state.doc.lines).toBe(2);
    expect(undoDepth(editorView().state)).toBe(0);
  });
});

describe('MarkdownEditor opens at initialLine', () => {
  const PAGE = '# Findings\r\n\r\nFinding 1.\r\n\r\nFinding 2.\r\n';

  /* happy-dom lays nothing out, so the view never scrolls here. The test
     checks that the view takes the scroll request that puts the line at its
     top, which the view carries out once it measures. */
  function openAt(initialLine: number | undefined, phrases?: Record<string, string>) {
    const scrollIntoView = vi.spyOn(EditorView, 'scrollIntoView');
    const dispatch = vi.spyOn(EditorView.prototype, 'dispatch');
    /* A reset view starts over from its state, without the scroll it had yet to carry out. */
    const setState = vi.spyOn(EditorView.prototype, 'setState');
    const result = renderEditor({ initialText: PAGE, separator: '\r\n', initialLine, focusOnOpen: true, phrases });
    const scrolls = [...scrollIntoView.mock.calls];
    const requests = scrollIntoView.mock.results.map(({ value }) => value);
    const dispatched = dispatch.mock.calls.flat().flatMap(spec => [(spec as TransactionSpec).effects ?? []].flat());
    const resets = setState.mock.calls.length;
    scrollIntoView.mockRestore();
    dispatch.mockRestore();
    setState.mockRestore();
    return { ...result, scrolls, scrolled: requests.filter(effect => dispatched.includes(effect)), resets };
  }

  it('puts the caret at the line\'s start and scrolls the line to the top', () => {
    const { scrolls, scrolled, resets } = openAt(5);
    const view = editorView();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(view.hasFocus).toBe(true);
    expect(scrolls).toEqual([[view.state.doc.line(5).from, { y: 'start' }]]);
    expect(scrolled).toHaveLength(1);
    expect(resets).toBe(0);
  });

  /* CodeMirror resets a view whose phrases change, as a page in another
     language would have them. */
  it('keeps its scroll to the line when it opens with phrases', () => {
    const { scrolled, resets } = openAt(5, { 'Control character': '制御文字', 'carriage return': '復帰' });
    const view = editorView();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(view.state.phrase('carriage return')).toBe('復帰');
    expect(scrolled).toHaveLength(1);
    expect(resets).toBe(0);
  });

  it.each<[string, number, number]>([
    ['past the last line opens at the last', 99, 6],
    ['before the first line opens at the first', 0, 1],
    ['with a fraction opens at its whole line', 3.7, 3],
  ])('a line %s', (_name, initialLine, line) => {
    const { scrolls } = openAt(initialLine);
    const view = editorView();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(line).from);
    expect(scrolls).toEqual([[view.state.doc.line(line).from, { y: 'start' }]]);
  });

  it('opens at the start, with no scroll, without one', () => {
    const { scrolls } = openAt(undefined);
    expect(editorView().state.selection.main.head).toBe(0);
    expect(scrolls).toEqual([]);
  });

  it('reads the line again only when docKey changes', () => {
    /* Without focus: happy-dom reports a selection change in the middle of
       the view's update, which a browser does after it. */
    const { rerenderWith } = renderEditor({ initialText: PAGE, separator: '\r\n', initialLine: 3 });
    const view = editorView();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from);
    view.dispatch({ selection: { anchor: 1 } });
    rerenderWith({ initialLine: 5 });
    expect(editorView().state.selection.main.head).toBe(1);
    rerenderWith({ initialLine: 5, docKey: 'pg_2' });
    expect(editorView().state.selection.main.head).toBe(editorView().state.doc.line(5).from);
  });
});

describe('MarkdownEditor reveals a line and reports its reading band', () => {
  const PAGE = '# Findings\n\nFinding 1.\n\n## Detail\n\nFinding 2.\n';

  /* Waits for the next frame. happy-dom runs a frame's callbacks in the
     order they were asked for, so a report the editor asked for first runs
     before this one resolves. */
  const nextFrame = () => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });

  it('puts the caret at a line\'s start, scrolls the line to the top and focuses the editor', () => {
    const { editor } = renderEditor({ initialText: PAGE });
    const view = editorView();
    expect(view.hasFocus).toBe(false);
    /* happy-dom lays nothing out, so the test checks the scroll request, as
       the initialLine tests do. */
    const scrollIntoView = vi.spyOn(EditorView, 'scrollIntoView');
    editor().revealLine(5);
    const calls = [...scrollIntoView.mock.calls];
    scrollIntoView.mockRestore();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(calls).toEqual([[view.state.doc.line(5).from, { y: 'start' }]]);
    expect(view.hasFocus).toBe(true);
  });

  it('reports its reading band once the document opens, and once a frame after scrolls', async () => {
    const onReadingBand = vi.fn();
    renderEditor({ initialText: PAGE, onReadingBand });
    /* The report waits for the frame in which the view has laid out. */
    expect(onReadingBand).not.toHaveBeenCalled();
    await nextFrame();
    /* happy-dom lays nothing out, so the band sits on the first line. */
    expect(onReadingBand).toHaveBeenCalledTimes(1);
    expect(onReadingBand).toHaveBeenCalledWith({ top: 1, end: 1 });
    await nextFrame();
    const reported = onReadingBand.mock.calls.length;
    const scroller = editorView().scrollDOM;
    fireEvent.scroll(scroller);
    fireEvent.scroll(scroller);
    fireEvent.scroll(scroller);
    expect(onReadingBand).toHaveBeenCalledTimes(reported);
    await nextFrame();
    expect(onReadingBand).toHaveBeenCalledTimes(reported + 1);
  });

  it('reports to the newest callback with the same view, and stops once it closes', async () => {
    const first = vi.fn();
    const { rerenderWith, unmount } = renderEditor({ initialText: PAGE, onReadingBand: first });
    const dom = document.querySelector('.cm-editor');
    await nextFrame();
    const newest = vi.fn();
    rerenderWith({ onReadingBand: newest });
    expect(document.querySelector('.cm-editor')).toBe(dom);
    const reported = first.mock.calls.length;
    fireEvent.scroll(editorView().scrollDOM);
    await nextFrame();
    expect(newest).toHaveBeenCalledWith({ top: 1, end: 1 });
    expect(first).toHaveBeenCalledTimes(reported);
    const scroller = editorView().scrollDOM;
    fireEvent.scroll(scroller);
    unmount();
    fireEvent.scroll(scroller);
    await nextFrame();
    expect(newest).toHaveBeenCalledTimes(1);
  });
});

describe('MarkdownEditor keeps a CRLF pair whole in a file that breaks lines with LF', () => {
  /* Two line feeds and one CRLF, so the editor splits on \n and line 2 ends with its \r. */
  const FILE = 'one\ntwo\r\nthree\n';

  function openAtLineEnd() {
    const opened = splitFileText(FILE);
    expect(opened.separator).toBe('\n');
    const result = renderEditor({ initialText: opened.text, separator: opened.separator });
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    cursorLineEnd(view);
    return { ...result, view };
  }

  it('types at the line\'s end before its carriage return', () => {
    const { editor, view } = openAtLineEnd();
    typeText(' more');
    expect(editor().getText()).toBe('one\ntwo more\r\nthree\n');
    typeText('!');
    expect(editor().getText()).toBe('one\ntwo more!\r\nthree\n');
    expect(view.state.selection.main.head).toBe('one\ntwo more!'.length);
  });

  it('pastes at the line\'s end before its carriage return', () => {
    const { editor } = openAtLineEnd();
    paste(' pasted');
    expect(editor().getText()).toBe('one\ntwo pasted\r\nthree\n');
  });

  it('joins the lines with the carriage return gone on Delete at the line\'s end and Backspace on the next', () => {
    const { editor, view } = openAtLineEnd();
    deleteCharForward(view);
    expect(editor().getText()).toBe('one\ntwothree\n');
    undo(view);
    expect(editor().getText()).toBe(FILE);
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } });
    deleteCharBackward(view);
    expect(editor().getText()).toBe('one\ntwothree\n');
  });

  /* A selection from the line's end into the next line, as Shift-Down
     and Shift-Right make it. */
  function selectFromLineEnd(view: EditorView) {
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to, head: view.state.doc.line(3).from + 2 } });
  }

  it('takes the carriage return with a selection deleted from the line\'s end', () => {
    const { editor, view } = openAtLineEnd();
    selectFromLineEnd(view);
    deleteCharBackward(view);
    expect(editor().getText()).toBe('one\ntworee\n');
    expect(view.state.selection.main.head).toBe('one\ntwo'.length);
  });

  it('takes the carriage return with a selection typed over from the line\'s end', () => {
    const { editor, view } = openAtLineEnd();
    selectFromLineEnd(view);
    typeText('x');
    expect(editor().getText()).toBe('one\ntwoxree\n');
    expect(view.state.selection.main.head).toBe('one\ntwox'.length);
  });

  it('keeps the CRLF when Enter replaces a selection from the line\'s end', () => {
    const { editor, view } = openAtLineEnd();
    selectFromLineEnd(view);
    typeText('\n');
    expect(editor().getText()).toBe('one\ntwo\r\nree\n');
  });

  it('leaves typing inside the line, and a CRLF file, as they are', () => {
    const { editor, view } = openAtLineEnd();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 1 } });
    typeText('w');
    expect(editor().getText()).toBe('one\ntwwo\r\nthree\n');
  });

  it.each<[string, string, (view: EditorView) => void]>([
    ['after text typed at the line\'s end, before the carriage return', 'one\ntwoz\r\nthree\n', () => typeText('z')],
    ['with the caret just before the carriage return', FILE,
      view => view.dispatch({ selection: { anchor: view.state.doc.line(2).to - 1 } })],
    ['with the caret after the carriage return, at the line\'s end', FILE, () => {}],
    ['at the start of the next line', FILE, view => view.dispatch({ selection: { anchor: view.state.doc.line(3).from } })],
  ])('changes nothing on Ctrl-T %s', (_name, text, placeCaret) => {
    const { editor, view } = openAtLineEnd();
    placeCaret(view);
    expect(editor().getText()).toBe(text);
    const caret = view.state.selection.main.head;
    transposeChars(view);
    expect(editor().getText()).toBe(text);
    expect(view.state.selection.main.head).toBe(caret);
  });

  it('swaps two letters on Ctrl-T inside the line', () => {
    const { editor, view } = openAtLineEnd();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 1 } });
    transposeChars(view);
    expect(editor().getText()).toBe('one\nwto\r\nthree\n');
  });

  it('takes the carriage return with a multi-line paste over a selection from the line\'s end', () => {
    const { editor, view } = openAtLineEnd();
    selectFromLineEnd(view);
    paste('x\ny');
    expect(editor().getText()).toBe('one\ntwox\nyree\n');
  });

  it('drops text dragged to the line\'s end before its carriage return', () => {
    const { editor, view } = openAtLineEnd();
    dragMove(view, 0, 3, view.state.doc.line(2).to);
    expect(editor().getText()).toBe('\ntwoone\r\nthree\n');
    /* The dropped text stays selected. */
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('one');
  });

  it('leaves no lone carriage return when a drag carries one away from its line feed', () => {
    const { editor, view } = openAtLineEnd();
    /* 'wo' and the return, dropped into "three": the dropped text's return
       becomes a line feed, and the line the drag left ends with the line feed alone. */
    dragMove(view, view.state.doc.line(2).from + 1, view.state.doc.line(2).to, view.state.doc.line(3).from + 2);
    expect(editor().getText()).toBe('one\nt\nthwo\nree\n');
  });

  it('takes the carriage return on Ctrl-K at the line\'s end, and leaves the line feed on Ctrl-K inside the line', () => {
    const { editor, view } = openAtLineEnd();
    deleteToLineEnd(view);
    expect(editor().getText()).toBe('one\ntwothree\n');
    undo(view);
    expect(editor().getText()).toBe(FILE);
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 1 } });
    deleteToLineEnd(view);
    expect(editor().getText()).toBe('one\nt\nthree\n');
  });

  it('takes the carriage return with a cut from the line\'s end, and the whole line with a cut of the line', () => {
    const { editor, view } = openAtLineEnd();
    selectFromLineEnd(view);
    cut(view);
    expect(editor().getText()).toBe('one\ntworee\n');
    undo(view);
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 1 } });
    cut(view);
    expect(editor().getText()).toBe('one\nthree\n');
  });

  it('keeps a stray return in a text it replaces, and brings back a deleted one on undo', () => {
    const { editor, view } = openAtLineEnd();
    editor().replaceText('one\ntw\ro\r\nthree\n');
    expect(editor().getText()).toBe('one\ntw\ro\r\nthree\n');
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    deleteCharBackward(view);
    expect(editor().getText()).toBe('');
    undo(view);
    expect(editor().getText()).toBe('one\ntw\ro\r\nthree\n');
  });
});

describe('MarkdownEditor keys', () => {
  it('calls onSave on Mod-S and keeps the key from the browser', () => {
    const { props } = renderEditor({ initialText: 'Body' });
    const event = pressSave();
    expect(props.onSave).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('keeps its view when the parent passes new callbacks, and calls the newest ones', () => {
    const { props, rerenderWith } = renderEditor({ initialText: 'Body' });
    const dom = document.querySelector('.cm-editor');
    const onSave = vi.fn();
    const onChange = vi.fn();
    rerenderWith({ onSave, onChange });
    expect(document.querySelector('.cm-editor')).toBe(dom);
    pressSave();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(props.onSave).not.toHaveBeenCalled();
    editorView().dispatch({ changes: { from: 4, insert: '!' } });
    expect(onChange).toHaveBeenCalledWith('Body!');
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('binds no bare h, n or ], no Shift-C, and neither Mod-[ nor Mod-]', () => {
    renderEditor();
    const view = editorView();
    const keys = boundKeys(view);
    /* The reading finds the real bindings, the macOS Ctrl-H and Ctrl-N among them. */
    for (const bound of ['Ctrl-s', 'Meta-s', 'Ctrl-z', 'Enter', 'Tab', 'Shift-Tab', 'Ctrl-h', 'Ctrl-n']) {
      expect(keys).toContain(bound);
    }
    for (const free of ['h', 'n', ']', 'Shift-c', 'Mod-[', 'Mod-]']) {
      for (const mod of ['Ctrl', 'Meta'] as const) expect(keys).not.toContain(canonicalKey(free, mod));
    }
    expect(view.state.facet(keymap).flat().filter(binding => binding.any)).toEqual([]);
  });
});

describe('MarkdownEditor settings', () => {
  it('names its text box and takes a new name without a new view', () => {
    const { rerenderWith } = renderEditor({ initialText: 'Body' });
    const dom = document.querySelector('.cm-editor');
    expect(content()).toHaveTextContent('Body');
    rerenderWith({ ariaLabel: 'Page text' });
    expect(content('Page text')).toHaveTextContent('Body');
    expect(document.querySelector('.cm-editor')).toBe(dom);
  });

  it('reads its hint after its name, for the way out by keyboard, and never as page text', () => {
    renderEditor({ hint: 'Press Esc, then Tab, to leave the editor.' });
    const described = content().getAttribute('aria-describedby');
    expect(described).toBeTruthy();
    const hint = document.getElementById(described!);
    expect(hint).toHaveTextContent('Press Esc, then Tab, to leave the editor.');
    expect(hint).not.toBeVisible();
    expect(content()).toHaveAccessibleDescription('Press Esc, then Tab, to leave the editor.');
  });

  it('turns spellcheck on, since Library pages are prose', () => {
    renderEditor({ initialText: 'Body' });
    expect(content()).toHaveAttribute('spellcheck', 'true');
  });

  it('turns editing off and on, keeping the text', () => {
    const { editor, rerenderWith } = renderEditor({ initialText: 'Body', readOnly: true });
    expect(content()).toHaveAttribute('contenteditable', 'false');
    expect(content()).toHaveAttribute('aria-readonly', 'true');
    rerenderWith({ readOnly: false });
    expect(content()).toHaveAttribute('contenteditable', 'true');
    expect(content()).not.toHaveAttribute('aria-readonly');
    expect(editor().getText()).toBe('Body');
  });

  it('hands its phrases to CodeMirror, and takes new ones without a new view', () => {
    const { rerenderWith } = renderEditor({ phrases: { 'Control character': 'Carácter de control' } });
    const dom = document.querySelector('.cm-editor');
    expect(editorView().state.phrase('Control character')).toBe('Carácter de control');
    rerenderWith({ phrases: { 'Control character': 'Caractère de contrôle' } });
    expect(editorView().state.phrase('Control character')).toBe('Caractère de contrôle');
    expect(document.querySelector('.cm-editor')).toBe(dom);
  });

  /* A stray carriage return, a zero width space, and a soft hyphen, which
     has no name, so its placeholder names its code. */
  const SPECIALS = 'one\rtwo​three­four';

  /* Each placeholder's title and aria-label, in the order of the text. */
  function placeholderNames(): [string | null, string | null][] {
    return Array.from(content().querySelectorAll('.cm-specialChar'),
      span => [span.getAttribute('title'), span.getAttribute('aria-label')]);
  }

  const named = (description: string) => [description, description];

  it('names each placeholder\'s character in its phrases, and in new ones without a new view', () => {
    const { rerenderWith } = renderEditor({
      initialText: SPECIALS,
      phrases: { 'Control character': '制御文字', 'carriage return': '復帰', 'zero width space': 'ゼロ幅スペース' },
    });
    const dom = document.querySelector('.cm-editor');
    expect(placeholderNames()).toEqual([named('制御文字 復帰'), named('制御文字 ゼロ幅スペース'), named('制御文字 0xad')]);
    /* A name with no phrase stays in English. */
    rerenderWith({ phrases: { 'Control character': 'Steuerzeichen', 'carriage return': 'Wagenrücklauf' } });
    expect(placeholderNames()).toEqual([
      named('Steuerzeichen Wagenrücklauf'), named('Steuerzeichen zero width space'), named('Steuerzeichen 0xad'),
    ]);
    expect(document.querySelector('.cm-editor')).toBe(dom);
    expect(editorView().state.sliceDoc()).toBe(SPECIALS);
  });

  it('names each placeholder\'s character in CodeMirror\'s English without phrases', () => {
    renderEditor({ initialText: SPECIALS });
    expect(placeholderNames()).toEqual([
      named('Control character carriage return'), named('Control character zero width space'),
      named('Control character 0xad'),
    ]);
  });

  it('styles headings and inline code in place, with every mark kept', () => {
    renderEditor({ initialText: '# Login flake\n\nRun `pnpm test` twice.\n\n## What I found\n\nPlain text.' });
    const lines = Array.from(content().querySelectorAll('.cm-line'));
    expect(lines.map(line => line.textContent)).toEqual([
      '# Login flake', '', 'Run `pnpm test` twice.', '', '## What I found', '', 'Plain text.',
    ]);
    expect(lines.map(line => line.classList.contains('cm-md-h1'))).toEqual([true, false, false, false, false, false, false]);
    expect(lines.map(line => line.classList.contains('cm-md-h2'))).toEqual([false, false, false, false, true, false, false]);
    /* A heading's `#` takes the mark's style, apart from the heading's words. */
    const [mark, words] = Array.from(lines[0].querySelectorAll('span'));
    expect([mark.textContent, words.textContent]).toEqual(['#', ' Login flake']);
    expect(mark.className).not.toBe(words.className);
    /* Inline code's backticks take the code's style, so they draw as one run. */
    expect(Array.from(lines[2].querySelectorAll('span'), span => span.textContent)).toContain('`pnpm test`');
  });

  it('styles emphasis, strong and links in place, with every mark kept', () => {
    renderEditor({ initialText: 'Plain *em* and **strong** and [label](https://x.y).' });
    const [line] = Array.from(content().querySelectorAll('.cm-line'));
    expect(line.textContent).toBe('Plain *em* and **strong** and [label](https://x.y).');
    const plain = getComputedStyle(line);
    const styled = textStyles(line);
    expect(styled.get('em')).toMatchObject({ fontStyle: 'italic' });
    expect(plain.fontStyle).not.toBe('italic');
    expect(styled.get('strong')).toMatchObject({ fontWeight: '700' });
    expect(plain.fontWeight).not.toBe('700');
    /* A link's label takes the code's color, and its brackets and URL the mark's. */
    const label = styled.get('label');
    const mark = styled.get('[');
    expect(label?.color).toBeTruthy();
    expect(label?.color).not.toBe(plain.color);
    expect(mark?.color).not.toBe(label?.color);
    expect(styled.get('https://x.y')?.color).toBe(mark?.color);
    expect(styled.get('*')?.color).toBe(mark?.color);
    expect(styled.get('**')?.color).toBe(mark?.color);
  });
});

/* Each styled run of a line, keyed by its text, with the style it draws in. */
function textStyles(line: Element): Map<string, { fontStyle: string; fontWeight: string; color: string }> {
  return new Map(Array.from(line.querySelectorAll('span'), span => {
    const { fontStyle, fontWeight, color } = getComputedStyle(span);
    return [span.textContent ?? '', { fontStyle, fontWeight, color }];
  }));
}

/* WCAG's contrast ratio of two #RRGGBB colors. */
function contrast(one: string, other: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe('MarkdownEditor colors', () => {
  /* The default skin's theme variables, from globals.css. */
  const LIGHT = { '--surface': '#FFFFFF', '--ink-2': '#3A3D40', '--ink-3': '#6B6F73', '--accent': '#1F9CB0' };
  const DARK = { '--surface': '#0E1626', '--ink-2': '#C7D2E5', '--ink-3': '#8A97AE', '--accent': '#22D3EE' };
  /* The 8-Bit skin's, from skin-8bit.css. */
  const EIGHT_BIT_LIGHT = { '--surface': '#f4f5e8', '--ink-2': '#3a4530', '--ink-3': '#5f6b4e', '--accent': '#2e7d4f' };
  const EIGHT_BIT_DARK = { '--surface': '#14141f', '--ink-2': '#b3b4ba', '--ink-3': '#84858d', '--accent': '#3dd6f5' };
  /* The custom skin's for a gray background, on which the default skin's
     light code color reads under 4.5:1. The skin fits its accent to 4.5:1
     or more on every surface. */
  const CUSTOM_LIGHT = deriveCustomColors({ ...DEFAULT_CUSTOM_THEME, bgLight: '#cccccc' }, 'light');

  interface ColorCase {
    skin?: string;
    dark?: boolean;
    tokens: Readonly<Record<string, string>>;
    code: string;
    mark: string;
  }

  afterEach(() => {
    delete document.body.dataset.theme;
    delete document.body.dataset.skin;
    document.body.removeAttribute('style');
  });

  it.each<[string, ColorCase]>([
    ['the default skin\'s light mode', { tokens: LIGHT, code: '#167C8E', mark: '#6B6F73' }],
    ['the default skin\'s light mode, named on the body', { skin: 'normal', tokens: LIGHT, code: '#167C8E', mark: '#6B6F73' }],
    ['the default skin\'s dark mode', { skin: 'normal', dark: true, tokens: DARK, code: '#67E8F9', mark: '#7E8DAB' }],
    ['the 8-Bit skin\'s light mode, in its own accent',
      { skin: '8bit', tokens: EIGHT_BIT_LIGHT, code: '#2e7d4f', mark: '#5f6b4e' }],
    ['the 8-Bit skin\'s dark mode', { skin: '8bit', dark: true, tokens: EIGHT_BIT_DARK, code: '#67E8F9', mark: '#7E8DAB' }],
    ['the custom skin\'s light mode, in its own accent',
      { skin: 'custom', tokens: CUSTOM_LIGHT, code: CUSTOM_LIGHT['--accent'], mark: CUSTOM_LIGHT['--ink-3'] }],
  ])('draws code, links and marks in %s at 4.5:1 or more on its surface', (_name, { skin, dark, tokens, code, mark }) => {
    if (skin) document.body.dataset.skin = skin;
    if (dark) document.body.dataset.theme = 'dark';
    for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(name, value);
    renderEditor({ initialText: '# Title\n\nRun `pnpm test` and read [the docs](https://x.y).' });
    const surface = getComputedStyle(document.querySelector('.cm-editor')!).backgroundColor;
    expect(surface).toBe(tokens['--surface']);
    const lines = Array.from(content().querySelectorAll('.cm-line'));
    const heading = textStyles(lines[0]);
    const body = textStyles(lines[2]);
    expect([body.get('`pnpm test`')?.color, body.get('the docs')?.color]).toEqual([code, code]);
    expect([heading.get('#')?.color, body.get('[')?.color, body.get('https://x.y')?.color]).toEqual([mark, mark, mark]);
    expect(contrast(code, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mark, surface)).toBeGreaterThanOrEqual(4.5);
  });
});

/* The top-level blocks of a state's text, by name and range. */
function blocksOf(state: EditorState): string[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 5_000);
  if (!tree) throw new Error('The text did not parse.');
  const blocks: string[] = [];
  const cursor = tree.topNode.cursor();
  if (cursor.firstChild()) {
    do blocks.push(`${cursor.name} ${cursor.from}-${cursor.to}`); while (cursor.nextSibling());
  }
  return blocks;
}

/* The top-level blocks of the open text, by name and range. */
function topBlocks(): string[] {
  return blocksOf(editorView().state);
}

/* The top-level blocks of the open text as a parse from scratch reads it,
   with the open editor's language. */
function freshBlocks(): string[] {
  const { state } = editorView();
  const editorLanguage = state.facet(language);
  if (!editorLanguage) throw new Error('The editor has no language.');
  return blocksOf(EditorState.create({ doc: state.doc, extensions: editorLanguage.extension }));
}

/* The lines, counted from 1, that the open text's syntax tree makes
   headings of levels 1 to 3, the levels the outline lists. */
function headingLinesOf(): number[] {
  const { state } = editorView();
  const tree = ensureSyntaxTree(state, state.doc.length, 5_000);
  if (!tree) throw new Error('The text did not parse.');
  const lines: number[] = [];
  const cursor = tree.topNode.cursor();
  if (cursor.firstChild()) {
    do if (/^(?:ATX|Setext)Heading[1-3]$/.test(cursor.name)) lines.push(state.doc.lineAt(cursor.from).number); while (cursor.nextSibling());
  }
  return lines;
}

/* The lines the outline lists as headings for the open text, as a page
   opened with `frontmatter` reads it. */
function outlineLines(): number[] {
  return markdownHeadings(editorView().state.doc.toString(), '\n', { frontmatter: true }).map(heading => heading.line);
}

/* Replaces line `number` of the open text, counted from 1, as the user types. */
function replaceLine(number: number, text: string) {
  const view = editorView();
  const line = view.state.doc.line(number);
  view.dispatch({ changes: { from: line.from, to: line.to, insert: text }, userEvent: 'input.type' });
}

describe('the frontmatter option', () => {
  const SKILL = '---\nname: kickoff-ticket\ndescription: Plan it.\n---\n\n# Build\n';

  it('reads a leading YAML block as one plain Frontmatter block, so its last line makes no heading', () => {
    renderEditor({ initialText: SKILL, frontmatter: true });
    expect(topBlocks()).toEqual(['Frontmatter 0-50', 'ATXHeading1 52-59']);
  });

  it('leaves the text as Markdown without the option, as a Library page reads it', () => {
    renderEditor({ initialText: SKILL });
    expect(topBlocks()).toEqual(['HorizontalRule 0-3', 'SetextHeading2 4-50', 'ATXHeading1 52-59']);
  });

  it('reads a block that closes with `...` and a block in a file that breaks lines with CRLF', () => {
    renderEditor({ initialText: '---\r\nname: x\r\n...\r\nBody', separator: '\r\n', frontmatter: true });
    expect(topBlocks()).toEqual(['Frontmatter 0-15', 'Paragraph 16-20']);
  });

  it('reads no frontmatter after the first line', () => {
    renderEditor({ initialText: 'Intro\n\n---\nname: x\n---\n', frontmatter: true });
    expect(topBlocks()).not.toContainEqual(expect.stringMatching(/^Frontmatter/));
  });

  /* A block that never closes, as after the user deletes its closing line,
     used to run to the end of the text and swallow the page: every heading
     lost its style and every widget its block. The reader shows a rule and
     the page's Markdown, so only the block's YAML lines stay front matter. */
  it('ends a block that never closes after its YAML lines, so a heading after them parses as a heading', () => {
    renderEditor({ initialText: '---\nname: x\n# Heading', frontmatter: true });
    expect(topBlocks()).toEqual(['Frontmatter 0-11', 'ATXHeading1 12-21']);
  });

  it('ends a block at its first line that is not YAML, even when a close comes later', () => {
    renderEditor({ initialText: '---\nname: x\nIntro\n---\n', frontmatter: true });
    expect(topBlocks()).toEqual(['Frontmatter 0-11', 'SetextHeading2 12-21']);
  });

  it('reads a block with no YAML line as a rule, as the reader does', () => {
    renderEditor({ initialText: '---\nIntro\n---\n', frontmatter: true });
    expect(topBlocks()).toEqual(['HorizontalRule 0-3', 'SetextHeading2 4-13']);
  });

  it('keeps a YAML comment inside a closed block', () => {
    renderEditor({ initialText: '---\n# note\nname: x\n---\nBody', frontmatter: true });
    expect(topBlocks()).toEqual(['Frontmatter 0-22', 'Paragraph 23-27']);
  });

  it('reads a heading and a list between two rules as Markdown, since a block with no YAML key is no front matter', () => {
    renderEditor({ initialText: '---\n## Next steps\n- Ship it\n- Write docs\n---\n\nMore\n', frontmatter: true });
    expect(topBlocks()).toEqual(['HorizontalRule 0-3', 'ATXHeading2 4-17', 'BulletList 18-40', 'HorizontalRule 41-44', 'Paragraph 46-50']);
    expect(outlineLines()).toEqual([2]);
  });

  /* The block's end depends on lines past its node, which lezer's reuse of
     an old tree's nodes never reads. The description runs long, so the edit
     lands past the text the parse would otherwise reuse. */
  const UNCLOSED = `---\ntitle: x\ndescription: ${'word '.repeat(40)}\n\n# Title\n\nBody\n`;

  it('reads a block as closed once its close is typed below a heading, as a parse from scratch and the outline do', () => {
    renderEditor({ initialText: UNCLOSED, frontmatter: true });
    expect(topBlocks().map(block => block.split(' ')[0])).toEqual(['Frontmatter', 'ATXHeading1', 'Paragraph']);
    expect(headingLinesOf()).toEqual(outlineLines());

    replaceLine(7, '---');

    expect(topBlocks()).toEqual(freshBlocks());
    expect(topBlocks()).toEqual([`Frontmatter 0-${editorView().state.doc.line(7).to}`]);
    expect(headingLinesOf()).toEqual([]);
    expect(outlineLines()).toEqual([]);
  });

  it('reads the block as unclosed again once that close is deleted', () => {
    renderEditor({ initialText: UNCLOSED, frontmatter: true });
    replaceLine(7, '---');
    expect(topBlocks()).toHaveLength(1);

    replaceLine(7, 'Body');

    expect(topBlocks()).toEqual(freshBlocks());
    expect(topBlocks().map(block => block.split(' ')[0])).toEqual(['Frontmatter', 'ATXHeading1', 'Paragraph']);
    expect(headingLinesOf()).toEqual([5]);
    expect(outlineLines()).toEqual([5]);
  });

  /* A block that never closes, over a body whose every line reads as YAML,
     list items and `#` headings among them: frontmatterExtent reads every
     line to the text's end, though the block ends at its key. */
  function yamlLookingPage(sections: number): string {
    const body = Array.from({ length: sections }, (_, i) => `# Heading ${i}\n\n- item ${i}\n- more ${i}\n`).join('\n');
    return `---\ntitle: x\n${body}`;
  }

  it('reparses a page whose unclosed block reads to the end as a parse from scratch does, after each edit', () => {
    renderEditor({ initialText: yamlLookingPage(60), frontmatter: true });
    expect(topBlocks()[0]).toBe('Frontmatter 0-12');
    const last = editorView().state.doc.lines - 1;
    const middle = Math.floor(last / 2);

    replaceLine(last, '- more 59 typed');
    expect(topBlocks()).toEqual(freshBlocks());
    replaceLine(middle, '---');
    expect(topBlocks()).toEqual(freshBlocks());
    expect(topBlocks()[0]).toBe(`Frontmatter 0-${editorView().state.doc.line(middle).to}`);
    replaceLine(last, '- more 59 typed again');
    expect(topBlocks()).toEqual(freshBlocks());
    replaceLine(middle, '- item');
    expect(topBlocks()).toEqual(freshBlocks());
    expect(topBlocks()[0]).toBe('Frontmatter 0-12');
    replaceLine(2, 'Plain text');
    expect(topBlocks()).toEqual(freshBlocks());
    expect(topBlocks()).not.toContainEqual(expect.stringMatching(/^Frontmatter/));
  });

  /* Dropping the fragment that starts at 0 on such a page would hand lezer
     no reusable part of the old tree, so each keystroke would parse the
     whole page again. */
  it('reuses the old tree after an edit near the end of a page whose unclosed block reads to the end', () => {
    renderEditor({ initialText: yamlLookingPage(300), frontmatter: true });
    topBlocks();
    const inner = Object.getPrototypeOf(editorView().state.facet(language)?.parser) as Parser;
    const createParse = vi.spyOn(inner, 'createParse');

    replaceLine(editorView().state.doc.lines - 1, '- more 299 typed');
    const blocks = topBlocks();
    const handed: (readonly TreeFragment[])[] = createParse.mock.calls.map(([, fragments]) => fragments ?? []);
    createParse.mockRestore();

    expect(handed.length).toBeGreaterThan(0);
    /* The old tree's blocks past the front matter stay reusable: one
       fragment starts right after position 0 and covers most of the page. */
    const length = editorView().state.doc.length;
    expect(handed.some(fragments => fragments.some(fragment => fragment.from <= 1 && fragment.to > length / 2))).toBe(true);
    expect(blocks).toEqual(freshBlocks());
  });
});
