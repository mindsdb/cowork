import { afterEach, describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, type ChangeSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import { userCaret } from './caretSpan';
import { buildLines, lineStyles } from './lineStyles';

/* The state with its whole text parsed: a transaction that changes nothing
   takes the tree ensureSyntaxTree finished. */
function parsed(state: EditorState): EditorState {
  if (!ensureSyntaxTree(state, state.doc.length, 5_000)) throw new Error('The text did not parse.');
  return state.update({}).state;
}

function stateOf(text: string): EditorState {
  return parsed(EditorState.create({
    doc: text, extensions: [markdown({ base: markdownLanguage, addKeymap: false }), userCaret],
  }));
}

function edited(state: EditorState, changes: ChangeSpec): EditorState {
  return parsed(state.update({ changes, userEvent: 'input.type' }).state);
}

/* The state with the user's caret put at `pos` by a click. */
function clicked(state: EditorState, pos: number): EditorState {
  return state.update({ selection: { anchor: pos }, userEvent: 'select.pointer' }).state;
}

/* Each line's classes, by line number, for the lines that have any. */
function lineClasses(state: EditorState): Record<number, string> {
  const classes: Record<number, string> = {};
  const set = buildLines(state, [{ from: 0, to: state.doc.length }]);
  for (let cursor = set.iter(); cursor.value; cursor.next()) {
    classes[state.doc.lineAt(cursor.from).number] = String(cursor.value.spec.class).split(' ').sort().join(' ');
  }
  return classes;
}

describe('buildLines', () => {
  it('sizes ATX headings by level and leaves body lines alone', () => {
    const state = stateOf('# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n\nBody\n');
    expect(lineClasses(state)).toEqual({
      1: 'cm-lp-h1', 2: 'cm-lp-h2', 3: 'cm-lp-h3', 4: 'cm-lp-h4', 5: 'cm-lp-h5', 6: 'cm-lp-h6', 7: 'cm-lp-gap',
    });
  });

  it('sizes a setext heading\'s text lines and leaves its underline at the body size', () => {
    const state = stateOf('Title\nover two\n===\n\nSub\n---\n');
    expect(lineClasses(state)).toEqual({ 1: 'cm-lp-h1', 2: 'cm-lp-h1', 4: 'cm-lp-gap', 5: 'cm-lp-h2' });
  });

  it('marks quotes, list items by depth, code blocks and rules', () => {
    const state = stateOf('> quoted\n> more\n\n- one\n  - two\n1. three\n\n```js\nx\n```\n\n    indented\n\n***\n');
    expect(lineClasses(state)).toEqual({
      1: 'cm-lp-quote',
      2: 'cm-lp-quote',
      3: 'cm-lp-gap',
      4: 'cm-lp-li cm-lp-li-1 cm-lp-li-start',
      5: 'cm-lp-li cm-lp-li-2 cm-lp-li-start',
      6: 'cm-lp-li cm-lp-li-1 cm-lp-li-start',
      7: 'cm-lp-gap',
      8: 'cm-lp-code cm-lp-code-first',
      9: 'cm-lp-code',
      10: 'cm-lp-code cm-lp-code-last',
      11: 'cm-lp-gap',
      12: 'cm-lp-code cm-lp-code-first cm-lp-code-last',
      13: 'cm-lp-gap',
      14: 'cm-lp-hr',
    });
  });

  it('gives a line in a quoted list both classes', () => {
    expect(lineClasses(stateOf('> - item\n'))).toEqual({ 1: 'cm-lp-li cm-lp-li-1 cm-lp-li-start cm-lp-quote' });
  });

  it('marks blank lines between blocks as gaps, and not the first line, the last line or a code block\'s', () => {
    const state = stateOf('\nText.\n\n\n## Head\n\n```\na\n\nb\n```\n\nEnd.\n');
    expect(lineClasses(state)).toEqual({
      3: 'cm-lp-gap',
      4: 'cm-lp-gap',
      5: 'cm-lp-h2',
      6: 'cm-lp-gap',
      7: 'cm-lp-code cm-lp-code-first',
      8: 'cm-lp-code',
      9: 'cm-lp-code',
      10: 'cm-lp-code',
      11: 'cm-lp-code cm-lp-code-last',
      12: 'cm-lp-gap',
    });
  });

  it('spaces tight items and leaves a loose list\'s blank line as the gap', () => {
    const state = stateOf('- one\n  more\n- two\n- three\n\n- four\n');
    expect(lineClasses(state)).toEqual({
      1: 'cm-lp-li cm-lp-li-1 cm-lp-li-start',
      2: 'cm-lp-li cm-lp-li-1 cm-lp-li-gap',
      3: 'cm-lp-li cm-lp-li-1 cm-lp-li-gap cm-lp-li-start',
      4: 'cm-lp-li cm-lp-li-1 cm-lp-li-start',
      5: 'cm-lp-gap',
      6: 'cm-lp-li cm-lp-li-1 cm-lp-li-start',
    });
  });

  it('styles only the lines inside the ranges it is given', () => {
    const state = stateOf('# One\n\n# Two\n');
    const set = buildLines(state, [{ from: state.doc.line(3).from, to: state.doc.length }]);
    const starts: number[] = [];
    for (let cursor = set.iter(); cursor.value; cursor.next()) starts.push(cursor.from);
    expect(starts).toEqual([state.doc.line(3).from]);
  });
});

describe('a heading that stops being one', () => {
  const PAGE = '# One\n\nTitle\n=====\n\nBody\n';

  it('loses its class when its hash is deleted', () => {
    const state = edited(stateOf(PAGE), { from: 0, to: 1 });
    expect(state.doc.line(1).text).toBe(' One');
    expect(lineClasses(state)[1]).toBeUndefined();
  });

  it('loses its class when text goes before its hash', () => {
    const state = edited(stateOf(PAGE), { from: 0, insert: 'x' });
    expect(state.doc.line(1).text).toBe('x# One');
    expect(lineClasses(state)[1]).toBeUndefined();
  });

  it('loses its class when a setext underline is deleted', () => {
    const state = stateOf(PAGE);
    expect(lineClasses(state)[3]).toBe('cm-lp-h1');
    const underline = state.doc.line(4);
    const next = edited(state, { from: underline.from, to: underline.to });
    expect(next.doc.line(3).text).toBe('Title');
    expect(lineClasses(next)[3]).toBeUndefined();
  });

  it('takes the class when a hash is typed', () => {
    const state = edited(stateOf(PAGE), { from: stateOf(PAGE).doc.line(6).from, insert: '## ' });
    expect(lineClasses(state)[6]).toBe('cm-lp-h2');
  });
});

describe('a blank line under the caret', () => {
  const PAGE = 'Para one.\n\nPara two.\n\nPara three.\n';

  it('keeps its full height while every other blank line stays a gap', () => {
    const state = stateOf(PAGE);
    const next = clicked(state, state.doc.line(2).from);
    expect(lineClasses(next)).toEqual({ 4: 'cm-lp-gap' });
    expect(next.doc.toString()).toBe(PAGE);
  });

  it('takes its gap back when the caret leaves it', () => {
    const state = stateOf(PAGE);
    const on = clicked(state, state.doc.line(2).from);
    const off = clicked(on, on.doc.line(3).from);
    expect(lineClasses(off)).toEqual({ 2: 'cm-lp-gap', 4: 'cm-lp-gap' });
  });

  it('keeps its full height when Enter at a paragraph\'s end makes it', () => {
    const state = stateOf('Para one.\n\nPara two.\n');
    const end = state.doc.line(1).to;
    const next = parsed(state.update({ changes: { from: end, insert: '\n' }, selection: { anchor: end + 1 }, userEvent: 'input' }).state);
    expect(next.doc.toString()).toBe('Para one.\n\n\nPara two.\n');
    expect(next.doc.lineAt(next.selection.main.head).number).toBe(2);
    expect(lineClasses(next)).toEqual({ 3: 'cm-lp-gap' });
  });

  it('keeps its full height with the caret anywhere on a line of spaces', () => {
    const state = stateOf('Para one.\n   \nPara two.\n');
    expect(lineClasses(state)).toEqual({ 2: 'cm-lp-gap' });
    expect(lineClasses(clicked(state, state.doc.line(2).from + 2))).toEqual({});
  });

  it('keeps its full height where a selection starts or ends', () => {
    const state = stateOf(PAGE);
    const next = state.update({
      selection: { anchor: state.doc.line(2).from, head: state.doc.line(3).to }, userEvent: 'select',
    }).state;
    expect(lineClasses(next)).toEqual({ 4: 'cm-lp-gap' });
  });

  it('stays a gap under a selection that only passes over it, as Select All makes', () => {
    const state = stateOf(PAGE);
    const all = state.update({ selection: { anchor: 0, head: state.doc.length }, userEvent: 'select' }).state;
    expect(lineClasses(all)).toEqual({ 2: 'cm-lp-gap', 4: 'cm-lp-gap' });
    const across = state.update({ selection: { anchor: 4, head: state.doc.line(3).from + 4 }, userEvent: 'select' }).state;
    expect(lineClasses(across)).toEqual({ 2: 'cm-lp-gap', 4: 'cm-lp-gap' });
  });

  it('stays a gap while code, not the user, puts the caret on it', () => {
    const state = stateOf(PAGE);
    const next = state.update({ selection: { anchor: state.doc.line(2).from } }).state;
    expect(lineClasses(next)).toEqual({ 2: 'cm-lp-gap', 4: 'cm-lp-gap' });
  });
});

describe('a gap line in the editor', () => {
  const PAGE = 'Para one.\n\nPara two.\n';
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
  });

  function mount(): EditorView {
    const parent = document.createElement('div');
    document.body.append(parent);
    view = new EditorView({
      state: parsed(EditorState.create({
        doc: PAGE, extensions: [markdown({ base: markdownLanguage, addKeymap: false }), userCaret, lineStyles],
      })),
      parent,
    });
    return view;
  }

  function lineElement(editor: EditorView, number: number): HTMLElement {
    const { node } = editor.domAtPos(editor.state.doc.line(number).from);
    const element = (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>('.cm-line');
    if (!element) throw new Error(`Line ${number} has no element.`);
    return element;
  }

  function click(editor: EditorView, pos: number): void {
    editor.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' });
  }

  it('keeps a click\'s caret on the line and the text unchanged, and the gap returns when the caret leaves', () => {
    const editor = mount();
    expect(lineElement(editor, 2).classList.contains('cm-lp-gap')).toBe(true);
    click(editor, editor.state.doc.line(2).from);
    expect(editor.state.doc.toString()).toBe(PAGE);
    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);
    expect(lineElement(editor, 2).classList.contains('cm-lp-gap')).toBe(false);
    click(editor, editor.state.doc.line(1).to);
    expect(lineElement(editor, 2).classList.contains('cm-lp-gap')).toBe(true);
  });

  it('holds text composed on the caret\'s blank line at the full height', () => {
    const editor = mount();
    click(editor, editor.state.doc.line(2).from);
    Object.defineProperty(editor, 'composing', { configurable: true, get: () => true });
    const at = editor.state.doc.line(2).from;
    editor.dispatch({ changes: { from: at, insert: '\u3042' }, selection: { anchor: at + 1 }, userEvent: 'input.type.compose' });
    expect(editor.state.doc.line(2).text).toBe('\u3042');
    expect(lineElement(editor, 2).classList.contains('cm-lp-gap')).toBe(false);
  });
});
