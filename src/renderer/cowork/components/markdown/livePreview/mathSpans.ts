import type { EditorState, Text } from '@codemirror/state';

import type { CaretRange } from './caretSpan';

/* Where the Library reader draws math, so live preview hides no mark and no
   escape inside it: a backslash in `\(x\)` or `\{` is part of the formula,
   and `$$a_1 * b_2$$` can parse as emphasis. The reader rewrites `\( … \)`
   and `\[ … \]` to `$$` in place (_normalizeMathDelimiters with keepLines,
   in MarkdownContent.jsx), then remark-math reads `$$` math with single
   dollars turned off. These rules follow that function's; the patterns are
   copies of its private ones, since the module exports none of them.
   Single-dollar math is left out, so `$5` and its neighbors keep their
   marks drawn the usual way. */

/* Fenced code and inline code, which hold no math (MarkdownContent's _MD_CODE_REGION). */
const CODE_REGION = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g;
/* Before a delimiter that starts its line inside a list item or a quote (_LINE_LEAD). */
const LINE_LEAD = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*$/;
/* A quote's continuation line before its text (_QUOTE_LEAD). */
const QUOTE_LEAD = /^[ \t]*(?:>[ \t]*)*$/;
const BLANK_RUN = /^\s*$/;
/* A line's container prefix, then a `$$` fence with no `$` after it, which opens display math. */
const FLOW_OPEN = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*)\$\$[^$]*$/;
/* A line that holds only a `$$` fence after its quote marks or indent, which closes display math. */
const FLOW_CLOSE = /^[ \t]*(?:>[ \t]*)*\$\$[ \t\r]*$/;
/* Inline `$$ … $$` that no backslash escapes and no third dollar extends. */
const TEXT_MATH = /(?<![\\$])\$\$(?!\$)([\s\S]+?)(?<!\$)\$\$(?!\$)/g;
/* A blank line, which ends a paragraph and so any inline math in it. */
const PARAGRAPH_BREAK = /\n[ \t>]*\n/;

/* `text` with every character in `regions` replaced by NUL, keeping line
   breaks, so offsets stay the text's own. NUL holds no delimiter. */
function blank(text: string, regions: readonly CaretRange[]): string {
  if (regions.length === 0) return text;
  const chars = text.split('');
  for (const { from, to } of regions) {
    for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = '\u0000';
  }
  return chars.join('');
}

function matchRanges(text: string, pattern: RegExp): CaretRange[] {
  return Array.from(text.matchAll(pattern), match => ({ from: match.index, to: match.index + match[0].length }));
}

/* Whether the reader swaps a `\[ … \]` or `\( … \)` pair at `offset` for `$$`
   (MarkdownContent's _swapInPlace): a one-line display pair only when it
   fills its line, and a pair over several lines when both delimiters stand
   on their own lines, or, for `\(`, when neither starts one. */
function swapsInPlace(match: string, body: string, offset: number, whole: string, display: boolean): boolean {
  const before = whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset);
  const after = whole.slice(offset + match.length).split('\n', 1)[0];
  if (!body.includes('\n')) return !display || (LINE_LEAD.test(before) && BLANK_RUN.test(after));
  const first = body.slice(0, body.indexOf('\n'));
  const last = body.slice(body.lastIndexOf('\n') + 1);
  const ownLines = LINE_LEAD.test(before) && BLANK_RUN.test(first) && QUOTE_LEAD.test(last) && BLANK_RUN.test(after);
  const inLine = !display && !LINE_LEAD.test(before) && !QUOTE_LEAD.test(last);
  return ownLines || inLine;
}

/* `text` with each backslash pair the reader converts written as `$$ … $$`,
   which keeps every offset, since `\[`, `\]`, `\(` and `\)` are two
   characters each, as `$$` is. */
function convertPairs(text: string, pattern: RegExp, display: boolean): string {
  return text.replace(pattern, (match: string, body: string, offset: number, whole: string) =>
    swapsInPlace(match, body, offset, whole, display) ? `$$${body}$$` : match);
}

/* Display math: from a line that opens a `$$` fence to the line that closes
   it, or to the end of the text when none does, as remark-math reads an
   unclosed fence. */
function flowRanges(text: string): CaretRange[] {
  const ranges: CaretRange[] = [];
  const lines = text.split('\n');
  let offset = 0;
  let open: number | null = null;
  for (const line of lines) {
    const end = offset + line.length;
    if (open === null) {
      const fence = FLOW_OPEN.exec(line);
      if (fence) open = offset + fence[1].length;
    } else if (FLOW_CLOSE.test(line)) {
      ranges.push({ from: open, to: end });
      open = null;
    }
    offset = end + 1;
  }
  if (open !== null) ranges.push({ from: open, to: text.length });
  return ranges;
}

function findMath(text: string): readonly CaretRange[] {
  if (!text.includes('$') && !text.includes('\\(') && !text.includes('\\[')) return [];
  const code = matchRanges(text, CODE_REGION);
  const converted = convertPairs(convertPairs(blank(text, code), /\\\[([\s\S]+?)\\\]/g, true), /\\\(([\s\S]+?)\\\)/g, false);
  const flow = flowRanges(converted);
  const inline = matchRanges(blank(converted, flow), TEXT_MATH)
    .filter(range => !PARAGRAPH_BREAK.test(converted.slice(range.from, range.to)));
  return [...flow, ...inline].sort((a, b) => a.from - b.from);
}

/* One scan per text: a caret move keeps the same Text, and the next edit makes a new one. */
const mathByText = /*@__PURE__*/ new WeakMap<Text, readonly CaretRange[]>();

/* The math spans that meet [from, to], in text order. */
export function mathRanges(state: EditorState, from: number, to: number): readonly CaretRange[] {
  let all = mathByText.get(state.doc);
  if (!all) {
    /* Joined with "\n", one character per line break, so a string offset is
       a document position in a CRLF file too. */
    all = findMath(state.doc.sliceString(0, state.doc.length, '\n'));
    mathByText.set(state.doc, all);
  }
  return all.filter(range => range.from <= to && range.to >= from);
}
