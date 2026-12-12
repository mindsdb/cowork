import { normalizeLineBreaks, type LineSeparator } from './markdownEditorText';

/* Markdown from the HTML a paste carries, such as a web page's, a Google
   Doc's or an email's. The editor's paste handler calls it with the
   clipboard's text/html and pastes the plain text instead when it returns
   null.

   The HTML is parsed into a document that never joins the page: no node
   from it is inserted anywhere, no live element's innerHTML is set, and no
   Image is created, so no script runs and no image loads. Scripts, styles,
   embedded media, images (alt text included) and form controls are dropped
   with their contents. A link keeps its address only for http:, https: and
   mailto:; any other link keeps its text alone.

   The conversion runs in two passes. The first walks the document into
   blocks (paragraphs, headings, lists, quotes, code, tables, rules), each
   paragraph holding text runs with their formatting. The second writes the
   blocks as Markdown, merging runs that share formatting, so a bold word
   that Google Docs splits across spans writes one pair of marks. */

interface InlineFormat {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
}

interface TextRun {
  kind: 'text';
  text: string;
  format: InlineFormat;
  /* The link's address, already checked and encoded, or null outside a link. */
  href: string | null;
}

interface LineBreak {
  kind: 'break';
}

type InlineItem = TextRun | LineBreak;

interface ParagraphBlock {
  kind: 'paragraph';
  inline: InlineItem[];
}

interface HeadingBlock {
  kind: 'heading';
  level: number;
  inline: InlineItem[];
}

interface CodeBlock {
  kind: 'code';
  language: string;
  /* The code with line feeds between its lines and none at its end. */
  text: string;
}

interface ListItem {
  /* A task item's box: true when ticked, false when empty, null for a plain item. */
  checked: boolean | null;
  blocks: Block[];
}

interface ListBlock {
  kind: 'list';
  ordered: boolean;
  start: number;
  items: ListItem[];
}

interface QuoteBlock {
  kind: 'quote';
  blocks: Block[];
}

interface TableBlock {
  kind: 'table';
  /* Each row's cells; the first row is the header. */
  rows: InlineItem[][][];
}

interface RuleBlock {
  kind: 'rule';
}

type Block = ParagraphBlock | HeadingBlock | CodeBlock | ListBlock | QuoteBlock | TableBlock | RuleBlock;

/* The list item whose task box a checkbox at the item's start sets. */
interface TaskSlot {
  checked: boolean | null;
}

interface WalkContext {
  format: InlineFormat;
  href: string | null;
  task: TaskSlot | null;
}

/* One open level while Google Docs' flat lists are nested. */
interface LevelFrame {
  level: number;
  list: ListBlock;
}

type Emphasis = 'strike' | 'bold' | 'italic';

/* What one line of inline Markdown is written from. Text holds the text as
   it reads, escaped only when written; a delimiter opens or closes its mark. */
type Token =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'delimiter'; mark: Emphasis }
  | { kind: 'linkStart' }
  | { kind: 'linkEnd'; href: string };

const PLAIN: InlineFormat = { bold: false, italic: false, strike: false, code: false };
const LINE_BREAK: LineBreak = { kind: 'break' };
const ROOT_CONTEXT: WalkContext = { format: PLAIN, href: null, task: null };

/* Elements dropped with everything inside them. A checkbox input at a list
   item's start is read as the item's task box before this list applies. */
const DROPPED_TAGS = new Set([
  'script', 'style', 'template', 'noscript', 'head', 'title', 'meta', 'link', 'base', 'iframe', 'frame',
  'frameset', 'object', 'embed', 'applet', 'param', 'img', 'picture', 'svg', 'math', 'video', 'audio',
  'canvas', 'source', 'track', 'map', 'area', 'button', 'select', 'option', 'optgroup', 'datalist',
  'textarea', 'input',
]);

/* Elements that start and end a paragraph. Their children join the
   surrounding blocks, so nested divs give consecutive paragraphs. */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'body', 'caption', 'center', 'dd', 'details', 'dialog', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header', 'hgroup', 'legend', 'li', 'main', 'nav',
  'p', 'section', 'summary', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
]);

const HEADING_LEVELS = new Map([['h1', 1], ['h2', 2], ['h3', 3], ['h4', 4], ['h5', 5], ['h6', 6]]);
const STRIKE_TAGS = new Set(['s', 'del', 'strike']);
const CODE_TAGS = new Set(['code', 'kbd', 'samp']);
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
/* Marks open in this order, so the outermost is the one that changes least. */
const EMPHASES: readonly Emphasis[] = ['strike', 'bold', 'italic'];
const DELIMITERS: Record<Emphasis, string> = { strike: '~~', bold: '**', italic: '_' };

/* Collapsible HTML whitespace: space, tab, line feed, carriage return and form feed. */
const HTML_WHITESPACE = /[ \t\n\r\f]+/g;
/* Characters that would read as Markdown anywhere in a line. */
const INLINE_SPECIALS = /[\\*_`~[\]<]/g;
/* An ampersand that would start a character reference, such as &amp; or &#38;. */
const ENTITY_START = /&(?=#?[\p{L}\p{N}]+;)/gu;
/* An emoji's :shortcode:, and an alt that is only emoji: emoji characters
   and their joiners and modifiers, with at least one pictograph or flag
   letter, so digits alone never pass. */
const EMOJI_SHORTCODE = /^:[\w+-]+:$/;
const EMOJI_ONLY = /^(?=.*[\p{Extended_Pictographic}\p{Regional_Indicator}])[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u;
/* A line start that would read as a heading, quote, list item, setext
   underline, thematic break or tilde fence. */
const BLOCK_START = /^(?:#|>|~~~|[-+=](?=[ \t]|$)|[-=][-= \t]*$)/;
const ORDERED_MARKER = /^(\d{1,9})([.)])(?=[ \t]|$)/;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/* Collects one container's blocks. Text and line breaks gather into an open
   paragraph, which a block element closes. A paragraph without visible text
   is dropped, along with its line breaks. */
class BlockBuilder {
  readonly blocks: Block[] = [];
  private inline: InlineItem[] = [];

  addText(text: string, ctx: WalkContext): void {
    if (text !== '') this.inline.push({ kind: 'text', text, format: ctx.format, href: ctx.href });
  }

  addBreak(): void {
    this.inline.push(LINE_BREAK);
  }

  addBlocks(blocks: Block[]): void {
    this.flush();
    this.blocks.push(...blocks);
  }

  flush(): void {
    if (hasText(this.inline)) this.blocks.push({ kind: 'paragraph', inline: this.inline });
    this.inline = [];
  }

  /* Whether nothing visible has been collected yet. */
  isEmpty(): boolean {
    return this.blocks.length === 0 && !hasText(this.inline);
  }

  finish(): Block[] {
    this.flush();
    return this.blocks;
  }
}

/* Markdown for the HTML, its lines joined with `separator`, with no blank
   line at either end and no line break after the last line. Null when the
   HTML holds no formatting Markdown keeps (no heading, emphasis, code, link,
   list, quote, table or rule), so plain text pastes as the clipboard's own
   plain text, and null when nothing is left to paste. */
export function htmlToMarkdown(html: string, separator: LineSeparator): string | null {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const blocks = collectChildren(parsed.documentElement, ROOT_CONTEXT);
  if (!blocks.some(isFormatted)) return null;
  const markdown = renderBlocks(blocks).join(separator);
  return markdown.trim() === '' ? null : markdown;
}

/* ---- Reading the document into blocks ---- */

function collectChildren(parent: Node, ctx: WalkContext): Block[] {
  const out = new BlockBuilder();
  walkChildren(parent, ctx, out);
  return out.finish();
}

/* Walks a node's children in order. Google Docs writes a nested list as
   sibling ul and ol elements whose items carry aria-level, so consecutive
   lists of that kind are read together as one nested list. */
function walkChildren(parent: Node, ctx: WalkContext, out: BlockBuilder): void {
  const children = Array.from(parent.childNodes);
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (!isLeveledList(child)) {
      walkNode(child, ctx, out);
      continue;
    }
    const group: Element[] = [];
    let next = index;
    for (; next < children.length; next += 1) {
      const sibling = children[next];
      if (isLeveledList(sibling)) group.push(sibling);
      else if (!isBlankText(sibling)) break;
    }
    out.addBlocks(leveledLists(group, ctx));
    index = next - 1;
  }
}

function walkNode(node: Node, ctx: WalkContext, out: BlockBuilder): void {
  if (node.nodeType === Node.TEXT_NODE) {
    out.addText(collapseWhitespace(node.nodeValue ?? ''), ctx);
    return;
  }
  /* Comments, such as Word's StartFragment marker, and every other kind of
     node carry no text. */
  if (!(node instanceof Element)) return;
  const tag = tagOf(node);
  if (tag === 'input') {
    readTaskBox(node, ctx, out);
    return;
  }
  if (tag === 'img') {
    out.addText(emojiText(node), ctx);
    return;
  }
  if (DROPPED_TAGS.has(tag)) return;
  if (tag === 'br') {
    out.addBreak();
    return;
  }
  const inner = contextFor(node, ctx);
  const blocks = specialBlocks(node, tag, inner);
  if (blocks !== null) {
    out.addBlocks(blocks);
    return;
  }
  if (BLOCK_TAGS.has(tag)) {
    out.flush();
    walkChildren(node, inner, out);
    out.flush();
    return;
  }
  /* Inline elements, and unknown ones such as Word's o:p, keep their text. */
  walkChildren(node, inner, out);
}

/* The blocks an element that Markdown writes its own way turns into, or
   null for any other element. */
function specialBlocks(element: Element, tag: string, ctx: WalkContext): Block[] | null {
  const level = HEADING_LEVELS.get(tag);
  if (level !== undefined) {
    /* A heading is bold already, so its runs drop their bold marks. */
    const inline = flattenBlocks(collectChildren(element, { ...ctx, task: null })).map((item) =>
      item.kind === 'text' ? { ...item, format: { ...item.format, bold: false } } : item,
    );
    return hasText(inline) ? [{ kind: 'heading', level, inline }] : [];
  }
  switch (tag) {
    case 'hr':
      return [{ kind: 'rule' }];
    case 'pre': {
      const text = codeText(element);
      return text.trim() === '' ? [] : [{ kind: 'code', language: codeLanguage(element), text }];
    }
    case 'blockquote': {
      const blocks = collectChildren(element, { ...ctx, task: null });
      return blocks.length === 0 ? [] : [{ kind: 'quote', blocks }];
    }
    case 'ul':
    case 'ol':
      return isLeveledList(element) ? leveledLists([element], ctx) : plainList(element, ctx);
    case 'table':
      return tableBlocks(element, ctx);
    default:
      return null;
  }
}

/* The context inside an element: its formatting on top of the inherited
   formatting, and its link when it is one. */
function contextFor(element: Element, ctx: WalkContext): WalkContext {
  const href = tagOf(element) === 'a' ? safeHref(element.getAttribute('href')) : ctx.href;
  return { format: formatOf(element, ctx.format), href, task: ctx.task };
}

/* An element's formatting from its tag and inline style. A font-weight or
   font-style in the style overrides the tag, so Google Docs' wrapper
   <b style="font-weight:normal"> is not bold. Strikethrough only adds, as a
   child cannot remove a parent's line-through. */
function formatOf(element: Element, inherited: InlineFormat): InlineFormat {
  const tag = tagOf(element);
  const style = inlineStyle(element);

  let bold = inherited.bold || tag === 'b' || tag === 'strong';
  const weight = fontWeightIsBold(style.get('font-weight'));
  if (weight !== null) bold = weight;

  let italic = inherited.italic || tag === 'i' || tag === 'em';
  const fontStyle = style.get('font-style') ?? '';
  if (fontStyle === 'italic' || fontStyle.startsWith('oblique')) italic = true;
  else if (fontStyle === 'normal') italic = false;

  const decoration = `${style.get('text-decoration') ?? ''} ${style.get('text-decoration-line') ?? ''}`;
  const strike = inherited.strike || STRIKE_TAGS.has(tag) || decoration.includes('line-through');
  const code = inherited.code || CODE_TAGS.has(tag);
  return { bold, italic, strike, code };
}

/* The element's inline style declarations, keyed by lowercase property. A
   later declaration of a property wins, as in CSS. */
function inlineStyle(element: Element): Map<string, string> {
  const style = new Map<string, string>();
  for (const declaration of (element.getAttribute('style') ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/!important/i, '').trim().toLowerCase();
    style.set(property, value);
  }
  return style;
}

/* Whether a font-weight value is bold: bold, bolder or 600 and up. Null when
   the value says nothing, so the inherited weight stands. */
function fontWeightIsBold(value: string | undefined): boolean | null {
  if (value === undefined || value === '') return null;
  if (value === 'bold' || value === 'bolder') return true;
  if (value === 'normal' || value === 'lighter') return false;
  const weight = Number(value);
  return Number.isFinite(weight) ? weight >= 600 : null;
}

/* The link address Markdown keeps, or null when the link keeps only its
   text. Control characters are removed, as the URL parser removes them, and
   spaces, parentheses, angle brackets and backslashes are percent-encoded so
   the address cannot end the Markdown link early or escape its end. The
   encoded address is what the URL parser checks, since it is what the
   Markdown reader will parse: only an absolute http:, https: or mailto:
   address passes. */
function safeHref(raw: string | null): string | null {
  if (raw === null) return null;
  const visible = Array.from(raw)
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .trim();
  const encoded = visible
    .replaceAll(' ', '%20')
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('<', '%3C')
    .replaceAll('>', '%3E')
    .replaceAll('\\', '%5C');
  if (encoded === '') return null;
  let url: URL;
  try {
    url = new URL(encoded);
  } catch {
    return null;
  }
  return LINK_PROTOCOLS.has(url.protocol) ? encoded : null;
}

/* A checkbox input at the very start of a list item sets the item's task
   box, unless the item already has one. Any other input is dropped. */
function readTaskBox(input: Element, ctx: WalkContext, out: BlockBuilder): void {
  const slot = ctx.task;
  if (slot === null || slot.checked !== null || !out.isEmpty()) return;
  if (input.getAttribute('type')?.toLowerCase() !== 'checkbox') return;
  slot.checked = input.hasAttribute('checked');
}

/* The code inside a pre, its text kept exactly: line breaks become line
   feeds, a br is a line break, a no-break space is a space, and the line
   breaks that end it are removed. In a pre that holds one code element, a
   block beside that element, such as a header with a language label and a
   Copy button, stays out of the code; text and inline elements beside it,
   such as a shell prompt or a command's output, stay in. */
function codeText(pre: Element): string {
  const codes = pre.querySelectorAll('code');
  const code = codes.length === 1 ? codes[0] : null;
  const besideCode = (element: Element) =>
    code !== null && BLOCK_TAGS.has(tagOf(element)) && !element.contains(code) && !code.contains(element);
  const text = normalizeLineBreaks(preText(pre, besideCode), '\n').replaceAll('\u00a0', ' ');
  return text.replace(/\n+$/, '');
}

/* A pre's text as it shows: a br is a line break, and a block element, as a
   site draws each line of code in its own div, sits on lines of its own.
   An element `skip` names is left out with its text. */
function preText(node: Node, skip: (element: Element) => boolean): string {
  let text = '';
  let breakBefore = false;
  const add = (piece: string) => {
    if (piece === '') return;
    if (breakBefore && text !== '' && !text.endsWith('\n') && !piece.startsWith('\n')) text += '\n';
    breakBefore = false;
    text += piece;
  };
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      add(child.nodeValue ?? '');
    } else if (child instanceof Element) {
      const tag = tagOf(child);
      if (tag === 'br') add('\n');
      else if (DROPPED_TAGS.has(tag) || skip(child)) continue;
      else if (BLOCK_TAGS.has(tag)) {
        breakBefore = true;
        add(preText(child, skip));
        breakBefore = true;
      } else add(preText(child, skip));
    }
  }
  return text;
}

/* The language a language-xxx or lang-xxx class names on the pre or its
   code element, or an empty string. */
function codeLanguage(pre: Element): string {
  for (const element of [pre, pre.querySelector('code')]) {
    if (element === null) continue;
    for (const name of (element.getAttribute('class') ?? '').split(/\s+/)) {
      const prefix = name.startsWith('language-') ? 'language-' : name.startsWith('lang-') ? 'lang-' : null;
      const language = prefix === null ? '' : name.slice(prefix.length);
      if (language !== '' && !language.includes('`')) return language;
    }
  }
  return '';
}

/* A ul or ol with its items in order. A list or other content placed
   directly in the list, outside any item, joins the item before it. */
function plainList(list: Element, ctx: WalkContext): Block[] {
  const block: ListBlock = { kind: 'list', ordered: tagOf(list) === 'ol', start: listStart(list), items: [] };
  for (const child of Array.from(list.childNodes)) {
    if (child instanceof Element && tagOf(child) === 'li') {
      const item = listItem(child, ctx);
      if (!isEmptyItem(item)) block.items.push(item);
      continue;
    }
    const stray = new BlockBuilder();
    walkNode(child, { ...ctx, task: null }, stray);
    const blocks = stray.finish();
    if (blocks.length === 0) continue;
    const last = block.items.at(-1);
    if (last === undefined) block.items.push({ checked: null, blocks });
    else last.blocks.push(...blocks);
  }
  return block.items.length === 0 ? [] : [block];
}

/* Google Docs' flat lists, nested by each item's aria-level exactly as if
   the lists were nested. Each level's marker comes from the ul or ol that
   holds the item, and a level that switches between them starts a new list
   at that level. A deeper level nests under the last item before it. A ul
   or ol placed directly inside one of the lists is read in place, its items
   one level below the item before it unless they carry their own
   aria-level, and other content placed directly in a list joins the item
   before it, so no text is lost. */
function leveledLists(lists: Element[], ctx: WalkContext): Block[] {
  const roots: Block[] = [];
  const stack: LevelFrame[] = [];
  let lastItem: ListItem | null = null;
  let lastLevel = 0;
  const visit = (list: Element, fallbackLevel: number): void => {
    const ordered = tagOf(list) === 'ol';
    const start = listStart(list);
    const listCtx = contextFor(list, ctx);
    for (const child of Array.from(list.childNodes)) {
      const tag = child instanceof Element ? tagOf(child) : '';
      if (child instanceof Element && (tag === 'ul' || tag === 'ol')) {
        visit(child, lastLevel + 1);
        continue;
      }
      if (!(child instanceof Element) || tag !== 'li') {
        const stray = new BlockBuilder();
        walkNode(child, { ...listCtx, task: null }, stray);
        const blocks = stray.finish();
        if (blocks.length === 0) continue;
        if (lastItem === null) roots.push(...blocks);
        else lastItem.blocks.push(...blocks);
        continue;
      }
      const li = child;
      const item = listItem(li, listCtx);
      if (isEmptyItem(item)) continue;
      const level = ariaLevel(li) ?? fallbackLevel;
      while ((stack.at(-1)?.level ?? 0) > level) stack.pop();
      let top = stack.at(-1);
      if (top !== undefined && top.level === level && top.list.ordered !== ordered) {
        stack.pop();
        top = stack.at(-1);
      }
      if (top === undefined || top.level < level) {
        const nested: ListBlock = { kind: 'list', ordered, start, items: [] };
        const parentItem = top?.list.items.at(-1);
        if (parentItem === undefined) roots.push(nested);
        else parentItem.blocks.push(nested);
        top = { level, list: nested };
        stack.push(top);
      }
      top.list.items.push(item);
      lastItem = item;
      lastLevel = level;
    }
  };
  for (const list of lists) visit(list, 1);
  return roots;
}

/* One list item. Google Docs wraps an item's text in a p, which reads as
   the item's own paragraph, and marks a checklist item with role=checkbox
   and aria-checked. */
function listItem(li: Element, ctx: WalkContext): ListItem {
  const task: TaskSlot = {
    checked: li.getAttribute('role') === 'checkbox' ? li.getAttribute('aria-checked') === 'true' : null,
  };
  const blocks = collectChildren(li, { ...contextFor(li, ctx), task });
  return { checked: task.checked, blocks };
}

function isEmptyItem(item: ListItem): boolean {
  return item.blocks.length === 0 && item.checked === null;
}

function isLeveledList(node: Node): node is Element {
  if (!(node instanceof Element)) return false;
  const tag = tagOf(node);
  if (tag !== 'ul' && tag !== 'ol') return false;
  return Array.from(node.children).some((child) => tagOf(child) === 'li' && child.hasAttribute('aria-level'));
}

function listStart(list: Element): number {
  const start = Number.parseInt(list.getAttribute('start') ?? '', 10);
  return Number.isInteger(start) && start >= 0 ? start : 1;
}

/* An item's aria-level, or null when it has none that reads as a level. */
function ariaLevel(li: Element): number | null {
  const level = Number.parseInt(li.getAttribute('aria-level') ?? '', 10);
  return Number.isInteger(level) && level >= 1 ? level : null;
}

/* A table's rows, the thead's rows first, each row's th and td cells as
   inline text, after its caption. A column with no text in any row, such as an email's logo
   column, is left out, and so is a row left with no text. A table of one
   column, as an email lays out its text, is layout rather than data, so its
   cells' blocks stand on their own. */
function tableBlocks(table: Element, ctx: WalkContext): Block[] {
  const head: Element[] = [];
  const body: Element[] = [];
  for (const child of Array.from(table.children)) {
    const tag = tagOf(child);
    if (tag === 'tr') body.push(child);
    else if (tag === 'thead') head.push(...rowsOf(child));
    else if (tag === 'tbody' || tag === 'tfoot') body.push(...rowsOf(child));
  }
  const cellCtx: WalkContext = { ...ctx, task: null };
  const captions = Array.from(table.children)
    .filter((child) => tagOf(child) === 'caption')
    .flatMap((caption) => collectChildren(caption, contextFor(caption, cellCtx)));
  const cells = [...head, ...body]
    .map((row) => Array.from(row.children).filter((cell) => tagOf(cell) === 'td' || tagOf(cell) === 'th'))
    .filter((row) => row.length > 0);
  const grid = cells.map((row) => row.map((cell) => collectChildren(cell, contextFor(cell, cellCtx))));
  const width = Math.max(0, ...grid.map((row) => row.length));
  const used = Array.from({ length: width }, (_, column) => grid.some((row) => (row[column]?.length ?? 0) > 0));
  const kept = grid
    .map((row) => row.filter((_, column) => used[column]))
    .filter((row) => row.some((blocks) => blocks.length > 0));
  if (kept.every((row) => row.length === 1)) return [...captions, ...kept.flatMap((row) => row[0])];
  return [...captions, { kind: 'table', rows: kept.map((row) => row.map(flattenBlocks)) }];
}

function rowsOf(section: Element): Element[] {
  return Array.from(section.children).filter((row) => tagOf(row) === 'tr');
}

/* Blocks as one stretch of inline text, for a heading or a table cell: each
   block starts a new line, and lists, quotes and code keep only their text. */
function flattenBlocks(blocks: Block[]): InlineItem[] {
  const inline: InlineItem[] = [];
  for (const block of blocks) {
    if (inline.length > 0) inline.push(LINE_BREAK);
    inline.push(...flattenBlock(block));
  }
  return inline;
}

function flattenBlock(block: Block): InlineItem[] {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
      return block.inline;
    case 'code':
      return flattenBlocks(
        block.text.split('\n').map((line): Block => ({
          kind: 'paragraph',
          inline: [{ kind: 'text', text: line, format: { ...PLAIN, code: true }, href: null }],
        })),
      );
    case 'list':
      return flattenBlocks(block.items.flatMap((item) => item.blocks));
    case 'quote':
      return flattenBlocks(block.blocks);
    case 'table':
      return flattenBlocks(block.rows.flat().map((inline): Block => ({ kind: 'paragraph', inline })));
    case 'rule':
      return [];
  }
}

function tagOf(element: Element): string {
  return element.localName.toLowerCase();
}

/* Whether a node between two lists shows nothing: a comment, or whitespace. */
function isBlankText(node: Node): boolean {
  if (node.nodeType === Node.COMMENT_NODE) return true;
  return node.nodeType === Node.TEXT_NODE && collapseWhitespace(node.nodeValue ?? '').trim() === '';
}

/* Whitespace as HTML lays it out outside pre: each run of spaces, tabs and
   line breaks is one space. A no-break space becomes a plain space. */
function collapseWhitespace(text: string): string {
  return text.replace(HTML_WHITESPACE, ' ').replaceAll('\u00a0', ' ');
}

function hasText(inline: InlineItem[]): boolean {
  return inline.some((item) => item.kind === 'text' && item.text.trim() !== '');
}

/* Whether a block carries formatting the plain text would lose. */
function isFormatted(block: Block): boolean {
  if (block.kind !== 'paragraph') return true;
  return block.inline.some(
    (item) =>
      item.kind === 'text' &&
      item.text.trim() !== '' &&
      (item.href !== null || item.format.bold || item.format.italic || item.format.strike || item.format.code),
  );
}

/* ---- Writing blocks as Markdown ---- */

/* Blocks' lines, one blank line between blocks. */
function renderBlocks(blocks: Block[]): string[] {
  const lines: string[] = [];
  for (const block of blocks) {
    const rendered = renderBlock(block);
    if (rendered.length === 0) continue;
    if (lines.length > 0) lines.push('');
    lines.push(...rendered);
  }
  return lines;
}

function renderBlock(block: Block): string[] {
  switch (block.kind) {
    case 'paragraph':
      return serializeInline(block.inline);
    case 'heading':
      return [`${'#'.repeat(block.level)} ${singleLine(block.inline)}`];
    case 'code': {
      const fence = '`'.repeat(Math.max(3, longestBacktickRun(block.text) + 1));
      return [`${fence}${block.language}`, ...block.text.split('\n'), fence];
    }
    case 'list':
      return renderList(block);
    case 'quote':
      return renderBlocks(block.blocks).map((line) => (line === '' ? '>' : `> ${line}`));
    case 'table':
      return renderTable(block);
    case 'rule':
      return ['---'];
  }
}

/* A tight list. Each item's later lines are indented to its text, the
   marker's width, so a nested list nests under it. */
function renderList(list: ListBlock): string[] {
  const lines: string[] = [];
  list.items.forEach((item, index) => {
    const marker = list.ordered ? `${list.start + index}. ` : '- ';
    const box = item.checked === null ? '' : item.checked ? '[x] ' : '[ ] ';
    const indent = ' '.repeat(marker.length);
    const body = renderItemBlocks(item.blocks);
    if (body.length === 0) {
      lines.push(`${marker}${box}`.trimEnd());
      return;
    }
    body.forEach((line, lineIndex) => {
      if (lineIndex === 0) lines.push(`${marker}${box}${line}`);
      else lines.push(line === '' ? '' : `${indent}${line}`);
    });
  });
  return lines;
}

/* An item's blocks. A nested list follows the line before it directly, so
   the outer list stays tight; other blocks take a blank line between them.
   An ordered list that starts past 1 cannot interrupt a paragraph, so it
   takes the blank line too. */
function renderItemBlocks(blocks: Block[]): string[] {
  const lines: string[] = [];
  for (const block of blocks) {
    const rendered = renderBlock(block);
    if (rendered.length === 0) continue;
    const tight = block.kind === 'list' && (!block.ordered || block.start === 1);
    if (lines.length > 0 && !tight) lines.push('');
    lines.push(...rendered);
  }
  return lines;
}

/* A GFM table. Every row has the widest row's cell count, and a cell's `|`
   is escaped, inside code spans too, as GFM splits cells before it reads
   code. */
function renderTable(table: TableBlock): string[] {
  const rows = table.rows.map((row) => row.map((cell) => singleLine(cell).replaceAll('|', '\\|')));
  const width = Math.max(...rows.map((row) => row.length));
  const line = (cells: string[]): string => {
    const padded = Array.from({ length: width }, (_, index) => (index < cells.length ? cells[index] : ''));
    return `|${padded.map((cell) => (cell === '' ? ' ' : ` ${cell} `)).join('|')}|`;
  };
  const [header, ...body] = rows;
  return [line(header), line(Array.from({ length: width }, () => '---')), ...body.map(line)];
}

/* Inline Markdown on one line, its line breaks written as spaces. */
function singleLine(inline: InlineItem[]): string {
  return serializeInline(inline)
    .filter((line) => line !== '')
    .join(' ');
}

/* Inline Markdown, one string per line, without blank lines at either end. */
function serializeInline(inline: InlineItem[]): string[] {
  const lines: TextRun[][] = [[]];
  for (const item of inline) {
    if (item.kind === 'break') lines.push([]);
    else lines[lines.length - 1].push(item);
  }
  const rendered = lines.map((runs) => renderTokens(lineTokens(normalizeLine(runs))));
  while (rendered.length > 0 && rendered[0] === '') rendered.shift();
  while (rendered.length > 0 && rendered[rendered.length - 1] === '') rendered.pop();
  return rendered;
}

/* A line's runs with HTML's whitespace rules applied across them: a space
   after a space is dropped, the line is trimmed, and neighboring runs with
   the same formatting and link merge into one. */
function normalizeLine(runs: TextRun[]): TextRun[] {
  const trimmed: TextRun[] = [];
  let afterSpace = true;
  for (const run of runs) {
    const text: string = afterSpace ? run.text.replace(/^ +/, '') : run.text;
    if (text === '') continue;
    trimmed.push({ ...run, text });
    afterSpace = text.endsWith(' ');
  }
  while (trimmed.length > 0) {
    const last = trimmed[trimmed.length - 1];
    const text = last.text.replace(/ +$/, '');
    if (text !== '') {
      trimmed[trimmed.length - 1] = { ...last, text };
      break;
    }
    trimmed.pop();
  }
  const merged: TextRun[] = [];
  for (const run of trimmed) {
    const last = merged.at(-1);
    if (last !== undefined && last.href === run.href && sameFormat(last.format, run.format)) {
      merged[merged.length - 1] = { ...last, text: last.text + run.text };
    } else {
      merged.push(run);
    }
  }
  return merged;
}

/* A line's tokens: each stretch of runs that share a link becomes that
   link, with the stretch's edge whitespace outside it. A link around
   whitespace alone is just the whitespace. */
function lineTokens(runs: TextRun[]): Token[] {
  const tokens: Token[] = [];
  let start = 0;
  while (start < runs.length) {
    const href = runs[start].href;
    let end = start + 1;
    while (end < runs.length && runs[end].href === href) end += 1;
    const group = runs.slice(start, end);
    if (href === null) {
      pushFormatted(tokens, group);
    } else {
      const edges = splitEdges(group);
      pushText(tokens, edges.leading);
      if (edges.core.length > 0) {
        tokens.push({ kind: 'linkStart' });
        pushFormatted(tokens, edges.core);
        tokens.push({ kind: 'linkEnd', href });
      }
      pushText(tokens, edges.trailing);
    }
    start = end;
  }
  return tokens;
}

interface Segment {
  text: string;
  format: InlineFormat;
}

/* Runs with their emphasis marks. Whitespace at a run's edge moves outside
   the marks that start or end there and keeps the marks its neighbor
   shares, so `<b> word </b>` writes ` **word** ` and an italic sentence
   around a bold word stays one italic span. A mark stays open while
   consecutive runs keep it; when one ends, the marks opened after it close
   and reopen, so marks always nest. */
function pushFormatted(tokens: Token[], runs: TextRun[]): void {
  const segments: Segment[] = [];
  runs.forEach((run, index) => {
    const before = index > 0 ? runs[index - 1].format : PLAIN;
    const after = index < runs.length - 1 ? runs[index + 1].format : PLAIN;
    const edges = splitEdges([run]);
    if (edges.core.length === 0) {
      addSegment(segments, edges.leading, commonFormat(commonFormat(before, run.format), after));
      return;
    }
    addSegment(segments, edges.leading, commonFormat(before, run.format));
    addSegment(segments, edges.core[0].text, run.format);
    addSegment(segments, edges.trailing, commonFormat(run.format, after));
  });

  const open: Emphasis[] = [];
  for (const segment of segments) {
    const wanted = EMPHASES.filter((mark) => segment.format[mark]);
    let keep = 0;
    while (keep < open.length && wanted.includes(open[keep])) keep += 1;
    for (const mark of open.splice(keep).reverse()) tokens.push({ kind: 'delimiter', mark });
    for (const mark of wanted) {
      if (open.includes(mark)) continue;
      open.push(mark);
      tokens.push({ kind: 'delimiter', mark });
    }
    if (segment.format.code) tokens.push({ kind: 'code', text: segment.text });
    else pushText(tokens, segment.text);
  }
  for (const mark of open.reverse()) tokens.push({ kind: 'delimiter', mark });
}

function addSegment(segments: Segment[], text: string, format: InlineFormat): void {
  if (text === '') return;
  const last = segments.at(-1);
  if (last !== undefined && sameFormat(last.format, format)) last.text += text;
  else segments.push({ text, format });
}

/* Adds text, joined to the text token before it, so line-start escaping
   sees the line's whole first text. */
function pushText(tokens: Token[], text: string): void {
  if (text === '') return;
  const last = tokens.at(-1);
  if (last !== undefined && last.kind === 'text') last.text += text;
  else tokens.push({ kind: 'text', text });
}

interface Edges {
  leading: string;
  core: TextRun[];
  trailing: string;
}

/* Runs split into the whitespace that starts them, the runs between, and
   the whitespace that ends them. Runs of whitespace alone are all leading. */
function splitEdges(runs: TextRun[]): Edges {
  const text = runs.map((run) => run.text).join('');
  const leading = text.length - text.trimStart().length;
  const trailing = leading === text.length ? 0 : text.length - text.trimEnd().length;
  const core: TextRun[] = [];
  let offset = 0;
  for (const run of runs) {
    const from = Math.max(leading, offset);
    const to = Math.min(text.length - trailing, offset + run.text.length);
    if (to > from) core.push({ ...run, text: text.slice(from, to) });
    offset += run.text.length;
  }
  return { leading: text.slice(0, leading), core, trailing: text.slice(text.length - trailing) };
}

function sameFormat(a: InlineFormat, b: InlineFormat): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code;
}

function commonFormat(a: InlineFormat, b: InlineFormat): InlineFormat {
  return {
    bold: a.bold && b.bold,
    italic: a.italic && b.italic,
    strike: a.strike && b.strike,
    code: a.code && b.code,
  };
}

/* Writes a line's tokens. Italic writes `_` unless a letter or digit
   touches the span on either outer side, where `_` would not work inside
   a word, and writes `*` there. A `!` right before a link is escaped, so
   the link never reads as an image. */
function renderTokens(tokens: Token[]): string {
  const parts = tokens.map((token, index) => tokenText(token, index === 0));
  let opener: number | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === 'linkStart' && index > 0 && parts[index - 1].endsWith('!')) {
      parts[index - 1] = `${parts[index - 1].slice(0, -1)}\\!`;
    }
    if (token.kind !== 'delimiter' || token.mark !== 'italic') continue;
    if (opener === null) {
      opener = index;
      continue;
    }
    const before = neighborCharacter(tokens, opener, -1);
    const after = neighborCharacter(tokens, index, 1);
    if (isWordCharacter(before) || isWordCharacter(after)) {
      parts[opener] = '*';
      parts[index] = '*';
    }
    opener = null;
  }
  return parts.join('');
}

function tokenText(token: Token, atLineStart: boolean): string {
  switch (token.kind) {
    case 'text':
      return escapeText(token.text, atLineStart);
    case 'code':
      return codeSpan(token.text);
    case 'delimiter':
      return DELIMITERS[token.mark];
    case 'linkStart':
      return '[';
    case 'linkEnd':
      return `](${token.href})`;
  }
}

/* The text character next to a token, looking past other emphasis marks.
   Code spans and link brackets count as punctuation, so they give an empty
   string, as does the line's edge. */
function neighborCharacter(tokens: Token[], from: number, step: 1 | -1): string {
  for (let index = from + step; index >= 0 && index < tokens.length; index += step) {
    const token = tokens[index];
    if (token.kind === 'delimiter') continue;
    if (token.kind !== 'text') return '';
    return step < 0 ? token.text.slice(-1) : token.text.slice(0, 1);
  }
  return '';
}

/* The text an image stands for when it is an emoji, as chat apps draw a
   custom or standard emoji: its alt when that is a :shortcode: or emoji
   alone. Any other image is left out, and so is its alt. */
function emojiText(image: Element): string {
  const alt = (image.getAttribute('alt') ?? '').trim();
  return EMOJI_SHORTCODE.test(alt) || EMOJI_ONLY.test(alt) ? alt : '';
}

function isWordCharacter(character: string): boolean {
  return character !== '' && WORD_CHARACTER.test(character);
}

/* Text escaped so Markdown reads it back as the same text. At a line's
   start, what would begin a heading, quote, list item or similar block is
   escaped too. */
function escapeText(text: string, atLineStart: boolean): string {
  const escaped = text.replace(INLINE_SPECIALS, '\\$&').replace(ENTITY_START, '\\&');
  if (!atLineStart) return escaped;
  if (BLOCK_START.test(escaped)) return `\\${escaped}`;
  return escaped.replace(ORDERED_MARKER, '$1\\$2');
}

/* A code span whose fence is longer than any backtick run inside it, with
   a space inside each end when the code starts or ends with a backtick. */
function codeSpan(text: string): string {
  const fence = '`'.repeat(longestBacktickRun(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function longestBacktickRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
}
