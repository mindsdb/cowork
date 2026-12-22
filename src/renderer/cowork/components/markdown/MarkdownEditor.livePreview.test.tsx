import { createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ensureSyntaxTree } from '@codemirror/language';
import type { Transaction } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';

/* The diagram draws in a srcdoc iframe that falls back to its source on a
   timeout; a plain box keeps these tests about the editor's text. */
vi.mock('../../factory/library/mermaid/LibraryMermaid', () => ({
  LibraryMermaid: ({ children }: { children: ReactNode }) => <div data-testid="library-mermaid">{children}</div>,
}));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));

import MarkdownEditor, { type MarkdownEditorHandle } from './MarkdownEditor';
import { joinFileText, splitFileText, wellFormed, type EditorText } from './markdownEditorText';
import { livePreview as libraryLivePreview } from './livePreview';
import { findBlocks, liveBlocks, type LiveBlock } from './livePreview/blocks';
import { userCaret } from './livePreview/caretSpan';
import { LONE_SURROGATE_FIXTURE, PREVIEW_FIXTURES, type PreviewFixture } from './livePreview/fixtures';

const LABEL = 'Markdown';

interface OpenedFixture {
  view: EditorView;
  editor: MarkdownEditorHandle;
  /* What the editor opened: the fixture split as a Library page opens it. */
  file: EditorText;
  /* The editor's text as the file a save writes: the byte order mark again, then the text. */
  savedFile(): string;
  /* Every transaction the view applied since the last clear. */
  transactions: Transaction[];
  onChange: ReturnType<typeof vi.fn>;
}

interface OpenOptions {
  livePreview: boolean;
  initialLine?: number;
}

/* Opens the fixture's file as PageEditor opens a page: splitFileText takes
   off the byte order mark and picks the separator. The parse then runs to
   the text's end, so every block is known, and the transactions start empty. */
function openFixture(fixture: PreviewFixture, { livePreview, initialLine }: OpenOptions): OpenedFixture {
  const file = splitFileText(fixture.text);
  const transactions: Transaction[] = [];
  const recorder = EditorView.updateListener.of(update => {
    transactions.push(...update.transactions);
  });
  const onChange = vi.fn();
  const handle = createRef<MarkdownEditorHandle>();
  render(
    <MarkdownEditor
      ref={handle} initialText={file.text} separator={file.separator} docKey="pg_1" initialLine={initialLine}
      onChange={onChange} onSave={vi.fn()} ariaLabel={LABEL} frontmatter livePreview={livePreview ? libraryLivePreview : undefined}
      extensions={[recorder]}
    />,
  );
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view || !handle.current) throw new Error('No editor view is mounted.');
  const editor = handle.current;
  settle(view);
  transactions.length = 0;
  return { view, editor, file, savedFile: () => joinFileText({ ...file, text: editor.getText() }), transactions, onChange };
}

/* Parses the whole text and lets the state take the finished tree, with a
   transaction that changes nothing. */
function settle(view: EditorView) {
  if (!ensureSyntaxTree(view.state, view.state.doc.length, 5_000)) throw new Error('The text did not parse.');
  act(() => view.dispatch({}));
}

/* What a fixture's saved file holds after a round trip: the file itself,
   except that the editor opens a lone surrogate as U+FFFD. */
function expectedFile(fixture: PreviewFixture): string {
  return wellFormed(fixture.text);
}

/* Every line's start and end. A block runs from a line's start to a line's
   end, so these hold every block's edges too. */
function lineEdges(view: EditorView): number[] {
  const edges: number[] = [];
  for (let number = 1; number <= view.state.doc.lines; number += 1) {
    const line = view.state.doc.line(number);
    edges.push(line.from, line.to);
  }
  return edges;
}

function selectAt(view: EditorView, pos: number) {
  act(() => view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' }));
}

/* Whether the set holds a decoration that starts at `from`. */
function decoratedFrom(set: DecorationSet, from: number): boolean {
  let found = false;
  set.between(from, from, start => {
    if (start === from) found = true;
  });
  return found;
}

/* The drawn root of the block's widget, or null while the block shows as
   source or sits outside the drawn viewport. */
function blockRoot(view: EditorView, block: LiveBlock): HTMLElement | null {
  const roots = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-block'))
    .filter(root => !root.parentElement?.closest('.cm-lp-block'));
  return roots.find(root => {
    const pos = view.posAtDOM(root);
    return pos >= block.from && pos <= block.to;
  }) ?? null;
}

/* Typed text as CodeMirror's DOM input applies it at the selection: each
   input handler may take the insert over, and the plain insert runs when
   none does. */
function typeText(view: EditorView, text: string) {
  const { from, to } = view.state.selection.main;
  const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true });
  act(() => {
    if (!view.state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, insert))) {
      view.dispatch(insert());
    }
  });
}

/* The text with `typed` at `pos`, read with the editor's separator. */
function withTypedAt(view: EditorView, pos: number, typed: string): string {
  return view.state.sliceDoc(0, pos) + typed + view.state.sliceDoc(pos);
}

/* Whether the block's last line ends in a stray CR, which keepCrlfWhole
   guards: a caret moved to that line's end would split a CRLF in the file
   with the first letter typed. */
function endsInStrayReturn(view: EditorView, block: LiveBlock): boolean {
  return view.state.doc.lineAt(block.to).text.endsWith('\r');
}

/* The caret a caller put on the block's first line sits past the block, at
   its end or at the next line's start, and a typed letter lands there: the
   block's own text stays as it was. */
function expectTypingAfter({ view, editor }: OpenedFixture, block: LiveBlock) {
  const { head } = view.state.selection.main;
  expect(head).toBeGreaterThanOrEqual(block.to);
  const after = view.state.doc.lineAt(block.to).number;
  expect(head).toBeLessThanOrEqual(after < view.state.doc.lines ? view.state.doc.line(after + 1).from : block.to);
  const source = view.state.sliceDoc(block.from, block.to);
  const expected = withTypedAt(view, head, 'x');
  typeText(view, 'x');
  expect(editor.getText()).toBe(expected);
  expect(view.state.sliceDoc(block.from, block.to)).toBe(source);
}

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the focus, which CodeMirror refuses; a browser queues it as a
   task. So these tests never move the real focus: the editor's focus() is a
   spy that records the hand back, as revealLine's. */
let focusEditor: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  focusEditor = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the live preview fixtures', () => {
  it('hold one fixture whose text the editor opens differently, the lone surrogate', () => {
    const changed = PREVIEW_FIXTURES.filter(fixture => wellFormed(fixture.text) !== fixture.text).map(f => f.name);
    expect(changed).toEqual([LONE_SURROGATE_FIXTURE]);
    expect(new Set(PREVIEW_FIXTURES.map(fixture => fixture.name)).size).toBe(PREVIEW_FIXTURES.length);
  });
});

const EACH_FIXTURE: [string, PreviewFixture][] = PREVIEW_FIXTURES.map(fixture => [fixture.name, fixture]);

describe.each([false, true])('MarkdownEditor with livePreview %s keeps the file text', livePreview => {
  it.each(EACH_FIXTURE)('opens and saves %s exactly', (_name, fixture) => {
    const opened = openFixture(fixture, { livePreview });
    expect(opened.savedFile()).toBe(expectedFile(fixture));
    if (fixture.name === LONE_SURROGATE_FIXTURE) expect(opened.editor.getText()).toContain('\uFFFD');
  });

  it.each(EACH_FIXTURE)('changes no text while the user\'s caret walks every line edge of %s', (_name, fixture) => {
    const { view, savedFile, transactions, onChange } = openFixture(fixture, { livePreview });
    const stops = new Set(lineEdges(view));
    for (const pos of stops) selectAt(view, pos);
    expect(transactions.length).toBeGreaterThanOrEqual(stops.size);
    expect(transactions.filter(tr => tr.docChanged)).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
    expect(savedFile()).toBe(expectedFile(fixture));
  });
});

/* The blocks the fixture's page draws, read from a mount of its own. */
function blocksOf(fixture: PreviewFixture): readonly LiveBlock[] {
  const { view } = openFixture(fixture, { livePreview: true });
  const blocks = findBlocks(view.state);
  cleanup();
  return blocks;
}

describe('MarkdownEditor with livePreview', () => {
  it('finds blocks to draw in the fixtures that hold them, and none in their look-alikes', () => {
    const drawn = (name: string) => {
      const fixture = PREVIEW_FIXTURES.find(candidate => candidate.name === name);
      if (!fixture) throw new Error(`No fixture is named ${name}.`);
      return blocksOf(fixture).map(block => block.kind);
    };
    expect(drawn('front matter closed with dashes')).toEqual(['properties']);
    expect(drawn('front matter closed with dots')).toEqual(['properties']);
    expect(drawn('mermaid fence')).toEqual(['mermaid']);
    expect(drawn('padded table with alignment')).toEqual(['table']);
    expect(drawn('needs your word')).toContain('needsWord');
    expect(drawn('needs your word heading on a CRLF line in an LF page')).toContain('needsWord');
    expect(drawn('fences')).toEqual(['mermaid']);
    expect(drawn('images and links')).toEqual(['image']);
    /* Look-alikes stay as source: unclosed front matter or fences, and a rule above a setext heading. */
    for (const name of ['unclosed front matter', 'unclosed mermaid fence', 'unclosed tilde mermaid fence',
      'a rule above a setext heading', 'a rule that opens the page']) {
      expect(drawn(name)).toEqual([]);
    }
  });

  it.each(EACH_FIXTURE)('opens a block of %s as source when the user\'s caret reaches its edge', (_name, fixture) => {
    const { view } = openFixture(fixture, { livePreview: true });
    for (const block of findBlocks(view.state)) {
      expect(decoratedFrom(view.state.field(liveBlocks), block.from)).toBe(true);
      selectAt(view, block.from);
      expect(decoratedFrom(view.state.field(liveBlocks), block.from)).toBe(false);
      selectAt(view, block.to);
      expect(decoratedFrom(view.state.field(liveBlocks), block.from)).toBe(false);
    }
  });

  it.each(EACH_FIXTURE)('moves only the selection when a block of %s is clicked, and shows that block as source', (_name, fixture) => {
    const { view, savedFile, transactions } = openFixture(fixture, { livePreview: true });
    const blocks = findBlocks(view.state);
    let clicked = 0;
    for (const block of blocks) {
      const root = blockRoot(view, block);
      if (!root) continue;
      clicked += 1;
      transactions.length = 0;
      fireEvent.click(root);
      expect(transactions.length).toBeGreaterThan(0);
      expect(transactions.filter(tr => tr.docChanged)).toEqual([]);
      expect(transactions.some(tr => tr.selection !== undefined)).toBe(true);
      expect(decoratedFrom(view.state.field(liveBlocks), block.from)).toBe(false);
      expect(blockRoot(view, block)).toBeNull();
    }
    /* The first block sits in the drawn viewport, even where happy-dom lays nothing out. */
    if (blocks.length > 0) expect(clicked).toBeGreaterThan(0);
    expect(savedFile()).toBe(expectedFile(fixture));
  });

  it.each(EACH_FIXTURE)('reads %s back after replaceText, with every block closed again', (_name, fixture) => {
    const { view, editor, file, savedFile } = openFixture(fixture, { livePreview: true });
    const [first] = findBlocks(view.state);
    /* A block the user opened closes once a merge replaces the text. */
    if (first) selectAt(view, first.from);
    act(() => editor.replaceText(file.text));
    settle(view);
    expect(savedFile()).toBe(expectedFile(fixture));
    expect(view.state.field(userCaret)).toBeNull();
    for (const block of findBlocks(view.state)) {
      expect(decoratedFrom(view.state.field(liveBlocks), block.from)).toBe(true);
    }
  });

  it.each(EACH_FIXTURE)('types after a block of %s, never inside it, when a caller put the caret there', (_name, fixture) => {
    const file = splitFileText(fixture.text);
    for (const block of blocksOf(fixture)) {
      const { view } = openFixture(fixture, { livePreview: true });
      const line = view.state.doc.lineAt(block.from).number;
      const strayReturn = endsInStrayReturn(view, block);
      cleanup();
      if (strayReturn) continue;

      /* initialLine puts the caret at the block's first line as the editor opens. */
      const opened = openFixture(fixture, { livePreview: true, initialLine: line });
      expectTypingAfter(opened, block);

      /* revealLine, as the outline uses it, after a merge put the text back. */
      act(() => opened.editor.replaceText(file.text));
      settle(opened.view);
      focusEditor.mockClear();
      act(() => opened.editor.revealLine(line));
      expect(focusEditor).toHaveBeenCalled();
      expectTypingAfter(opened, block);

      /* replaceText keeps the caret's offset, which can sit inside a block that is closed again. */
      if (block.to - block.from > 1) {
        act(() => opened.editor.replaceText(file.text));
        settle(opened.view);
        selectAt(opened.view, block.from + 1);
        act(() => opened.editor.replaceText(file.text));
        settle(opened.view);
        expectTypingAfter(opened, block);
      }
      cleanup();
    }
  });

  it.each<[string, string[]]>([
    ['needs your word', ['open', 'closed']],
    ['needs your word heading on a CRLF line in an LF page', ['open']],
  ])('draws the reader\'s dots for the items of %s', (name, states) => {
    const fixture = PREVIEW_FIXTURES.find(candidate => candidate.name === name);
    if (!fixture) throw new Error(`No fixture is named ${name}.`);
    const { view } = openFixture(fixture, { livePreview: true });
    const block = findBlocks(view.state).find(candidate => candidate.kind === 'needsWord');
    if (!block) throw new Error(`${name} draws no Needs your word block.`);
    const root = blockRoot(view, block);
    expect(root).not.toBeNull();
    expect(root?.querySelector('[data-needs-word-section]')).not.toBeNull();
    for (const state of states) expect(root?.querySelector(`li[data-needs-word="${state}"]`)).not.toBeNull();
  });
});
