import { describe, expect, it } from 'vitest';
import { currentHeading, headingLine, markdownHeadings, sameHeadings, type MarkdownHeading } from './markdownHeadings';

/* Each heading as `line level label`, for a short expectation. */
const listed = (text: string, separator: '\n' | '\r\n' = '\n', frontmatter = false) =>
  markdownHeadings(text, separator, { frontmatter }).map(({ line, level, label }) => `${line} ${level} ${label}`);
/* The same, for a page the editor draws with its front matter read as YAML. */
const listedAsYaml = (text: string, separator: '\n' | '\r\n' = '\n') => listed(text, separator, true);

it('finds a repeated heading and prefers an exact id over an earlier fallback', () => {
  const headings = '## Tools\n## Doc tools\n## Tools';
  expect(headingLine(headings, 'doc-tools-1')).toBe(3);
  expect(headingLine(headings, 'doc-doc-tools', 'doc-tools')).toBe(2);
  expect(headingLine('## Tools', 'doc-doc-tools', 'doc-tools')).toBe(1);
  expect(headingLine(headings, 'doc-unknown')).toBeUndefined();
});

it.each(['\n', '\r\n'] as const)('addresses the full reader text independently of the outline with %j breaks', separator => {
  const long = 'x'.repeat(301);
  const text = ['<!--', '# Details', '-->', '#### Details', '## Details', '##### **More**', '###### Last', '# ' + long].join(separator);
  expect(headingLine(text, 'doc-details')).toBe(4);
  expect(headingLine(text, 'doc-details-1')).toBe(5);
  expect(headingLine(text, 'doc-more')).toBe(6);
  expect(headingLine(text, 'doc-last')).toBe(7);
  expect(headingLine(text, 'doc-' + long)).toBe(8);
  const outline = markdownHeadings(text, separator, { ignoreComments: true });
  expect(outline.map(item => item.line)).toEqual([5, 8]);
  expect(outline[1].label.length).toBeLessThan(long.length);
});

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

  it('lists a setext heading at its first line, with its lines joined by a line break, as Read labels it', () => {
    const page = [
      'Title', // 1
      '=====', // 2: level 1
      '', // 3
      'Two lines', // 4
      'of *words*', // 5
      '  ---  ', // 6: level 2, with spaces around the run
      'Short', // 7
      '-', // 8: one character is enough
      '# After', // 9
    ].join('\n');
    expect(markdownHeadings(page, '\n').map(({ line, level, label }) => [line, level, label])).toEqual([
      [1, 1, 'Title'], [4, 2, 'Two lines\nof words'], [7, 2, 'Short'], [9, 1, 'After'],
    ]);
    expect(listed('Title\r\n===\r\n', '\r\n')).toEqual(['1 1 Title']);
  });

  it('reads a --- under a blank line, a list item or a quote as a rule, and a === there as text', () => {
    const page = [
      'Intro.', // 1
      '', // 2
      '---', // 3: a rule
      '- An item', // 4
      '---', // 5: a rule
      '> A quote', // 6
      '===', // 7: goes on the quote
      '', // 8
      '1. A numbered item', // 9
      '===', // 10: goes on the item
      '', // 11
      '- - -', // 12: a rule, with spaces inside
      '***', // 13
      '===', // 14: starts a paragraph of its own
    ].join('\n');
    expect(listed(page)).toEqual([]);
  });

  it('keeps a numbered line that does not start at 1, and an empty marker, on the paragraph above it', () => {
    expect(listed('The year\n1999. was long\n===')).toEqual(['1 1 The year\n1999. was long']);
    expect(listed('Lead\n-\n')).toEqual(['1 2 Lead']);
  });

  it('never reads a setext underline inside fenced or indented code', () => {
    expect(listed('```\nCode\n---\n```\n\n    Code\n    ===\nReal\n===')).toEqual(['8 1 Real']);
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

  it('skips a closed front matter block that opens the page when the editor reads it as YAML, and only then', () => {
    const page = [
      '---', // 1
      'title: Clock test', // 2
      'tags: [clock]', // 3
      '---', // 4: closes it; without the option, it underlines lines 2 and 3
      '# Clock test', // 5
      '', // 6
      'Found', // 7
      '---', // 8: a setext heading after the block
    ].join('\n');
    expect(listed(page)).toEqual(['2 2 title: Clock test\ntags: [clock]', '5 1 Clock test', '7 2 Found']);
    expect(listedAsYaml(page)).toEqual(['5 1 Clock test', '7 2 Found']);
    /* `...` closes it too, and trailing spaces, tabs and a CRLF line's carriage return are allowed. */
    expect(listedAsYaml('--- \t\r\nkey: value\r\n...\r\nIntro\n===')).toEqual(['4 1 Intro']);
    expect(listedAsYaml(page.replaceAll('\n', '\r\n'), '\r\n')).toEqual(['5 1 Clock test', '7 2 Found']);
  });

  it('reads a front matter block that never closes, or that does not open the page, by the page\'s rules', () => {
    /* Never closed: a rule, then a heading. */
    expect(listedAsYaml('---\nkey: value\n\n# Heading')).toEqual(['4 1 Heading']);
    /* Not on the first line: the rule after a blank line, then a setext heading. */
    expect(listedAsYaml('\n---\nkey: value\n---')).toEqual(['3 2 key: value']);
  });

  it('skips only the lines the editor reads as front matter, so the outline lists the headings the editor styles', () => {
    /* The closing line was deleted: the heading right under the YAML lines is a heading again. */
    expect(listedAsYaml('---\ntitle: Clock test\ntags: [clock]\n# Clock test\n\nFound\n---')).toEqual(['4 1 Clock test', '6 2 Found']);
    /* A block whose lines read as prose is a rule and a setext heading. */
    expect(listedAsYaml('---\nIntro\n---\n\nBody')).toEqual(['2 2 Intro']);
    /* A close after a line that isn't YAML closes nothing: that line and the close are a setext heading. */
    expect(listedAsYaml('---\nname: x\nIntro\n---')).toEqual(['3 2 Intro']);
    /* A YAML comment inside a closed block lists nothing. */
    expect(listedAsYaml('---\n# note\nname: x\n---\n# Body')).toEqual(['5 1 Body']);
    /* A heading and a list between two rules hold no YAML key, so they are no front matter. */
    expect(listedAsYaml('---\n## Next steps\n- Ship it\n- Write docs\n---\n\nMore')).toEqual(['2 2 Next steps']);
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
