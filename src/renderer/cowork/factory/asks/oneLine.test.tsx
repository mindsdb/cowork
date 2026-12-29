import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { oneLineParts, oneLineText } from '../../../../shared/factory-one-line';
import { oneLine } from './askHeading';

describe("a row's one line", () => {
  it('takes the TLDR line without its label, in any of its spellings', () => {
    const handoff = '# Parser fix\n\nThe long story.\n\nTLDR; The parser now keeps `line breaks` in **every** summary.\n\nMore.';
    expect(oneLineText(handoff)).toBe('The parser now keeps line breaks in every summary.');
    expect(oneLineText('Intro\n**TLDR:** Ship it.')).toBe('Ship it.');
    expect(oneLineText('Intro\n_TLDR_; Ship it.')).toBe('Ship it.');
    expect(oneLineText('Intro\ntldr Ship it.')).toBe('Ship it.');
    /* A line that only starts with the letters is no TLDR line. */
    expect(oneLineText('TLDRs stay short.\nTLDR; Ship it.')).toBe('Ship it.');
    expect(oneLineText('TLDRs stay short.')).toBe('TLDRs stay short.');
  });

  it('takes the first line that holds words when there is no TLDR line, without its heading, quote or list mark', () => {
    expect(oneLineText('\n\n## Fix the parser\nbody')).toBe('Fix the parser');
    expect(oneLineText('> Quoted ask\nbody')).toBe('Quoted ask');
    expect(oneLineText('- First item\n- Second item')).toBe('First item');
    expect(oneLineText('2. Second step')).toBe('Second step');
    expect(oneLineText('')).toBe('');
  });

  it('takes the first sentence under a Scope draft’s Story heading, since every draft opens with that heading', () => {
    const draft = '## Story\n\nAs a maintainer, I want `slugify` to keep digits. Today it drops them.\n\n## Why this matters\n\nLinks break.';
    expect(oneLineText(draft)).toBe('As a maintainer, I want slugify to keep digits.');
    expect(oneLineParts(draft)).toContainEqual({ text: 'slugify', code: true });
    expect(oneLineText('# **Story:**\n- Keep digits in slugs! Then test.')).toBe('Keep digits in slugs!');
    expect(oneLineText('## story ##\nOne line with no stop')).toBe('One line with no stop');
    /* A numbered item's own stop ends no sentence. */
    expect(oneLineText('## Story\n1. Keep digits. Then test.')).toBe('Keep digits.');
    /* A stop inside a code span, or with no space after it, ends no sentence. */
    expect(oneLineText('## Story\nRun `a. b` on v1.2 first. Then ship.')).toBe('Run a. b on v1.2 first.');
    /* The marks that close on the stop stay with the sentence, so they still pair. */
    expect(oneLineText('## Story\n**Keep digits.** Then test.')).toBe('Keep digits.');
    /* A TLDR line still names the draft. */
    expect(oneLineText('## Story\nKeep digits. Then test.\n\nTLDR; Slugs keep digits.')).toBe('Slugs keep digits.');
  });

  it('keeps a Story heading as the one line when no sentence follows it, and any heading that says more than Story', () => {
    expect(oneLineText('## Story')).toBe('Story');
    expect(oneLineText('## Story\n\n## Why this matters\nLinks break.')).toBe('Story');
    expect(oneLineText('## Story of the parser\nIt broke. We fixed it.')).toBe('Story of the parser');
    expect(oneLineText('Story\nIt broke. We fixed it.')).toBe('Story');
    /* Only a Story heading cuts its line to a sentence. */
    expect(oneLineText('## Fix the parser\nIt broke. We fixed it.')).toBe('Fix the parser');
    expect(oneLineText('It broke. We fixed it.\nMore.')).toBe('It broke. We fixed it.');
  });

  it('passes over fenced code to the first line of words, and names a text of code alone by its first line of code', () => {
    expect(oneLineText('```sh\nmake dev\n```\nRun this?')).toBe('Run this?');
    expect(oneLineText('~~~~\nTLDR; not this\n~~~\nnor this\n~~~~\n\nRun this?')).toBe('Run this?');
    expect(oneLineText('```sh\nmake dev\n```')).toBe('make dev');
    expect(oneLineText('```sh\nmake dev')).toBe('make dev');
    /* Three backticks around words on one line are inline code, not a fence. */
    expect(oneLineText('```make dev``` starts it?\nIt takes a minute.')).toContain('starts it?');
  });

  it('keeps a link’s words and drops emphasis marks, but leaves snake_case, lone stars and a strike’s tildes alone', () => {
    expect(oneLineText('See [the PR](https://example.com/pr/1) and ![a shot](shot.png).')).toBe('See the PR and a shot.');
    expect(oneLineText('Run fix_the_parser now, __really__ _now_, ~~later~~.')).toBe('Run fix_the_parser now, really now, ~~later~~.');
    expect(oneLineText('Keep 2 * 3 * 4 as is.')).toBe('Keep 2 * 3 * 4 as is.');
  });

  it('keeps each code span apart, unchanged, so the row draws it as code', () => {
    expect(oneLineParts('Run `npm test -- **/*.ts` and **wait**')).toEqual([
      { text: 'Run ', code: false }, { text: 'npm test -- **/*.ts', code: true }, { text: ' and wait', code: false },
    ]);
    const { container } = render(<p>{oneLine('Run `touch probe.txt` now')}</p>);
    expect(container.querySelector('code')).toHaveTextContent(/^touch probe\.txt$/);
    expect(container.textContent).toBe('Run touch probe.txt now');
  });
});
