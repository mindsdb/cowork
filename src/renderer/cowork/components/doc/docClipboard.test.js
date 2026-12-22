// Which blocks "Copy as Markdown" sends for a selection, and what each holds.
import { afterEach, describe, expect, it } from 'vitest';
import { blockCopy, selectionBlocks } from './docClipboard';

const blocks = [
  { id: 'b_1', type: 'paragraph', text: 'Alpha **beta** gamma' },
  { id: 'b_2', type: 'heading', level: 2, text: 'Plan' },
  { id: 'b_3', type: 'table', columns: [], rows: [] },
  { id: 'b_4', type: 'callout', tone: 'info', title: 'Note', text: 'Body' },
  { id: 'b_5', type: 'bullet', text: 'Item' },
];

function page() {
  document.body.innerHTML = `<div id="root">
    <div data-block-id="b_1"><div data-doc-leaf="text">Alpha <strong>beta</strong> gamma</div></div>
    <div data-block-id="b_2"><h2 data-doc-leaf="text">Plan</h2></div>
    <div data-block-id="b_3"><div class="doc-island"><table><tr><td>cell</td></tr></table></div></div>
    <div data-block-id="b_4"><div data-doc-leaf="title">Note</div><div data-doc-leaf="text">Body</div></div>
    <div data-block-id="b_5"><div data-doc-leaf="text">Item</div></div>
  </div>`;
  return document.getElementById('root');
}
const leaf = (id, field = 'text') => document.querySelector(`[data-block-id="${id}"] [data-doc-leaf="${field}"]`);
function range([a, ao], [b, bo]) {
  const r = document.createRange();
  r.setStart(a, ao);
  r.setEnd(b, bo);
  return r;
}

describe('selectionBlocks', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('cuts the edge blocks to the selection, keeps their type and inline Markdown, and takes other blocks whole', () => {
    const root = page();
    // From "beta" in the paragraph to "Bo" in the callout's body.
    const r = range([leaf('b_1').firstChild, 6], [leaf('b_4').firstChild, 2]);
    expect(selectionBlocks(root, r, blocks)).toEqual([
      { id: 'b_1', type: 'paragraph', text: '**beta** gamma' },
      { id: 'b_2', type: 'heading', level: 2, text: 'Plan' },
      { id: 'b_3', type: 'table', columns: [], rows: [] },
      { id: 'b_4', type: 'callout', tone: 'info', title: 'Note', text: 'Bo' },
    ]);
  });

  it("empties a callout's field the selection leaves out", () => {
    const root = page();
    const r = range([leaf('b_4').firstChild, 1], [leaf('b_5').firstChild, 2]);
    expect(selectionBlocks(root, r, blocks)).toEqual([
      { id: 'b_4', type: 'callout', tone: 'info', title: '', text: 'ody' },
      { id: 'b_5', type: 'bullet', text: 'It' },
    ]);
  });

  it('leaves out a text block the selection only touches, holding none of its words', () => {
    const root = page();
    const r = range([leaf('b_2').firstChild, 0], [leaf('b_4', 'title').firstChild, 0]);
    expect(selectionBlocks(root, r, blocks).map((b) => b.id)).toEqual(['b_2', 'b_3']);
  });

  it('leaves out a table the selection only touches at an edge, and takes one it reaches into', () => {
    const root = page();
    const cell = document.querySelector('td').firstChild;
    // Let go at the very start of the table's first cell.
    expect(selectionBlocks(root, range([leaf('b_2').firstChild, 0], [cell, 0]), blocks).map((b) => b.id)).toEqual(['b_2']);
    // Begun after the table's last word.
    expect(selectionBlocks(root, range([cell, 4], [leaf('b_4', 'title').firstChild, 2]), blocks).map((b) => b.id)).toEqual(['b_4']);
    expect(selectionBlocks(root, range([cell, 1], [leaf('b_4', 'title').firstChild, 2]), blocks).map((b) => b.id)).toEqual(['b_3', 'b_4']);
  });

  it("does not count a table header's icon as content", () => {
    const root = page();
    document.querySelector('table').innerHTML =
      '<tr><th><span aria-hidden="true"><svg></svg></span><div>Role</div></th></tr><tr><td>cell</td></tr>';
    const name = document.querySelector('th div').firstChild;
    expect(selectionBlocks(root, range([leaf('b_2').firstChild, 0], [name, 0]), blocks).map((b) => b.id)).toEqual(['b_2']);
    expect(selectionBlocks(root, range([leaf('b_2').firstChild, 0], [name, 2]), blocks).map((b) => b.id)).toEqual(['b_2', 'b_3']);
  });

  it('reads the text the page shows, not the doc it was given', () => {
    const root = page();
    leaf('b_5').textContent = 'Item typed';
    const r = document.createRange();
    r.selectNodeContents(root);
    expect(selectionBlocks(root, r, blocks).at(-1)).toEqual({ id: 'b_5', type: 'bullet', text: 'Item typed' });
  });
});

describe('blockCopy', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('copies the whole block as the page shows it', () => {
    const root = page();
    expect(blockCopy(root, blocks[3])).toEqual([{ id: 'b_4', type: 'callout', tone: 'info', title: 'Note', text: 'Body' }]);
  });

  it('copies nothing for an empty text block', () => {
    const root = page();
    leaf('b_2').textContent = '';
    expect(blockCopy(root, blocks[1])).toEqual([]);
  });

  it('copies a table whole', () => {
    const root = page();
    expect(blockCopy(root, blocks[2])).toEqual([blocks[2]]);
  });
});
