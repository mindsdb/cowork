import { afterEach, describe, expect, it, vi } from 'vitest';

import { paintWords, wordChanges } from './wordChanges';

/* The words of each change, from the left text and the right one. */
function changed(left: string, right: string): [string, string][] {
  return wordChanges(left, right).map(change => [
    left.slice(change.left.start, change.left.end), right.slice(change.right.start, change.right.end),
  ]);
}

describe('wordChanges', () => {
  it('compares whole words, so a number that shares a digit is one change', () => {
    expect(changed('A 429 retries.', 'A 404 retries.')).toEqual([['429', '404']]);
  });

  it('keeps an apostrophe inside its word', () => {
    expect(changed('It won’t start.', 'It will start.')).toEqual([['won’t', 'will']]);
  });

  it('gives an inserted sentence whole, though the next one starts with the same word', () => {
    expect(changed('A 429 retries. A 500 waits.', 'A 429 retries. A 404 fails. A 500 waits.')).toEqual([['', 'A 404 fails.']]);
    expect(changed('A 500 waits.', 'A 404 fails. A 500 waits.')).toEqual([['', 'A 404 fails.']]);
  });

  it('finds nothing where only the spaces differ', () => {
    expect(changed('One  two\nthree', 'One two three')).toEqual([]);
  });
});

describe('paintWords', () => {
  class FakeHighlight extends Set<Range> {}
  afterEach(() => { vi.unstubAllGlobals(); });
  const segments = (text: string) => [{ node: document.createTextNode(text), nodeStart: 0, start: 0, length: text.length, atom: false }];

  it('shares one highlight between two texts, and drops it with the last paint', () => {
    const highlights = new Map<string, FakeHighlight>();
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights });
    const words = () => [...highlights.get('word') ?? []].map(range => range.toString());
    const first = paintWords('word', segments('One two'), [{ start: 4, end: 7 }, { start: 2, end: 2 }]);
    const second = paintWords('word', segments('Three four'), [{ start: 0, end: 5 }]);
    expect(words()).toEqual(['two', 'Three']);
    first();
    expect(words()).toEqual(['Three']);
    second();
    expect(highlights.has('word')).toBe(false);
  });

  it('paints nothing in a browser without CSS highlights', () => {
    vi.stubGlobal('Highlight', undefined);
    expect(() => paintWords('word', segments('One'), [{ start: 0, end: 3 }])()).not.toThrow();
  });
});
