import { describe, expect, it } from 'vitest';
import { asEdits, asShown } from './editorOps';
import { applyOps } from './lateOps';

const p = (id, text, more) => ({ id, type: 'paragraph', text, ...more });
const docOf = (...blocks) => ({ title: 'T', rev: 1, tabs: [{ id: 't', title: 'T', blocks }] });
const after = (doc, ops) => applyOps(doc, asEdits(doc, ops, { tab: 't' }), { tab: 't' }).tabs[0].blocks;
const text = (id, edit, field = 'text') => ({ op: 'text', id, field, edit });
const block = { id: 'n', type: 'paragraph' };

describe('asEdits', () => {
  it('sends what was typed, not the whole text', () => {
    const doc = docOf(p('a', 'one two'));
    expect(asEdits(doc, [{ op: 'update', id: 'a', set: { text: 'one, two' }, was: { text: 'one two' } }], { tab: 't' }))
      .toEqual([text('a', [3, ','])]);
  });

  it('keeps what others typed since the text was shown', () => {
    const doc = docOf(p('a', 'now one two three'));
    const typed = { op: 'update', id: 'a', set: { text: 'one, two' }, was: { text: 'one two' } };
    expect(after(doc, [typed])[0].text).toBe('now one, two three');
  });

  it('splits an update into the text and the rest, and drops what changes nothing', () => {
    const doc = docOf(p('a', '# Plan'));
    const ops = [{ op: 'update', id: 'a', set: { type: 'heading', level: 1, text: 'Plan' }, was: { text: '# Plan' } }];
    expect(asEdits(doc, ops, { tab: 't' })).toEqual([text('a', [{ d: 2 }]), { op: 'update', id: 'a', set: { type: 'heading', level: 1 } }]);
    expect(asEdits(doc, [{ op: 'update', id: 'a', set: { text: '# Plan' }, was: { text: '# Plan' } }], { tab: 't' })).toEqual([]);
  });

  it('leaves the marks as they are written when the words read the same', () => {
    const doc = docOf(p('a', 'a __bold__ word'));
    const shown = asShown('a __bold__ word');
    expect(asEdits(doc, [{ op: 'update', id: 'a', set: { text: shown }, was: { text: 'a __bold__ word' } }], { tab: 't' })).toEqual([]);
    expect(after(doc, [{ op: 'update', id: 'a', set: { text: `${shown}s` }, was: { text: 'a __bold__ word' } }])[0].text).toBe('a __bold__ words');
  });

  it.each([['code', { id: 'a', type: 'code', code: 'x = 1' }, 'x = 12'], ['title', { id: 'a', type: 'callout', title: 'x = 1', text: '' }, 'x = 12']])(
    'edits a %s the same way', (field, b, next) => {
      expect(asEdits(docOf(b), [{ op: 'update', id: 'a', set: { [field]: next } }], { tab: 't' })).toEqual([text('a', [5, '2'], field)]);
    },
  );

  it('a title that is not text (a chart\'s) goes as it is', () => {
    const op = { op: 'update', id: 'c', set: { title: 'Sales' } };
    expect(asEdits(docOf({ id: 'c', type: 'chart', title: 'Old' }), [op], { tab: 't' })).toEqual([op]);
  });

  it('a split is one op, its marks closed and opened around the cut', () => {
    const doc = docOf(p('a', 'a **bold** word'));
    const split = { op: 'split', id: 'a', before: 'a **bo**', after: '**ld** word', block, was: { text: 'a **bold** word' } };
    expect(asEdits(doc, [split], { tab: 't' }).map((op) => op.op)).toEqual(['text', 'split']);
    expect(after(doc, [split]).map((b) => b.text)).toEqual(['a **bo**', '**ld** word']);
  });

  it('a split keeps what others typed on both sides of it', () => {
    const doc = docOf(p('a', 'so one two more'));
    const split = { op: 'split', id: 'a', before: 'one', after: ' two', block, was: { text: 'one two' } };
    expect(after(doc, [split]).map((b) => b.text)).toEqual(['so one', ' two more']);
  });

  it('a split beside marks written another way still cuts where the caret was', () => {
    const doc = docOf(p('a', '__x__ y'));
    const split = { op: 'split', id: 'a', before: '**x**', after: ' y', block, was: { text: '__x__ y' } };
    expect(after(doc, [split]).map((b) => b.text)).toEqual(['__x__', ' y']);
  });

  it('a join names how long each text is at that moment', () => {
    const doc = docOf(p('a', 'one 😀'), p('b', 'two'));
    const ops = [{ op: 'update', id: 'b', set: { text: 'two!' }, was: { text: 'two' } }, { op: 'merge', from: 'b', to: 'a' }];
    expect(asEdits(doc, ops, { tab: 't' })).toEqual([text('b', [3, '!']), { op: 'merge', from: 'b', to: 'a', at: 5, len: 4 }]);
    expect(after(doc, ops).map((b) => b.text)).toEqual(['one 😀two!']);
  });

  it('text typed in a block that is gone is still an edit, for the person to have back', () => {
    const op = { op: 'update', id: 'gone', set: { text: 'one more' }, was: { text: 'one' } };
    expect(asEdits(docOf(p('a', '')), [op], { tab: 't' })).toEqual([text('gone', [3, ' more'])]);
  });

  it('a set worked out from the block is worked out on the doc as it is now', () => {
    const doc = docOf(p('a', 'one'));
    expect(asEdits(doc, [{ op: 'update', id: 'a', set: (b) => ({ text: `${b.text}!` }) }], { tab: 't' })).toEqual([text('a', [3, '!'])]);
  });
});
