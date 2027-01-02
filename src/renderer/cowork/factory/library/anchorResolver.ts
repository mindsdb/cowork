/* Finds a saved selection (an anchor) again on a new version of a Library
   page. Read the rendered blocks so a selection across bold text matches
   the same words on the next version. A diagram block keeps its own source
   as its text when the reader draws it. */

/* The limits of the sidecar's Anchor model, which cowork-server's
   cowork/factory/library_contracts.py holds under the same names, and
   sidecarContract.test.ts compares with it. Each counts code points, as
   Python's len() counts a str there. */
export const ANCHOR_QUOTE_MAX = 500;
export const ANCHOR_QUOTE_PART = 250;
export const ANCHOR_CONTEXT_MAX = 32;

/* A selection on one version of a page, as the sidecar stores it. */
export interface Anchor {
  page_id: string;
  /* The version the selection was made on, >= 1. */
  version: number;
  /* The `data-line` of the block the selection starts in, >= 1. */
  block_line: number;
  /* The selected text; for a selection over 500 code points, its first 250. */
  quote: string;
  /* For a selection over 500 code points, its last 250; otherwise null. */
  end_quote: string | null;
  /* Up to 32 code points of rendered text before the selection, and after it. */
  prefix: string;
  suffix: string;
  block_id?: null;
}

/* One `[data-line]` element's span `[start, end)` in the rendered text. */
export interface RenderedBlock {
  line: number;
  start: number;
  end: number;
}

/* A page version's text as readRenderedText read it. Nothing changes one
   afterwards, so its line index is computed once and kept beside it. */
export interface RenderedText {
  readonly text: string;
  readonly blocks: readonly RenderedBlock[];
}

export interface TextRange {
  start: number;
  end: number;
}

export interface AnchorPage {
  page_id: string;
  version: number;
}

export type Resolution =
  | { outcome: 'found' | 'moved'; line: number; start: number; end: number }
  | { outcome: 'changed' | 'removed' };

export interface ResolveOptions {
  /* Accept only a span that keeps the anchor's whole prefix and suffix, and
     never fall back to the quote with part of its context. */
  requireContext?: boolean;
}

/* Elements whose edges separate words, so the last word of one never fuses
   with the first word of the next. Any `[data-line]` element counts too. */
export const BLOCK_TAGS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/* Text that is not the page's own words: a formula's screen-reader copy
   (KaTeX draws the visible one beside it), screen-reader-only notes, a code
   card's header (its language and a Copy label that reads "Copied" after a
   click), the card's sideways-scroll note, the reader's notices and controls,
   and the editor's label on a block that a newer version changed. */
const SKIPPED = [
  '.katex-mathml',
  '.sr-only',
  '.anton-code-block-header',
  '.anton-code-block-overflow-note',
  '.library-reader-notice',
  '.library-contents',
  '[data-passage-controls]',
  '.library-changed__label',
].join(', ');

const WORDS = /\S+/g;
const WHITESPACE_RUNS = /\s+/g;

/* Collapses every run of whitespace to one space, the way readRenderedText
   writes the page's text. */
function normalizeSpace(value: string): string {
  return value.replace(WHITESPACE_RUNS, ' ');
}

/* One word of the rendered text and where it came from: `length` code units
   at `start` in the text, read from `node`'s value at `nodeStart`. A diagram
   block's words come from its source, an image's from its alt text and a file
   card's from its file's name, so `atom` is set and `node` is that element, which a DOM range covers whole. */
export interface RenderedSegment {
  readonly node: Node;
  readonly nodeStart: number;
  readonly start: number;
  readonly length: number;
  readonly atom: boolean;
}

/* The page's rendered text, read from the DOM's text nodes, and the span of
   every `[data-line]` block in it. Every run of whitespace, and every block
   edge, becomes one space, so matching ignores layout and line wrapping; the
   text never starts or ends with a space. Blocks are listed as they close,
   so a block comes before the blocks that contain it. */
export function readRenderedText(container: HTMLElement): RenderedText {
  return walkRendered(container, null);
}

/* The rendered text as readRenderedText reads it, with every word's place in
   the DOM, so a selection maps to offsets in the text and back. */
export function readRenderedSegments(container: HTMLElement): { rendered: RenderedText; segments: RenderedSegment[] } {
  const segments: RenderedSegment[] = [];
  return { rendered: walkRendered(container, segments), segments };
}

/* Writes a page's rendered text word by word. The reader's DOM and
   renderedSource's parse of the file both write through it, so the two hold
   the same text: one space for each run of whitespace and each block edge,
   and none at the text's start or end. */
export class RenderedTextWriter {
  private readonly parts: string[] = [];
  private readonly blocks: RenderedBlock[] = [];
  private length = 0;
  private pendingSpace = false;

  /* Writes the words of `value`. `onWord` gets each word's place in the text,
     its index in `value` and its length. Whitespace inside `value`, before a
     word or at its end, separates that word from the text before it. */
  words(value: string, onWord?: (start: number, index: number, length: number) => void) {
    let end = 0;
    for (const match of value.matchAll(WORDS)) {
      const word = match[0];
      if (match.index > 0) this.pendingSpace = true;
      if (this.pendingSpace && this.length > 0) {
        this.parts.push(' ');
        this.length += 1;
      }
      this.pendingSpace = false;
      onWord?.(this.length, match.index, word.length);
      this.parts.push(word);
      this.length += word.length;
      end = match.index + word.length;
    }
    if (end < value.length) this.pendingSpace = true;
  }

  /* Writes a block's content between two edges, and lists its span when it
     has a source line. */
  block(line: number | null, content: () => void) {
    this.pendingSpace = true;
    const from = this.length;
    content();
    this.pendingSpace = true;
    /* A block that wrote words after earlier text opened with the one space
       that separates it from that text; its span starts after it. */
    if (line !== null) this.blocks.push({ line, start: this.length > from && from > 0 ? from + 1 : from, end: this.length });
  }

  finish(): RenderedText {
    return { text: this.parts.join(''), blocks: this.blocks };
  }
}

function walkRendered(container: HTMLElement, segments: RenderedSegment[] | null): RenderedText {
  const writer = new RenderedTextWriter();
  const append = (value: string, node: Node, atom: boolean) => writer.words(value, (start, index, length) => {
    segments?.push({ node, nodeStart: atom ? 0 : index, start, length, atom });
  });

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      append(node.nodeValue ?? '', node, false);
      return;
    }
    if (!(node instanceof Element) || node.matches(SKIPPED)) return;
    /* A diagram's source identifies the same block while it loads, as a
       picture, and with its source disclosure open. An image's alt text
       stands for it while it loads, shows, or shows as alt text with a note,
       and its Zoom control adds no words. A file card reads as its file's
       name, without its buttons, whose words follow the user's language. */
    const atom = node.getAttribute('data-mermaid-source') ?? node.getAttribute('data-image-alt') ?? node.getAttribute('data-project-file');
    const content = () => {
      if (atom !== null) append(atom, node, true);
      else node.childNodes.forEach(walk);
    };
    const lineAttr = node.getAttribute('data-line');
    if (lineAttr === null && !BLOCK_TAGS.has(node.localName)) {
      content();
      return;
    }
    const line = Number(lineAttr);
    writer.block(lineAttr !== null && Number.isInteger(line) && line >= 1 ? line : null, content);
  };

  walk(container);
  return writer.finish();
}

/* The line blockLineAt gives each offset of the text, and the offset one
   past its end. Blocks paint their spans, and the space that opens them,
   widest first, so the innermost block's line wins and the space between
   two blocks belongs to the block after it. Blocks of one width paint
   outermost first: readRenderedText lists a block before the blocks that
   contain it, and the sort keeps the reversed list's order on a tie, so a
   quote's paragraph on the line after its bare `>` still wins. Text outside
   every block takes the next block's line, text after the last block that
   block's line, and a page with no blocks reads as line 1. Painting costs
   the text's length times the nesting depth. lineIndex keeps each page's
   index beside it, so every note resolved on one version paints it once. */
const lineIndexes = new WeakMap<RenderedText, Int32Array>();

function lineIndex(rendered: RenderedText): Int32Array {
  let lines = lineIndexes.get(rendered);
  if (!lines) {
    lines = paintLines(rendered);
    lineIndexes.set(rendered, lines);
  }
  return lines;
}

function paintLines({ text, blocks }: RenderedText): Int32Array {
  const lines = new Int32Array(text.length + 1);
  const widestFirst = [...blocks].reverse().sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const block of widestFirst) {
    if (block.end > block.start) lines.fill(block.line, Math.max(0, block.start - 1), block.end);
  }
  let next = 0;
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    if (lines[at]) next = lines[at];
    else lines[at] = next;
  }
  let previous = 1;
  for (let at = 0; at < lines.length; at += 1) {
    if (lines[at]) previous = lines[at];
    else lines[at] = previous;
  }
  return lines;
}

function clampOffset(rendered: RenderedText, offset: number): number {
  return Math.min(Math.max(0, Math.trunc(offset)), rendered.text.length);
}

/* The line of the innermost (shortest) block holding `offset`. An offset in
   the space between blocks belongs to the block after it. */
export function blockLineAt(rendered: RenderedText, offset: number): number {
  return lineIndex(rendered)[clampOffset(rendered, offset)];
}

function isSurrogatePair(value: string, index: number): boolean {
  if (index < 0 || index + 1 >= value.length) return false;
  const high = value.charCodeAt(index);
  const low = value.charCodeAt(index + 1);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/* The index `count` code points after `from`, or the end of `value`. */
export function codePointsAfter(value: string, from: number, count: number): number {
  let at = from;
  for (let n = 0; n < count && at < value.length; n += 1) at += isSurrogatePair(value, at) ? 2 : 1;
  return at;
}

/* The index `count` code points before `to`, or 0. */
function codePointsBefore(value: string, to: number, count: number): number {
  let at = to;
  for (let n = 0; n < count && at > 0; n += 1) at -= isSurrogatePair(value, at - 2) ? 2 : 1;
  return at;
}

/* An anchor for `range` of the rendered text, within the sidecar's limits.
   A range edge that falls inside a surrogate pair moves out to include the
   whole character, so no field holds half an emoji. */
export function anchorFromRange(rendered: RenderedText, range: TextRange, page: AnchorPage): Anchor {
  const { text } = rendered;
  if (!(Number.isInteger(range.start) && Number.isInteger(range.end)
    && range.start >= 0 && range.start < range.end && range.end <= text.length)) {
    throw new RangeError(`No text in range [${range.start}, ${range.end}) of ${text.length}`);
  }
  const start = isSurrogatePair(text, range.start - 1) ? range.start - 1 : range.start;
  const end = isSurrogatePair(text, range.end - 1) ? range.end + 1 : range.end;
  const long = codePointsAfter(text, start, ANCHOR_QUOTE_MAX) < end;
  return {
    page_id: page.page_id,
    version: page.version,
    block_line: blockLineAt(rendered, start),
    quote: text.slice(start, long ? codePointsAfter(text, start, ANCHOR_QUOTE_PART) : end),
    end_quote: long ? text.slice(codePointsBefore(text, end, ANCHOR_QUOTE_PART), end) : null,
    prefix: text.slice(codePointsBefore(text, start, ANCHOR_CONTEXT_MAX), start),
    suffix: text.slice(end, codePointsAfter(text, end, ANCHOR_CONTEXT_MAX)),
  };
}

/* Every span the anchor's words cover in `text`, in order: each occurrence
   of `quote`, and for a long selection from there to the end of the first
   `endQuote` that starts at or after the quote's end. An occurrence with no
   such `endQuote` is no span, and neither is any later one. The `endQuote`
   found for one occurrence serves every later occurrence that ends at or
   before it, so the search for it runs forward once. */
function quoteSpans(text: string, quote: string, endQuote: string | null): TextRange[] {
  const spans: TextRange[] = [];
  if (!quote) return spans;
  let tail = -1;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const quoteEnd = at + quote.length;
    if (endQuote === null) {
      spans.push({ start: at, end: quoteEnd });
      continue;
    }
    if (tail < quoteEnd) tail = text.indexOf(endQuote, quoteEnd);
    if (tail === -1) break;
    spans.push({ start: at, end: tail + endQuote.length });
  }
  return spans;
}

/* Whether `value` ends at offset `end` of `text`. */
function endsAt(text: string, value: string, end: number): boolean {
  return end >= value.length && text.startsWith(value, end - value.length);
}

/* The code point that ends at `end` in `value`, or '' at its start. */
function codePointEndingAt(value: string, end: number): string {
  return value.slice(codePointsBefore(value, end, 1), end);
}

/* The code point that starts at `start` in `value`, or '' at its end. */
function codePointStartingAt(value: string, start: number): string {
  return value.slice(start, codePointsAfter(value, start, 1));
}

/* A letter or digit of a script that spaces its words. A selection's word
   edges hold only in these scripts; a match inside a CJK run is fine. */
const WORD_LETTER = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]$/u;

function isWordLetter(character: string): boolean {
  return WORD_LETTER.test(character);
}

/* How much of its context a quote-alone match must keep: the last code
   points of the prefix, or the first of the suffix. */
const FALLBACK_CONTEXT = 8;

/* A context field shorter than ANCHOR_CONTEXT_MAX code points was cut by
   the page's edge: a prefix by its start, a suffix by its end. */
function cutByPageEdge(context: string): boolean {
  return [...context].length < ANCHOR_CONTEXT_MAX;
}

/* Finds the anchor on `rendered`, a page version's text.
   - Spans whose text before ends with `prefix` and whose text after starts
     with `suffix` win.
   - With none, a span of the quote (and end_quote) alone is a match when it
     keeps the selection's word edges and some of its context. Where the
     selection started at a word's start (its prefix ends in no letter, and
     its quote starts with one), the text before the span must end in no
     letter; the same holds at the selection's end with its suffix. And the
     text before the span ends with the prefix's last 8 code points, or the
     text after it starts with the suffix's first 8; an anchor with no prefix
     and no suffix needs neither. With `requireContext`, nothing but a span
     that keeps the whole prefix and suffix matches.
   - Among the matches, the one whose block line is nearest `block_line`
     wins, the earliest on a tie: `found` when that line is `block_line`,
     else `moved`.
   - With no match, `changed` when the quote still stands on the page with
     its word edges, or the prefix or the suffix is still on the page, else
     `removed`. A prefix cut short by the page's start counts only at the
     start of the page, and a suffix cut short by its end only at the end. */
export function resolveAnchor(anchor: Anchor, rendered: RenderedText,
  { requireContext = false }: ResolveOptions = {}): Resolution {
  const { text } = rendered;
  const quote = normalizeSpace(anchor.quote);
  const endQuote = anchor.end_quote === null ? null : normalizeSpace(anchor.end_quote);
  const prefix = normalizeSpace(anchor.prefix);
  const suffix = normalizeSpace(anchor.suffix);

  const spans = quoteSpans(text, quote, endQuote);
  const inContext = spans.filter((span) => endsAt(text, prefix, span.start) && text.startsWith(suffix, span.end));

  const quoteEnd = endQuote ?? quote;
  const opensWord = !isWordLetter(codePointEndingAt(prefix, prefix.length)) && isWordLetter(codePointStartingAt(quote, 0));
  const closesWord = isWordLetter(codePointEndingAt(quoteEnd, quoteEnd.length)) && !isWordLetter(codePointStartingAt(suffix, 0));
  const wordSpans = spans.filter((span) => !(opensWord && isWordLetter(codePointEndingAt(text, span.start)))
    && !(closesWord && isWordLetter(codePointStartingAt(text, span.end))));

  const prefixTail = prefix.slice(codePointsBefore(prefix, prefix.length, FALLBACK_CONTEXT));
  const suffixHead = suffix.slice(0, codePointsAfter(suffix, 0, FALLBACK_CONTEXT));
  const keepsSomeContext = (span: TextRange) => (prefix === '' && suffix === '')
    || (prefixTail !== '' && endsAt(text, prefixTail, span.start))
    || (suffixHead !== '' && text.startsWith(suffixHead, span.end));

  const candidates = inContext.length > 0 || requireContext ? inContext : wordSpans.filter(keepsSomeContext);
  if (candidates.length === 0) {
    const prefixKept = prefix !== '' && (cutByPageEdge(anchor.prefix) ? text.startsWith(prefix) : text.includes(prefix));
    const suffixKept = suffix !== '' && (cutByPageEdge(anchor.suffix) ? text.endsWith(suffix) : text.includes(suffix));
    return { outcome: wordSpans.length > 0 || prefixKept || suffixKept ? 'changed' : 'removed' };
  }

  const lines = lineIndex(rendered);
  let best = candidates[0];
  let bestLine = lines[best.start];
  for (const span of candidates) {
    const line = lines[span.start];
    if (Math.abs(line - anchor.block_line) < Math.abs(bestLine - anchor.block_line)) {
      best = span;
      bestLine = line;
    }
  }
  return {
    outcome: bestLine === anchor.block_line ? 'found' : 'moved',
    line: bestLine,
    start: best.start,
    end: best.end,
  };
}
