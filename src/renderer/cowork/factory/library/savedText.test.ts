import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { mapSavedText } from './savedText';

const at = (text: string, words: string) => {
  const from = text.indexOf(words);
  if (from < 0) throw new Error(`no "${words}"`);
  return { from, to: from + words.length };
};

const PAGE = 'One two three.\n\nFour five six.\n\nSeven eight nine.\n';

describe('mapSavedText', () => {
  it('keeps every place while nothing changed', () => {
    const map = mapSavedText(PAGE, PAGE);
    expect(map.toSaved(at(PAGE, 'five'))).toEqual(at(PAGE, 'five'));
    expect(map.toDraft(at(PAGE, 'five'))).toEqual(at(PAGE, 'five'));
  });

  it('finds saved words around, before and after an edit', () => {
    const draft = PAGE.replace('five', 'brand new five and').replace('One ', 'Zero\n\nOne ');
    const map = mapSavedText(PAGE, draft);
    for (const words of ['two three', 'Four', 'six', 'Seven eight nine']) {
      expect(map.toSaved(at(draft, words))).toEqual(at(PAGE, words));
      expect(map.toDraft(at(PAGE, words))).toEqual(at(draft, words));
    }
  });

  it('answers null for words the draft typed, changed, or cut text out of', () => {
    const typed = PAGE.replace('five', 'five extra');
    expect(mapSavedText(PAGE, typed).toSaved(at(typed, 'extra'))).toBeNull();
    expect(mapSavedText(PAGE, typed).toSaved(at(typed, 'five extra six'))).toBeNull();
    const cut = PAGE.replace('five ', '');
    expect(mapSavedText(PAGE, cut).toSaved(at(cut, 'Four six'))).toBeNull();
    expect(mapSavedText(PAGE, cut).toSaved(at(cut, 'Four'))).toEqual(at(PAGE, 'Four'));
    const whole = PAGE.replace('Four five six.\n\n', '');
    expect(mapSavedText(PAGE, whole).toSaved(at(whole, 'three.\n\nSeven'))).toBeNull();
  });

  it('keeps the part of a passage the draft still holds, and none of one it deleted', () => {
    const draft = PAGE.replace('Four five', 'Four');
    const map = mapSavedText(PAGE, draft);
    expect(map.toDraft(at(PAGE, 'five'))).toBeNull();
    const rest = map.toDraft(at(PAGE, 'Four five'));
    expect(rest && draft.slice(rest.from, rest.to).trim()).toBe('Four');
  });

  it('keeps a passage on its words when marks go around them', () => {
    const draft = PAGE.replace('five', '**five**');
    const map = mapSavedText(PAGE, draft);
    expect(map.toDraft(at(PAGE, 'five'))).toEqual(at(draft, 'five'));
    expect(map.toSaved(at(draft, 'five'))).toEqual(at(PAGE, 'five'));
  });

  /* A 100 KB page with single words replaced far apart, as a user's pass
     over it leaves. A word diff of the whole page read 67% of it as changed
     after three. */
  const guide = readFileSync('docs/factory/getting-started.md', 'utf8').replaceAll('\r', '');
  const long = guide.repeat(Math.ceil(100_000 / guide.length)).slice(0, 100_000);
  const edited = (count: number) => {
    const words = [...long.matchAll(/[A-Za-z]{4,}/g)];
    const step = Math.floor(words.length / count);
    const picked = words.filter((_, index) => index % step === 0).slice(0, count);
    let draft = '';
    let from = 0;
    for (const word of picked) {
      draft += long.slice(from, word.index) + 'rewritten';
      from = word.index + word[0].length;
    }
    return { draft: draft + long.slice(from), kept: words.filter(word => !picked.includes(word)) };
  };

  it.each([[3, 0.001], [20, 0.001], [100, 0.01]])('finds nearly every untouched word after %i edits', (count, missed) => {
    const { draft, kept } = edited(count);
    const map = mapSavedText(long, draft);
    let lost = 0;
    for (const word of kept) {
      const range = { from: word.index, to: word.index + word[0].length };
      const shown = map.toDraft(range);
      if (!shown || shown.to - shown.from !== word[0].length || map.toSaved(shown)?.from !== range.from) lost += 1;
    }
    expect(lost / kept.length).toBeLessThanOrEqual(missed);
  });

  it('never maps to other words, however many edits', () => {
    const { draft } = edited(1_000);
    const map = mapSavedText(long, draft);
    for (const word of draft.matchAll(/\S+/g)) {
      const saved = map.toSaved({ from: word.index, to: word.index + word[0].length });
      if (saved) expect(long.slice(saved.from, saved.to)).toBe(word[0]);
    }
  });
});
