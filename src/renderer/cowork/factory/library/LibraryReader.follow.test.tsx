import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, type RenderResult } from '@testing-library/react';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));

import { LibraryReader } from './LibraryReader';

/* A page of one-line paragraphs, each on the odd file line it names. */
function paragraphs(): string {
  const lines: string[] = [];
  for (let n = 1; n <= 59; n += 2) lines.push(`Paragraph on line ${n}.`, '');
  return lines.join('\n');
}
const PAGE = paragraphs();
const NEW_VERSION = `Two new lines.\n\n${PAGE}`;

function loadPage(): Promise<null> {
  return Promise.resolve(null);
}

/* How far the page's header, with its status lines, pushes the page's blocks
   down. A test grows it to stand for a status line that arrives after a new
   version renders. */
let headerHeight = 0;

/* happy-dom lays nothing out: give every [data-line] block a top at 20px per
   file line below the header and a height of 20px, the scroll container a
   top of 0 and a height of 20px, and a fixed scrollHeight. */
function layOut() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const line = Number(this.getAttribute('data-line') || 0);
    const container = this.closest('.library-reader') as HTMLElement | null;
    const isView = this.classList.contains('library-reader');
    const top = isView ? 0 : headerHeight + line * 20 - (container?.scrollTop ?? 0);
    return { top, bottom: top + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(5000);
}

/* One ResizeObserver the reader made: the call it makes on a resize, the
   elements it watches, and whether it still calls back. */
interface WatchedLayout {
  notify: () => void;
  observed: Set<Element>;
  connected: boolean;
}
const observers: WatchedLayout[] = [];

class FakeResizeObserver {
  private readonly watched: WatchedLayout;
  constructor(notify: () => void) {
    this.watched = { notify, observed: new Set(), connected: true };
    observers.push(this.watched);
  }
  observe(element: Element) { this.watched.observed.add(element); }
  unobserve(element: Element) { this.watched.observed.delete(element); }
  disconnect() {
    this.watched.connected = false;
    this.watched.observed.clear();
  }
}

beforeEach(() => {
  headerHeight = 0;
  layOut();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  observers.length = 0;
});

interface OpenReader {
  view: RenderResult;
  pane: HTMLElement;
  column: HTMLElement;
}

/* What the host passes the reader besides the page's text. */
interface Shown {
  visible?: boolean;
  pageId?: string;
  line?: number | null;
}

function show(text: string, { visible = true, pageId = 'pg', line = null }: Shown = {}) {
  return <LibraryReader pageId={pageId} text={text} visible={visible} line={line} loadPage={loadPage}
    header={<p role="status">Start work saved version 4.</p>} />;
}

/* Opens the page, scrolls line 31's paragraph to the top of the view, and
   renders a new version that adds two lines above it. */
function readThroughNewVersion(): OpenReader {
  const view = render(show(PAGE));
  const pane = view.container.querySelector('.library-reader') as HTMLElement;
  const column = pane.querySelector('.library-reader-column') as HTMLElement;
  pane.scrollTop = 31 * 20;
  fireEvent.scroll(pane);
  view.rerender(show(NEW_VERSION));
  return { view, pane, column };
}

/* The observers that follow the reader's text column, which holds the
   header and the page. */
function followers(column: Element): WatchedLayout[] {
  return observers.filter(watched => watched.connected && watched.observed.has(column));
}

/* The header grows by `by` pixels, and each observer still watching the
   column hears of it. */
function growHeader(column: Element, by: number) {
  headerHeight += by;
  act(() => followers(column).forEach(watched => watched.notify()));
}

describe('LibraryReader follows its place while the layout settles after a new version', () => {
  it('watches the text column once a new version renders, and keeps the block in view at its offset as the header grows', () => {
    const view = render(show(PAGE));
    const pane = view.container.querySelector('.library-reader') as HTMLElement;
    const column = pane.querySelector('.library-reader-column') as HTMLElement;
    pane.scrollTop = 31 * 20;
    fireEvent.scroll(pane);
    expect(followers(column)).toEqual([]);

    view.rerender(show(NEW_VERSION));
    const block = pane.querySelector('[data-line="33"]') as HTMLElement;
    expect(block).toHaveTextContent('Paragraph on line 31.');
    expect(pane.scrollTop).toBe(33 * 20);
    expect(followers(column)).toHaveLength(1);

    growHeader(column, 30);
    expect(pane.scrollTop).toBe(33 * 20 + 30);
    expect(block.getBoundingClientRect().top).toBe(0);
  });

  const SCROLL_KEYS = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ', 'Tab'];
  const USER_INPUTS: { input: string; send: (pane: HTMLElement) => void }[] = [
    { input: 'a wheel turn over the page', send: pane => fireEvent.wheel(pane.querySelector('[data-line="33"]')!) },
    { input: 'a press on the scroll bar', send: pane => fireEvent.pointerDown(pane) },
    ...SCROLL_KEYS.map(key => ({
      input: `the ${JSON.stringify(key)} key`,
      send: (pane: HTMLElement) => fireEvent.keyDown(pane.querySelector('[data-line="33"]')!, { key }),
    })),
  ];

  it.each(USER_INPUTS)('stops following at $input, and leaves the view where the user puts it', ({ send }) => {
    const { pane, column } = readThroughNewVersion();
    const [follower] = followers(column);
    send(pane);
    expect(follower.connected).toBe(false);

    pane.scrollTop = 500;
    growHeader(column, 30);
    expect(pane.scrollTop).toBe(500);
  });

  it('keeps following through a key that scrolls nothing', () => {
    const { pane, column } = readThroughNewVersion();
    fireEvent.keyDown(pane.querySelector('[data-line="33"]')!, { key: 'Shift' });
    expect(followers(column)).toHaveLength(1);
    growHeader(column, 30);
    expect(pane.scrollTop).toBe(33 * 20 + 30);
  });

  const LEAVES: { leave: string; go: (reader: OpenReader) => void }[] = [
    { leave: 'hides', go: ({ view }) => view.rerender(show(NEW_VERSION, { visible: false })) },
    { leave: 'shows another page', go: ({ view }) => view.rerender(show('Other body.\n', { pageId: 'pg_other' })) },
    { leave: 'opens at a line the host chooses', go: ({ view }) => view.rerender(show(NEW_VERSION, { line: 21 })) },
    { leave: 'unmounts', go: ({ view }) => view.unmount() },
  ];

  it.each(LEAVES)('disconnects the follower when the reader $leave', ({ go }) => {
    const reader = readThroughNewVersion();
    const [follower] = followers(reader.column);
    go(reader);
    expect(follower.connected).toBe(false);
    expect(followers(reader.column)).toEqual([]);
  });
});
