import { createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { deleteCharBackward, undo } from '@codemirror/commands';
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
import { replacedRanges } from './livePreview/inlineMarks';

const LABEL = 'Markdown';
/* CodeMirror reads Mod as Cmd on macOS and as Ctrl elsewhere, from the platform it runs on. */
const MAC = /Mac/.test(navigator.platform);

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
  onSave?: () => void;
}

/* Opens the fixture's file as PageEditor opens a page: splitFileText takes
   off the byte order mark and picks the separator. The parse then runs to
   the text's end, so every block is known, and the transactions start empty. */
function openFixture(fixture: PreviewFixture, { livePreview, initialLine, onSave = vi.fn() }: OpenOptions): OpenedFixture {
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
      onChange={onChange} onSave={onSave} ariaLabel={LABEL} frontmatter livePreview={livePreview ? libraryLivePreview : undefined}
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

/* Mounts the editor on `text` with live preview, as a Library page opens a
   page, and leaves the parse where the editor's first parse and its caret
   rules left it. */
function mountText(text: string, initialLine?: number): { view: EditorView; editor: MarkdownEditorHandle } {
  const handle = createRef<MarkdownEditorHandle>();
  render(
    <MarkdownEditor
      ref={handle} initialText={text} separator={'\n'} docKey="pg_1" initialLine={initialLine} onChange={vi.fn()}
      onSave={vi.fn()} ariaLabel={LABEL} frontmatter livePreview={libraryLivePreview}
    />,
  );
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view || !handle.current) throw new Error('No editor view is mounted.');
  return { view, editor: handle.current };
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

/* The caret a caller put on the block's first line sits past the block, on
   a later line and in no other closed block, or at the end of a block that
   ends the text, which then shows its source. A typed letter lands there:
   the block's own text stays as it was. */
function expectTypingAfter({ view, editor }: OpenedFixture, block: LiveBlock) {
  const { doc } = view.state;
  const { head } = view.state.selection.main;
  const drawnBlocks = view.state.field(liveBlocks);
  if (head === block.to) {
    expect(block.to).toBe(doc.length);
    expect(decoratedFrom(drawnBlocks, block.from)).toBe(false);
  } else {
    expect(doc.lineAt(head).number).toBeGreaterThan(doc.lineAt(block.to).number);
  }
  for (const other of findBlocks(view.state)) {
    if (decoratedFrom(drawnBlocks, other.from)) expect(head < other.from || head > other.to).toBe(true);
  }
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

describe('changing the view of an open page', () => {
  const props = {
    initialText: '# Title\n\nBody', separator: '\n' as const, docKey: 'pg_1', ariaLabel: LABEL,
    livePreview: libraryLivePreview, onSave: vi.fn(), onChange: vi.fn(),
  };

  function mounted() {
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error('No editor view is mounted.');
    return view;
  }

  it('keeps one editable document, selection, scroll anchor and undo history through source mode', () => {
    const onChange = vi.fn();
    const editor = (sourceMode: boolean) => <MarkdownEditor {...props} sourceMode={sourceMode} onChange={onChange} />;
    const { rerender } = render(editor(false));
    const view = mounted();
    const snapshot = vi.spyOn(view, 'scrollSnapshot');
    selectAt(view, view.state.doc.length);
    typeText(view, '!');
    const caret = view.state.selection;
    rerender(editor(true));
    expect(mounted()).toBe(view);
    expect(view.dom.classList.contains('cm-live-preview')).toBe(false);
    expect(view.contentDOM.textContent).toContain('# Title');
    expect(view.state.selection.eq(caret)).toBe(true);
    expect(view.state.sliceDoc()).toBe(props.initialText + '!');
    act(() => view.dispatch({ selection: { anchor: 2, head: 7 }, userEvent: 'select' }));
    const selection = view.state.selection;
    rerender(editor(false));
    expect(mounted()).toBe(view);
    expect(view.dom.classList.contains('cm-live-preview')).toBe(true);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(props.initialText + '!', 'edit');
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(props.initialText);
  });

  it('keeps a backward selection within a shorter replacement without focusing the editor', () => {
    const { view, editor } = mountText('An earlier version.');
    act(() => view.dispatch({ selection: { anchor: 16, head: 3 }, userEvent: 'select' }));
    act(() => editor.replaceText('A new one.', { resetHistory: true }));
    expect(view.state.selection.main).toMatchObject({ anchor: 10, head: 3 });
    expect(focusEditor).not.toHaveBeenCalled();
    expect(undo(view)).toBe(false);
  });

  it('scrolls on each visit without taking focus or resetting a selection, and reports the scroll position', () => {
    const scroll = vi.spyOn(EditorView, 'scrollIntoView');
    const onScrollPosition = vi.fn();
    const editor = (visit: object) => (
      <MarkdownEditor {...props} navigationTarget={{ line: 3, visit }} onScrollPosition={onScrollPosition} />
    );
    const first = {};
    const { rerender } = render(editor(first));
    const view = mounted();
    expect(scroll).toHaveBeenCalledWith(view.state.doc.line(3).from, { y: 'start' });
    selectAt(view, 4);
    scroll.mockClear();
    rerender(editor(first));
    expect(scroll).not.toHaveBeenCalled();
    rerender(editor({}));
    expect(scroll).toHaveBeenCalledExactlyOnceWith(view.state.doc.line(3).from, { y: 'start' });
    expect(view.state.selection.main.head).toBe(4);
    expect(focusEditor).not.toHaveBeenCalled();
    view.scrollDOM.scrollTop = 42;
    fireEvent.scroll(view.scrollDOM);
    expect(onScrollPosition).toHaveBeenCalledWith(42);
  });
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

  it('moves the caret a page opens with out of the Properties block that starts it', () => {
    const fixture = PREVIEW_FIXTURES.find(candidate => candidate.name === 'front matter closed with dashes');
    if (!fixture) throw new Error('No front matter fixture.');
    /* No initialLine and no click: the caret is the one the view opens with. */
    const opened = openFixture(fixture, { livePreview: true });
    const [block] = findBlocks(opened.view.state);
    if (!block) throw new Error('The fixture draws no block.');
    expect(block.kind).toBe('properties');
    expectTypingAfter(opened, block);
  });

  it('types past a block that starts beyond the first parse, with no wait for the background parse', () => {
    const filler = 'A line of filler text for the first parse.\n\n'.repeat(150);
    const text = `# Long page\n\n${filler}| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter.\n`;
    expect(text.indexOf('| a |')).toBeGreaterThan(3_000);
    const tableLine = text.slice(0, text.indexOf('| a |')).split('\n').length;
    const { view, editor } = mountText(text, tableLine);
    typeText(view, 'x');
    const after = text.indexOf('\n\nAfter.') + 1;
    expect(editor.getText()).toBe(`${text.slice(0, after)}x${text.slice(after)}`);
  });

  it.each<[string, string, number, string]>([
    ['a heading', 'Intro.\n\n## What I found\n\nBody.\n', 3, '## r, What I found'],
    ['a list item', 'Intro.\n\n- item one\n', 3, '- r, item one'],
    ['a quote', 'Intro.\n\n> quoted\n', 3, '> r, quoted'],
  ])('types into %s after its hidden marks when initialLine or revealLine put the caret on it', (_name, text, line, expected) => {
    const opened = mountText(text, line);
    typeText(opened.view, 'r, ');
    expect(opened.editor.getText().split('\n')[line - 1]).toBe(expected);
    cleanup();

    const revealed = mountText(text);
    act(() => revealed.editor.revealLine(line));
    typeText(revealed.view, 'r, ');
    expect(revealed.editor.getText().split('\n')[line - 1]).toBe(expected);
  });

  it('moves a caret replaceText keeps inside a hidden link address to the link\'s end', () => {
    const text = 'See [link](https://example.test/a) here.\n';
    const { view, editor } = mountText(text);
    /* The user's caret in the address shows the link's marks, and the merge hides them again. */
    selectAt(view, text.indexOf('example'));
    act(() => editor.replaceText(text));
    expect(view.state.field(userCaret)).toBeNull();
    expect(view.state.selection.main.head).toBe(text.indexOf(' here'));
    typeText(view, 'q');
    expect(editor.getText()).toBe('See [link](https://example.test/a)q here.\n');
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

/* A drawn line's text, with each of the plain editor's placeholders for a
   special character read as the character it stands for. */
function drawnLineText(view: EditorView, line: HTMLElement): string {
  let text = '';
  const read = (node: Node) => {
    if (node instanceof HTMLElement && node.classList.contains('cm-specialChar')) {
      const pos = view.posAtDOM(node);
      text += view.state.sliceDoc(pos, pos + 1);
    } else if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? '';
    } else {
      node.childNodes.forEach(read);
    }
  };
  line.childNodes.forEach(read);
  return text;
}

/* What live preview leaves in the drawn editor: its class on the editor, an
   element with a cm-lp class, and each drawn line whose text is not the
   document's line, as a hidden mark or a widget makes it. None means the
   editor draws the plain text. */
function previewTraces(view: EditorView): string[] {
  const traces: string[] = [];
  if (view.dom.classList.contains('cm-live-preview')) traces.push('editor: cm-live-preview');
  for (const element of view.dom.querySelectorAll<HTMLElement>('[class*="cm-lp-"]')) traces.push(`element: ${element.className}`);
  for (const line of view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')) {
    const { text } = view.state.doc.lineAt(view.posAtDOM(line));
    const drawn = drawnLineText(view, line);
    if (drawn !== text) traces.push(`line: ${JSON.stringify(drawn)} for ${JSON.stringify(text)}`);
  }
  return traces;
}

describe('MarkdownEditor without livePreview', () => {
  it.each(['combined page', 'combined page with BOM and CRLF'])('draws %s, which holds every block kind, as plain text', name => {
    const fixture = PREVIEW_FIXTURES.find(candidate => candidate.name === name);
    if (!fixture) throw new Error(`No fixture is named ${name}.`);
    expect(blocksOf(fixture).map(block => block.kind)).toEqual(['properties', 'table', 'mermaid', 'image', 'needsWord']);

    const { view } = openFixture(fixture, { livePreview: false });
    expect(view.state.field(liveBlocks, false)).toBeUndefined();
    expect(view.state.field(userCaret, false)).toBeUndefined();
    /* happy-dom lays nothing out, so the view draws the lines of its first screens. */
    expect(view.contentDOM.querySelectorAll('.cm-line').length).toBeGreaterThan(0);
    expect(previewTraces(view)).toEqual([]);
    cleanup();

    /* The same page with live preview leaves its traces, so the check above can see them. */
    expect(previewTraces(openFixture(fixture, { livePreview: true }).view)).not.toEqual([]);
  });

  /* Every other fixture is short enough for the view to draw all of its lines. */
  it.each(EACH_FIXTURE.filter(([name]) => !name.startsWith('combined page')))('draws every line of %s as plain text', (_name, fixture) => {
    const { view } = openFixture(fixture, { livePreview: false });
    expect(view.state.field(liveBlocks, false)).toBeUndefined();
    expect(view.contentDOM.querySelectorAll('.cm-line')).toHaveLength(view.state.doc.lines);
    expect(previewTraces(view)).toEqual([]);
  });
});

/* Where a letter goes in for the round trip: one position inside each
   block's text, and one inside each range the preview hides or draws a
   widget over while no user caret is set (its edge for a one-character
   range). A position between the halves of a surrogate pair or between a CR
   and an LF is left out, since no key puts a letter there. */
function editStops(view: EditorView): number[] {
  const { state } = view;
  const inside = ({ from, to }: { from: number; to: number }) => (to - from > 1 ? from + 1 : from);
  const stops = [...findBlocks(state).map(inside), ...replacedRanges(state, 0, state.doc.length, null).map(inside)];
  const splits = (pos: number) => {
    if (pos <= 0 || pos >= state.doc.length) return false;
    const [before, after] = [state.sliceDoc(pos - 1, pos).charCodeAt(0), state.sliceDoc(pos, pos + 1).charCodeAt(0)];
    return (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) || (before === 13 && after === 10);
  };
  return [...new Set(stops)].filter(pos => !splits(pos));
}

/* A letter typed at the caret, then Backspace, which leaves the text as it was. */
function typeAndDelete({ view, editor }: OpenedFixture, text: string) {
  const expected = withTypedAt(view, view.state.selection.main.head, 'x');
  typeText(view, 'x');
  expect(editor.getText()).toBe(expected);
  act(() => { deleteCharBackward(view); });
  expect(editor.getText()).toBe(text);
}

/* Cmd-S, or Ctrl-S off macOS, as a browser builds the key. */
function pressSave(view: EditorView) {
  const init = { key: 's', code: 'KeyS', keyCode: 83, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true, view: window };
  act(() => { view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', init)); });
}

describe('MarkdownEditor with livePreview keeps the file text through edits', () => {
  it.each(EACH_FIXTURE)('saves %s byte for byte after a letter typed and deleted in each block and each hidden mark', (_name, fixture) => {
    let saved: string | null = null;
    const opened: OpenedFixture = openFixture(fixture, { livePreview: true, onSave: () => { saved = opened.savedFile(); } });
    const { view, editor } = opened;
    const text = editor.getText();
    for (const pos of editStops(view)) {
      /* The user's click there, which may move past a line's leading marks, then a letter at the caret. */
      selectAt(view, pos);
      typeAndDelete(opened, text);
      /* A letter at the position itself, inside the mark: a select event keeps the caret where it is set. */
      act(() => view.dispatch({ selection: { anchor: pos }, userEvent: 'select' }));
      expect(view.state.selection.main.head).toBe(pos);
      typeAndDelete(opened, text);
    }
    expect(opened.savedFile()).toBe(expectedFile(fixture));
    pressSave(view);
    expect(saved).toBe(expectedFile(fixture));
  });
});

it.each(['| A | B |\n| - | - |\n| a | b |', '```mermaid\ngraph TD\nA-->B\n```', '![Plot](plot.png)'])(
  'previews a single block without a final newline until a user places the caret in %s', text => {
    const { view, editor } = mountText(text);
    settle(view);
    expect(view.state.field(liveBlocks).size).toBe(1);
    expect(editor.getText()).toBe(text);
    act(() => view.dispatch({ selection: { anchor: text.length }, userEvent: 'select' }));
    expect(view.state.field(liveBlocks).size).toBe(0);
    expect(editor.getText()).toBe(text);
  },
);

it('keeps a link around math active but ignores an apparent link inside a formula', () => {
  const onLibraryLink = vi.fn();
  const source = '[See $$x$$](library:pg_other) and $$[inside](library:pg_hidden)$$';
  const { container } = render(<MarkdownEditor initialText={source} separator={'\n'} docKey="math" ariaLabel={LABEL}
    livePreview={libraryLivePreview} readerPageId="pg_plan" onLibraryLink={onLibraryLink} onChange={vi.fn()} onSave={vi.fn()} />);
  const link = container.querySelector('[data-lp-href]')!;
  expect(link).toHaveTextContent('See $$x$$');
  expect(container.querySelectorAll('[data-lp-href]')).toHaveLength(1);
  const view = EditorView.findFromDOM(link as HTMLElement)!;
  const selection = view.state.selection;
  fireEvent.click(link, { button: 0 });
  fireEvent.keyDown(link, { key: 'Enter' });
  expect(onLibraryLink.mock.calls).toEqual([['library:pg_other'], ['library:pg_other']]);
  expect(view.state.selection.eq(selection)).toBe(true);
});
