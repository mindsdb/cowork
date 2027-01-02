import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrayAnchor, TrayNote, TraySendRow } from '../../../../shared/factory-contract';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));
const readWriter = vi.hoisted(() => vi.fn<typeof import('./threadModel').readPassageWriter>());
vi.mock('./threadModel', async importActual => ({
  ...await importActual<typeof import('./threadModel')>(), readPassageWriter: readWriter,
}));
vi.mock('../capture/captureStore', async importActual => ({
  ...await importActual<typeof import('../capture/captureStore')>(), openCapture: vi.fn(),
}));

import { openCapture } from '../capture/captureStore';
import { anchorFromRange, readRenderedSegments, readRenderedText, resolveAnchor } from './anchorResolver';
import { LibraryReader, type LibraryPageText } from './LibraryReader';
import { TRAY_MARK, TRAY_MARK_LIFT, TRAY_MARK_NUMBER, TRAY_PENDING, trayMarkLayer } from './trayMarks';
import type { TrayPlacements } from './trayModel';
import type { NewSession } from '../subSessions/newSession';
import type { ReaderTray } from './trayReader';
import { offsetsToRange, rangeToOffsets } from './traySelection';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

function page(html: string): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  document.body.append(container);
  return container;
}

/* The `index`th text node under `root`, in document order. */
function textNode(root: Node, index: number): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  for (let at = 0; at < index; at += 1) node = walker.nextNode();
  return node as Text;
}

function rangeOver(start: [Node, number], end: [Node, number]): Range {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return range;
}

const words = (value: string) => value.replace(/\s+/g, ' ').trim();

const PAGE_HTML = [
  '<h1 data-line="1">Login flake</h1>',
  '<p data-line="3">17 of 20 runs passed. In the three that failed, <strong>every failure</strong> follows a login\n response.</p>',
  '<div class="anton-code-block-header">js Copy</div>',
  '<pre data-line="5"><code>const   a = 1;</code></pre>',
  '<p data-line="7">Part <em>b</em>is done.</p>',
].join('');

const HIGHLIGHT_KEYS = '{Meta>}{Shift>}h{/Shift}{/Meta}';
const NOTE_KEYS = '{Meta>}{Shift>}n{/Shift}{/Meta}';

describe('the selection mapper', () => {
  const cases: { name: string; range: (root: HTMLElement) => Range; quote: string }[] = [
    { name: 'a whole word inside one text node', quote: 'runs',
      range: root => rangeOver([textNode(root, 1), 9], [textNode(root, 1), 13]) },
    { name: 'a passage across inline markup', quote: 'failed, every failure follows',
      range: root => rangeOver([textNode(root, 1), 40], [textNode(root, 3), 8]) },
    { name: 'edges inside words, which cut them', quote: 'ery failure fol',
      range: root => rangeOver([textNode(root, 2), 2], [textNode(root, 3), 4]) },
    { name: 'a passage across blocks and a skipped code header', quote: 'response. const a = 1;',
      range: root => rangeOver([textNode(root, 3), 18], [textNode(root, 5), 14]) },
    { name: 'a word split by an inline element with no space', quote: 'bis',
      range: root => rangeOver([textNode(root, 7), 0], [textNode(root, 8), 2]) },
  ];

  it.each(cases)('round-trips $name through resolveAnchor', ({ range, quote }) => {
    const root = page(PAGE_HTML);
    const { rendered, segments } = readRenderedSegments(root);
    const offsets = rangeToOffsets(segments, range(root))!;
    expect(rendered.text.slice(offsets.start, offsets.end)).toBe(quote);
    const anchor = anchorFromRange(rendered, offsets, { page_id: 'pg', version: 3 });
    expect(anchor).toMatchObject({ page_id: 'pg', version: 3, quote });
    const found = resolveAnchor(anchor, rendered);
    expect(found).toMatchObject({ outcome: 'found', start: offsets.start, end: offsets.end });
    /* The range back covers the same words; between blocks it also spans
       what the rendered text leaves out, such as a code card's header. */
    const back = offsetsToRange(segments, found as { start: number; end: number })!;
    expect(rangeToOffsets(segments, back)).toEqual(offsets);
    expect(words(back.toString())).toContain(quote.split(' ')[0]);
  });

  it('reads the same rendered text as readRenderedText', () => {
    const root = page(PAGE_HTML);
    expect(readRenderedSegments(root).rendered).toEqual(readRenderedText(root));
  });

  it('maps a selection of only text the rendered text leaves out to nothing', () => {
    const root = page(PAGE_HTML);
    const header = root.querySelector('.anton-code-block-header')!;
    const { segments } = readRenderedSegments(root);
    expect(rangeToOffsets(segments, rangeOver([header.firstChild!, 0], [header.firstChild!, 7]))).toBeNull();
    expect(offsetsToRange(segments, { start: 0, end: 0 })).toBeNull();
  });
});

describe('tray marks', () => {
  function markOver(root: HTMLElement, quote: string): Range {
    const { rendered, segments } = readRenderedSegments(root);
    const start = rendered.text.indexOf(quote);
    return offsetsToRange(segments, { start, end: start + quote.length })!;
  }

  it('leave the rendered text and the DOM text as they were, without the Highlight API', () => {
    const root = page(PAGE_HTML);
    const before = readRenderedText(root);
    const text = root.textContent;
    const layer = trayMarkLayer();
    layer.paint([markOver(root, 'every failure')], markOver(root, 'is done.'));
    expect(root.querySelector('[data-line="3"]')).toHaveClass(TRAY_MARK);
    expect(root.querySelector('[data-line="7"]')).toHaveClass(TRAY_PENDING);
    expect(root.querySelector('mark')).toBeNull();
    expect(readRenderedText(root)).toEqual(before);
    expect(root.textContent).toBe(text);
    layer.clear();
    expect(root.querySelector(`.${TRAY_MARK}, .${TRAY_PENDING}`)).toBeNull();
  });

  it('paint named highlights where the Highlight API exists, and leave the DOM alone', () => {
    class FakeHighlight extends Set<Range> {}
    const registry = new Map<string, FakeHighlight>();
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights: registry });
    const root = page(PAGE_HTML);
    const html = root.innerHTML;
    const before = readRenderedText(root);
    const left = trayMarkLayer();
    const right = trayMarkLayer();
    const passage = markOver(root, 'every failure');
    left.paint([passage], null);
    right.paint([markOver(root, 'runs passed')], markOver(root, 'Part'));
    expect(registry.get(TRAY_MARK)?.size).toBe(2);
    expect(registry.get(TRAY_PENDING)?.size).toBe(1);
    expect(root.innerHTML).toBe(html);
    expect(readRenderedText(root)).toEqual(before);
    right.clear();
    expect([...registry.get(TRAY_MARK)!]).toEqual([passage]);
    expect(registry.has(TRAY_PENDING)).toBe(false);
    left.clear();
    expect(registry.size).toBe(0);
  });
});

const TEXT = '# Login flake\n\n17 of 20 runs passed. Every failure follows a login response.\n\nPart b is done.\n';

function anchor(quote: string, blockLine: number, more: Partial<TrayAnchor> = {}): TrayAnchor {
  return { page_id: 'pg', version: 3, block_line: blockLine, quote, end_quote: null, prefix: '', suffix: '', ...more };
}

function note(id: string, at: TrayAnchor, text: string | null = null): TrayNote {
  return { note_id: id, page_id: at.page_id, project_id: 'auth', anchor: at, note: text, created_at: '2026-12-05T22:00:00Z' };
}

function fakeTray(more: Partial<ReaderTray> = {}): ReaderTray {
  return {
    pageId: 'pg', connected: true, notes: [], onHighlight: vi.fn(async () => true), onNote: vi.fn(async () => true),
    onToggle: vi.fn(), onSend: vi.fn(), onPlaced: vi.fn(), ...more,
  };
}

const noPage = () => Promise.resolve(null);

function readerOf(container: HTMLElement): HTMLElement {
  return container.querySelector('.library-reader') as HTMLElement;
}

/* The page body inside the reader, which readRenderedText reads. The reader's
   column holds the host's header, when it passes one, and then the body. */
function bodyOf(container: HTMLElement): HTMLElement {
  return readerOf(container).querySelector('.library-reader-column')!.lastElementChild as HTMLElement;
}

/* A promise and the function that settles it. */
function later<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>(resolve => { settle = resolve; });
  return { promise, settle };
}

/* Selects `quote` in the reader, as a drag across it would. */
function select(container: HTMLElement, quote: string) {
  const body = bodyOf(container);
  const { rendered, segments } = readRenderedSegments(body);
  const start = rendered.text.indexOf(quote);
  const range = offsetsToRange(segments, { start, end: start + quote.length })!;
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function lastPlaced(tray: ReaderTray): TrayPlacements {
  return vi.mocked(tray.onPlaced).mock.calls.at(-1)![0];
}

describe('the reader with a tray', () => {
  it('marks each note it finds, holds back changed and removed ones, and names the version it placed them on', () => {
    const tray = fakeTray({
      notes: [
        note('n1', anchor('runs passed', 3)),
        note('n2', anchor('Part b', 3)),
        note('n3', anchor('no longer here', 3, { prefix: 'Login flake 17 of 20 runs passed' })),
        note('n4', anchor('gone entirely', 3)),
      ],
    });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const placed = lastPlaced(tray);
    expect(placed.pageId).toBe('pg');
    expect(placed.version).toBe(3);
    expect(placed.byNote.get('n1')).toMatchObject({ outcome: 'found', line: 3 });
    expect(placed.byNote.get('n2')).toMatchObject({ outcome: 'moved', line: 5 });
    expect(placed.byNote.get('n3')).toEqual({ outcome: 'changed' });
    expect(placed.byNote.get('n4')).toEqual({ outcome: 'removed' });
    expect(container.querySelector('[data-line="3"]')).toHaveClass(TRAY_MARK);
    expect(container.querySelector('[data-line="5"]')).toHaveClass(TRAY_MARK);
    expect(container.querySelector('[data-line="1"]')).not.toHaveClass(TRAY_MARK);
  });

  it('leaves the page text readRenderedText reads as it was with marks drawn', () => {
    const bare = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} />);
    const without = readRenderedText(bodyOf(bare.container));
    bare.unmount();
    const tray = fakeTray({ notes: [note('n1', anchor('runs passed', 3))] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    expect(container.querySelector(`.${TRAY_MARK}`)).not.toBeNull();
    expect(readRenderedText(bodyOf(container))).toEqual(without);
  });

  it('numbers each mark with its row’s number in a layer outside the page text', () => {
    const bare = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} />);
    const without = readRenderedText(bodyOf(bare.container));
    const bareText = bodyOf(bare.container).textContent;
    bare.unmount();
    const tray = fakeTray({
      notes: [note('n1', anchor('runs passed', 3)), note('n2', anchor('gone entirely', 3)), note('n3', anchor('Part b', 5))],
    });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const numbers = Array.from(container.querySelectorAll(`.${TRAY_MARK_NUMBER}`));
    expect(numbers.map(number => number.textContent)).toEqual(['1', '3']);
    const layer = numbers[0].parentElement!;
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(bodyOf(container).contains(layer)).toBe(false);
    expect(readerOf(container).contains(layer)).toBe(true);
    expect(readRenderedText(bodyOf(container))).toEqual(without);
    expect(bodyOf(container).textContent).toBe(bareText);
  });

  it('keeps each sent passage’s tray number after its underline, outside the page text', () => {
    const bare = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} />);
    const without = readRenderedText(bodyOf(bare.container));
    bare.unmount();
    const passage = (noteId: string, at: TrayAnchor, number: number) =>
      ({ note_id: noteId, anchor: at, line: at.block_line, resolved_version: 3, number });
    const sent: TraySendRow = {
      send_id: 'snd_' + 'a'.repeat(32), page_id: 'pg', project_id: 'auth', session_id: 'build-1', agent_name: 'build-1',
      state: 'read', reason: null, note_count: 2, created_at: '2026-12-05T22:00:00Z', updated_at: '2026-12-05T22:00:00Z',
      read_at: '2026-12-05T22:01:00Z', answered_at: null, resolved_at: null, reply: null, answered_version: null,
      closed: false, notes: [], work_item_id: null, sent_notes: [], sent_message: null,
      passages: [passage('n7', anchor('runs passed', 3), 4), passage('n8', anchor('Part b', 5), 2)],
    };
    const returned: TraySendRow = {
      ...sent, send_id: 'snd_' + 'b'.repeat(32), state: 'returned', passages: [passage('n9', anchor('login response', 3), 6)],
    };
    const tray = fakeTray({ notes: [note('n1', anchor('Every failure', 3))], sends: [sent, returned] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const numbers = Array.from(container.querySelectorAll<HTMLElement>(`.${TRAY_MARK_NUMBER}`));
    /* The tray note's own number, then the sent passages' tray numbers;
       a send that came back draws none. */
    expect(numbers.map(number => [number.textContent, number.dataset.sent])).toEqual([['1', undefined], ['4', ''], ['2', '']]);
    /* Each open send's passage it found, by its line on this version, for a Retry. */
    expect(lastPlaced(tray).sent).toEqual(new Map([['n7', 3], ['n8', 5]]));
    expect(bodyOf(container).contains(numbers[1])).toBe(false);
    expect(readRenderedText(bodyOf(container))).toEqual(without);
  });

  it('places the numbers again when the page’s lines wrap anew', () => {
    /* happy-dom lays nothing out, so the mark's last line box and the
       observer that reports a new width are both stand-ins. */
    const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = [];
      constructor(public callback: ResizeObserverCallback) { observers.push(this); }
      observe(target: Element) { this.targets.push(target); }
      unobserve() {}
      disconnect() { this.targets = []; }
    });
    let lineEnd = 240;
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() =>
      [{ left: lineEnd - 60, right: lineEnd, top: 40, bottom: 58, width: 60, height: 18 }] as unknown as DOMRectList);
    const tray = fakeTray({ notes: [note('n1', anchor('runs passed', 3))] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const number = () => container.querySelector<HTMLElement>(`.${TRAY_MARK_NUMBER}`)!;
    expect(number().style).toMatchObject({ left: '240px', top: '40px' });
    lineEnd = 90;
    act(() => {
      for (const observer of observers) {
        if (observer.targets.includes(bodyOf(container))) observer.callback([], observer as unknown as ResizeObserver);
      }
    });
    expect(number().style).toMatchObject({ left: '90px', top: '40px' });
  });

  it('places the numbers again when the header above the page moves it', () => {
    /* A header that grows, as when an alert shows in it, moves the page
       down in the reader's column without a new size for the page. */
    const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = [];
      constructor(public callback: ResizeObserverCallback) { observers.push(this); }
      observe(target: Element) { this.targets.push(target); }
      unobserve() {}
      disconnect() { this.targets = []; }
    });
    let lineTop = 40;
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() =>
      [{ left: 180, right: 240, top: lineTop, bottom: lineTop + 18, width: 60, height: 18 }] as unknown as DOMRectList);
    const tray = fakeTray({ notes: [note('n1', anchor('runs passed', 3))] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray}
      header={<header>Login flake</header>} />);
    const number = () => container.querySelector<HTMLElement>(`.${TRAY_MARK_NUMBER}`)!;
    expect(number().style.top).toBe('40px');
    lineTop = 76;
    const column = bodyOf(container).parentElement!;
    act(() => {
      for (const observer of observers) {
        if (observer.targets.includes(column)) observer.callback([], observer as unknown as ResizeObserver);
      }
    });
    expect(number().style.top).toBe('76px');
  });

  it.each([
    ['the leading less 0.75 px', '21px', 17, '3.25px'],
    ['none for a leading under 0.75 px, as on a title', '26.4px', 26, '0px'],
    ['none for a line height under the glyph box', '15px', 17, '0px'],
    ['none for a line height of normal', 'normal', 17, '0px'],
    ['none for a glyph box with no height', '21px', 0, '0px'],
  ])('names the lift tray.css raises each number by: %s', (_name, lineHeight, height, lift) => {
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() =>
      [{ left: 180, right: 240, top: 40, bottom: 40 + height, width: 60, height }] as unknown as DOMRectList);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ lineHeight }) as CSSStyleDeclaration);
    const tray = fakeTray({ notes: [note('n1', anchor('runs passed', 3))] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const number = container.querySelector<HTMLElement>(`.${TRAY_MARK_NUMBER}`)!;
    expect(number.style.getPropertyValue(TRAY_MARK_LIFT)).toBe(lift);
  });

  it('draws a mark again after the nodes under it are replaced', async () => {
    const tray = fakeTray({ notes: [note('n1', anchor('Part b', 5))] });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const block = container.querySelector('[data-line="5"]')!;
    expect(block).toHaveClass(TRAY_MARK);
    block.classList.remove(TRAY_MARK);
    block.replaceChildren(document.createTextNode('Part b is done.'));
    await waitFor(() => expect(block).toHaveClass(TRAY_MARK));
  });

  it('highlights the selection with ⌘⇧H and opens the note box with ⌘⇧N, naming the version it shows', async () => {
    const user = userEvent.setup();
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const pane = readerOf(container);
    expect(pane).toHaveAttribute('data-reader-tray');
    pane.focus();
    select(container, 'runs passed');
    await user.keyboard(HIGHLIGHT_KEYS);
    expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({
      page_id: 'pg', version: 3, block_line: 3, quote: 'runs passed', end_quote: null,
      prefix: 'Login flake 17 of 20 ', suffix: '. Every failure follows a login ',
    }));
    await waitFor(() => expect(window.getSelection()?.isCollapsed).toBe(true));

    select(container, 'Every failure');
    await user.keyboard(NOTE_KEYS);
    const box = screen.getByRole('dialog', { name: 'Note on the selection' });
    expect(within(box).getByText('Every failure')).toBeInTheDocument();
    const add = within(box).getByRole('button', { name: 'Add note' });
    expect(add).toBeDisabled();
    const field = within(box).getByRole('textbox', { name: 'Note' });
    expect(field).toHaveFocus();
    await user.type(field, 'Is this only on staging? h n ]');
    expect(tray.onHighlight).toHaveBeenCalledTimes(1);
    expect(tray.onToggle).not.toHaveBeenCalled();
    await user.click(add);
    expect(tray.onNote).toHaveBeenCalledWith(expect.objectContaining({ quote: 'Every failure', version: 3 }),
      'Is this only on staging? h n ]');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pane).toHaveFocus();
  });

  it('keeps the note box open with its text when the note could not be saved, and closes it on Escape', async () => {
    const user = userEvent.setup();
    const tray = fakeTray({ onNote: vi.fn(async () => false) });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    readerOf(container).focus();
    select(container, 'Part b');
    await user.keyboard(NOTE_KEYS);
    const field = screen.getByRole('textbox', { name: 'Note' });
    await user.type(field, 'Why?');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
    expect(field).toHaveValue('Why?');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(readerOf(container)).toHaveFocus();
  });

  it('keeps a selection made while a highlight saves', async () => {
    const user = userEvent.setup();
    const saving = later<boolean>();
    const tray = fakeTray({ onHighlight: vi.fn(() => saving.promise) });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    readerOf(container).focus();
    select(container, 'runs passed');
    await user.keyboard(HIGHLIGHT_KEYS);
    expect(window.getSelection()?.isCollapsed).toBe(false);
    select(container, 'Part b');
    await act(async () => { saving.settle(true); });
    expect(window.getSelection()?.toString()).toBe('Part b');
  });

  it('leaves the selection and focus alone when a note saves after its box closed', async () => {
    const user = userEvent.setup();
    const saving = later<boolean>();
    const tray = fakeTray({ onNote: vi.fn(() => saving.promise) });
    const { container } = render(<>
      <input aria-label="Search" />
      <LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />
    </>);
    readerOf(container).focus();
    select(container, 'Part b');
    await user.keyboard(NOTE_KEYS);
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Why?');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();
    select(container, 'runs passed');
    await act(async () => { saving.settle(true); });
    expect(search).toHaveFocus();
    expect(window.getSelection()?.toString()).toBe('runs passed');
  });

  it('turns h, n and the selection toolbar off while Cowork reconnects', async () => {
    const user = userEvent.setup();
    const tray = fakeTray({ connected: false });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    readerOf(container).focus();
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(screen.queryByRole('toolbar')).toBeNull();
    await user.keyboard(HIGHLIGHT_KEYS + NOTE_KEYS);
    expect(tray.onHighlight).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.getSelection()?.toString()).toBe('runs passed');
  });

  it('shows no old toolbar when Cowork reconnects after the selection went', async () => {
    const tray = fakeTray();
    const { container, rerender } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeInTheDocument();
    rerender(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={{ ...tray, connected: false }} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    await act(async () => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    rerender(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('shows the toolbar again when Cowork reconnects over a selection that is still there', async () => {
    const tray = fakeTray();
    const { container, rerender } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeInTheDocument();
    rerender(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={{ ...tray, connected: false }} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    rerender(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    expect(window.getSelection()?.toString()).toBe('runs passed');
    expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeInTheDocument();
  });

  it('shows Highlight and Note at a selection on the page', async () => {
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    const toolbar = screen.getByRole('toolbar', { name: 'Selection' });
    /* The reader's page takes no formats. */
    expect(within(toolbar).getAllByRole('button').map(button => button.textContent || button.getAttribute('aria-label')))
      .toEqual([expect.stringMatching(/^Highlight/), expect.stringMatching(/^Note/), 'More actions']);
    fireEvent.click(within(toolbar).getByRole('button', { name: /Highlight/ }));
    await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ quote: 'runs passed' })));
    await act(async () => { document.dispatchEvent(new Event('selectionchange')); });
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('moves the toolbar with its selection when the header above the page grows', async () => {
    /* happy-dom lays nothing out, so the selection's box and the observer
       that reports the column's new size are both stand-ins. */
    const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = [];
      constructor(public callback: ResizeObserverCallback) { observers.push(this); }
      observe(target: Element) { this.targets.push(target); }
      unobserve() {}
      disconnect() { this.targets = []; }
    });
    let top = 100;
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() =>
      ({ left: 20, right: 80, top, bottom: top + 18, width: 60, height: 18 }) as DOMRect);
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray}
      header={<header>Login flake</header>} />);
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    const toolbar = () => screen.getByRole('toolbar', { name: 'Selection' });
    /* 6 px under the selection's bottom. */
    expect(toolbar().style.top).toBe('124px');
    top = 136;
    const column = bodyOf(container).parentElement!;
    act(() => {
      for (const observer of observers) {
        if (observer.targets.includes(column)) observer.callback([], observer as unknown as ResizeObserver);
      }
    });
    expect(toolbar().style.top).toBe('160px');
  });

  it('moves an open note box with its passage when the header above the page grows, keeping the words typed in it', async () => {
    /* As above, happy-dom lays nothing out: the passage's box and the
       column's observer are stand-ins. */
    const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = [];
      constructor(public callback: ResizeObserverCallback) { observers.push(this); }
      observe(target: Element) { this.targets.push(target); }
      unobserve() {}
      disconnect() { this.targets = []; }
    });
    let top = 100;
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() =>
      ({ left: 20, right: 80, top, bottom: top + 18, width: 60, height: 18 }) as DOMRect);
    const user = userEvent.setup();
    const saved = later<boolean>();
    const tray = fakeTray({ onNote: vi.fn(() => saved.promise) });
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray}
      header={<header>Login flake</header>} />);
    select(container, 'runs passed');
    readerOf(container).focus();
    await user.keyboard(NOTE_KEYS);
    const box = screen.getByRole('dialog', { name: 'Note on the selection' });
    expect(box.style.top).toBe('126px');
    const field = within(box).getByRole('textbox', { name: 'Note' });
    await user.type(field, 'Is this cached too?');
    const column = bodyOf(container).parentElement!;
    const grow = (to: number) => act(() => {
      top = to;
      for (const observer of observers) {
        if (observer.targets.includes(column)) observer.callback([], observer as unknown as ResizeObserver);
      }
    });
    grow(136);
    expect(screen.getByRole('dialog', { name: 'Note on the selection' })).toBe(box);
    expect(box.style.top).toBe('162px');
    expect(field).toHaveValue('Is this cached too?');
    expect(field).toHaveFocus();

    /* A save that answers after the box moved again still closes it. */
    await user.click(within(box).getByRole('button', { name: 'Add note' }));
    grow(150);
    expect(box.style.top).toBe('176px');
    await act(async () => saved.settle(true));
    expect(tray.onNote).toHaveBeenCalledWith(expect.objectContaining({ quote: 'runs passed' }), 'Is this cached too?');
    expect(screen.queryByRole('dialog')).toBeNull();

    /* A box opened again starts empty. */
    select(container, 'runs passed');
    readerOf(container).focus();
    await user.keyboard(NOTE_KEYS);
    expect(within(screen.getByRole('dialog', { name: 'Note on the selection' })).getByRole('textbox')).toHaveValue('');
  });

  it('toggles the tray with ] and sends with Cmd+Enter, only while the reader has focus', async () => {
    const user = userEvent.setup();
    const tray = fakeTray();
    const { container } = render(<>
      <input aria-label="Search" />
      <LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />
    </>);
    screen.getByRole('textbox', { name: 'Search' }).focus();
    select(container, 'runs passed');
    await user.keyboard(HIGHLIGHT_KEYS + ']{Meta>}{Enter}{/Meta}');
    expect(tray.onHighlight).not.toHaveBeenCalled();
    expect(tray.onToggle).not.toHaveBeenCalled();
    expect(tray.onSend).not.toHaveBeenCalled();
    readerOf(container).focus();
    await user.keyboard(']{Meta>}{Enter}{/Meta}{Control>}{Enter}{/Control}');
    expect(tray.onToggle).toHaveBeenCalledTimes(1);
    expect(tray.onSend).toHaveBeenCalledTimes(2);
    window.getSelection()?.removeAllRanges();
    await user.keyboard(HIGHLIGHT_KEYS + NOTE_KEYS);
    expect(tray.onHighlight).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /* German, Italian and Spanish Mac layouts type ] with Option, and French
     with Option and Shift, so Chromium reports key ']' with altKey set. On a
     US layout Option+] types a quote mark, a key of its own. */
  it('toggles the tray with ] typed with Option, but not with Cmd or Ctrl', () => {
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const pane = readerOf(container);
    pane.focus();
    fireEvent.keyDown(pane, { key: ']', altKey: true });
    fireEvent.keyDown(pane, { key: ']', altKey: true, shiftKey: true });
    expect(tray.onToggle).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(pane, { key: ']', metaKey: true });
    fireEvent.keyDown(pane, { key: ']', ctrlKey: true, altKey: true });
    expect(tray.onToggle).toHaveBeenCalledTimes(2);
  });

  it('leaves h and n alone without their whole chord', async () => {
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const pane = readerOf(container);
    pane.focus();
    select(container, 'runs passed');
    for (const key of ['h', 'n']) {
      for (const held of [{}, { shiftKey: true }, { metaKey: true }, { altKey: true }, { metaKey: true, shiftKey: true, altKey: true }]) {
        expect(fireEvent.keyDown(pane, { key, ...held })).toBe(true);
      }
    }
    await act(async () => undefined);
    expect(tray.onHighlight).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /* Shift gives the letter in upper case, and Caps Lock with Shift in lower
     case, on some layouts. */
  it.each([['metaKey', 'H', 'N'], ['ctrlKey', 'h', 'n']] as const)('takes the chords with %s, and the letter in either case', async (command, h, n) => {
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    const pane = readerOf(container);
    pane.focus();
    select(container, 'runs passed');
    expect(fireEvent.keyDown(pane, { key: h, [command]: true, shiftKey: true })).toBe(false);
    await waitFor(() => expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ quote: 'runs passed' })));
    select(container, 'Every failure');
    fireEvent.keyDown(pane, { key: n, [command]: true, shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Note on the selection' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus();
  });

  it('sends nothing on Cmd+Enter or Ctrl+Enter in the note box', async () => {
    const user = userEvent.setup();
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    readerOf(container).focus();
    select(container, 'Part b');
    await user.keyboard(NOTE_KEYS);
    const field = screen.getByRole('textbox', { name: 'Note' });
    await user.type(field, 'Why?');
    await user.keyboard('{Meta>}{Enter}{/Meta}{Control>}{Enter}{/Control}');
    expect(tray.onSend).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
  });

  it('attaches nothing without a tray', async () => {
    const user = userEvent.setup();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} />);
    const pane = readerOf(container);
    expect(pane).not.toHaveAttribute('data-reader-tray');
    expect(pane).not.toHaveAttribute('tabindex');
    const html = pane.innerHTML;
    select(container, 'runs passed');
    await user.keyboard(HIGHLIGHT_KEYS + NOTE_KEYS + ']');
    expect(pane.innerHTML).toBe(html);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the reader with a tray, when its props change', () => {
  it('places notes on a new version of the same page and anchors new notes to it', async () => {
    const user = userEvent.setup();
    const tray = fakeTray({ notes: [note('n1', anchor('Part b', 5))] });
    const { container, rerender } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    expect(lastPlaced(tray)).toMatchObject({ version: 3 });
    rerender(<LibraryReader pageId="pg" text={`New preface.\n\n${TEXT}`} version={4} loadPage={noPage} tray={tray} />);
    expect(lastPlaced(tray).version).toBe(4);
    expect(lastPlaced(tray).byNote.get('n1')).toMatchObject({ outcome: 'moved', line: 7 });
    expect(container.querySelector('[data-line="7"]')).toHaveClass(TRAY_MARK);
    expect(container.querySelector('[data-line="5"]')).not.toHaveClass(TRAY_MARK);
    readerOf(container).focus();
    select(container, 'New preface.');
    await user.keyboard(HIGHLIGHT_KEYS);
    expect(tray.onHighlight).toHaveBeenCalledWith(expect.objectContaining({ version: 4, block_line: 1, quote: 'New preface.' }));
  });

  it('keeps its marks and note box when the host opens another line of the same page', async () => {
    const user = userEvent.setup();
    const tray = fakeTray({ notes: [note('n1', anchor('runs passed', 3))] });
    const { container, rerender } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    readerOf(container).focus();
    select(container, 'Part b');
    await user.keyboard(NOTE_KEYS);
    rerender(<LibraryReader pageId="pg" text={TEXT} version={3} line={5} loadPage={noPage} tray={tray} />);
    expect(screen.getByRole('dialog', { name: 'Note on the selection' })).toBeInTheDocument();
    expect(container.querySelector('[data-line="3"]')).toHaveClass(TRAY_MARK);
    expect(container.querySelector('[data-line="5"]')).toHaveClass(TRAY_PENDING);
  });

  it('attaches the new page’s tray, never the old one’s, when the host shows a page while a link load is in flight', async () => {
    let answer: (page: LibraryPageText | null) => void = () => {};
    const slow = () => new Promise<LibraryPageText | null>(resolve => { answer = resolve; });
    const linked = 'See [the other page](library:pg_other).\n\nPart b is done.\n';
    const first = fakeTray({ notes: [note('n1', anchor('Part b', 3))] });
    const { container, rerender } = render(<LibraryReader pageId="pg" text={linked} version={3} loadPage={slow} tray={first} />);
    fireEvent.click(screen.getByText('the other page'));
    const second = fakeTray({ pageId: 'pg_two', notes: [note('n2', anchor('Two', 1, { page_id: 'pg_two' }))] });
    rerender(<LibraryReader pageId="pg_two" text={'Two body.\n'} version={8} loadPage={slow} tray={second} />);
    await act(async () => { answer({ pageId: 'pg_other', text: 'Other body.\n', version: 2 }); });
    expect(screen.getByText('Two body.')).toBeInTheDocument();
    expect(readerOf(container)).toHaveAttribute('data-page-id', 'pg_two');
    expect(readerOf(container)).toHaveAttribute('data-reader-tray');
    expect(lastPlaced(second)).toMatchObject({ pageId: 'pg_two', version: 8 });
    expect(container.querySelector('[data-line="1"]')).toHaveClass(TRAY_MARK);
  });

  it('detaches the tray while a link shows another page', async () => {
    const tray = fakeTray({ notes: [note('n1', anchor('Part b', 3))] });
    const linked = 'See [the other page](library:pg_other).\n\nPart b is done.\n';
    const load = () => Promise.resolve({ pageId: 'pg_other', text: 'Other body.\n', version: 2 });
    const { container } = render(<LibraryReader pageId="pg" text={linked} version={3} loadPage={load} tray={tray} />);
    await act(async () => { fireEvent.click(screen.getByText('the other page')); });
    expect(screen.getByText('Other body.')).toBeInTheDocument();
    expect(readerOf(container)).not.toHaveAttribute('data-reader-tray');
    expect(container.querySelector(`.${TRAY_MARK}`)).toBeNull();
  });
});

describe('Capture from the reader', () => {
  beforeEach(() => vi.mocked(openCapture).mockClear());

  it.each([['⇧C', {}], ['⌘⇧C', { metaKey: true }]])('opens Capture on the selection with %s, with the page and its line, and keeps the key from Factory', (_, held) => {
    const factoryKeys = vi.fn();
    window.addEventListener('keydown', factoryKeys);
    try {
      const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={fakeTray()} />);
      const pane = readerOf(container);
      pane.focus();
      select(container, 'Every failure follows');
      expect(fireEvent.keyDown(pane, { key: 'C', shiftKey: true, ...held })).toBe(false);
      expect(openCapture).toHaveBeenCalledExactlyOnceWith({
        quote: 'Every failure follows', origin: { page_id: 'pg', session_id: null, url: null, line: 3 },
      });
      expect(factoryKeys).not.toHaveBeenCalled();
      /* With nothing selected, the key goes on to Factory's own. */
      window.getSelection()?.removeAllRanges();
      expect(fireEvent.keyDown(pane, { key: 'C', shiftKey: true, ...held })).toBe(true);
      expect(factoryKeys).toHaveBeenCalledOnce();
      expect(openCapture).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', factoryKeys);
    }
  });

  it('quotes every selected word, past the anchor’s quote limit', () => {
    const long = 'word '.repeat(150).trim();
    const { container } = render(<LibraryReader pageId="pg" text={'# Long\n\n' + long + '\n'} version={3} loadPage={noPage} tray={fakeTray()} />);
    const pane = readerOf(container);
    pane.focus();
    select(container, long);
    fireEvent.keyDown(pane, { key: 'C', shiftKey: true });
    expect(vi.mocked(openCapture).mock.calls[0][0]).toMatchObject({ quote: long, origin: { page_id: 'pg', line: 3 } });
  });

  describe('New session under ⋯', () => {
    const user = userEvent.setup();
    const open = vi.fn();
    /* Each writer's own start, and none for words no one agent wrote. */
    const from = vi.fn((writer: string | null): NewSession => ({
      offReason: writer ? undefined : 'No agent.', open: (...given) => open(writer, ...given),
    }));
    beforeEach(() => { vi.clearAllMocks(); });
    const reader = (tray: ReaderTray) => <LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />;
    async function more(container: HTMLElement, quote: string) {
      await act(async () => {
        select(container, quote);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'More actions' }));
      return screen.findAllByRole('menuitem');
    }
    const item = () => screen.getByRole('menuitem', { name: /^New session/ });

    it('starts from the agent that wrote the selected words, on a page two agents wrote', async () => {
      readWriter.mockImplementation(async words => (words.block_line === 3 ? 'plan' : 'build'));
      const { container } = render(reader(fakeTray({ newSession: { from } })));
      await act(async () => {
        select(container, 'runs passed');
        document.dispatchEvent(new Event('selectionchange'));
      });
      expect(readWriter).not.toHaveBeenCalled();
      for (const [quote, line, writer] of [['runs passed', 3, 'plan'], ['Part b', 5, 'build']] as const) {
        expect((await more(container, quote)).map(entry => entry.textContent)).toEqual([expect.stringMatching(/^To-do/), 'New session']);
        expect(readWriter).toHaveBeenLastCalledWith(expect.objectContaining({ page_id: 'pg', version: 3, block_line: line, quote }), expect.any(AbortSignal));
        await waitFor(() => expect(item()).not.toHaveAttribute('aria-disabled', 'true'));
        await user.click(item());
        expect(open).toHaveBeenLastCalledWith(writer, expect.any(DOMRect), { text: quote, source: 'findings' }, { range: expect.any(Range) });
        expect(screen.queryByRole('toolbar')).toBeNull();
      }
    });

    it.each([
      ['no agent to start from', () => readWriter.mockResolvedValue(null), 'No agent.'],
      ['a writer it couldn’t read', () => readWriter.mockRejectedValue(new Error('offline')), 'Couldn’t check which agent wrote this. Try again.'],
    ])('is off, with its reason, for %s', async (_name, given, reason) => {
      given();
      const { container } = render(reader(fakeTray({ newSession: { from } })));
      await more(container, 'runs passed');
      expect(await screen.findByText(reason)).toBeInTheDocument();
      expect(item()).toHaveAttribute('aria-disabled', 'true');
      await user.keyboard('{Escape}');
    });

    it('is off until the sidecar says who wrote the words', async () => {
      const { promise, settle } = later<string | null>();
      readWriter.mockReturnValue(promise);
      const { container } = render(reader(fakeTray({ newSession: { from } })));
      await more(container, 'runs passed');
      expect(item()).toHaveAttribute('aria-disabled', 'true');
      await act(async () => { settle('plan'); });
      expect(item()).not.toHaveAttribute('aria-disabled', 'true');
      await user.keyboard('{Escape}');
    });

    it('isn’t offered on a page that is no work item’s findings', async () => {
      const { container } = render(reader(fakeTray()));
      expect(await more(container, 'runs passed')).toHaveLength(1);
      expect(readWriter).not.toHaveBeenCalled();
      await user.keyboard('{Escape}');
    });
  });

  it('opens Capture from the selection toolbar’s To-do and hides the toolbar', async () => {
    const user = userEvent.setup();
    const tray = fakeTray();
    const { container } = render(<LibraryReader pageId="pg" text={TEXT} version={3} loadPage={noPage} tray={tray} />);
    await act(async () => {
      select(container, 'runs passed');
      document.dispatchEvent(new Event('selectionchange'));
    });
    const toolbar = screen.getByRole('toolbar', { name: 'Selection' });
    await user.click(within(toolbar).getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: /^To-do/ }));
    expect(openCapture).toHaveBeenCalledExactlyOnceWith({
      quote: 'runs passed', origin: { page_id: 'pg', session_id: null, url: null, line: 3 },
    });
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(tray.onHighlight).not.toHaveBeenCalled();
    expect(tray.onNote).not.toHaveBeenCalled();
  });
});
