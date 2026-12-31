import { afterEach, describe, expect, it, vi } from 'vitest';
import { standardKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, type DecorationSet } from '@codemirror/view';

import { joinsVersion } from '../editorJoin';
import { liveBlocks } from './blocks';
import { caretRules, cursorIntoBlockDown, cursorIntoBlockUp } from './caretRules';
import { userCaret } from './caretSpan';

function extensions(): Extension[] {
  return [markdown({ base: markdownLanguage, addKeymap: false }), userCaret, liveBlocks, caretRules];
}

/* The state with its whole text parsed: a transaction that changes nothing
   takes the tree ensureSyntaxTree finished. */
function parsed(state: EditorState): EditorState {
  if (!ensureSyntaxTree(state, state.doc.length, 5_000)) throw new Error('The text did not parse.');
  return state.update({}).state;
}

function stateOf(doc: string): EditorState {
  return parsed(EditorState.create({ doc, extensions: extensions() }));
}

/* The state after code puts the caret at `pos`, as initialLine, revealLine and replaceText do. */
function codeCaret(state: EditorState, pos: number): EditorState {
  return state.update({ selection: { anchor: pos } }).state;
}

function click(state: EditorState, anchor: number, head = anchor): EditorState {
  return state.update({ selection: EditorSelection.single(anchor, head), userEvent: 'select.pointer' }).state;
}

/* The text once `text` is typed at the selection, as a key types it. */
function typed(state: EditorState, text: string): string {
  return state.update(state.replaceSelection(text), { userEvent: 'input.type' }).state.sliceDoc();
}

/* Whether the set holds a decoration that starts at `from`. */
function decoratedFrom(set: DecorationSet, from: number): boolean {
  let found = false;
  set.between(from, from, start => {
    if (start === from) found = true;
  });
  return found;
}

/* A page longer than the first parse's 3,000 characters, with a table after `fillers` paragraphs. */
function longPage(fillers: number): { doc: string; tableFrom: number; after: number } {
  const filler = 'A line of filler text for the first parse.\n\n'.repeat(fillers);
  const doc = `${filler}| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter.\n`;
  return { doc, tableFrom: doc.indexOf('| a |'), after: doc.indexOf('\n\nAfter.') + 1 };
}

const views: EditorView[] = [];

function viewOf(state: EditorState): EditorView {
  const view = new EditorView({ state, parent: document.body });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.restoreAllMocks();
});

describe('a caret code puts down', () => {
  it.each<[string, string, number, string]>([
    ['a heading', 'Intro.\n\n## What I found\n\nBody.\n', 3, '## r, What I found'],
    ['a list item', 'Intro.\n\n- item one\n', 3, '- r, item one'],
    ['a task', 'Intro.\n\n- [ ] task one\n', 3, '- [ ] r, task one'],
    ['a quote', 'Intro.\n\n> quoted\n', 3, '> r, quoted'],
    ['a nested list item', 'Intro.\n\n- one\n  - two\n', 4, '  - r, two'],
    ['a heading in a list item', 'Intro.\n\n- ## h\n', 3, '- ## r, h'],
    ['a quote in a list item', 'Intro.\n\n- > q\n', 3, '- > r, q'],
    ['a list item two spaces into a quote', 'Intro.\n\n>  - item\n', 3, '>  - r, item'],
    ['a heading in an indented list item', 'Intro.\n\n  - ## h\n', 3, '  - ## r, h'],
  ])('moves past the hidden marks at the start of %s, so typing joins its words', (_name, doc, number, expected) => {
    const state = stateOf(doc);
    const next = codeCaret(state, state.doc.line(number).from);
    expect(next.sliceDoc()).toBe(doc);
    expect(next.field(userCaret)).toBeNull();
    expect(typed(next, 'r, ').split('\n')[number - 1]).toBe(expected);
  });

  it('stays before the blanks after a quote\'s mark when no mark follows them, as they show', () => {
    const doc = 'Intro.\n\n>   text\n';
    const state = stateOf(doc);
    const next = codeCaret(state, state.doc.line(3).from);
    expect(next.selection.main.head).toBe(doc.indexOf('>') + 2);
    expect(typed(next, 'r, ').split('\n')[2]).toBe('> r,   text');
  });

  it.each([16, 17, 18])('moves from %i, in or just after a heading\'s hidden closing `##`, to before it', (pos) => {
    const doc = 'Intro\n\n## Title ##\n\nEnd\n';
    const next = codeCaret(stateOf(doc), pos);
    expect(next.selection.main.head).toBe(doc.indexOf(' ##'));
    expect(typed(next, 'Z').split('\n')[2]).toBe('## TitleZ ##');
  });

  it('stays at the end of a line that ends in a hidden link address', () => {
    const doc = 'See [link](https://example.test/a)\n';
    const end = doc.indexOf('\n');
    expect(codeCaret(stateOf(doc), end).selection.main.head).toBe(end);
  });

  it('moves out of a hidden link address it lands strictly inside, and stays at the address\'s edge', () => {
    const doc = 'See [link](https://example.test/a) here.\n';
    const state = stateOf(doc);
    const linkEnd = doc.indexOf(' here');
    const inside = codeCaret(state, doc.indexOf('example'));
    expect(inside.selection.main.head).toBe(linkEnd);
    expect(typed(inside, 'q')).toBe('See [link](https://example.test/a)q here.\n');
    const edge = doc.indexOf('](');
    expect(codeCaret(state, edge).selection.main.head).toBe(edge);
  });

  it('parses past the caret before it reads the blocks, so a block past the first parse is known', () => {
    const { doc, tableFrom, after } = longPage(150);
    const state = EditorState.create({ doc, extensions: extensions() });
    expect(syntaxTree(state).length).toBeLessThan(tableFrom);
    const next = codeCaret(state, tableFrom);
    expect(next.selection.main.head).toBe(after);
    expect(next.sliceDoc()).toBe(doc);
  });
});

/* A join sets a selection only to keep the user's caret with the user's own
   line, so it is no caret that code puts down. */
describe('a caret a join moves', () => {
  it.each<[string, string]>([
    ['a table', '| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd.\n'],
    ['a heading\'s marks', '# Title\n\nEnd.\n'],
  ])('stays at the start of its line before %s', (_name, doc) => {
    const added = 'Theirs.\n\n';
    const start = stateOf(doc).update({ selection: { anchor: 0 }, userEvent: 'select' }).state;
    const joined = start.update({
      changes: { from: 0, insert: added }, selection: { anchor: added.length }, annotations: joinsVersion.of(true),
    }).state;
    expect(joined.selection.main).toMatchObject({ anchor: added.length, head: added.length });
    expect(joined.field(userCaret)).toEqual([{ from: added.length, to: added.length }]);
    expect(typed(joined, 'r')).toBe(`${added}r${doc}`);
  });
});

describe('a click', () => {
  const DOC = 'Intro.\n\n## What I found\n';

  it('moves past the hidden marks when it lands before a heading\'s first word', () => {
    const next = click(stateOf(DOC), DOC.indexOf('## '));
    expect(next.selection.main.head).toBe(DOC.indexOf('What'));
    expect(next.field(userCaret)).toEqual([{ from: DOC.indexOf('What'), to: DOC.indexOf('What') }]);
    expect(typed(next, 'r, ')).toBe('Intro.\n\n## r, What I found\n');
  });

  it('stays at the line\'s start on a line the caret is already on, whose marks show', () => {
    const onLine = click(stateOf(DOC), DOC.indexOf('found'));
    expect(click(onLine, DOC.indexOf('## ')).selection.main.head).toBe(DOC.indexOf('## '));
  });

  it('leaves a drag that selects text, and a click that changes the text, as they are', () => {
    const start = DOC.indexOf('## ');
    const dragged = click(stateOf(DOC), start, start + 6);
    expect([dragged.selection.main.anchor, dragged.selection.main.head]).toEqual([start, start + 6]);
    const changed = stateOf(DOC).update({
      changes: { from: 0, insert: 'x' }, selection: { anchor: start + 1 }, userEvent: 'select.pointer',
    }).state;
    expect(changed.selection.main.head).toBe(start + 1);
  });

  it('leaves a caret an arrow key moves alone', () => {
    const start = DOC.indexOf('## ');
    const moved = stateOf(DOC).update({ selection: { anchor: start }, userEvent: 'select' }).state;
    expect(moved.selection.main.head).toBe(start);
  });

  it.each<[string, string]>([
    ['- ## h', '- ## r, h'],
    ['- > q', '- > r, q'],
    ['>  - item', '>  - r, item'],
    ['  - ## h', '  - ## r, h'],
  ])('moves past every hidden mark when it lands at the start of `%s`', (line, expected) => {
    const doc = `Intro.\n\n${line}\n`;
    const next = click(stateOf(doc), doc.indexOf(line));
    expect(typed(next, 'r, ').split('\n')[2]).toBe(expected);
  });
});

describe('a press', () => {
  const DOC = 'Intro.\n\n## What I found\n';
  const START = DOC.indexOf('## ');
  const WORD = DOC.indexOf('What');

  /* A press of the right button. It runs the press observer as any button
     does and starts no mouse selection, which jsdom has no layout to place. */
  function pressButton(view: EditorView) {
    view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }));
  }

  function pointer(view: EditorView, anchor: number, head = anchor) {
    view.dispatch({ selection: EditorSelection.single(anchor, head), userEvent: 'select.pointer' });
  }

  function heldView(): EditorView {
    const view = viewOf(stateOf(DOC));
    pressButton(view);
    pointer(view, START);
    expect(view.state.selection.main.head).toBe(WORD);
    return view;
  }

  it('keeps moving the caret past the marks that hid when it began, as the pointer moves before the button comes up', () => {
    const view = heldView();
    pointer(view, START);
    expect(view.state.selection.main.head).toBe(WORD);
    pointer(view, START + 1);
    expect(view.state.selection.main.head).toBe(WORD);
    pointer(view, START, START + 1);
    expect(view.state.selection.main).toMatchObject({ anchor: WORD, head: WORD });
    view.dispatch(view.state.update(view.state.replaceSelection('r, '), { userEvent: 'input.type' }));
    expect(view.state.sliceDoc()).toBe('Intro.\n\n## r, What I found\n');
  });

  it('leaves a click at the line\'s start in a later press, once the marks show', () => {
    const view = heldView();
    pressButton(view);
    pointer(view, START);
    expect(view.state.selection.main.head).toBe(START);
  });

  it('leaves a range that reaches the line\'s text as it is', () => {
    const view = heldView();
    pointer(view, START, WORD + 2);
    expect(view.state.selection.main).toMatchObject({ anchor: START, head: WORD + 2 });
  });

  it('ends at a selection the keyboard sets, so a later pointer selection reads the marks as they are', () => {
    const view = heldView();
    view.dispatch({ selection: { anchor: START }, userEvent: 'select' });
    pointer(view, START);
    expect(view.state.selection.main.head).toBe(START);
  });

  it('ends at a change to the text', () => {
    const view = heldView();
    view.dispatch({ changes: { from: DOC.length, insert: 'More.\n' } });
    pointer(view, START);
    expect(view.state.selection.main.head).toBe(START);
    expect(view.state.sliceDoc()).toBe(`${DOC}More.\n`);
  });
});

describe('the main button held down', () => {
  const DOC = 'Intro.\n\n## What I found\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd.\n\n| c |\n| - |';
  const FOUND = DOC.indexOf('found');
  const TABLE = { from: DOC.indexOf('| a'), to: DOC.indexOf('\n\nEnd.') };
  const LAST = { from: DOC.indexOf('| c'), to: DOC.length };

  /* CodeMirror's own mouse selection, with each event's clientX read as the
     position under the pointer, since happy-dom has no layout to read. It
     also fires selectionchange inside CodeMirror's update on a focus, which
     CodeMirror refuses, so the focus is a spy. */
  function pointerView(doc = DOC): EditorView {
    const view = viewOf(stateOf(doc));
    vi.spyOn(view.contentDOM, 'focus').mockImplementation(() => {});
    vi.spyOn(view, 'posAndSideAtCoords').mockImplementation(({ x }: { x: number }) => ({ pos: x, assoc: 1 }));
    return view;
  }

  function mouse(view: EditorView, type: 'mousedown' | 'mousemove' | 'mouseup', pos: number, buttons = type === 'mouseup' ? 0 : 1) {
    const target = type === 'mousedown' ? view.contentDOM : document;
    target.dispatchEvent(new MouseEvent(type, { clientX: pos, button: 0, buttons, detail: 1, bubbles: true, cancelable: true }));
  }

  const drawn = (view: EditorView, block: { from: number }) => decoratedFrom(view.state.field(liveBlocks), block.from);

  it('moves the user\'s caret only once it comes up, so the marks under the pointer stay hidden until then', () => {
    const view = pointerView();
    mouse(view, 'mousedown', FOUND);
    expect(view.state.selection.main.head).toBe(FOUND);
    expect(view.state.field(userCaret)).toBeNull();
    mouse(view, 'mousemove', FOUND);
    expect(view.state.field(userCaret)).toBeNull();
    mouse(view, 'mouseup', FOUND);
    expect(view.state.field(userCaret)).toEqual([{ from: FOUND, to: FOUND }]);
  });

  it('keeps a pressed block drawn until it comes up, a block that ends the text included', () => {
    for (const block of [TABLE, LAST]) {
      const view = pointerView();
      mouse(view, 'mousedown', block.to);
      expect(view.state.selection.main.head).toBe(block.to);
      expect(drawn(view, block)).toBe(true);
      mouse(view, 'mouseup', block.to);
      expect(drawn(view, block)).toBe(false);
    }
  });

  it('keeps a block a drag crosses drawn until it comes up, then opens it and keeps the selection', () => {
    const view = pointerView();
    const end = DOC.indexOf('End.');
    mouse(view, 'mousedown', FOUND);
    mouse(view, 'mousemove', end);
    expect(view.state.selection.main).toMatchObject({ anchor: FOUND, head: end });
    expect(drawn(view, TABLE)).toBe(true);
    mouse(view, 'mouseup', end);
    expect(view.state.selection.main).toMatchObject({ anchor: FOUND, head: end });
    expect(drawn(view, TABLE)).toBe(false);
  });

  it('reads a press and a move inside one drawn block as a click on it, and a drag past it as a selection', () => {
    const view = pointerView();
    mouse(view, 'mousedown', TABLE.from);
    mouse(view, 'mousemove', TABLE.to);
    expect(view.state.selection.main).toMatchObject({ anchor: TABLE.from, head: TABLE.from });
    mouse(view, 'mousemove', TABLE.to + 1);
    expect(view.state.selection.main).toMatchObject({ anchor: TABLE.from, head: TABLE.to + 1 });
    mouse(view, 'mouseup', TABLE.to + 1);
    mouse(view, 'mousedown', TABLE.from);
    mouse(view, 'mousemove', TABLE.to);
    expect(view.state.selection.main).toMatchObject({ anchor: TABLE.from, head: TABLE.to });
  });

  it('keeps the marks of the line the caret was on until it comes up', () => {
    const view = pointerView();
    view.dispatch({ selection: { anchor: 2 }, userEvent: 'select' });
    mouse(view, 'mousedown', FOUND);
    expect(view.state.field(userCaret)).toEqual([{ from: 2, to: 2 }]);
    mouse(view, 'mouseup', FOUND);
    expect(view.state.field(userCaret)).toEqual([{ from: FOUND, to: FOUND }]);
  });

  it('ends when the pointer moves with no button down, and at the next press', () => {
    const view = pointerView();
    mouse(view, 'mousedown', FOUND);
    mouse(view, 'mousemove', 2, 0);
    expect(view.state.field(userCaret)).toEqual([{ from: FOUND, to: FOUND }]);
    mouse(view, 'mousedown', TABLE.to);
    mouse(view, 'mousedown', 2);
    expect(view.state.field(userCaret)).toEqual([{ from: TABLE.to, to: TABLE.to }]);
    mouse(view, 'mouseup', 2);
    expect(view.state.field(userCaret)).toEqual([{ from: 2, to: 2 }]);
  });

  it('gives a typed key the caret at once, and carries the press through a change code makes', () => {
    const view = pointerView();
    mouse(view, 'mousedown', FOUND);
    view.dispatch({ changes: { from: 0, insert: 'So: ' } });
    expect(view.state.field(userCaret)).toBeNull();
    mouse(view, 'mouseup', FOUND);
    expect(view.state.field(userCaret)).toEqual([{ from: FOUND + 4, to: FOUND + 4 }]);
    mouse(view, 'mousedown', 2);
    view.dispatch(view.state.update(view.state.replaceSelection('x'), { userEvent: 'input.type' }));
    expect(view.state.field(userCaret)).toEqual([{ from: 3, to: 3 }]);
  });

  it('leaves the caret where code puts it while the button is down', () => {
    const view = pointerView();
    mouse(view, 'mousedown', FOUND);
    view.dispatch({ selection: { anchor: 2 } });
    mouse(view, 'mouseup', FOUND);
    expect(view.state.field(userCaret)).toBeNull();
    expect(view.state.selection.main.head).toBe(2);
  });
});

describe('the background parse', () => {
  /* The table sits past what the filter parses ahead of a caret at the text's start. */
  const PAGE = longPage(600);

  /* A view whose caret sits at the table's start, put there with no filter,
     before any parse reached the table. */
  function viewWithCaretOnTable(userEvent?: string): EditorView {
    const view = viewOf(EditorState.create({ doc: PAGE.doc, extensions: extensions() }));
    view.dispatch(userEvent
      ? { selection: { anchor: PAGE.tableFrom }, userEvent }
      : { selection: { anchor: PAGE.tableFrom }, filter: false });
    expect(syntaxTree(view.state).length).toBeLessThan(PAGE.tableFrom);
    expect(view.state.selection.main.head).toBe(PAGE.tableFrom);
    return view;
  }

  function finishParse(view: EditorView) {
    if (!ensureSyntaxTree(view.state, view.state.doc.length, 5_000)) throw new Error('The text did not parse.');
    view.dispatch({});
  }

  it('moves a caret code put down past a block the parse finds under it', async () => {
    const view = viewWithCaretOnTable();
    finishParse(view);
    await Promise.resolve();
    expect(view.state.selection.main.head).toBe(PAGE.after);
    expect(view.state.sliceDoc()).toBe(PAGE.doc);
    expect(view.state.field(userCaret)).toBeNull();
  });

  it('leaves a caret the user put down', async () => {
    const view = viewWithCaretOnTable('select.pointer');
    finishParse(view);
    await Promise.resolve();
    expect(view.state.selection.main.head).toBe(PAGE.tableFrom);
  });
});

describe('ArrowDown and ArrowUp', () => {
  const DOC = 'line one\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nline five\n';
  const TABLE = { from: DOC.indexOf('| a'), to: DOC.indexOf('\n\nline five') };

  /* A view with the editor's own arrow keys, its caret where the user put it. */
  function viewAt(anchor: number, head = anchor, userEvent = 'select'): EditorView {
    const view = viewOf(parsed(EditorState.create({ doc: DOC, extensions: [extensions(), keymap.of(standardKeymap)] })));
    view.dispatch({ selection: EditorSelection.single(anchor, head), userEvent });
    return view;
  }

  /* CodeMirror's own vertical move, which steps over a block widget, as it does in a browser. */
  function defaultMoveTo(view: EditorView, pos: number) {
    vi.spyOn(view, 'moveVertically').mockReturnValue(EditorSelection.cursor(pos));
  }

  function press(view: EditorView, key: string): boolean {
    return runScopeHandlers(view, new KeyboardEvent('keydown', { key }), 'editor');
  }

  it('stops ArrowDown at the start of a closed block below and opens it, where the default move steps over it', () => {
    const view = viewAt(TABLE.from - 1);
    expect(decoratedFrom(view.state.field(liveBlocks), TABLE.from)).toBe(true);
    defaultMoveTo(view, TABLE.to + 1);
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(view.state.selection.main.head).toBe(TABLE.from);
    expect(decoratedFrom(view.state.field(liveBlocks), TABLE.from)).toBe(false);
    expect(view.state.sliceDoc()).toBe(DOC);
  });

  it('stops ArrowUp at the end of a closed block above and opens it', () => {
    const view = viewAt(TABLE.to + 1);
    defaultMoveTo(view, TABLE.from - 1);
    expect(press(view, 'ArrowUp')).toBe(true);
    expect(view.state.selection.main.head).toBe(TABLE.to);
    expect(decoratedFrom(view.state.field(liveBlocks), TABLE.from)).toBe(false);
  });

  it('runs for Ctrl-N and Ctrl-P on a Mac, ahead of CodeMirror\'s own', () => {
    const bound = (key: string) => viewAt(0).state.facet(keymap).flat().find(binding => binding.mac === key)?.run;
    expect(bound('Ctrl-n')).toBe(cursorIntoBlockDown);
    expect(bound('Ctrl-p')).toBe(cursorIntoBlockUp);
  });

  it('leaves a move that crosses no closed block to the default', () => {
    const view = viewAt(0);
    defaultMoveTo(view, TABLE.from - 1);
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(view.state.selection.main.head).toBe(TABLE.from - 1);
  });

  it('leaves a selection that holds text to the default', () => {
    const selecting = viewAt(0, 4);
    defaultMoveTo(selecting, TABLE.to + 1);
    expect(cursorIntoBlockDown(selecting)).toBe(false);
  });
});
