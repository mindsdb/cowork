import GithubSlugger from 'github-slugger';
import type { ReadingBand } from '../../components/markdown/MarkdownEditor';
import { frontmatterExtent, type LineSeparator } from '../../components/markdown/markdownEditorText';

/* A heading of a page's Markdown, as the outline lists it. */
export interface MarkdownHeading {
  /* Its line, counted from 1 on the page's own line break, as the editor counts lines. */
  line: number;
  /* 1 for `#`, 2 for `##` and 3 for `###`. */
  level: number;
  /* Its words without their inline marks, or '' for a heading with none. */
  label: string;
}

/* Match the reader's prefixed ids, including repeated headings. An exact
   match later in the page takes precedence over a Markdown fallback. */
export function headingLine(headings: readonly MarkdownHeading[], heading: string, fallbackHeading?: string): number | undefined {
  const slugger = new GithubSlugger();
  let fallback: number | undefined;
  for (const { label, line } of headings) {
    const id = 'doc-' + slugger.slug(label);
    if (id === heading) return line;
    if (id === fallbackHeading) fallback = line;
  }
  return fallback;
}

const SPACE = 0x20;
const TAB = 0x09;
const HASH = 0x23;
const BACKTICK = 0x60;
const TILDE = 0x7e;
const EQUALS = 0x3d;
const DASH = 0x2d;
/* The deepest level the outline lists, as Read's lists h1 to h3. */
const DEEPEST_LISTED = 3;
/* Seven or more `#` start a paragraph, not a heading. */
const DEEPEST_ATX = 6;
/* How much of a heading's words its label reads. The outline's column shows
   a sentence or two, and the editor reads every heading at each keystroke,
   so a long line never costs more than this. */
const LABEL_SOURCE_LIMIT = 300;
/* Code spans and backslash escapes, whose characters a label keeps as written. */
const CODE_OR_ESCAPE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|\\([!-/:-@[-`{-~])/g;
/* Stands in for a kept piece, by its index, while the marks around it go,
   between two noncharacters, which Unicode keeps for a program's own use. */
const keptPiece = (index: number) => `﷐${index}﷑`;
const KEPT_PIECES = /﷐(\d+)﷑/g;
/* An inline image, `![alt](src)`, or link, `[text](url)`: each reads as its words. */
const IMAGE_OR_LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
/* Emphasis and strong emphasis: a run of one to three `*` or `_` before a
   character that isn't a space, closed by the same run after one. `_` opens
   and closes only at a word's edge, so snake_case keeps its underscores. */
const EMPHASIS = /(\*{1,3})(?=[^\s*])(.*?[^\s*])\1|(?<![\p{L}\p{N}])(_{1,3})(?=[^\s_])(.*?[^\s_])\3(?![\p{L}\p{N}])/gu;

function isSpaceOrTab(code: number): boolean {
  return code === SPACE || code === TAB;
}

/* How many spaces start the line. */
function leadingSpaces(line: string): number {
  let index = 0;
  while (line.charCodeAt(index) === SPACE) index += 1;
  return index;
}

/* Where the line's trailing spaces and tabs start. */
function contentEnd(line: string): number {
  let end = line.length;
  while (end > 0 && isSpaceOrTab(line.charCodeAt(end - 1))) end -= 1;
  return end;
}

/* The fence a line opens: up to three spaces, then three or more backticks
   with no backtick after them on the line, or three or more tildes followed
   by anything. Returns the fence's run, or null. */
function opensFence(line: string): string | null {
  const indent = leadingSpaces(line);
  const char = line.charCodeAt(indent);
  if (indent > 3 || (char !== BACKTICK && char !== TILDE)) return null;
  let end = indent;
  while (line.charCodeAt(end) === char) end += 1;
  if (end - indent < 3 || (char === BACKTICK && line.indexOf('`', end) >= 0)) return null;
  return line.slice(indent, end);
}

/* Whether the line closes a fence: up to three spaces, then a run of the
   fence's character at least as long as the fence, then only spaces and tabs. */
function closesFence(line: string, fence: string): boolean {
  const indent = leadingSpaces(line);
  const end = contentEnd(line);
  if (indent > 3 || end - indent < fence.length) return false;
  const char = fence.charCodeAt(0);
  for (let index = indent; index < end; index += 1) if (line.charCodeAt(index) !== char) return false;
  return true;
}

/* A setext heading's underline: up to three spaces, then a run of `=`, which
   makes level 1, or of `-`, which makes level 2, and nothing after it but
   spaces and tabs. Returns 0 for any other line. */
function setextLevel(line: string): number {
  const indent = leadingSpaces(line);
  const end = contentEnd(line);
  const char = line.charCodeAt(indent);
  if (indent > 3 || end === indent || (char !== EQUALS && char !== DASH)) return 0;
  for (let index = indent; index < end; index += 1) if (line.charCodeAt(index) !== char) return 0;
  return char === EQUALS ? 1 : 2;
}

/* How the editor draws the page, which decides which lines can be headings. */
export interface HeadingOptions {
  /* The editor reads a front matter block that opens the text as YAML, as
     MarkdownEditor's `frontmatter` option does. */
  frontmatter?: boolean;
  /* A reader hides block comments, including headings in examples inside them. */
  ignoreComments?: boolean;
}

/* A thematic break: up to three spaces, then three or more `*`, `-` or `_`,
   with spaces or tabs between them. */
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/* A block quote's `>`, or a list item's marker, `-`, `+` or `*`, or one to
   nine digits and `.` or `)`, then a space, a tab or the line's end. */
const QUOTE_OR_ITEM = /^ {0,3}(?:>|(?:[-+*]|(\d{1,9})[.)])(?:[ \t]|$))/;

/* Whether the line opens a block quote or a list item. Right after a
   paragraph's line, a list item opens only when it holds words and, if it
   is numbered, it starts at 1; otherwise the line goes on the paragraph. */
function opensQuoteOrItem(line: string, afterParagraph: boolean): boolean {
  const match = QUOTE_OR_ITEM.exec(line);
  if (!match) return false;
  if (!afterParagraph || match[0].trimStart() === '>') return true;
  return /\S/.test(line.slice(match[0].length)) && (match[1] === undefined || Number(match[1]) === 1);
}

/* How many columns the line's leading spaces and tabs take, with a tab
   running to the next multiple of four. Four or more start indented code. */
function indentWidth(line: string): number {
  let width = 0;
  for (let index = 0; index < line.length; index += 1) {
    const code = line.charCodeAt(index);
    if (code === SPACE) width += 1;
    else if (code === TAB) width += 4 - (width % 4);
    else break;
  }
  return width;
}

/* An ATX heading's level and words, or null for any other line: up to three
   spaces, one to six `#`, then a space, a tab or the line's end. The words
   leave out the spaces and tabs around them, and a closing run of `#` that a
   space or a tab comes before. A line indented four spaces or more is
   indented code, never a heading. */
function atxHeading(line: string): { level: number; words: string } | null {
  const indent = leadingSpaces(line);
  if (indent > 3) return null;
  let start = indent;
  while (line.charCodeAt(start) === HASH) start += 1;
  const level = start - indent;
  if (level === 0 || level > DEEPEST_ATX) return null;
  if (start < line.length && !isSpaceOrTab(line.charCodeAt(start))) return null;
  let end = contentEnd(line);
  let closing = end;
  while (closing > start && line.charCodeAt(closing - 1) === HASH) closing -= 1;
  if (closing < end && (closing === start || isSpaceOrTab(line.charCodeAt(closing - 1)))) end = closing;
  return { level, words: start < end ? line.slice(start, end) : '' };
}

/* A code span's words: one space comes off each end when both ends hold one
   and the span holds more than spaces, as CommonMark reads it. */
function codeWords(code: string): string {
  return code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code) ? code.slice(1, -1) : code;
}

/* A heading's words as its outline entry reads them: with no emphasis or
   strong marks, code spans without their backticks, and links and images as
   their words, as the reader draws them. Marks inside a code span and
   escaped characters stay as written. A label reads the heading's first
   LABEL_SOURCE_LIMIT characters at most. */
function headingLabel(words: string): string {
  let source = words.length > LABEL_SOURCE_LIMIT ? words.slice(0, LABEL_SOURCE_LIMIT) : words;
  /* A cut through an emoji leaves half of it, which goes. */
  if (/[\uD800-\uDBFF]$/.test(source)) source = source.slice(0, -1);
  const kept: string[] = [];
  let label = source.replace(CODE_OR_ESCAPE, (_match, _ticks: string, code?: string, escaped?: string) => {
    kept.push(code !== undefined ? codeWords(code) : escaped ?? '');
    return keptPiece(kept.length - 1);
  });
  label = label.replace(IMAGE_OR_LINK, '$1');
  /* Each pass takes off one layer, so `**a *b* c**` takes two. */
  for (let before = ''; before !== label;) {
    before = label;
    label = label.replace(EMPHASIS, (_match, _stars, starred?: string, _lines?: string, lined?: string) => starred ?? lined ?? '');
  }
  return label.replace(KEPT_PIECES, (piece, index: string) => kept[Number(index)] ?? piece).trim();
}

/*
 * The page's headings that the outline lists, in the page's order, each with
 * its line counted on the page's own line break, as the editor counts them:
 * each ATX heading of level 1 to 3, `#` to `###`, and each setext heading, a
 * paragraph underlined with a run of `=` (level 1) or `-` (level 2). A setext
 * heading's line is its first, and its label joins its lines with a line
 * break, as Read's does. A `---` under a blank line, a list item or a quote
 * is a rule, and a `===` there goes on the list item or the quote, so
 * neither makes a heading. A carriage return that ends a line, as a CRLF
 * line in a file that breaks lines with line feeds keeps, isn't part of the
 * line. Lines inside fenced code, from a fence of three or more backticks or
 * tildes to a fence of the same character at least as long, or to the
 * page's end, are never headings, and neither is indented code. With
 * `frontmatter`, the lines the editor's parser reads as front matter
 * (frontmatterExtent) are never headings either: a closed YAML block's
 * closing `---` would otherwise underline the lines above it as a heading.
 * The lines after a block that doesn't close, or that holds a line that
 * isn't YAML, are left to the rules above. One pass over the lines.
 */
export function markdownHeadings(text: string, separator: LineSeparator, options: HeadingOptions = {}): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  let fence: string | null = null;
  let comment = false;
  /* The paragraph the lines so far make: its first line and its lines' words. */
  let paragraph: { line: number; words: string[] } | null = null;
  /* A list item's or a quote's lines run on until a blank line, so a line
     after them starts no paragraph. */
  let inItemOrQuote = false;
  const lines = text.split(separator);
  for (let index = options.frontmatter ? frontmatterExtent(lines).lines : 0; index < lines.length; index += 1) {
    const line = lines[index].endsWith('\r') ? lines[index].slice(0, -1) : lines[index];
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (options.ignoreComments && (comment || /^ {0,3}<!--/.test(line))) {
      comment = !line.includes('-->');
      paragraph = null;
      inItemOrQuote = false;
      continue;
    }
    if (contentEnd(line) === 0) {
      paragraph = null;
      inItemOrQuote = false;
      continue;
    }
    const underline = paragraph ? setextLevel(line) : 0;
    if (paragraph && underline > 0) {
      headings.push({ line: paragraph.line, level: underline, label: headingLabel(paragraph.words.join('\n')) });
      paragraph = null;
      continue;
    }
    fence = opensFence(line);
    const heading = fence === null ? atxHeading(line) : null;
    if (fence !== null || heading || THEMATIC_BREAK.test(line)) {
      paragraph = null;
      inItemOrQuote = false;
      if (heading && heading.level <= DEEPEST_LISTED) {
        headings.push({ line: index + 1, level: heading.level, label: headingLabel(heading.words) });
      }
      continue;
    }
    if (opensQuoteOrItem(line, paragraph !== null)) {
      paragraph = null;
      inItemOrQuote = true;
    } else if (paragraph) paragraph.words.push(line.trim());
    else if (!inItemOrQuote && indentWidth(line) < 4) paragraph = { line: index + 1, words: [line.trim()] };
  }
  return headings;
}

/* Whether two lists hold the same headings, on the same lines. */
export function sameHeadings(one: readonly MarkdownHeading[], other: readonly MarkdownHeading[]): boolean {
  return one.length === other.length && one.every((heading, index) => heading.line === other[index].line
    && heading.level === other[index].level && heading.label === other[index].label);
}

/* The heading the reader is in, by the rule Read's outline follows
   (useReaderContents' activeHeading): the first heading in the reading band,
   else the last heading above the band, else, while the band sits above
   every heading, the first heading. Null for a page with no heading. */
export function currentHeading(headings: readonly MarkdownHeading[], band: ReadingBand): MarkdownHeading | null {
  let above: MarkdownHeading | null = null;
  for (const heading of headings) {
    if (heading.line >= band.top) return heading.line <= band.end || above === null ? heading : above;
    above = heading;
  }
  return above;
}
