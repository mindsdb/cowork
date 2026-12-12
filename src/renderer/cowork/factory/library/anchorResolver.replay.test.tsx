import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('../../../platform/host', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../platform/host')>();
  return { ...mod, host: { ...mod.host, openExternal: vi.fn(), isWeb: false } };
});

import { LibraryReader } from './LibraryReader';
import {
  anchorFromRange,
  readRenderedText,
  resolveAnchor,
  type Anchor,
  type RenderedText,
  type Resolution,
  type TextRange,
} from './anchorResolver';

/* Replays the resolver both ways over real pages: anchors cut from each page
   must survive edits that leave their words alone, and must not survive
   edits that take their words away. It runs only when asked, as it takes
   minutes: LIBRARY_REPLAY_DIR names a folder of Markdown pages, or
   LIBRARY_REPLAY=1 runs it on this repository's tracked Markdown files
   (`git ls-files '*.md'`). It only reads the pages, and prints counts and
   file:line, never page text. */
const REPLAY_DIR = process.env.LIBRARY_REPLAY_DIR ?? '';
const REPLAY = Boolean(REPLAY_DIR || process.env.LIBRARY_REPLAY);

/* Anchors per sample at most. */
const ANCHOR_COUNT = 200;
const SEED = 0x5eed;
/* Anchors from one file per sample at most, so the replay spreads over many pages. */
const PER_FILE = 2;
/* The sidecar takes page bodies up to 2 MiB, but one render of a 1.3 MB
   page takes about a minute here, and each anchor cut from a page renders it
   up to three more times; the replay leaves out files over 128 KB and counts
   them. */
const MAX_PAGE_BYTES = 128 * 1024;

/* The kinds of selection the replay cuts, one row each. A selection starts
   and ends on word edges, inside one `p` or `li` block whose text comes from
   one source line.
   - plain: 20 to 120 characters that are on the page once, in a paragraph
     whose source line is its text;
   - repeated: 20 to 120 characters in such a paragraph that are on the page
     more than once;
   - short: 3 to 14 characters in such a paragraph, on the page once or more;
   - marked: 20 to 120 characters in a list item, or in a paragraph where the
     selected words cross Markdown marks (bold, a link, inline code). */
const SAMPLES = ['plain', 'repeated', 'short', 'marked'] as const;
type Sample = (typeof SAMPLES)[number];

interface SpanLimits {
  min: number;
  max: number;
}

const LIMITS: Record<Sample, SpanLimits> = {
  plain: { min: 20, max: 120 },
  repeated: { min: 20, max: 120 },
  short: { min: 3, max: 14 },
  marked: { min: 20, max: 120 },
};

const EDITS = ['lines_above', 'nearby_changed', 'reworded', 'deleted'] as const;
type Edit = (typeof EDITS)[number];
type Outcome = Resolution['outcome'];
const OUTCOMES: Outcome[] = ['found', 'moved', 'changed', 'removed'];

/* An edit that leaves the anchor's words alone, and the `data-line` its
   block has afterwards; or one that takes them away. */
type Expectation = { kind: 'kept'; line: number } | { kind: 'lost' };

/* A `p` or `li` block with no block inside it, whose every word is in its
   source line, in order. */
interface Unit {
  /* The block's `data-line`, as the rendered DOM has it. */
  line: number;
  /* In a list: an `li`, or a paragraph inside one. */
  listed: boolean;
  /* Its source line, trimmed, is exactly its text. */
  plain: boolean;
  /* Each of its words in the page's rendered text, and in its source line. */
  words: TextRange[];
  sourceWords: TextRange[];
}

/* A selection's first and last word, as indexes into its unit's words. */
interface WordSpan {
  first: number;
  last: number;
}

/* A page's source after an edit, and what resolving an anchor on it should give. */
interface EditedPage {
  source: string;
  expect: Expectation;
}

interface Cut {
  sample: Sample;
  file: string;
  unit: Unit;
  neighbor: Unit;
  anchor: Anchor;
  /* The page's source with each selected word replaced by a token no page
     holds, and that page rendered. */
  reworded: string;
  rewordedPage: RenderedText;
}

interface ReplayResult {
  sample: Sample;
  file: string;
  line: number;
  edit: Edit;
  resolution: Resolution;
  expected: boolean;
}

/* What each sample cut, and what it left out. */
interface SampleTally {
  anchors: number;
  files: Set<string>;
  /* Rewordings whose rendered page changed more than the selected words,
     which a link's address or a mark inside a word can cause. */
  inexact: number;
  /* Anchors whose block_line (the resolver's blockLineAt) differs from the
     `data-line` of the block the selection was cut from. */
  lineDiffers: number;
}

/* mulberry32: a small seeded generator, so every run cuts the same anchors. */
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

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* Every .md file under `root`, sorted by path; links are not followed. */
function markdownFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.md')) found.push(path);
    }
  };
  walk(root);
  return found;
}

/* The repository's tracked Markdown files, sorted by path. */
function trackedMarkdownFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean).sort().map((path) => join(root, path));
}

interface LeafBlock {
  line: number;
  listed: boolean;
}

/* The `p` and `li` blocks under `root` with no `[data-line]` block inside
   them. A walk, not querySelectorAll: happy-dom keeps each querySelectorAll
   result alive after its tree is gone, about 3 MB a page, which ran the
   replay out of memory. */
function leafBlocks(root: Node): LeafBlock[] {
  const leaves: LeafBlock[] = [];
  const walk = (node: Node, inList: boolean): boolean => {
    const element = node instanceof Element ? node : null;
    const listed = inList || element?.localName === 'li';
    let holdsBlock = false;
    node.childNodes.forEach((child) => {
      if (walk(child, listed)) holdsBlock = true;
    });
    const line = element?.getAttribute('data-line') ?? null;
    if (line === null) return holdsBlock;
    if (!holdsBlock && (element?.localName === 'p' || element?.localName === 'li')) {
      leaves.push({ line: Number(line), listed });
    }
    return true;
  };
  walk(root, false);
  return leaves;
}

interface ShownPage {
  rendered: RenderedText;
  leaves: LeafBlock[];
}

function show(markdown: string): ShownPage {
  const { container } = render(
    <LibraryReader pageId="pg_replay" text={markdown} loadPage={() => Promise.resolve(null)} />,
  );
  const rendered = readRenderedText(container);
  const leaves = leafBlocks(container);
  /* cleanup, not unmount: it also takes the container out of the document. */
  cleanup();
  return { rendered, leaves };
}

/* Where each word sits in `source`, in order, or null when one isn't there. */
function wordsInSource(source: string, words: string[]): TextRange[] | null {
  const ranges: TextRange[] = [];
  let from = 0;
  for (const word of words) {
    const at = source.indexOf(word, from);
    if (at === -1) return null;
    ranges.push({ start: at, end: at + word.length });
    from = at + word.length;
  }
  return ranges;
}

/* The page's units, in line order: each leaf block's innermost rendered
   span on its line, split into words and found in its source line. */
function unitsOf({ rendered, leaves }: ShownPage, lines: string[]): Unit[] {
  const units: Unit[] = [];
  for (const leaf of leaves) {
    const source = lines[leaf.line - 1];
    let span: TextRange | null = null;
    for (const block of rendered.blocks) {
      if (block.line === leaf.line && block.end > block.start && (!span || block.end - block.start < span.end - span.start)) {
        span = block;
      }
    }
    if (!span || source === undefined) continue;
    const text = rendered.text.slice(span.start, span.end);
    const words: TextRange[] = [];
    let at = span.start;
    for (const word of text.split(' ')) {
      words.push({ start: at, end: at + word.length });
      at += word.length + 1;
    }
    const sourceWords = wordsInSource(source, text.split(' '));
    if (!sourceWords) continue;
    units.push({ line: leaf.line, listed: leaf.listed, plain: source.trim() === text, words, sourceWords });
  }
  return units.sort((a, b) => a.line - b.line);
}

/* Whether `quote`, which starts at `at`, is anywhere else on the page. */
function repeated(page: string, quote: string, at: number): boolean {
  return page.indexOf(quote) !== at || page.includes(quote, at + 1);
}

/* How many times each run of `length` characters that starts a word starts
   a word on the page. One pass, so finding a repeated selection never scans
   the page once per word. */
function wordStartRuns(page: string, length: number): Map<string, number> {
  const runs = new Map<string, number>();
  for (let at = 0; at + length <= page.length; at += 1) {
    if (at > 0 && page[at - 1] !== ' ') continue;
    const run = page.slice(at, at + length);
    runs.set(run, (runs.get(run) ?? 0) + 1);
  }
  return runs;
}

/* The first and last word of a selection in `unit` that the sample takes,
   or null when the unit has none. */
function cutWords(page: string, runs: Map<string, number>, unit: Unit, sample: Sample, source: string,
  random: () => number): WordSpan | null {
  if ((sample === 'marked') === unit.plain) return null;
  const { min, max } = LIMITS[sample];
  for (const first of shuffled(unit.words.map((_, index) => index), random)) {
    const start = unit.words[first].start;
    /* A repeated selection repeats its first `min` characters, which mostly
       start a word in the other copy too. */
    if (sample === 'repeated' && (runs.get(page.slice(start, start + min)) ?? 0) < 2) continue;
    const fits: number[] = [];
    for (let last = first; last < unit.words.length; last += 1) {
      const length = unit.words[last].end - start;
      if (length > max) break;
      if (length < min) continue;
      /* Outside a list, a marked selection's own words cross a mark. */
      if (sample === 'marked' && !unit.listed
        && source.slice(unit.sourceWords[first].start, unit.sourceWords[last].end) === page.slice(start, unit.words[last].end)) continue;
      fits.push(last);
    }
    for (const last of shuffled(fits, random)) {
      const quote = page.slice(start, unit.words[last].end);
      if (sample === 'plain' && repeated(page, quote, start)) continue;
      if (sample === 'repeated' && !repeated(page, quote, start)) continue;
      return { first, last };
    }
  }
  return null;
}

/* The other unit nearest by line, the earlier one on a tie. */
function nearestOther(units: Unit[], unit: Unit): Unit | null {
  let best: Unit | null = null;
  for (const other of units) {
    if (other.line === unit.line) continue;
    if (!best || Math.abs(other.line - unit.line) < Math.abs(best.line - unit.line)) best = other;
  }
  return best;
}

/* The page's source with the selected words of `unit`'s line replaced by
   tokens no page holds, so the new words share no run of words with the
   old ones. Marks between the words stay. */
function reword(lines: string[], unit: Unit, { first, last }: WordSpan): string {
  const line = lines[unit.line - 1];
  let edited = '';
  let from = 0;
  for (let index = first; index <= last; index += 1) {
    const word = unit.sourceWords[index];
    edited += `${line.slice(from, word.start)}xq${index - first}zv`;
    from = word.end;
  }
  edited += line.slice(from);
  return lines.map((text, index) => (index === unit.line - 1 ? edited : text)).join('\n');
}

/* The page's source after `edit`, and what resolving the cut's anchor on
   it should give. */
function applyEdit(cut: Cut, lines: string[], edit: Edit): EditedPage {
  const at = cut.unit.line - 1;
  switch (edit) {
    case 'lines_above':
      return { source: ['Inserted line one.', '', ...lines].join('\n'), expect: { kind: 'kept', line: cut.unit.line + 2 } };
    case 'nearby_changed': {
      const other = cut.neighbor.line - 1;
      return {
        source: lines.map((line, index) => (index === other ? `${line.trimEnd()} Extra words added nearby.` : line)).join('\n'),
        expect: { kind: 'kept', line: cut.unit.line },
      };
    }
    case 'reworded':
      return { source: cut.reworded, expect: { kind: 'lost' } };
    case 'deleted':
      return { source: lines.filter((_, index) => index !== at).join('\n'), expect: { kind: 'lost' } };
  }
}

function isExpected(resolution: Resolution, expectation: Expectation): boolean {
  if (expectation.kind === 'lost') return resolution.outcome === 'changed' || resolution.outcome === 'removed';
  return (resolution.outcome === 'found' || resolution.outcome === 'moved') && resolution.line === expectation.line;
}

describe.skipIf(!REPLAY)('anchor replay over real pages', () => {
  it('keeps anchors through untouched edits and drops them on reworded or deleted text', async () => {
    /* Rendering real pages can log a formula's source; keep page text out of
       the output. Plain stand-ins, not spies, so no call is kept in memory. */
    const { warn, error } = console;
    console.warn = () => {};
    console.error = () => {};
    try {
      await replay();
    } finally {
      console.warn = warn;
      console.error = error;
    }
  }, 60 * 60_000);
});

/* Lets the timers and promise callbacks that a file's renders queued run, so
   they don't keep each page's tree alive until the replay ends. */
const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

async function replay(): Promise<void> {
  const root = REPLAY_DIR || process.cwd();
  const paths = REPLAY_DIR ? markdownFiles(REPLAY_DIR) : trackedMarkdownFiles(root);
  const random = seeded(SEED);
  const tallies = Object.fromEntries(SAMPLES.map((sample) => [sample, {
    anchors: 0, files: new Set<string>(), inexact: 0, lineDiffers: 0,
  }])) as Record<Sample, SampleTally>;
  const results: ReplayResult[] = [];
  let filesRead = 0;
  let largeFiles = 0;

  for (const path of shuffled(paths, random)) {
    await nextTask();
    if (SAMPLES.every((sample) => tallies[sample].anchors >= ANCHOR_COUNT)) break;
    if (statSync(path).size > MAX_PAGE_BYTES) {
      largeFiles += 1;
      continue;
    }
    const markdown = readFileSync(path, 'utf8');
    filesRead += 1;
    const lines = markdown.split('\n');
    const page = show(markdown);
    const units = unitsOf(page, lines);
    if (units.length < 2) continue;
    const file = relative(root, path);
    const text = page.rendered.text;
    const runs = wordStartRuns(text, LIMITS.repeated.min);

    const cuts: Cut[] = [];
    for (const sample of SAMPLES) {
      const tally = tallies[sample];
      let fromFile = 0;
      for (const unit of shuffled(units, random)) {
        if (fromFile >= PER_FILE || tally.anchors >= ANCHOR_COUNT) break;
        const words = cutWords(text, runs, unit, sample, lines[unit.line - 1], random);
        const neighbor = nearestOther(units, unit);
        if (!words || !neighbor) continue;
        const range = { start: unit.words[words.first].start, end: unit.words[words.last].end };
        const reworded = reword(lines, unit, words);
        const rewordedPage = show(reworded).rendered;
        const tokens = Array.from({ length: words.last - words.first + 1 }, (_, index) => `xq${index}zv`).join(' ');
        if (rewordedPage.text !== text.slice(0, range.start) + tokens + text.slice(range.end)) {
          tally.inexact += 1;
          continue;
        }
        const anchor = anchorFromRange(page.rendered, range, { page_id: file, version: 1 });
        if (anchor.block_line !== unit.line) tally.lineDiffers += 1;
        cuts.push({ sample, file, unit, neighbor, anchor, reworded, rewordedPage });
        tally.anchors += 1;
        tally.files.add(file);
        fromFile += 1;
      }
    }

    /* One file's edited pages, so an edit cuts share (lines_above) renders once. */
    const shown = new Map<string, RenderedText>();
    for (const cut of cuts) {
      shown.set(cut.reworded, cut.rewordedPage);
      for (const edit of EDITS) {
        const edited = applyEdit(cut, lines, edit);
        const rendered = shown.get(edited.source) ?? show(edited.source).rendered;
        shown.set(edited.source, rendered);
        const resolution = resolveAnchor(cut.anchor, rendered);
        results.push({
          sample: cut.sample, file, line: cut.unit.line, edit, resolution, expected: isExpected(resolution, edited.expect),
        });
      }
    }
  }

  const corpus = REPLAY_DIR ? REPLAY_DIR : "this repository's tracked Markdown";
  const report = [`replay over ${corpus}: ${filesRead} files read, ${largeFiles} over ${MAX_PAGE_BYTES / 1024} KB left out`];
  for (const sample of SAMPLES) {
    const tally = tallies[sample];
    report.push(`${sample}: ${tally.anchors} anchors from ${tally.files.size} files; ${tally.inexact} rewordings that`
      + ` changed more than the selection left out; block_line differs from data-line on ${tally.lineDiffers}`);
    for (const edit of EDITS) {
      const mine = results.filter((result) => result.sample === sample && result.edit === edit);
      const counts = OUTCOMES.map((outcome) => `${outcome} ${mine.filter((result) => result.resolution.outcome === outcome).length}`);
      report.push(`  ${edit}: ${counts.join(', ')}`);
    }
  }
  const outside = results.filter((result) => !result.expected);
  report.push(`outside the expected set: ${outside.length}`);
  for (const result of outside) {
    const landed = 'line' in result.resolution ? ` at line ${result.resolution.line}` : '';
    report.push(`  ${result.sample} ${result.file}:${result.line} ${result.edit} ${result.resolution.outcome}${landed}`);
  }
  /* A passing test's console.log never reaches this run's output, so the
     report goes to stderr. */
  process.stderr.write(`${report.join('\n')}\n`);

  /* The plain sample holds both ways; the other samples report what they
     find, every case outside the expected set by file and line. */
  const plain = results.filter((result) => result.sample === 'plain');
  expect(plain.length, `no plain anchor could be cut from ${corpus}`).toBeGreaterThan(0);
  expect(plain.filter((result) => !result.expected).map((result) => `${result.file}:${result.line} ${result.edit}`)).toEqual([]);
}
