// The doc change an edit over a selection across blocks makes, read off a page
// of leaves the way DocCanvas draws them.
import { afterEach, describe, expect, it } from 'vitest';
import { crossEditPlan, editingHost, inlineOfText, leafOf, selectionSpan } from './crossEdit';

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
    expect(plan.discard).toEqual(['c_1', 'b_2', 'b_3']);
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
    expect(plan.ops[0]).toEqual({ op: 'update', id: 'b_1', set: { text: `a **bo**${inlineOfText('*')}*em* end` } });
    expect(inlineOfText('*')).not.toBe('*');
  });

  it('a block selected to its end goes whole, even with Enter', () => {
    const root = page(text('b_1', 'One') + text('b_2', 'Two') + island('c_1', 'chart'));
    const chart = root.querySelector('[data-block-id="c_1"] div').firstChild;
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1'), 1, chart, 2), { split: true });
    expect(plan.ops).toEqual([
      { op: 'update', id: 'b_1', set: { text: 'O' } },
      { op: 'delete', target: ['b_2'] },
    ]);
  });

  it("a callout's title and its body each keep their side", () => {
    const root = page(`<div data-block-id="b_1"><div data-doc-leaf="title">Heads up</div><div data-doc-leaf="text">Body text</div></div>`);
    const plan = crossEditPlan(root, rangeOf(leafNode(root, 'b_1', 'title'), 5, leafNode(root, 'b_1'), 5), {});
    expect(plan.ops).toEqual([{ op: 'update', id: 'b_1', set: { title: 'Heads', text: 'text' } }]);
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
