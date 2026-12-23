import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, type ChangeSpec } from '@codemirror/state';

import { userCaret } from './caretSpan';
import { buildLines } from './lineStyles';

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
