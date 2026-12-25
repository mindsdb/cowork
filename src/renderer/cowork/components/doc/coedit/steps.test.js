import { describe, expect, it } from 'vitest';
import shared from '../../../__fixtures__/docs-coedit/merge_examples.json';
import edits from '../../../__fixtures__/docs-coedit/doc_edits.json';
import { applyLogged, diffDocs } from './applyBatch';
import { fromOp, invertSteps, runSteps, shift, toOp } from './steps';

const tab = (blocks) => ({ id: 't', title: 'T', blocks });

describe('the rules the server merges by', () => {
  it('are of the version this editor knows', () => {
    expect([shared.version, edits.version]).toEqual([1, 1]);
  });

  it.each(shared.examples.map((e) => [e.name, e]))('%s', (_name, { tab: blocks, first, late, result, refused }) => {
    if (refused) {
      expect(() => shift(late, first, false)).toThrow(`refused: ${refused}`);
      return;
    }
    const [carried] = shift(late, first, false);
    expect(runSteps(runSteps(tab(blocks), first), carried).blocks).toEqual(result);
  });
});

describe('steps', () => {
  const blocks = [{ id: 'a', type: 'paragraph', text: 'one😀' }, { id: 'n', type: 'callout', title: 'Note', text: 'body' }];

  it.each([
    [[{ split: 'a', at: 1, block: { id: 'b', type: 'paragraph' } }, { edit: 'b', field: 'text', ops: [1, 'x'] }]],
    [[{ merge: 'n', to: 'a', at: 4, len: 4, tail: 0 }]],
    [[{ merge: 'n', to: 'a', at: 1, len: 4, tail: 3 }]],
    [[{ edit: 'n', field: 'title', ops: [{ d: 4 }] }]],
    [[{ rm: 'a', after: null }, { add: 'z', block: { id: 'z', type: 'divider' }, after: 'n' }]],
  ])('are taken back by their inverse: %j', (steps) => {
    const before = tab(blocks);
    expect(runSteps(runSteps(before, steps), invertSteps(before, steps)).blocks).toEqual(blocks);
    expect(before.blocks).toBe(blocks); // and nothing was written into the doc they were given
  });

  it('a callout whose title is emptied has none', () => {
    const [, callout] = runSteps(tab(blocks), [{ edit: 'n', field: 'title', ops: [{ d: 4 }] }]).blocks;
    expect('title' in callout).toBe(false);
  });

  it('refuse a block that is gone and a place the text does not have', () => {
    const wrong = (step) => () => runSteps(tab(blocks), [step]);
    expect(wrong({ edit: 'x', field: 'text', ops: ['a'] })).toThrow('refused: gone');
    expect(wrong({ edit: 'a', field: 'code', ops: ['a'] })).toThrow('refused: gone');
    expect(wrong({ split: 'a', at: 9, block: { id: 'b', type: 'paragraph' } })).toThrow('refused: reload');
    expect(wrong({ merge: 'n', to: 'a', at: 3, len: 4, tail: 0 })).toThrow('refused: reload');
  });

  it('are the operations the server reads', () => {
    for (const step of [
      { edit: 'a', field: 'text', ops: [1, 'x'] },
      { split: 'a', at: 1, block: { id: 'b', type: 'paragraph' } },
      { merge: 'n', to: 'a', at: 4, len: 4, tail: 0 },
    ]) expect(fromOp(toOp(step))).toEqual(step);
  });
});

describe("the server's record of an edit", () => {
  it.each(edits.edits.map((e) => [e.name, e]))('%s leaves the doc the server has', (_name, { edit, after }) => {
    expect(applyLogged(edits.before, edit)).toEqual(after);
  });

  it.each([
    [{ cells: [{ table: 'none', row: 'r', col: 'c', value: '1' }] }],
    [{ set: [{ id: 'none', set: { done: true }, drop: [] }] }],
    [{ order: ['none'] }],
    [{ touched: ['none'] }],
  ])('that names a block not here does not fit: %j', (made) => {
    const tabs = { [edits.before.tabs[0].id]: { steps: [], cells: [], set: [], order: null, touched: [], ...made } };
    expect(() => applyLogged(edits.before, { rev: 2, by: 'user', doc: null, tabs })).toThrow('refused: gone');
  });

  it('leaves the blocks and tabs it does not name as they were', () => {
    const { edit } = edits.edits.find((e) => e.name === 'text');
    const after = applyLogged(edits.before, edit);
    expect(after.tabs[1]).toBe(edits.before.tabs[1]);
    expect(after.tabs[0].blocks[1]).toBe(edits.before.tabs[0].blocks[1]);
  });

  it.each(edits.edits.map((e) => [e.name, e]))('%s: what became of the text is told from the two docs alone', (_name, { after }) => {
    const steps = diffDocs(edits.before, after);
    // What isn't text (a type, a callout's title that went with it) is not told this way.
    const text = (blocks) => blocks.map((b) => [b.id, b.text, b.code]).sort();
    for (const old of edits.before.tabs) {
      const now = after.tabs.find((t) => t.id === old.id);
      if (now) expect(text(runSteps(old, steps[old.id] || []).blocks)).toEqual(text(now.blocks));
    }
  });
});

it('no block comes twice: neither put back nor split off under an id that is there', () => {
  const tab = { id: 't', blocks: [{ id: 'a', type: 'paragraph', text: 'one' }, { id: 'b', type: 'paragraph', text: 'two' }] };
  const code = (step) => { try { runSteps(tab, [step]); return null; } catch (e) { return e.code; } };
  expect(code({ add: 'b', block: { id: 'b', type: 'paragraph', text: '' }, after: 'a' })).toBe('changed');
  expect(code({ split: 'a', at: 1, block: { id: 'b', type: 'paragraph' } })).toBe('changed');
  expect(code({ split: 'a', at: 1, block: { id: 'c', type: 'paragraph' } })).toBe(null);
});
