// The doc change an edit over a selection across blocks makes, read off a page
// of leaves the way DocCanvas draws them.
import { afterEach, describe, expect, it } from 'vitest';
import { crossEditPlan, editingHost, leafOf, selectionSpan } from './crossEdit';
import { escapeMd } from './docModel';

function page(html) {
  const root = document.createElement('div');
  root.setAttribute('contenteditable', 'true');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

const text = (id, value, field = 'text') => `<div data-block-id="${id}"><div data-doc-leaf="${field}">${value}</div></div>`;
const island = (id, value) => `<div data-block-id="${id}"><div contenteditable="false">${value}</div></div>`;
const leafNode = (root, id, field = 'text') => root.querySelector(`[data-block-id="${id}"] [data-doc-leaf="${field}"]`).firstChild;

function rangeOf(startNode, startOffset, endNode, endOffset) {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

afterEach(() => {
  document.body.innerHTML = '';
  window.getSelection().removeAllRanges();
});

describe('crossEditPlan', () => {
  it('joins what is left of the first and last block, and the blocks between go', () => {
    const root = page(text('b_1', 'Hello world') + island('c_1', 'chart') + text('b_2', 'Middle') + text('b_3', 'Last line'));
    const range = rangeOf(leafNode(root, 'b_1'), 5, leafNode(root, 'b_3'), 4);
    const plan = crossEditPlan(root, range, { text: '!' });
    expect(plan.ops).toEqual([
      { op: 'update', id: 'b_1', set: { text: 'Hello! line' } },
      { op: 'delete', target: ['c_1', 'b_2', 'b_3'] },
    ]);
    expect(plan.focus).toEqual({ id: 'b_1', field: 'text', where: 6 });
  });

  it('Enter keeps the last block apart, with what followed the selection, and the caret goes to its start', () => {
    const root = page(text('b_1', 'Hello world') + text('b_2', 'Middle') + text('b_3', 'Last line'));
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1'), 5, leafNode(root, 'b_3'), 4), { split: true });
    expect(plan.ops).toEqual([
      { op: 'update', id: 'b_1', set: { text: 'Hello' } },
      { op: 'update', id: 'b_3', set: { text: ' line' } },
      { op: 'delete', target: ['b_2'] },
    ]);
    expect(plan.focus).toEqual({ id: 'b_3', field: 'text', where: 0 });
  });

  it('keeps the inline marks on each side and escapes the marks in what was typed', () => {
    const root = page(text('b_1', 'a <strong>bold</strong> word') + text('b_2', 'an <em>em</em> end'));
    const strong = root.querySelector('strong').firstChild;
    const plan = crossEditPlan(root, rangeOf(strong, 2, leafNode(root, 'b_2'), 3), { text: '*' });
    expect(plan.ops[0]).toEqual({ op: 'update', id: 'b_1', set: { text: `a **bo**${escapeMd('*')}*em* end` } });
    expect(escapeMd('*')).not.toBe('*');
  });

  it('a block selected to its end goes whole, and Enter then opens an empty line', () => {
    const root = page(text('b_1', 'One') + text('b_2', 'Two') + island('c_1', 'chart'));
    const chart = root.querySelector('[data-block-id="c_1"] div').firstChild;
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1'), 1, chart, 2), { split: true });
    const [update, insert, del] = plan.ops;
    expect(update).toEqual({ op: 'update', id: 'b_1', set: { text: 'O' } });
    expect(insert).toMatchObject({ op: 'insert', position: { after: 'b_1' }, blocks: [{ type: 'paragraph', text: '' }] });
    expect(del).toEqual({ op: 'delete', target: ['b_2'] });
    expect(plan.focus).toEqual({ id: insert.blocks[0].id, field: 'text', where: 0 });
  });

  it('Enter over a selection with one text field in it splits that field', () => {
    const root = page(island('c_1', 'chart') + text('b_1', 'Hello world'));
    const chart = root.querySelector('[data-block-id="c_1"] div').firstChild;
    const plan = crossEditPlan(root, rangeOf(chart, 2, leafNode(root, 'b_1'), 6), { split: true });
    expect(plan.ops[0]).toEqual({ op: 'update', id: 'b_1', set: { text: '' } });
    expect(plan.ops[1]).toMatchObject({ op: 'insert', position: { after: 'b_1' }, blocks: [{ type: 'paragraph', text: 'world' }] });
  });

  it("a callout's title and its body each keep their side", () => {
    const root = page(`<div data-block-id="b_1"><div data-doc-leaf="title">Heads up</div><div data-doc-leaf="text">Body text</div></div>`);
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1', 'title'), 5, leafNode(root, 'b_1'), 5), {});
    expect(plan.ops).toEqual([{ op: 'update', id: 'b_1', set: { title: 'Heads', text: 'text' } }]);
  });

  const callout = (id, title, body) => `<div data-block-id="${id}"><div data-doc-leaf="title">${title}</div><div data-doc-leaf="text">${body}</div></div>`;

  it("keeps a callout's title plain: no Markdown from typing or from the other block", () => {
    const root = page(text('b_1', 'Last <strong>paragraph</strong> here') + callout('co', 'Note 2*3 here', 'Body'));
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1'), 5, leafNode(root, 'co', 'title'), 5), { text: '*' });
    expect(plan.ops).toEqual([
      { op: 'update', id: 'b_1', set: { text: `Last ${escapeMd('*')}` } },
      { op: 'update', id: 'co', set: { title: '2*3 here' } },
    ]);
  });

  it("from a callout's title into the next block: the title keeps its head, the body empties, nothing joins the title", () => {
    const root = page(callout('co', 'Note 2*3 here', 'Callout body text') + text('b_5', 'After callout para'));
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'co', 'title'), 5, leafNode(root, 'b_5'), 6), { text: 'X' });
    expect(plan.ops).toEqual([
      { op: 'update', id: 'co', set: { text: '', title: 'Note X' } },
      { op: 'update', id: 'b_5', set: { text: 'callout para' } },
    ]);
  });

  it("keeps a callout's title on one line when a line break is typed over the selection", () => {
    const root = page(callout('co', 'Note 2*3 here', 'Body') + text('b_5', 'After callout para'));
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'co', 'title'), 5, leafNode(root, 'b_5'), 6), { text: '\n' });
    expect(plan.ops[0].set.title).toBe('Note  ');
  });

  it('a selection with no text in it takes away the blocks it covers', () => {
    const root = page(text('b_1', 'One') + island('c_1', 'chart') + island('c_2', 'table') + text('b_2', 'Two'));
    const range = document.createRange();
    range.setStartBefore(root.querySelector('[data-block-id="c_1"]'));
    range.setEndAfter(root.querySelector('[data-block-id="c_2"]'));
    expect(crossEditPlan(root, range, {}).ops).toEqual([{ op: 'delete', target: ['c_1', 'c_2'] }]);
  });
});

describe('selectionSpan', () => {
  const select = (range) => {
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  };

  it('is one leaf, a selection across leaves, or nothing for an editable of its own in the page', () => {
    const root = page(text('b_1', 'Hello') + text('b_2', 'World')
      + '<div data-block-id="t_1"><div contenteditable="false"><div id="cell" contenteditable="true">Cell</div></div></div>');
    select(rangeOf(leafNode(root, 'b_1'), 1, leafNode(root, 'b_1'), 3));
    expect(selectionSpan(root).leaf).toBe(leafOf(leafNode(root, 'b_1')));
    select(rangeOf(leafNode(root, 'b_1'), 1, leafNode(root, 'b_2'), 3));
    expect(selectionSpan(root).cross).toBe(true);
    const cell = root.querySelector('#cell').firstChild;
    select(rangeOf(cell, 0, cell, 2));
    expect(selectionSpan(root)).toEqual({});
  });

  it("finds a leaf's editing host past the blocks, and stops at a non-editable island", () => {
    const root = page(text('b_1', 'Hello') + '<div contenteditable="false"><div id="cell" contenteditable="true">Cell</div></div>');
    expect(editingHost(root.querySelector('[data-doc-leaf]'))).toBe(root);
    const cell = root.querySelector('#cell');
    expect(editingHost(cell)).toBe(cell);
  });
});

describe('crossEditPlan in a doc edited together', () => {
  const plan = (root, range, opts) => crossEditPlan(root, range, { together: true, ...opts });

  it('takes each side\'s part out of its own text, then joins them', () => {
    const root = page(text('b_1', 'Hello world') + island('c_1', 'chart') + text('b_2', 'Middle') + text('b_3', 'Last line'));
    const range = rangeOf(leafNode(root, 'b_1'), 5, leafNode(root, 'b_3'), 4);
    expect(plan(root, range, { text: '!' })).toEqual({
      ops: [
        { op: 'update', id: 'b_1', set: { text: 'Hello!' } },
        { op: 'update', id: 'b_3', set: { text: ' line' } },
        { op: 'delete', target: ['c_1', 'b_2'] },
        { op: 'merge', from: 'b_3', to: 'b_1' },
      ],
      write: [{ id: 'b_1', field: 'text', text: 'Hello! line' }],
      focus: { id: 'b_1', field: 'text', where: 6 },
      first: 'b_1',
    });
  });

  it('empties a title it passes on the way, so the block can be joined', () => {
    const root = page(text('b_1', 'Hello') + `<div data-block-id="co"><div data-doc-leaf="title">Note</div><div data-doc-leaf="text">Body text</div></div>`);
    const { ops, write } = plan(root, rangeOf(leafNode(root, 'b_1'), 2, leafNode(root, 'co'), 4));
    expect(ops).toEqual([
      { op: 'update', id: 'co', set: { title: '', text: ' text' } },
      { op: 'update', id: 'b_1', set: { text: 'He' } },
      { op: 'merge', from: 'co', to: 'b_1' },
    ]);
    expect(write).toEqual([{ id: 'co', field: 'title', text: '' }, { id: 'b_1', field: 'text', text: 'He text' }]);
  });

  it('Enter over whole blocks leaves each side its text, and joins nothing', () => {
    const root = page(text('b_1', 'Hello world') + text('b_2', 'Middle') + text('b_3', 'Last line'));
    const range = rangeOf(leafNode(root, 'b_1'), 5, leafNode(root, 'b_3'), 4);
    expect(plan(root, range, { split: true })).toEqual(crossEditPlan(root, range, { split: true }));
  });
});
