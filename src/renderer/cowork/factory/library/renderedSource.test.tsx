import { readFileSync } from 'node:fs';
import { render } from '@testing-library/react';
import { EditorState } from '@codemirror/state';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set(['kickoff']) }));

import { PREVIEW_FIXTURES } from '../../components/markdown/livePreview/fixtures';
import { splitFileText, wellFormed } from '../../components/markdown/markdownEditorText';
import { anchorFromRange, readRenderedSegments, resolveAnchor, type RenderedText } from './anchorResolver';
import { LibraryReader } from './LibraryReader';
import { documentText, readRenderedSource, renderedToSource, sourceToRendered, type RenderedSourceOptions } from './renderedSource';

const PAGE = { page_id: 'pg_0123456789abcdef', version: 3 };
const FENCE = '```';

/* What the reader draws for a page, read from its DOM. */
function readerText(text: string, options: RenderedSourceOptions = {}): RenderedText {
  const { container, unmount } = render(<LibraryReader pageId={PAGE.page_id} text={text} version={PAGE.version}
    {...options} loadPage={async () => null} />);
  const body = container.querySelector<HTMLElement>('[data-reader-body]');
  if (!body) throw new Error('the reader has no body');
  const { rendered } = readRenderedSegments(body);
  unmount();
  return rendered;
}

/* Texts past the fixtures: each one is a place where a second reading of
   Markdown could drift from the reader's. */
const HARD_TEXTS: Readonly<Record<string, string>> = {
  'math in every delimiter': 'Take \\(a+b\\) and $x$ at $5, then:\n\n\\[\nE = mc^2\n\\]\n\n$$y$$ ends. $\\(z\\)',
  'a formula beside a lone dollar': 'It costs $\\(5\\) or $x_1$ now.',
  'escapes and references': 'A \\*star\\* &amp; an &mdash; and &#x41;&#66; \\& done.',
  'a table with a pipe in code': '| a | b |\n| - | - |\n| `x\\|y` | **c \\| d** |\n| e | f | dropped |',
  'comment chips': 'A fact <!-- topic:api ts:2026-02-27 --> and more <!-- TODO --> text.\n\n<!-- source:run -->\n',
  'an answered item': '## Needs your word\n\n- [q1] One **two**?\n- [q2] Three?\n  **Answer (user):** Yes.\n',
  'footnotes': 'One[^a] and two[^b].\n\n[^b]: Second note.\n[^a]: First *note*.\n\nAfter.',
  'nested containers': '> - one\n>   two `co\n>   de` three\n>\n>   ~~~js\n>   let a;\n>   ~~~\n',
  'raw HTML': 'Before <b>bold</b> <script>alert(1)</script> after.\n\n<details>\n<summary>More</summary>\n\nInside.\n\n</details>',
  'links and images': '[a **b**](https://x.y) ![an *alt*](p.png "t") <https://x.y/z> www.example.com [r]\n\n[r]: /mnt/data/x.txt',
  'a skill mention': 'Run /kickoff now, not /other.',
  'an unclosed fence': `Text\n\n${FENCE}js\nconst a = 1;\n\nstill code`,
  'a stray CRLF in an LF file': 'One\ntwo\r\nthree\n\nfour **five**\n',
  'a stray LF in a CRLF file': 'One\r\ntwo\nthree\r\n\r\nfour **five**\r\n',
  'an emoji and marks': '# 👩‍💻 Title\n\nSome 👍🏽 **bold 🚀** text',
};

const TEXTS: [string, string][] = [
  ...PREVIEW_FIXTURES.map(({ name, text }): [string, string] => [name, text]),
  ...Object.entries(HARD_TEXTS),
  ...Object.entries(HARD_TEXTS).filter(([, text]) => !text.includes('\r'))
    .map(([name, text]): [string, string] => [`${name}, CRLF`, text.replaceAll('\n', '\r\n')]),
];

describe('readRenderedSource', () => {
  it.each(TEXTS)('reads the text and blocks the reader draws: %s', (_name, text) => {
    expect(readRenderedSource(text).rendered).toEqual(readerText(text));
  });

  it('reads the Factory guide as the reader draws it', () => {
    const guide = readFileSync('docs/factory/getting-started.md', 'utf8');
    expect(readRenderedSource(guide).rendered).toEqual(readerText(guide));
  });

  it("reads the page's own file card as its file's name, and any other as the link's words", () => {
    const text = 'See [the sheet](project-file:runs.csv) and [another](project-file:other.csv).';
    const read = readRenderedSource(text, { attachmentName: 'runs.csv' }).rendered;
    expect(read.text).toBe('See runs.csv and another.');
    expect(read).toEqual(readerText(text, { attachmentName: 'runs.csv' }));
  });

  it.each([
    [false, 'One? [q2] Two? [q3] Three?'],
    [true, 'One? Two? Three?'],
  ])('reads a question after each list mark as the reader draws it, on shared findings = %s', (sharedFindings, words) => {
    const text = '## Needs your word\n\n- [q1] One?\n\n* [q2] Two?\n\n+ [q3] Three?\n';
    const read = readRenderedSource(text, { sharedFindings }).rendered;
    expect(read.text.replace(/\s+/g, ' ')).toContain(words);
    expect(read).toEqual(readerText(text, { sharedFindings }));
  });
});

describe('the places in the file', () => {
  it.each(TEXTS)('maps each word to the file and back: %s', (_name, text) => {
    const source = readRenderedSource(text);
    const { separator, text: own } = splitFileText(text);
    const doc = EditorState.create({ doc: wellFormed(own), extensions: EditorState.lineSeparator.of(separator) }).doc;
    expect(documentText(wellFormed(text))).toBe(doc.toString());
    for (const { start, length, units, from, to } of source.segments) {
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeLessThanOrEqual(doc.length);
      if (!units) continue;
      const word = { start, end: start + length };
      expect(renderedToSource(source, word)).toEqual({ from, to });
      const back = sourceToRendered(source, { from, to });
      expect(back && source.rendered.text.slice(back.start, back.end)).toBe(source.rendered.text.slice(start, start + length));
    }
  });

  it("gives plain words the document's own positions", () => {
    const text = 'One\r\n\r\ntwo **three** `four`\r\n';
    const source = readRenderedSource(text);
    const doc = documentText(text);
    for (const word of ['One', 'two', 'three', 'four']) {
      const at = source.rendered.text.indexOf(word);
      const place = renderedToSource(source, { start: at, end: at + word.length });
      expect(place && doc.slice(place.from, place.to)).toBe(word);
    }
  });

  const read = (text: string, selected: string) => {
    const source = readRenderedSource(text);
    const from = documentText(text).indexOf(selected);
    const range = sourceToRendered(source, { from, to: from + selected.length });
    return range && source.rendered.text.slice(range.start, range.end);
  };

  it('leaves the marks around the words out of a selection', () => {
    expect(read('A **bold** word', '**bold**')).toBe('bold');
    expect(read('A **bold** word', 'ld** wo')).toBe('ld wo');
    expect(read('## A title\n\nText', '## A')).toBe('A');
    expect(read('- [ ] a task', '- [ ] a')).toBe('a');
    expect(read('| a | b |\n| - | - |\n| c | d |', 'b |\n| - | - |\n| c')).toBe('b c');
  });

  it('counts no words for a selection of only marks or space', () => {
    expect(read('A **bold** word', '**')).toBeNull();
    expect(read('One\n\n---\n\ntwo', '---')).toBeNull();
    expect(read('One\n\ntwo', '\n\n')).toBeNull();
  });

  it('counts a formula and an image whole', () => {
    expect(read('See ![the whole chart](c.png) here', 'hole')).toBe('the whole chart');
    const formula = read('Take $$a+b$$ now', '+');
    expect(formula).toBe(readRenderedSource('Take $$a+b$$ now').rendered.text.slice('Take '.length, -' now'.length));
  });

  it("never stretches a selection over a footnote to the page's end", () => {
    const text = 'One[^a] two.\n\n[^a]: A note.\n\nThree four five six seven.';
    expect(read(text, 'two.\n\n[^a]: A note.\n\nThree')).toBe('two. Three');
  });
});

describe('an anchor made on the file', () => {
  /* Every selection of one to twelve words, thinned to a few hundred a page. */
  function selections(rendered: RenderedText) {
    const words = [...rendered.text.matchAll(/\S+/g)].map(match => ({ start: match.index, end: match.index + match[0].length }));
    const step = Math.max(1, Math.floor(words.length / 60));
    return words.flatMap((word, index) => index % step ? [] : [1, 4, 12]
      .filter(count => index + count <= words.length)
      .map(count => ({ start: word.start, end: words[index + count - 1].end })));
  }

  let checked = 0;
  it.each(PREVIEW_FIXTURES.map(({ name, text }): [string, string] => [name, text]))(
    'equals the one made in the reader, and is found again: %s', (_name, text) => {
      const drawn = readerText(text);
      const source = readRenderedSource(text);
      const next = readRenderedSource(`${splitFileText(text).bom ? '\uFEFF' : ''}A new first line.\n\n${splitFileText(text).text}`).rendered;
      const front = /^---[ \t]*\r?\n/.test(splitFileText(text).text);
      for (const range of selections(drawn)) {
        const inReader = anchorFromRange(drawn, range, PAGE);
        expect(anchorFromRange(source.rendered, range, PAGE)).toEqual(inReader);
        /* A line above front matter turns it into Markdown, which is another page. */
        if (!front) expect(resolveAnchor(inReader, next).outcome).toMatch(/^(found|moved)$/);
        checked += 1;
      }
    });
  beforeAll(() => () => expect(checked).toBeGreaterThan(300));
});
