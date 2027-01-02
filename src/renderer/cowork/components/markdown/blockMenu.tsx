import { useLayoutEffect, useRef, type ComponentType } from 'react';
import {
  Heading, Image, List, ListOrdered, ListTodo, SquareCode, Table, TextQuote, Workflow, type LucideProps,
} from 'lucide-react';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import {
  EditorState, Prec, StateEffect, StateField, Text, type Extension, type Line, type Transaction, type TransactionSpec,
} from '@codemirror/state';
import {
  Decoration, EditorView, keymap, showTooltip, WidgetType, type Command, type TooltipView, type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

import i18n, { sharedTranslator, useTranslation } from '../../../lib/i18n';
import { visibleBand } from '../../lib/visibleBand';
import { Icon } from '../ui/Icon';
import { awaitsImageLink } from '../../factory/library/pageImagePaste';
import { siblingMark, type ListFormat } from './markdownCommands';
import { mathRanges } from './livePreview/mathSpans';
import { widgetHost } from './livePreview/widgetHost';
import { splitLines, withoutLastLineBreak } from './markdownEditorText';

/* The block menu: "/" typed on an empty line opens a list of blocks under
   the line. More typing filters the list, the arrow keys move in it, and
   Enter, Tab or a click writes the block's Markdown in place of the "/" and
   what was typed after it. Each row shows the Markdown that starts the same
   block without the menu. The focus stays in the text all along, so a menu
   that isn't wanted costs nothing: "/" is already typed, and Escape, or
   typing on past the last match, leaves the text as it is. */

/* One block the menu writes. */
interface BlockRow {
  /* The label's key in the `docs` strings. */
  label: string;
  icon: ComponentType<LucideProps>;
  /* The Markdown the row shows on the right. */
  hint: string;
  /* The lines the row writes. */
  lines: readonly string[];
  /* Where the caret goes, counted from the start of `lines`, one per line break. */
  caret: number;
  /* More words the filter finds the row by. */
  aliases?: readonly string[];
  /* The list the row adds an item to. Beside an item of that list, it takes
     the list's own mark and no blank line. */
  list?: ListFormat;
}

/* The menu's rows, in the order it shows them. */
export const BLOCK_ROWS: readonly BlockRow[] = [
  { label: 'format.heading', icon: Heading, hint: '##', lines: ['## '], caret: 3 },
  { label: 'insert.item.bullet', icon: List, hint: '-', lines: ['- '], caret: 2, list: 'bulletedList' },
  { label: 'insert.item.numbered', icon: ListOrdered, hint: '1.', lines: ['1. '], caret: 3, list: 'numberedList' },
  {
    label: 'blocks.checklist', icon: ListTodo, hint: '- [ ]', lines: ['- [ ] '], caret: 6,
    aliases: ['task', 'to-do', 'todo', 'checkbox'], list: 'taskList',
  },
  { label: 'blocks.codeBlock', icon: SquareCode, hint: '```', lines: ['```', '', '```'], caret: 4 },
  { label: 'insert.item.quote', icon: TextQuote, hint: '>', lines: ['> '], caret: 2 },
  { label: 'insert.item.table', icon: Table, hint: '| |', lines: ['|  |  |', '| --- | --- |'], caret: 2 },
  {
    label: 'insert.item.mermaid', icon: Workflow, hint: '```mermaid', lines: ['```mermaid', '', '```'], caret: 11,
    aliases: ['mermaid'],
  },
  { label: 'insert.item.image', icon: Image, hint: '![]()', lines: ['![]()'], caret: 4 },
];

const translate = /*@__PURE__*/ sharedTranslator('docs');

/* The rows whose name in the user's language, English name or other word
   holds `query`. A space right after the "/" is prose, not a filter. */
function matchingRows(query: string): readonly BlockRow[] {
  if (query === '') return BLOCK_ROWS;
  if (/^\s/.test(query)) return [];
  const wanted = query.toLowerCase();
  const english = i18n.getFixedT('en', 'docs');
  return BLOCK_ROWS.filter(row => [translate(row.label), english(row.label), ...(row.aliases ?? [])]
    .some(name => name.toLowerCase().includes(wanted)));
}

/* The index in `rows` of the row a new filter makes active: the first whose
   name starts with `query`, so "ta" makes Table active although Checklist,
   found by "task", comes before it. Without one, the first row. */
function firstActive(rows: readonly BlockRow[], query: string): number {
  const wanted = query.toLowerCase();
  const english = i18n.getFixedT('en', 'docs');
  return Math.max(0, rows.findIndex(row => [translate(row.label), english(row.label)].some(name => name.toLowerCase().startsWith(wanted))));
}

/* ---------- When the menu is open ---------- */

/* An open menu. It has no rows while nothing matches, and then it shows
   nothing and takes no key. */
interface BlockMenu {
  /* Where the "/" is, which is its line's start. */
  from: number;
  /* What was typed after the "/". */
  query: string;
  rows: readonly BlockRow[];
  /* The index in `rows` of the row Enter writes. */
  active: number;
}

const activateRow = /*@__PURE__*/ StateEffect.define<number>();
const closeMenu = /*@__PURE__*/ StateEffect.define<null>();

/* Blocks whose text is not Markdown, where "/" is the character alone, and
   list items, where a block's lines would need the item's indent. */
const PLAIN_SLASH_NODES: ReadonlySet<string> = /*@__PURE__*/ new Set([
  'FencedCode', 'CodeBlock', 'CommentBlock', 'HTMLBlock', 'ProcessingInstructionBlock', 'Frontmatter', 'ListItem',
]);
/* How long a "/" may wait for the parse to reach it, in milliseconds, as
   caretRules waits. */
const PARSE_BUDGET_MS = 50;

/* Whether a block can start at `pos`, an empty line's start. Text the parse
   can't reach in time might be code, so no menu opens there. */
function startsBlock(state: EditorState, pos: number): boolean {
  const tree = ensureSyntaxTree(state, pos, PARSE_BUDGET_MS);
  if (!tree) return false;
  for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (PLAIN_SLASH_NODES.has(node.name)) return false;
  }
  return mathRanges(state, pos, pos).length === 0;
}

/* The menu a transaction opens: the one that types "/" on an empty line.
   An input method's "/" opens none, since it may still become another
   character, and a line that waits for a pasted image's link opens none. */
function openedMenu(tr: Transaction): BlockMenu | null {
  if (!tr.docChanged || !tr.isUserEvent('input.type') || tr.isUserEvent('input.type.compose')) return null;
  const { doc, selection } = tr.startState;
  const { empty, head } = selection.main;
  const line = doc.lineAt(head);
  if (selection.ranges.length > 1 || !empty || withoutLastLineBreak(line.text) !== '') return null;
  const typed = tr.newDoc.lineAt(tr.newSelection.main.head);
  if (withoutLastLineBreak(typed.text) !== '/' || tr.newSelection.main.head !== typed.from + 1) return null;
  if (awaitsImageLink(tr.state, typed.from, typed.to)) return null;
  return startsBlock(tr.startState, line.from) ? { from: typed.from, query: '', rows: BLOCK_ROWS, active: 0 } : null;
}

/* The open menu after a transaction, or null once it closes: when the caret
   leaves the end of the "/" line, when a range is selected, when the "/"
   goes, when anything but typing or deleting changes that line, such as an
   undo or a merge's replaceText, and when an image is pasted on it. */
function keptMenu(menu: BlockMenu, tr: Transaction): BlockMenu | null {
  if (!tr.docChanged && !tr.selection) {
    return awaitsImageLink(tr.state, menu.from, tr.newDoc.lineAt(menu.from).to) ? null : menu;
  }
  const edited = tr.docChanged && tr.changes.touchesRange(menu.from, tr.startState.doc.lineAt(menu.from).to);
  if (edited && !tr.isUserEvent('input.type') && !tr.isUserEvent('delete')) return null;
  const from = tr.changes.mapPos(menu.from, -1);
  const line = tr.newDoc.lineAt(from);
  const text = withoutLastLineBreak(line.text);
  const { empty, head } = tr.newSelection.main;
  if (tr.newSelection.ranges.length > 1 || !empty) return null;
  if (line.from !== from || !text.startsWith('/') || head !== from + text.length) return null;
  const query = text.slice(1);
  if (query === menu.query) return { ...menu, from };
  const rows = matchingRows(query);
  return { from, query, rows, active: firstActive(rows, query) };
}

const blockMenuField = /*@__PURE__*/ StateField.define<BlockMenu | null>({
  create: () => null,
  update(menu, tr) {
    if (tr.state.readOnly) return null;
    if (!menu) return openedMenu(tr);
    if (tr.effects.some(effect => effect.is(closeMenu))) return null;
    const kept = keptMenu(menu, tr);
    const moved = tr.effects.find(effect => effect.is(activateRow));
    return kept && moved ? { ...kept, active: moved.value } : kept;
  },
});

/* The menu on screen, or null while it is closed or nothing matches. */
function shownMenu(state: EditorState): BlockMenu | null {
  const menu = state.field(blockMenuField);
  return menu && menu.rows.length > 0 ? menu : null;
}

/* ---------- What a row writes ---------- */

/* An editor line that shows no text. In a file with mixed line breaks, one
   can hold line breaks other than the editor's own. */
const BLANK_LINE = /^[ \t\r\n]*$/;

/* The line that starts the list item an unindented item under `line` would
   follow: the outermost item that holds the line, since a nested one ends
   there. Empty when no item outside a quote holds it. A line that holds
   another kind of line break parses as one line, so the last line in it
   answers for itself, as does one the parse can't reach in time. */
function itemLineAbove(state: EditorState, line: Line): string {
  const parts = splitLines(line.text);
  const nearest = parts.at(-1) ?? '';
  const tree = parts.length > 1 ? null : ensureSyntaxTree(state, line.to, PARSE_BUDGET_MS);
  if (!tree) return nearest;
  let item: SyntaxNode | null = null;
  for (let node: SyntaxNode | null = tree.resolveInner(line.from + Math.max(0, line.text.search(/\S/)), 1); node; node = node.parent) {
    if (node.name === 'Blockquote') item = null;
    else if (node.name === 'ListItem') item = node;
  }
  return item ? state.doc.lineAt(item.from).text : '';
}

/* Writes `row` over the "/" and the filter, from `from` to the caret. The
   block takes a blank line above and below where the neighbor line holds
   text, as pageImagePaste's blankLinesAround() gives a dropped image, since
   a line right under a paragraph or a table can join it. A bullet beside a
   bullet and a number beside a number take none, and they take the list's
   own mark, such as `*` or `4)`, so the list grows by one item with no gap.
   Indented text below a list row still becomes part of its item, as
   Markdown reads it across a blank line too. A line break of another kind
   left on the line would end the block's last line otherwise than the lines
   above it, so a blank line goes before it. */
function insertBlock(state: EditorState, from: number, row: BlockRow): TransactionSpec {
  const { doc, selection } = state;
  const line = doc.lineAt(from);
  const to = selection.main.head;
  const above = line.number > 1 ? doc.line(line.number - 1) : null;
  const below = line.number < doc.lines ? doc.line(line.number + 1).text : '';
  const textAbove = above !== null && !BLANK_LINE.test(above.text);
  const markAbove = row.list && textAbove ? siblingMark(itemLineAbove(state, above), 'after', row.list) : null;
  const markBelow = row.list ? siblingMark(below, 'before', row.list) : null;
  const mark = markAbove ?? (to < line.to ? null : markBelow);
  const blankAbove = textAbove && markAbove === null;
  const blankBelow = to < line.to || (markBelow === null && !BLANK_LINE.test(below));
  const lines = mark === null ? row.lines : [mark];
  return {
    changes: { from, to, insert: Text.of([...(blankAbove ? [''] : []), ...lines, ...(blankBelow ? [''] : [])]) },
    selection: { anchor: from + (blankAbove ? 1 : 0) + (mark?.length ?? row.caret) },
    /* An undo step of its own, so an undo of the text typed next leaves the
       block, and one more brings back the "/" and the filter. */
    annotations: isolateHistory.of('full'),
    userEvent: 'input.complete',
    scrollIntoView: true,
  };
}

function chooseRow(view: EditorView, row: BlockRow) {
  const menu = shownMenu(view.state);
  if (menu) view.dispatch(insertBlock(view.state, menu.from, row));
}

/* ---------- Keys ---------- */

const chooseActive: Command = (view) => {
  const menu = shownMenu(view.state);
  if (!menu) return false;
  chooseRow(view, menu.rows[menu.active]);
  return true;
};

/* Moves the active row by `step`, around the list's ends. */
const moveActive = (step: 1 | -1): Command => (view) => {
  const menu = shownMenu(view.state);
  if (!menu) return false;
  const { rows, active } = menu;
  view.dispatch({ effects: activateRow.of((active + step + rows.length) % rows.length) });
  return true;
};

const dismiss: Command = (view) => {
  if (!shownMenu(view.state)) return false;
  view.dispatch({ effects: closeMenu.of(null) });
  return true;
};

/* Ahead of every other key binding of the editor, since the arrows, Enter
   and Tab each do something else in the text. Ctrl-N and Ctrl-P are a Mac's
   arrows, as in caretRules. Each key falls through while
   no menu shows. Escape stops here while one does, so the page around the
   editor doesn't close with the menu. */
const menuKeys = /*@__PURE__*/ Prec.highest(/*@__PURE__*/ keymap.of([
  { key: 'ArrowDown', run: /*@__PURE__*/ moveActive(1) },
  { key: 'ArrowUp', run: /*@__PURE__*/ moveActive(-1) },
  { mac: 'Ctrl-n', run: /*@__PURE__*/ moveActive(1) },
  { mac: 'Ctrl-p', run: /*@__PURE__*/ moveActive(-1) },
  { key: 'Enter', run: chooseActive },
  { key: 'Tab', run: chooseActive },
  { key: 'Escape', run: dismiss, stopPropagation: true },
]));

/* ---------- The popup ---------- */

/* A menu closes when its editor loses the focus, so one id serves every editor. */
const LIST_ID = 'markdown-block-menu';
const TITLE_ID = `${LIST_ID}-title`;
const rowId = (index: number) => `${LIST_ID}-${index}`;

/* A row's height and the gap to the next one, in pixels. The popup keeps the
   height of all nine rows while a filter shows fewer, with an empty space
   after the menu on the side away from its line. CodeMirror places a popup
   by the height it first had once it had to shorten it, so one that changed
   its height would come away from its line. */
const ROW_HEIGHT = 32;
const ROW_GAP = 1;
const ROW_STEP = ROW_HEIGHT + ROW_GAP;

interface BlockMenuListProps {
  rows: readonly BlockRow[];
  active: number;
  onHover: (index: number) => void;
  onChoose: (row: BlockRow) => void;
}

/* Scrolls the list to its active row in a window too short for every row.
   Element.scrollIntoView would scroll the page around the list too. */
function showActiveRow(list: HTMLElement) {
  const row = list.querySelector('[aria-selected="true"]');
  if (!row) return;
  const listRect = list.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  if (rowRect.top < listRect.top) list.scrollTop -= listRect.top - rowRect.top;
  else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom;
}

function BlockMenuList({ rows, active, onHover, onChoose }: BlockMenuListProps) {
  const { t } = useTranslation('docs');
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current) showActiveRow(list.current);
  }, [active, rows]);
  return (
    <>
      <div className="cm-block-menu">
        <div id={TITLE_ID} className="cm-block-menu-title">{t('blocks.title')}</div>
        <div ref={list} id={LIST_ID} className="cm-block-menu-list" role="listbox" aria-labelledby={TITLE_ID}>
          {rows.map((row, index) => (
            /* A pointer that only rests on the menu fires no mousemove, so a
               list that opens or scrolls under it leaves the active row alone. */
            <button key={row.label} type="button" id={rowId(index)} className="cm-block-menu-row" role="option" tabIndex={-1}
              aria-selected={index === active} onMouseMove={() => { if (index !== active) onHover(index); }}
              onClick={() => onChoose(row)}>
              <Icon of={row.icon} size={16} />
              <span>{t(row.label)}</span>
              <kbd aria-hidden="true">{row.hint}</kbd>
            </button>
          ))}
        </div>
        <div className="cm-block-menu-footer">{t('blocks.footer')}</div>
      </div>
      <div style={{ flex: '0 1000 auto', height: (BLOCK_ROWS.length - rows.length) * ROW_STEP }} />
    </>
  );
}

/* The popup, which renders through live preview's widget host, so it sits in
   the editor's own React tree. CodeMirror places the outer element, on the
   side of the line with room, and gives it a height when neither side has
   enough. */
function menuPopup(view: EditorView): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'cm-block-menu-place';
  /* A press in the menu would move the focus, and with it the caret, out of the text. */
  dom.addEventListener('mousedown', event => event.preventDefault());
  const host = view.state.facet(widgetHost);
  const draw = (state: EditorState) => {
    const menu = shownMenu(state);
    if (!menu) return;
    host?.mount(dom, <BlockMenuList rows={menu.rows} active={menu.active} onChoose={row => chooseRow(view, row)}
      onHover={index => view.dispatch({ effects: activateRow.of(index) })} />);
  };
  draw(view.state);
  return {
    dom,
    update(update: ViewUpdate) {
      if (update.startState.field(blockMenuField) !== update.state.field(blockMenuField)) draw(update.state);
    },
    /* A scroll or a resize that leaves the popup less room can hide the active row. */
    positioned() {
      const list = dom.querySelector<HTMLElement>('[role="listbox"]');
      if (list) showActiveRow(list);
    },
    destroy: () => host?.unmount(dom),
  };
}

/* The hint after a lone "/". It stays in place, hidden, once a filter is
   typed (FILTERED), since an element that goes away beside a word an input
   method is composing can break the composition in Chromium. */
class FilterPlaceholder extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: FilterPlaceholder): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-block-menu-placeholder';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = this.text;
    return el;
  }
}

const FILTERED = 'cm-block-menu-filtered';

/* What a screen reader needs to follow the menu from the text box, which
   keeps the focus. A text box takes no aria-expanded. */
function menuAttributes(state: EditorState): Record<string, string> {
  const menu = shownMenu(state);
  if (!menu) return {};
  return {
    'aria-autocomplete': 'list',
    'aria-haspopup': 'listbox',
    'aria-controls': LIST_ID,
    'aria-activedescendant': rowId(menu.active),
  };
}

/* Closes the menu once its line scrolls out of view, in the editor's own
   scroller or in one around it, where Enter would write a block the user
   can't see. */
const closeOutOfView = /*@__PURE__*/ EditorView.domEventObservers({
  scroll(_event, view) {
    const menu = view.state.field(blockMenuField);
    if (!menu) return;
    const line = view.coordsAtPos(menu.from);
    const box = visibleBand(view.scrollDOM);
    if (!line || line.bottom <= box.top || line.top >= box.bottom) view.dispatch({ effects: closeMenu.of(null) });
  },
});

/* The Library's menu look: 300px wide, 32px rows, and the popup's own
   surface, line and shadow. */
const menuTheme = /*@__PURE__*/ EditorView.theme({
  /* Only the element CodeMirror places, with the menu's 6px gap from the
     line as its padding. The menu comes first from the line's side, and the
     empty space of a filtered menu after it. */
  '.cm-tooltip.cm-block-menu-place': {
    display: 'flex',
    flexDirection: 'column',
    padding: '6px 0',
    border: '0',
    backgroundColor: 'transparent',
    pointerEvents: 'none',
  },
  '.cm-tooltip.cm-block-menu-place.cm-tooltip-above': { flexDirection: 'column-reverse' },
  '.cm-block-menu': {
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    width: '300px',
    maxWidth: '100vw',
    minHeight: '0',
    padding: '6px',
    border: '1px solid var(--line-2, #2A3957)',
    borderRadius: '12px',
    backgroundColor: 'var(--surface-raised, #131D31)',
    boxShadow: 'var(--sh-popup, 0 8px 24px rgba(0, 0, 0, 0.35))',
    fontFamily: 'var(--font-body, Inter, ui-sans-serif, system-ui, sans-serif)',
    lineHeight: '1.5',
    pointerEvents: 'auto',
    /* The desktop shell drags the window by whatever sits under a point it
       doesn't exempt, so a row over the title bar would take no click. */
    WebkitAppRegion: 'no-drag',
  },
  '.cm-block-menu-title': {
    flex: 'none',
    padding: '4px 10px',
    fontSize: '11.5px',
    fontWeight: '600',
    color: 'var(--ink-3, #8A97AE)',
  },
  '.cm-block-menu-list': {
    display: 'flex',
    flexDirection: 'column',
    gap: `${ROW_GAP}px`,
    minHeight: '0',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  '.cm-block-menu-row': {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: '10px',
    height: `${ROW_HEIGHT}px`,
    padding: '0 10px',
    border: '0',
    borderRadius: '7px',
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: '13px',
    textAlign: 'left',
    color: 'var(--ink, #F2F6FF)',
    cursor: 'pointer',
  },
  '.cm-block-menu-row svg': { flex: 'none', color: 'var(--ink-3, #8A97AE)' },
  '.cm-block-menu-row[aria-selected="true"]': {
    backgroundColor: 'var(--ghost-hover, rgba(242, 246, 255, 0.07))',
  },
  '.cm-block-menu-row[aria-selected="true"] svg': { color: 'var(--accent, #22D3EE)' },
  '.cm-block-menu-row kbd': {
    marginLeft: 'auto',
    font: '500 11px var(--font-mono, ui-monospace, monospace)',
    color: 'var(--ink-3, #8A97AE)',
  },
  '.cm-block-menu-footer': {
    flex: 'none',
    marginTop: '5px',
    padding: '11px 10px 2px',
    borderTop: '1px solid var(--line, #1E2A44)',
    fontSize: '11.5px',
    color: 'var(--ink-3, #8A97AE)',
  },
  '.cm-block-menu-placeholder': { marginLeft: '6px', color: 'var(--ink-4, #5C6B85)', pointerEvents: 'none' },
  [`&.${FILTERED} .cm-block-menu-placeholder`]: { display: 'none' },
});

/* The block menu of an editor that draws live preview, whose widget host
   it renders through. */
export const blockMenu: Extension = [
  blockMenuField,
  menuKeys,
  /*@__PURE__*/ showTooltip.compute([blockMenuField], (state) => {
    const menu = shownMenu(state);
    return menu ? { pos: menu.from, create: menuPopup } : null;
  }),
  /*@__PURE__*/ EditorView.decorations.compute([blockMenuField], (state) => {
    const menu = state.field(blockMenuField);
    if (!menu) return Decoration.none;
    const widget = new FilterPlaceholder(translate('blocks.placeholder'));
    return Decoration.set(Decoration.widget({ widget, side: 1 }).range(menu.from + 1 + menu.query.length));
  }),
  /*@__PURE__*/ EditorView.contentAttributes.compute([blockMenuField], menuAttributes),
  /*@__PURE__*/ EditorView.editorAttributes.compute([blockMenuField], (state): Record<string, string> =>
    (state.field(blockMenuField)?.query ? { class: FILTERED } : {})),
  /*@__PURE__*/ EditorView.focusChangeEffect.of((_state, focusing) => (focusing ? null : closeMenu.of(null))),
  closeOutOfView,
  menuTheme,
];
