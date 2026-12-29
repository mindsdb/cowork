import { describe, expect, it } from 'vitest';
import { followCaret } from './followCaret';

const docOf = (...blocks) => ({ tabs: [{ id: 't', blocks: blocks.map(([id, text]) => ({ id, type: 'paragraph', text })) }] });
const follow = (before, after, steps, id, offset, own = []) => followCaret({ before: docOf(...before), after: docOf(...after), steps: { t: steps }, own }, 't', { id, offset });
const split = { split: 'a', at: 4, block: { id: 'n' } };
const merge = { merge: 'b', to: 'a', at: 3, len: 3, tail: 0 };

describe('followCaret', () => {
  it('goes with the words into the block they were split off to', () => {
    const [before, after] = [[['a', 'one two']], [['a', 'one '], ['n', 'two']]];
    expect(follow(before, after, [split], 'a', 7)).toEqual({ id: 'n', offset: 3 });
    expect(follow(before, after, [split], 'a', 2)).toBe(null);
    expect(follow(before, after, [split], 'a', 4)).toBe(null);
  });

  it('goes with the words into the block they were joined to', () => {
    expect(follow([['a', 'one'], ['b', 'two']], [['a', 'onetwo']], [merge], 'b', 1)).toEqual({ id: 'a', offset: 4 });
    expect(follow([['a', 'one'], ['b', 'two']], [['a', 'onetwo']], [merge], 'a', 1)).toBe(null);
  });

  it('counts what others typed on the way, marks not', () => {
    expect(follow([['a', '**one** two']], [['a', 'so **one** '], ['n', 'two']], [split], 'a', 6)).toEqual({ id: 'n', offset: 2 });
  });

  it('a block split and joined again keeps its caret', () => {
    expect(follow([['a', 'one two']], [['a', 'one two']], [split, { merge: 'n', to: 'a', at: 4, len: 3, tail: 0 }], 'a', 6)).toBe(null);
  });

  it('goes into a block this person\'s own join, still on its way, has made of the one others joined it to', () => {
    // n was joined to b here; others, who don't have that yet, joined m to n.
    const theirs = { merge: 'm', to: 'n', at: 3, len: 5, tail: 0 };
    expect(follow([['b', 'onetwo'], ['m', 'three']], [['b', 'onetwothree']], [theirs], 'm', 2, [['n', 'b']])).toEqual({ id: 'b', offset: 8 });
  });

  it('at the start of a line this person has just split off, stays there', () => {
    const [before, after] = [[['a', 'one two'], ['n', 'three']], [['a', 'one '], ['x', 'two'], ['n', 'three']]];
    const theirs = { split: 'a', at: 4, block: { id: 'x' } };
    expect(follow(before, after, [theirs], 'n', 0, [['a', 'n']])).toBe(null);
    expect(follow([['a', 'one '], ['n', 'two']], [['a', 'one more '], ['n', 'two']], [{ edit: 'a', field: 'text', ops: [4, 'more '] }], 'n', 0, [['a', 'n']])).toBe(null);
  });

  it('stays out of what doesn\'t concern its block', () => {
    expect(follow([['a', 'one'], ['b', 'two']], [['a', 'one'], ['b', 'two']], [{ split: 'c', at: 0, block: { id: 'd' } }], 'a', 1)).toBe(null);
    expect(follow([['a', 'one']], [['a', 'one!']], [{ edit: 'a', field: 'text', ops: [3, '!'] }], 'a', 1)).toBe(null);
  });
});
