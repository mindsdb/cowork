import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';

import { joinsVersion } from '../editorJoin';
import { caretTouches, userCaret } from './caretSpan';

const TEXT = '# Title\n\nSome **bold** text.\n';

function stateOf(text = TEXT): EditorState {
  return EditorState.create({ doc: text, extensions: [userCaret] });
}

function userSelects(state: EditorState, anchor: number, head = anchor): EditorState {
  return state.update({ selection: EditorSelection.single(anchor, head), userEvent: 'select.pointer' }).state;
}

describe('userCaret', () => {
  it('starts empty, so a caret the editor opens with reveals nothing', () => {
    const state = EditorState.create({ doc: TEXT, selection: { anchor: 3 }, extensions: [userCaret] });
    expect(state.field(userCaret)).toBeNull();
    expect(caretTouches(state, 0, state.doc.length)).toBe(false);
  });

  it('stays empty when code moves the selection, as initialLine and revealLine do', () => {
    const state = stateOf().update({ selection: { anchor: 12 } }).state;
    expect(state.field(userCaret)).toBeNull();
  });

  it('follows a click, an arrow key and a selection the user makes', () => {
    expect(userSelects(stateOf(), 12).field(userCaret)).toEqual([{ from: 12, to: 12 }]);
    const keyed = stateOf().update({ selection: { anchor: 4 }, userEvent: 'select' }).state;
    expect(keyed.field(userCaret)).toEqual([{ from: 4, to: 4 }]);
    expect(userSelects(stateOf(), 20, 10).field(userCaret)).toEqual([{ from: 10, to: 20 }]);
  });

  it('keeps every range of a multiple selection', () => {
    const state = EditorState.create({
      doc: TEXT, extensions: [userCaret, EditorState.allowMultipleSelections.of(true)],
    });
    const next = state.update({
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.range(14, 18)]), userEvent: 'select',
    }).state;
    expect(next.field(userCaret)).toEqual([{ from: 2, to: 2 }, { from: 14, to: 18 }]);
  });

  it('follows typing, a paste, a delete and an undo', () => {
    const typed = stateOf().update({ changes: { from: 9, insert: 'x' }, selection: { anchor: 10 }, userEvent: 'input.type' }).state;
    expect(typed.field(userCaret)).toEqual([{ from: 10, to: 10 }]);
    const pasted = stateOf().update({ changes: { from: 9, insert: 'ab' }, selection: { anchor: 11 }, userEvent: 'input.paste' }).state;
    expect(pasted.field(userCaret)).toEqual([{ from: 11, to: 11 }]);
    const deleted = typed.update({ changes: { from: 9, to: 10 }, selection: { anchor: 9 }, userEvent: 'delete.backward' }).state;
    expect(deleted.field(userCaret)).toEqual([{ from: 9, to: 9 }]);
    const undone = typed.update({ changes: { from: 9, to: 10 }, selection: { anchor: 9 }, userEvent: 'undo' }).state;
    expect(undone.field(userCaret)).toEqual([{ from: 9, to: 9 }]);
  });

  it('follows Ctrl-T on a Mac, which swaps two letters, and a drag that moves text', () => {
    for (const userEvent of ['move.character', 'move.drop']) {
      const moved = userSelects(stateOf(), 4).update({ changes: { from: 0, insert: 'x' }, selection: { anchor: 6 }, userEvent }).state;
      expect(moved.field(userCaret)).toEqual([{ from: 6, to: 6 }]);
    }
  });

  it('carries the caret through an edit that comes with no user event', () => {
    const state = userSelects(stateOf(), 12);
    const next = state.update({ changes: { from: 0, insert: 'ab' } }).state;
    expect(next.field(userCaret)).toEqual([{ from: 14, to: 14 }]);
    const removed = next.update({ changes: { from: 0, to: 2 } }).state;
    expect(removed.field(userCaret)).toEqual([{ from: 12, to: 12 }]);
  });

  it('goes where the selection goes when text comes in right at its ends', () => {
    const added = { from: 14, insert: '\n\n## Theirs' };
    const caret = userSelects(stateOf(), 14).update({ changes: added }).state;
    expect(caret.field(userCaret)).toEqual([{ from: 14, to: 14 }]);
    const selected = userSelects(stateOf(), 9, 14).update({ changes: [{ from: 9, insert: 'ab' }, added] }).state;
    expect(selected.field(userCaret)).toEqual([{ from: 11, to: 16 }]);
    expect(selected.selection.main).toMatchObject({ from: 11, to: 16 });
  });

  it('stays the user\'s when a join takes a caret at the text\'s start past what it adds there', () => {
    const joined = { changes: { from: 0, insert: '# Theirs\n\n' }, selection: { anchor: 10 }, annotations: joinsVersion.of(true) };
    expect(userSelects(stateOf(), 0).update(joined).state.field(userCaret)).toEqual([{ from: 10, to: 10 }]);
    /* A caret that code put at the start stays code's. */
    expect(stateOf().update(joined).state.field(userCaret)).toBeNull();
  });

  it('goes to the start of the words that a join puts in place of the selected ones', () => {
    const joined = { changes: { from: 9, to: 28, insert: '**Theirs** now.' }, selection: { anchor: 9 }, annotations: joinsVersion.of(true) };
    expect(userSelects(stateOf(), 14, 22).update(joined).state.field(userCaret)).toEqual([{ from: 9, to: 9 }]);
  });

  it('clears when code sets the selection after the user moved the caret', () => {
    const state = userSelects(stateOf(), 12).update({ selection: { anchor: 0 } }).state;
    expect(state.field(userCaret)).toBeNull();
  });

  it('clears when the whole text is replaced, as a merge does, instead of moving to the start', () => {
    const state = userSelects(stateOf(), 12);
    const next = state.update({ changes: { from: 0, to: state.doc.length, insert: '# New\n\nText.\n' } }).state;
    expect(next.field(userCaret)).toBeNull();
  });

  it('stays the same on a transaction that changes nothing', () => {
    const state = userSelects(stateOf(), 12);
    const before = state.field(userCaret);
    expect(state.update({}).state.field(userCaret)).toBe(before);
  });
});

describe('caretTouches', () => {
  it('counts a caret at either end of a span as inside it', () => {
    const state = userSelects(stateOf(), 14);
    expect(caretTouches(state, 14, 22)).toBe(true);
    expect(caretTouches(state, 6, 14)).toBe(true);
    expect(caretTouches(state, 15, 22)).toBe(false);
  });

  it('counts a selection that overlaps a span', () => {
    const state = userSelects(stateOf(), 10, 16);
    expect(caretTouches(state, 14, 22)).toBe(true);
    expect(caretTouches(state, 17, 22)).toBe(false);
  });

  it('is false in a state without the field', () => {
    expect(caretTouches(EditorState.create({ doc: TEXT }), 0, 5)).toBe(false);
  });
});
