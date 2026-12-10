import { expect, it } from 'vitest';
import { MERGE_MAX_EDITS, threeWayMerge, type MergeClash, type MergeInput } from './threeWayMerge';

function merged(input: MergeInput): string {
  const result = threeWayMerge(input);
  if (!result.ok) throw new Error(`expected a merge, got clashes ${JSON.stringify(result.clashes)}`);
  return result.text;
}

function clashes(input: MergeInput): MergeClash[] {
  const result = threeWayMerge(input);
  if (result.ok) throw new Error(`expected clashes, got ${JSON.stringify(result.text)}`);
  return result.clashes;
}

/* A page of paragraphs with a blank line between each, as Markdown writes it. */
function page(paragraphs: readonly string[]): string {
  return `${paragraphs.join('\n\n')}\n`;
}

function numbered(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Paragraph ${index}.`);
}

it('joins a sentence the draft adds at the top with a last paragraph the newer version revises', () => {
  expect(merged({
    separator: '\n',
    base: '# Notes\n\nFirst paragraph.\n\nLast paragraph.\n',
    draft: 'A new opening sentence.\n\n# Notes\n\nFirst paragraph.\n\nLast paragraph.\n',
    theirs: '# Notes\n\nFirst paragraph.\n\nLast paragraph, revised by the agent.\n',
  })).toBe('A new opening sentence.\n\n# Notes\n\nFirst paragraph.\n\nLast paragraph, revised by the agent.\n');
});

it('joins several changes from both sides that each have an unchanged line between them', () => {
  expect(merged({
    separator: '\n',
    base: '1\n2\n3\n4\n5\n6\n7\n8\n9\n',
    draft: '1\nX\n3\n4\n5\nY\n7\n8\n9\n9b\n',
    theirs: '0\n1\n2\n3\nZ\n5\n6\n7\n9\n',
  })).toBe('0\n1\nX\n3\nZ\n5\nY\n7\n9\n9b\n');
});

it('stops on a line both sides changed, and locates the clash on each text', () => {
  /* The draft's two new lines at the top move its clash down by two. */
  expect(clashes({
    separator: '\n',
    base: 'Intro.\n\nThe agent wrote this.\n\nEnd.\n',
    draft: 'Opening.\n\nIntro.\n\nThe user rewrote this.\n\nEnd.\n',
    theirs: 'Intro.\n\nThe agent rewrote this.\nWith a second line.\n\nEnd.\n',
  })).toEqual([{ draft: { from: 5, to: 5 }, theirs: { from: 3, to: 4 } }]);
});

it('lists every clash in order and merges nothing', () => {
  expect(clashes({
    separator: '\n',
    base: 'One.\n\nTwo.\n\nThree.\n',
    draft: 'One, mine.\n\nTwo.\n\nThree, mine.\n',
    theirs: 'One, theirs.\n\nTwo.\n\nThree, theirs.\n',
  })).toEqual([
    { draft: { from: 1, to: 1 }, theirs: { from: 1, to: 1 } },
    { draft: { from: 5, to: 5 }, theirs: { from: 5, to: 5 } },
  ]);
});

it('clashes on changes to neighboring lines with no unchanged line between them', () => {
  expect(clashes({
    separator: '\n',
    base: 'One.\nTwo.\n',
    draft: 'One, mine.\nTwo.\n',
    theirs: 'One.\nTwo, theirs.\n',
  })).toEqual([{ draft: { from: 1, to: 2 }, theirs: { from: 1, to: 2 } }]);
});

it('joins a change both sides made the same way once', () => {
  expect(merged({ separator: '\n', base: 'a\n\nb\n', draft: 'a\n\nB\n', theirs: 'a\n\nB\n' })).toBe('a\n\nB\n');
  expect(merged({
    separator: '\n',
    base: 'a\n\nb\n\nc\n',
    draft: 'A\n\nb\n\nC\n',
    theirs: 'a\n\nb\n\nC\n',
  })).toBe('A\n\nb\n\nC\n');
});

it('joins a paragraph both sides added once, when one side also edited the paragraph before it', () => {
  /* The user copies the agent's new paragraph into the draft and fixes the
     paragraph above it. Both diffs must place the new paragraph on the same
     side of the blank line between them. */
  const base = 'P1.\n\nP2.\n';
  const added = 'P1.\n\nShared paragraph.\n\nP2.\n';
  expect(merged({ separator: '\n', base, draft: 'P1, mine.\n\nShared paragraph.\n\nP2.\n', theirs: added }))
    .toBe('P1, mine.\n\nShared paragraph.\n\nP2.\n');
  expect(merged({ separator: '\n', base, draft: added, theirs: 'P1, theirs.\n\nShared paragraph.\n\nP2.\n' }))
    .toBe('P1, theirs.\n\nShared paragraph.\n\nP2.\n');
});

/* mulberry32, as in anchorResolver.replay.test.tsx: a small seeded generator,
   so every run builds the same pages. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SidePageInput {
  paragraphs: readonly string[];
  /* The shared paragraph goes before this base paragraph, or last. */
  sharedAt: number;
  name: string;
  random: () => number;
}

interface SidePage {
  paragraphs: string[];
  /* The lines only this side wrote. */
  own: string[];
  /* The base paragraphs this side edited. */
  edited: string[];
}

/* One side's page: each base paragraph kept or edited, a paragraph of the
   side's own added after some, and the shared paragraph added before
   paragraph `sharedAt`. No side removes a paragraph: where one side removes
   the paragraph beside the spot where the other adds the same one, diff3
   writes that one twice, node-diff3 included. */
function sidePage(args: SidePageInput): SidePage {
  const side: SidePage = { paragraphs: [], own: [], edited: [] };
  args.paragraphs.forEach((text, index) => {
    if (index === args.sharedAt) side.paragraphs.push('Shared paragraph.');
    if (args.random() < 0.3) {
      const edited = `${text} Edited by ${args.name}.`;
      side.paragraphs.push(edited);
      side.own.push(edited);
      side.edited.push(text);
    } else {
      side.paragraphs.push(text);
    }
    if (args.random() < 0.15) {
      const added = `Added by ${args.name} after ${index}.`;
      side.paragraphs.push(added);
      side.own.push(added);
    }
  });
  if (args.sharedAt === args.paragraphs.length) side.paragraphs.push('Shared paragraph.');
  return side;
}

function count(lines: readonly string[], line: string): number {
  return lines.filter((each) => each === line).length;
}

it('writes every line of a joined merge as often as the two sides call for, across seeded pages', () => {
  /* Both sides add the same paragraph at the same place, and each may edit
     or add other paragraphs. A merge that joins must hold the shared
     paragraph once, each side's own lines once, the base paragraphs neither
     side edited once, and none that a side edited. */
  const random = seeded(4815);
  let joined = 0;
  const cases = 2_000;
  for (let run = 0; run < cases; run += 1) {
    const paragraphs = numbered(2 + Math.floor(random() * 6));
    const sharedAt = Math.floor(random() * (paragraphs.length + 1));
    const mine = sidePage({ paragraphs, sharedAt, name: 'mine', random });
    const yours = sidePage({ paragraphs, sharedAt, name: 'theirs', random });
    const input: MergeInput = { separator: '\n', base: page(paragraphs), draft: page(mine.paragraphs), theirs: page(yours.paragraphs) };
    const result = threeWayMerge(input);
    if (!result.ok) continue;
    joined += 1;
    const lines = result.text.split('\n').filter((line) => line !== '');
    const context = JSON.stringify(input);
    expect(count(lines, 'Shared paragraph.'), context).toBe(1);
    for (const line of [...mine.own, ...yours.own]) expect(count(lines, line), context).toBe(1);
    const edited = new Set([...mine.edited, ...yours.edited]);
    for (const text of paragraphs) expect(count(lines, text), context).toBe(edited.has(text) ? 0 : 1);
    expect(lines.length, context).toBe(1 + mine.own.length + yours.own.length + paragraphs.length - edited.size);
  }
  /* Enough of the pages join for the checks above to mean something: 468 of
     the 2,000 do. */
  expect(joined).toBeGreaterThan(cases / 10);
});

it('merges a CRLF page with a byte order mark, whose draft holds the text without it', () => {
  /* Stored versions keep the file's U+FEFF. The editor keeps it as a flag
     beside the text, so the draft never starts with it, and neither does the
     merged text. */
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\n\r\nBody.\r\n',
    draft: '# Title\r\n\r\nBody.\r\n',
    theirs: '﻿# New title\r\n\r\nBody.\r\n',
  })).toBe('# New title\r\n\r\nBody.\r\n');
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\n\r\nOne.\r\n\r\nEnd.\r\n',
    draft: '# Title\r\n\r\nOne.\r\n\r\nEnd, mine.\r\n',
    theirs: '﻿# New title\r\n\r\nOne.\r\n\r\nEnd.\r\n',
  })).toBe('# New title\r\n\r\nOne.\r\n\r\nEnd, mine.\r\n');
  expect(merged({
    separator: '\r\n',
    base: '﻿# Title\r\nLine two.\r\n\r\nEnd.\r\n',
    draft: '# Title\r\nLine two.\r\n\r\nEnd, mine.\r\n',
    theirs: '﻿# Title\r\nLine two, theirs.\r\n\r\nEnd.\r\n',
  })).toBe('# Title\r\nLine two, theirs.\r\n\r\nEnd, mine.\r\n');
});

it('keeps CRLF and CR text byte for byte, with and without a last line break', () => {
  const crlf = '# Title\r\n\r\nOne line.\r\n\r\n- item\r\n';
  expect(merged({ separator: '\r\n', base: crlf, draft: crlf, theirs: crlf })).toBe(crlf);
  expect(merged({ separator: '\r\n', base: 'a\r\n\r\nb', draft: 'a\r\n\r\nb', theirs: 'a\r\n\r\nb' })).toBe('a\r\n\r\nb');
  expect(merged({
    separator: '\r\n',
    base: 'Top.\r\n\r\nMiddle.\r\n\r\nEnd.\r\n',
    draft: 'Top, mine.\r\n\r\nMiddle.\r\n\r\nEnd.\r\n',
    theirs: 'Top.\r\n\r\nMiddle.\r\n\r\nEnd, theirs.\r\n',
  })).toBe('Top, mine.\r\n\r\nMiddle.\r\n\r\nEnd, theirs.\r\n');
  expect(merged({ separator: '\r', base: 'a\r\rb\r', draft: 'A\r\rb\r', theirs: 'a\r\rB\r' })).toBe('A\r\rB\r');
});

it('merges a newer version saved with LF into a CRLF draft as CRLF', () => {
  const text = merged({
    separator: '\r\n',
    base: 'Title\r\n\r\nOne.\r\n\r\nTwo.\r\n',
    draft: 'Title\r\n\r\nOne, edited.\r\n\r\nTwo.\r\n',
    theirs: 'Title\n\nOne.\n\nTwo.\n\nThree.\n',
  });
  expect(text).toBe('Title\r\n\r\nOne, edited.\r\n\r\nTwo.\r\n\r\nThree.\r\n');
  expect(text).not.toMatch(/[^\r]\n|^\n/);
  /* A version that changed only its line breaks changes nothing. */
  expect(merged({
    separator: '\r\n',
    base: 'Title\r\n\r\nOne.\r\n',
    draft: 'Title, mine\r\n\r\nOne.\r\n',
    theirs: 'Title\n\nOne.\n',
  })).toBe('Title, mine\r\n\r\nOne.\r\n');
  expect(merged({ separator: '\r', base: 'a\r\rb\r', draft: 'A\r\rb\r', theirs: 'a\n\nB\n' })).toBe('A\r\rB\r');
});

it('merges a file with mixed line breaks, whose draft keeps each lone \\n where the file had it', () => {
  /* The editor splits a \r\n file only on \r\n, so its draft keeps the
     file's lone \n inside a line. The user changed nothing on that line. */
  const base = 'Title\r\nOne.\nTwo.\r\n\r\nEnd.\r\n';
  expect(merged({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne.\nTwo.\r\n\r\nEnd, mine.\r\n',
    theirs: 'Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd.\r\n',
  })).toBe('Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd, mine.\r\n');
  /* A newer version that breaks its lines as the file does keeps each line
     it changed as it wrote it: the \r\n on the line it changed in a \n file. */
  expect(merged({
    separator: '\n', base: 'a\nb\r\nc\n\nd\n', draft: 'a\nb\r\nc\n\nD\n', theirs: 'a\nB\r\nc\n\nd\n',
  })).toBe('a\nB\r\nc\n\nD\n');
  /* A line that neither side changed keeps the draft's lone \n. */
  expect(merged({ separator: '\r\n', base, draft: base, theirs: 'Title\nOne.\nTwo, theirs.\n\nEnd.\n' }))
    .toBe('Title\r\nOne.\nTwo, theirs.\r\n\r\nEnd.\r\n');
  expect(merged({
    separator: '\r\n',
    base: 'A\r\nB\nC\r\n\r\nD\r\n',
    draft: 'A\r\nB\nC\r\n\r\nD, mine\r\n',
    theirs: 'A, theirs\r\nB\nC\r\n\r\nD\r\n',
  })).toBe('A, theirs\r\nB\nC\r\n\r\nD, mine\r\n');
  /* A change the merge takes from the draft keeps its lone \n too. */
  expect(merged({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne, mine.\nTwo.\r\n\r\nEnd.\r\n',
    theirs: 'Title\r\nOne.\nTwo.\r\n\r\nEnd, theirs.\r\n',
  })).toBe('Title\r\nOne, mine.\nTwo.\r\n\r\nEnd, theirs.\r\n');
  /* A clash counts the lone \n as a line break on every text, as LibraryDiff does. */
  expect(clashes({
    separator: '\r\n',
    base,
    draft: 'Title\r\nOne, mine.\nTwo.\r\n\r\nEnd.\r\n',
    theirs: 'Title\r\nOne, theirs.\nTwo.\r\n\r\nEnd.\r\n',
  })).toEqual([{ draft: { from: 2, to: 2 }, theirs: { from: 2, to: 2 } }]);
});

it('merges where one side has a last line without a line break', () => {
  /* The newer version adds a line after the base's unterminated last line. */
  expect(merged({
    separator: '\n',
    base: 'Top.\n\nMiddle.\n\nEnd.',
    draft: 'Top, edited.\n\nMiddle.\n\nEnd.',
    theirs: 'Top.\n\nMiddle.\n\nEnd.\nAfter end.\n',
  })).toBe('Top, edited.\n\nMiddle.\n\nEnd.\nAfter end.\n');
  /* The draft removed the last line break, and the merge keeps that. */
  expect(merged({
    separator: '\n',
    base: 'Top.\n\nEnd.\n',
    draft: 'Top.\n\nEnd.',
    theirs: 'Top, by the agent.\n\nEnd.\n',
  })).toBe('Top, by the agent.\n\nEnd.');
  /* Both add a line after it, which only inserts lines, so both join, and
     no side changed the missing last line break. */
  expect(merged({ separator: '\n', base: 'End.', draft: 'End.\nMine.', theirs: 'End.\nTheirs.' }))
    .toBe('End.\nMine.\nTheirs.');
});

it('merges onto an empty base, joining what both sides add, and clashes when the two share a line of text', () => {
  expect(merged({ separator: '\n', base: '', draft: 'Mine.\n', theirs: 'Theirs.\nTwo lines.\n' }))
    .toBe('Mine.\nTheirs.\nTwo lines.\n');
  expect(clashes({ separator: '\n', base: '', draft: 'Mine.\n\nShared.\n', theirs: 'Shared.\n' }))
    .toEqual([{ draft: { from: 1, to: 3 }, theirs: { from: 1, to: 1 } }]);
  expect(merged({ separator: '\n', base: '', draft: 'Same.\n', theirs: 'Same.\n' })).toBe('Same.\n');
  expect(merged({ separator: '\r\n', base: '', draft: '', theirs: 'New.\nPage.\n' })).toBe('New.\r\nPage.\r\n');
  expect(merged({ separator: '\n', base: '', draft: '', theirs: '' })).toBe('');
});

/* A work item's description as the server writes it: a title with no final
   line break. */
const DESCRIPTION = 'Do the thing';

it('joins a line the draft adds at the end with the newer version\'s append there, the draft\'s first', () => {
  expect(merged({
    separator: '\n',
    base: DESCRIPTION,
    draft: 'Do the thing\nChecked the CI log.',
    theirs: 'Do the thing\n\nThe fixture resets the clock.\n',
  })).toBe('Do the thing\nChecked the CI log.\n\nThe fixture resets the clock.\n');
  /* The same in the middle of a page: both add a paragraph before B. */
  expect(merged({ separator: '\n', base: 'A\n\nB\n', draft: 'A\n\nMine.\n\nB\n', theirs: 'A\n\nTheirs.\n\nB\n' }))
    .toBe('A\n\nMine.\n\nTheirs.\n\nB\n');
});

it('joins the same insertions on a CRLF page, also when the newer version breaks its lines with LF', () => {
  const expected = 'Do the thing\r\nChecked the CI log.\r\n\r\nThe fixture resets the clock.\r\n';
  const draft = 'Do the thing\r\nChecked the CI log.';
  for (const theirs of ['Do the thing\r\n\r\nThe fixture resets the clock.\r\n', 'Do the thing\n\nThe fixture resets the clock.\n']) {
    expect(merged({ separator: '\r\n', base: DESCRIPTION, draft, theirs })).toBe(expected);
  }
});

it('joins an edit to the line before the last with an append after a last line that has no line break', () => {
  expect(merged({ separator: '\n', base: 'L1\nL2', draft: 'L1 edited\nL2', theirs: 'L1\nL2\n\nAgent.\n' }))
    .toBe('L1 edited\nL2\n\nAgent.\n');
});

it('joins the same append from both sides once, whichever side ends it with a line break', () => {
  const theirs = 'Do the thing\n\nThe fixture resets the clock.\n';
  expect(merged({ separator: '\n', base: DESCRIPTION, draft: theirs, theirs })).toBe(theirs);
  expect(merged({ separator: '\n', base: DESCRIPTION, draft: 'Do the thing\n\nThe fixture resets the clock.', theirs }))
    .toBe(theirs);
});

it('clashes on an append beside a draft edit of the last line, which the append touches', () => {
  for (const ending of ['', '\n']) {
    expect(clashes({
      separator: '\n',
      base: `Do the thing${ending}`,
      draft: `Do the thing, now${ending}`,
      theirs: 'Do the thing\n\nAgent note.\n',
    })).toEqual([{ draft: { from: 1, to: 1 }, theirs: { from: 1, to: 3 } }]);
  }
});

it('clashes on a base line both sides changed, even where both also add lines after it', () => {
  expect(clashes({
    separator: '\n',
    base: 'Intro.\nEnd.',
    draft: 'Intro.\nEnd, mine.\nMine.',
    theirs: 'Intro.\nEnd, theirs.\n\nTheirs.\n',
  })).toEqual([{ draft: { from: 2, to: 3 }, theirs: { from: 2, to: 4 } }]);
});

it('clashes on two appends at one point that share a line of text, which joining would write twice', () => {
  /* The user copied the agent's paragraph and wrote another before it. */
  expect(clashes({
    separator: '\n',
    base: DESCRIPTION,
    draft: 'Do the thing\n\nChecked the CI log.\n\nThe fixture resets the clock.\n',
    theirs: 'Do the thing\n\nThe fixture resets the clock.\n',
  })).toEqual([{ draft: { from: 2, to: 5 }, theirs: { from: 2, to: 3 } }]);
});

it('merges the final line break as a flag, apart from the last line\'s text', () => {
  /* The newer version only adds the final line break, and the draft edits a middle line. */
  expect(merged({
    separator: '\n',
    base: 'Top.\nMiddle.\nEnd.',
    draft: 'Top.\nMiddle, mine.\nEnd.',
    theirs: 'Top.\nMiddle.\nEnd.\n',
  })).toBe('Top.\nMiddle, mine.\nEnd.\n');
  /* The draft only adds it, and the newer version edits a middle line. */
  expect(merged({
    separator: '\r\n',
    base: 'Top.\r\nMiddle.\r\nEnd.',
    draft: 'Top.\r\nMiddle.\r\nEnd.\r\n',
    theirs: 'Top.\r\nMiddle, theirs.\r\nEnd.',
  })).toBe('Top.\r\nMiddle, theirs.\r\nEnd.\r\n');
  /* The newer version only removes it, and the draft edits the last line itself. */
  expect(merged({
    separator: '\n',
    base: 'Top.\nMiddle.\nEnd.\n',
    draft: 'Top.\nMiddle.\nEnd, mine.\n',
    theirs: 'Top.\nMiddle.\nEnd.',
  })).toBe('Top.\nMiddle.\nEnd, mine.');
  /* Both remove it, and agree. */
  expect(merged({ separator: '\n', base: 'A\nB\nC\n', draft: 'A, mine\nB\nC', theirs: 'A\nB\nC' })).toBe('A, mine\nB\nC');
});

it('clashes when one side deletes a line the other edits, with an empty range on the deleting side', () => {
  const base = 'a\n\nb\n\nc\n';
  expect(clashes({ separator: '\n', base, draft: 'a\n\n\nc\n', theirs: 'a\n\nB\n\nc\n' }))
    .toEqual([{ draft: { from: 3, to: 2 }, theirs: { from: 3, to: 3 } }]);
  expect(clashes({ separator: '\n', base, draft: 'a\n\nB\n\nc\n', theirs: 'a\n\n\nc\n' }))
    .toEqual([{ draft: { from: 3, to: 3 }, theirs: { from: 3, to: 2 } }]);
});

it('merges a long page with a blank line between every paragraph quickly', () => {
  /* A diff whose cost grows with each repeated line, as node-diff3's does,
     took 24 to 28 seconds on this page. */
  const paragraphs = numbered(2_000);
  const base = page(paragraphs);
  const theirs = base.replace('Paragraph 1995.', 'Paragraph 1995, revised.');
  const started = performance.now();
  expect(merged({ separator: '\n', base, draft: `Top line.\n\n${base}`, theirs })).toBe(`Top line.\n\n${theirs}`);
  expect(performance.now() - started).toBeLessThan(2_000);
});

it('treats a newer version past the edit bound as one change from its first changed line to its last', () => {
  /* The newer version rewrites every even paragraph but the first and last
     ten. Each rewritten line counts two edits, which passes the bound. */
  const paragraphs = numbered(MERGE_MAX_EDITS + 100);
  const rewritten = paragraphs.map((text, index) => (index >= 10 && index < paragraphs.length - 10 && index % 2 === 0
    ? `${text} Rewritten.`
    : text));
  const changed = rewritten.flatMap((text, index) => (text === paragraphs[index] ? [] : [index]));
  expect(2 * changed.length).toBeGreaterThan(MERGE_MAX_EDITS);
  const base = page(paragraphs);
  const theirs = page(rewritten);
  /* A draft change before the first rewritten paragraph still joins. */
  expect(merged({ separator: '\n', base, draft: base.replace('Paragraph 3.', 'Paragraph 3, mine.'), theirs }))
    .toBe(theirs.replace('Paragraph 3.', 'Paragraph 3, mine.'));
  /* A draft change to an odd paragraph between the rewritten ones clashes
     over the whole span. Paragraph i is line 2i + 1. */
  const inside = changed[Math.floor(changed.length / 2)] + 1;
  const span = { from: 2 * changed[0] + 1, to: 2 * changed[changed.length - 1] + 1 };
  const draft = base.replace(`Paragraph ${inside}.`, `Paragraph ${inside}, mine.`);
  expect(clashes({ separator: '\n', base, draft, theirs })).toEqual([{ draft: span, theirs: span }]);
}, 15_000);
