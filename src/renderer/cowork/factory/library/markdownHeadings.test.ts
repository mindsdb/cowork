import { describe, expect, it } from 'vitest';
import { currentHeading, markdownHeadings, sameHeadings, type MarkdownHeading } from './markdownHeadings';

/* Each heading as `line level label`, for a short expectation. */
const listed = (text: string, separator: '\n' | '\r\n' = '\n') =>
  markdownHeadings(text, separator).map(({ line, level, label }) => `${line} ${level} ${label}`);

describe('markdownHeadings', () => {
  it('lists ATX headings of levels 1 to 3, and leaves out a level-4 heading', () => {
    expect(listed('# One\n## Two\n### Three\n#### Four\n   ## Three spaces\n#\tTabbed')).toEqual([
      '1 1 One', '2 2 Two', '3 3 Three', '5 2 Three spaces', '6 1 Tabbed',
    ]);
  });

  it('drops a closing run of # that a space comes before, and keeps one inside the words', () => {
    expect(listed('# Title #\n## Both ##   \n### Kept#\n#\n## ##\n# Escaped \\#')).toEqual([
      '1 1 Title', '2 2 Both', '3 3 Kept#', '4 1 ', '5 2 ', '6 1 Escaped #',
    ]);
  });

  it('skips the lines of fenced code, which a fence of the same character at least as long closes', () => {
    const page = [
      '# Before', // 1
      '```js', // 2
      '# In backticks', // 3
      '```', // 4
      '~~~~', // 5
      '# In tildes', // 6
      '~~~', // 7: too short to close
      '```', // 8: another character never closes it
      '   ~~~~~~  ', // 9: longer, so it closes
      '## Between', // 10
      '```', // 11
      '## Inside', // 12
      '``` js', // 13: a fence with words after it never closes
      '````', // 14: closes
      '### After', // 15
      '```', // 16: never closed, so the page's end closes it
      '# Never listed', // 17
    ].join('\n');
    expect(listed(page)).toEqual(['1 1 Before', '10 2 Between', '15 3 After']);
  });

  it('reads a backtick run with a backtick after it on its line as text, not a fence', () => {
    expect(listed('```not a fence```\n# Heading')).toEqual(['2 1 Heading']);
  });

  it('skips indented code, where a # line is code', () => {
    expect(listed('Intro.\n\n    # Code\n\t# Tabbed code\n    ```\n# Real')).toEqual(['6 1 Real']);
  });

  it('reads a # with no space after it as text, such as a hashtag', () => {
    expect(listed('#hashtag\n#5 on the list\n####### Seven\n# Real')).toEqual(['4 1 Real']);
  });

  it('drops inline marks from labels, and keeps marks inside code and escaped characters', () => {
    const page = [
      '# The **bold**, *em*, ***both***, _under_ and __strong__ words',
      '## A `**code**` span, a [link](https://x.y "Title") and an ![image](pic.png)',
      '### snake_case, 2 * 3 and \\*escaped\\*',
      '# **Nested *em* inside**',
      '## ` padded code `  ',
    ].join('\n');
    expect(listed(page)).toEqual([
      '1 1 The bold, em, both, under and strong words',
      '2 2 A **code** span, a link and an image',
      '3 3 snake_case, 2 * 3 and *escaped*',
      '4 1 Nested em inside',
      '5 2 padded code',
    ]);
  });

  it('counts the lines of a CRLF page on CRLF, and a CRLF line of an LF page as one line', () => {
    expect(listed('# One\r\n\r\n## Two #\r\nText\r\n', '\r\n')).toEqual(['1 1 One', '3 2 Two']);
    expect(listed('# One\r\n## Two\n', '\n')).toEqual(['1 1 One', '2 2 Two']);
    /* On a CRLF page, a stray line feed stays inside its line, as the editor keeps it. */
    expect(listed('Text\nmore\r\n# One', '\r\n')).toEqual(['2 1 One']);
  });

  it('reads a 2 MiB page in one pass, and a long heading only to its label\'s limit', () => {
    const page = '## Section *x* `y` [z](w)\n\nBody.\n\n'.repeat(60_000) + '# ' + '*a_'.repeat(200_000);
    const started = performance.now();
    const headings = markdownHeadings(page, '\n');
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(headings).toHaveLength(60_001);
    expect(headings[0]).toEqual({ line: 1, level: 2, label: 'Section x y z' });
    expect(headings.at(-1)?.label.length).toBeLessThanOrEqual(300);
  });
});

describe('currentHeading', () => {
  const headings: MarkdownHeading[] = [
    { line: 3, level: 1, label: 'One' },
    { line: 7, level: 2, label: 'Two' },
    { line: 11, level: 2, label: 'Three' },
  ];
  const at = (top: number, end: number) => currentHeading(headings, { top, end })?.label ?? null;

  it('takes the first heading while the band sits above every heading', () => {
    expect(at(1, 2)).toBe('One');
  });

  it('takes the first heading in the band, as Read does, though more sit in it', () => {
    expect(at(1, 12)).toBe('One');
    expect(at(5, 12)).toBe('Two');
  });

  it('takes the heading on the band\'s top line', () => {
    expect(at(7, 9)).toBe('Two');
  });

  it('takes the last heading above the band between headings, and after the last', () => {
    expect(at(8, 10)).toBe('Two');
    expect(at(14, 20)).toBe('Three');
  });

  it('answers null for a page with no heading', () => {
    expect(currentHeading([], { top: 1, end: 9 })).toBeNull();
  });
});

describe('sameHeadings', () => {
  it('compares each heading\'s line, level and label', () => {
    const page = markdownHeadings('# One\n\n## Two', '\n');
    expect(sameHeadings(page, markdownHeadings('# One\n\n## Two', '\n'))).toBe(true);
    expect(sameHeadings(page, markdownHeadings('\n# One\n\n## Two', '\n'))).toBe(false);
    expect(sameHeadings(page, markdownHeadings('# One\n\n### Two', '\n'))).toBe(false);
    expect(sameHeadings(page, markdownHeadings('# One\n\n## Too', '\n'))).toBe(false);
    expect(sameHeadings(page, markdownHeadings('# One', '\n'))).toBe(false);
  });
});
