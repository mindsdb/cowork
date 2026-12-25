import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { htmlToInline, inlineToHtml } from '../docModel';
import { Refused, applyEdit, buildEdit, cutEdit, diffText, grownBy, invertEdit, lengthOf, movedBy, tidy, transformEdit } from './textEdit';

const page = (text) => {
  const el = document.createElement('div');
  el.innerHTML = inlineToHtml(text);
  return el;
};
const normalize = (text) => htmlToInline(page(text));

/** What `change` makes of `base` in the page, and the edit of `base` that says so. */
function typed(base, change) {
  const el = page(base);
  change(el);
  const shown = htmlToInline(el);
  const edit = buildEdit(base, shown, normalize);
  return { shown, edit, text: applyEdit(base, edit) };
}

/** The same numbers every run. */
function chance(seed) {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

describe('the shared cases', () => {
  // Copies of cowork-server's tests/data (__fixtures__/docs-coedit/README.md): change both together.
  it.each([
    ['merge_examples.json', '40d3ca9f44bd7ad64173168c4ea06d75a1f081e931e951b3fb13c6f005858e82'],
    ['doc_edits.json', '7a8d9fe13d1fcc4dda44945ac8ec3c28b66a40ba5b83c7dc9906a633d1833ffd'],
  ])('%s is the copy both repos agreed on', (name, sha256) => {
    const bytes = readFileSync(resolve(__dirname, '../../../__fixtures__/docs-coedit', name));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);
  });
});

describe('one text', () => {
  it('skips, types and deletes by whole characters', () => {
    expect(applyEdit('a😀b', [2, 'x', { d: 1 }])).toBe('a😀x');
    expect(lengthOf('a😀b')).toBe(3);
    expect(() => applyEdit('ab', [3, 'x'])).toThrow(Refused);
  });

  it('is put back by its inverse', () => {
    const edit = [1, '😀', { d: 2 }, 1, 'end'];
    expect(applyEdit(applyEdit('abcd', edit), invertEdit('abcd', edit))).toBe('abcd');
  });

  it('keeps its shortest form', () => {
    expect(tidy([1, 2, 'a', 'b', { d: 1 }, { d: 2 }, 0, 4])).toEqual([3, 'ab', { d: 3 }]);
  });

  it('says where a place moves and how long the text gets', () => {
    expect(movedBy([2, 'xy'], 2, false)).toBe(2);
    expect(movedBy([2, 'xy'], 2, true)).toBe(4);
    expect(movedBy([1, { d: 3 }], 3, true)).toBe(1);
    expect(grownBy([1, '😀', { d: 3 }])).toBe(-2);
  });

  it('is cut in two at a place', () => {
    expect(cutEdit([1, 'x', 1, 'y', { d: 2 }], 2)).toEqual([[1, 'x', 1, 'y'], [{ d: 2 }]]);
    expect(cutEdit(['x'], 0)).toEqual([[], ['x']]);
  });

  it('comes out the same in either order', () => {
    const rnd = chance(5);
    const some = (n) => Array.from({ length: n }, () => ['a', 'b', '😀'][rnd(3)]).join('');
    for (let i = 0; i < 3000; i++) {
      const text = some(rnd(12));
      const edits = [0, 1].map(() => diffText(text, [...text].flatMap((c) => (rnd(4) ? [c] : rnd(2) ? [] : [c, some(1)])).join('')));
      const [a, b] = edits;
      expect(applyEdit(applyEdit(text, a), transformEdit(b, a, false)))
        .toBe(applyEdit(applyEdit(text, b), transformEdit(a, b, true)));
    }
  });
});

describe('what a person changed', () => {
  it('finds each change by itself', () => {
    expect(diffText('one two', 'one! two?')).toEqual([3, '!', 4, '?']);
    expect(diffText('make this bold', 'make **this** bold')).toEqual([5, '**', 4, '**']);
  });

  it('replaces a word typed over another as a whole', () => {
    expect(diffText('say hello now', 'say world now', { whole: true })).toEqual([4, 'world', { d: 5 }]);
  });

  it('puts marks around a word, however short, and leaves the word', () => {
    expect(buildEdit('Ask Bob now', 'Ask **Bob** now')).toEqual([4, '**', 3, '**']);
    expect(buildEdit('Ask Bob now', 'Ask [Bob](https://example.com/a/long/one) now')).toEqual([4, '[', 3, '](https://example.com/a/long/one)']);
    expect(buildEdit('Ask **Bob** now', 'Ask Bob now')).toEqual([4, { d: 2 }, 3, { d: 2 }]);
    const [mine, theirs] = [buildEdit('Ask Bob now', 'Ask **Bob** now'), buildEdit('Ask Bob now', 'Ask [Bob](https://example.com/a) now')];
    const both = applyEdit(applyEdit('Ask Bob now', mine), transformEdit(theirs, mine, false));
    expect(both.match(/Bob/g)).toHaveLength(1);
  });

  it('never cuts an emoji in half', () => {
    // Both begin with the same half in JavaScript's own units.
    expect(diffText('a😀', 'a😁')).toEqual([1, '😁', { d: 1 }]);
  });

  it.each([
    ['A _note_ here', ' there', (el) => { el.lastChild.data = ' there'; }, 'A _note_ there'],
    ['__Total__ is 5', ' is 6', (el) => { el.lastChild.data = ' is 6'; }, '__Total__ is 6'],
    ['5 * 3 is x', '!', (el) => { el.lastChild.data += '!'; }, '5 * 3 is x!'],
    ['{{ x }} is y', '!', (el) => { el.lastChild.data += '!'; }, '{{ x }} is y!'],
  ])('leaves the marks of %j as they were', (base, _typed, change, wanted) => {
    expect(typed(base, change).text).toBe(wanted);
  });

  it('takes the marks away when the person does', () => {
    const { text } = typed('A _note_ here', (el) => el.querySelector('em').replaceWith('note'));
    expect(text).toBe('A note here');
  });

  it('says nothing when only the page wrote the marks its own way', () => {
    expect(typed('A _note_ and __more__', () => {}).edit).toEqual([]);
  });

  it('always leaves the text the person sees', () => {
    const rnd = chance(7);
    const pieces = ['one ', '_it_ ', '__bo__ ', '*st* ', '**sb** ', 'a*b ', 'snake_case ', '{{ x }} ', '~~no~~ ', '\\* ', '`c_d` ', '5 * 3 ', '😀 '];
    for (let i = 0; i < 2000; i++) {
      const base = Array.from({ length: 1 + rnd(5) }, () => pieces[rnd(pieces.length)]).join('').trim();
      const { shown, text } = typed(base, (el) => {
        const marks = [...el.querySelectorAll('em,strong,s')];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const texts = [];
        while (walker.nextNode()) texts.push(walker.currentNode);
        const what = rnd(4);
        if (what === 0 && marks.length) { const m = marks[rnd(marks.length)]; m.replaceWith(...m.childNodes); }
        else if (what === 1 && marks.length) marks[rnd(marks.length)].remove();
        else if (texts.length) {
          const node = texts[rnd(texts.length)];
          const chars = [...node.data];
          const at = rnd(chars.length + 1);
          chars.splice(at, what === 2 ? 0 : 2, ...(what === 2 ? ['zz'] : []));
          node.data = chars.join('');
        }
      });
      expect(normalize(text), base).toBe(normalize(shown));
    }
  });

  it('is quick on the longest text a block holds', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => 'abcdefgh '[(i * 7 + (i >> 3)) % 9]).join('');
    for (const next of [`${long.slice(0, 9000)}new ${long.slice(9000)}`, `X${long.slice(3, -3)}Y`, [...long].reverse().join('')]) {
      const started = performance.now();
      const edit = diffText(long, next, { whole: true });
      expect(performance.now() - started).toBeLessThan(500);
      expect(applyEdit(long, edit)).toBe(next);
    }
  });
});
