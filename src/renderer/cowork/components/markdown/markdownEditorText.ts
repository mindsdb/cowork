/* A Markdown file's text as the editor holds it. The editor shows the text
   without a leading byte order mark and joins its lines with the file's own
   line break, so a save writes back the file's bytes except where the user
   typed. */

export type LineSeparator = '\r\n' | '\n' | '\r';

export interface EditorText {
  /* The file's text without its leading U+FEFF, and otherwise as read. */
  text: string;
  /* The file's most common line break, the first of the most common when
     two tie, or a line feed when it has none. */
  separator: LineSeparator;
  /* Whether the file starts with U+FEFF. */
  bom: boolean;
}

const BYTE_ORDER_MARK = '\uFEFF';
/* What ends a line: each CRLF, lone CR and lone LF is one line break, as in
   CodeMirror's default split. Every function here that reads line breaks
   builds on this one pattern. */
const LINE_BREAK = String.raw`\r\n?|\n`;
const LINE_BREAKS = new RegExp(LINE_BREAK, 'g');
const LAST_LINE_BREAK = new RegExp(`(?:${LINE_BREAK})$`);

function asSeparator(found: string): LineSeparator {
  return found === '\r\n' || found === '\r' ? found : '\n';
}

/* Splits a file's text into the editor's text and what a save puts back
   around it. A file that mixes line breaks keeps its most common one as the
   separator, so the fewest stray breaks sit inside lines, and the first of
   two that tie. The others stay inside their lines, so they round-trip too. */
export function splitFileText(raw: string): EditorText {
  const bom = raw.startsWith(BYTE_ORDER_MARK);
  const text = bom ? raw.slice(BYTE_ORDER_MARK.length) : raw;
  const counts = new Map<LineSeparator, number>();
  let separator: LineSeparator | null = null;
  for (const [found] of text.matchAll(LINE_BREAKS)) {
    const kind = asSeparator(found);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    separator ??= kind;
  }
  for (const [kind, count] of counts) {
    if (separator !== null && count > (counts.get(separator) ?? 0)) separator = kind;
  }
  return { text, separator: separator ?? '\n', bom };
}

/* The file's text from the editor's text: the byte order mark when the file
   had one, then the text as given. */
export function joinFileText(t: EditorText): string {
  return (t.bom ? BYTE_ORDER_MARK : '') + t.text;
}

/* Whether any line of the text ends with `separator`: a CRLF counts as one
   break, never as a CR and an LF. */
export function breaksLinesWith(text: string, separator: LineSeparator): boolean {
  for (const [found] of text.matchAll(LINE_BREAKS)) {
    if (asSeparator(found) === separator) return true;
  }
  return false;
}

/* Turns every CRLF, lone CR and lone LF in the text into the separator. */
export function normalizeLineBreaks(text: string, separator: LineSeparator): string {
  return text.replace(LINE_BREAKS, separator);
}

/* The text's lines, each with the line break that ends it, then a last line
   without one when the text does not end with a line break. Joining them
   gives the text back exactly, and they split where CodeMirror's default
   split does, so their line numbers are the editor's and LibraryDiff's. */
export function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (const found of text.matchAll(LINE_BREAKS)) {
    const end = found.index + found[0].length;
    lines.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/* The text without the line break that ends its last line, when it has one. */
export function withoutLastLineBreak(text: string): string {
  return text.replace(LAST_LINE_BREAK, '');
}

/* The text's size in UTF-8 bytes, the unit of LIBRARY_MAX_BODY_BYTES. Pass
   joinFileText's result, so the byte order mark counts. A lone surrogate
   counts as the 3 bytes of U+FFFD, which is what TextEncoder writes for it. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/* Each UTF-16 surrogate without its other half. No file's text holds one,
   and the Library refuses a body that does. The editor's input repair and a
   stored draft's read repair share it, so both agree on which text is
   well-formed. */
export const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/* The text with each lone surrogate replaced by U+FFFD, as
   String.prototype.toWellFormed() does. The renderer's TypeScript lib is
   ES2022, which does not declare that method. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATES, '\uFFFD');
}

/* A front matter block's opening line and closing line, with any trailing
   spaces, tabs or a stray carriage return: a first line of `---`, closed by
   the next line of `---` or `...`. The editor's `frontmatter` option, live
   preview's Properties block and the outline read front matter by these. */
export const FRONTMATTER_OPEN = /^---[ \t\r]*$/;
export const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t\r]*$/;

/* The index of the first line after a closed front matter block that opens
   the text. 0 for text that opens with no such block, or with one that
   never closes. */
export function linesAfterFrontmatter(lines: readonly string[]): number {
  if (lines.length === 0 || !FRONTMATTER_OPEN.test(lines[0])) return 0;
  for (let index = 1; index < lines.length; index += 1) if (FRONTMATTER_CLOSE.test(lines[index])) return index + 1;
  return 0;
}
