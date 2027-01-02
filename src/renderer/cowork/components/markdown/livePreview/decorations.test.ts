import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { ChangeSpec, EditorState } from '@codemirror/state';
import { EditorView, type Decoration, type DecorationSet } from '@codemirror/view';

/* The diagram draws in a srcdoc iframe that falls back to its source on a
   timeout; a plain box keeps these tests about the decorations. */
vi.mock('../../../factory/library/mermaid/LibraryMermaid', async () => {
  const { createElement: element } = await import('react');
  return { LibraryMermaid: ({ children }: { children: ReactNode }) => element('div', null, children) };
});
vi.mock('../../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import MarkdownEditor from '../MarkdownEditor';
import { splitFileText, wellFormed } from '../markdownEditorText';
import { livePreview } from '.';
import { liveBlocks } from './blocks';
import { PREVIEW_FIXTURES, type PreviewFixture } from './fixtures';
import { buildInline } from './inlineMarks';
import { buildLines } from './lineStyles';
import { mathRanges } from './mathSpans';
import { InlineImageWidget } from './widgets';

/* Fixtures up to this long are checked with the caret at every position;
   longer ones with the caret at every line start and line end. */
const EVERY_POSITION_UP_TO = 600;
const HEADING_CLASS = /\bcm-lp-h[1-6]\b/;

interface Placed {
  from: number;
  to: number;
  value: Decoration;
}

/* The decoration sets live preview draws for a state, over the whole text. */
interface PreviewSets {
  inline: DecorationSet;
  lines: DecorationSet;
  blocks: DecorationSet;
}

/* The editor's state for the text, with the same extensions a Library page
   opens with: the editor is mounted once to build it, and every check below
   works on states derived from it, with no view. The parse runs to the
   text's end first. */
function openState(text: string): EditorState {
  const file = splitFileText(text);
  render(createElement(MarkdownEditor, {
    initialText: file.text, separator: file.separator, docKey: 'pg_1', onChange: vi.fn(), onSave: vi.fn(),
    ariaLabel: 'Markdown', frontmatter: true, livePreview,
  }));
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  const { state } = view;
  cleanup();
  return parsed(state);
}

/* The state with its whole text parsed: a transaction that changes nothing
   takes the tree that ensureSyntaxTree finished. */
function parsed(state: EditorState): EditorState {
  if (!ensureSyntaxTree(state, state.doc.length, 5_000)) throw new Error('The text did not parse.');
  return state.update({}).state;
}

function withUserCaret(state: EditorState, pos: number): EditorState {
  return state.update({ selection: { anchor: pos }, userEvent: 'select.pointer' }).state;
}

function edited(state: EditorState, changes: ChangeSpec): EditorState {
  return parsed(state.update({ changes, userEvent: 'input.type' }).state);
}

function previewSets(state: EditorState): PreviewSets {
  const whole = [{ from: 0, to: state.doc.length }];
  return { inline: buildInline(state, whole), lines: buildLines(state, whole), blocks: state.field(liveBlocks) };
}

function placed(set: DecorationSet): Placed[] {
  const all: Placed[] = [];
  for (let cursor = set.iter(); cursor.value; cursor.next()) all.push({ from: cursor.from, to: cursor.to, value: cursor.value });
  return all;
}

/* A line decoration: zero-length, no widget, placed at a line's start. */
function isLine({ from, to, value }: Placed): boolean {
  return value.point && from === to && !value.spec.widget;
}

/* A decoration that hides text or draws in its place. */
function hidesText({ from, to, value }: Placed): boolean {
  return value.point && (to > from || Boolean(value.spec.widget));
}

function lineClass({ value }: Placed): string {
  return String(value.spec.class ?? value.spec.attributes?.class ?? '');
}

/* The position falls between the halves of a surrogate pair. */
function splitsSurrogatePair(state: EditorState, pos: number): boolean {
  if (pos <= 0 || pos >= state.doc.length) return false;
  const before = state.sliceDoc(pos - 1, pos).charCodeAt(0);
  const after = state.sliceDoc(pos, pos + 1).charCodeAt(0);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/* The position falls between a CR and an LF inside one line. A line's own
   edges may sit beside the break, which a stray CR at a line's end or a
   stray LF at a line's start makes into a CRLF in the file: there the CR or
   the LF stays inside the range that holds its line. */
function splitsCrlf(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  if (pos === line.from || pos === line.to) return false;
  return state.sliceDoc(pos - 1, pos) === '\r' && state.sliceDoc(pos, pos + 1) === '\n';
}

/* Every way a decoration set could break the text's drawing, as messages;
   none means the sets are sound for this state. */
function problems(state: EditorState, sets: PreviewSets): string[] {
  const found: string[] = [];
  const { doc } = state;
  const each = (kind: keyof PreviewSets, check: (deco: Placed) => string | null) => {
    for (const deco of placed(sets[kind])) {
      const problem = check(deco);
      if (problem) found.push(`${kind} ${deco.from}-${deco.to}: ${problem}`);
    }
  };
  for (const kind of ['inline', 'lines', 'blocks'] as const) {
    each(kind, ({ from, to }) => {
      if (from < 0 || to > doc.length || from > to) return 'outside the text';
      if ([from, to].some(pos => splitsSurrogatePair(state, pos))) return 'splits a surrogate pair';
      if ([from, to].some(pos => splitsCrlf(state, pos))) return 'splits a CRLF';
      return null;
    });
  }
  for (const kind of ['inline', 'lines'] as const) {
    each(kind, deco => {
      if (isLine(deco)) return deco.from === doc.lineAt(deco.from).from ? null : 'line decoration off a line start';
      return doc.lineAt(deco.from).number === doc.lineAt(deco.to).number ? null : 'crosses a line break';
    });
  }
  each('blocks', deco => {
    if (isLine(deco)) return deco.from === doc.lineAt(deco.from).from ? null : 'line decoration off a line start';
    if (!deco.value.spec.block && doc.lineAt(deco.from).number === doc.lineAt(deco.to).number) return null;
    const whole = deco.from === doc.lineAt(deco.from).from && deco.to === doc.lineAt(deco.to).to;
    return whole ? null : 'block does not cover whole lines';
  });
  return found;
}

/* Where the checks put the user's caret: every position of a short text,
   and every line start and line end of a long one. */
function caretStops(state: EditorState): number[] {
  if (state.doc.length <= EVERY_POSITION_UP_TO) return Array.from({ length: state.doc.length + 1 }, (_, pos) => pos);
  const stops: number[] = [];
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number);
    stops.push(line.from, line.to);
  }
  return stops;
}

function fixtureNamed(name: string): PreviewFixture {
  const fixture = PREVIEW_FIXTURES.find(candidate => candidate.name === name);
  if (!fixture) throw new Error(`No fixture is named ${name}.`);
  return fixture;
}

afterEach(() => {
  cleanup();
});

describe('live preview decorations', () => {
  it.each(PREVIEW_FIXTURES.map((fixture): [string, PreviewFixture] => [fixture.name, fixture]))(
    'stay inside %s and leave its text as it is, wherever the user\'s caret sits', (_name, fixture) => {
      const state = openState(fixture.text);
      const text = state.sliceDoc();
      expect(text).toBe(wellFormed(splitFileText(fixture.text).text));
      const opened = [state, ...caretStops(state).map(pos => withUserCaret(state, pos))];
      for (const at of opened) {
        const sets = previewSets(at);
        expect(problems(at, sets)).toEqual([]);
        expect(at.doc).toBe(state.doc);
        expect(at.sliceDoc()).toBe(text);
      }
    },
  );
});

describe('live preview heading styles', () => {
  const PAGE = '# One\n\n## Two\n\nThree\n=====\n\nBody\n';

  function headingClasses(state: EditorState, number: number): string[] {
    const line = state.doc.line(number);
    return placed(buildLines(state, [{ from: 0, to: state.doc.length }]))
      .filter(deco => isLine(deco) && deco.from === line.from)
      .flatMap(deco => lineClass(deco).split(/\s+/))
      .filter(name => HEADING_CLASS.test(name));
  }

  it('styles ATX and setext headings by level', () => {
    const state = openState(PAGE);
    expect(headingClasses(state, 1)).toEqual(['cm-lp-h1']);
    expect(headingClasses(state, 3)).toEqual(['cm-lp-h2']);
    expect(headingClasses(state, 5)).toEqual(['cm-lp-h1']);
    expect(headingClasses(state, 8)).toEqual([]);
  });

  it('drops the style from a line whose hash is deleted', () => {
    const state = edited(openState(PAGE), { from: 0, to: 1 });
    expect(state.doc.line(1).text).toBe(' One');
    expect(headingClasses(state, 1)).toEqual([]);
  });

  it('drops the style from a line that text before its hashes makes a paragraph', () => {
    const state = openState(PAGE);
    const next = edited(state, { from: state.doc.line(3).from, insert: 'r, ' });
    expect(next.doc.line(3).text).toBe('r, ## Two');
    expect(headingClasses(next, 3)).toEqual([]);
  });

  it('drops the style from a setext heading whose underline is deleted', () => {
    const state = openState(PAGE);
    const underline = state.doc.line(6);
    const next = edited(state, { from: underline.from, to: underline.to });
    expect(next.doc.line(5).text).toBe('Three');
    expect(headingClasses(next, 5)).toEqual([]);
  });
});

describe('live preview math', () => {
  it('finds the math the reader draws, and no single-dollar math', () => {
    const state = openState(fixtureNamed('math').text);
    const ranges = mathRanges(state, 0, state.doc.length);
    expect(ranges).toHaveLength(5);
    const price = state.sliceDoc().indexOf('$5');
    expect(ranges.some(range => range.from <= price && price < range.to)).toBe(false);
  });

  it.each(['math', 'combined page'])('keeps every character of the math in %s visible', name => {
    const state = openState(fixtureNamed(name).text);
    const ranges = mathRanges(state, 0, state.doc.length);
    expect(ranges.length).toBeGreaterThan(0);
    const hidden = placed(buildInline(state, [{ from: 0, to: state.doc.length }])).filter(hidesText);
    const insideMath = hidden.filter(deco => ranges.some(range => deco.to > deco.from
      ? deco.from < range.to && deco.to > range.from
      : deco.from > range.from && deco.from < range.to));
    expect(insideMath.map(deco => `${deco.from}-${deco.to} ${state.sliceDoc(deco.from, deco.to)}`)).toEqual([]);
  });
});

describe('live preview of HTML comments', () => {
  /* The ranges of the text's inline comments and comment blocks. */
  function commentRanges(state: EditorState): { from: number; to: number }[] {
    const ranges: { from: number; to: number }[] = [];
    syntaxTree(state).iterate({
      enter: node => {
        if (node.name !== 'Comment' && node.name !== 'CommentBlock') return;
        ranges.push({ from: node.from, to: node.to });
        return false;
      },
    });
    return ranges;
  }

  it.each(['HTML comments', 'combined page'])('shows every character of the comments in %s as source', name => {
    const state = openState(fixtureNamed(name).text);
    const comments = commentRanges(state);
    expect(comments.length).toBeGreaterThan(0);
    const sets = previewSets(state);
    const meets = (deco: Placed) => comments.some(range => deco.from < range.to && deco.to > range.from
      || (deco.from === deco.to && deco.from > range.from && deco.from < range.to));
    const hidden = (['inline', 'lines', 'blocks'] as const)
      .flatMap(kind => placed(sets[kind]).filter(deco => hidesText(deco) && meets(deco)));
    expect(hidden.map(deco => `${deco.from}-${deco.to} ${state.sliceDoc(deco.from, deco.to)}`)).toEqual([]);
    /* No comment line takes a heading's, a quote's or a list item's look. */
    const styled = placed(sets.lines).filter(deco => isLine(deco)
      && comments.some(range => deco.from >= state.doc.lineAt(range.from).from && deco.from <= range.to)
      && /\bcm-lp-(h[1-6]|quote|li)\b/.test(lineClass(deco)));
    expect(styled.map(deco => state.doc.lineAt(deco.from).text)).toEqual([]);
  });
});

describe('live preview of blocks nested in a list and a quote', () => {
  it('draws no block and no image widget for the image alone in a list item', () => {
    const state = openState(fixtureNamed('blocks nested in a list and a quote').text);
    const text = state.sliceDoc();
    const image = text.indexOf('![nested image]');
    expect(image).toBeGreaterThan(0);
    const end = text.indexOf(')', image) + 1;
    const sets = previewSets(state);
    expect(placed(sets.blocks).filter(hidesText)).toEqual([]);
    const overImage = placed(sets.inline).filter(deco => hidesText(deco) && deco.from < end && deco.to > image);
    expect(overImage).toEqual([]);
    expect(placed(sets.inline).some(deco => deco.value.spec.widget instanceof InlineImageWidget)).toBe(false);
  });
});
