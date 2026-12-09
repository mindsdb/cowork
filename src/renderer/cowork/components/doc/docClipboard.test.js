// Which blocks "Copy as Markdown" sends for a selection, and what each holds.
import { afterEach, describe, expect, it } from 'vitest';
import { blockCopy, selectionBlocks } from './docClipboard';

const blocks = [
  { id: 'b_1', type: 'paragraph', text: 'Alpha **beta** gamma', v: 3, by: 'user' },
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
const textOf = (el) => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  return nodes;
};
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
    const r = range([textOf(leaf('b_1'))[0], 6], [textOf(leaf('b_4'))[0], 2]);
    expect(selectionBlocks(root, r, blocks)).toEqual([
      { id: 'b_1', type: 'paragraph', text: '**beta** gamma' },
      { id: 'b_2', type: 'heading', level: 2, text: 'Plan' },
      { id: 'b_3', type: 'table', columns: [], rows: [] },
      { id: 'b_4', type: 'callout', tone: 'info', title: 'Note', text: 'Bo' },
    ]);
  });

  it("empties a callout's field the selection leaves out", () => {
    const root = page();
    const r = range([textOf(leaf('b_4'))[0], 1], [textOf(leaf('b_5'))[0], 2]);
    expect(selectionBlocks(root, r, blocks)).toEqual([
      { id: 'b_4', type: 'callout', tone: 'info', title: '', text: 'ody' },
      { id: 'b_5', type: 'bullet', text: 'It' },
    ]);
  });

  it('leaves out a text block the selection only touches, holding none of its words', () => {
    const root = page();
    const r = range([textOf(leaf('b_2'))[0], 0], [textOf(leaf('b_4', 'title'))[0], 0]);
    expect(selectionBlocks(root, r, blocks).map((b) => b.id)).toEqual(['b_2', 'b_3']);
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
    expect(blockCopy(root, 'b_4', blocks)).toEqual([{ id: 'b_4', type: 'callout', tone: 'info', title: 'Note', text: 'Body' }]);
  });

  it('still copies an empty text block', () => {
    const root = page();
    leaf('b_2').textContent = '';
    expect(blockCopy(root, 'b_2', blocks)).toEqual([{ id: 'b_2', type: 'heading', level: 2, text: '' }]);
  });
});
