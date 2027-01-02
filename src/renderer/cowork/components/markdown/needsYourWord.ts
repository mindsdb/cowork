/* The Library reader draws a findings page's "Needs your word" section as
   one amber box: each item without its key (`- [q2] Is 100 runs too slow?`
   reads as "Is 100 runs too slow?") and with a dot, amber while the item
   waits on the user, and the page's own closing line in amber. The page's
   Markdown, and so its line numbers and `#L<n>` addresses, stays as written.
   The section and its items follow the rule the sidecar reads them by, in
   cowork-server's cowork/factory/findings_section.py. */

import type { Element, ElementContent, Root, RootContent } from 'hast';
import type { VFile } from 'vfile';
import { sharedTranslator } from '../../../lib/i18n';

const SECTION_HEADING = '## Needs your word';
/* The line Cowork writes under an item the user answered. */
const ANSWER_PREFIX = '  **Answer (user):**';
/* The line the findings skill closes the section with. A page an agent wrote
   under the skill's older wording holds the second one. */
const CLOSING_LINES: ReadonlySet<string> = new Set([
  'Each of these needs you in the Inbox, and your answer is written back here.',
  'Each of these waits on you in the Inbox, and your answer is written back here.',
]);
const ITEM = /^- \[(q[1-9][0-9]*)\] (.*)$/s;
/* Linear can write a list with another mark when it saves a work item's
   shared findings, so an item there starts with any of the three. */
const SHARED_ITEM = /^[-*+] \[(q[1-9][0-9]*)\] (.*)$/s;
const ITEM_KEY = /^\[q[1-9][0-9]*\] /;
/* An item's key as a link's text, when the page defines `[qN]` as a link reference. */
const KEY_TEXT = /^q[1-9][0-9]*$/;
const LEVEL_1_OR_2_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;
/* A list mark, with the spaces between it and its item's text, read from the
   column `lastIndex` names. */
const LIST_MARK = / {0,3}(?:[-*+]|[0-9]{1,9}[.)])(?: {1,4}(?=[^ ])| (?= )| ?$)/y;
const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';
/* Lines end at CRLF, a lone CR or LF, as micromark and CodeMirror count them. */
const LINE_BREAK = /\r\n|\r|\n/;
const SPACE = 0x20;
const TAB = 0x09;

export interface NeedsYourWordOptions {
  /* The page is its work item's shared findings, a page whose
     `is_findings_document` is true. The sidecar reads its items with the same
     wider rule (sync_page_asks_in_transaction in cowork-server's
     cowork/factory/findings_asks.py). On any other page a `*` or `+` item has
     no ask, so it reads as written. */
  sharedFindings?: boolean;
}

export interface NeedsYourWordSection {
  /* The heading's line, counted from 1. */
  heading: number;
  /* The line of the heading that ends the section, or Infinity at the page's end. */
  end: number;
  /* Every item line, whose key the reader hides: each first of its key, with
     text. A repeated key or an empty item is no item and reads as written. */
  items: Set<number>;
  /* The items that wait on the user: no answer line under them before the next item. */
  open: Set<number>;
}

/* The line with each tab written as the spaces it takes, up to the next column
   that is a multiple of four. */
function expandTabs(line: string): string {
  return line.split('\t').reduce((text, part) => text + ' '.repeat(4 - text.length % 4) + part);
}

/* How many spaces start the line. Each check below walks the line once, so a
   long line of spaces reads in linear time. */
function leadingSpaces(line: string): number {
  let index = 0;
  while (line.charCodeAt(index) === SPACE) index += 1;
  return index;
}

/* Where the line's trailing spaces and tabs start. */
function contentEnd(line: string): number {
  let end = line.length;
  while (end > 0 && (line.charCodeAt(end - 1) === SPACE || line.charCodeAt(end - 1) === TAB)) end -= 1;
  return end;
}

/* Whether the text holds anything but spaces and tabs, as the sidecar's
   `strip(" \t")` reads a line and an item's text. A line that holds nothing
   else is blank in Markdown, and any other whitespace is text. */
function hasText(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code !== SPACE && code !== TAB) return true;
  }
  return false;
}

/* A fence opens at up to three spaces, then three or more backticks followed
   by no backtick on the line, or three or more tildes followed by anything.
   Returns the fence's marker, or null. */
function opensFence(line: string): string | null {
  const indent = leadingSpaces(line);
  const char = line.charCodeAt(indent);
  if (indent > 3 || (char !== 0x60 && char !== 0x7e)) return null;
  let end = indent;
  while (line.charCodeAt(end) === char) end += 1;
  if (end - indent < 3 || (char === 0x60 && line.indexOf('`', end) >= 0)) return null;
  return line.slice(indent, end);
}

/* A fence closes only at a line of the same character, at least as long,
   indented at most three spaces, with nothing after it but spaces and tabs. */
function closesFence(line: string, marker: string): boolean {
  const indent = leadingSpaces(line);
  const end = contentEnd(line);
  if (indent > 3 || end - indent < marker.length) return false;
  const char = marker.charCodeAt(0);
  for (let index = indent; index < end; index += 1) if (line.charCodeAt(index) !== char) return false;
  return true;
}

/* Where an HTML comment that opens the line, after up to three spaces, starts
   looking for its close, or -1 when the line opens none. */
function opensComment(line: string): number {
  const indent = leadingSpaces(line);
  return indent <= 3 && line.startsWith(COMMENT_OPEN, indent) ? indent + COMMENT_OPEN.length : -1;
}

/* What is open where a read of the page has come to, line by line. */
interface Place {
  /* The column where the text of each open list item starts, the outermost
     item first. */
  items: readonly number[];
  /* What closes the open block: the fence's marker, `-->`, or null when no
     block is open. */
  marker: string | null;
}

/* The place below a line, and whether a code fence or a comment holds the line. */
interface ReadLine {
  place: Place;
  hidden: boolean;
}

/* Reads one line that stands at `place`, as the sidecar's `_read_line` does.
   As in Markdown, a fence can open right after a list mark, and one that
   opens in a list item ends with the item, at the first line indented less
   than the item's text. */
function readLine(line: string, place: Place): ReadLine {
  if (place.marker === COMMENT_CLOSE) {
    return { place: line.includes(COMMENT_CLOSE) ? { items: place.items, marker: null } : place, hidden: true };
  }
  if (!hasText(line)) return { place, hidden: place.marker !== null };
  const text = expandTabs(line);
  const indent = leadingSpaces(text);
  let { items, marker } = place;
  if (items.length > 0 && items[items.length - 1] > indent) {
    items = items.filter(column => column <= indent);
    marker = null;
  }
  let column = items.length > 0 ? items[items.length - 1] : 0;
  if (marker !== null) return { place: { items, marker: closesFence(text.slice(column), marker) ? null : marker }, hidden: true };
  const marks: number[] = [];
  LIST_MARK.lastIndex = column;
  while (LIST_MARK.test(text)) {
    column = LIST_MARK.lastIndex;
    marks.push(column);
  }
  if (marks.length > 0) items = [...items, ...marks];
  const fence = opensFence(text.slice(column));
  if (fence !== null) return { place: { items, marker: fence }, hidden: true };
  const commentFrom = opensComment(line);
  if (commentFrom < 0) return { place: { items, marker: null }, hidden: false };
  /* A comment that closes on its own line hides only that line. */
  return { place: { items, marker: line.includes(COMMENT_CLOSE, commentFrom) ? null : COMMENT_CLOSE }, hidden: true };
}

/**
 * The page's first "Needs your word" section, or null when it has none. The
 * section starts at a line that is exactly its heading, outside fenced code
 * and HTML comments, and ends at the next level-1 or level-2 ATX heading.
 * Lines inside fenced code or an HTML comment never count. A fence in a list
 * item ends with the item, and any other fence that never closes runs to the
 * page's end. An HTML comment opens at a line that starts with `<!--` after up
 * to three spaces, outside a fence, and runs to the first `-->` after that
 * `<!--`, or to the page's end. One pass over the lines, so a large page with
 * many unclosed fences or long lines reads in linear time.
 */
export function readNeedsYourWord(markdown: string, { sharedFindings = false }: NeedsYourWordOptions = {}): NeedsYourWordSection | null {
  const itemPattern = sharedFindings ? SHARED_ITEM : ITEM;
  let section: NeedsYourWordSection | null = null;
  let place: Place = { items: [], marker: null };
  const keys = new Set<string>();
  /* The open item an answer line below it would close. */
  let current: number | null = null;
  const lines = markdown.split(LINE_BREAK);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const read = readLine(line, place);
    place = read.place;
    if (read.hidden) continue;
    if (section) {
      if (LEVEL_1_OR_2_HEADING.test(line)) {
        section.end = index + 1;
        break;
      }
      const item = itemPattern.exec(line);
      if (item) {
        current = null;
        if (hasText(item[2]) && !keys.has(item[1])) {
          keys.add(item[1]);
          section.items.add(index + 1);
          section.open.add(index + 1);
          current = index + 1;
        }
      } else if (current !== null && line.startsWith(ANSWER_PREFIX)) {
        section.open.delete(current);
        current = null;
      }
    } else if (line === SECTION_HEADING) {
      section = { heading: index + 1, end: Infinity, items: new Set(), open: new Set() };
    }
  }
  return section;
}

/* The children that start a list item: its own, or its paragraph's when the list is loose. */
function leadingChildren(item: Element): ElementContent[] | null {
  for (const child of item.children) {
    if (child.type === 'text' && !child.value.trim()) continue;
    if (child.type === 'element' && child.tagName === 'p') return child.children;
    return item.children;
  }
  return null;
}

/* Drops an item's `[qN] ` key. The key reads as text, or as a link when the
   page defines `[qN]` as a link reference. */
function dropKey(item: Element) {
  const children = leadingChildren(item);
  const first = children?.find(child => child.type !== 'text' || child.value.trim());
  if (!children || !first) return;
  if (first.type === 'text') {
    if (ITEM_KEY.test(first.value)) first.value = first.value.replace(ITEM_KEY, '');
    return;
  }
  const at = children.indexOf(first);
  const after = children[at + 1];
  if (first.type === 'element' && first.tagName === 'a' && KEY_TEXT.test(textOf(first))
    && after?.type === 'text' && after.value.startsWith(' ')) {
    children.splice(at, 1);
    after.value = after.value.slice(1);
  }
}

function textOf(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  return node.type === 'element' ? node.children.map(textOf).join('') : '';
}

const startLine = (node: RootContent) => (node.type === 'element' ? node.position?.start.line : undefined);

/* rehype plugin for the reader. It runs after rehype-sanitize, which keeps
   each node's source position, and reads the section off the Markdown the
   parser read. The section's blocks move into one box, `data-needs-word-section`;
   each item drops its key, carries `data-needs-word` (`open` or `closed`)
   and ends in visually hidden text that names its state; the closing line carries `data-needs-word-note`. */
export function rehypeNeedsYourWord(options: NeedsYourWordOptions = {}) {
  return (tree: Root, file: VFile) => {
    const markdown = String(file.value ?? '');
    if (!markdown.includes(SECTION_HEADING)) return;
    const section = readNeedsYourWord(markdown, options);
    if (!section) return;
    const t = sharedTranslator('factory');
    const walk = (nodes: (RootContent | ElementContent)[]) => {
      for (const node of nodes) {
        if (node.type !== 'element') continue;
        const start = node.position?.start;
        if (node.tagName === 'li' && start && start.column === 1 && section.items.has(start.line)) {
          dropKey(node);
          const open = section.open.has(start.line);
          node.properties.dataNeedsWord = open ? 'open' : 'closed';
          /* The dot's color says the same to assistive tech. */
          node.children.push({ type: 'element', tagName: 'span', properties: { className: ['sr-only'] },
            children: [{ type: 'text', value: ' ' + t(open ? 'reader.needsWord.open' : 'reader.needsWord.answered') }] });
        } else if (node.tagName === 'p' && start && start.line > section.heading && start.line < section.end
          && CLOSING_LINES.has(textOf(node).trim())) {
          node.properties.dataNeedsWordNote = '';
        }
        walk(node.children);
      }
    };
    walk(tree.children);
    /* The section's heading is a top-level block, so its blocks are the
       top-level ones that start after it and before the section's end. */
    const at = tree.children.findIndex(node => node.type === 'element' && node.tagName === 'h2' && startLine(node) === section.heading);
    if (at < 0) return;
    let from = -1;
    let to = -1;
    for (let index = at + 1; index < tree.children.length; index += 1) {
      const line = startLine(tree.children[index]);
      if (line === undefined) continue;
      if (line >= section.end) break;
      if (from < 0) from = index;
      to = index;
    }
    if (from < 0) return;
    const box: Element = {
      type: 'element', tagName: 'div', properties: { dataNeedsWordSection: '' },
      children: tree.children.slice(from, to + 1).filter((node): node is ElementContent => node.type !== 'doctype'),
    };
    tree.children.splice(from, to - from + 1, box);
  };
}
