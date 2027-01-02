import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TraySendRow } from '../../../../shared/factory-contract';
import { agent, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { LibraryReader, readerTopLine } from './LibraryReader';
import { TRAY_SENT } from './trayMarks';
import type { ReaderTray } from './trayReader';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));

const first = {
  note_id: 'n1', number: 1, resolved_version: 3, line: 1, anchor: {
    page_id: 'page', version: 2, block_line: 1, quote: 'reset the clock', end_quote: null, prefix: '', suffix: '',
  },
};
const second = { ...first, note_id: 'n2', number: 2, line: 3, anchor: { ...first.anchor, quote: 'other flake', block_line: 3 } };
const send: TraySendRow = {
  send_id: 's1', page_id: 'page', project_id: 'project', session_id: 'build', agent_name: 'Build',
  state: 'answered', reason: null, note_count: 2, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:02:00Z',
  read_at: null, answered_at: '2026-12-01T10:02:00Z', resolved_at: null, closed: false,
  reply: 'We checked the fixture.', answered_version: 4, notes: [], passages: [first, second], work_item_id: null, sent_notes: [],
  sent_message: null,
};
const text = 'Please reset the clock.\n\nThis is the other flake.';
const noPage = () => Promise.resolve(null);

function tray(sends: TraySendRow[]): ReaderTray {
  return { pageId: 'page', connected: true, notes: [], sends, onResolveSend: vi.fn(async () => true), onOpenVersion: vi.fn(),
    onHighlight: vi.fn(async () => true), onNote: vi.fn(async () => true), onToggle: vi.fn(), onSend: vi.fn(), onPlaced: vi.fn() };
}

function reader(store: ReaderTray, body = text, version = 3) {
  return <LibraryReader pageId="page" text={body} version={version} loadPage={noPage} tray={store} />;
}

describe('a send in the Library reader', () => {
  it('names its agent by kind, never by session name', () => {
    const build = agent('build', null, { name: 'build-8cb51212' });
    const { container } = render(<InboxSnapshotProvider value={snapshot({ sessions: [build] })}>
      {reader(tray([{ ...send, agent_name: build.name }]))}
    </InboxSnapshotProvider>);
    expect(screen.getByRole('button', { name: 'Build saved version 4' })).toBeVisible();
    expect(container).not.toHaveTextContent(build.name);
  });

  it('sets a thread beside its passage, unless the tray stacks the threads', () => {
    const placed = () => screen.getByRole('article', { name: 'reset the clock' }).closest<HTMLElement>('[data-top]')!.style.marginBlockStart;
    const { unmount } = render(reader(tray([send])));
    expect(placed()).toMatch(/px$/);
    unmount();
    render(reader({ ...tray([send]), stacksThreads: true }));
    expect(placed()).toBe('');
  });

  it('marks each sent passage, opens one thread for its first passage, and links the exact saved version', () => {
    const store = tray([send]);
    const { container, rerender } = render(reader(store));
    const card = screen.getByRole('article', { name: 'reset the clock' });
    expect(container.querySelectorAll('[data-send-thread]')).toHaveLength(1);
    expect(within(card).getByText(send.reply!)).toBeVisible();
    expect(container.querySelectorAll('.' + TRAY_SENT)).toHaveLength(2);
    fireEvent.click(within(card).getByRole('button', { name: 'Build saved version 4' }));
    expect(store.onOpenVersion).toHaveBeenCalledWith(4);

    rerender(reader(store, 'A new paragraph.\n\n' + text, 4));
    const body = container.querySelector('.library-reader-column')!;
    expect(body.querySelector('[data-line="3"]')).toHaveClass(TRAY_SENT);
    expect(body.querySelector('[data-line="5"]')).toHaveClass(TRAY_SENT);
    expect(body).not.toContainElement(card);
    expect(screen.queryByText('Text changed since')).toBeNull();

    // The second quote survives. Placement still follows the first.
    rerender(reader(store, 'The other flake.', 5));
    const changed = screen.getByRole('heading', { name: 'Text changed since' }).parentElement!;
    fireEvent.click(within(changed).getByRole('button', { name: 'Version 3' }));
    expect(store.onOpenVersion).toHaveBeenLastCalledWith(3);
    fireEvent.click(within(changed).getByRole('button', { name: 'Resolve' }));
    expect(store.onResolveSend).toHaveBeenCalledWith('s1');
    rerender(reader(tray([{ ...send, state: 'resolved' }]), 'The other flake.', 5));
    expect(screen.queryByText(send.reply!)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resolved (1)' }));
    expect(screen.getByText(send.reply!)).toBeVisible();
  });

  it('reads a stalled send’s state on its thread card in the Sent row’s words', () => {
    const stalled = { ...send, reply: null, answered_version: null, answered_at: null };
    const { rerender } = render(reader(tray([{ ...stalled, state: 'needs_attention', reason: 'writer_ended' }])));
    const line = screen.getByText('Needs attention: Build ended');
    expect(line).toHaveClass('text-warning-text');
    rerender(reader(tray([{ ...stalled, state: 'finished_unanswered' }])));
    expect(screen.getByText('Build finished without answering')).not.toHaveClass('text-warning-text');
    rerender(reader(tray([send])));
    expect(screen.queryByText(/Needs attention|finished without answering/)).toBeNull();
  });

  it('uses page source lines for navigation and Edit when the reply has its own heading and line 2', () => {
    const store = tray([{ ...send, reply: '# Answer heading\nAnswer on its second line.' }]);
    const { container } = render(reader(store, 'Please reset the clock.\n\n[Go to line 2](library:page#L2)\n\n## Page heading'));
    const answer = screen.getByRole('article', { name: 'reset the clock' });
    expect(answer.querySelector('[data-line="2"]')).toHaveTextContent('Answer on its second line.');
    const contents = screen.getByRole('navigation', { name: 'On this page' });
    expect(within(contents).getByRole('button', { name: 'Page heading' })).toBeVisible();
    expect(within(contents).queryByRole('button', { name: 'Answer heading' })).toBeNull();

    fireEvent.click(screen.getByText('Go to line 2'));
    const page = container.querySelector('[data-reader-body]')!;
    // Line 2 is blank on the page, so navigation selects its preceding paragraph.
    expect(page.querySelector('[data-line="1"]')).toHaveClass('library-reader-flash');
    expect(answer.querySelector('.library-reader-flash')).toBeNull();

    // happy-dom gives every block a zero top. This puts the last source block
    // at the top of the scrolled pane, followed in the DOM by the reply.
    container.querySelector<HTMLElement>('.library-reader')!.scrollTop = 200;
    expect(readerTopLine(container)).toBe(5);
  });

  it('chooses the duplicate nearest the line that was sent after the selection moved', () => {
    const shifted = { ...first, line: 5 };
    const store = tray([{ ...send, passages: [shifted] }]);
    const { container } = render(reader(store, 'Please reset the clock.\n\nBetween the two.\n\nPlease reset the clock.', 4));
    expect(container.querySelector('[data-line="1"]')).not.toHaveClass(TRAY_SENT);
    expect(container.querySelector('[data-line="5"]')).toHaveClass(TRAY_SENT);
  });

  it('renders only a send for this page, drops returned threads, and handles rows from an older sidecar', () => {
    const others: TraySendRow[] = [
      { ...send, send_id: 'other-page', page_id: 'other' },
      { ...send, send_id: 'older-sidecar', passages: undefined },
      { ...send, send_id: 'returned', state: 'returned' },
    ];
    const { rerender, container } = render(reader(tray(others)));
    expect(container.querySelector('[data-send-thread]')).toBeNull();
    expect(container.querySelector('.' + TRAY_SENT)).toBeNull();
    rerender(reader(tray([send, ...others])));
    expect(container.querySelectorAll('[data-send-thread]')).toHaveLength(1);
    rerender(reader(tray(others)));
    expect(container.querySelector('[data-send-thread]')).toBeNull();
    expect(container.querySelector('.' + TRAY_SENT)).toBeNull();
  });

  it('opens the matching pane’s thread again on a repeated link and renders each send’s own reply as Markdown', () => {
    const store = tray([send, {
      ...send, send_id: 's2', reply: 'A **different** answer with <b>markup</b>.\n\n<script type="text/plain">sample</script>\n\n```chartjs\n{}\n```',
    }]);
    const firstPane = render(reader(store));
    const secondPane = render(reader(store));
    const card = secondPane.container.querySelector<HTMLElement>('[data-send-thread="s2"]')!;
    const scroll = vi.spyOn(card, 'scrollIntoView');
    secondPane.rerender(reader({ ...store, threadTarget: { sendId: 's2', seq: 1 } }));
    expect(scroll).toHaveBeenCalledOnce();
    expect(card).toHaveFocus();
    expect(within(card).getByText('different').tagName).toBe('STRONG');
    expect(card.querySelector('script, b')).toBeNull();
    expect(card.querySelector('.anton-code-block')).toHaveTextContent('{}');
    expect(card.querySelector('form, canvas')).toBeNull();
    expect(within(card).queryByText(send.reply!)).toBeNull();
    firstPane.container.querySelector<HTMLElement>('[data-send-thread="s1"]')!.focus();
    secondPane.rerender(reader({ ...store, threadTarget: { sendId: 's2', seq: 2 } }));
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(card).toHaveFocus();
  });
  it('opens the Resolved fold that holds a target thread, and scrolls that thread into view', () => {
    const store = tray([send, { ...send, send_id: 'gone', state: 'resolved', reply: 'An older answer.' }]);
    const { container, rerender } = render(reader(store));
    const fold = screen.getByRole('button', { name: 'Resolved (1)' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    rerender(reader({ ...store, threadTarget: { sendId: 'gone', seq: 1 } }));
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    const card = container.querySelector<HTMLElement>('[data-send-thread="gone"]')!;
    expect(scroll.mock.contexts).toEqual([card]);
    expect(card).toHaveFocus();
    // The user may close the fold again; the same target opens nothing.
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    scroll.mockRestore();
  });

  it('keeps a target thread in the middle of the reader’s own scroller while the page lays out, until the user scrolls', () => {
    const observers = new Set<() => void>();
    const watched = new Map<() => void, Element[]>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly fire: () => void) { observers.add(fire); watched.set(fire, []); }
      observe(target: Element) { watched.get(this.fire)!.push(target); }
      disconnect() { observers.delete(this.fire); }
    });
    const frame = document.body.appendChild(document.createElement('div'));
    frame.style.overflow = 'hidden';
    const scroller = frame.appendChild(document.createElement('div'));
    scroller.style.overflowY = 'auto';
    const tops = { frame: 0, scroller: 0 };
    for (const [name, node] of [['frame', frame], ['scroller', scroller]] as const) {
      Object.defineProperty(node, 'scrollTop', { get: () => tops[name], set: (value: number) => { tops[name] = value; } });
    }
    Object.defineProperty(scroller, 'clientHeight', { value: 800 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ y: 100, height: 800 }));
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    const store = tray([send]);
    const { container, rerender } = render(reader(store), { container: scroller });
    const card = container.querySelector<HTMLElement>('[data-send-thread="s1"]')!;
    let cardHeight = 200;
    Object.defineProperty(card, 'offsetHeight', { get: () => cardHeight });
    let cardY = 1500;
    vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ y: cardY - tops.scroller, height: 200 }));
    rerender(reader({ ...store, threadTarget: { sendId: 's1', seq: 1 } }));
    // The card's top sits 300 px from the scroller's top, the middle of its 800 px.
    expect(tops.scroller).toBe(1100);
    /* The pin watches the card's own column too: the margins that place the
       threads move the card without resizing the scroller's children. */
    const pin = Array.from(watched.values()).at(-1)!;
    expect(pin).toContain(card.closest('.library-thread-stack'));
    expect(card).toHaveFocus();
    // The page above the card grows as it lays out; the card stays in the middle.
    cardY = 2700;
    observers.forEach(fire => fire());
    expect(tops.scroller).toBe(2300);
    // A card taller than the scroller shows from its top.
    cardHeight = 1200;
    observers.forEach(fire => fire());
    expect(tops.scroller).toBe(2600);
    cardHeight = 200;
    observers.forEach(fire => fire());
    // Only the reader's scroller moves, never the window's clipped frame.
    expect(tops.frame).toBe(0);
    expect(scroll).not.toHaveBeenCalled();
    // Once the user scrolls, the reader stays where the user put it.
    fireEvent.wheel(scroller);
    cardY = 3900;
    observers.forEach(fire => fire());
    expect(tops.scroller).toBe(2300);
    scroll.mockRestore();
    vi.unstubAllGlobals();
    frame.remove();
  });

  it('folds away a target thread the user resolves', () => {
    const store = { ...tray([send]), threadTarget: { sendId: send.send_id, seq: 1 } };
    const { container, rerender } = render(reader(store));
    expect(container.querySelector('[data-send-thread="s1"]')).toBeVisible();
    rerender(reader({ ...store, sends: [{ ...send, state: 'resolved' }] }));
    expect(screen.getByRole('button', { name: 'Resolved (1)' })).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('[data-send-thread="s1"]')).toBeNull();
  });

  it('opens a thread address on the shown page through the host, and passes one for another page with its send', async () => {
    const sendId = 'snd_' + 'c'.repeat(32);
    const onOpenThread = vi.fn();
    const onOpenPage = vi.fn();
    const other = { pageId: 'other', text: 'Another page.' };
    render(<LibraryReader pageId="page" version={3} tray={tray([send])} onOpenThread={onOpenThread} onOpenPage={onOpenPage}
      loadPage={id => Promise.resolve(id === 'other' ? other : null)}
      text={`Please reset the clock.\n\n[Replies](library:page#${sendId}) and [theirs](library:other#${sendId})`} />);
    fireEvent.click(screen.getByText('Replies'));
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(sendId);
    fireEvent.click(screen.getByText('theirs'));
    await waitFor(() => expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(other, { sendId }));
    expect(onOpenThread).toHaveBeenCalledOnce();
  });
});
