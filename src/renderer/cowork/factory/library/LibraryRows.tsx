import {
  useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type Ref,
} from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import type { PageSummary } from './pages';

/* Up to this many rows in the whole Library list, each group draws every row.
   Above it, each group draws its rows in view and OVERSCAN rows past each
   edge. A short list costs little to draw whole, and a document with no
   layout, such as happy-dom's, gives the virtualizer no height to fill. */
export const DRAW_EVERY_ROW_UP_TO = 100;
const OVERSCAN = 8;
/* A dense row's one 40px line, until the row is measured. A row with a gray
   second line measures taller. */
export const ESTIMATED_ROW_PX = 40;
const estimateRow = () => ESTIMATED_ROW_PX;

/* What a row spreads onto its element: the id of the page it shows, and in a
   windowed list the index and ref that measure it. */
export interface RowProps {
  'data-page-id': string;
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

interface LibraryRowsProps extends Omit<ComponentProps<'div'>, 'children' | 'ref'> {
  pages: readonly PageSummary[];
  /* Draws only the rows in view, as the whole list holds more than
     DRAW_EVERY_ROW_UP_TO rows. */
  windowed: boolean;
  renderRow: (page: PageSummary, row: RowProps) => ReactElement;
  /* The element that scrolls the list. The parent holds it as state, not a
     ref: a parent's ref attaches after this list's first layout effects, so
     only a render can hand the virtualizer an element that mounts with it. */
  scroller: HTMLElement | null;
  ref?: Ref<LibraryRowsHandle>;
}

interface Reveal {
  pageId: string;
  then: (row: HTMLElement | null) => void;
}

function rowIn(box: HTMLElement | null, pageId: string): HTMLElement | null {
  return box?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(pageId)}"]`) ?? null;
}

/* The rows in view, plus the rows the list keeps drawn, in index order. */
function rowsToDraw(range: Range, kept: readonly number[]): number[] {
  const drawn = defaultRangeExtractor(range);
  const missing = kept.filter(index => !drawn.includes(index));
  return missing.length ? [...drawn, ...missing].sort((a, b) => a - b) : drawn;
}

/* Holds the height of the rows the list doesn't draw. Each row's own hairline
   is part of its measured height. */
function Gap({ height }: { height: number }) {
  return <div aria-hidden="true" style={{ height }} />;
}

/* A group's rows in the Library list, as a list. A long list draws only the
   rows in view, measured, so a row that grows (a "You asked" line, a folder
   page's path) moves the rows below it. Gaps stand in for the rows it skips,
   so the rows it draws stay the list's own children. The row that holds focus
   stays drawn while it scrolls away, and while the list grows into windowing,
   so focus isn't lost with it. */
export function LibraryRows({ pages, windowed, renderRow, scroller, ref, ...list }: LibraryRowsProps) {
  const box = useRef<HTMLDivElement>(null);
  /* Where the list starts in the scroll element's content, under the
     notices, the groups above it and its own group's bar. */
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [revealing, setRevealing] = useState<Reveal | null>(null);
  const indexOf = useMemo(() => new Map(pages.map((page, index) => [page.page_id, index])), [pages]);
  const kept = [focusedId, revealing?.pageId].flatMap(id => {
    const index = id ? indexOf.get(id) : undefined;
    return index === undefined ? [] : [index];
  });
  const getItemKey = useCallback((index: number) => pages[index].page_id, [pages]);
  /* The compiler skips this component, as the virtualizer needs: the instance
     keeps state that memoized reads of it would hide. Rows read nothing from it
     but their measuring ref. */
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: pages.length,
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
    estimateSize: estimateRow,
    getItemKey,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor: range => rowsToDraw(range, kept),
  });
  const drawn = virtualizer.getVirtualItems();

  /* The first drawn row sits under the gap that stands for the rows above it,
     so its place in the scroll element, less that gap, is where the list
     starts. `drawn` is a new list on each render, since the range extractor
     is, so this measures again after every render: a notice that appears
     above the list renders the list too. */
  useLayoutEffect(() => {
    const first = drawn[0];
    const row = first && virtualizer.elementsCache.get(first.key);
    if (!windowed || !scroller || !row) return;
    const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
    const margin = Math.round(top - (first.start - scrollMargin));
    if (margin !== scrollMargin) setScrollMargin(margin);
  }, [scroller, drawn, virtualizer, windowed, scrollMargin]);

  useImperativeHandle(ref, () => ({
    reveal(pageId, then) {
      if (!indexOf.has(pageId)) return false;
      const row = rowIn(box.current, pageId);
      if (row) then(row);
      else setRevealing({ pageId, then });
      return true;
    },
  }), [indexOf]);
  useLayoutEffect(() => {
    if (!revealing) return;
    const row = rowIn(box.current, revealing.pageId);
    /* A list whose scroll element had no size when it rendered draws its
       first rows one render later, once the virtualizer measures the element
       in a layout effect. A reveal asked before that render waits for it. */
    if (!row && !drawn.length && virtualizer.scrollRect?.height) return;
    setRevealing(null);
    revealing.then(row);
  }, [revealing, drawn, virtualizer]);

  let rows: ReactElement[];
  if (!windowed) rows = pages.map(page => renderRow(page, { 'data-page-id': page.page_id }));
  else {
    rows = [];
    let end = scrollMargin;
    for (const item of drawn) {
      if (item.start > end) rows.push(<Gap key={'gap:' + item.key} height={item.start - end} />);
      const page = pages[item.index];
      rows.push(renderRow(page, { 'data-page-id': page.page_id, 'data-index': item.index, ref: virtualizer.measureElement }));
      end = item.end;
    }
    const listEnd = scrollMargin + virtualizer.getTotalSize();
    if (listEnd > end) rows.push(<Gap key="gap:end" height={listEnd - end} />);
  }
  /* Recorded in a short list too, so the row keeps focus when the list grows
     past DRAW_EVERY_ROW_UP_TO. */
  return <div ref={box} onFocus={event => {
    const id = event.target.closest<HTMLElement>('[data-page-id]')?.dataset.pageId;
    if (id && id !== focusedId) setFocusedId(id);
  }}>
    <div role="list" {...list}>{rows}</div>
  </div>;
}
