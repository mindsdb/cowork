import {
  memo, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type Ref,
} from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';

/* Up to this many rows in the whole Library list, each group draws every row.
   Above it, each group draws its rows in view and OVERSCAN rows past each
   edge. A short list costs little to draw whole, and a document with no
   layout, such as happy-dom's, gives the virtualizer no height to fill. */
export const DRAW_EVERY_ROW_UP_TO = 100;
const OVERSCAN = 8;
/* A dense row's one 40px line, until the row is measured. */
export const ESTIMATED_ROW_PX = 40;
/* A row with a gray second line, until it is measured: library-list.css
   gives `.factory-library-row--two` a 56px minimum height. */
export const ESTIMATED_TWO_LINE_ROW_PX = 56;

/* What a row spreads onto its element: its key among the group's rows, the
   id of the page it shows when it shows one, its place among the group's
   rows, and in a windowed list the index and ref that measure it. A windowed
   list holds only the rows it draws, so the set size and position tell
   assistive tech where a row stands in the whole group. A full list says the
   same, so both read alike. */
export interface RowProps {
  'data-row-key': string;
  'data-page-id'?: string;
  'aria-setsize': number;
  'aria-posinset': number;
  'data-index'?: number;
  ref?: (node: HTMLElement | null) => void;
}

export interface LibraryRowsHandle {
  /* Draws the page's row even when the list has scrolled it away, and calls
     `then` with the row once it is in the document, or with null when the list
     can't draw it (its scroll element has no size). False when the list
     doesn't hold the page. */
  reveal: (pageId: string, then: (row: HTMLElement | null) => void) => boolean;
}

interface LibraryRowsProps<T> extends Omit<ComponentProps<'div'>, 'children' | 'ref'> {
  items: readonly T[];
  /* Each row's key, unique in the group. A page's row is keyed by the page's
     id, so a reveal finds it. */
  keyOf: (item: T) => string;
  /* The id of the page a row shows, or null for a row that shows none, such
     as a folder's. */
  pageIdOf: (item: T) => string | null;
  /* Draws only the rows in view, as the whole list holds more than
     DRAW_EVERY_ROW_UP_TO rows. */
  windowed: boolean;
  renderRow: (item: T, row: RowProps) => ReactElement;
  /* A row's height before the list measures it, such as
     ESTIMATED_TWO_LINE_ROW_PX for a row with a second line. A close guess
     keeps the list's height, and so the scroll bar, steady while rows draw. */
  estimateRowPx: (item: T) => number;
  /* The element that scrolls the list. The parent holds it as state, not a
     ref: a parent's ref attaches after this list's first layout effects, so
     only a render can hand the virtualizer an element that mounts with it. */
  scroller: HTMLElement | null;
  ref?: Ref<LibraryRowsHandle>;
}

/* One drawn row. A render of the list's own, as a scroll brings, passes the
   same renderRow, so a row whose item and place didn't change keeps what it
   drew, and only the rows the scroll brings into reach draw. A render of the
   list's screen passes a new renderRow, which draws every row again, since
   any of the screen's state may change a row. */
interface DrawnRowProps<T> {
  item: T;
  row: RowProps;
  render: (item: T, row: RowProps) => ReactElement;
}
function DrawnRowOf<T>({ item, row, render }: DrawnRowProps<T>) {
  return render(item, row);
}
function sameRow(before: RowProps, after: RowProps): boolean {
  const keys = Object.keys(before) as (keyof RowProps)[];
  return keys.length === Object.keys(after).length && keys.every(key => before[key] === after[key]);
}
const DrawnRow = memo(DrawnRowOf, (before, after) =>
  before.item === after.item && before.render === after.render && sameRow(before.row, after.row)) as typeof DrawnRowOf;

interface Reveal {
  key: string;
  then: (row: HTMLElement | null) => void;
}

function rowIn(box: HTMLElement | null, key: string): HTMLElement | null {
  return box?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`) ?? null;
}

/* The rows the list draws wherever it scrolls, in index order, each once:
   the row that holds focus with the row on each side of it, so Tab and
   Shift+Tab from it reach the rows a full list would, and the row a reveal
   asked for. */
function keptRows(count: number, focused: number | undefined, revealed: number | undefined): number[] {
  const kept = new Set<number>();
  if (focused !== undefined) {
    for (const index of [focused - 1, focused, focused + 1]) if (index >= 0 && index < count) kept.add(index);
  }
  if (revealed !== undefined) kept.add(revealed);
  return [...kept].sort((a, b) => a - b);
}

/* The rows in view, or none when the group lies away from the view, plus the
   rows the list keeps drawn, in index order. */
function rowsToDraw(range: Range | null, kept: readonly number[]): number[] {
  const drawn = range ? defaultRangeExtractor(range) : [];
  const missing = kept.filter(index => !drawn.includes(index));
  return missing.length ? [...drawn, ...missing].sort((a, b) => a - b) : drawn;
}

/* Whether a group's rows, from `start` to `end` in the scroll element's
   content, meet its view or lie within OVERSCAN rows of it. */
function inReachOfView(scroller: HTMLElement, start: number, end: number): boolean {
  const reach = OVERSCAN * ESTIMATED_ROW_PX;
  return end > scroller.scrollTop - reach && start < scroller.scrollTop + scroller.clientHeight + reach;
}

/* Holds the height of the rows the list doesn't draw. Each row's own hairline
   is part of its measured height. */
function Gap({ height }: { height: number }) {
  return <div aria-hidden="true" style={{ height }} />;
}

/* A group's rows in the Library list, as a list. A long list draws only the
   rows in view, measured, so a row that grows (a "You asked" line, a folder
   page's path) moves the rows below it. A group that lies wholly away from
   the view draws none of them. Gaps stand in for the rows it skips, so the
   rows it draws stay the list's own children. The row that holds focus, and
   the row on each side of it, stay drawn while it scrolls away, and while the
   list grows into windowing, so focus isn't lost with it, until focus moves
   to another part of the scroll element. */
export function LibraryRows<T>({ items, keyOf, pageIdOf, windowed, renderRow, estimateRowPx, scroller, ref, ...list }: LibraryRowsProps<T>) {
  const box = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /* Where the list starts in the scroll element's content, under the
     notices, the groups above it and its own group's bar. */
  const [scrollMargin, setScrollMargin] = useState(0);
  /* Whether the group lies near enough to the view to draw the rows in view. */
  const [inReach, setInReach] = useState(true);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [revealing, setRevealing] = useState<Reveal | null>(null);
  const indexOf = useMemo(() => new Map(items.map((item, index) => [keyOf(item), index])), [items, keyOf]);
  /* The key of each page's row, by the page's id. */
  const pageKeys = useMemo(() => new Map(items.flatMap(item => {
    const pageId = pageIdOf(item);
    return pageId === null ? [] : [[pageId, keyOf(item)] as const];
  })), [items, keyOf, pageIdOf]);
  const kept = keptRows(items.length, focusedKey === null ? undefined : indexOf.get(focusedKey),
    revealing ? indexOf.get(revealing.key) : undefined);
  const getItemKey = useCallback((index: number) => keyOf(items[index]), [items, keyOf]);
  const estimateSize = useCallback((index: number) => estimateRowPx(items[index]), [items, estimateRowPx]);
  /* The compiler skips this component, as the virtualizer needs: the instance
     keeps state that memoized reads of it would hide. Rows read nothing from it
     but their measuring ref. */
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: items.length,
    enabled: windowed,
    getScrollElement: () => scroller,
    /* The virtualizer scrolls its element to this offset when it takes it,
       so the render that turns windowing on, as a list grows past
       DRAW_EVERY_ROW_UP_TO, keeps the view where the user had scrolled it. A
       pill switch keeps the scroll element where it was, so the new pill's
       list takes that place too. */
    initialOffset: () => scroller?.scrollTop ?? 0,
    /* The scroll element's size as the virtualizer reads it, until it
       measures the element in a layout effect. Without it, the render that
       turns windowing on, as a list grows past DRAW_EVERY_ROW_UP_TO, has no
       range and draws no row, so the row that holds focus unmounts. */
    initialRect: scroller ? { width: scroller.clientWidth, height: scroller.clientHeight } : undefined,
    estimateSize,
    getItemKey,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor: range => rowsToDraw(inReach ? range : null, kept),
  });
  const drawn = virtualizer.getVirtualItems();

  /* The list's own top in the scroll element is where its rows start, even
     while it draws none. `drawn` is a new list on each render, since the
     range extractor is, so this measures again after every render: a notice
     that appears above the list renders the list too. */
  useLayoutEffect(() => {
    const element = listRef.current;
    if (!windowed || !scroller || !element || !items.length) return;
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
    const margin = Math.round(top);
    if (margin !== scrollMargin) setScrollMargin(margin);
  }, [windowed, scroller, items.length, scrollMargin, drawn]);
  /* The virtualizer keeps a group that lies wholly above the view at its own
     end, so without this the group would draw its last screenful of rows, and
     a group below the view its first rows. It renders again only when its
     range or its scrolling state changes, so a scroll that carries the group
     into reach or out of it renders the list here. Read again after every
     render, through `drawn`, as rows measured or a margin moved change the
     group's span. */
  useLayoutEffect(() => {
    if (!windowed || !scroller) return;
    const check = () => setInReach(inReachOfView(scroller, scrollMargin, scrollMargin + virtualizer.getTotalSize()));
    check();
    scroller.addEventListener('scroll', check, { passive: true });
    return () => scroller.removeEventListener('scroll', check);
  }, [windowed, scroller, scrollMargin, virtualizer, drawn]);

  useImperativeHandle(ref, () => ({
    reveal(pageId, then) {
      const key = pageKeys.get(pageId);
      if (key === undefined) return false;
      const row = rowIn(box.current, key);
      if (row) then(row);
      else setRevealing({ key, then });
      return true;
    },
  }), [pageKeys]);
  useLayoutEffect(() => {
    if (!revealing) return;
    const row = rowIn(box.current, revealing.key);
    /* A list whose scroll element had no size when it rendered draws its
       first rows one render later, once the virtualizer measures the element
       in a layout effect. A reveal asked before that render waits for it. */
    if (!row && !drawn.length && virtualizer.scrollRect?.height) return;
    setRevealing(null);
    revealing.then(row);
  }, [revealing, drawn, virtualizer]);

  /* The props a row spreads: its key, its page's id when it shows a page,
     and its place among the group's rows. */
  const rowProps = (item: T, index: number): RowProps => {
    const pageId = pageIdOf(item);
    return {
      'data-row-key': keyOf(item), ...pageId !== null && { 'data-page-id': pageId },
      'aria-setsize': items.length, 'aria-posinset': index + 1,
    };
  };
  let rows: ReactElement[];
  if (!windowed) {
    rows = items.map((item, index) => <DrawnRow key={keyOf(item)} item={item} row={rowProps(item, index)} render={renderRow} />);
  } else {
    rows = [];
    let end = scrollMargin;
    for (const item of drawn) {
      if (item.start > end) rows.push(<Gap key={'gap:' + item.key} height={item.start - end} />);
      const shown = items[item.index];
      rows.push(<DrawnRow key={item.key as string} item={shown} render={renderRow}
        row={{ ...rowProps(shown, item.index), 'data-index': item.index, ref: virtualizer.measureElement }} />);
      end = item.end;
    }
    const listEnd = scrollMargin + virtualizer.getTotalSize();
    if (listEnd > end) rows.push(<Gap key="gap:end" height={listEnd - end} />);
  }
  /* Recorded in a short list too, so the row keeps focus when the list grows
     past DRAW_EVERY_ROW_UP_TO. Focus that moves elsewhere in the scroll
     element, such as to another group's rows or a group bar, lets the row
     go. Focus that leaves for a menu or a dialog the row opened, which draw
     outside the scroll element, keeps it, so focus can come back to it. */
  return <div ref={box} onFocus={event => {
    const key = event.target.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey;
    if (key && key !== focusedKey) setFocusedKey(key);
  }} onBlur={event => {
    const next = event.relatedTarget;
    if (focusedKey !== null && next instanceof Node && scroller?.contains(next) && !box.current?.contains(next)) setFocusedKey(null);
  }}>
    <div ref={listRef} role="list" {...list}>{rows}</div>
  </div>;
}
