import { createRef, useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  cursorDocEnd, cursorLineEnd, cursorLineUp, deleteCharBackward, deleteCharForward, deleteToLineEnd, isolateHistory, redo,
  transposeChars, undo, undoDepth,
} from '@codemirror/commands';
import { ensureSyntaxTree, language } from '@codemirror/language';
import { EditorState, Prec, StateEffect, Text, Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { Parser, TreeFragment } from '@lezer/common';

import { DEFAULT_CUSTOM_THEME, deriveCustomColors } from '../../../lib/customTheme';
import { markdownHeadings } from '../../factory/library/markdownHeadings';
import { textEdits } from '../../factory/library/savedText';
import { dispatchInPlace, joinsVersion, type EditorJoin } from './editorJoin';
import { livePreview } from './livePreview';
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
    expect(onChange).toHaveBeenCalledWith('a!\r\nb', 'edit');
  });

  it('swaps a lone surrogate for U+FFFD in its opening text', () => {
    const { editor } = renderEditor({ initialText: 'a\ud83db \ud83d\ude00' });
    expect(editor().getText()).toBe('a\uFFFDb \ud83d\ude00');
  });

  it('swaps a pasted lone surrogate for U+FFFD, and reports the swapped text', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'Notes: ', onChange });
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    paste('\ud83d');
    expect(editor().getText()).toBe('Notes: \uFFFD');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('Notes: \uFFFD', 'edit');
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

  it('keeps the words selected when an edit puts marks around a whole line', () => {
    const { editor, view } = openAtLineEnd();
    const { from, to } = view.state.doc.line(2);
    view.dispatch({
      changes: [{ from, insert: '(' }, { from: to, insert: ')' }], selection: { anchor: from + 1, head: to + 1 }, userEvent: 'input',
    });
    expect(editor().getText()).toBe('one\n(two)\r\nthree\n');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('two');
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

  it('keeps a stray return in a text that other code puts in, and brings back a deleted one on undo', () => {
    const { editor, view } = openAtLineEnd();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: view.state.toText('one\ntw\ro\r\nthree\n') } });
    expect(editor().getText()).toBe('one\ntw\ro\r\nthree\n');
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    deleteCharBackward(view);
    expect(editor().getText()).toBe('');
    undo(view);
    expect(editor().getText()).toBe('one\ntw\ro\r\nthree\n');
  });
});

describe('MarkdownEditor joins another writer\'s version', () => {
  /* One change as the caller gives it: `insert`'s lines split on a line
     feed, in place of the first `find` in the open text, or right after it
     with `after`. */
  function change(find: string, insert: string, { after = false } = {}): EditorJoin['changes'][number] {
    const at = editorView().state.doc.toString().indexOf(find);
    if (at < 0) throw new Error(`The text holds no ${JSON.stringify(find)}.`);
    const to = at + find.length;
    return { from: after ? to : at, to, insert: Text.of(insert.split('\n')) };
  }

  function typeAt(pos: number, text: string) {
    editorView().dispatch({ selection: { anchor: pos }, userEvent: 'select' });
    typeText(text);
  }

  /* Opens a text and answers with what joins into it: single changes, or all
     that turn it into another text, as a page gives them. */
  function open(initialText: string, props: Partial<MarkdownEditorProps> = {}) {
    const { editor } = renderEditor({ initialText, ...props });
    const view = editorView();
    const join = (...changes: EditorJoin['changes']) => editor().join({ changes, separator: '\n' });
    return {
      editor, view, text: () => editor().getText(), join,
      joinText: (text: string) => join(...textEdits(view.state.doc, Text.of(text.split('\n')))),
    };
  }

  it('undoes and redoes only the user\'s typing, and keeps the other writer\'s text', () => {
    const { editor } = renderEditor({ initialText: 'First.\n\nSecond.\n' });
    const view = editorView();
    typeAt(6, ' Mine.');
    expect(editor().join({ changes: [change('Second.', 'Theirs.')], separator: '\n' })).toBe(true);
    expect(editor().getText()).toBe('First. Mine.\n\nTheirs.\n');
    expect(view.state.selection.main.head).toBe('First. Mine.'.length);
    undo(view);
    expect(editor().getText()).toBe('First.\n\nTheirs.\n');
    expect(undo(view)).toBe(false);
    redo(view);
    expect(editor().getText()).toBe('First. Mine.\n\nTheirs.\n');
  });

  it('undoes typing in a line the other writer then edited', () => {
    const { editor } = renderEditor({ initialText: 'One two three.\n' });
    const view = editorView();
    typeAt('One two'.length, ' and a half');
    editor().join({ changes: [change('One', 'Just one'), change('three', 'four')], separator: '\n' });
    expect(editor().getText()).toBe('Just one two and a half four.\n');
    expect(view.state.selection.main.head).toBe('Just one two and a half'.length);
    undo(view);
    expect(editor().getText()).toBe('Just one two four.\n');
    redo(view);
    expect(editor().getText()).toBe('Just one two and a half four.\n');
  });

  it('keeps one burst of typing one undo step when a join lands inside it', () => {
    const { editor } = renderEditor({ initialText: 'First.\n\nSecond.\n' });
    const view = editorView();
    typeAt(6, 'a');
    typeText('b');
    editor().join({ changes: [change('First', 'Their first')], separator: '\n' });
    typeText('c');
    expect(editor().getText()).toBe('Their first.abc\n\nSecond.\n');
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(editor().getText()).toBe('Their first.\n\nSecond.\n');
  });

  it('is one transaction that says it joins, with the caller\'s effects and no act of the user\'s', () => {
    const marks = StateEffect.define<number>({ map: (pos, changes) => changes.mapPos(pos) });
    const transactions: Transaction[] = [];
    const { editor } = renderEditor({
      initialText: 'First.\nSecond.',
      extensions: [EditorView.updateListener.of(update => { transactions.push(...update.transactions); })],
    });
    transactions.length = 0;
    editor().join({ changes: [change('First', 'Their first')], separator: '\n', effects: [marks.of(13)] });
    expect(transactions).toHaveLength(1);
    const [tr] = transactions;
    expect(tr.annotation(joinsVersion)).toBe(true);
    expect(tr.annotation(Transaction.addToHistory)).toBe(false);
    expect(tr.annotation(Transaction.userEvent)).toBeUndefined();
    expect(tr.selection).toBeUndefined();
    /* The caller counts positions in the changed text. */
    expect(tr.effects.filter(effect => effect.is(marks)).map(effect => effect.value)).toEqual([13]);
  });

  it('leaves the caret at a line\'s start with its line when a paragraph is added right above it', () => {
    const { editor } = renderEditor({ initialText: 'First.\n\nSecond.' });
    const view = editorView();
    view.dispatch({ selection: { anchor: 8 }, userEvent: 'select' });
    editor().join({ changes: [{ from: 7, to: 7, insert: Text.of(['', 'Theirs.', '']) }], separator: '\n' });
    expect(editor().getText()).toBe('First.\n\nTheirs.\n\nSecond.');
    typeText('Mine. ');
    expect(editor().getText()).toBe('First.\n\nTheirs.\n\nMine. Second.');
  });

  it('swaps a lone surrogate a join leaves for U+FFFD, outside the undo history', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'First \ud83d\ude00.\nSecond.', onChange });
    editor().join({ changes: [{ from: 7, to: 8, insert: Text.empty }, change('Second', 'Their \ude00')], separator: '\n' });
    expect(editor().getText()).toBe('First \uFFFD.\nTheir \uFFFD.');
    expect(onChange.mock.calls).toEqual([['First \uFFFD.\nTheir \uFFFD.', 'join']]);
    expect(undo(editorView())).toBe(false);
  });

  it('tells onChange a join from typing, an undo and other code\'s change', () => {
    const onChange = vi.fn();
    const { editor } = renderEditor({ initialText: 'a', onChange });
    typeAt(1, 'b');
    editor().join({ changes: [change('a', 'A')], separator: '\n' });
    undo(editorView());
    editorView().dispatch({ changes: { from: 0, to: 1, insert: 'c' } });
    expect(onChange.mock.calls).toEqual([['ab', 'edit'], ['Ab', 'join'], ['A', 'edit'], ['c', 'edit']]);
  });

  it('takes a caret at the text\'s start past a heading added there, and keeps undo and redo', () => {
    const { editor } = renderEditor({ initialText: 'Mine.\n\nSecond.' });
    const view = editorView();
    typeAt(14, ' More.');
    view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
    const heading = '# Theirs\n\n';
    editor().join({ changes: [{ from: 0, to: 0, insert: Text.of(heading.split('\n')) }], separator: '\n' });
    expect(view.state.selection.main.head).toBe(heading.length);
    /* The join is no undo step, and neither is the caret it moved. */
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(editor().getText()).toBe('# Theirs\n\nMine.\n\nSecond.');
    redo(view);
    expect(editor().getText()).toBe('# Theirs\n\nMine.\n\nSecond. More.');
    view.dispatch({ selection: { anchor: heading.length }, userEvent: 'select' });
    typeText('Still ');
    expect(editor().getText()).toBe('# Theirs\n\nStill Mine.\n\nSecond. More.');
  });

  it.each([[0, 5], [5, 0]])('keeps a selection from %i to %i on the user\'s words when a heading is added before them', (anchor, head) => {
    const { editor } = renderEditor({ initialText: 'Mine.\n' });
    const view = editorView();
    view.dispatch({ selection: { anchor, head }, userEvent: 'select' });
    editor().join({ changes: [{ from: 0, to: 0, insert: Text.of(['# Theirs', '', '']) }], separator: '\n' });
    expect(view.state.selection.main).toMatchObject({ anchor: anchor + 10, head: head + 10 });
  });

  it.each([[7, 14], [14, 7]])('takes a selection from %i to %i to a caret at the start of the words that replace all of it', (anchor, head) => {
    const { editor } = renderEditor({ initialText: 'Launch planned for March.\nEnd.' });
    const view = editorView();
    view.dispatch({ selection: { anchor, head }, userEvent: 'select' });
    editor().join({ changes: [change('Launch planned for March', 'We launch once legal agrees')], separator: '\n' });
    expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 0 });
    typeText('X');
    expect(editor().getText()).toBe('XWe launch once legal agrees.\nEnd.');
  });

  it('keeps the selected words another writer leaves alone', () => {
    const { editor } = renderEditor({ initialText: 'Launch planned for March.' });
    const view = editorView();
    view.dispatch({ selection: { anchor: 7, head: 18 }, userEvent: 'select' });
    editor().join({ changes: [change('Launch planned', 'We launch')], separator: '\n' });
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe(' for');
  });

  it('keeps a selection that ends on the blank line it writes on, and a caret between spaces', () => {
    const { view, join } = open('Top.\n\n    ');
    view.dispatch({ selection: { anchor: 2, head: 5 }, userEvent: 'select' });
    join({ from: 5, to: 5, insert: Text.of(['Theirs.']) });
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('p.\n');
    const end = view.state.doc.length;
    view.dispatch({ selection: { anchor: end - 2 }, userEvent: 'select' });
    join(change('Top', 'Top is'));
    expect(view.state.selection.main.head).toBe(view.state.doc.length - 2);
  });

  it('sets no selection when a caret at the text\'s start stays there', () => {
    const selections: unknown[] = [];
    const { editor } = renderEditor({
      initialText: '',
      extensions: [EditorView.updateListener.of(update => { selections.push(...update.transactions.map(tr => tr.selection)); })],
    });
    selections.length = 0;
    /* An empty page holds no line of the user's to stay with. */
    editor().join({ changes: [{ from: 0, to: 0, insert: Text.of(['# Theirs', '', 'Text.']) }], separator: '\n' });
    editor().join({ changes: [change('Text', 'More text')], separator: '\n' });
    expect(selections).toEqual([undefined, undefined]);
    expect(editorView().state.selection.main.head).toBe(0);
  });

  it('leaves the user\'s undo step without the carriage return another writer removes', () => {
    const { editor } = renderEditor({ initialText: 'One\r\nTwo\nThree' });
    const view = editorView();
    view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
    cursorLineEnd(view);
    typeText('!');
    typeText('?');
    expect(editor().getText()).toBe('One!?\r\nTwo\nThree');
    editor().join({ changes: [change('\r', '')], separator: '\r\n' });
    expect(editor().getText()).toBe('One!?\r\nTwo\r\nThree');
    undo(view);
    expect(editor().getText()).toBe('One\r\nTwo\r\nThree');
    redo(view);
    expect(editor().getText()).toBe('One!?\r\nTwo\r\nThree');
  });

  it('keeps each placeholder on its character when the changes lie above the drawn text', () => {
    const lines = Array.from({ length: 400 }, (_, index) => `Line ${index + 1}`);
    lines[299] += ' a\u200bb';
    const onChange = vi.fn();
    const { editor, rerenderWith } = renderEditor({ initialText: lines.join('\n'), onChange });
    rerenderWith({ phrases: { 'Control character': 'Caract\u00e8re de contr\u00f4le' } });
    const view = editorView();
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(300).from) });
    expect(view.viewport.from).toBeGreaterThan(100);
    const [drawn] = content().querySelectorAll('.cm-specialChar');
    const drawnLines = new Set(content().querySelectorAll('.cm-line'));
    /* The placeholder's old place holds the line break before its line now. */
    editor().join({ changes: [{ from: 0, to: 0, insert: Text.of(['Their line', '']) }], separator: '\n' });
    expect(onChange).toHaveBeenCalledTimes(1);
    const placeholders = Array.from(content().querySelectorAll('.cm-specialChar'));
    expect(placeholders.map(mark => mark.parentElement?.textContent)).toEqual(['Line 300 a\u2022b']);
    /* It is the same element, in the same words, and no line was drawn again. */
    expect(placeholders).toEqual([drawn]);
    expect(drawn.getAttribute('title')).toBe('Caract\u00e8re de contr\u00f4le zero width space');
    expect(Array.from(content().querySelectorAll('.cm-line')).every(line => drawnLines.has(line))).toBe(true);
  });

  it('tells onChange of a join that comes before the view has taken new phrases', () => {
    const handle = createRef<MarkdownEditorHandle>();
    const onChange = vi.fn();
    function JoinsWithNewPhrases({ phrases }: Pick<MarkdownEditorProps, 'phrases'>) {
      useLayoutEffect(() => {
        handle.current?.join({ changes: [{ from: 0, to: 0, insert: Text.of(['Theirs. ']) }], separator: '\n' });
      }, [phrases]);
      return <MarkdownEditor ref={handle} initialText="Mine." separator={'\n'} docKey="pg_1" onChange={onChange}
        onSave={vi.fn()} ariaLabel={LABEL} phrases={phrases} />;
    }
    const { rerender } = render(<JoinsWithNewPhrases />);
    rerender(<JoinsWithNewPhrases phrases={{ 'Control character': 'Caract\u00e8re de contr\u00f4le' }} />);
    expect(onChange.mock.calls).toEqual([['Theirs. Mine.', 'join']]);
  });

  it('answers false, and changes nothing, before its view exists and after it closes', () => {
    const handle = createRef<MarkdownEditorHandle>();
    const early: unknown[] = [];
    const joined: EditorJoin = { changes: [{ from: 0, to: 0, insert: Text.of(['Theirs. ']) }], separator: '\n' };
    function JoinsAsItMounts() {
      useLayoutEffect(() => { early.push(handle.current?.document(), handle.current?.join(joined)); }, []);
      return <MarkdownEditor ref={handle} initialText="Mine." separator={'\n'} docKey="pg_1" onChange={vi.fn()}
        onSave={vi.fn()} ariaLabel={LABEL} />;
    }
    const { unmount } = render(<JoinsAsItMounts />);
    expect(early).toEqual([null, false]);
    const editor = handle.current;
    expect(editor?.getText()).toBe('Mine.');
    expect(editor?.document()?.toString()).toBe('Mine.');
    unmount();
    expect(editor?.document()).toBeNull();
    expect(editor?.join(joined)).toBe(false);
    expect(editor?.getText()).toBe('Mine.');
  });

  describe('and an undo meets the words it put into the user\'s text', () => {
    /* Every change is an undo step of its own, unless `sameStep` says that it
       comes right after the last one. */
    let time = 0;
    function edit(changes: TransactionSpec['changes'], { userEvent = 'input.type', sameStep = false } = {}) {
      time += sameStep ? 10 : 10_000;
      editorView().dispatch({ changes, userEvent, annotations: Transaction.time.of(time) });
    }
    function typeAfter(find: string, text: string, options = {}) {
      const { from, insert } = change(find, text, { after: true });
      edit({ from, insert }, options);
    }
    function deleteText(find: string, options = {}) {
      const { from, to } = change(find, '');
      edit({ from, to }, { userEvent: 'delete.selection', ...options });
    }
    it.each<[string, string, string, boolean]>([
      ['between two typed words', ' five', ' or so', true],
      ['in place of a typed word', 'five', 'ten', false],
      ['in place of the first typed word', 'The', 'A', false],
      ['in place of the last typed word', 'seconds.', 'minutes.', false],
      ['in place of the whole typed line', 'The retry waits five seconds.', 'It waits.', false],
    ])('takes them along %s, and one redo brings both back', (_name, find, words, after) => {
      const { view, text, join } = open('Top.\n\nEnd.');
      typeAfter('Top.\n', '\nThe retry waits five seconds.\n');
      join(change(find, words, { after }));
      const joined = text();
      undo(view);
      expect(text()).toBe('Top.\n\nEnd.');
      redo(view);
      expect(text()).toBe(joined);
      undo(view);
      expect(text()).toBe('Top.\n\nEnd.');
      expect(undo(view)).toBe(false);
    });

    it('takes them along on the undo key, in one change that no transaction filter sees', () => {
      const onChange = vi.fn();
      const filter = EditorState.transactionFilter.of(tr => (
        tr.isUserEvent('undo') || (tr.docChanged && !tr.isUserEvent('input') && !tr.annotation(joinsVersion)) ? [] : tr
      ));
      const { text, join } = open('Top.', { onChange, extensions: [filter] });
      typeAfter('Top.', ' One two.');
      join(change('One', ' and a half', { after: true }));
      onChange.mockClear();
      pressUndo();
      expect(text()).toBe('Top.');
      expect(onChange.mock.calls).toEqual([['Top.', 'edit']]);
    });

    it.each([
      ['Mine one.', '\n\nTheirs.'],
      ['Mine one.\n', '\nTheirs.\n'],
      ['Mine one.\n\n', 'Theirs.\n\n'],
    ])('keeps a paragraph that a join added between two that the user typed, right after %j', (over, added) => {
      const { view, text, join } = open('Top.\n\nEnd.');
      typeAfter('Top.\n', '\nMine one.\n\nMine two.\n');
      join(change(over, added, { after: true }), change('two', 'too'));
      expect(text()).toBe('Top.\n\nMine one.\n\nTheirs.\n\nMine too.\n\nEnd.');
      undo(view);
      expect(text()).toMatch(/^Top\.\n+Theirs\.\n+End\.$/);
      redo(view);
      expect(text()).toBe('Top.\n\nMine one.\n\nTheirs.\n\nMine too.\n\nEnd.');
    });

    it.each(['', '  '])('keeps a line that a join wrote where the user left %j', (blank) => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', `\nMine.\n${blank}\nMore.`);
      const from = 'Top.\nMine.\n'.length;
      join({ from, to: from + blank.length, insert: Text.of(['Theirs.']) });
      undo(view);
      expect(text()).toBe('Top.Theirs.');
    });

    /* What the user types after "Top.", what the newer version makes of the
       page, and the page once that typing is undone. */
    const TWO = 'One two three four. Five six seven eight.';
    it.each<[string, string, string, RegExp]>([
      ['the line breaks that split it', ` ${TWO}`, 'Top. One two three four.\n\nFive six seven eight.', /^Top\.$/],
      ['the line breaks and a new first word', ` ${TWO}`, 'Top. One two three four.\n\nThen six seven eight.', /^Top\.$/],
      ['the marks of a list it became', `\n\n${TWO}`, 'Top.\n\n- One two three four.\n- Five six seven eight.', /^Top\.$/],
      ['the marks of a list under it', ` ${TWO}`, 'Top.\n\n- One two three four.\n- Five six seven eight.', /^Top\.$/],
      ['the marks around an item of the other writer\'s, which stays', `\n\n${TWO}`,
        'Top.\n\n- One two three four.\n- Theirs is new here.\n- Five six seven eight.', /^Top\.\n- Theirs is new here\.\n?$/],
      ['new words on both sides of a line of the other writer\'s, which stays', ` ${TWO}`,
        'Top. One two three more.\n\nTheirs is new here.\n\nThen six seven eight.', /^Top\.\n+Theirs is new here\.\n+$/],
      ['the line breaks around a heading of the other writer\'s, which stays', ` ${TWO}`,
        'Top. One two three four.\n\n## Theirs\n\nFive six seven eight.', /^Top\.\n+## Theirs\n+$/],
    ])('takes %s along, and one redo brings all of it back', (_name, typed, theirs, undone) => {
      const { view, text, joinText } = open('Top.');
      typeAfter('Top.', typed);
      joinText(theirs);
      expect(text()).toBe(theirs);
      undo(view);
      expect(text()).toMatch(undone);
      redo(view);
      expect(text()).toBe(theirs);
    });

    it.each([
      ['many', 'or more of them'],
      ['nearly only', 'or more of them than there were before'],
    ])('takes along the line breaks that split it before a line with %s new words', (_name, words) => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ` ${TWO}`);
      const { from } = change(' Five', '');
      join({ from, to: from + 1, insert: Text.of(['', '', '']) }, change('six seven eight', words));
      expect(text()).toBe(`Top. One two three four.\n\nFive ${words}.`);
      undo(view);
      expect(text()).toBe('Top.');
    });

    it.each(['- ', '2. ', '> ', '- [ ] ', '## '])('takes along the mark %j that starts the typed line', (mark) => {
      const { view, text, joinText } = open('Top.\n\n');
      typeAfter('Top.\n\n', TWO);
      joinText(`Top.\n\n${mark}${TWO}`);
      undo(view);
      expect(text()).toBe('Top.\n\n');
      redo(view);
      expect(text()).toBe(`Top.\n\n${mark}${TWO}`);
    });

    it.each([
      ['\n- ', '- The old text stays.'],
      ['\n- Theirs is new here.\n- ', '- \n- Theirs is new here.\n- The old text stays.'],
    ])('keeps the mark of an item that holds text from before the typing, with %j before it', (between, undone) => {
      const { view, text, join } = open('The old text stays.');
      edit({ from: 0, insert: 'Mine is one. Mine is two. ' });
      join({ from: 0, to: 0, insert: Text.of(['- ']) }, { from: 12, to: 13, insert: Text.of(between.split('\n')) });
      const joined = `- Mine is one.${between}Mine is two. The old text stays.`;
      expect(text()).toBe(joined);
      undo(view);
      expect(text()).toBe(undone);
      redo(view);
      expect(text()).toBe(joined);
    });

    it('keeps an empty item that a join put under the typed one', () => {
      const { view, text, joinText } = open('Top.');
      typeAfter('Top.', '\n- Mine.\nMore.');
      joinText('Top.\n- Mine.\n- \nMore.');
      undo(view);
      expect(text()).toBe('Top.\n- ');
    });

    it('keeps the mark that a join put in place of a line above the typing', () => {
      const { view, text, join } = open('Top.\n\nOld.');
      typeAfter('Old.', '\nMine.');
      join(change('Old.', '- '));
      undo(view);
      expect(text()).toBe('Top.\n\n- ');
    });

    it('keeps the mark of the other writer\'s item that shares its first word with the typed text', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' It runs. The log shows it.');
      const { from } = change(' The', '');
      join(
        { from, to: from + 1, insert: Text.of(['', '- ']) },
        change(' log', ' worker reads its settings at the start.\n- The log'),
      );
      expect(text()).toBe('Top. It runs.\n- The worker reads its settings at the start.\n- The log shows it.');
      undo(view);
      expect(text()).toMatch(/^Top\.\n- .*worker reads its settings at the start\.\n?$/);
    });

    it('keeps a dash that a join put in the middle of a line, after text from before the typing', () => {
      const { view, text, join } = open('The old text ');
      typeAfter('old text ', 'and mine.');
      join(change('old text ', '- ', { after: true }));
      expect(text()).toBe('The old text - and mine.');
      undo(view);
      expect(text()).toBe('The old text - ');
    });

    it('keeps a line of the other writer\'s where the user had deleted words', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One old two.');
      deleteText(' old');
      join(change(' two', '\n\nTheirs is here.\n\ntwo'));
      undo(view);
      undo(view);
      expect(text()).toMatch(/^Top\.\n+Theirs is here\.\n+$/);
    });

    it('keeps a line of the other writer\'s that shares a word with the text it goes into', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' It runs. You can find the log.');
      join(
        change('You can find ', '\n\nThe worker reads its settings at '),
        change(' log.', ' start.\n\nYou can open it.'),
      );
      expect(text()).toBe('Top. It runs. \n\nThe worker reads its settings at the start.\n\nYou can open it.');
      undo(view);
      expect(text()).toContain('\n\nThe worker reads its settings at');
      expect(text()).toContain(' start.\n\n');
    });

    it('keeps them while text beside them stays', () => {
      const { view, text, join } = open('One two.');
      typeAfter('One', ' mine');
      join(change('mine', ' theirs', { after: true }));
      undo(view);
      expect(text()).toBe('One theirs two.');
    });

    it('keeps them when no step is left that typed what they replace', () => {
      const { view, text, join } = open('Text.');
      edit({ from: 0, insert: 'Mine. ' });
      typeAfter('Text.', ' More.');
      join(change('More.', 'Theirs.'), change('Text. ', '', { after: true }));
      join(change(' Theirs.', ' Their end.'));
      undo(view);
      expect(text()).toBe('Text. Their end.');
      redo(view);
      expect(text()).toBe('Mine. Text. Their end.');
    });

    it('keeps them when an undo takes only the marks the user put around them', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One two.');
      join(change('One', ' and', { after: true }));
      const bold = change('and', '');
      edit([{ from: bold.from, insert: '**' }, { from: bold.to, insert: '**' }], { userEvent: 'input' });
      expect(text()).toBe('Top. One **and** two.');
      undo(view);
      expect(text()).toBe('Top. One and two.');
      undo(view);
      expect(text()).toBe('Top.');
    });

    it('keeps them in place of a word that was there before the marks around it', () => {
      const { view, text, join } = open('One two three.');
      edit([{ from: 4, insert: '**' }, { from: 7, insert: '**' }], { userEvent: 'input' });
      join(change('two', 'too'));
      expect(text()).toBe('One **too** three.');
      undo(view);
      expect(text()).toBe('One too three.');
    });

    it('takes them with the last of the steps that take out the text around them', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One three.');
      typeAfter('One', ' two');
      join(change('two', ' and a half', { after: true }));
      undo(view);
      expect(text()).toBe('Top. One and a half three.');
      redo(view);
      expect(text()).toBe('Top. One two and a half three.');
      undo(view);
      undo(view);
      expect(text()).toBe('Top.');
      redo(view);
      expect(text()).toBe('Top. One and a half three.');
    });

    it.each<[string, string, string, boolean]>([
      ['inside', 'and', ' only', true],
      ['in place of', 'and a half', 'or three', false],
      ['in place of a part of', 'half', 'third', false],
      ['in place of a part of, and the user\'s word after,', 'half two', 'third', false],
    ])('takes the words of a second join %s the first one\'s', (_name, find, words, after) => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One two.');
      join(change('One', ' and a half', { after: true }));
      join(change(find, words, { after }));
      const joined = text();
      undo(view);
      expect(text()).toBe('Top.');
      redo(view);
      expect(text()).toBe(joined);
    });

    it('takes them along on the redo of a deletion, and the undo brings them back', () => {
      const { view, text, join } = open('One two three four five.');
      deleteText('two ');
      deleteText(' four');
      undo(view);
      undo(view);
      /* Nothing is left of the first deletion for a redo. */
      join(change('two ', 'Two '), change(' fo', 'x', { after: true }));
      expect(text()).toBe('One Two three foxur five.');
      redo(view);
      expect(text()).toBe('One Two three five.');
      expect(redo(view)).toBe(false);
      undo(view);
      expect(text()).toBe('One Two three foxur five.');
    });

    it('types beside words that a redo would take out', () => {
      const { view, text, join } = open('One two three.');
      deleteText('two three');
      undo(view);
      join(change('two', ' or', { after: true }));
      typeAfter('or', ' so');
      expect(text()).toBe('One two or so three.');
      expect(redo(view)).toBe(false);
    });

    it('brings back a deletion with the words around it, and keeps the older steps right', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One two.');
      join(change('One', ' and a half', { after: true }));
      deleteText('and a half two');
      expect(text()).toBe('Top. One .');
      undo(view);
      expect(text()).toBe('Top. One and a half two.');
      join(change('Top', 'Their top'));
      undo(view);
      expect(text()).toBe('Their top.');
      redo(view);
      expect(text()).toBe('Their top. One and a half two.');
    });

    it('takes a deletion inside them as a step of its own', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One two.');
      join(change('One', ' and', { after: true }));
      deleteText('nd', { userEvent: 'delete.backward', sameStep: true });
      expect(undoDepth(view.state)).toBe(2);
      undo(view);
      expect(text()).toBe('Top. One and two.');
      undo(view);
      expect(text()).toBe('Top.');
    });

    it('keeps one burst of typing one step, with words of two joins inside it', () => {
      const { view, text, join } = open('Top.');
      typeAfter('Top.', ' One');
      join(change(' On', 'x', { after: true }));
      join(change('x', 'yz'));
      typeAfter('yze', ' two', { sameStep: true });
      expect(text()).toBe('Top. Onyze two');
      expect(undoDepth(view.state)).toBe(1);
      undo(view);
      expect(text()).toBe('Top.');
    });

    it('leaves what other code writes to the plain undo', () => {
      const { view, text } = open('Top.');
      typeAfter('Top.', ' One two.');
      const { to } = change('One', '');
      view.dispatch({ changes: { from: to, insert: ' and' }, annotations: Transaction.addToHistory.of(false) });
      undo(view);
      expect(text()).toBe('Top. and');
    });

    it('takes them along in the newest steps once the history has dropped its oldest ones', () => {
      const { view, text, join } = open('Top.');
      for (let step = 0; step < 150; step++) typeAfter('Top.', ` ${step}`);
      expect(undoDepth(view.state)).toBeLessThan(150);
      join(change(' 14', 'x', { after: true }));
      const joined = text();
      expect(joined).toMatch(/^Top\. 14x9 148 /);
      undo(view);
      expect(text()).toMatch(/^Top\. 148 /);
      redo(view);
      expect(text()).toBe(joined);
    });

    it('keeps a CRLF pair and an emoji whole', () => {
      const { view, text, join } = open('One\r\nTwo\n');
      typeAfter('One', ' mine \ud83d\ude00 yes');
      /* The other writer has another emoji with the same first half. */
      const at = text().indexOf('\ude00');
      join({ from: at, to: at + 1, insert: Text.of(['\ude01']) });
      expect(text()).toBe('One mine \ud83d\ude01 yes\r\nTwo\n');
      undo(view);
      expect(text()).toBe('One\r\nTwo\n');
      redo(view);
      expect(text()).toBe('One mine \ud83d\ude01 yes\r\nTwo\n');
    });

    /* Each row is a text and what happens to it: who changes it or which key
       goes back, the text after that, and the change. */
    type Change = [from: number, to: number, insert: string];
    type Turn = [what: 'type' | 'join' | 'undo', after: string, changes?: Change[]];
    it.each<[string, string, Turn[]]>([
      ['a join replaces a part of a deleted and rewritten word', 'a\nbcd', [
        ['type', 'agbcd', [[1, 2, 'g']]], ['type', 'hgbcd', [[0, 1, 'h']]], ['join', 'Xbcd', [[0, 2, 'X']]],
        ['undo', 'aXbcd'], ['undo', 'a\nbcd'],
      ]],
      ['a join replaces what a deletion left of the typed text', 'abc', [
        ['type', 'abcde', [[3, 3, 'de']]], ['type', 'abcd', [[4, 5, '']]], ['join', 'abcX', [[3, 4, 'X']]],
        ['undo', 'abcXe'], ['undo', 'abc'],
      ]],
      ['two joins write where the user deleted what the user typed', 'abc', [
        ['type', 'abcdef', [[3, 3, 'def']]], ['type', 'abc', [[3, 6, '']]], ['join', 'abcXY', [[3, 3, 'XY']]],
        ['join', 'abcXZ', [[4, 5, 'Z']]], ['undo', 'abcXZdef'], ['undo', 'abcXZ'],
      ]],
      ['a join deletes the typed text beside a deletion', 'ab\ncd', [
        ['type', 'ab\ncgd', [[4, 4, 'g']]], ['type', 'ab\ncg', [[5, 6, '']]], ['join', 'ab\nc', [[4, 5, '']]],
        ['undo', 'ab\ncd'], ['undo', 'ab\ncd'],
      ]],
      ['the user deletes from the middle of joined words on', 'abcd', [
        ['type', 'abcdef', [[4, 4, 'ef']]], ['join', 'abcdeXf', [[5, 5, 'X']]], ['type', 'abcdf', [[4, 6, '']]],
        ['undo', 'abcdeXf'], ['undo', 'abcd'],
      ]],
      ['a second join replaces the last typed text beside the first one\'s words', 'a\n \nb', [
        ['type', 'a\n\nb', [[2, 3, '']]], ['type', 'a\ncd', [[2, 4, 'cd']]], ['type', 'a\n\necd', [[2, 2, '\ne']]],
        ['join', 'a\n\neX', [[4, 6, 'X']]], ['join', 'a\nYXZ', [[2, 4, 'Y'], [5, 5, 'Z']]],
        ['undo', 'a\nY\nbZ'], ['undo', 'a\nY \nbZ'],
      ]],
    ])('keeps every step right when %s', (_name, initialText, turns) => {
      const { view, text, join } = open(initialText);
      const texts = turns.map(([what, , given = []]) => {
        const changes = given.map(([from, to, insert]) => ({ from, to, insert: Text.of(insert.split('\n')) }));
        if (what === 'undo') undo(view);
        else if (what === 'join') join(...changes);
        else edit(changes);
        return text();
      });
      expect(texts).toEqual(turns.map(([, after]) => after));
    });
  });

  describe('and the user writes on where it put text', () => {
    /* A page whose user pressed Enter at its end and paused there. */
    function pauseAtEnd(initialText = 'Top.\n\n', props: Partial<MarkdownEditorProps> = {}) {
      const opened = open(initialText, props);
      opened.view.dispatch({ selection: { anchor: opened.view.state.doc.length }, userEvent: 'select' });
      return opened;
    }

    it.each([
      ['a paragraph', 'Theirs.'],
      ['a list', '- Theirs.\n- And more.'],
      ['a table', '| a | b |\n| - | - |\n| c | d |'],
      ['a quote', '> Theirs.'],
      ['a heading', '## Theirs'],
    ])('starts a paragraph of its own under %s, as part of the first edit and its undo step', (_name, theirs) => {
      const onChange = vi.fn();
      const { view, text, joinText } = pauseAtEnd('Top.\n\n', { onChange });
      const joined = `Top.\n\n${theirs}\n`;
      joinText(joined);
      typeText('M');
      typeText('ine.');
      const written = `${joined}\nMine.`;
      expect(onChange.mock.calls).toEqual([[joined, 'join'], [`${joined}\nM`, 'edit'], [written, 'edit']]);
      expect(view.state.selection.main.head).toBe(written.length);
      undo(view);
      expect(text()).toBe(joined);
      expect(view.state.selection.main.head).toBe(joined.length);
      expect(undo(view)).toBe(false);
      redo(view);
      expect(text()).toBe(written);
      undo(view);
      typeText('Else.');
      expect(text()).toBe(`${joined}\nElse.`);
    });

    it('still starts one after a scroll that changes nothing else', () => {
      const { view, text, joinText } = pauseAtEnd();
      joinText('Top.\n\nTheirs.\n');
      view.dispatch({ effects: EditorView.scrollIntoView(0) });
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nTheirs.\n\nMine.');
    });

    it.each<[string, () => void, string]>([
      ['pasted text', () => paste('Mine.\nMore.'), '\nMine.\nMore.'],
      ['a format', () => pressKey({ key: 'b', code: 'KeyB', keyCode: 66, ctrlKey: !MAC, metaKey: MAC }), '\n****'],
      ['a word after a space', () => { typeText(' '); typeText('Mine.'); }, '\n Mine.'],
      ['a word after Enter', () => { pressEnter(); typeText('Mine.'); }, '\nMine.'],
      ['pasted text that starts with a line break', () => paste('\nMine.'), '\nMine.'],
    ])('adds the one blank line for %s', (_name, write, written) => {
      const { text, joinText } = pauseAtEnd();
      joinText('Top.\n\nTheirs.\n');
      write();
      expect(text()).toBe(`Top.\n\nTheirs.\n${written}`);
    });

    it.each([
      ['under a line that was right above the caret', 'Top.\n', 'Top.\nTheirs.\n', 'Top.\nTheirs.\n\nMine.'],
      ['where the text now ends without a line break', 'Top.\n\n', 'Top.\n\nTheirs.', 'Top.\n\nTheirs.\n\nMine.'],
      ['where blank lines above the caret went out', 'Top.\n\n\n\n', 'Top.\n', 'Top.\n\nMine.'],
      ['on a page that was blank', '\n', 'Theirs.\n', 'Theirs.\n\nMine.'],
    ])('adds it %s', (_name, initialText, theirs, written) => {
      const { text, joinText } = pauseAtEnd(initialText);
      joinText(theirs);
      expect(text()).toBe(theirs);
      typeText('Mine.');
      expect(text()).toBe(written);
    });

    it('adds it on the blank first line of a page', () => {
      const { text, join } = open('\nEnd.');
      join({ from: 0, to: 0, insert: Text.of(['Theirs.', '']) });
      typeText('Mine.');
      expect(text()).toBe('Theirs.\n\nMine.\nEnd.');
    });

    it.each([
      ['the line it wrote', 'Top.\n\nTheirs.\n', 'Top.\n\nTheir line.\n'],
      ['the line it wrote, with no line break after it', 'Top.\n\nTheirs.', 'Top.\n\nTheir line.'],
      ['a line above that', 'Top.\n\nTheirs.\n', 'Their top.\n\nTheirs.\n'],
    ])('still adds it after a second join, which changes %s', (_name, first, second) => {
      const { text, joinText } = pauseAtEnd();
      joinText(first);
      joinText(second);
      expect(text()).toBe(second);
      typeText('Mine.');
      expect(text()).toBe(`${second.trimEnd()}\n\nMine.`);
    });

    it('lets the user write on in that paragraph after a second join', () => {
      const { text, joinText } = pauseAtEnd();
      joinText('Top.\n\nTheirs.\n');
      typeText('Mine.');
      joinText('Top.\n\nTheir line.\n\nMine.');
      typeText(' More.');
      expect(text()).toBe('Top.\n\nTheir line.\n\nMine. More.');
    });

    it('adds none where an undo put the caret, after a second join', () => {
      const { view, text, joinText } = open('Top.\n\n');
      typeAt(4, ' Mine');
      cursorDocEnd(view);
      joinText('Top. Mine\n\nTheirs.\n');
      undo(view);
      joinText('Top.\n\nTheir line.\n');
      typeText('!');
      expect(text()).toBe('Top.!\n\nTheir line.\n');
    });

    it('adds nothing with a second join that writes on the caret\'s line', () => {
      const { text, joinText } = pauseAtEnd();
      joinText('Top.\n\nTheirs.\n');
      joinText('Top.\n\nTheirs.\nMore.');
      expect(text()).toBe('Top.\n\nTheirs.\nMore.');
    });

    it('still adds it after other code changes the text elsewhere', () => {
      const { view, text, joinText } = pauseAtEnd();
      joinText('Top.\n\nTheirs.\n');
      view.dispatch({ changes: change('Top', 'TOP') });
      typeText('Mine.');
      expect(text()).toBe('TOP.\n\nTheirs.\n\nMine.');
    });

    it.each<[string, (view: EditorView) => void, string]>([
      ['a click on the caret\'s own place', () => { fireEvent.mouseDown(content()); }, 'Theirs.\nMine.'],
      ['a move away and back', (view) => { cursorLineUp(view); cursorDocEnd(view); }, 'Theirs.\nMine.'],
      ['Backspace', (view) => { deleteCharBackward(view); }, 'Theirs.Mine.'],
    ])('adds none once the user has chosen the place, by %s', (_name, choose, written) => {
      /* The test's page has no layout for CodeMirror to find a click in. */
      const { view, text, joinText } = pauseAtEnd('Top.\n\n', { extensions: [Prec.highest(EditorView.domEventHandlers({ mousedown: () => true }))] });
      joinText('Top.\n\nTheirs.\n');
      choose(view);
      typeText('Mine.');
      expect(text()).toBe(`Top.\n\n${written}`);
    });

    it('takes a click for one only where a join put text', () => {
      const onUpdate = vi.fn();
      const { joinText } = pauseAtEnd('Top.\n\n', { extensions: [
        Prec.highest(EditorView.domEventHandlers({ mousedown: () => true })), EditorView.updateListener.of(onUpdate),
      ] });
      onUpdate.mockClear();
      fireEvent.mouseDown(content());
      expect(onUpdate).not.toHaveBeenCalled();
      joinText('Top.\n\nTheirs.\n');
      fireEvent.mouseDown(content());
      expect(onUpdate).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['under the line that was above the caret, with new words', 'Top.\n', 'Their top.\n', 'Their top.\nMine.'],
      ['at the end of a line of the user\'s with new words', 'Top.', 'Their top.', 'Their top.Mine.'],
    ])('adds none %s', (_name, initialText, theirs, written) => {
      const { text, joinText } = pauseAtEnd(initialText);
      joinText(theirs);
      typeText('Mine.');
      expect(text()).toBe(written);
    });

    it('adds none in code', () => {
      const { view, text, join } = open('```\n\n```');
      view.dispatch({ selection: { anchor: 4 }, userEvent: 'select' });
      join(change('```', '\nTheirs.', { after: true }));
      typeText('Mine.');
      expect(text()).toBe('```\nTheirs.\nMine.\n```');
    });

    it('adds none on a blank first line with a change below it', () => {
      const { text, join } = open('\nEnd.');
      join(change('End', 'Their end'));
      typeText('Mine.');
      expect(text()).toBe('Mine.\nTheir end.');
    });

    it('adds none for text typed over a selection that a join wrote into', () => {
      const { view, text, join } = open('Top.\n\nEnd.');
      view.dispatch({ selection: { anchor: 2, head: 5 }, userEvent: 'select' });
      join({ from: 4, to: 4, insert: Text.of(['', 'Theirs.']) });
      expect(text()).toBe('Top.\nTheirs.\n\nEnd.');
      typeText('M');
      typeText('ine.');
      expect(text()).toBe('ToMine.\nEnd.');
    });

    it.each([['', 'a\n\n', ''], ['\n', 'a\n\n', '\n']])('adds none at the top of %j once an undo has taken out all the text above', (initialText, typed, undone) => {
      const { view, text, join } = pauseAtEnd(initialText);
      typeText(typed);
      const end = view.state.doc.length;
      join({ from: end - 1, to: end, insert: Text.empty });
      undo(view);
      expect(text()).toBe(undone);
      typeText('Mine.');
      expect(text()).toBe(`${undone}Mine.`);
    });

    /* A page whose caret stands on a blank line at `^`, and a join that puts
       lines right under that one. */
    function pauseAt(marked: string, props: Partial<MarkdownEditorProps> = {}) {
      const opened = open(marked.replace('^', ''), props);
      const at = marked.indexOf('^');
      opened.view.dispatch({ selection: { anchor: at }, userEvent: 'select' });
      return {
        ...opened,
        joinBelow: (lines: readonly string[]) => opened.join({ from: at + 1, to: at + 1, insert: Text.of(lines) }),
      };
    }

    it('ends a paragraph of its own over joined text, as part of the first edit and its undo step', () => {
      const onChange = vi.fn();
      const { view, text, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.', { onChange });
      joinBelow(['Theirs.', '']);
      const joined = 'Top.\n\n\nTheirs.\n\nEnd.';
      expect(text()).toBe(joined);
      expect(view.state.selection.main.head).toBe(6);
      typeText('M');
      typeText('ine.');
      const written = 'Top.\n\nMine.\n\nTheirs.\n\nEnd.';
      expect(onChange.mock.calls).toEqual([[joined, 'join'], ['Top.\n\nM\n\nTheirs.\n\nEnd.', 'edit'], [written, 'edit']]);
      expect(view.state.selection.main.head).toBe(written.indexOf('Mine.') + 5);
      undo(view);
      expect(text()).toBe(joined);
      expect(undo(view)).toBe(false);
      redo(view);
      expect(text()).toBe(written);
      undo(view);
      typeText('Else.');
      expect(text()).toBe('Top.\n\nElse.\n\nTheirs.\n\nEnd.');
    });

    it.each<[string, () => void, string]>([
      ['pasted text', () => paste('Mine.\nMore.'), 'Mine.\nMore.\n\n'],
      ['pasted text that ends with a line break', () => paste('Mine.\n'), 'Mine.\n\n'],
      ['a word after a space', () => { typeText(' '); typeText('Mine.'); }, ' Mine.\n\n'],
      ['a word after Enter', () => { pressEnter(); typeText('Mine.'); }, '\nMine.\n\n'],
      ['a word and Enter', () => { typeText('Mine.'); pressEnter(); typeText('More.'); }, 'Mine.\nMore.\n\n'],
    ])('adds the one blank line under %s', (_name, write, written) => {
      const { text, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.');
      joinBelow(['Theirs.', '']);
      write();
      expect(text()).toBe(`Top.\n\n${written}Theirs.\n\nEnd.`);
    });

    it('adds one on each side of text between two joined paragraphs', () => {
      const { view, text, join } = pauseAt('Top.\n\n^\n\nEnd.');
      join({ from: 5, to: 5, insert: Text.of(['Over.']) }, { from: 7, to: 7, insert: Text.of(['Under.']) });
      const joined = 'Top.\nOver.\n\nUnder.\nEnd.';
      expect(text()).toBe(joined);
      typeText('Mine.');
      expect(text()).toBe('Top.\nOver.\n\nMine.\n\nUnder.\nEnd.');
      undo(view);
      expect(text()).toBe(joined);
      typeText('Else.');
      expect(text()).toBe('Top.\nOver.\n\nElse.\n\nUnder.\nEnd.');
    });

    it('parts the text from both lines when several joined ones took the caret\'s line', () => {
      const { text, join } = pauseAtEnd();
      join({ from: 6, to: 6, insert: Text.of(['One.', 'Two.']) });
      expect(text()).toBe('Top.\n\nOne.\nTwo.');
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nOne.\n\nMine.\n\nTwo.');
    });

    it('adds one below on the last line of a page', () => {
      const { text, join } = pauseAt('Top.\n^');
      join({ from: 5, to: 5, insert: Text.of(['', 'Theirs.']) });
      typeText('Mine.');
      expect(text()).toBe('Top.\nMine.\n\nTheirs.');
    });

    it.each([
      ['on the first line of a page', '^\nEnd.', 'Mine.\n\nTheirs.\nEnd.'],
      ['between two lines the user stood beside', 'Top.\n^\nEnd.', 'Top.\nMine.\n\nTheirs.\nEnd.'],
    ])('adds one below %s', (_name, marked, written) => {
      const { text, joinBelow } = pauseAt(marked);
      joinBelow(['Theirs.', '']);
      typeText('Mine.');
      expect(text()).toBe(written);
    });

    it('adds one below once a join has taken the blank lines out from under the caret', () => {
      const { text, join } = pauseAt('Top.\n\n^\n\n\nEnd.');
      join({ from: 7, to: 9, insert: Text.empty });
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nMine.\n\nEnd.');
    });

    it('still adds it below after a second join, which changes that line', () => {
      const { text, join, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.');
      joinBelow(['Theirs.', '']);
      join(change('Theirs', 'Their line'));
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nMine.\n\nTheir line.\n\nEnd.');
    });

    it.each([
      ['new words', { from: 7, to: 10, insert: Text.of(['Their end']) }, 'Their end.'],
      ['words in front', { from: 7, to: 7, insert: Text.of(['The ']) }, 'The End.'],
    ])('adds none over a line the user stood on top of, with %s', (_name, change, line) => {
      const { text, join } = pauseAt('Top.\n\n^\nEnd.');
      join(change);
      typeText('Mine.');
      expect(text()).toBe(`Top.\n\nMine.\n${line}`);
    });

    it.each<[string, (view: EditorView) => void]>([
      ['a click on the caret\'s own place', () => { fireEvent.mouseDown(content()); }],
      ['a move away and back', (view) => { cursorLineUp(view); view.dispatch({ selection: { anchor: 6 }, userEvent: 'select' }); }],
    ])('adds none below once the user has chosen the place, by %s', (_name, choose) => {
      const { view, text, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.', {
        extensions: [Prec.highest(EditorView.domEventHandlers({ mousedown: () => true }))],
      });
      joinBelow(['Theirs.', '']);
      choose(view);
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nMine.\nTheirs.\n\nEnd.');
    });

    it('adds none on either side once the user has chosen the place at the end of a joined line', () => {
      const { text, join } = pauseAtEnd('Top.\n\n', { extensions: [Prec.highest(EditorView.domEventHandlers({ mousedown: () => true }))] });
      join({ from: 6, to: 6, insert: Text.of(['One.', 'Two.']) });
      fireEvent.mouseDown(content());
      typeText(' Mine.');
      expect(text()).toBe('Top.\n\nOne. Mine.\nTwo.');
    });

    it('adds none below once the user has joined the line there to the caret\'s own', () => {
      const { view, text, joinBelow } = pauseAt('Top.\n\n^\nEnd.');
      joinBelow(['Theirs.', '']);
      deleteCharForward(view);
      typeText('Mine. ');
      expect(text()).toBe('Top.\n\nMine. Theirs.\nEnd.');
    });

    it('adds none below once other code has taken the joined text out again', () => {
      const { view, text, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.');
      joinBelow(['Theirs.', '']);
      view.dispatch({ changes: change('Theirs.', '') });
      typeText('Mine.');
      expect(text()).toBe('Top.\n\nMine.\n\n\nEnd.');
    });

    it('leaves the blank line below out once the user deletes it', () => {
      const { view, text, joinBelow } = pauseAt('Top.\n\n^\n\nEnd.');
      joinBelow(['Theirs.', '']);
      typeText('Mine.');
      deleteCharForward(view);
      typeText(' More.');
      expect(text()).toBe('Top.\n\nMine. More.\nTheirs.\n\nEnd.');
    });

    it('adds none for text that an undo brings back, and keeps its redo', async () => {
      const { view, text, joinText } = pauseAtEnd();
      typeText('Mine.');
      view.dispatch({ changes: change('Mine.', ''), userEvent: 'delete.selection', annotations: isolateHistory.of('full') });
      joinText('Top.\n\nTheirs.\n');
      undo(view);
      await Promise.resolve();
      expect(text()).toBe('Top.\n\nTheirs.\nMine.');
      redo(view);
      expect(text()).toBe('Top.\n\nTheirs.\n');
    });
  });

  describe('with another line break', () => {
    it.each<[string, LineSeparator, LineSeparator]>([
      ['LF to CRLF', '\n', '\r\n'],
      ['CRLF to LF', '\r\n', '\n'],
    ])('takes %s with the changes, and keeps the caret and the undo history', (_name, before, after) => {
      const onChange = vi.fn();
      const { editor } = renderEditor({ initialText: ['First.', 'Second.', ''].join(before), separator: before, onChange });
      const view = editorView();
      typeAt(6, ' Mine.');
      onChange.mockClear();
      editor().join({ changes: [change('Second.', 'Theirs.\nThird.')], separator: after });
      const joined = ['First. Mine.', 'Theirs.', 'Third.', ''].join(after);
      expect(editor().getText()).toBe(joined);
      expect(onChange.mock.calls).toEqual([[joined, 'join']]);
      expect(view.state.doc.lines).toBe(4);
      expect(view.state.selection.main.head).toBe('First. Mine.'.length);
      /* The undo takes back the typing, and the text keeps its new line break. */
      undo(view);
      expect(editor().getText()).toBe(['First.', 'Theirs.', 'Third.', ''].join(after));
      expect(onChange).toHaveBeenLastCalledWith(['First.', 'Theirs.', 'Third.', ''].join(after), 'edit');
      redo(view);
      expect(editor().getText()).toBe(joined);
    });

    it('reports a join that changes only the line break, since a save writes other text', () => {
      const onChange = vi.fn();
      const { editor } = renderEditor({ initialText: 'First.\nSecond.', onChange });
      const { doc } = editorView().state;
      editor().join({ changes: [], separator: '\r\n' });
      expect(onChange.mock.calls).toEqual([['First.\r\nSecond.', 'join']]);
      expect(editor().document()).toBe(doc);
      onChange.mockClear();
      editor().join({ changes: [], separator: '\r\n' });
      expect(onChange).not.toHaveBeenCalled();
    });

    it('takes the new line break for Enter and for pasted text and formatting', () => {
      const { editor } = renderEditor({ initialText: 'First.' });
      editor().join({ changes: [], separator: '\r\n' });
      typeAt(6, '');
      pressEnter();
      paste('one\ntwo');
      expect(editor().getText()).toBe('First.\r\none\r\ntwo');
      pressEnter();
      fireEvent.paste(content(), {
        clipboardData: { getData: (type: string) => (type === 'text/html' ? '<p><strong>three</strong></p><p>four</p>' : 'three\nfour') },
      });
      expect(editor().getText()).toBe('First.\r\none\r\ntwo\r\n**three**\r\n\r\nfour');
      expect(editorView().state.doc.lines).toBe(6);
    });

    it('keeps a stray CRLF whole once the text breaks lines with LF, and swaps a surrogate that leaves alone', () => {
      const { editor } = renderEditor({ initialText: 'First.\r\nSecond.', separator: '\r\n' });
      editor().join({ changes: [change('First.', 'First.\r')], separator: '\n' });
      expect(editor().getText()).toBe('First.\r\nSecond.');
      /* Typed after the return, the text goes before it. The surrogate is
         repaired where the first rule put it. */
      typeAt(7, ' Mine\ud83d');
      expect(editor().getText()).toBe('First. Mine\uFFFD\r\nSecond.');
    });
  });

  describe('beside an input method', () => {
    /* An input method's events and its change to the page's text, which
       CodeMirror reads from the DOM. */
    function compose(event: 'compositionstart' | 'compositionend') {
      content().dispatchEvent(new CompositionEvent(event, { bubbles: true }));
    }
    function composeText(text: string) {
      const line = content().querySelector('.cm-line');
      const node = document.createTreeWalker(line ?? content(), NodeFilter.SHOW_TEXT).nextNode();
      if (!(node instanceof globalThis.Text)) throw new Error('The line holds no text.');
      node.data = text;
    }
    /* The same on the line at `index`, which can be blank. */
    function composeOn(index: number, text: string) {
      const line = content().querySelectorAll('.cm-line')[index];
      if (!line) throw new Error(`The page has no line ${index}.`);
      line.textContent = text;
    }
    /* What the open document holds as each wait ends, in the order they end. */
    function waits(editor: MarkdownEditorHandle, names: readonly string[]): string[] {
      const ended: string[] = [];
      for (const name of names) void editor.settled().then(() => ended.push(`${name}: ${editor.document()?.toString() ?? 'closed'}`));
      return ended;
    }
    const pause = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });

    it('is settled at once when nothing composes', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      const ended = waits(editor(), ['one']);
      await Promise.resolve();
      expect(ended).toEqual(['one: Mine']);
    });

    it('waits for the composition\'s last change, which every waiter then finds in the document', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      compose('compositionstart');
      const ended = waits(editor(), ['one', 'two']);
      composeText('Mine \u65e5');
      await pause(60);
      expect(ended).toEqual([]);
      composeText('Mine \u65e5\u672c');
      compose('compositionend');
      expect(editor().document()?.toString()).toBe('Mine \u65e5');
      await pause(0);
      expect(ended).toEqual(['one: Mine \u65e5\u672c', 'two: Mine \u65e5\u672c']);
    });

    it('settles after a composition that ends with no change of its own', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      compose('compositionstart');
      const ended = waits(editor(), ['one']);
      compose('compositionend');
      await vi.waitFor(() => expect(ended).toEqual(['one: Mine']));
    });

    /* A page whose user pressed Enter at its end and paused, and what a join
       put above the caret since. */
    function joinedAboveCaret() {
      const opened = open('Top.\n\n');
      opened.view.dispatch({ selection: { anchor: opened.view.state.doc.length }, userEvent: 'select' });
      opened.joinText('Top.\n\nTheirs.\n');
      return opened;
    }

    it('gives composed text its blank line under joined text once the input method has finished, in one undo step', async () => {
      const { editor, view, text } = joinedAboveCaret();
      compose('compositionstart');
      composeOn(3, '\u65e5');
      await pause(60);
      expect(text()).toBe('Top.\n\nTheirs.\n\u65e5');
      composeOn(3, '\u65e5\u672c');
      compose('compositionend');
      const ended = waits(editor(), ['one']);
      await vi.waitFor(() => expect(ended).toHaveLength(1));
      expect(text()).toBe('Top.\n\nTheirs.\n\n\u65e5\u672c');
      undo(view);
      expect(text()).toBe('Top.\n\nTheirs.\n');
      redo(view);
      expect(text()).toBe('Top.\n\nTheirs.\n\n\u65e5\u672c');
    });

    it('gives composed text its blank line over joined text too, in one undo step', async () => {
      const { editor, view, text, join } = open('Top.\n\n\n\nEnd.');
      view.dispatch({ selection: { anchor: 6 }, userEvent: 'select' });
      join({ from: 7, to: 7, insert: Text.of(['Theirs.', '']) });
      compose('compositionstart');
      composeOn(2, '\u65e5');
      await pause(60);
      expect(text()).toBe('Top.\n\n\u65e5\nTheirs.\n\nEnd.');
      composeOn(2, '\u65e5\u672c');
      compose('compositionend');
      await editor().settled();
      await pause(0);
      expect(text()).toBe('Top.\n\n\u65e5\u672c\n\nTheirs.\n\nEnd.');
      undo(view);
      expect(text()).toBe('Top.\n\n\nTheirs.\n\nEnd.');
    });

    it('puts that blank line above the composed text when a join comes in the middle', async () => {
      const { text, join } = joinedAboveCaret();
      compose('compositionstart');
      composeOn(3, '\u65e5');
      await pause(0);
      join(change('Top', 'Their top'));
      compose('compositionend');
      await vi.waitFor(() => expect(text()).toBe('Their top.\n\nTheirs.\n\n\u65e5'));
    });

    it('adds no blank line for a composition that leaves no text', async () => {
      const { editor, text } = joinedAboveCaret();
      compose('compositionstart');
      composeOn(3, '\u65e5');
      await pause(0);
      composeOn(3, '');
      compose('compositionend');
      await editor().settled();
      expect(text()).toBe('Top.\n\nTheirs.\n');
    });

    it('lets the user delete the blank line above composed text', async () => {
      const { editor, view, text, join } = open('Top.\n\nMore.\n\n');
      cursorDocEnd(view);
      join(change('Top', 'Their top'), change('More', 'And more'));
      compose('compositionstart');
      composeOn(4, '\u65e5');
      compose('compositionend');
      await editor().settled();
      const { from } = change('\n\u65e5', '');
      view.dispatch({ changes: { from, to: from + 1 }, userEvent: 'delete.backward' });
      await pause(0);
      expect(text()).toBe('Their top.\n\nAnd more.\n\u65e5');
    });

    it('adds no blank line to composed code once the caret leaves it', async () => {
      const { editor, view, text, join } = open('```\n\n```');
      view.dispatch({ selection: { anchor: 4 }, userEvent: 'select' });
      join(change('```', '\nTheirs.', { after: true }));
      compose('compositionstart');
      composeOn(2, '\u65e5');
      compose('compositionend');
      await editor().settled();
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      await pause(0);
      expect(text()).toBe('```\nTheirs.\n\u65e5\n```');
    });

    /* A composition under way whose events never reach the page, as in Chrome
       on Android, where CodeMirror's EditContext takes them. The test says
       when it ends, and moves the clock. */
    function composeUnseen() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const composing = vi.spyOn(EditorView.prototype, 'compositionStarted', 'get').mockReturnValue(true);
      onTestFinished(() => {
        composing.mockRestore();
        vi.useRealTimers();
      });
      return composing;
    }

    it('settles after a composition whose end no event tells, and looks no more once no one waits', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      const composing = composeUnseen();
      expect(vi.getTimerCount()).toBe(0);
      const ended = waits(editor(), ['one', 'two']);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(ended).toEqual([]);
      composing.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(ended).toEqual(['one: Mine', 'two: Mine']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits a moment after the composition\'s end for its last change, and looks no more once that is in', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      const composing = composeUnseen();
      const ended = waits(editor(), ['one']);
      await vi.advanceTimersByTimeAsync(45);
      composing.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(15);
      expect(ended).toEqual([]);
      editorView().dispatch({ changes: { from: 4, insert: ' \u65e5' }, userEvent: 'input.type.compose' });
      await vi.advanceTimersByTimeAsync(0);
      expect(ended).toEqual(['one: Mine \u65e5']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits on when a second composition starts right after the first', async () => {
      const { editor } = renderEditor({ initialText: 'Mine' });
      compose('compositionstart');
      const ended = waits(editor(), ['one']);
      compose('compositionend');
      compose('compositionstart');
      await pause(80);
      expect(ended).toEqual([]);
      compose('compositionend');
      await vi.waitFor(() => expect(ended).toEqual(['one: Mine']));
    });

    it('settles every waiter when the editor closes in the middle of a composition', async () => {
      const { editor, unmount } = renderEditor({ initialText: 'Mine' });
      compose('compositionstart');
      const ended = waits(editor(), ['one', 'two']);
      unmount();
      await Promise.resolve();
      expect(ended).toEqual(['one: closed', 'two: closed']);
    });
  });

  describe('keeps the user\'s row in place on screen', () => {
    const ROW = 20;

    /* happy-dom lays nothing out, so this gives the open editor a layout:
       each line of the text is one row, inside the editor's own scroller,
       inside a column 100 px below the window's top. `own` and `column` are
       the heights they show, and each scrolls as far as its content reaches.
       `jump` is how far CodeMirror's own scroll moves the column, down and
       sideways, and the window. `grow` puts a widget of that height above
       the first line, as React does once its content is in. `measure` is
       CodeMirror's own measure, which scrolls by the height that came in
       above the text since the last one. It runs when one is due and a
       position is read, or else in the next frame. The focus is inside the
       text until `blur`, on an element of its own as a clash's button is:
       with the text itself focused, happy-dom tells CodeMirror of each new
       selection while it still updates. */
    function layOut({ own, column, jump = 0 }: { own: number; column: number; jump?: number }) {
      const view = editorView();
      const scroller = view.scrollDOM;
      const outer = view.dom.parentElement?.parentElement;
      if (!outer) throw new Error('The editor sits in no column.');
      let widget = 0;
      let unmeasured = 0;
      let due = false;
      const measure = () => {
        due = false;
        scroller.scrollTop += unmeasured;
        unmeasured = 0;
      };
      vi.spyOn(view, 'requestMeasure').mockImplementation(() => { due = true; });
      const textHeight = () => widget + view.state.doc.lines * ROW;
      const size = (element: HTMLElement, shown: () => number, content: () => number) => {
        let scrolled = 0;
        element.style.overflowY = 'auto';
        Object.defineProperties(element, {
          clientHeight: { configurable: true, get: shown },
          scrollHeight: { configurable: true, get: () => Math.max(shown(), content()) },
          scrollTop: {
            configurable: true,
            get: () => scrolled,
            set: (top: number) => { scrolled = Math.max(0, Math.min(top, content() - shown())); },
          },
        });
      };
      const ownHeight = () => Math.min(own, textHeight());
      size(scroller, ownHeight, textHeight);
      size(outer, () => column, () => ownHeight() + 1000);
      const boxes = new Map<Element, () => [number, number]>([
        [outer, () => [100, column]],
        [scroller, () => [100 - outer.scrollTop, ownHeight()]],
        [view.contentDOM, () => [100 - outer.scrollTop - scroller.scrollTop, textHeight()]],
      ]);
      for (const [element, box] of boxes) {
        element.getBoundingClientRect = () => {
          const [top, height] = box();
          return new DOMRect(0, top, 300, height);
        };
      }
      const textTop = () => view.contentDOM.getBoundingClientRect().top;
      const rowTop = (pos: number) => textTop() + widget + (view.state.doc.lineAt(pos).number - 1) * ROW;
      let laidOut = view.state.doc;
      vi.spyOn(view, 'coordsAtPos').mockImplementation((pos) => {
        if (laidOut !== view.state.doc) {
          laidOut = view.state.doc;
          outer.scrollTop += jump;
          outer.scrollLeft += jump;
          document.documentElement.scrollTop += jump;
        }
        if (due) measure();
        return { left: 0, right: 0, top: rowTop(pos), bottom: rowTop(pos) + ROW };
      });
      vi.spyOn(view, 'posAtCoords').mockImplementation(({ y }: { x: number; y: number }) =>
        view.state.doc.line(Math.floor((y - textTop()) / ROW) + 1).from);
      const grow = (height: number) => {
        widget += height;
        unmeasured += height;
      };
      const focus = vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => view.contentDOM.firstElementChild);
      const blur = () => focus.mockRestore();
      onTestFinished(blur);
      return { view, scroller, outer, rowTop, grow, measure, blur };
    }

    const PAGE = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join('\n');
    const threeLinesAbove = (): EditorJoin => ({ changes: [change('Line 2\n', 'x\nx\nx\n', { after: true })], separator: '\n' });
    const posOf = (text: string) => editorView().state.doc.toString().indexOf(text);

    /* The scrolls the join's own transaction asks CodeMirror for. */
    function join(editor: MarkdownEditorHandle, joined: EditorJoin) {
      const scrollIntoView = vi.spyOn(EditorView, 'scrollIntoView');
      const dispatch = vi.spyOn(editorView(), 'dispatch');
      editor.join(joined);
      const dispatched = dispatch.mock.calls.flat().flatMap(spec => [(spec as TransactionSpec).effects ?? []].flat());
      const asked = scrollIntoView.mock.calls.filter((_call, index) => dispatched.includes(scrollIntoView.mock.results[index].value));
      scrollIntoView.mockRestore();
      dispatch.mockRestore();
      return asked;
    }

    it('scrolls the editor\'s own scroller by what the caret\'s row moved, and puts the column and the window back', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer, rowTop } = layOut({ own: 200, column: 300, jump: 60 });
      scroller.scrollTop = 205;
      outer.scrollTop = 30;
      view.dispatch({ selection: { anchor: posOf('Line 15') + 3 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      const calls = join(editor(), threeLinesAbove());
      /* The margin counts from the top of the element that scrolls. */
      expect(calls).toEqual([[posOf('Line 15') + 3, { y: 'start', yMargin: top - 70 }]]);
      await Promise.resolve();
      expect(rowTop(posOf('Line 15'))).toBe(top);
      expect(scroller.scrollTop).toBe(265);
      expect([outer.scrollTop, outer.scrollLeft, document.documentElement.scrollTop]).toEqual([30, 0, 0]);
    });

    it('keeps the row when a widget\'s content comes in right after the join', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop, grow, measure } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      editor().join(threeLinesAbove());
      expect(rowTop(posOf('Line 15'))).toBe(top);
      grow(50);
      await Promise.resolve();
      expect(rowTop(posOf('Line 15'))).toBe(top);
      /* The next frame's measure finds nothing more to scroll by. */
      measure();
      expect(rowTop(posOf('Line 15'))).toBe(top);
    });

    it('keeps the row through two joins in a row, the second one taking most of the text away', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer, rowTop } = layOut({ own: 200, column: 300, jump: 60 });
      scroller.scrollTop = 600;
      outer.scrollTop = 30;
      view.dispatch({ selection: { anchor: posOf('Line 39') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 39'));
      editor().join(threeLinesAbove());
      editor().join({ changes: [{ from: 0, to: posOf('Line 25'), insert: Text.empty }], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 39'))).toBe(top);
      expect(outer.scrollTop).toBe(30);
    });

    it('leaves the scroll place alone once the text has changed again', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      editor().join(threeLinesAbove());
      view.dispatch({ changes: { from: 0, insert: 'x' } });
      scroller.scrollTop = 0;
      await Promise.resolve();
      expect(scroller.scrollTop).toBe(0);
    });

    it('scrolls the column by what the editor\'s own scroller can\'t give', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 25;
      outer.scrollTop = 50;
      view.dispatch({ selection: { anchor: posOf('Line 8') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 8'));
      join(editor(), { changes: [change('Line 1\nLine 2\nLine 3\n', '')], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 8'))).toBe(top);
      expect([scroller.scrollTop, outer.scrollTop]).toEqual([0, 15]);
    });

    it('keeps the row of a caret at the text\'s start when lines come in above it', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      join(editor(), { changes: [{ from: 0, to: 0, insert: Text.of(['x', 'x', 'x', '']) }], separator: '\n' });
      await Promise.resolve();
      expect(view.state.selection.main.head).toBe(posOf('Line 1'));
      expect(rowTop(posOf('Line 1'))).toBe(100);
      expect(scroller.scrollTop).toBe(60);
    });

    it('stays at the top when lines come in there and the focus is elsewhere', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { scroller, outer, grow, measure, blur } = layOut({ own: 200, column: 300, jump: 60 });
      blur();
      expect(join(editor(), { changes: [{ from: 0, to: 0, insert: Text.of(['x', 'x', 'x', '']) }], separator: '\n' })).toEqual([]);
      /* A label comes in over the first line. */
      grow(5);
      await Promise.resolve();
      measure();
      expect([scroller.scrollTop, outer.scrollTop, document.documentElement.scrollTop]).toEqual([0, 0, 0]);
    });

    it('keeps the first row on screen, and not the caret\'s, when the focus is elsewhere', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop, blur } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      blur();
      join(editor(), { changes: [change('Line 13\n', 'x\nx\nx\n', { after: true })], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 11'))).toBe(95);
      expect(scroller.scrollTop).toBe(205);
    });

    it('puts the scrollers back when CodeMirror can no longer place the row', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      outer.scrollTop = 30;
      const place = new DOMRect(0, 150, 1, ROW);
      /* CodeMirror scrolls the column as it lays the change out. */
      vi.spyOn(view, 'coordsAtPos').mockReturnValueOnce(place).mockImplementationOnce(() => {
        outer.scrollTop = 90;
        return null;
      }).mockReturnValue(null);
      editor().join(threeLinesAbove());
      await Promise.resolve();
      expect(view.state.doc.lines).toBe(43);
      expect([scroller.scrollTop, outer.scrollTop]).toEqual([205, 30]);
    });

    it('scrolls the column around an editor as tall as its text', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer, rowTop } = layOut({ own: Infinity, column: 300 });
      outer.scrollTop = 215;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      expect(join(editor(), threeLinesAbove())).toEqual([[posOf('Line 15'), { y: 'start', yMargin: top - 100 }]]);
      await Promise.resolve();
      expect(rowTop(posOf('Line 15'))).toBe(top);
      expect(outer.scrollTop).toBe(275);
      expect(scroller.scrollTop).toBe(0);
    });

    /* Lines 11 to 21 are on screen, and the top edge cuts line 11. */
    it.each<[string, string, string, number]>([
      ['above the screen, and lines come in between the two', 'Line 1', 'Line 2\n', 265],
      ['below the screen, and lines come in on it', 'Line 39', 'Line 12\n', 205],
      ['above the screen, and lines come in right at that row', 'Line 1', 'Line 10\n', 265],
    ])('keeps the first row on screen when the caret is %s', async (_name, caret, above, scrolled) => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf(caret) }, userEvent: 'select' });
      expect(rowTop(posOf('Line 11'))).toBe(95);
      join(editor(), { changes: [change(above, 'x\nx\nx\n', { after: true })], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 11'))).toBe(95);
      expect(scroller.scrollTop).toBe(scrolled);
    });

    /* Lines 11 to 21 are on screen, and the top edge cuts line 11. */
    it.each<[string, string, string, string, string]>([
      ['the caret\'s line and the ones around it are rewritten', 'Line 15', 'Line 14\nLine 15\nLine 16', 'x\nx\nx\nx\nx', 'Line 11'],
      ['the caret\'s line goes with all the lines over it', 'Line 15', 'Line 9\nLine 10\nLine 11\nLine 12\nLine 13\nLine 14\nLine 15\n', '', 'Line 16'],
      ['the caret is off screen and the first row goes', 'Line 1', 'Line 11\nLine 12\n', '', 'Line 13'],
      ['the caret is off screen and the first row is reworded', 'Line 1', 'ine 11', 'ong x\nx', 'Line 12'],
    ])('keeps the first row that a join leaves alone when %s', async (_name, caret, find, insert, row) => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf(caret) + 3 }, userEvent: 'select' });
      const top = rowTop(posOf(row));
      join(editor(), { changes: [change('Line 2\n', 'y\ny\n', { after: true }), change(find, insert)], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf(row))).toBe(top);
    });

    it('keeps the caret\'s row when a part of its line changes', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') + 7 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      join(editor(), { changes: [change('Line 14\nLine', 'x\nx\nx\nTheir line')], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Their line 15'))).toBe(top);
    });

    it('keeps the row of a caret on a blank line that goes', async () => {
      const { editor } = renderEditor({ initialText: PAGE.replace('Line 15\n', '\n') });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 16') - 1 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 16') - 1);
      join(editor(), { changes: [change('Line 13\nLine 14\n\n', '')], separator: '\n' });
      await Promise.resolve();
      expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('Line 16');
      expect(rowTop(posOf('Line 16'))).toBe(top);
    });

    it('keeps the first row when lines come in right under it', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 11'));
      join(editor(), { changes: [change('Line 11', '\nx\nx', { after: true })], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 11'))).toBe(top);
    });

    it('holds a blank first row by the first line with text under it', async () => {
      const { editor } = renderEditor({ initialText: PAGE.replace('Line 11\n', '\n') });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 13'));
      join(editor(), { changes: [change('\nLine 12\n', 'x\nx\nx\nx\n')], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 13'))).toBe(top);
    });

    it('holds the first row on screen of a line that begins above it', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 200;
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      vi.spyOn(view, 'posAtCoords').mockReturnValue(posOf('Line 11') + 5);
      const { doc } = view.state;
      const asked = join(editor(), threeLinesAbove());
      expect(asked).toEqual([[doc.toString().indexOf('Line 11') + 5 + 'x\nx\nx\n'.length, expect.anything()]]);
    });

    it('gives the first row\'s place to what comes after it when a join leaves no line on screen alone', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 200;
      view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
      const from = posOf('Line 11');
      join(editor(), { changes: [{ from, to: posOf('Line 30'), insert: Text.empty }], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 30'))).toBe(100);
    });

    it('joins a new text in place of a page\'s only line', () => {
      const { editor } = renderEditor({ initialText: 'Line 1' });
      layOut({ own: 200, column: 300 });
      join(editor(), { changes: [change('Line 1', 'Theirs.')], separator: '\n' });
      expect(editor().getText()).toBe('Theirs.');
    });

    it('keeps the caret\'s row through a change of the user\'s own that replaces its line', async () => {
      renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      const { from, to } = change('Line 14\nLine 15', '');
      dispatchInPlace(view, { changes: { from, to, insert: 'x\nx\nx\nTheirs' }, selection: { anchor: from + 6 }, userEvent: 'input' });
      await Promise.resolve();
      expect(view.state.sliceDoc(from + 6, from + 12)).toBe('Theirs');
      expect(rowTop(from + 6)).toBe(top);
    });

    it('keeps the selected words in place while the user writes a note on them', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop, blur } = layOut({ own: 200, column: 300 });
      blur();
      const note = view.dom.appendChild(document.createElement('textarea'));
      const focus = vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => note);
      onTestFinished(() => focus.mockRestore());
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      join(editor(), { changes: [change('Line 13\n', 'x\nx\nx\n', { after: true })], separator: '\n' });
      expect(rowTop(posOf('Line 15'))).toBe(top);
    });

    /* Line 30 is the first text under a widget that fills the screen. */
    it('brings the text under a widget that fills the screen into view as the user closes it, and leaves it there through a join', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      view.dispatch({ selection: { anchor: posOf('Line 40') }, userEvent: 'select' });
      scroller.scrollTop = 100;
      vi.spyOn(view, 'posAtCoords').mockReturnValue(posOf('Line 30'));
      const top = rowTop(posOf('Line 30'));
      join(editor(), threeLinesAbove());
      expect(rowTop(posOf('Line 30'))).toBe(top);
      vi.spyOn(view, 'posAtCoords').mockReturnValue(posOf('Line 30'));
      dispatchInPlace(view, { effects: [] });
      await Promise.resolve();
      expect(rowTop(posOf('Line 30'))).toBe(100);
    });

    it('puts the caret\'s row and everything that scrolls around it back once the editor shows again', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer, rowTop, grow } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      outer.scrollTop = 30;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      const putBack = editor().keepPlace();
      scroller.scrollTop = 0;
      outer.scrollTop = 0;
      grow(20);
      putBack();
      expect(rowTop(posOf('Line 15'))).toBe(top);
      expect(outer.scrollTop).toBe(30);
      expect(scroller.scrollTop).toBe(225);
    });

    it('puts back only what scrolls around the editor once its text has changed', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, outer } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      outer.scrollTop = 30;
      const putBack = editor().keepPlace();
      view.dispatch({ changes: { from: 0, to: posOf('Line 9'), insert: '' } });
      scroller.scrollTop = 0;
      outer.scrollTop = 0;
      putBack();
      expect([scroller.scrollTop, outer.scrollTop]).toEqual([205, 30]);
    });

    it('puts what scrolls around the editor back when no row of it was on screen', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, outer } = layOut({ own: 200, column: 300 });
      outer.scrollTop = 500;
      const putBack = editor().keepPlace();
      outer.scrollTop = 0;
      vi.spyOn(view, 'coordsAtPos').mockImplementation(() => { throw new Error('No row to read.'); });
      putBack();
      expect(outer.scrollTop).toBe(500);
    });

    /* A line of 60 px comes over the editor. In a page, whose editor has a
       scroller of its own, it takes the top of the editor's box. */
    function lineOver(scroller: HTMLElement) {
      const { height } = scroller.getBoundingClientRect();
      const text = editorView().contentDOM;
      const before = text.getBoundingClientRect.bind(text);
      scroller.getBoundingClientRect = () => new DOMRect(0, 160, 300, height - 60);
      text.getBoundingClientRect = () => new DOMRect(0, before().top + 60, 300, before().height);
    }

    it.each<[string, number, number]>([
      ['stays where it is on screen', 205, 175],
      ['comes out from under a line that covers it', 275, 160],
      ['shows as much as it did when the top edge cut it', 285, 155],
    ])('the caret\'s row %s', (_name, scrolled, top) => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = scrolled;
      view.dispatch({ selection: { anchor: posOf('Line 15') }, userEvent: 'select' });
      const putBack = editor().keepPlace();
      lineOver(scroller);
      putBack();
      expect(rowTop(posOf('Line 15'))).toBe(top);
    });

    it('moves the first row a reader sees down with a line that comes over the text, and back up as it goes', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { scroller, rowTop, blur } = layOut({ own: 200, column: 300 });
      blur();
      scroller.scrollTop = 205;
      const top = rowTop(posOf('Line 11'));
      const boxes = [scroller, editorView().contentDOM].map(element => ({ element, box: element.getBoundingClientRect }));
      const putBack = editor().keepPlace();
      lineOver(scroller);
      putBack();
      expect(rowTop(posOf('Line 11'))).toBe(top + 60);
      const putBackUp = editor().keepPlace();
      for (const { element, box } of boxes) element.getBoundingClientRect = box;
      putBackUp();
      expect(rowTop(posOf('Line 11'))).toBe(top);
      expect(scroller.scrollTop).toBe(205);
    });

    it.each([[true, 60], [false, 0]])('scrolls a text at its start under a line only with the caret in it: %s', (focused, scrolled) => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, blur } = layOut({ own: 200, column: 300 });
      view.dispatch({ selection: { anchor: posOf('Line 5') }, userEvent: 'select' });
      if (!focused) blur();
      const putBack = editor().keepPlace();
      lineOver(scroller);
      putBack();
      expect(scroller.scrollTop).toBe(scrolled);
    });

    it('keeps the caret\'s row when a paragraph is added right after the caret', async () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view, scroller, rowTop } = layOut({ own: 200, column: 300 });
      scroller.scrollTop = 205;
      view.dispatch({ selection: { anchor: posOf('Line 15') + 7 }, userEvent: 'select' });
      const top = rowTop(posOf('Line 15'));
      join(editor(), { changes: [change('Line 15', '\n\nTheirs.', { after: true })], separator: '\n' });
      await Promise.resolve();
      expect(rowTop(posOf('Line 15'))).toBe(top);
      expect(scroller.scrollTop).toBe(205);
    });

    it('scrolls nothing when nothing can scroll', async () => {
      const { editor } = renderEditor({ initialText: 'Line 1\nLine 2\nLine 3' });
      const { scroller, outer } = layOut({ own: 200, column: 2000 });
      join(editor(), { changes: [change('Line 1', '\nTheirs.', { after: true })], separator: '\n' });
      await Promise.resolve();
      expect(editor().getText()).toBe('Line 1\nTheirs.\nLine 2\nLine 3');
      expect([scroller.scrollTop, outer.scrollTop]).toEqual([0, 0]);
    });

    it('asks for no scroll in an editor with no layout, as one that is hidden', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view } = layOut({ own: 200, column: 300 });
      view.contentDOM.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
      expect(join(editor(), threeLinesAbove())).toEqual([]);
      expect(view.state.doc.lines).toBe(43);
    });

    it('joins, and asks for no scroll, when CodeMirror can place no row', () => {
      const { editor } = renderEditor({ initialText: PAGE });
      const { view } = layOut({ own: 200, column: 300 });
      vi.spyOn(view, 'coordsAtPos').mockReturnValue(null);
      expect(join(editor(), threeLinesAbove())).toEqual([]);
      expect(view.state.doc.lines).toBe(43);
    });
  });

  it('draws what another writer adds right after the user\'s caret as it reads', () => {
    const { editor } = renderEditor({ initialText: 'Mine.\n\nEnd.', livePreview });
    typeAt(5, '!');
    editor().join({ changes: [change('Mine.!', '\n\n## Head\n\nSome **bold** text.', { after: true })], separator: '\n' });
    expect(Array.from(content().querySelectorAll('.cm-line'), line => line.textContent))
      .toEqual(['Mine.!', '', 'Head', '', 'Some bold text.', '', 'End.']);
    expect(editorView().state.selection.main.head).toBe(6);
  });

  it('leaves the marks and the table the user\'s caret opened open, with the caret in its place', () => {
    const { editor } = renderEditor({ initialText: 'Some **bold** text.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd.', livePreview });
    const view = editorView();
    const shown = () => Array.from(content().querySelectorAll('.cm-line'), line => line.textContent);
    view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
    ensureSyntaxTree(view.state, view.state.doc.length, 5_000);
    view.dispatch({ selection: { anchor: 9 }, userEvent: 'select' });
    expect(shown()).toEqual(['Some **bold** text.', '', '', 'End.']);
    editor().join({ changes: [change('Some', 'Their'), change('End', 'Their end')], separator: '\n' });
    expect(shown()).toEqual(['Their **bold** text.', '', '', 'Their end.']);
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toBe('Their **bo');

    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('| 1') + 3 }, userEvent: 'select' });
    const table = ['| a | b |', '|---|---|', '| 1 | 2 |'];
    expect(shown()).toEqual(['Their bold text.', '', ...table, '', 'Their end.']);
    editor().join({ changes: [change('Their', 'Our'), change('| 2', '| 3')], separator: '\n' });
    expect(shown()).toEqual(['Our bold text.', '', '| a | b |', '|---|---|', '| 1 | 3 |', '', 'Their end.']);
    typeText('0');
    expect(editor().getText()).toContain('| 10 | 3 |');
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
    expect(onChange).toHaveBeenCalledWith('Body!', 'edit');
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

  /* The old tree read the block's lines as a rule and a heading, since
     front matter opens only at the text's start. */
  it('reads a block as front matter once an edit deletes all the text above it', () => {
    renderEditor({ initialText: 'Intro\n\n---\ntitle: x\n---\n\nBody', frontmatter: true });
    expect(topBlocks()).toEqual(['Paragraph 0-5', 'HorizontalRule 7-10', 'SetextHeading2 11-23', 'Paragraph 25-29']);

    editorView().dispatch({ changes: { from: 0, to: 7 }, userEvent: 'delete.selection' });

    expect(topBlocks()).toEqual(['Frontmatter 0-16', 'Paragraph 18-22']);
    expect(headingLinesOf()).toEqual(outlineLines());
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
