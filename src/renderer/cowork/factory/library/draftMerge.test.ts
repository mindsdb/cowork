import { ChangeSet, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { splitFileText, type EditorText } from '../../components/markdown/markdownEditorText';
import type { ShownClash } from './clashPlaces';
import { clashBase, clashPlacesIn, mergedChanges, mergeVersion, opensWithFrontmatter, withKeptIds } from './draftMerge';
import type { PageVersion } from './pages';
import { textEdits } from './savedText';

const VERSION: PageVersion = {
  page_id: 'pg_1', version: 6, sha256: '', base_version: 5, actor: { kind: 'session', id: 'build-1' }, summary: null, restored_from: null,
  created_at: '2026-12-06T20:00:00Z',
};

/* The editor's document of a file's text. */
const docOf = ({ text, separator }: EditorText) => Text.of(text.split(separator));

function merge(base: string | null, draft: string, theirs: string) {
  return mergeVersion(splitFileText(draft), base === null ? null : splitFileText(base), theirs);
}

describe('mergeVersion', () => {
  it('holds the changes of both sides', () => {
    expect(merge('One.\n\nTwo.\n', 'One, mine.\n\nTwo.\n', 'One.\n\nTwo, theirs.\n')).toEqual({
      file: { text: 'One, mine.\n\nTwo, theirs.\n', separator: '\n', bom: false }, clashes: [],
    });
  });

  it('keeps the draft, with one clash over all of it, where no version is known to be under both', () => {
    const { file, clashes } = merge(null, 'One.\nMine.\n', 'One.\nTheirs.\nMore.\n');
    expect(file.text).toBe('One.\nMine.\n');
    expect(clashes).toEqual([{ draft: { from: 1, to: 2 }, theirs: { from: 1, to: 3 }, base: '' }]);
    expect(merge(null, 'Same.\n', 'Same.\n').clashes).toEqual([]);
  });

  it.each([
    ['takes the version’s line break where the draft kept its base’s', 'A\n\nB\n', 'A, mine\n\nB\n', 'A\r\n\r\nB\r\n', 'A, mine\r\n\r\nB\r\n'],
    ['keeps the draft’s own line break', 'A\n\nB\n', 'A\r\n\r\nB, mine\r\n', 'A, theirs\n\nB\n', 'A, theirs\r\n\r\nB, mine\r\n'],
    ['takes the version’s byte order mark where the draft kept its base’s', 'A\n\nB\n', 'A, mine\n\nB\n', '\uFEFFA\n\nB\n', '\uFEFFA, mine\n\nB\n'],
    ['drops the byte order mark that the version dropped', '\uFEFFA\n\nB\n', '\uFEFFA, mine\n\nB\n', 'A\n\nB\n', 'A, mine\n\nB\n'],
    ['keeps the byte order mark that the draft got from a version the newer one wasn’t built on', 'A\n\nB\n', '\uFEFFA, mine\n\nB\n', 'A\n\nB, theirs\n',
      '\uFEFFA, mine\n\nB, theirs\n'],
    ['keeps each line’s own break where the version still breaks lines the draft’s way', 'a\nb\nc\nx\r\n', 'A\nb\nc\nx\r\n',
      'a\nb\nc\nx\r\n1\r\n2\r\n3\r\n4\r\n', 'A\nb\nc\nx\r\n1\r\n2\r\n3\r\n4\r\n'],
  ])('%s', (_name, base, draft, theirs, expected) => {
    const { file, clashes } = merge(base, draft, theirs);
    expect(clashes).toEqual([]);
    expect((file.bom ? '\uFEFF' : '') + file.text).toBe(expected);
    expect(file.separator).toBe(splitFileText(expected).separator);
  });
});

describe('clashBase', () => {
  const base = 'One.\n\nTwo.\n\nThree.\n';
  const theirs = '\uFEFFOne.\n\nTwo, theirs.\n\nThree, theirs.\n';

  it('gives the same clash again, and leaves the draft’s own changes alone', () => {
    const first = merge(base, 'One, mine.\n\nTwo, mine.\n\nThree.\n', theirs);
    expect(first.clashes).toHaveLength(1);
    const again = mergeVersion(first.file, clashBase(theirs, first.clashes), theirs);
    expect(again).toEqual(first);
    expect(clashBase(theirs, first.clashes)).toEqual({ text: 'One.\n\nTwo.\n\nThree, theirs.\n', separator: '\n', bom: true });
  });

  it.each([
    ['between two paragraphs', 'One.\n\nTwo.\n', 'One.\n\nSame.\nMine.\n\nTwo.\n', 'One.\n\nSame.\nTheirs.\n\nTwo.\n'],
    ['at the end', 'One.\n', 'One.\n\nSame.\n\nMine.\n', 'One.\n\nSame.\n\nTheirs.\n'],
    ['at the start', 'One.\n', 'Same.\nMine.\n\nOne.\n', 'Same.\nTheirs.\n\nOne.\n'],
    ['into a list', '- One\n- Two\n', '- One\n- Mine\n- Same\n- Two\n', '- One\n- Theirs\n- Same\n- Two\n'],
  ])('gives the same clash again where both sides added text %s', (_name, older, draft, newer) => {
    const first = merge(older, draft, newer);
    expect(first.clashes).toHaveLength(1);
    expect(first.clashes[0].base).toBe('');
    const again = mergeVersion(first.file, clashBase(newer, first.clashes), newer);
    expect(again).toEqual(first);
  });

  it('is none for a clash over the whole page, whose texts would both stay', () => {
    expect(clashBase(theirs, merge(null, 'Mine.\n', theirs).clashes)).toBeNull();
  });

  it('is the older text where both changed the page’s only line', () => {
    const { clashes } = merge('One.\n', 'Mine.\n', 'Theirs.\n');
    expect(clashBase('Theirs.\n', clashes)?.text).toBe('One.\n');
  });

  it('is none for parts that name lines the version doesn’t have', () => {
    expect(clashBase(theirs, [{ theirs: { from: 3, to: 3 }, base: 'Two.\n' }])).not.toBeNull();
    expect(clashBase(theirs, [{ theirs: { from: 3, to: 3 }, base: 'Two.\n' }, { theirs: { from: 9, to: 9 }, base: 'x' }])).toBeNull();
  });
});

describe('clashPlacesIn', () => {
  function placesOf(base: string, draft: string, theirs: string) {
    const result = merge(base, draft, theirs);
    const doc = docOf(result.file);
    const places = clashPlacesIn(doc, result, { version: VERSION, body: theirs }, { kind: 'none' });
    return places.map(place => ({ mine: doc.sliceString(place.from, place.to), at: place.from, length: place.to - place.from, empty: place.empty, theirs: place.theirs }));
  }

  it('covers the whole paragraph on both sides, though one line of it differs', () => {
    expect(placesOf('Top.\n\nOne\ntwo.\n', 'Top.\n\nOne\nmine.\n', 'Top.\n\nOne\ntheirs.\n')).toEqual([
      { mine: 'One\nmine.', at: 6, length: 9, empty: false, theirs: ['One', 'theirs.'] },
    ]);
  });

  it('counts a line break of another kind inside a line of the document', () => {
    expect(placesOf('a\rb\n\nOne.\n', 'a\rb\n\nMine.\n', 'a\rb\n\nTheirs.\n')).toEqual([
      { mine: 'Mine.', at: 5, length: 5, empty: false, theirs: ['Theirs.'] },
    ]);
  });

  it('counts a line break of two characters as the one the document holds', () => {
    expect(placesOf('Top.\r\n\r\nOne.\r\n', 'Top.\r\n\r\nMine.\r\n', 'Top.\r\n\r\nTheirs.\r\n')).toEqual([
      { mine: 'Mine.', at: 6, length: 5, empty: false, theirs: ['Theirs.'] },
    ]);
  });

  it('counts a lone line break in such a file as a character of its line', () => {
    expect(placesOf('a\nb\r\n\r\nOne.\r\n', 'a\nb\r\n\r\nMine.\r\n', 'a\nb\r\n\r\nTheirs.\r\n')).toEqual([
      { mine: 'Mine.', at: 5, length: 5, empty: false, theirs: ['Theirs.'] },
    ]);
  });

  it('stands before the next line where the user deleted the paragraph, and inside the document at its end', () => {
    expect(placesOf('Top.\n\nOne.\n\nEnd.\n', 'Top.\n\nEnd.\n', 'Top.\n\nTheirs.\n\nEnd.\n')).toEqual([
      { mine: '', at: 'Top.\n\n'.length, length: 0, empty: true, theirs: ['Theirs.', ''] },
    ]);
    const [place] = placesOf('Top.\n\nOne.', 'Top.', 'Top.\n\nTheirs.');
    expect(place).toEqual({ mine: '', at: 'Top.'.length, length: 0, empty: true, theirs: ['', 'Theirs.'] });
  });
});

describe('withKeptIds', () => {
  const clash = (id: string, from: number, to: number): ShownClash => ({
    id, from, to, empty: false, theirs: [], version: VERSION, merged: { kind: 'none' },
  });
  const place = (from: number, to: number) => {
    const { id: _, ...rest } = clash('', from, to);
    return rest;
  };
  const none = ChangeSet.empty(100);

  it('gives a new id to a clash apart from every open one, and keeps that of one with no text in its place', () => {
    const [apart, empty] = withKeptIds([place(60, 70), place(80, 80)], [clash('open', 12, 30), clash('empty', 80, 80)], none);
    expect(apart.id).not.toBe('open');
    expect(empty.id).toBe('empty');
  });

  it('keeps the id of the clash that was open in the same place, behind the join’s changes', () => {
    const changes = ChangeSet.of([{ from: 0, insert: 'ten more. '.repeat(3) }], 100);
    expect(withKeptIds([place(40, 50), place(70, 80)], [clash('first', 10, 20), clash('second', 40, 50)], changes).map(({ id }) => id))
      .toEqual(['first', 'second']);
  });

  it('gives an id to one clash only, the one it covers most, and a new one to every other', () => {
    const [left, right, apart] = withKeptIds([place(10, 14), place(20, 30), place(60, 70)], [clash('open', 12, 30)], none);
    expect(left.id).toBe('open');
    expect(new Set([left.id, right.id, apart.id]).size).toBe(3);
    const [only] = withKeptIds([place(10, 30)], [clash('small', 5, 12), clash('large', 14, 30)], none);
    expect(only.id).toBe('large');
    const [first] = withKeptIds([place(10, 30)], [clash('large', 5, 24), clash('small', 26, 34)], none);
    expect(first.id).toBe('large');
  });
});

describe('opensWithFrontmatter', () => {
  it.each([
    ['a closed block of YAML', '---\ntitle: X\n---\nBody.\n', true],
    ['a block that never closes', '---\ntitle: X\nBody.\n', false],
    ['a rule over a heading', '---\nIntro\n---\n', false],
    ['no block', 'Body.\n', false],
  ])('reads %s', (_name, text, expected) => {
    expect(opensWithFrontmatter(text)).toBe(expected);
  });
});

describe('mergedChanges', () => {
  const PAGE = 'Intro.\n\n# One\n\nFirst.\n\n# Two\n\nSecond.\n\n# Three\n\nThird.\n\n# Four\n\nFourth.\n';

  function changes(before: string, after: string) {
    const file = splitFileText(after);
    const doc = docOf(splitFileText(before));
    const next = docOf(file);
    return mergedChanges(doc, next, textEdits(doc, next), file);
  }

  it.each<[string, string, string, ReturnType<typeof changes>]>([
    ['no change', PAGE, PAGE, { kind: 'none' }],
    ['a change of blank lines alone', PAGE, PAGE.replace('First.\n', 'First.\n\n'), { kind: 'none' }],
    ['a change in one section', PAGE, PAGE.replace('Second.', 'Second, theirs.'), { kind: 'sections', headings: ['Two'] }],
    ['two changes in one section and one in the next', PAGE, PAGE.replace('First.', 'New first.\n\nAnother.').replace('Second.', 'Another second.'),
      { kind: 'sections', headings: ['One', 'Two'] }],
    ['a section of its own', PAGE, PAGE + '\n# Five\n\nFifth.\n', { kind: 'sections', headings: ['Five'] }],
    ['words taken out', PAGE, PAGE.replace('Second.', ''), { kind: 'sections', headings: ['Two'] }],
    ['the text over the first heading taken out', PAGE, PAGE.replace('Intro.\n\n', ''), { kind: 'sections', headings: ['One'] }],
    ['a change over the first heading', PAGE, PAGE.replace('Intro.', 'Intro, theirs.'), { kind: 'some' }],
    ['changes in more than three sections', PAGE, PAGE.replaceAll(/(First|Second|Third|Fourth)/g, 'New $1'), { kind: 'some' }],
    ['a change under front matter, whose lines are no heading', '---\nkey: a\n---\n\nBody.\n', '---\nkey: a\n---\n\nBody, theirs.\n', { kind: 'some' }],
  ])('names %s', (_name, before, after, expected) => {
    expect(changes(before, after)).toEqual(expected);
  });

  it('places a change behind a longer one by the text after both', () => {
    const after = PAGE.replace('First.', 'First. ' + 'More of it. '.repeat(20)).replace('Fourth.', 'Fourth, theirs.');
    expect(changes(PAGE, after)).toEqual({ kind: 'sections', headings: ['One', 'Four'] });
    const shorter = after.replace('Fourth, theirs.', 'Fourth, again.').replace('First. ' + 'More of it. '.repeat(20), 'First.');
    expect(changes(after, shorter)).toEqual({ kind: 'sections', headings: ['One', 'Four'] });
  });
});
