import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('../../../platform/host', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../platform/host')>();
  return { ...mod, host: { ...mod.host, openExternal: vi.fn(), isWeb: false } };
});

import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { LibraryReader } from './LibraryReader';
import {
  ANCHOR_CONTEXT_MAX,
  ANCHOR_QUOTE_MAX,
  ANCHOR_QUOTE_PART,
  anchorFromRange,
  blockLineAt,
  readRenderedText,
  resolveAnchor,
  type Anchor,
  type RenderedText,
  type TextRange,
} from './anchorResolver';
import fixtureData from './anchorResolver.fixtures.json';

/* Where a selection sits in a page's rendered text: the `occurrence`-th
   (from 1) appearance of `from`, ending where `from` ends, or with
   `through` set, at the end of the first `through` after it. */
interface Selection {
  from: string;
  through: string | null;
  occurrence: number;
}

/* What resolving the anchor on the new version must give. For found and
   moved, the span is `span` located on the new version, or with `span`
   null, the case's own selection located there. For changed, `kept` names
   which of the anchor's prefix and suffix are still on the page, or `quote`
   when neither is and only the quote's words are. */
type Kept = 'prefix' | 'suffix' | 'both' | 'quote';
type Expectation =
  | { outcome: 'found' | 'moved'; line: number; span: Selection | null }
  | { outcome: 'changed'; kept: Kept }
  | { outcome: 'removed' };

/* One fixture: a page's Markdown before and after a new version (`after`
   null when the page is unchanged), the selection made on `before` and the
   line of the block it starts in there. */
interface FixtureCase {
  name: string;
  version: number;
  before: string[];
  after: string[] | null;
  select: Selection;
  block_line: number;
  expect: Expectation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${where} must be an object`);
  return value;
}

function text(fields: Record<string, unknown>, key: string): string {
  const value = fields[key];
  if (typeof value !== 'string') throw new TypeError(`${key} must be a string`);
  return value;
}

function positive(fields: Record<string, unknown>, key: string): number {
  const value = fields[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new TypeError(`${key} must be a whole number from 1`);
  }
  return value;
}

function list(value: unknown, key: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${key} must be a list`);
  return value;
}

function lines(value: unknown, key: string): string[] {
  const items = list(value, key);
  if (!items.every((line): line is string => typeof line === 'string')) {
    throw new TypeError(`${key} must be a list of lines`);
  }
  return items;
}

function selection(value: unknown): Selection {
  const fields = record(value, 'a selection');
  const through = fields.through;
  if (through !== null && typeof through !== 'string') throw new TypeError('through must be a string or null');
  return { from: text(fields, 'from'), through, occurrence: positive(fields, 'occurrence') };
}

function expectation(value: unknown): Expectation {
  const fields = record(value, 'expect');
  const outcome = fields.outcome;
  switch (outcome) {
    case 'found':
    case 'moved':
      return { outcome, line: positive(fields, 'line'), span: fields.span === null ? null : selection(fields.span) };
    case 'changed': {
      const kept = fields.kept;
      if (kept !== 'prefix' && kept !== 'suffix' && kept !== 'both' && kept !== 'quote') {
        throw new TypeError('kept must be prefix, suffix, both or quote');
      }
      return { outcome, kept };
    }
    case 'removed':
      return { outcome };
    default:
      throw new TypeError(`unknown outcome ${String(outcome)}`);
  }
}

function fixtureCase(value: unknown): FixtureCase {
  const fields = record(value, 'a case');
  return {
    name: text(fields, 'name'),
    version: positive(fields, 'version'),
    before: lines(fields.before, 'before'),
    after: fields.after === null ? null : lines(fields.after, 'after'),
    select: selection(fields.select),
    block_line: positive(fields, 'block_line'),
    expect: expectation(fields.expect),
  };
}

const fixtures = record(fixtureData, 'the fixture file');
const CASES: FixtureCase[] = list(fixtures.cases, 'cases').map(fixtureCase);

function renderPage(markdown: string): RenderedText {
  const { container, unmount } = render(<MarkdownContent text={markdown} reader />);
  const rendered = readRenderedText(container);
  unmount();
  return rendered;
}

function locate(page: string, where: Selection): TextRange {
  let at = -1;
  for (let n = 0; n < where.occurrence; n += 1) {
    at = page.indexOf(where.from, at + 1);
    if (at === -1) throw new Error(`"${where.from}" is on the page fewer than ${where.occurrence} times`);
  }
  if (where.through === null) return { start: at, end: at + where.from.length };
  const tail = page.indexOf(where.through, at + where.from.length);
  if (tail === -1) throw new Error(`"${where.through}" is not on the page after "${where.from}"`);
  return { start: at, end: tail + where.through.length };
}

const PAGE = { page_id: 'pg_fixture', version: 1 };

/* Which of the anchor's prefix and suffix are still on the page. A context
   shorter than ANCHOR_CONTEXT_MAX was cut by the page's edge, so it counts
   only at that edge: a prefix at the page's start, a suffix at its end. */
function contextOnPage(page: string, anchor: Anchor): { prefix: boolean; suffix: boolean } {
  const cut = (context: string) => [...context].length < ANCHOR_CONTEXT_MAX;
  return {
    prefix: anchor.prefix !== '' && (cut(anchor.prefix) ? page.startsWith(anchor.prefix) : page.includes(anchor.prefix)),
    suffix: anchor.suffix !== '' && (cut(anchor.suffix) ? page.endsWith(anchor.suffix) : page.includes(anchor.suffix)),
  };
}

describe('anchor fixtures', () => {
  it('covers every outcome', () => {
    expect(new Set(CASES.map((fixture) => fixture.expect.outcome))).toEqual(new Set(['found', 'moved', 'changed', 'removed']));
  });

  for (const fixture of CASES) it(fixture.name, () => {
    const before = renderPage(fixture.before.join('\n'));
    const after = fixture.after === null ? before : renderPage(fixture.after.join('\n'));
    const range = locate(before.text, fixture.select);
    const anchor = anchorFromRange(before, range, { page_id: 'pg_fixture', version: fixture.version });

    expect(anchor.version).toBe(fixture.version);
    expect(anchor.block_line).toBe(fixture.block_line);
    expect(anchor.end_quote === null).toBe(range.end - range.start <= ANCHOR_QUOTE_MAX);

    const resolution = resolveAnchor(anchor, after);
    const want = fixture.expect;
    switch (want.outcome) {
      case 'found':
      case 'moved':
        expect(resolution).toMatchObject({ outcome: want.outcome, line: want.line });
        expect(resolution).toEqual({ outcome: want.outcome, line: want.line, ...locate(after.text, want.span ?? fixture.select) });
        break;
      case 'changed':
        expect(resolution).toEqual({ outcome: 'changed' });
        expect(contextOnPage(after.text, anchor)).toEqual({
          prefix: want.kept === 'prefix' || want.kept === 'both',
          suffix: want.kept === 'suffix' || want.kept === 'both',
        });
        if (want.kept === 'quote') expect(after.text).toContain(anchor.quote);
        break;
      case 'removed':
        expect(resolution).toEqual({ outcome: 'removed' });
        expect(contextOnPage(after.text, anchor)).toEqual({ prefix: false, suffix: false });
        expect(after.text).not.toContain(anchor.quote);
        break;
    }
  });
});

describe('readRenderedText', () => {
  it('keeps block edges as one space and gives each block its span', () => {
    const page = renderPage('# Title\n\nFirst   paragraph\nwraps here.\n\nSecond.');
    expect(page.text).toBe('Title First paragraph wraps here. Second.');
    expect(page.blocks.map((block) => [block.line, page.text.slice(block.start, block.end)])).toEqual([
      [1, 'Title'],
      [3, 'First paragraph wraps here.'],
      [6, 'Second.'],
    ]);
  });

  it('never fuses table cells, list items or code lines, and leaves out the code card header', () => {
    const page = renderPage('| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n- two\n\n```js\nconst x = 1;\nconst y = 2;\n```');
    expect(page.text).toBe('a b 1 2 one two const x = 1; const y = 2;');
  });

  it('reads the same text through the LibraryReader as through MarkdownContent', () => {
    const markdown = '# Plan\n\nAlpha **beta** gamma.\n\n- [delta](library:pg_other)\n';
    const { container } = render(<LibraryReader pageId="pg_a" text={markdown} loadPage={() => Promise.resolve(null)} />);
    const page = readRenderedText(container);
    expect(page.text).toBe('Plan Alpha beta gamma. delta');
    expect(page).toEqual(renderPage(markdown));
  });

  it('opens a block with a space even when no whitespace comes before it', () => {
    const container = document.createElement('div');
    container.innerHTML = '<span>one</span><p data-line="2">two</p><span>three</span>';
    expect(readRenderedText(container)).toEqual({ text: 'one two three', blocks: [{ line: 2, start: 4, end: 7 }] });
  });

  it('gives a list item paragraph its own line, inside the item', () => {
    const page = renderPage('- First.\n\n  Second.\n- Third.');
    expect(blockLineAt(page, page.text.indexOf('Second'))).toBe(3);
    expect(blockLineAt(page, page.text.indexOf('First'))).toBe(1);
    expect(blockLineAt(page, page.text.indexOf('Third'))).toBe(4);
    // The space between two blocks belongs to the block after it.
    expect(blockLineAt(page, page.text.indexOf(' Second'))).toBe(3);
  });

  it('gives a quote paragraph its own line when the quote opens with a bare >', () => {
    const page = renderPage('>\n> Quoted text.');
    expect(page.blocks.map((block) => [block.line, block.start, block.end])).toEqual([[2, 0, 12], [1, 0, 12]]);
    expect(blockLineAt(page, 0)).toBe(2);
  });
});

/* Half of a surrogate pair standing alone, which no JSON reader in the sidecar accepts. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('anchorFromRange', () => {
  it('pins the sidecar Anchor limits', () => {
    expect([ANCHOR_QUOTE_MAX, ANCHOR_QUOTE_PART, ANCHOR_CONTEXT_MAX]).toEqual([500, 250, 32]);
  });

  function page(text: string): RenderedText {
    return { text, blocks: [{ line: 1, start: 0, end: text.length }] };
  }

  it('keeps 32 characters around the selection, fewer at the page edges', () => {
    const text = `${'a'.repeat(40)} target ${'b'.repeat(40)}`;
    const anchor = anchorFromRange(page(text), { start: 41, end: 47 }, PAGE);
    expect(anchor).toEqual({
      page_id: 'pg_fixture',
      version: 1,
      block_line: 1,
      quote: 'target',
      end_quote: null,
      prefix: `${'a'.repeat(31)} `,
      suffix: ` ${'b'.repeat(31)}`,
    });
    const edge = anchorFromRange(page('ab target cd'), { start: 3, end: 9 }, PAGE);
    expect([edge.prefix, edge.suffix]).toEqual(['ab ', ' cd']);
  });

  it('keeps a 500-character selection whole and splits a longer one into its first and last 250', () => {
    const whole = anchorFromRange(page('x'.repeat(500)), { start: 0, end: 500 }, PAGE);
    expect([whole.quote.length, whole.end_quote]).toEqual([500, null]);
    const text = `${'h'.repeat(250)}m${'t'.repeat(250)}`;
    const split = anchorFromRange(page(text), { start: 0, end: 501 }, PAGE);
    expect([split.quote, split.end_quote]).toEqual(['h'.repeat(250), 't'.repeat(250)]);
  });

  it('counts the limits in characters, never cutting an emoji in half', () => {
    const emoji = '\u{1F600}';
    const text = `${emoji.repeat(40)}X${emoji.repeat(40)}`;
    const anchor = anchorFromRange(page(text), { start: 80, end: 81 }, PAGE);
    expect([anchor.prefix, anchor.suffix]).toEqual([emoji.repeat(32), emoji.repeat(32)]);
    const long = anchorFromRange(page(emoji.repeat(501)), { start: 0, end: 1002 }, PAGE);
    expect([long.quote, long.end_quote]).toEqual([emoji.repeat(250), emoji.repeat(250)]);
    // A range edge inside an emoji widens to the whole emoji.
    const inside = anchorFromRange(page(`a${emoji}b`), { start: 2, end: 3 }, PAGE);
    expect(inside.quote).toBe(emoji);
    for (const field of [anchor.prefix, anchor.suffix, long.quote, inside.quote, inside.prefix, inside.suffix]) {
      expect(field).not.toMatch(LONE_SURROGATE);
    }
  });

  it('refuses an empty or out-of-bounds range', () => {
    expect(() => anchorFromRange(page('abc'), { start: 1, end: 1 }, PAGE)).toThrow(RangeError);
    expect(() => anchorFromRange(page('abc'), { start: 0, end: 4 }, PAGE)).toThrow(RangeError);
  });
});

describe('resolveAnchor', () => {
  const anchor = (fields: Partial<Anchor>): Anchor => ({
    page_id: 'pg_fixture', version: 1, block_line: 1, quote: '', end_quote: null, prefix: '', suffix: '', ...fields,
  });

  it('collapses whitespace in the anchor before it matches', () => {
    const page = renderPage('The fixture **resets the clock** before each test.');
    const got = resolveAnchor(anchor({ quote: 'fixture\n  resets the\tclock', prefix: 'The ', suffix: ' before' }), page);
    expect(got).toEqual({ outcome: 'found', line: 1, start: 4, end: 28 });
  });

  it('falls back to the quote alone when its context changed', () => {
    const page = renderPage('First line.\n\nNew words then the quoted part and more new words.');
    const got = resolveAnchor(anchor({ block_line: 3, quote: 'the quoted part', prefix: 'Old words then ', suffix: ' and old words' }), page);
    expect(got).toMatchObject({ outcome: 'found', line: 3 });
  });

  it('takes only a span that keeps its whole context when asked to', () => {
    const page = renderPage('First line.\n\nNew words then the quoted part and more new words.');
    const moved = anchor({ block_line: 3, quote: 'the quoted part', prefix: 'Old words then ', suffix: ' and old words' });
    expect(resolveAnchor(moved, page)).toMatchObject({ outcome: 'found', line: 3 });
    expect(resolveAnchor(moved, page, { requireContext: true })).toEqual({ outcome: 'changed' });
  });

  it('keeps a selection\'s word edges only in scripts that space their words', () => {
    const latin = renderPage('Earlier notes. Pick a category for the prize.');
    expect(resolveAnchor(anchor({ quote: 'cat', prefix: 'Earlier notes. Pick a ', suffix: ' for the team.' }), latin))
      .toEqual({ outcome: 'changed' });
    const cjk = renderPage('新しい段落です。大阪と東京都に行きました。');
    const got = resolveAnchor(anchor({ quote: '東京', prefix: '古い段落です。大阪と', suffix: 'に行った。' }), cjk);
    expect(got).toEqual({ outcome: 'found', line: 1, start: cjk.text.indexOf('東京'), end: cjk.text.indexOf('東京') + 2 });
  });

  it('takes the copy whose text around it matches over a nearer copy', () => {
    const page = renderPage('Intro.\n\nAlpha said the build passed today.\n\nBeta said the build passed today.');
    const got = resolveAnchor(anchor({ block_line: 3, quote: 'the build passed', prefix: 'Beta said ', suffix: ' today.' }), page);
    expect(got).toEqual({ outcome: 'moved', line: 5, start: page.text.lastIndexOf('the build'), end: page.text.lastIndexOf(' today') });
  });

  it('reads an anchor whose quote, prefix and suffix are all gone as removed, and an empty context too', () => {
    const page = renderPage('Nothing here matches.');
    expect(resolveAnchor(anchor({ quote: 'missing words', prefix: 'gone ', suffix: ' also gone' }), page)).toEqual({ outcome: 'removed' });
    expect(resolveAnchor(anchor({ quote: 'missing words' }), page)).toEqual({ outcome: 'removed' });
  });
});
