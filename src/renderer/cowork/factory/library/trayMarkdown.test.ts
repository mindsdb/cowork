import { describe, expect, it } from 'vitest';
import { lineLink, trayMarkdown, type MarkdownNote } from './trayMarkdown';

const label = (line: number) => `Line ${line}`;

function note(quote: string, words: string | null, line: number, endQuote: string | null = null): MarkdownNote {
  return { anchor: { quote, end_quote: endQuote }, note: words, line };
}

describe('trayMarkdown', () => {
  it('writes each note as its quote, its words and its line link, in order', () => {
    expect(trayMarkdown('pg_1', [
      note('runs passed', 'Is this only on staging?', 3),
      note('Part b', 'Keep it open.', 5),
    ], label)).toBe([
      '> runs passed',
      '',
      'Is this only on staging?',
      '',
      '[Line 3](library:pg_1#L3)',
      '',
      '> Part b',
      '',
      'Keep it open.',
      '',
      '[Line 5](library:pg_1#L5)',
    ].join('\n'));
  });

  it('writes a highlight as its quote and its link alone', () => {
    expect(trayMarkdown('pg_1', [note('Part b', null, 5), note('runs', '  ', 3)], label)).toBe(
      '> Part b\n\n[Line 5](library:pg_1#L5)\n\n> runs\n\n[Line 3](library:pg_1#L3)');
  });

  it('keeps every line of a quote in the block, blank ones included, and joins a quote that runs to an end quote', () => {
    expect(trayMarkdown('pg_1', [note('first\r\n\nthird', 'why?', 2)], label))
      .toBe('> first\n>\n> third\n\nwhy?\n\n[Line 2](library:pg_1#L2)');
    expect(trayMarkdown('pg_1', [note('From here', null, 7, 'to there')], label))
      .toBe('> From here…to there\n\n[Line 7](library:pg_1#L7)');
  });

  it('closes a fence a note leaves open, so the link and the next note stay out of it', () => {
    const open = trayMarkdown('pg_1', [note('a', 'Try:\n```ts\nretry(3)', 1), note('b', 'next', 2)], label);
    expect(open).toBe('> a\n\nTry:\n```ts\nretry(3)\n```\n\n[Line 1](library:pg_1#L1)\n\n> b\n\nnext\n\n[Line 2](library:pg_1#L2)');
    /* A tilde fence closes with tildes, at least as many as opened it. */
    expect(trayMarkdown('pg_1', [note('a', '~~~~\nx\n~~~', 1)], label)).toBe('> a\n\n~~~~\nx\n~~~\n~~~~\n\n[Line 1](library:pg_1#L1)');
  });

  it('leaves a note whose fences all close as it is', () => {
    expect(trayMarkdown('pg_1', [note('a', '```\nx\n```\nafter', 1)], label))
      .toBe('> a\n\n```\nx\n```\nafter\n\n[Line 1](library:pg_1#L1)');
  });

  it('encodes the page id as one part of the link, its parentheses too', () => {
    expect(lineLink('pg (1)/x', 4)).toBe('library:pg%20%281%29%2Fx#L4');
  });
});
