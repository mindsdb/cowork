import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { history, redo, undo, undoDepth } from '@codemirror/commands';
import { ensureSyntaxTree, StreamLanguage } from '@codemirror/language';
import { Compartment, EditorState, Prec, StateEffect, Transaction, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { joinsVersion } from '../../components/markdown/editorJoin';
import MarkdownEditor from '../../components/markdown/MarkdownEditor';
import { livePreview } from '../../components/markdown/livePreview';
import { ClashActionsContext, clashView, setClashes, shownClashes, takeTheirs, type ClashActions, type ShownClash } from './clashView';
import { pastedImagePhrases, type PageImageUploadResult } from './imageIntake';
import { pageImagePaste, PendingPastes } from './pageImagePaste';
import type { PageVersion } from './pages';
import { paintWords, wordChanges } from './wordChanges';

vi.mock('./wordChanges', { spy: true });

const VERSION: PageVersion = {
  page_id: 'pg_1', version: 6, sha256: '', base_version: 5, actor: { kind: 'session', id: 'build-1' }, summary: null, restored_from: null,
  created_at: '2026-12-06T20:00:00Z',
};

/* The other side's lines as one text, or '' when it deleted them. */
function linesOf(theirs: string): readonly string[] {
  return theirs === '' ? [] : theirs.split('\n');
}

/* A clash on the first place the text holds `mine`. */
function clashOn(doc: string, mine: string, theirs: string, given: Partial<ShownClash> = {}): ShownClash {
  const from = doc.indexOf(mine);
  expect(from).toBeGreaterThanOrEqual(0);
  return {
    id: 'c1', from, to: from + mine.length, empty: false, theirs: linesOf(theirs), version: VERSION, merged: { kind: 'none' }, ...given,
  };
}

/* A clash whose paragraph the user deleted, before the line that starts at `at`. */
function removedAt(at: number, theirs: string, given: Partial<ShownClash> = {}): ShownClash {
  return { id: 'c1', from: at, to: at, empty: true, theirs: linesOf(theirs), version: VERSION, merged: { kind: 'none' }, ...given };
}

function stateOf(doc: string, clashes: readonly ShownClash[], separator = '\n'): EditorState {
  const state = EditorState.create({ doc, extensions: [EditorState.lineSeparator.of(separator), history(), clashView] });
  return state.update({ effects: setClashes.of(clashes) }).state;
}

function run(state: EditorState, command: typeof undo): EditorState {
  let next = state;
  expect(command({ state, dispatch: tr => { next = tr.state; } })).toBe(true);
  return next;
}

/* The state after a change by the user. */
function edit(state: EditorState, changes: TransactionSpec['changes'], userEvent = 'input'): EditorState {
  return state.update({ changes, userEvent }).state;
}

/* The state after the user types `text` from `at` on, key by key. */
function typed(state: EditorState, at: number, text: string): EditorState {
  return [...text].reduce((next, key, index) => (
    edit(next, { from: at + index, insert: key }, key === '\n' ? 'input' : 'input.type')), state);
}

/* The state after Use Build's on each of the clashes, in that order. */
function take(state: EditorState, ...ids: readonly string[]): EditorState {
  return ids.reduce((next, id) => next.update(takeTheirs(next, id)!).state, state);
}

/* Where each clash's lines sit, with the text they hold. */
function places(state: EditorState) {
  return shownClashes(state).map(({ from, to, empty }) => (empty ? { at: from } : state.sliceDoc(from, to)));
}

describe('takeTheirs', () => {
  it.each([
    ['in the middle', 'Before.\n\nMine.\n\nAfter.', 'Mine.', 'Theirs.\nMore.', 'Before.\n\nTheirs.\nMore.\n\nAfter.'],
    ['of several lines', 'Before.\n\nMine.\nToo.\n\nAfter.', 'Mine.\nToo.', 'Theirs.', 'Before.\n\nTheirs.\n\nAfter.'],
    ['first on the page', 'Mine.\n\nAfter.', 'Mine.', 'Theirs.', 'Theirs.\n\nAfter.'],
    ['last, with a final line break', 'Before.\n\nMine.\n', 'Mine.', 'Theirs.', 'Before.\n\nTheirs.\n'],
    ['last, with no final line break', 'Before.\n\nMine.', 'Mine.', 'Theirs.', 'Before.\n\nTheirs.'],
    ['that the other side deleted', 'Before.\n\nMine.\nAfter.', 'Mine.', '', 'Before.\n\nAfter.'],
    ['that the other side deleted, first on the page', 'Mine.\nAfter.', 'Mine.', '', 'After.'],
    ['that the other side deleted, last with no final line break', 'Before.\nMine.', 'Mine.', '', 'Before.'],
    ['that the other side deleted, alone on the page', 'Mine.', 'Mine.', '', ''],
    ['joined to the text before it', 'Before. Mine.\n\nAfter.', 'Mine.', 'Theirs.', 'Before. \n\nTheirs.\n\nAfter.'],
    ['joined to the text after it', 'Before.\n\nMine. After.', 'Mine.', 'Theirs.', 'Before.\n\nTheirs.\n\n After.'],
    ['joined to a heading', '# Before Mine.', 'Mine.', 'Theirs.', '# Before \nTheirs.'],
    ['joined to the text before it, that the other side deleted', 'Before. Mine.\n\nAfter.', 'Mine.', '', 'Before. \n\nAfter.'],
    ['joined to the text after it, that the other side deleted', 'Before.\n\nMine. After.', 'Mine.', '', 'Before.\n\n After.'],
    ['joined to the text around it, that the other side deleted', 'Before. Mine. After.', 'Mine.', '', 'Before.  After.'],
  ])('leaves exactly the other side’s lines for a paragraph %s', (_name, doc, mine, theirs, expected) => {
    const state = stateOf(doc, [clashOn(doc, mine, theirs)]);
    expect(take(state, 'c1').sliceDoc()).toBe(expected);
  });

  it('writes the blank lines of a side that holds only those, and none for one that deleted its lines', () => {
    const doc = 'Before.\nMine.\nAfter.';
    expect(take(stateOf(doc, [clashOn(doc, 'Mine.', '', { theirs: [''] })]), 'c1').sliceDoc()).toBe('Before.\n\nAfter.');
    expect(take(stateOf(doc, [clashOn(doc, 'Mine.', '', { theirs: [] })]), 'c1').sliceDoc()).toBe('Before.\nAfter.');
  });

  /* `^` marks where the user deleted the paragraph. */
  it.each([
    ['between two paragraphs', 'Before.\n\n^After.', 'Theirs.\nMore.', 'Before.\n\nTheirs.\nMore.\n\nAfter.'],
    ['between two lines', 'Before.\n^After.', 'Theirs.', 'Before.\n\nTheirs.\n\nAfter.'],
    ['between blank lines', 'Before.\n\n^\nAfter.', 'Theirs.', 'Before.\n\nTheirs.\n\nAfter.'],
    ['at the page’s start', '^After.', 'Theirs.', 'Theirs.\n\nAfter.'],
    ['at the page’s end', 'Before.^', 'Theirs.', 'Before.\n\nTheirs.'],
    ['at the page’s end, after a final line break', 'Before.\n^', 'Theirs.', 'Before.\n\nTheirs.\n'],
    ['between list items', '- one\n^- three', '- two', '- one\n- two\n- three'],
    ['at the end of a list', '- one^', '- two', '- one\n- two'],
    ['between a table’s rows', '| A |\n| - |\n^| c |', '| b |', '| A |\n| - |\n| b |\n| c |'],
    ['that the other side deleted too', 'Before.\n\n^After.', '', 'Before.\n\nAfter.'],
    ['that the other side deleted too, between blank lines', 'Before.\n\n^\nAfter.', '', 'Before.\n\n\nAfter.'],
  ])('puts a paragraph that the user deleted back as one of its own, %s', (_name, marked, theirs, expected) => {
    const state = take(stateOf(marked.replace('^', ''), [removedAt(marked.indexOf('^'), theirs)]), 'c1');
    expect(state.sliceDoc()).toBe(expected);
    expect(shownClashes(state)).toEqual([]);
  });

  it('puts a paragraph back as one of its own on the line whose text the user cleared', () => {
    const doc = 'Before.\nMine.\nAfter.';
    const state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 8, to: 13 });
    expect(take(state, 'c1').sliceDoc()).toBe('Before.\n\nTheirs.\n\nAfter.');
    const last = edit(stateOf('Before.\nMine.', [clashOn('Before.\nMine.', 'Mine.', 'Theirs.')]), { from: 8, to: 13 });
    expect(take(last, 'c1').sliceDoc()).toBe('Before.\n\nTheirs.');
  });

  it('breaks the lines as the document does', () => {
    const doc = 'Before.\r\n\r\nMine.\r\n\r\nAfter.\r\n';
    /* A line break counts as one position, whatever the file writes it as. */
    const state = stateOf(doc, [{ ...removedAt(9, 'Theirs.\nMore.'), to: 14, empty: false }], '\r\n');
    expect(places(state)).toEqual(['Mine.']);
    expect(state.update(takeTheirs(state, 'c1')!).state.sliceDoc()).toBe('Before.\r\n\r\nTheirs.\r\nMore.\r\n\r\nAfter.\r\n');
  });

  it('keeps the carriage returns of lines that end in one, and takes a deleted last line’s break whole', () => {
    const doc = 'Before.\r\nMine.';
    expect(take(stateOf(`${doc}\r\nAfter.`, [clashOn(`${doc}\r`, 'Mine.\r', 'Theirs.\r')]), 'c1').sliceDoc()).toBe('Before.\r\nTheirs.\r\nAfter.');
    expect(take(stateOf(doc, [clashOn(doc, 'Mine.', '')]), 'c1').sliceDoc()).toBe('Before.');
  });

  it('closes only that clash, in the same transaction, as the user’s own edit', () => {
    const doc = 'Mine.\n\nToo.';
    const state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.'), clashOn(doc, 'Too.', 'Also.', { id: 'c2' })]);
    const tr = state.update(takeTheirs(state, 'c1')!);
    expect(tr.isUserEvent('input')).toBe(true);
    expect(shownClashes(tr.state).map(({ id }) => id)).toEqual(['c2']);
    expect(places(tr.state)).toEqual(['Too.']);
  });

  /* `^` marks the caret before and after. */
  it.each([
    ['in words both sides hold', 'Retry on^ce.', ['Retry on', 'ce, then stop.']],
    ['after words both sides hold, where the other side adds some', 'Retry once^', ['Retry once', ', then stop.']],
    ['before words both sides hold, at the end of the user’s own', 'Now retry^ once.', ['Never^', ' once.']],
    ['between words of the user’s own', 'Retry mine^ all mine', ['Retry Build’s own way', '']],
    ['at the paragraph’s start, before a word both sides hold', '^Retry once.', ['', 'Retry twice.']],
    ['at the paragraph’s start, before another word', '^Retry once.', ['Never do so', '']],
    ['at the paragraph’s end', 'Retry once.^', ['Never do so.', '']],
  ])('puts a caret %s in its place in the new paragraph', (_name, marked, [before, after]) => {
    const mine = marked.replace('^', '');
    const doc = `Before.\n\n${mine}\n\nAfter.`;
    const theirs = (before + after).replace('^', '');
    const state = stateOf(doc, [clashOn(doc, mine, theirs)]).update({ selection: { anchor: 9 + marked.indexOf('^') } }).state;
    const taken = take(state, 'c1');
    const { head } = taken.selection.main;
    expect([taken.sliceDoc(9, head), taken.sliceDoc(head, 9 + theirs.length)]).toEqual([before.replace('^', ''), after]);
  });

  it('puts the caret at the end of a paragraph that it brings back, past the lines that go in above it', () => {
    const doc = 'Before.\nAfter.';
    const state = stateOf(doc, [removedAt(8, 'Theirs.')]).update({ selection: { anchor: 8 } }).state;
    const taken = take(state, 'c1');
    expect(taken.sliceDoc(0, taken.selection.main.head)).toBe('Before.\n\nTheirs.');
  });

  it('puts the caret before the carriage return and the blank lines that end the new paragraph', () => {
    const doc = 'Before.\n\nMine.\n\nAfter.';
    const state = stateOf(doc, [clashOn(doc, 'Mine.', '', { theirs: ['Theirs\r', ''] })]).update({ selection: { anchor: 11 } }).state;
    const taken = take(state, 'c1');
    expect(taken.sliceDoc(0, taken.selection.main.head)).toBe('Before.\n\nTheirs');
  });

  it.each([['above', 3], ['below', 18]])('leaves a caret %s the paragraph with its text', (_name, at) => {
    const doc = 'Before.\n\nMine.\n\nAfter.';
    const state = stateOf(doc, [clashOn(doc, 'Mine.', 'Their words.')]).update({ selection: { anchor: at } }).state;
    const taken = take(state, 'c1');
    expect(taken.sliceDoc(taken.selection.main.head)).toBe(doc.slice(at).replace('Mine.', 'Their words.'));
  });

  it('is an undo step of its own, and its undo brings back the user’s paragraph without the columns', () => {
    const doc = 'Before.\n\nMine.\n\nAfter.';
    let state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    state = state.update({ changes: { from: 9, insert: 'All ' }, userEvent: 'input.type' }).state;
    state = state.update(takeTheirs(state, 'c1')!).state;
    state = state.update({ changes: { from: 16, insert: '!' }, userEvent: 'input.type' }).state;
    expect(state.sliceDoc()).toBe('Before.\n\nTheirs.!\n\nAfter.');
    state = run(state, undo);
    expect(state.sliceDoc()).toBe('Before.\n\nTheirs.\n\nAfter.');
    state = run(state, undo);
    expect(state.sliceDoc()).toBe('Before.\n\nAll Mine.\n\nAfter.');
    expect(shownClashes(state)).toEqual([]);
    state = run(state, undo);
    expect(state.sliceDoc()).toBe(doc);
    expect(shownClashes(state)).toEqual([]);
  });

  it('is an undo step of its own for a paragraph that the user deleted too', () => {
    let state = take(stateOf('Before.\n\nAfter.', [removedAt(9, 'Theirs.')]), 'c1');
    state = edit(state, { from: 16, insert: '!' }, 'input.type');
    expect(run(state, undo).sliceDoc()).toBe('Before.\n\nTheirs.\n\nAfter.');
  });

  describe('with several clashes', () => {
    const doc = 'Top.\n\nOne mine.\n\nTwo mine.\n\nEnd.';
    const both = () => stateOf(doc, [clashOn(doc, 'One mine.', 'One Build.'), clashOn(doc, 'Two mine.', 'Two Build.', { id: 'c2' })]);
    const taken = 'Top.\n\nOne Build.\n\nTwo Build.\n\nEnd.';
    it.each([
      ['deleted the first', { from: 6, to: 17 }],
      ['deleted the second', { from: 17, to: 28 }],
      ['deleted both', { from: 6, to: 28 }],
      ['wrote over both', { from: 6, to: 26, insert: 'New.' }],
      ['joined both into one line', { from: 15, to: 17 }],
      ['deleted from inside one into the other', { from: 8, to: 20 }],
    ])('leaves both sides’ lines whole and in order once the user %s, whichever goes first', (_name, changes) => {
      const state = edit(both(), changes);
      expect(take(state, 'c1', 'c2').sliceDoc()).toBe(taken);
      expect(take(state, 'c2', 'c1').sliceDoc()).toBe(taken);
    });

    it('leaves the text of the clash beside it to that clash', () => {
      const state = edit(both(), { from: 15, to: 17 });
      expect(places(take(state, 'c1'))).toEqual(['Two mine.']);
      expect(places(take(state, 'c2'))).toEqual(['One mine.']);
    });

    it('keeps a cleared line beside it as the user’s, and gives a clash none that lost its text', () => {
      const cleared = edit(both(), { from: 17, to: 26 });
      expect(shownClashes(take(cleared, 'c1'))).toEqual([expect.objectContaining({ from: 18, to: 18, empty: false })]);
      const emptied = edit(edit(both(), { from: 6, to: 26, insert: 'x' }), { from: 6, to: 7 });
      expect(shownClashes(take(emptied, 'c1'))).toEqual([expect.objectContaining({ empty: true })]);
      const over = edit(both(), { from: 6, to: 26, insert: 'New.' });
      expect(shownClashes(take(over, 'c2'))).toEqual([expect.objectContaining({ from: 6, to: 6, empty: true })]);
    });

    it('keeps the place of a deleted paragraph that a blank line follows', () => {
      const blank = 'One.\n\n\nTwo.';
      const state = stateOf(blank, [removedAt(5, 'Gone.'), clashOn(blank, 'Two.', 'Two Build.', { id: 'c2' })]);
      expect(places(take(state, 'c2'))).toEqual([{ at: 5 }]);
    });

    it('puts a deleted paragraph back between two that the user joined into one line', () => {
      const three = 'One.\n\nTwo.\n\nThree.';
      const state = edit(stateOf(three, [
        clashOn(three, 'One.', 'First.'), clashOn(three, 'Two.', 'Second.', { id: 'c2' }), clashOn(three, 'Three.', 'Third.', { id: 'c3' }),
      ]), { from: 4, to: 12 });
      expect(places(state)).toEqual(['One.', { at: 4 }, 'Three.']);
      expect(take(state, 'c2').sliceDoc()).toBe('One.\n\nSecond.\n\nThree.');
      expect(take(state, 'c3', 'c1', 'c2').sliceDoc()).toBe('First.\n\nSecond.\n\nThird.');
    });
  });

  it('puts a paragraph deleted between two that the user joined on lines of its own, also once the last one’s lines are gone', () => {
    const three = 'One.\nTwo.\n\nThree.\nLast.';
    const state = edit(stateOf(three, [
      clashOn(three, 'One.', 'First.'), clashOn(three, 'Two.', 'Second.', { id: 'c2' }), clashOn(three, 'Three.', '', { id: 'c3' }),
    ]), { from: 4, to: 11 });
    expect(take(state, 'c3', 'c2').sliceDoc()).toBe('One.\n\nSecond.\n\nLast.');
  });

  it('answers null for a clash that is not open, and shows no clash in an editor without the view', () => {
    expect(takeTheirs(stateOf('Mine.', []), 'c1')).toBeNull();
    expect(shownClashes(EditorState.create({ doc: 'Mine.' }))).toEqual([]);
  });
});

describe('shownClashes', () => {
  const doc = 'Before.\n\nMine.\n\nAfter.';

  it('keeps text typed at either edge of the paragraph inside it, and follows edits around it', () => {
    let state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    state = edit(state, { from: 9, insert: 'All ' });
    state = edit(state, { from: 18, insert: '\nToo.' });
    state = edit(state, { from: 0, insert: 'Now. ' });
    state = edit(state, { from: state.doc.length, insert: '!' });
    expect(places(state)).toEqual(['All Mine.\nToo.']);
  });

  it.each([
    ['under it', 14, '\n\nNew one.', 'Mine.'],
    ['under it, below a blank line that holds spaces', 14, '\n \nNew one.', 'Mine.'],
    ['under a line that belongs to it', 14, ' All.\nToo.\n\nNew one.', 'Mine. All.\nToo.'],
    ['over it', 9, 'New one.\n\n', 'Mine.'],
    ['over it, above a blank line that holds spaces', 9, 'New one.\n \n', 'Mine.'],
    ['over a line that belongs to it', 9, 'New one.\n\nToo.\nAll ', 'Too.\nAll Mine.'],
  ])('leaves a new paragraph %s outside, whether the user types it, pastes it or brings it back by undo', (_name, at, text, held) => {
    const clash = clashOn(doc, 'Mine.', 'Theirs.');
    const state = stateOf(doc, [clash]);
    const long = doc.slice(0, at) + text + doc.slice(at);
    const deleted = edit(stateOf(long, []), { from: at, to: at + text.length }).update({ effects: setClashes.of([clash]) }).state;
    for (const next of [typed(state, at, text), edit(state, { from: at, insert: text }, 'input.paste'), run(deleted, undo)]) {
      expect(next.sliceDoc()).toBe(long);
      expect(places(next)).toEqual([held]);
      expect(take(next, 'c1').sliceDoc()).toBe(long.replace(held, 'Theirs.'));
    }
  });

  it('keeps a blank line that the user makes inside the paragraph, and a paragraph the clash opened with, inside it', () => {
    expect(places(typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 11, '\n\n'))).toEqual(['Mi\n\nne.']);
    const two = 'Before.\n\nOne.\n\nTwo.\n\nAfter.';
    expect(places(typed(stateOf(two, [clashOn(two, 'One.\n\nTwo.', 'Theirs.')]), 19, ' All.\n\nNew one.'))).toEqual(['One.\n\nTwo. All.']);
  });

  it('keeps the blank lines at its ends, until text comes beyond them', () => {
    const spaced = 'Before.\n\n\nMine.\n\n\nAfter.';
    const state = edit(stateOf(spaced, [clashOn(spaced, '\n\nMine.\n\n', 'Theirs.')]), { from: 0, insert: 'Now. ' });
    expect(places(state)).toEqual(['\n\nMine.\n\n']);
    expect(places(typed(state, 20, '\n\nNew one.'))).toEqual(['\n\nMine.']);
    expect(places(typed(state, 15, 'New one.\n\n'))).toEqual(['Mine.\n\n']);
  });

  it('takes a new paragraph in once the user deletes the blank line over it', () => {
    const state = typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 14, '\n\nNew one.');
    expect(places(edit(state, { from: 14, to: 15 }))).toEqual(['Mine.\nNew one.']);
  });

  it.each([
    ['the whole paragraph', 9, 14, 'New one.'],
    ['its end', 11, 14, 'MiNew one.'],
  ])('leaves a second paragraph outside when the user writes two over %s, typed or pasted', (_name, from, to, held) => {
    const state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    const text = 'New one.\n\nAnother.';
    const pasted = edit(state, { from, to, insert: text }, 'input.paste');
    const byKey = typed(edit(state, { from, to, insert: text[0] }, 'input.type'), from + 1, text.slice(1));
    expect(byKey.sliceDoc()).toBe(pasted.sliceDoc());
    expect(places(pasted)).toEqual([held]);
    expect(places(byKey)).toEqual([held]);
    const withBreak = edit(state, { from, to, insert: 'New one.\n' }, 'input.paste');
    expect(places(typed(withBreak, from + 8, '\n\nAnother.'))).toEqual([held]);
  });

  it('never moves to a new paragraph when the user deletes the clash’s own, and takes what is written in its place', () => {
    const state = typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 14, '\n\nNew one.');
    const cleared = edit(state, { from: 9, to: 14 });
    expect(shownClashes(cleared)).toMatchObject([{ from: 9, to: 9, empty: false }]);
    expect(places(typed(cleared, 9, 'Mine now.\n\nAnother.'))).toEqual(['Mine now.']);
    expect(places(edit(state, { from: 9, to: 15 }))).toEqual([{ at: 9 }]);
  });

  it('replaces every shown clash, and moves the new ones with changes added to their transaction', () => {
    const state = stateOf(doc, [clashOn(doc, 'Before.', 'Theirs.', { id: 'old' })]);
    const changes = state.changes({ from: 0, insert: 'Now.\n' });
    const next = state.update({ changes, effects: StateEffect.mapEffects([setClashes.of([clashOn(doc, 'Mine.', 'Theirs.')])], changes) }).state;
    expect(shownClashes(next).map(({ id }) => id)).toEqual(['c1']);
    expect(places(next)).toEqual(['Mine.']);
  });

  it('starts from where a clash stands when the page hands back one that it was shown', () => {
    const state = typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 14, '\n\nNew one.');
    const [shown] = shownClashes(state);
    const next = state.update({
      changes: { from: 0, insert: 'Now. ' }, effects: setClashes.of([{ ...shown, from: shown.from + 5, to: shown.to + 5 }]),
    }).state;
    expect(places(next)).toEqual(['Mine.']);
    expect(places(edit(next, { from: 0, to: 5 }))).toEqual(['Mine.']);
  });

  it('stays the same list while the text does', () => {
    const state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    expect(shownClashes(state.update({ selection: { anchor: 3 } }).state)).toBe(shownClashes(state));
  });

  it('keeps the line of a paragraph whose text the user clears, also in one change with another', () => {
    const cleared = (changes: TransactionSpec['changes']) => shownClashes(edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), changes));
    expect(cleared({ from: 9, to: 14 })).toEqual([expect.objectContaining({ from: 9, to: 9, empty: false })]);
    expect(cleared([{ from: 0, insert: 'New. ' }, { from: 9, to: 14 }])).toEqual([expect.objectContaining({ from: 14, to: 14, empty: false })]);
  });

  it.each([
    ['the line break after it', doc, 'Mine.', { from: 9, to: 15 }, 9],
    ['the line break before it', doc, 'Mine.', { from: 8, to: 14 }, 9],
    ['the line break before it, at the page’s end', 'Before.\n\nMine.', 'Mine.', { from: 8, to: 14 }, 8],
    ['the blank line before it', doc, 'Mine.', { from: 7, to: 14 }, 8],
    ['the blank lines around it', doc, 'Mine.', { from: 7, to: 16 }, 13],
    ['everything', doc, 'Mine.', { from: 0, to: 22 }, 0],
  ])('leaves no line to a paragraph the user deletes with %s, and undo gives it back', (_name, text, mine, changes, at) => {
    const clash = clashOn(text, mine, 'Theirs.');
    let state = edit(stateOf(text, [clash]), changes);
    expect(places(state)).toEqual([{ at }]);
    state = run(state, undo);
    expect(shownClashes(state)).toMatchObject([clash]);
    state = run(state, redo);
    expect(places(state)).toEqual([{ at }]);
  });

  it('leaves no line to a paragraph the user joins to a line and then deletes', () => {
    const joined = 'Before. Mine.\n\nAfter.';
    expect(places(edit(stateOf(joined, [clashOn(joined, 'Mine.', 'Theirs.')]), { from: 8, to: 13 }))).toEqual([{ at: 9 }]);
  });

  it('never takes text that the user types where a deleted paragraph’s neighbors met', () => {
    let state = edit(stateOf('Before.\n\nMine.', [clashOn('Before.\n\nMine.', 'Mine.', 'Theirs.')]), { from: 7, to: 14 });
    state = edit(state, { from: 7, insert: ' And more.' });
    expect(places(state)).toEqual([{ at: 17 }]);
    state = edit(state, { from: 17, insert: '\nLast.' });
    expect(places(state)).toEqual([{ at: 18 }]);
    expect(take(state, 'c1').sliceDoc()).toBe('Before. And more.\n\nTheirs.\n\nLast.');
  });

  /* Another writer's version, which the undo history leaves out. */
  const joinVersion = (state: EditorState, changes: TransactionSpec['changes']) => (
    state.update({ changes, annotations: Transaction.addToHistory.of(false) }).state);

  it.each([
    ['over it', { from: 0, insert: 'New.\n\n' }],
    ['right where it stood', { from: 9, insert: 'New.\n\n' }],
    ['under it', { from: 15, insert: ' New.' }],
  ])('gives a deleted paragraph its place back by undo after a version changed the text %s', (_name, changes) => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 9, to: 16 });
    state = run(joinVersion(state, changes), undo);
    expect(places(state)).toEqual(['Mine.']);
    expect(state.sliceDoc()).toContain('Mine.\n\nAfter.');
  });

  it('gives a deleted paragraph its place back by undo after two versions deleted text over it', () => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 9, to: doc.length });
    state = joinVersion(joinVersion(state, { from: 5, to: 9 }), { from: 1, to: 5 });
    state = run(state, undo);
    expect(state.sliceDoc()).toBe('BMine.\n\nAfter.');
    expect(places(state)).toEqual(['Mine.']);
  });

  it.each([
    ['two places over the clash', [{ from: 0, to: 1, insert: 'A long new line.\n\n' }, { from: 7, to: 11, insert: 'x' }]],
    ['one place at its start', [{ from: 7, to: 11, insert: 'A long new line.' }]],
  ])('keeps a clash in the text by undo when a version deleted all that the user wrote at %s', (_name, changes) => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), changes);
    state = run(joinVersion(state, { from: 0, to: state.doc.length }), undo);
    const [{ from, to }] = shownClashes(state);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThanOrEqual(from);
    expect(to).toBeLessThanOrEqual(state.doc.length);
  });

  it('keeps a deleted paragraph’s place between two lines by undo when a version joined them', () => {
    const state = edit(stateOf(doc, [removedAt(9, 'Theirs.')]), { from: 9, to: 13 });
    const undone = run(joinVersion(state, { from: 7, to: 9 }), undo);
    expect(undone.sliceDoc()).toBe('Before.Mine.\n\nAfter.');
    expect(places(undone)).toEqual([{ at: 13 }]);
  });

  it('gives a paragraph back by undo and redo as it was, for what the user writes next', () => {
    let state = typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 11, ' and');
    state = edit(state, { from: 15, to: 18 }, 'delete.selection');
    const again = run(run(state, undo), redo);
    expect(again.sliceDoc()).toBe(state.sliceDoc());
    expect(places(typed(again, 13, '\n\nNew.'))).toEqual(places(typed(state, 13, '\n\nNew.')));
  });

  it.each([
    ['takes from its end on', 'Mine.\n\nAfter.', { from: 5, to: 13, insert: 'x' }, { from: 2, to: 6 }],
    ['takes from the text after it', 'Mine.\n\nAfter words.', { from: 3, to: 9, insert: 'ab' }, { from: 4, to: 7 }],
    ['takes from the text before it', 'Before words.\n\nMine.', { from: 7, to: 17, insert: 'ab' }, { from: 4, to: 8 }],
    ['takes whole, before text', 'Mine.\nAfter.', { from: 5, to: 6, insert: '' }, { from: 0, to: 5 }],
    ['takes whole, after text', 'Before.\nMine.', { from: 7, to: 8, insert: '' }, { from: 7, to: 12 }],
  ])('gives a paragraph that shares its line back by undo with just its own text, after a deletion that %s', (_name, text, joins, deletes) => {
    const joined = edit(stateOf(text, [clashOn(text, 'Mine.', 'Theirs.')]), joins);
    const state = run(edit(joined, deletes), undo);
    expect(state.sliceDoc()).toBe(joined.sliceDoc());
    expect(places(state)).toEqual(places(joined));
    expect(places(run(state, undo))).toEqual(['Mine.']);
  });

  it('gives a paragraph back whole by undo when a version changed the part that the user left', () => {
    const state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 7, to: 11 });
    expect(places(state)).toEqual(['ne.']);
    expect(places(run(joinVersion(state, { from: 8, insert: 'New' }), undo))).toEqual(['MinNewe.']);
  });

  it('gives each place back by undo when the text was longer then than it is after it', () => {
    let state = edit(stateOf('One.\n\nMine.', [clashOn('One.\n\nMine.', 'Mine.', 'Theirs.')]), { from: 0, to: 11 });
    state = edit(state, { from: 0, insert: 'A long new line.' });
    state = run(run(state, undo), undo);
    expect(places(state)).toEqual(['Mine.']);
    state = edit(state, { from: 0, to: 11, insert: 'A long new line.' });
    expect(places(run(state, undo))).toEqual(['Mine.']);
  });

  it('gives each clash its own place back by undo', () => {
    const two = 'One.\n\nMiddle.\n\nTwo.';
    const clashes = [clashOn(two, 'One.', '1.'), clashOn(two, 'Two.', '2.', { id: 'c2' })];
    const deleted = edit(stateOf(two, clashes), { from: 0, to: 6 });
    expect(places(deleted)).toEqual([{ at: 0 }, 'Two.']);
    expect(shownClashes(run(deleted, undo))).toMatchObject(clashes);
    /* Both hold what the user wrote over the end of one and the start of the
       other, and a version adds text over it that only the second one takes in. */
    let state = edit(stateOf(two, clashes), { from: 0, to: 16, insert: 'New' });
    state = joinVersion(edit(state, { from: 0, to: 3 }), { from: 0, insert: 'Fixed. ' });
    expect(places(run(state, undo))).toEqual(['New', 'Fixed. Newwo.']);
  });

  it('gives a deleted paragraph’s place and a cleared line back by undo', () => {
    const removed = stateOf(doc, [removedAt(9, 'Theirs.')]);
    expect(places(run(edit(removed, { from: 5, to: 12 }), undo))).toEqual([{ at: 9 }]);
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 9, to: 14 });
    state = edit(state, { from: 9, to: 10 });
    expect(places(state)).toEqual([{ at: 9 }]);
    expect(shownClashes(run(state, undo))).toEqual([expect.objectContaining({ from: 9, to: 9, empty: false })]);
  });

  it('gives a place back by undo beside an extension that adds to every transaction', () => {
    let state = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    state = state.update({ effects: StateEffect.appendConfig.of(EditorState.transactionExtender.of(() => ({ effects: [] }))) }).state;
    state = edit(state, [{ from: 0, insert: 'A long new line over it all.\n' }, { from: 9, to: 22 }]);
    expect(places(run(state, undo))).toEqual(['Mine.']);
  });

  it('leaves the undo steps of other edits as the editor groups them', () => {
    const typed = (state: EditorState, userEvent: string) => (
      edit(edit(state, { from: 9, insert: 'a' }, userEvent), { from: 10, insert: 'b' }, 'input.type'));
    const undone = (state: EditorState) => run(state, undo).sliceDoc();
    expect(undone(typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 'input.type'))).toBe(doc);
    expect(undone(typed(stateOf(doc, []), 'input.type.compose'))).toBe(doc);
    const moved = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]).update({ effects: setClashes.of([clashOn(doc, 'After.', 'Theirs.')]) }).state;
    expect(undoDepth(moved)).toBe(0);
  });

  it('leaves the undo steps of a new paragraph beside a clash as the editor groups them', () => {
    const steps = (clashes: readonly ShownClash[]) => {
      let state = typed(stateOf(doc, clashes), 14, '\n\nNew one.');
      const texts: string[] = [];
      while (undoDepth(state) > 0) {
        state = run(state, undo);
        texts.push(state.sliceDoc());
      }
      return texts;
    };
    expect(steps([clashOn(doc, 'Mine.', 'Theirs.')])).toEqual(steps([]));
  });

  it('leaves what the user types at the end of the paragraph and takes back there in one undo step', () => {
    let state = typed(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), 14, ' Alsp');
    state = edit(state, { from: 18, to: 19 }, 'delete.backward');
    state = typed(state, 18, 'o.');
    expect(undoDepth(state)).toBe(1);
    expect(places(run(state, undo))).toEqual(['Mine.']);
    let shorter = stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    for (const at of [13, 12]) shorter = edit(shorter, { from: at, to: at + 1 }, 'delete.backward');
    expect(undoDepth(shorter)).toBe(1);
    expect(places(run(shorter, undo))).toEqual(['Mine.']);
  });

  it('leaves the undo step of a line break that the user deletes away from every clash as the editor groups it', () => {
    let state = stateOf(doc, [clashOn(doc, 'After.', 'Theirs.')]);
    for (const at of [8, 7, 6]) state = edit(state, { from: at, to: at + 1 }, 'delete.backward');
    expect(undoDepth(state)).toBe(1);
  });

  it.each([
    ['start', [10, 19], [4, 10]],
    ['end', [21, 31], [21, 25]],
  ])('gives a paragraph back whole by undo when the user deletes at its %s and types over the line break beside it', (_name, deleted, over) => {
    const long = 'Top one.\n\nMine two.\n\nAnd words.\n\nLast one.';
    const clash = clashOn(long, 'Mine two.\n\nAnd words.', 'Theirs.');
    let state = edit(stateOf(long, [clash]), { from: deleted[0], to: deleted[1] }, 'delete.selection');
    state = edit(state, { from: over[0], to: over[1], insert: 'z' }, 'input.type');
    state = edit(state, { from: over[0] + 1, insert: 'z' }, 'input.type');
    while (undoDepth(state) > 0) state = run(state, undo);
    expect(state.sliceDoc()).toBe(long);
    expect(shownClashes(state)).toMatchObject([clash]);
  });

  it('gives back the part under a blank line that the user deleted key by key', () => {
    const two = 'Before.\n\nOne.\n\nTwo.';
    const clash = clashOn(two, 'One.\n\nTwo.', 'Theirs.');
    let state = stateOf(two, [clash]);
    for (let end = two.length; end > 13; end -= 1) state = edit(state, { from: end - 1, to: end }, 'delete.backward');
    expect(places(state)).toEqual(['One.']);
    while (undoDepth(state) > 0) state = run(state, undo);
    expect(shownClashes(state)).toMatchObject([clash]);
    /* Its blank line is the paragraph's own again. */
    expect(places(typed(state, 19, '\n\nNew one.'))).toEqual(['One.\n\nTwo.']);
  });

  it('undoes a deletion that takes a paragraph’s lines apart from the edits before and after it', () => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 7, to: 8 }, 'delete.backward');
    state = edit(state, { from: 6, to: 13 }, 'delete.backward');
    state = edit(state, { from: 5, to: 6 }, 'delete.backward');
    state = run(state, undo);
    expect(state.sliceDoc()).toBe('Before\n\nAfter.');
    state = run(state, undo);
    expect(places(state)).toEqual(['Mine.']);
    state = run(state, undo);
    expect(shownClashes(state)).toMatchObject([clashOn(doc, 'Mine.', 'Theirs.')]);
  });

  it('undoes a composition over a paragraph’s edge as one step, apart from what the user types next', () => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 12, to: 18, insert: 'k' }, 'input.type.compose.start');
    state = edit(state, { from: 12, to: 13, insert: 'かん' }, 'input.type.compose');
    state = edit(state, { from: 9, to: 14, insert: 'x' }, 'input.type');
    state = run(state, undo);
    expect(state.sliceDoc()).toBe('Before.\n\nMinかんter.');
    state = run(state, undo);
    expect(shownClashes(state)).toMatchObject([clashOn(doc, 'Mine.', 'Theirs.')]);
  });

  it.each([
    ['at its start, at the end of the page', 'Before.\n\nMine.', [9, 9]],
    ['over it and the blank line under it', doc, [9, 16]],
  ])('gives a paragraph back whole by undo of a composition %s', (_name, text, [from, to]) => {
    let state = stateOf(text, [clashOn(text, 'Mine.', 'Theirs.')]);
    state = edit(state, { from, to, insert: 'k' }, 'input.type.compose.start');
    state = edit(state, { from, to: from + 1, insert: 'か' }, 'input.type.compose');
    state = edit(state, { from, to: from + 1, insert: 'かん' }, 'input.type.compose');
    while (undoDepth(state) > 0) state = run(state, undo);
    expect(state.sliceDoc()).toBe(text);
    expect(shownClashes(state)).toMatchObject([clashOn(text, 'Mine.', 'Theirs.')]);
  });

  it.each([
    ['over it', 'Mine.', 'Before.\n\nMine.\n\nAfter.', [5, 9], ['kanji', '漢'], 18, 'Now. Before.\n\nMine.\n\nSo. After.'],
    ['at its end, at the end of the page', 'Mine.\nToo.', 'Before.\n\nMine.\nToo.', [12, 19], ['kan', 'k', ''], 0, 'So. Now. Before.\n\nMine.\nToo.'],
  ])('gives a paragraph back by undo when versions follow a composition %s that ends shorter than it started', (_name, mine, text, [from, till], composed, at, joined) => {
    let state = stateOf(text, [clashOn(text, mine, 'Theirs.')]);
    let to = till;
    for (const [index, insert] of composed.entries()) {
      state = edit(state, { from, to, insert }, index === 0 ? 'input.type.compose.start' : 'input.type.compose');
      to = from + insert.length;
    }
    state = joinVersion(joinVersion(state, { from: 0, insert: 'Now. ' }), { from: at, insert: 'So. ' });
    state = run(state, undo);
    expect(state.sliceDoc()).toBe(joined);
    expect(places(state)).toEqual([mine]);
  });

  it('gives a deleted paragraph’s place back by undo of a composition in the line that the user joined over it', () => {
    const three = 'One.\nTwo.\nThree.';
    let state = edit(stateOf(three, [
      clashOn(three, 'One.', 'First.'), clashOn(three, 'Two.', 'Second.', { id: 'c2' }), clashOn(three, 'Three.', 'Third.', { id: 'c3' }),
    ]), { from: 4, to: 10 });
    state = edit(state, { from: 3, to: 4, insert: 'kanji' }, 'input.type.compose.start');
    state = edit(state, { from: 3, to: 8, insert: '漢' }, 'input.type.compose');
    state = run(joinVersion(state, { from: 0, insert: 'So. ' }), undo);
    expect(state.sliceDoc()).toBe('So. One.Three.');
    expect(places(state).slice(1)).toEqual([{ at: 8 }, 'Three.']);
  });

  it('brings back only the places of clashes that are still open', () => {
    let state = edit(stateOf(doc, [clashOn(doc, 'Mine.', 'Theirs.')]), { from: 9, to: 15 });
    state = state.update({ effects: setClashes.of([]) }).state;
    state = run(state, undo);
    expect(shownClashes(state)).toEqual([]);
  });
});

const actions: ClashActions = { agent: 'Build', writerSessionId: 'build-1', showDiff: vi.fn(), keepYours: vi.fn(), takeTheirs: vi.fn() };

/* happy-dom fires selectionchange inside CodeMirror's own update while the
   editor holds the real focus, which CodeMirror refuses, so the editor's
   focus() is a spy here. */
beforeEach(() => { vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {}); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const onLibraryLink = vi.fn();

function open(doc: string, clashes: readonly ShownClash[], sourceMode = false, more: readonly Extension[] = []) {
  const extensions = [...more, clashView];
  const editor = (source: boolean) => <ClashActionsContext.Provider value={actions}>
    <MarkdownEditor initialText={doc} separator={'\n'} docKey="pg_1" onChange={() => {}} onSave={() => {}} ariaLabel="Markdown" frontmatter
      readerPageId="pg_1" onLibraryLink={onLibraryLink} livePreview={livePreview} sourceMode={source} extensions={extensions} />
  </ClashActionsContext.Provider>;
  const { rerender } = render(editor(sourceMode));
  const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
  expect(ensureSyntaxTree(view.state, view.state.doc.length, 5_000)).not.toBeNull();
  act(() => { view.dispatch({ effects: setClashes.of(clashes) }); });
  return { view, showSource: (source: boolean) => rerender(editor(source)) };
}

const frames = (view: EditorView) => [...view.contentDOM.querySelectorAll<HTMLElement>('.library-clash')];
const lineTexts = (within_: Element, selector: string) => [...within_.querySelectorAll(selector)].map(line => line.textContent);
const yours = (frame: Element) => lineTexts(frame, ':scope > .library-clash__yours');
const theirs = (frame: Element) => frame.querySelector<HTMLElement>('.library-clash__theirs')!;
const marked = (view: EditorView) => lineTexts(view.contentDOM, '.library-clash__word');
/* The marked words of the other side's column, which holds `text`. */
const theirMarks = (text: string) => vi.mocked(paintWords).mock.lastCall![2].map(({ start, end }) => text.slice(start, end));
const parts = (view: EditorView) => [...view.contentDOM.querySelectorAll<HTMLElement>('.library-clash-part')]
  .map(part => part.dataset.clashPart);

/* The parts that leave the room over them which no blank line leaves. */
const closeParts = (view: EditorView) => [...view.contentDOM.querySelectorAll<HTMLElement>('.library-clash-part--close')]
  .map(part => part.dataset.clashPart);

describe('the columns', () => {
  const doc = 'Before.\n\nWait for my answer.\nThen go.\n\nAfter.';
  const mine = 'Wait for my answer.\nThen go.';

  it('wraps the user’s own lines and the other side’s column in one frame, with the clash line over them', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Wait for your answer.\nThen go.')]);
    const [frame] = frames(view);
    expect(frames(view)).toHaveLength(1);
    expect(yours(frame)).toEqual(['Wait for my answer.', 'Then go.']);
    expect(frame.querySelector('.library-clash__yours-first')).toHaveTextContent('Wait for my answer.');
    expect(frame.querySelector('.library-clash__yours-last')).toHaveTextContent('Then go.');
    expect(parts(view)).toEqual(['line c1', 'box c1', 'theirs c1', 'head c1']);
    expect(theirs(frame)).toHaveTextContent('Version 6 · BuildWait for your answer. Then go.');
    expect(marked(view)).toEqual(['my']);
    expect(view.state.sliceDoc()).toBe(doc);
  });

  it('names both columns as groups, announces nothing and takes no focus', () => {
    const before = document.activeElement;
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.')]);
    const text = within(view.contentDOM);
    expect(text.getByRole('group', { name: 'Your text · not saved' })).toContainElement(view.contentDOM.querySelector<HTMLElement>('.library-clash__yours'));
    expect(text.getByRole('group', { name: 'Version 6 · Build' })).toHaveTextContent('Theirs.');
    expect(text.queryByRole('alert')).toBeNull();
    expect(text.queryByRole('status')).toBeNull();
    expect(document.activeElement).toBe(before);
    expect(view.focus).not.toHaveBeenCalled();
  });

  /* The rows of a frame's children, in the order of the document. */
  const rows = (frame: HTMLElement) => [...frame.children].map((child) => {
    if (!(child instanceof HTMLElement)) throw new Error('A frame holds elements only.');
    return [child.dataset.clashPart ?? child.textContent, Number(child.style.getPropertyValue('--library-clash-row'))];
  });
  const endOf = (part: Element | null) => (part instanceof HTMLElement ? Number(part.style.getPropertyValue('--library-clash-end')) : NaN);

  it.each([
    ['on the page’s first line', 'Mine.\n\nAfter.', ['']],
    ['on the page’s last line', 'Before.\n\nMine.', []],
    ['under a line of text', 'Before.\nMine.\nAfter.', ['After.']],
    ['under blank lines alone', '\n\nMine.\n\n\n', ['']],
  ])('starts the frame at the user’s first line and ends it at the line below, for a paragraph %s', (_name, text, below) => {
    const { view } = open(text, [clashOn(text, 'Mine.', 'Theirs.')]);
    expect(frames(view)).toHaveLength(1);
    const [frame] = frames(view);
    expect(yours(frame)).toEqual(['Mine.']);
    expect(lineTexts(frame, ':scope > .cm-line')).toEqual(['Mine.', ...below]);
  });

  it('gives everything in the frame a row under what stands over it, and ends both columns under the user’s last line', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.')]);
    const [frame] = frames(view);
    expect(rows(frame)).toEqual([
      ['line c1', 50], ['box c1', 51], ['theirs c1', 52], ['head c1', 53], ['Wait for my answer.', 100], ['Then go.', 200], ['', 300],
    ]);
    expect(endOf(frame.querySelector('.library-clash-part--box'))).toBe(250);
    expect(endOf(frame.querySelector('.library-clash-part--theirs'))).toBe(250);
    expect(frame.style.gridTemplateRows).toBe('repeat(199, minmax(min-content, 0)) min-content');
    act(() => { view.dispatch({ changes: { from: doc.indexOf('Then'), insert: 'New.\n' }, userEvent: 'input' }); });
    const [taller] = frames(view);
    expect(rows(taller).at(-1)).toEqual(['', 400]);
    expect(taller.nextElementSibling).not.toHaveAttribute('style');
    expect(endOf(taller.querySelector('.library-clash-part--theirs'))).toBe(350);
  });

  it('stands a block that live preview draws right under a clash below its columns', () => {
    const table = 'Mine.\n| A |\n| - |\n| one |';
    const { view } = open(table, [clashOn(table, 'Mine.', 'Theirs.')]);
    const drawn = frames(view)[0].lastElementChild;
    expect(drawn).toHaveAttribute('data-lp-kind', 'table');
    expect(rows(frames(view)[0]).at(-1)?.[1]).toBe(200);
    expect(drawn).not.toHaveClass('library-clash__under-yours');
  });

  it('shows a paragraph whose text the user cleared as removed, and draws the columns again as the user types', () => {
    const { view } = open('Before.\n\nMine.\n\nAfter.', [clashOn('Before.\n\nMine.', 'Mine.', 'Theirs.')]);
    act(() => { view.dispatch({ changes: { from: 9, to: 14 }, userEvent: 'delete' }); });
    expect(parts(view)).toEqual(['removed c1']);
    expect(frames(view)).toEqual([]);
    act(() => { view.dispatch({ changes: { from: 9, insert: 'M' }, userEvent: 'input.type' }); });
    expect(yours(frames(view)[0])).toEqual(['M']);
  });

  it('starts the columns at the first line that has text, below one the user cleared', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.')]);
    act(() => { view.dispatch({ changes: { from: 9, to: 28 }, userEvent: 'delete' }); });
    expect(yours(frames(view)[0])).toEqual(['Then go.']);
    expect(frames(view)[0].firstElementChild).toHaveAttribute('data-clash-part', 'line c1');
    expect(closeParts(view)).toEqual([]);
  });

  it('keeps a blank line that the user adds between the lines in the column', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.')]);
    act(() => { view.dispatch({ changes: { from: doc.indexOf('Then'), insert: '\n' }, userEvent: 'input' }); });
    expect(yours(frames(view)[0])).toEqual(['Wait for my answer.', '', 'Then go.']);
  });

  it('sets a clash off from text right over and under it, where no blank line does', () => {
    const close = 'Before.\nMine.\nAfter.';
    const { view } = open(close, [clashOn(close, 'Mine.', 'Theirs.')]);
    expect(view.contentDOM.querySelector('.library-clash-part--close')).toHaveAttribute('data-clash-part', 'line c1');
    expect(lineTexts(view.contentDOM, '.library-clash__below')).toEqual(['After.']);
    act(() => { view.dispatch({ changes: [{ from: 7, insert: '\n' }, { from: 14, insert: '\n' }], userEvent: 'input' }); });
    expect(view.contentDOM.querySelector('.library-clash-part--close')).toBeNull();
    expect(view.contentDOM.querySelector('.library-clash__below')).toBeNull();
  });

  /* CodeMirror reads the page's line height from the first short line whose
     only children are text. */
  it('keeps the lines that carry a clash’s padding out of CodeMirror’s line height', () => {
    const close = 'Mine.\nBelow.\n\nLast.';
    const { view } = open(close, [clashOn(close, 'Mine.', 'Mine. And more.')], true);
    const bare = [...view.contentDOM.querySelectorAll('.cm-line')].filter(line => line.textContent && line.firstChild?.nodeType === Node.TEXT_NODE);
    expect(bare.map(line => line.textContent)).toEqual(['Last.']);
  });

  it('keeps the column’s element while the user types, and marks the words that differ now', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Wait for your answer.\nThen go.')]);
    const column = theirs(frames(view)[0]);
    act(() => { view.dispatch({ changes: { from: doc.indexOf('my'), to: doc.indexOf('my') + 2, insert: 'your' }, userEvent: 'input.type' }); });
    expect(marked(view)).toEqual([]);
    act(() => { view.dispatch({ changes: { from: doc.indexOf('Then'), insert: 'Only ' }, userEvent: 'input.type' }); });
    expect(marked(view)).toHaveLength(1);
    expect(theirs(frames(view)[0])).toBe(column);
  });

  it('compares again when the clash brings other lines, and not for an edit elsewhere on the page', () => {
    const clash = clashOn(doc, mine, 'Wait for your answer.\nThen go.');
    const { view } = open(doc, [clash]);
    vi.mocked(wordChanges).mockClear();
    act(() => { view.dispatch({ changes: { from: 0, insert: 'All ' }, userEvent: 'input.type' }); });
    expect(wordChanges).not.toHaveBeenCalled();
    act(() => { view.dispatch({ changes: { from: 0, to: 4 }, userEvent: 'delete' }); });
    act(() => { view.dispatch({ effects: setClashes.of([{ ...clash, theirs: ['Wait for my answer.', 'Then stop.'] }]) }); });
    expect(marked(view)).toEqual(['go']);
  });

  it('leaves the mark that joins an added part to its sentence plain, and marks punctuation that changed alone', () => {
    const joined = 'Match my answers, and I’ll start it the same day.';
    expect(marked(open(joined, [clashOn(joined, joined, 'Match my answers.')]).view)).toEqual(['and I’ll start it the same day']);
    cleanup();
    open('Match my answers.', [clashOn('Match my answers.', 'Match my answers.', joined)]);
    expect(theirMarks(joined)).toEqual(['and I’ll start it the same day']);
    cleanup();
    expect(marked(open('Stop.', [clashOn('Stop.', 'Stop.', 'Stop!')]).view)).toEqual(['.']);
  });

  it('marks the right words after a line that ends in a carriage return', () => {
    const mixed = 'One of mine.\r\nTwo of mine.';
    const { view } = open(mixed, [clashOn(mixed, mixed, 'One of mine.\r\nTwo of theirs.')]);
    expect(marked(view)).toEqual(['mine']);
  });

  it('names the user’s column for a clash whose id is no plain word', () => {
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.', { id: 'a b' })]);
    expect(within(view.contentDOM).getByRole('group', { name: 'Your text · not saved' })).toBe(frames(view)[0]);
  });

  it.each([['no lines', []], ['only blank lines', ['', ' ']]])('says that the other side removed the paragraph for %s, and marks nothing', (_name, left) => {
    const { view } = open(doc, [clashOn(doc, mine, '', { theirs: left })]);
    expect(theirs(frames(view)[0])).toHaveTextContent('Build removed this');
    expect(marked(view)).toEqual([]);
  });

  /* Under a column whose text ends in a line break, Chromium writes the first
     character of a composition twice. */
  it('shows no blank line at the end of the other side’s lines, and Use Build’s writes it', () => {
    const { view } = open('Before.\n\nAfter.', [removedAt(9, 'Theirs.\n \n')], true);
    expect(view.contentDOM.querySelector('.library-clash__theirs .library-clash__text')!.textContent).toBe('Theirs.');
    act(() => { view.dispatch(takeTheirs(view.state, 'c1')!); });
    expect(view.state.sliceDoc()).toBe('Before.\n\nTheirs.\n \n\nAfter.');
  });

  it('takes the columns away, and all that React keeps for them, when the clash closes', () => {
    const watched = new Set<Element>();
    vi.stubGlobal('ResizeObserver', class {
      private readonly mine = new Set<Element>();
      observe(element: Element) { watched.add(element); this.mine.add(element); }
      unobserve(element: Element) { watched.delete(element); }
      disconnect() { for (const element of this.mine) watched.delete(element); }
    });
    const { view } = open(doc, [clashOn(doc, mine, 'Theirs.')]);
    const column = theirs(frames(view)[0]);
    expect(watched.has(column)).toBe(true);
    act(() => { view.dispatch(takeTheirs(view.state, 'c1')!); });
    expect(watched.has(column)).toBe(false);
    expect(frames(view)).toEqual([]);
    expect(parts(view)).toEqual([]);
    expect(view.state.sliceDoc()).toBe('Before.\n\nTheirs.\n\nAfter.');
  });
});

describe('a paragraph the user deleted', () => {
  it.each([
    ['in the middle', 'Before.\n\nAfter.', 9],
    ['first on the page', 'After.', 0],
    ['at the page’s end', 'Before.', 7],
    ['at the page’s end, after a final line break', 'Before.\n', 8],
  ])('shows both columns in one widget and wraps no line, for one %s', (_name, doc, at) => {
    const { view } = open(doc, [removedAt(at, 'Theirs.')]);
    expect(parts(view)).toEqual(['removed c1']);
    expect(frames(view)).toEqual([]);
    expect(view.contentDOM.querySelector('.library-clash__yours')).toBeNull();
    const text = within(view.contentDOM);
    expect(text.getByRole('group', { name: 'Your text · not saved' })).toHaveTextContent('You removed this');
    expect(text.getByRole('group', { name: 'Version 6 · Build' })).toHaveTextContent('Theirs.');
  });

  it('stands after the last line at the page’s end, and before the line that follows elsewhere', () => {
    const { view } = open('Before.', [removedAt(7, 'Theirs.')]);
    const widget = view.contentDOM.querySelector('.library-clash-part')!;
    expect(widget.previousElementSibling).toHaveTextContent('Before.');
    cleanup();
    const second = open('Before.\n\nAfter.', [removedAt(9, 'Theirs.')]).view;
    expect(second.contentDOM.querySelector('.library-clash-part')!.nextElementSibling).toHaveTextContent('After.');
    cleanup();
    const broken = open('Before.\n', [removedAt(8, 'Theirs.')]).view;
    expect(broken.contentDOM.querySelector('.library-clash-part')!.nextElementSibling).toHaveClass('cm-line');
  });

  it('is set off from text right over and under it', () => {
    const between = open('Before.\nAfter.', [removedAt(8, 'Theirs.')]).view;
    expect(closeParts(between)).toEqual(['removed c1']);
    expect(lineTexts(between.contentDOM, '.library-clash__below')).toEqual(['After.']);
    cleanup();
    expect(closeParts(open('Top.\n\nBefore.', [removedAt(13, 'Theirs.')]).view)).toEqual(['removed c1']);
  });
});

describe('several clashes', () => {
  const doc = 'One of mine.\n\nBetween.\n\nTwo of mine.';
  const both = () => [
    clashOn(doc, 'One of mine.', 'One of theirs.', { merged: { kind: 'some' } }),
    clashOn(doc, 'Two of mine.', 'Two of theirs.', { id: 'c2', merged: { kind: 'some' } }),
  ];

  it('gives each its own line, columns and buttons, and says what merged only on the first', async () => {
    const user = userEvent.setup();
    const { view } = open(doc, both());
    expect(frames(view).map(yours)).toEqual([['One of mine.'], ['Two of mine.']]);
    expect(lineTexts(view.contentDOM, '.library-clash-line > span:first-child')).toEqual([
      'Build saved version 6 while you were typing. Its other changes are merged in, and its change to this paragraph clashes with yours.',
      'Build saved version 6 while you were typing. Its change to this paragraph clashes with yours.',
    ]);
    const keep = within(view.contentDOM).getAllByRole('button', { name: 'Keep yours' });
    await user.click(keep[1]);
    expect(actions.keepYours).toHaveBeenCalledWith('c2');
  });

  it('draws clashes on lines right after each other in one frame, each with its own rows', () => {
    const close = 'Before.\nOne.\nTwo.\nAfter.';
    const { view } = open(close, [clashOn(close, 'One.', '1.'), clashOn(close, 'Two.', '2.', { id: 'c2' })]);
    expect(frames(view).map(yours)).toEqual([['One.', 'Two.']]);
    expect(parts(view)).toEqual(['line c1', 'box c1', 'theirs c1', 'head c1', 'line c2', 'box c2', 'theirs c2', 'head c2']);
    expect(frames(view)[0].style.gridTemplateRows).toBe('repeat(99, minmax(min-content, 0)) min-content repeat(99, minmax(min-content, 0)) min-content');
    expect(lineTexts(view.contentDOM, '.library-clash__below')).toEqual(['After.']);
    expect(closeParts(view)).toEqual(['line c1', 'line c2']);
    expect(view.contentDOM.querySelector('.library-clash__under-yours')).toBeNull();
  });

  it('puts one whose paragraph the user deleted at the page’s end under the columns of the last', () => {
    const { view } = open('One.', [clashOn('One.', 'One.', '1.'), removedAt(4, '2.', { id: 'c2' })]);
    expect(parts(view)).toEqual(['line c1', 'box c1', 'theirs c1', 'head c1', 'removed c2']);
    expect(closeParts(view)).toEqual(['removed c2']);
  });

  it('gives one that takes another’s place widgets of its own', () => {
    const { view } = open('One.', [clashOn('One.', 'One.', '1.')]);
    act(() => { view.dispatch({ effects: setClashes.of([clashOn('One.', 'One.', '1.', { id: 'c2' })]) }); });
    expect(parts(view)).toEqual(['line c2', 'box c2', 'theirs c2', 'head c2']);
  });

  it('gives clashes with a blank line between them a frame each, which the blank line belongs to the first of', () => {
    const apart = 'One.\n\nTwo.';
    const { view } = open(apart, [clashOn(apart, 'One.', '1.'), clashOn(apart, 'Two.', '2.', { id: 'c2' })]);
    expect(frames(view).map(frame => lineTexts(frame, ':scope > .cm-line'))).toEqual([['One.', ''], ['Two.']]);
  });

  it('puts both clash lines over the columns of the first once the user joins two paragraphs into one line', () => {
    const close = 'Before.\nOne.\nTwo.\nToo.';
    const { view } = open(close, [clashOn(close, 'One.', '1.'), clashOn(close, 'Two.\nToo.', '2.', { id: 'c2' })]);
    act(() => { view.dispatch({ changes: { from: 12, to: 13 }, userEvent: 'delete' }); });
    expect(parts(view)).toEqual(['line c1', 'line c2', 'box c1', 'theirs c1', 'head c1']);
    expect(frames(view).map(yours)).toEqual([['One.Two.']]);
    expect(closeParts(view)).toEqual(['line c1']);
    expect(lineTexts(view.contentDOM, '.cm-lp-no-passage')).toEqual(['One.Two.', 'Too.']);
  });

  it('puts a paragraph deleted between two that the user joined into one line over the columns too', () => {
    const three = 'Zero.\nOne.\n\nTwo.\n\nThree.';
    const { view } = open(three, [
      clashOn(three, 'Zero.\nOne.', '1.'), clashOn(three, 'Two.', '2.', { id: 'c2' }), clashOn(three, 'Three.', '3.', { id: 'c3' }),
    ]);
    act(() => { view.dispatch({ changes: { from: 10, to: 18 }, userEvent: 'delete' }); });
    expect(parts(view)).toEqual(['line c1', 'removed c2', 'line c3', 'box c1', 'theirs c1', 'head c1']);
    expect(yours(frames(view)[0])).toEqual(['Zero.', 'One.Three.']);
    expect(closeParts(view)).toEqual(['line c3']);
    expect(view.contentDOM.querySelector('.library-clash__below')).toBeNull();
  });

  it('sets a clash off from one right over it whose text the user cleared', () => {
    const close = 'One.\nTwo.';
    const { view } = open(close, [clashOn(close, 'One.', '1.'), clashOn(close, 'Two.', '2.', { id: 'c2' })]);
    act(() => { view.dispatch({ changes: { from: 0, to: 4 }, userEvent: 'delete' }); });
    expect(parts(view)).toEqual(['removed c1', 'line c2', 'box c2', 'theirs c2', 'head c2']);
    expect(closeParts(view)).toEqual(['line c2']);
  });

  it('puts a clash under one whose paragraph the user deleted below that one’s columns', () => {
    const close = 'Before.\n\nTwo.';
    const { view } = open(close, [removedAt(9, 'One.', { id: 'c0' }), clashOn(close, 'Two.', '2.')]);
    expect(parts(view)).toEqual(['removed c0', 'line c1', 'box c1', 'theirs c1', 'head c1']);
    expect(view.contentDOM.querySelector('.library-clash__below')).toBeNull();
    expect(closeParts(view)).toEqual(['line c1']);
    cleanup();
    const apart = 'Before.\n\n\nTwo.';
    expect(closeParts(open(apart, [removedAt(9, 'One.', { id: 'c0' }), clashOn(apart, 'Two.', '2.')]).view)).toEqual([]);
  });
});

describe('a very tall clash', () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `Line ${i}.`).join('\n');
  it('shows its columns up to 18 rows, and only the clash line past that', () => {
    const fits = `Before.\n\n${lines(18)}`;
    expect(frames(open(fits, [clashOn(fits, lines(18), 'Theirs.')]).view)).toHaveLength(1);
    cleanup();
    const tall = `Before.\n\n${lines(19)}`;
    const { view } = open(tall, [clashOn(tall, lines(19), 'Theirs.')]);
    expect(frames(view)).toEqual([]);
    expect(parts(view)).toEqual(['line c1']);
    expect(view.contentDOM.querySelectorAll('.cm-lp-no-passage')).toHaveLength(19);
  });

  it('compares no words for it', () => {
    const tall = lines(19);
    open(tall, [clashOn(tall, tall, lines(18))]);
    expect(wordChanges).not.toHaveBeenCalled();
    cleanup();
    open(lines(18), [clashOn(tall, lines(18), lines(17))]);
    expect(wordChanges).toHaveBeenCalled();
  });

  it('counts blank lines, and the rows that a long line wraps to, on either side', () => {
    const spaced = lines(10).replaceAll('\n', '\n\n');
    expect(frames(open(spaced, [clashOn(spaced, spaced, 'Theirs.')]).view)).toEqual([]);
    cleanup();
    const doc = 'One.\nTwo.';
    expect(frames(open(doc, [clashOn(doc, doc, 'word '.repeat(145))]).view)).toEqual([]);
  });

  it('keeps the columns of a one-line paragraph at any length', () => {
    const doc = 'One line.';
    expect(frames(open(doc, [clashOn(doc, doc, lines(60))]).view)).toHaveLength(1);
  });
});

describe('live preview', () => {
  const column = (view: EditorView) => theirs(frames(view)[0]).querySelector('.library-clash__text')!;

  it('draws the other side as the reader does, and as written in View Markdown', () => {
    const doc = 'Before.\n\nMy **bold** words.';
    const { view, showSource } = open(doc, [clashOn(doc, 'My **bold** words.', 'Their **bold** words.')]);
    expect(column(view).querySelector('strong')).toHaveTextContent('bold');
    expect(marked(view)).toEqual(['My']);
    showSource(true);
    expect(column(view)).toHaveTextContent('Their **bold** words.');
    expect(column(view)).toHaveClass('library-clash__source');
    expect(view.contentDOM.querySelector('.library-clash__yours')).toHaveClass('library-clash__source');
    showSource(false);
    expect(column(view).querySelector('strong')).toHaveTextContent('bold');
  });

  it('compares the marks of the Markdown in View Markdown only', () => {
    const [plain, bold] = ['My bold words.', 'My **bold** words.'];
    const { view, showSource } = open(bold, [clashOn(bold, bold, plain)]);
    expect(marked(view)).toEqual([]);
    showSource(true);
    expect(marked(view).join('')).toContain('**');
    cleanup();
    const other = open(plain, [clashOn(plain, plain, bold)]);
    expect(theirMarks(bold)).toEqual([]);
    other.showSource(true);
    expect(theirMarks(bold).join('')).toContain('**');
  });

  it.each([
    ['a table', 'Text.\n\n| A | B |\n| - | - |\n| one | two |\n\nLast.', '| one | two |', '| one | 2 |'],
    ['a code fence', 'Text.\n\n```js\nconst a = 1;\n```\n\nLast.', 'const a = 1;', 'const a = 2;'],
    ['front matter', '---\ntitle: One\n---\n\nLast.', 'title: One', 'title: Two'],
    ['HTML', 'Text.\n\n<div>\none\n</div>\n\nLast.', 'one', 'two'],
    ['a table that only the other side has', 'Text.\n\nMine.', 'Mine.', '| A |\n| - |\n| one |'],
  ])('shows both sides as written for lines in %s', (_name, doc, mine, other) => {
    const { view } = open(doc, [clashOn(doc, mine, other)]);
    expect(column(view)).toHaveClass('library-clash__source');
    expect(column(view).textContent).toBe(other);
    expect(yours(frames(view)[0]).join('\n')).toBe(mine);
  });

  it('draws the reader’s column for a paragraph right under a table', () => {
    const doc = '| A |\n| - |\n| one |\n\nMine.';
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    expect(column(view)).not.toHaveClass('library-clash__source');
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeInTheDocument();
  });

  it('shows a closed block that a clash touches as source, and draws it again once the clash closes', () => {
    const doc = 'Text.\n\n| A | B |\n| - | - |\n| one | two |\n\nLast.';
    const { view } = open(doc, []);
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeInTheDocument();
    act(() => { view.dispatch({ effects: setClashes.of([clashOn(doc, '| one | two |', '| one | 2 |')]) }); });
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeNull();
    act(() => { view.dispatch({ effects: setClashes.of([]) }); });
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeInTheDocument();
  });

  it('draws the columns again when only the parse changes', () => {
    const plain = StreamLanguage.define({ token: (line) => { line.skipToEnd(); return null; } });
    const parsing = new Compartment();
    const fence = '```\nMine.\n```';
    const { view } = open(fence, [clashOn(fence, 'Mine.', 'Theirs.')], false, [Prec.highest(parsing.of(plain))]);
    expect(view.contentDOM.querySelector('.library-clash__source')).toBeNull();
    act(() => { view.dispatch({ effects: parsing.reconfigure([]) }); });
    expect(view.contentDOM.querySelector('.library-clash__source')).not.toBeNull();
  });

  it('shows a table as source where the user deleted one of its rows, wherever the caret is', () => {
    const doc = 'Text.\n\n| A |\n| - |\n| one |\n| three |\n\nLast.';
    const { view } = open(doc, [removedAt(doc.indexOf('| three'), '| two |')]);
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeNull();
    expect(parts(view)).toEqual(['removed c1']);
    expect(view.contentDOM.querySelector('.library-clash-part')!.nextElementSibling).toHaveTextContent('| three |');
  });

  it('leaves a closed block drawn when the user deleted the paragraph beside it', () => {
    const doc = 'Text.\n\n| A |\n| - |\n| one |';
    const { view } = open(doc, [removedAt(7, 'Theirs.')]);
    expect(view.contentDOM.querySelector('[data-lp-kind="table"]')).toBeInTheDocument();
  });

  it.each([
    ['over a table', '^| A |\n| - |\n| one |', false],
    ['under a table', '| A |\n| - |\n| one |^', false],
    ['between the lines of a code fence', '```js\nconst a = 1;\n^const c = 3;\n```', true],
  ])('shows the other side of a paragraph that the user deleted %s as the reader draws it, unless it stood inside', (_name, marked_, asSource) => {
    const { view } = open(marked_.replace('^', ''), [removedAt(marked_.indexOf('^'), 'Their **bold** words.')]);
    expect(view.contentDOM.querySelector('.library-clash__source') !== null).toBe(asSource);
    expect(view.contentDOM.querySelector('.library-clash__theirs strong') !== null).toBe(!asSource);
  });

  it('offers no address button on the clash’s lines, and keeps the shared Tab stop on one that shows', async () => {
    const doc = 'Mine.\n\nAfter.\n\nLast.';
    const { view } = open(doc, []);
    const button = (line: number) => view.contentDOM.querySelector<HTMLButtonElement>(`[data-copy-line="${line}"]`)!;
    act(() => { button(1).focus(); });
    expect(button(1).tabIndex).toBe(0);
    act(() => { view.dispatch({ effects: setClashes.of([clashOn(doc, 'Mine.', 'Theirs.')]) }); });
    expect(getComputedStyle(button(1).closest('.cm-lp-passage')!).display).toBe('none');
    await vi.waitFor(() => expect(button(3).tabIndex).toBe(0));
    expect(button(1).tabIndex).toBe(-1);
    /* The arrow keys move among the buttons that show. */
    act(() => { button(5).focus(); });
    fireEvent.keyDown(button(5), { key: 'Home' });
    expect(button(3)).toHaveFocus();
  });
});

describe('a pasted image', () => {
  const doc = 'Before.\n\nOne.\nTwo.\n\nAfter.';
  const STORED: PageImageUploadResult = { ok: true, link: '../images/0123456789abcdef0123456789abcdef.png' };

  /* Pastes one image at `at`, and answers with the box or the reason drawn for it. */
  async function paste(text: string, clashes: readonly ShownClash[], at: number, result: PageImageUploadResult = STORED) {
    const images = pageImagePaste({ upload: () => Promise.resolve(result), phrases: pastedImagePhrases, pastes: new PendingPastes(), closedText: () => {} });
    const { view } = open(text, clashes, false, [images]);
    act(() => { view.dispatch({ selection: { anchor: at } }); });
    const file = new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' });
    const item = { kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} };
    fireEvent.paste(view.contentDOM, { clipboardData: { files: [file], items: [item], types: ['Files'], getData: () => '' } });
    const drawn = await vi.waitFor(() => {
      const box = view.contentDOM.querySelector<HTMLElement>('.cm-page-image-pasted, .cm-page-image-refused');
      expect(box).not.toBeNull();
      return box!;
    });
    return { view, box: drawn, row: Number(drawn.style.getPropertyValue('--library-clash-row')) };
  }

  it.each([
    ['inside the user’s lines', doc.indexOf('One.') + 4, STORED, 101],
    ['at the end of the last line', doc.indexOf('Two.') + 4, STORED, 201],
    ['at the end of the last line, when it is refused', doc.indexOf('Two.') + 4, { ok: false, refusal: 'unsupported' } as const, 201],
  ])('stands in the user’s column under its line, and over the end of both columns, %s', async (_name, at, result, row) => {
    const pasted = await paste(doc, [clashOn(doc, 'One.\nTwo.', 'Theirs.')], at, result);
    expect(pasted.box.parentElement).toBe(frames(pasted.view)[0]);
    expect(pasted.box).toHaveClass('library-clash__under-yours');
    expect(pasted.row).toBe(row);
    expect(Number(pasted.box.parentElement!.querySelector<HTMLElement>('.library-clash-part--theirs')!.style.getPropertyValue('--library-clash-end'))).toBe(250);
  });

  it('stands in the user’s column at the page’s end too', async () => {
    const pasted = await paste('Mine.', [clashOn('Mine.', 'Mine.', 'Theirs.')], 5);
    expect(pasted.box).toHaveClass('library-clash__under-yours');
    expect(pasted.row).toBe(101);
  });

  it('stands over the clash and outside its columns when it belongs to the line above', async () => {
    const close = 'Before.\nMine.';
    const { view, box } = await paste(close, [clashOn(close, 'Mine.', 'Theirs.')], 7);
    expect(box).not.toHaveClass('library-clash__under-yours');
    expect(box.nextElementSibling).toHaveAttribute('data-clash-part', 'line c1');
    expect(box.parentElement).toBe(frames(view)[0]);
  });

  it('leaves the user’s column when its clash closes, and is back in it when the clash is', async () => {
    const clash = clashOn(doc, 'One.\nTwo.', 'Theirs.');
    const { view, box } = await paste(doc, [clash], doc.indexOf('One.') + 4);
    expect(box).toHaveClass('library-clash__under-yours');
    act(() => { view.dispatch({ effects: setClashes.of([]) }); });
    expect(frames(view)).toHaveLength(0);
    expect(view.contentDOM.contains(box)).toBe(true);
    expect(box).not.toHaveClass('library-clash__under-yours');
    act(() => { view.dispatch({ effects: setClashes.of([clash]) }); });
    expect(box).toHaveClass('library-clash__under-yours');
  });

  it('stands over a clash whose paragraph the user deleted at the page’s end', async () => {
    const { box } = await paste('Before.', [removedAt(7, 'Theirs.')], 7);
    expect(box.nextElementSibling).toHaveAttribute('data-clash-part', 'removed c1');
  });
});

describe('Use Build’s in the editor', () => {
  /* The editor's filters keep a carriage return with its line feed, and lone surrogates out. */
  it('writes a line that holds a carriage return alone, and undo and redo bring each text back', () => {
    const doc = 'Before.\n\nMine.\n\nAfter.';
    const { view } = open(doc, [clashOn(doc, 'Mine.', '', { theirs: ['One\rtwo \uD83D.'] })]);
    act(() => { view.dispatch(takeTheirs(view.state, 'c1')!); });
    const taken = 'Before.\n\nOne\rtwo \uFFFD.\n\nAfter.';
    expect(view.state.sliceDoc()).toBe(taken);
    expect(parts(view)).toEqual([]);
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe(doc);
    act(() => { redo(view); });
    expect(view.state.sliceDoc()).toBe(taken);
  });

  it('goes back to the user’s paragraph with an undo, words that a later version put into it included', () => {
    const doc = 'Before.\n\nMine.\n\nAfter.';
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'The job runs once.')]);
    act(() => { view.dispatch(takeTheirs(view.state, 'c1')!); });
    const at = view.state.sliceDoc().indexOf(' once');
    act(() => {
      view.dispatch({
        changes: [{ from: at, insert: ' at least' }, { from: at + ' once.'.length, insert: '\n\nTheirs.' }],
        annotations: [Transaction.addToHistory.of(false), joinsVersion.of(true)],
      });
    });
    const joined = 'Before.\n\nThe job runs at least once.\n\nTheirs.\n\nAfter.';
    expect(view.state.sliceDoc()).toBe(joined);
    act(() => { undo(view); });
    expect(view.state.sliceDoc()).toBe('Before.\n\nMine.\n\nTheirs.\n\nAfter.');
    act(() => { redo(view); });
    expect(view.state.sliceDoc()).toBe(joined);
  });
});

describe('the buttons', () => {
  const doc = 'Before.\n\nMine.';

  it('run the page’s actions, and a press keeps the caret and the focus where they are', async () => {
    const user = userEvent.setup();
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    act(() => { view.dispatch({ selection: { anchor: 3 } }); });
    const button = (name: string) => within(view.contentDOM).getByRole('button', { name });
    await user.click(button('Show diff'));
    await user.click(button('Keep yours'));
    await user.click(button('Use Build’s'));
    expect(actions.showDiff).toHaveBeenCalledTimes(1);
    expect(actions.keepYours).toHaveBeenCalledWith('c1');
    expect(actions.takeTheirs).toHaveBeenCalledWith('c1');
    expect(view.state.selection.main.head).toBe(3);
    /* False when a listener prevents the press's default, which moves the focus. */
    for (const name of ['Show diff', 'Keep yours', 'Use Build’s']) expect(fireEvent.mouseDown(button(name))).toBe(false);
  });

  it('come before the other side’s column in the Tab order, each with a Tab stop', () => {
    const linked = 'Before.\n\nMine.';
    const { view } = open(linked, [clashOn(linked, 'Mine.', 'See [the docs](https://example.com/).')]);
    const stops = [...view.contentDOM.querySelectorAll<HTMLElement>('.library-clash-part :is(button, a[href])')];
    expect(stops.map(stop => stop.textContent)).toEqual(['Show diff', 'Keep yours', 'Use Build’s', 'the docs (opens in new window)']);
    expect(stops.every(stop => stop.tabIndex === 0)).toBe(true);
  });

  it('leave a Library link in the other side’s column to the page', async () => {
    const user = userEvent.setup();
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'See [the plan](library:pg_2).')]);
    await user.click(within(view.contentDOM).getByText('the plan'));
    expect(onLibraryLink).toHaveBeenCalledWith('library:pg_2');
  });

  it('leave a press to themselves and a drop to the editor', () => {
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    const seen: string[] = [];
    const listen = EditorView.domEventHandlers({
      mousedown: () => { seen.push('mousedown'); return true; },
      dragover: () => { seen.push('dragover'); return true; },
      drop: () => { seen.push('drop'); return true; },
    });
    act(() => { view.dispatch({ effects: StateEffect.appendConfig.of(listen) }); });
    const column = view.contentDOM.querySelector('.library-clash__theirs')!;
    fireEvent.mouseDown(column);
    fireEvent.dragOver(column);
    fireEvent.drop(column);
    expect(seen).toEqual(['dragover', 'drop']);
  });
});

describe('an input method', () => {
  const doc = 'Mine.\n\nAfter.';
  const compose = (view: EditorView, from: number, insert: string) => act(() => {
    view.dispatch({ changes: { from, insert }, userEvent: 'input.type.compose' });
  });

  it('only moves the drawing while it composes, and has it drawn again at the end', async () => {
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Mine. Theirs.')]);
    compose(view, 5, ' にほん');
    expect(marked(view)).toEqual([]);
    expect(yours(frames(view)[0])).toEqual(['Mine. にほん']);
    act(() => { view.dispatch({ selection: { anchor: 1 } }); });
    expect(marked(view)).toEqual([]);
    fireEvent(view.contentDOM, new CompositionEvent('compositionend', { bubbles: true }));
    await vi.waitFor(() => expect(marked(view)).toEqual(['にほん']));
  });

  it('keeps the lines a composition pushes on inside the frame', () => {
    const lines = 'One.\nTwo.\n\nAfter.';
    const { view } = open(lines, [clashOn(lines, 'One.\nTwo.', 'Theirs.')]);
    compose(view, 4, 'にほんごです');
    expect(yours(frames(view)[0])).toEqual(['One.にほんごです', 'Two.']);
  });

  /* CodeMirror builds a frame anew when a composition starts on an empty line
     that is its first, and Chromium then writes the first character twice. */
  it('starts no frame at an empty line', () => {
    const lines = '\nOne.\n\nTwo.\nThree.';
    const { view } = open(lines, [
      clashOn(lines, 'One.', '1.'), clashOn(lines, 'Two.', '2.', { id: 'c2' }), clashOn(lines, 'Three.', '3.', { id: 'c3' }),
    ]);
    const firstLines = () => frames(view).map(frame => frame.querySelector('.cm-line')!.textContent);
    expect(firstLines()).toEqual(['One.', 'Two.']);
    act(() => { view.dispatch({ changes: { from: 7, to: 11 }, userEvent: 'delete' }); });
    expect(firstLines()).toEqual(['One.', 'Three.']);
  });

  it('draws nothing again while the next composition runs, or after one outside every clash’s drawing', async () => {
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    const dispatch = vi.spyOn(view, 'dispatch');
    const end = async () => {
      fireEvent(view.contentDOM, new CompositionEvent('compositionend', { bubbles: true }));
      await new Promise(resolve => { setTimeout(resolve, 5); });
    };
    await end();
    expect(dispatch).not.toHaveBeenCalled();
    compose(view, 5, 'に');
    dispatch.mockClear();
    const composing = vi.spyOn(EditorView.prototype, 'composing', 'get').mockReturnValue(true);
    await end();
    expect(dispatch).not.toHaveBeenCalled();
    composing.mockReturnValue(false);
    await act(end);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('adds nothing to a composition on a page with no clash', async () => {
    const { view } = open(doc, []);
    compose(view, 5, 'に');
    const dispatch = vi.spyOn(view, 'dispatch');
    fireEvent(view.contentDOM, new CompositionEvent('compositionend', { bubbles: true }));
    await new Promise(resolve => { setTimeout(resolve, 5); });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('has the drawing follow at once when a clash closes or the text changes another way', () => {
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Mine. Theirs.')]);
    compose(view, 5, ' にほん');
    act(() => { view.dispatch({ changes: { from: 0, insert: 'All ' }, userEvent: 'input.type' }); });
    expect(marked(view)).toContain('にほん');
    compose(view, 0, 'に');
    act(() => { view.dispatch({ effects: setClashes.of([]) }); });
    expect(frames(view)).toEqual([]);
  });

  it('draws nothing again once the editor is gone', async () => {
    const { view } = open(doc, [clashOn(doc, 'Mine.', 'Theirs.')]);
    compose(view, 5, 'に');
    const dispatch = vi.spyOn(view, 'dispatch');
    fireEvent(view.contentDOM, new CompositionEvent('compositionend', { bubbles: true }));
    cleanup();
    await new Promise(resolve => { setTimeout(resolve, 5); });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('a widget that leaves the screen', () => {
  it('keeps the height it last had, until its content is there again', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
      return this.classList.contains('library-clash-part--line') ? 87 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      return new DOMRect(0, 0, 0, this.classList.contains('library-clash__theirs') ? 140 : 0);
    });
    const doc = 'Mine.\n\nAfter.';
    const clash = clashOn(doc, 'Mine.', 'Theirs.');
    const { view } = open(doc, [clash]);
    const room = (part: string) => view.contentDOM.querySelector<HTMLElement>(`[data-clash-part="${part} c1"]`)!
      .style.getPropertyValue('--library-clash-room');
    expect(room('line')).toBe('');
    act(() => { view.dispatch({ changes: { from: doc.length, insert: '!' } }); });
    await vi.waitFor(() => {
      act(() => { view.dispatch({ effects: setClashes.of([]) }); });
      act(() => { view.dispatch({ effects: setClashes.of([clash]) }); });
      expect(room('line')).toBe('87px');
    });
    expect(room('theirs')).toBe('140px');
  });
});
