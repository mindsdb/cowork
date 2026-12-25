import { syntaxTree } from '@codemirror/language';
import {
  countColumn, EditorSelection, type ChangeSpec, type EditorState, type Line, type SelectionRange, type StateCommand,
  type Transaction, type TransactionSpec,
} from '@codemirror/state';

/* Markdown formatting as edits of the editor's text, for the toolbar, the
   format keys, Enter and Tab in a list, and a pasted address. Each command
   changes only the selected characters, or only the lines the selection
   touches, and builds every line break it adds from state.lineBreak, the
   file's own. So a CRLF file stays CRLF, and a one-word format is a
   one-word diff. A position in the document counts each line break as one,
   whatever the separator. Each command is one transaction, which one undo reverts. A
   read-only editor runs none of them. */

/* The formats the toolbar shows, in its order. */
export const MARKDOWN_FORMATS = [
  'heading', 'bold', 'italic', 'quote', 'code', 'link', 'bulletedList', 'numberedList', 'taskList',
] as const;
export type MarkdownFormat = typeof MARKDOWN_FORMATS[number];

/* A list item's marker, as the line writes it. */
interface ListMarker {
  kind: 'bullet' | 'ordered';
  /* The marker and the spaces after it, as written: "- " or "12. ". */
  raw: string;
  /* The bullet character, or the ordered item's number and delimiter. */
  bullet: string;
  number: number;
  delimiter: string;
  /* The task box and the spaces after it, "[ ] " or "[x] ", or '' when the item has none. */
  task: string;
}

/* A line split into its parts. lead + (marker.raw + marker.task) + body is the line's text. */
interface LineShape {
  /* The indent and any quote marks before the content, such as "  " or "> ". */
  lead: string;
  marker: ListMarker | null;
  body: string;
}

/* Spaces, then any number of quote marks, each followed by optional spaces. */
const LEAD = /^(?:[ \t]*>)*[ \t]*/;
/* A list marker: a bullet, or a number of up to 9 digits with a period or a
   parenthesis, then spaces or the line's end. "---" and "1.5" don't match. */
const LIST_MARKER = /^(?:([-*+])|(\d{1,9})([.)]))(?:[ \t]+|$)/;
const TASK_BOX = /^\[[ xX]\](?:[ \t]+|$)/;
const HEADING_MARK = /^#{1,6}(?:[ \t]+|$)/;
const BLANK = /^[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

function parseLine(text: string): LineShape {
  const lead = LEAD.exec(text)?.[0] ?? '';
  const rest = text.slice(lead.length);
  const found = LIST_MARKER.exec(rest);
  if (!found) return { lead, marker: null, body: rest };
  const raw = found[0];
  const ordered = found[2] !== undefined;
  const task = ordered ? '' : TASK_BOX.exec(rest.slice(raw.length))?.[0] ?? '';
  return {
    lead,
    marker: {
      kind: ordered ? 'ordered' : 'bullet',
      raw,
      bullet: found[1] ?? '',
      number: ordered ? Number(found[2]) : 0,
      delimiter: found[3] ?? '',
      task,
    },
    body: rest.slice(raw.length + task.length),
  };
}

/* The width a nested item's indent needs to sit inside this item: the
   marker and one space, as remark-gfm reads a list, so two columns under
   "- " and three under "1. ". */
function contentWidth(marker: ListMarker): number {
  return marker.raw.trimEnd().length + 1;
}

/* The lines a range touches. A selection that ends at a line's start leaves
   that line out, as a triple click's selection does. */
function touchedLines(state: EditorState, range: SelectionRange): Line[] {
  const first = state.doc.lineAt(range.from);
  let last = state.doc.lineAt(range.to);
  if (!range.empty && last.number > first.number && range.to === last.from) last = state.doc.line(last.number - 1);
  const lines: Line[] = [];
  for (let number = first.number; number <= last.number; number += 1) lines.push(state.doc.line(number));
  return lines;
}

/* A range over [from, to) that keeps the direction of `like`. */
function rangeLike(like: SelectionRange, from: number, to: number): SelectionRange {
  return like.anchor > like.head ? EditorSelection.range(to, from) : EditorSelection.range(from, to);
}

/* Whether `text` is one web address: an http or https URL as the browser's
   URL parser reads it, with no space in it. */
export function isWebAddress(text: string): boolean {
  if (text === '' || /\s/.test(text)) return false;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/* Whether `pos` sits inside a fenced or indented code block, where a line
   that looks like a list item is code. */
function inCodeBlock(state: EditorState, pos: number): boolean {
  const inner = syntaxTree(state).resolveInner(pos, 1);
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
  }
  return false;
}

/* Whether `pos` sits strictly inside code: a fenced or indented code
   block, or an inline code span. */
export function inCodeAt(state: EditorState, pos: number): boolean {
  const inner = syntaxTree(state).resolveInner(pos, 0);
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') return true;
  }
  return false;
}

/* Whether any selection's start or end sits strictly inside code. A paste
   there keeps its plain text, since Markdown marks would read as code. */
export function selectionInCode(state: EditorState): boolean {
  return state.selection.ranges.some(range => inCodeAt(state, range.from) || inCodeAt(state, range.to));
}

/* Whether lines `open` and `close` are the opening and closing fences of
   one fenced code block, read from the syntax tree, so the fences of two
   neighboring blocks never pass for one block's. */
function fencesOneBlock(state: EditorState, open: Line, close: Line): boolean {
  let found = false;
  syntaxTree(state).iterate({
    from: open.from,
    to: open.to,
    enter: node => {
      if (node.name !== 'FencedCode') return !found;
      found ||= state.doc.lineAt(node.from).number === open.number && state.doc.lineAt(node.to).number === close.number;
      return false;
    },
  });
  return found;
}

/* Whether the character at `pos` is a letter or a digit. */
function isWordCharacterAt(state: EditorState, pos: number): boolean {
  return pos >= 0 && /[\p{L}\p{N}]/u.test(state.sliceDoc(pos, pos + 1));
}

function run(state: EditorState, dispatch: (tr: Transaction) => void, spec: TransactionSpec): boolean {
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

/* ---------- Bold, Italic and Code ---------- */

/* Code over more than one line: a fence line above the lines and one below,
   or, when the lines already sit between fences, those fence lines go. */
function toggleFence(state: EditorState, range: SelectionRange): { changes: ChangeSpec[]; range: SelectionRange } {
  const lines = touchedLines(state, range);
  const first = lines[0];
  const last = lines[lines.length - 1];
  const lineBreak = state.lineBreak;
  if (lines.length >= 3 && FENCE.test(first.text) && FENCE.test(last.text) && fencesOneBlock(state, first, last)) {
    /* The selection holds its own fences: remove them with their line breaks. */
    const changes = [{ from: first.from, to: first.to + 1 }, { from: last.from - 1, to: last.to }];
    const set = state.changes(changes);
    return { changes, range: rangeLike(range, set.mapPos(range.from, 1), set.mapPos(range.to, -1)) };
  }
  if (first.number > 1 && last.number < state.doc.lines) {
    const above = state.doc.line(first.number - 1);
    const below = state.doc.line(last.number + 1);
    if (FENCE.test(above.text) && FENCE.test(below.text) && fencesOneBlock(state, above, below)) {
      const changes = [{ from: above.from, to: first.from }, { from: last.to, to: below.to }];
      const set = state.changes(changes);
      return { changes, range: rangeLike(range, set.mapPos(range.from, 1), set.mapPos(range.to, -1)) };
    }
  }
  /* A fence longer than any run of backticks that starts one of the lines. */
  let longest = 2;
  for (const line of lines) longest = Math.max(longest, /^[ \t]*(`*)/.exec(line.text)?.[1].length ?? 0);
  const fence = '`'.repeat(longest + 1);
  const changes = [{ from: first.from, insert: fence + lineBreak }, { from: last.to, insert: lineBreak + fence }];
  const set = state.changes(changes);
  return { changes, range: rangeLike(range, set.mapPos(range.from, 1), set.mapPos(range.to, -1)) };
}

/* Where the marks that a press would take off sit: just inside the selection
   or just outside it. Null when a press adds marks instead. An underscore
   with a letter or digit beyond it is part of a word, as in snake_case, so
   it never counts as a mark. Italic also takes off the stars that others
   write it with. */
function wrapAround(state: EditorState, { from, to }: SelectionRange, mark: string): 'inside' | 'outside' | null {
  const size = mark.length;
  /* Whether marks that end at `open` and start at `close` delimit the text
     between them, rather than sit inside a word. */
  const delimits = (open: number, close: number) =>
    mark !== '_' || !(isWordCharacterAt(state, open - 1) || isWordCharacterAt(state, close));
  const inside = to - from >= 2 * size && state.sliceDoc(from, from + size) === mark && state.sliceDoc(to - size, to) === mark;
  if (inside && delimits(from, to)) return 'inside';
  const outside = state.sliceDoc(from - size, from) === mark && state.sliceDoc(to, to + size) === mark;
  if (outside && delimits(from - size, to + size)) return 'outside';
  return mark === '_' && from < to ? starsAround(state, from, to) : null;
}

/* The same for italics written with a star. Stars side by side are one run:
   two are bold, and one or three hold an italic. An escaped star, and a star
   beside a space as in 2 * 3, mark nothing. */
function starsAround(state: EditorState, from: number, to: number): 'inside' | 'outside' | null {
  const text = state.sliceDoc(from, to);
  const before = state.sliceDoc(state.doc.lineAt(from).from, from);
  const after = state.sliceDoc(to, state.doc.lineAt(to).to);
  const openIn = /^\**/.exec(text)![0].length;
  const closeIn = /\**$/.exec(text)![0].length;
  const openOut = /\**$/.exec(before)![0].length;
  const closeOut = /^\**/.exec(after)![0].length;
  const words = text.slice(openIn, text.length - closeIn);
  if (words === '' || words !== words.trim() || before.charAt(before.length - openOut - 1) === '\\' || words.endsWith('\\')) return null;
  if ((openIn + openOut) % 2 === 0 || (closeIn + closeOut) % 2 === 0) return null;
  if (openIn > 0 && closeIn > 0) return 'inside';
  return openOut > 0 && closeOut > 0 ? 'outside' : null;
}

/* Bold, Italic and Code: wraps the selection in `mark`, and the same press
   unwraps it, whether the marks sit just inside the selection or just
   outside it. The words stay selected. Spaces and line breaks at the
   selection's edges stay outside the marks. With nothing selected, a pair
   of marks goes in with the caret between them, and a second press takes
   the empty pair out again. */
function toggleWrap(mark: string): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const size = mark.length;
    return run(state, dispatch, state.changeByRange(range => {
      const { from, to } = range;
      if (mark === '`' && touchedLines(state, range).length > 1) return toggleFence(state, range);
      const wrap = wrapAround(state, range, mark);
      if (range.empty) {
        if (wrap) {
          return { changes: { from: from - size, to: to + size }, range: EditorSelection.cursor(from - size) };
        }
        return { changes: { from, insert: mark + mark }, range: EditorSelection.cursor(from + size) };
      }
      if (wrap === 'inside') {
        return {
          changes: [{ from, to: from + size }, { from: to - size, to }],
          range: rangeLike(range, from, to - 2 * size),
        };
      }
      if (wrap === 'outside') {
        return {
          changes: [{ from: from - size, to: from }, { from: to, to: to + size }],
          range: rangeLike(range, from - size, to - size),
        };
      }
      /* Joined with "\n", so each line break counts one, as a position does,
         whatever the file's own line break. */
      const text = state.doc.sliceString(from, to);
      const start = from + (text.length - text.trimStart().length);
      const end = to - (text.length - text.trimEnd().length);
      if (start >= end) return { changes: { from: to, insert: mark + mark }, range: EditorSelection.cursor(to + size) };
      return {
        changes: [{ from: start, insert: mark }, { from: end, insert: mark }],
        range: rangeLike(range, start + size, end + size),
      };
    }));
  };
}

export const toggleBold = /*@__PURE__*/ toggleWrap('**');
export const toggleItalic = /*@__PURE__*/ toggleWrap('_');
export const toggleCode = /*@__PURE__*/ toggleWrap('`');

/* ---------- Link ---------- */

const URL_PLACEHOLDER = 'url';

/* Link: the selected words become `[words](url)` with `url` selected, so the
   address is typed over it. A selected web address becomes `[](address)`
   with the caret between the brackets, where the words go. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  return run(state, dispatch, state.changeByRange(range => {
    const text = state.sliceDoc(range.from, range.to);
    if (isWebAddress(text)) {
      return { changes: { from: range.from, to: range.to, insert: `[](${text})` }, range: EditorSelection.cursor(range.from + 1) };
    }
    /* "[", the words and "](": the words span range.to - range.from
       positions, whatever line breaks they hold. */
    const urlStart = range.to + 3;
    return {
      changes: { from: range.from, to: range.to, insert: `[${text}](${URL_PLACEHOLDER})` },
      range: EditorSelection.range(urlStart, urlStart + URL_PLACEHOLDER.length),
    };
  }));
};

/* A paste of one web address over selected words links them:
   `[words](address)`, with the caret after the link. Null when the paste is
   anything else, or when a selection is empty, holds a line break or is
   itself an address, so the paste goes in as it is. */
export function linkSelectionTo(state: EditorState, pasted: string): TransactionSpec | null {
  const address = pasted.trim();
  if (state.readOnly || !isWebAddress(address)) return null;
  for (const range of state.selection.ranges) {
    const text = state.sliceDoc(range.from, range.to);
    if (range.empty || /[\r\n]/.test(text) || isWebAddress(text.trim())) return null;
  }
  return {
    ...state.changeByRange(range => ({
      changes: [{ from: range.from, insert: '[' }, { from: range.to, insert: `](${address})` }],
      range: EditorSelection.cursor(range.to + address.length + 4),
    })),
    scrollIntoView: true,
    userEvent: 'input.paste',
  };
}

/* ---------- Heading, Quote and the lists ---------- */

export type ListFormat = 'bulletedList' | 'numberedList' | 'taskList';
type LineFormat = 'heading' | 'quote' | ListFormat;

/* Whether the line already carries the format's mark. */
function hasLineFormat(shape: LineShape, text: string, format: LineFormat): boolean {
  switch (format) {
    case 'heading': return shape.marker === null && /^## /.test(shape.body);
    case 'quote': return /^[ \t]*>/.test(text);
    case 'bulletedList': return shape.marker?.kind === 'bullet' && shape.marker.task === '';
    case 'numberedList': return shape.marker?.kind === 'ordered';
    case 'taskList': return shape.marker !== null && shape.marker.task !== '';
  }
}

/* The change that removes the format's mark from one line. */
function removeLineFormat(line: Line, shape: LineShape, format: LineFormat): ChangeSpec {
  if (format === 'quote') {
    const found = /^([ \t]*)>[ \t]?/.exec(line.text);
    const indent = found?.[1].length ?? 0;
    return { from: line.from + indent, to: line.from + (found?.[0].length ?? 0) };
  }
  const at = line.from + shape.lead.length;
  if (format === 'heading') return { from: at, to: at + (HEADING_MARK.exec(shape.body)?.[0].length ?? 0) };
  const marker = shape.marker;
  return { from: at, to: at + (marker ? marker.raw.length + marker.task.length : 0) };
}

/* The change that gives one line the format's mark. A list mark replaces
   another list's mark, and a heading mark another heading's or a list's.
   `number` is the line's place among the selection's lines, for a numbered
   list. Null when the line already reads that way, so it stays out of the
   change. */
function addLineFormat(line: Line, shape: LineShape, format: LineFormat, number: number): ChangeSpec | null {
  if (format === 'quote') return { from: line.from, insert: '> ' };
  const at = line.from + shape.lead.length;
  if (format === 'heading') {
    const marker = shape.marker;
    const existing = marker === null ? HEADING_MARK.exec(shape.body)?.[0].length ?? 0 : marker.raw.length + marker.task.length;
    return { from: at, to: at + existing, insert: '## ' };
  }
  const insert = format === 'bulletedList' ? '- ' : format === 'numberedList' ? `${number}. ` : '- [ ] ';
  const marker = shape.marker;
  const existing = marker ? marker.raw + marker.task : '';
  return existing === insert ? null : { from: at, to: at + existing.length, insert };
}

/* Heading, Quote, Bulleted list, Numbered list and Task list: each line the
   selection touches gets the mark at its start, after its indent and quote
   marks, and every line loses it when every line already has it. In a
   selection of several lines, a blank line stays as it is. */
function toggleLineFormat(format: LineFormat): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const done = new Set<number>();
    const changes: ChangeSpec[] = [];
    for (const range of state.selection.ranges) {
      const touched = touchedLines(state, range).filter(line => !done.has(line.number));
      const lines = touched.length > 1 ? touched.filter(line => !BLANK.test(line.text)) : touched;
      for (const line of touched) done.add(line.number);
      const shapes = lines.map(line => parseLine(line.text));
      const remove = lines.length > 0 && lines.every((line, index) => hasLineFormat(shapes[index], line.text, format));
      lines.forEach((line, index) => {
        const change = remove ? removeLineFormat(line, shapes[index], format) : addLineFormat(line, shapes[index], format, index + 1);
        if (change) changes.push(change);
      });
    }
    const set = state.changes(changes);
    return run(state, dispatch, {
      changes: set,
      selection: EditorSelection.create(
        state.selection.ranges.map(range => EditorSelection.range(set.mapPos(range.anchor, 1), set.mapPos(range.head, 1))),
        state.selection.mainIndex,
      ),
    });
  };
}

export const toggleHeading = /*@__PURE__*/ toggleLineFormat('heading');
export const toggleQuote = /*@__PURE__*/ toggleLineFormat('quote');
export const toggleBulletedList = /*@__PURE__*/ toggleLineFormat('bulletedList');
export const toggleNumberedList = /*@__PURE__*/ toggleLineFormat('numberedList');
export const toggleTaskList = /*@__PURE__*/ toggleLineFormat('taskList');

export const FORMAT_COMMANDS: Readonly<Record<MarkdownFormat, StateCommand>> = {
  heading: toggleHeading,
  bold: toggleBold,
  italic: toggleItalic,
  quote: toggleQuote,
  code: toggleCode,
  link: insertLink,
  bulletedList: toggleBulletedList,
  numberedList: toggleNumberedList,
  taskList: toggleTaskList,
};

/* ---------- What the selection holds ---------- */

const WRAP_MARKS = { bold: '**', italic: '_', code: '`' } as const;

/* The lines a range formats: those it touches, less the blank ones among several. */
function formattedLines(state: EditorState, range: SelectionRange): Line[] {
  const touched = touchedLines(state, range);
  return touched.length > 1 ? touched.filter(line => !BLANK.test(line.text)) : touched;
}

/* Whether a press of Bold, Italic, Code or Bulleted list would take the
   format off the whole selection, which the toolbar draws as pressed. A
   selection that is bold only in part reads as not bold, since the press
   adds marks. Link always adds one. */
export function holdsFormat(state: EditorState, format: 'bold' | 'italic' | 'code' | 'bulletedList'): boolean {
  if (format === 'bulletedList') return textStyle(state) === 'bulletedList';
  return state.selection.ranges.every(range =>
    !range.empty && !(format === 'code' && touchedLines(state, range).length > 1)
      && wrapAround(state, range, WRAP_MARKS[format]) !== null);
}

/* The style of the selection's lines, as the toolbar's Text menu names it. */
export const TEXT_STYLES = ['text', 'heading', 'numberedList', 'taskList', 'quote'] as const;
export type TextStyle = typeof TEXT_STYLES[number];

function lineStyle(text: string): TextStyle | 'bulletedList' {
  const shape = parseLine(text);
  if (hasLineFormat(shape, text, 'quote')) return 'quote';
  if (shape.marker) return shape.marker.task !== '' ? 'taskList' : shape.marker.kind === 'ordered' ? 'numberedList' : 'bulletedList';
  return HEADING_MARK.test(shape.body) ? 'heading' : 'text';
}

/* The one style every line of the selection has, or null for a mix. */
export function textStyle(state: EditorState): TextStyle | 'bulletedList' | null {
  const styles = new Set(state.selection.ranges.flatMap(range => formattedLines(state, range).map(line => lineStyle(line.text))));
  return styles.size === 1 ? [...styles][0] : null;
}

/* Text: each line loses its quote marks, its list mark and its heading
   mark, and keeps its indent. */
const clearLineFormats: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const changes = new Map<number, ChangeSpec>();
  for (const line of state.selection.ranges.flatMap(range => formattedLines(state, range))) {
    const { lead, marker, body } = parseLine(line.text);
    const indent = /^[ \t]*/.exec(line.text)?.[0].length ?? 0;
    const marks = lead.length + (marker ? marker.raw.length + marker.task.length : 0);
    const content = marks + (HEADING_MARK.exec(body)?.[0].length ?? 0);
    if (content > indent) changes.set(line.number, { from: line.from + indent, to: line.from + content });
  }
  if (changes.size === 0) return false;
  return run(state, dispatch, { changes: [...changes.values()] });
};

/* Gives the selection's lines one style. A pick of the style they all have
   changes nothing, where the format's own button would take it off. */
export function setTextStyle(style: TextStyle): StateCommand {
  return target => {
    if (textStyle(target.state) === style) return false;
    return (style === 'text' ? clearLineFormats : FORMAT_COMMANDS[style])(target);
  };
}

/* The letter each format key takes with Cmd, or Ctrl off macOS. Factory's
   window key handler leaves these chords to the editor's text. */
export const FORMAT_KEYS: Readonly<Partial<Record<MarkdownFormat, string>>> = {
  bold: 'b', italic: 'i', code: 'e', link: 'k',
};

/* ---------- Enter ---------- */

interface EnterPlan {
  changes: ChangeSpec;
  cursor: number;
}

/* The next item's mark after a line: the same bullet, the next number,
   an empty task box after a task item, checked or not. */
function nextMarker(marker: ListMarker): string {
  if (marker.kind === 'ordered') return `${marker.number + 1}${marker.delimiter} `;
  return marker.task === '' ? `${marker.bullet} ` : `${marker.bullet} [ ] `;
}

/* The mark a new `format` item takes right `side` the list item that starts
   on the line `text`, so both sit in one list: the item's own bullet, or its
   delimiter with the number after it or before it. A list that starts at 1
   keeps its 1 for an item before it. Null when the line starts no item, or
   one in a quote or of the other kind of list. */
export function siblingMark(text: string, side: 'after' | 'before', format: ListFormat): string | null {
  const { lead, marker } = parseLine(text);
  /* A mark with no space after it is text the user is still typing. */
  if (!marker || lead.includes('>') || !/[ \t]$/.test(marker.raw)) return null;
  if ((marker.kind === 'ordered') !== (format === 'numberedList')) return null;
  const previous = side === 'after' ? marker.number : Math.max(marker.number - 1, Math.min(marker.number, 1)) - 1;
  return nextMarker({ ...marker, number: previous, task: format === 'taskList' ? '[ ] ' : '' });
}

/* What Enter does on `range` in a list item or a quote line, or null
   outside one, in a code block, or with the caret inside the item's mark. */
function planEnter(state: EditorState, range: SelectionRange): EnterPlan | null {
  const line = state.doc.lineAt(range.from);
  if (range.to > line.to || inCodeBlock(state, line.from)) return null;
  const parsed = parseLine(line.text);
  /* A mark with no space after it, such as a lone "-" or "2024.", is text
     the user is still typing, not an empty item, so Enter keeps it. */
  const shape: LineShape = parsed.marker && !/[ \t]$/.test(parsed.marker.raw)
    ? { lead: parsed.lead, marker: null, body: parsed.marker.raw + parsed.marker.task + parsed.body }
    : parsed;
  const quoted = shape.lead.includes('>');
  if (!shape.marker && !quoted) return null;
  const markText = shape.marker ? shape.marker.raw + shape.marker.task : '';
  const contentStart = line.from + shape.lead.length + markText.length;
  if (range.from < contentStart) return null;
  /* Enter on an empty item removes its mark, which ends the list. */
  if (BLANK.test(shape.body)) return { changes: { from: line.from, to: line.to }, cursor: line.from };
  const continuation = shape.lead + (shape.marker ? nextMarker(shape.marker) : '');
  let from = range.from;
  let to = range.to;
  /* Enter inside an item moves the rest of the line into the new item, with
     no space left at the end of the first or the start of the second. */
  if (to < line.to) {
    while (from > contentStart && /[ \t]/.test(state.sliceDoc(from - 1, from))) from -= 1;
    while (to < line.to && /[ \t]/.test(state.sliceDoc(to, to + 1))) to += 1;
  }
  const insert = state.lineBreak + continuation;
  return { changes: { from, to, insert }, cursor: from + state.toText(insert).length };
}

/* Enter in a list item or a quote line starts the next item at the same
   indent, and leaves the numbers of the items after it as they are. Every
   caret must sit in one, or Enter falls back to the plain line break. */
export const continueMarkdownBlock: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const plans = state.selection.ranges.map(range => planEnter(state, range));
  if (plans.some(plan => plan === null)) return false;
  let index = 0;
  dispatch(state.update(state.changeByRange(() => {
    const plan = plans[index++] as EnterPlan;
    return { changes: plan.changes, range: EditorSelection.cursor(plan.cursor) };
  }), { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/* ---------- Tab and Shift-Tab ---------- */

interface ListLine {
  line: Line;
  shape: LineShape & { marker: ListMarker };
  /* The indent's width in columns, tabs counted at the editor's tab size. */
  indent: number;
}

/* The touched lines, when every one that isn't blank is a list item with no
   quote mark before it; null otherwise. */
function touchedListLines(state: EditorState): ListLine[] | null {
  const seen = new Set<number>();
  const items: ListLine[] = [];
  for (const range of state.selection.ranges) {
    for (const line of touchedLines(state, range)) {
      if (seen.has(line.number)) continue;
      seen.add(line.number);
      if (BLANK.test(line.text)) continue;
      const item = listLine(state, line);
      if (!item) return null;
      items.push(item);
    }
  }
  return items.length > 0 ? items : null;
}

function listLine(state: EditorState, line: Line): ListLine | null {
  const shape = parseLine(line.text);
  if (!shape.marker || shape.lead.includes('>')) return null;
  return { line, shape: { ...shape, marker: shape.marker }, indent: countColumn(shape.lead, state.tabSize) };
}

/* The nearest item above `item` that `accept` takes. The search looks past
   blank lines, items it doesn't take at the same or a deeper indent, and
   text indented past the item, and stops at any other line. */
function itemAbove(state: EditorState, item: ListLine, accept: (above: ListLine) => boolean): ListLine | null {
  for (let number = item.line.number - 1; number >= 1; number -= 1) {
    const line = state.doc.line(number);
    if (BLANK.test(line.text)) continue;
    const above = listLine(state, line);
    if (above) {
      if (accept(above)) return above;
      if (above.indent >= item.indent) continue;
      return null;
    }
    /* The text of an item above, indented past this item, belongs to that item. */
    if (countColumn(/^[ \t]*/.exec(line.text)?.[0] ?? '', state.tabSize) > item.indent) continue;
    return null;
  }
  return null;
}

/* Rewrites each item's indent as spaces to the width `target` gives it, or
   returns false when no item moves, so the plain Tab or Shift-Tab runs. */
function reindentItems(target: (item: ListLine) => number | null, userEvent: string): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const items = touchedListLines(state);
    if (!items) return false;
    const changes: ChangeSpec[] = [];
    for (const item of items) {
      const width = target(item);
      if (width === null || width === item.indent) continue;
      changes.push({ from: item.line.from, to: item.line.from + item.shape.lead.length, insert: ' '.repeat(width) });
    }
    if (changes.length === 0) return false;
    const set = state.changes(changes);
    dispatch(state.update({ changes: set, selection: state.selection.map(set, 1) }, { userEvent }));
    return true;
  };
}

/* Tab on list items nests each under the item above at its indent,
   indented to that item's text: two spaces under "- ", three under "1. ".
   An item with no item above at its indent stays. */
export const nestListItems: StateCommand = target => reindentItems(item => {
  const sibling = itemAbove(target.state, item, above => above.indent <= item.indent);
  return sibling && sibling.indent === item.indent ? sibling.indent + contentWidth(sibling.shape.marker) : null;
}, 'input.indent')(target);

/* Shift-Tab on nested list items moves each back out to its parent item's indent. */
export const unnestListItems: StateCommand = target => reindentItems(item => {
  if (item.indent === 0) return null;
  const parent = itemAbove(target.state, item, above => above.indent < item.indent);
  return parent ? parent.indent : null;
}, 'delete.dedent')(target);
