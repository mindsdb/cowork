/*
 * Reads a page's rendered text from its file instead of from the reader's
 * DOM, with every word's place in the file. The editor has no reader to
 * read, so a note made there gets its anchor from this text, and a note's
 * passage finds its place in the editor through it. It runs the reader's own
 * Markdown rules (readerPipeline.js) and writes through the same
 * RenderedTextWriter, so its text and blocks equal readRenderedText's for
 * the same version; renderedSource.test.tsx holds the two together on every
 * live preview fixture.
 *
 * Every place is a position in the editor's document, which counts each of
 * the file's own line breaks as one.
 */
import type { Element, ElementContent, Root, RootContent } from 'hast';
import { decodeString } from 'micromark-util-decode-string';
import rehypeKatex from 'rehype-katex';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { VFile } from 'vfile';

import { splitFileText } from '../../components/markdown/markdownEditorText';
import {
  KATEX_OPTIONS, normalizeMathDelimiters, parseProjectFileHref, readerPlugins, remarkHtmlComments, sanitizeSchema,
} from '../../components/markdown/readerPipeline';
// @ts-expect-error utils.js has no declaration file.
import { validateMermaidSource } from '../../components/markdown/utils';
import { BLOCK_TAGS, RenderedTextWriter, type RenderedText, type TextRange } from './anchorResolver';

/* A range of the editor's document. */
export interface SourceRange {
  from: number;
  to: number;
}

/* One word of the rendered text and where the file writes it. */
interface SourceSegment {
  start: number;
  length: number;
  /* What the whole word covers in the file. For a word of a diagram, an
     image, a formula or a file card, that is all of the thing's source. */
  from: number;
  to: number;
  /* Each code unit's own range in the file, or null for a word that only
     its whole source stands for. */
  units: readonly SourceRange[] | null;
}

export interface RenderedSource {
  rendered: RenderedText;
  segments: readonly SourceSegment[];
}

export interface RenderedSourceOptions {
  /* The page's stored attachment, whose `project-file:` link the reader
     draws as a card. */
  attachmentName?: string;
}

/* One character as the file writes it: its value, and the source it spans,
   which is longer than the value for an escape or a character reference. */
interface SourceUnit extends SourceRange {
  value: string;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const REFERENCE = /^&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z0-9]{1,31});/;
const REFERENCE_MAX = 40;
const KATEX_ROOTS = new Set(['katex', 'katex-display', 'katex-error']);
const MATH_CLASSES = new Set(['language-math', 'math-display', 'math-inline']);

function classesOf(node: Element): string[] {
  const value = node.properties.className;
  return Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];
}

type HastParent = Root | Element;
type HastNode = RootContent | ElementContent;

function placeOf(node: HastNode | undefined): SourceRange | null {
  const from = node?.position?.start.offset;
  const to = node?.position?.end.offset;
  return from === undefined || to === undefined ? null : { from, to };
}

/* rehype-katex replaces each formula with markup that has no place in the
   file. The first plugin notes the formulas' places, and the second, after
   KaTeX, gives them to the markup in the same order. */
type FormulaPlaces = WeakMap<Element, SourceRange | null>;

function notesFormulas(found: (SourceRange | null)[]) {
  return (tree: Root) => {
    const walk = (node: HastParent, outer: SourceRange | null) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue;
        const place = placeOf(child) ?? outer;
        if (classesOf(child).some(name => MATH_CLASSES.has(name))) found.push(place);
        else walk(child, place);
      }
    };
    walk(tree, null);
  };
}

function placesFormulas(found: readonly (SourceRange | null)[], places: FormulaPlaces) {
  return (tree: Root) => {
    let index = 0;
    const walk = (node: HastParent) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue;
        if (classesOf(child).some(name => KATEX_ROOTS.has(name))) places.set(child, found[index++] ?? null);
        else walk(child);
      }
    };
    walk(tree);
  };
}

/* The place in `text` of each character of `normalized`, which
   normalizeMathDelimiters made with `keepLines`: it turns a two-character
   delimiter into `$$`, or doubles a lone `$`, and changes nothing else. */
function normalizedPlaces(text: string, normalized: string): Int32Array | null {
  if (text === normalized) return null;
  const places = new Int32Array(normalized.length + 1);
  let at = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    places[index] = at;
    if (text[at] === '\\' && normalized[index] === '$') {
      places[index + 1] = at + 1;
      index += 1;
      at += 2;
    } else if (text[at] === '$' && text[at + 1] !== '$' && text[at - 1] !== '$' && normalized[index + 1] === '$'
      && !(text[at + 1] === '\\' && /[()[\]]/.test(text[at + 2] ?? '') && normalized[index + 2] === '$')) {
      places[index + 1] = at;
      index += 1;
      at += 1;
    } else at += 1;
  }
  places[normalized.length] = at;
  return places;
}

/* The source of [from, to) as units. Prose decodes escapes and references;
   code keeps them, except a table's `\|`, which GFM decodes before either. */
function unitsOf(source: string, { from, to }: SourceRange, prose: boolean, inTable: boolean): SourceUnit[] {
  const units: SourceUnit[] = [];
  for (let at = from; at < to;) {
    const char = source[at];
    const next = source[at + 1];
    if (char === '\r' || char === '\n') {
      const end = char === '\r' && next === '\n' && at + 1 < to ? at + 2 : at + 1;
      units.push({ value: '\n', from: at, to: end });
      at = end;
    } else if (char === '\\' && at + 1 < to && ((inTable && next === '|') || (prose && PUNCTUATION.test(next)))) {
      units.push({ value: next, from: at, to: at + 2 });
      at += 2;
    } else {
      const reference = prose && char === '&' ? REFERENCE.exec(source.slice(at, Math.min(to, at + REFERENCE_MAX)))?.[0] : undefined;
      const decoded = reference === undefined ? undefined : decodeString(reference);
      if (reference !== undefined && decoded !== undefined && decoded !== reference) {
        for (let unit = 0; unit < decoded.length; unit += 1) units.push({ value: decoded[unit], from: at, to: at + reference.length });
        at += reference.length;
      } else {
        units.push({ value: char === '\0' ? '\uFFFD' : char, from: at, to: at + 1 });
        at += 1;
      }
    }
  }
  return units;
}

/* The unit each code unit of `value` came from, or null when some character
   has none. Matches from the end, a line at a time, so what the source has
   and the value doesn't, a line's `> ` or indent, is what is left over at
   the line's start. In a code span, a line's end reads as a space. */
function alignUnits(value: string, units: readonly SourceUnit[], codeSpan: boolean): (SourceUnit | null)[] | null {
  const aligned = new Array<SourceUnit | null>(value.length).fill(null);
  let last = units.length - 1;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    let char = value[index];
    if (char === '\r') {
      if (value[index + 1] === '\n') {
        aligned[index] = aligned[index + 1];
        continue;
      }
      char = '\n';
    }
    if (codeSpan && char === ' ') {
      let start = last;
      while (start >= 0 && /[ \t>]/.test(units[start].value)) start -= 1;
      if (start >= 0 && units[start].value === '\n') {
        aligned[index] = units[start];
        last = start - 1;
        continue;
      }
    }
    if (char !== '\n' && /\s/.test(char)) {
      if (last >= 0 && (units[last].value === char || (char === ' ' && units[last].value === '\n'))) {
        aligned[index] = units[last];
        last -= 1;
      }
      continue;
    }
    while (last >= 0 && units[last].value !== char) {
      if (units[last].value === '\n' && char !== '\n') return null;
      last -= 1;
    }
    if (last < 0) return null;
    aligned[index] = units[last];
    last -= 1;
  }
  return aligned;
}

/* A node's text, without a formula's screen-reader copy. */
function flatText(node: HastNode): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element' || classesOf(node).includes('katex-mathml')) return '';
  return node.children.map(flatText).join('');
}

/* The code between a fenced block's fence lines, or the whole range for an
   indented block. */
function fencedCode(source: string, place: SourceRange): SourceRange {
  let { from, to } = place;
  const open = /^(`{3,}|~{3,})[^\r\n]*(?:\r\n|\r|\n|$)/.exec(source.slice(from, to));
  if (open) {
    const lastBreak = Math.max(source.lastIndexOf('\n', to - 1), source.lastIndexOf('\r', to - 1));
    const lastLine = source.slice(lastBreak + 1, to).replace(/^[ \t>]*/, '').trimEnd();
    const closes = lastLine.length >= open[1].length && [...lastLine].every(char => char === open[1][0]);
    if (closes && lastBreak >= from + open[0].length - 1) to = lastBreak;
    from += open[0].length;
  }
  while (to > from && /\s/.test(source[to - 1])) to -= 1;
  return { from: Math.min(from, to), to };
}

/* The code between a code span's backticks. */
function spanCode(source: string, { from, to }: SourceRange): SourceRange {
  const ticks = /^`+/.exec(source.slice(from, to))?.[0].length ?? 0;
  return { from: from + ticks, to: Math.max(from + ticks, to - ticks) };
}

class SourceReader {
  readonly segments: SourceSegment[] = [];
  readonly writer = new RenderedTextWriter();

  constructor(
    /* The parsed text, which `toDocument` maps to the editor's document. */
    private readonly source: string,
    private readonly toDocument: (offset: number) => number,
    private readonly formulas: FormulaPlaces,
    private readonly attachmentName: string | undefined,
  ) {}

  read(tree: Root) {
    this.children(tree, { from: 0, to: this.source.length }, false);
  }

  /* Writes words that one stretch of source stands for as a whole. */
  private atom(value: string, place: SourceRange) {
    const from = this.toDocument(place.from);
    const to = this.toDocument(place.to);
    this.writer.words(value, (start, _index, length) => this.segments.push({ start, length, from, to, units: null }));
  }

  /* Writes words with each character's own place, or as an atom of `place`
     when a character's place can't be told. */
  private aligned(value: string, units: readonly (SourceUnit | null)[] | null, place: SourceRange) {
    if (!units) {
      this.atom(value, place);
      return;
    }
    this.writer.words(value, (start, index, length) => {
      const own = units.slice(index, index + length)
        .map(unit => ({ from: this.toDocument(unit?.from ?? place.from), to: this.toDocument(unit?.to ?? place.to) }));
      this.segments.push({ start, length, from: own[0].from, to: own[own.length - 1].to, units: own });
    });
  }

  private prose(value: string, place: SourceRange, inTable: boolean) {
    const verbatim = this.source.slice(place.from, place.to) === value;
    this.aligned(value, alignUnits(value, unitsOf(this.source, place, !verbatim, inTable), false), place);
  }

  private code(node: Element, place: SourceRange, fenced: boolean, inTable: boolean) {
    const raw = flatText(node);
    /* The code card draws its source without the space at its end. */
    const value = fenced ? raw.replace(/\s+$/, '') : raw;
    if (fenced && classesOf(node).join(' ') === 'language-mermaid' && validateMermaidSource(raw).source) {
      this.atom(value, place);
      return;
    }
    const inner = fenced ? fencedCode(this.source, place) : spanCode(this.source, place);
    this.aligned(value, alignUnits(value, unitsOf(this.source, inner, false, inTable), !fenced), place);
  }

  /* The source around children a plugin made without a place, such as a
     comment's chips: what lies between their placed neighbors. */
  private gapAround(children: readonly HastNode[], index: number, outer: SourceRange): { first: number; last: number; place: SourceRange } {
    let first = index;
    while (first > 0 && !placeOf(children[first - 1])) first -= 1;
    let last = index;
    while (last + 1 < children.length && !placeOf(children[last + 1])) last += 1;
    let from = placeOf(children[first - 1])?.to ?? outer.from;
    let to = Math.max(from, placeOf(children[last + 1])?.from ?? outer.to);
    while (from < to && /\s/.test(this.source[from])) from += 1;
    while (to > from && /\s/.test(this.source[to - 1])) to -= 1;
    return { first, last, place: { from, to } };
  }

  private children(node: HastParent, outer: SourceRange, inTable: boolean) {
    node.children.forEach((child, index) => {
      if (child.type === 'text') this.text(node.children, child.value, index, outer, inTable);
      else if (child.type === 'element') this.element(node, child, index, outer, inTable);
    });
  }

  private text(siblings: readonly HastNode[], value: string, index: number, outer: SourceRange, inTable: boolean) {
    const place = placeOf(siblings[index]);
    if (place || !value.trim()) {
      this.prose(value, place ?? outer, inTable);
      return;
    }
    /* Text split from one node, such as an item without its key, still reads
       in order in the source its neighbors leave. */
    const gap = this.gapAround(siblings, index, outer);
    const run = siblings.slice(gap.first, gap.last + 1).map(flatText);
    const units = alignUnits(run.join(''), unitsOf(this.source, gap.place, true, inTable), false);
    const offset = run.slice(0, index - gap.first).join('').length;
    this.aligned(value, units && units.slice(offset, offset + value.length), gap.place);
  }

  private element(parent: HastParent, node: Element, index: number, outer: SourceRange, inTable: boolean) {
    const names = classesOf(node);
    if (names.includes('sr-only') || names.includes('katex-mathml')) return;
    const place = placeOf(node) ?? this.gapAround(parent.children, index, outer).place;
    const content = () => this.content(parent, node, place, inTable);
    const line = node.properties.dataLine;
    if (typeof line === 'number') this.writer.block(line, content);
    else if (BLOCK_TAGS.has(node.tagName)) this.writer.block(null, content);
    else content();
  }

  private content(parent: HastParent, node: Element, place: SourceRange, inTable: boolean) {
    const { dataFootnoteRef, dataFootnoteBackref, href, alt } = node.properties;
    const file = node.tagName === 'a' ? parseProjectFileHref(href) : null;
    if (this.formulas.has(node)) this.formula(node, this.formulas.get(node) ?? place);
    else if (node.tagName === 'img') this.atom(typeof alt === 'string' ? alt : '', place);
    else if (node.tagName === 'code') this.code(node, place, parent.type === 'element' && parent.tagName === 'pre', inTable);
    else if (dataFootnoteRef !== undefined || dataFootnoteBackref !== undefined) this.atom(flatText(node), place);
    else if (file && file.name === this.attachmentName) this.atom(file.name, place);
    else this.children(node, place, inTable || node.tagName === 'table');
  }

  /* KaTeX draws a formula in pieces, and each piece's words stand for the
     whole formula. */
  private formula(node: HastNode, place: SourceRange) {
    if (node.type === 'text') this.atom(node.value, place);
    else if (node.type === 'element' && !classesOf(node).includes('katex-mathml')) {
      node.children.forEach(child => this.formula(child, place));
    }
  }
}

/* The editor document's text for a file's text: each of the file's own line
   breaks is one character, as CodeMirror counts it. A document's
   `toString()` reads the same. */
export function documentText(body: string): string {
  const { text, separator } = splitFileText(body);
  return text.replaceAll(separator, '\n');
}

/* Maps an offset of a file's text to the editor's document. */
function documentOffsets(text: string, separator: string): (offset: number) => number {
  if (separator !== '\r\n') return offset => offset;
  const places = new Int32Array(text.length + 1);
  let breaks = 0;
  for (let at = 0; at <= text.length; at += 1) {
    if (at > 0 && text[at - 1] === '\r' && text[at] === '\n') breaks += 1;
    places[at] = at - breaks;
  }
  return offset => places[offset];
}

/* The rendered text of a page's stored file and each word's place in the
   editor's document of it. */
export function readRenderedSource(body: string, { attachmentName }: RenderedSourceOptions = {}): RenderedSource {
  const { text, separator } = splitFileText(body);
  const normalized = normalizeMathDelimiters(text, { keepLines: true });
  const places = normalizedPlaces(text, normalized);
  const toDocument = documentOffsets(text, separator);
  const found: (SourceRange | null)[] = [];
  const formulas: FormulaPlaces = new WeakMap();
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath, { singleDollarTextMath: false })
    .use(remarkHtmlComments)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeSanitize, sanitizeSchema)
    .use(readerPlugins())
    .use(() => notesFormulas(found))
    .use(rehypeKatex, KATEX_OPTIONS)
    .use(() => placesFormulas(found, formulas));
  const file = new VFile({ value: normalized });
  const tree = processor.runSync(processor.parse(file), file);
  const reader = new SourceReader(normalized, offset => toDocument(places ? places[offset] : offset), formulas, attachmentName);
  reader.read(tree);
  return { rendered: reader.writer.finish(), segments: reader.segments };
}

/* The rendered text that a selection of the editor's document covers, or
   null when it covers no word the reader draws, as a selection of only a
   line's marks does. A word the selection cuts is cut there, and a formula,
   an image or a diagram counts whole. The file and the reader can order text
   differently, as for a footnote, which the reader draws at the page's end;
   then the longest run in both orders counts. */
export function sourceToRendered(source: RenderedSource, { from, to }: SourceRange): TextRange | null {
  let best: TextRange | null = null;
  let run: TextRange | null = null;
  const close = () => {
    if (run && (!best || run.end - run.start > best.end - best.start)) best = run;
    run = null;
  };
  for (const segment of source.segments) {
    if (segment.to <= from || segment.from >= to) {
      close();
      continue;
    }
    let low = 0;
    let high = segment.length;
    if (segment.units) {
      while (low < high && segment.units[low].to <= from) low += 1;
      while (high > low && segment.units[high - 1].from >= to) high -= 1;
      if (low >= high) continue;
    }
    run = { start: run ? (run as TextRange).start : segment.start + low, end: segment.start + high };
  }
  close();
  return best;
}

/* What `range` of the rendered text covers in the editor's document, from its
   first word to its last, or null when no word lies in it. */
export function renderedToSource(source: RenderedSource, range: TextRange): SourceRange | null {
  let from = Infinity;
  let to = -1;
  for (const segment of source.segments) {
    if (segment.start + segment.length <= range.start) continue;
    if (segment.start >= range.end) break;
    const low = Math.max(0, range.start - segment.start);
    const high = Math.min(segment.length, range.end - segment.start);
    from = Math.min(from, segment.units ? segment.units[low].from : segment.from);
    to = Math.max(to, segment.units ? segment.units[high - 1].to : segment.to);
  }
  return to < 0 ? null : { from, to };
}
