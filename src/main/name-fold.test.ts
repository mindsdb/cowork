import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { foldToOneName, foldedName } from './private-files';

/* What Python gave for its fold of each code point its Unicode version
 * assigns, and the characters NFC and `str.casefold` take as one name,
 * written by tests/fixtures/make-name-fold.py. anton's and cowork-server's start gates
 * fold names in Python, and Cowork's must fold them the same way, so the
 * three refuse the same names. */
interface NameFoldFixture {
  python: string;
  unicode: string;
  /* The code points the Python's Unicode version assigns, as ranges whose
   * ends are both in. */
  assigned: [number, number][];
  /* Each code point whose fold isn't the code point itself, with its fold. */
  folded: [number, string][];
  /* Each set of characters NFC and `str.casefold` take as one name, with
   * the string they give. */
  casefoldJoins: string[][];
}

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'tests', 'fixtures', 'name-fold.json'), 'utf8')) as NameFoldFixture;

describe('the start gate’s name fold (foldedName, foldToOneName)', () => {
  /* A code point either runtime's Unicode version leaves unassigned may
   * fold one way in one and another way in the other, so only those both
   * assign are compared. */
  it('folds each code point that both Python’s and this runtime’s Unicode versions assign as Python does', () => {
    const pythons = new Map(fixture.folded);
    const differ: string[] = [];
    let compared = 0;
    for (const [first, last] of fixture.assigned) {
      for (let point = first; point <= last; point++) {
        const name = String.fromCodePoint(point);
        if (/\p{Cn}/u.test(name)) continue;
        compared++;
        const expected = pythons.get(point) ?? name;
        if (foldedName(name) !== expected) differ.push(`U+${point.toString(16).toUpperCase().padStart(4, '0')}`);
      }
    }
    expect(differ).toEqual([]);
    expect(compared).toBeGreaterThan(280_000);
  });

  /* Every two names of a set, not only each with the first: a comparison
   * that isn't transitive, as one by lower case or by upper case, joins `ß`
   * with both `ẞ` and `ss` and still keeps `ẞ` apart from `ss`. */
  it('takes as one name each pair of characters NFC and Python’s str.casefold take as one name', () => {
    const apart = fixture.casefoldJoins.filter((names) => names.some((one) => names.some((other) => !foldToOneName(one, other))));
    expect(apart).toEqual([]);
    expect(fixture.casefoldJoins.length).toBeGreaterThan(1_000);
  });

  /* Names the fold takes as one name, the dotless ı with i among them,
   * which str.casefold keeps apart. */
  it.each([
    ['the dotless ı with i', 'ı', 'i'],
    ['the long ſ with s', 'ſ', 's'],
    ['the capital sharp ẞ with ss', 'ẞ', 'ss'],
    ['the capital sharp ẞ with SS', 'ẞ', 'SS'],
    ['the Kelvin sign with k', 'K', 'k'],
    ['café’s composed and decomposed forms', 'café', 'café'],
  ])('takes %s as one name', (_case, one, other) => {
    expect(foldToOneName(one, other)).toBe(true);
    expect(foldToOneName(other, one)).toBe(true);
  });

  /* NFC reorders a name's combining marks before the case maps run, so `α`
   * with the ypogegrammeni written before the acute folds as the composed `ᾴ`
   * does, to `άι`, as Python's fold gives it. The ypogegrammeni upper-cases
   * to a capital iota, so without that first NFC the acute would end on the
   * iota, as `αί`. A name of one code point can't show this, so the
   * fixture's code points don't. */
  it('folds a decomposed name whose marks NFC puts in order as its composed form', () => {
    expect(foldedName('\u03b1\u0345\u0301')).toBe('\u03ac\u03b9');
    expect(foldToOneName('\u1fb4', '\u03b1\u0345\u0301')).toBe(true);
  });

  it.each([
    ['i and j', 'i', 'j'],
    ['ss and s', 'ss', 's'],
    ['a name and the same name with a dot at its end', 'anton', 'anton.'],
  ])('keeps %s apart', (_case, one, other) => {
    expect(foldToOneName(one, other)).toBe(false);
  });

  /* The table's and a listing's reader keep a byte in no valid UTF-8
   * sequence as a lone surrogate (`mountTableText`), and such a name is
   * compared byte for byte only. */
  it('compares a name that holds a byte in no valid UTF-8 sequence byte for byte only', () => {
    expect(foldToOneName('A\udcff', 'a\udcff')).toBe(false);
    expect(foldToOneName('a\udcff', 'a\udcff')).toBe(true);
  });
});
