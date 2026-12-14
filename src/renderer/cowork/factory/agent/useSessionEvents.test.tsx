import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

/* The app's visibility, which a test turns off and on: the Chat reads and follows either way. */
const visibility = vi.hoisted(() => ({ visible: true, listeners: new Set<() => void>() }));
vi.mock('../../code/useAppVisible', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    visibility.listeners.add(listener);
    return () => { visibility.listeners.delete(listener); };
  };
  return { useAppVisible: () => useSyncExternalStore(subscribe, () => visibility.visible) };
});

import { authFetch } from '../../api';
import { openFactoryStream } from '../factoryStream';
import { announceRecordsDelete } from '../records/recordsDeletes';
import { SESSION_EVENTS_RETRY_MAX_MS, useSessionEvents, type StorePosition } from './useSessionEvents';

const SESSION = 's1';
const EVENTS = 'http://localhost/api/v1/factory/sessions/s1/events';
const STREAM = 'http://localhost/api/v1/factory/stream';

class Source extends EventTarget {
  static instances: Source[] = [];
  onopen?: () => void;
  onerror?: () => void;
  closed = false;
  constructor(readonly url: string) { super(); Source.instances.push(this); }
  close() { this.closed = true; }
  frame(body: unknown) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: typeof body === 'string' ? body : JSON.stringify(body) }));
  }
  static get last(): Source { return Source.instances[Source.instances.length - 1]; }
}

function prompt(seq: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    seq, at: '2026-12-12T15:00:00Z', session_id: SESSION, harness: 'claude_code', source: 'hook', prompt_id: null, kind: 'turn.started',
    data: { turn_index: seq, opened_by: 'user', prompt: text, spans: [] }, ...extra,
  };
}

function step(seq: number) {
  return {
    seq, at: '2026-12-12T15:00:01Z', session_id: SESSION, harness: 'claude_code', source: 'hook', prompt_id: null, kind: 'tool.used',
    data: { tool_name: 'Read', success: true, input: { file_path: 'calc.py' }, output: 'def add(a, b): ...' },
  };
}

interface Page {
  items: unknown[];
  as_of_seq: number;
  epoch: number;
  more?: boolean;
}

/* The answers the route gives, in order: a page, a status, or a fetch that never settles. */
type Answer = Page | number | 'hang';
let answers: Answer[] = [];

function reply(...next: Answer[]) {
  answers.push(...next);
}

function requested(): string[] {
  return vi.mocked(authFetch).mock.calls.map(([url]) => String(url));
}

function setVisible(visible: boolean) {
  visibility.visible = visible;
  for (const listener of [...visibility.listeners]) listener();
}

interface MountProps {
  sessionId: string;
  active: boolean;
  recordsDeleted: boolean | null;
  store?: StorePosition | null;
}

function mount(options: Partial<MountProps> = {}) {
  const initial: MountProps = { sessionId: SESSION, active: true, recordsDeleted: false, ...options };
  return renderHook(({ sessionId, active, recordsDeleted, store = null }: MountProps) => useSessionEvents(sessionId, { active, recordsDeleted, store }),
    { initialProps: initial });
}

/* Lets the reads and their parse settle. */
async function settle() {
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
}

beforeEach(() => {
  Source.instances = [];
  answers = [];
  visibility.visible = true;
  vi.stubGlobal('EventSource', Source);
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockImplementation(async (_url: unknown, init?: RequestInit) => {
    const next = answers.shift();
    if (next === undefined) throw new Error('no answer queued');
    if (next === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    if (typeof next === 'number') return new Response('{}', { status: next });
    return new Response(JSON.stringify({ more: false, ...next }), { status: 200 });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a hosted agent's chat history", () => {
  it('reads every page, then follows the stream from the last page, keeping only its own chat frames', async () => {
    reply({ items: [prompt(1, 'One'), prompt(2, 'Two')], as_of_seq: 9, epoch: 4, more: true }, { items: [prompt(3, 'Three')], as_of_seq: 10, epoch: 4 });
    const { result } = mount();
    expect(result.current).toMatchObject({ loaded: false, error: false, unavailable: false, events: [] });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(requested()).toEqual([`${EVENTS}?after=0`, `${EVENTS}?after=2`]);
    expect(result.current.events.map(event => event.seq)).toEqual([1, 2, 3]);
    expect(result.current.syncedAt).not.toBeNull();
    expect(Source.instances.map(source => source.url)).toEqual([`${STREAM}?after=4%3A10`]);

    act(() => {
      Source.last.frame(prompt(11, 'Four', { partial_fields: ['prompt'] }));
      Source.last.frame({ ...prompt(12, 'Not mine'), session_id: 's2' });
      Source.last.frame({ ...prompt(13, 'Not chat'), kind: 'ask.opened' });
      Source.last.frame({ seq: 14, kind: 'stream.cursor' });
    });
    expect(result.current.events.map(event => event.seq)).toEqual([1, 2, 3, 11]);
    expect(result.current.events[3]).toMatchObject({ session_id: SESSION, partial_fields: ['prompt'], data: { prompt: 'Four' } });
    expect(result.current.error).toBe(false);
    expect(Source.last.closed).toBe(false);
  });

  it('reads again from the last seq it holds after a stream error, keeping the history as of its last sync, then follows again', async () => {
    vi.useFakeTimers();
    reply({ items: [prompt(1, 'One')], as_of_seq: 5, epoch: 4 });
    const { result } = mount();
    await settle();
    act(() => { Source.last.frame({ seq: 7, kind: 'stream.cursor' }); });
    vi.setSystemTime(new Date('2026-12-12T15:30:00Z'));
    act(() => { Source.last.onerror?.(); });
    expect(Source.instances[0].closed).toBe(true);
    expect(result.current).toMatchObject({ loaded: true, error: true, syncedAt: Date.parse('2026-12-12T15:30:00Z') });
    expect(result.current.events.map(event => event.seq)).toEqual([1]);

    reply({ items: [prompt(8, 'Two')], as_of_seq: 9, epoch: 4 });
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(requested()).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await settle();
    expect(requested()[1]).toBe(`${EVENTS}?after=7`);
    expect(result.current).toMatchObject({ loaded: true, error: false });
    expect(result.current.events.map(event => event.seq)).toEqual([1, 8]);
    expect(Source.last.url).toBe(`${STREAM}?after=4%3A9`);
  });

  it('reads again from seq 0 when the store moved to another epoch, or ends before the seq it holds', async () => {
    reply({ items: [prompt(1, 'Old'), prompt(2, 'Old too')], as_of_seq: 20, epoch: 4 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));

    reply({ items: [], as_of_seq: 30, epoch: 5 }, { items: [prompt(3, 'Restored')], as_of_seq: 30, epoch: 5 });
    act(() => { Source.last.onerror?.(); });
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.error).toBe(false));
    expect(requested().slice(1)).toEqual([`${EVENTS}?after=20`, `${EVENTS}?after=0`]);
    expect(result.current.events.map(event => event.seq)).toEqual([3]);
    expect(Source.last.url).toBe(`${STREAM}?after=5%3A30`);

    reply({ items: [], as_of_seq: 12, epoch: 5 }, { items: [prompt(4, 'Renumbered')], as_of_seq: 12, epoch: 5 });
    act(() => { Source.last.onerror?.(); });
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.error).toBe(false));
    expect(requested().slice(3)).toEqual([`${EVENTS}?after=30`, `${EVENTS}?after=0`]);
    expect(result.current.events.map(event => event.seq)).toEqual([4]);
  });

  it('shows a first read that failed as an error with nothing held, and waits longer after each failure in a row', async () => {
    vi.useFakeTimers();
    reply(500);
    const { result } = mount();
    await settle();
    expect(result.current).toMatchObject({ loaded: false, error: true, syncedAt: null, events: [] });
    reply(503);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(requested()).toHaveLength(2);
    reply({ items: [], as_of_seq: 0, epoch: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_999); });
    expect(requested()).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await settle();
    expect(result.current).toMatchObject({ loaded: true, error: false, events: [] });
  });

  it('waits longer after each stream error in a row, though each read between them succeeds, until a stream opens', async () => {
    vi.useFakeTimers();
    const page = { items: [], as_of_seq: 1, epoch: 1 };
    reply(page);
    mount();
    await settle();
    for (const wait of [1_000, 2_000, 4_000]) {
      const before = requested().length;
      reply(page);
      act(() => { Source.last.onerror?.(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(wait - 1); });
      expect(requested()).toHaveLength(before);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      await settle();
      expect(requested()).toHaveLength(before + 1);
    }
    /* A stream that opens ends the run: its error waits the least again. */
    act(() => { Source.last.onopen?.(); });
    reply(page);
    act(() => { Source.last.onerror?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await settle();
    expect(requested()).toHaveLength(5);
  });

  it('never waits longer than the most between reads', async () => {
    vi.useFakeTimers();
    reply(500, 500, 500, 500, 500, 500, 500);
    mount();
    await settle();
    for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, SESSION_EVENTS_RETRY_MAX_MS]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(wait); });
    }
    expect(requested()).toHaveLength(7);
  });

  it('reads again at once on Retry', async () => {
    reply(500, { items: [prompt(1, 'One')], as_of_seq: 1, epoch: 1 });
    const { result } = mount();
    await waitFor(() => expect(result.current.error).toBe(true));
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.error).toBe(false);
  });

  it('reads nothing on Retry while its Chat is hidden', async () => {
    reply(500);
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.error).toBe(true));
    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    act(() => { result.current.retry(); });
    await settle();
    expect(requested()).toHaveLength(1);
  });

  it('drops a page that answers after its Chat hid, and opens no stream', async () => {
    let answerLate!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise<Response>(resolve => { answerLate = resolve; }));
    const { result, rerender } = mount();
    await settle();
    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    await act(async () => {
      answerLate(new Response(JSON.stringify({ items: [prompt(1, 'Late')], as_of_seq: 1, epoch: 1, more: false }), { status: 200 }));
    });
    await settle();
    expect(result.current).toMatchObject({ loaded: false, events: [] });
    expect(Source.instances).toHaveLength(0);
  });

  it('reads a 404 as an unavailable chat, never an empty one, and reads it no more', async () => {
    vi.useFakeTimers();
    reply(404);
    const { result } = mount();
    await settle();
    expect(result.current).toMatchObject({ unavailable: true, loaded: false, error: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requested()).toHaveLength(1);
    expect(Source.instances).toHaveLength(0);
  });

  it("listens after a 404 from the window's last read of the store, and reads again on its own session's next frame", async () => {
    reply(404);
    const { result } = mount({ store: { epoch: 3, as_of_seq: 50 } });
    await settle();
    expect(result.current).toMatchObject({ unavailable: true, loaded: false });
    expect(Source.instances.map(source => source.url)).toEqual([`${STREAM}?after=3%3A50`]);

    act(() => {
      Source.last.frame({ ...prompt(51, 'Not mine'), session_id: 's2' });
      Source.last.frame({ seq: 52, kind: 'stream.cursor' });
      Source.last.frame('{not json');
    });
    await settle();
    expect(requested()).toHaveLength(1);
    expect(result.current.error).toBe(false);

    /* Its own frame of a kind the Chat doesn't show still reads again. A
       second 404 listens on from after that frame, so it never reads twice
       for one frame. */
    reply(404);
    act(() => { Source.last.frame({ ...prompt(53, 'An ask'), kind: 'ask.opened' }); });
    await settle();
    expect(requested()).toEqual([`${EVENTS}?after=0`, `${EVENTS}?after=0`]);
    expect(Source.instances[0].closed).toBe(true);
    expect(Source.last.url).toBe(`${STREAM}?after=3%3A53`);

    reply({ items: [prompt(54, 'Hello')], as_of_seq: 54, epoch: 3 });
    act(() => { Source.last.frame(prompt(54, 'Hello')); });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current).toMatchObject({ unavailable: false, error: false });
    expect(result.current.events.map(event => event.seq)).toEqual([54]);
    expect(Source.last.url).toBe(`${STREAM}?after=3%3A54`);
  });

  it("listens after a 404 once the window's first read of the store arrives, and not while its Chat hides", async () => {
    reply(404);
    const { rerender } = mount();
    await settle();
    expect(Source.instances).toHaveLength(0);
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false, store: { epoch: 2, as_of_seq: 9 } });
    expect(Source.instances.map(source => source.url)).toEqual([`${STREAM}?after=2%3A9`]);
    /* A later snapshot of the same store moves no stream that is open. */
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false, store: { epoch: 2, as_of_seq: 12 } });
    expect(Source.instances).toHaveLength(1);

    rerender({ sessionId: SESSION, active: false, recordsDeleted: false, store: { epoch: 2, as_of_seq: 12 } });
    expect(Source.last.closed).toBe(true);
    reply(404);
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false, store: { epoch: 2, as_of_seq: 12 } });
    await settle();
    expect(Source.last.url).toBe(`${STREAM}?after=2%3A12`);
  });

  /* On macOS, Electron reads a window that other windows cover as hidden. */
  it("follows its session's stream while the app reads hidden, so a Chat opened before the session's first event shows each event as it comes", async () => {
    visibility.visible = false;
    reply({ items: [], as_of_seq: 504, epoch: 2 });
    const { result } = mount({ store: { epoch: 2, as_of_seq: 503 } });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.events).toEqual([]);
    expect(Source.instances.map(source => source.url)).toEqual([`${STREAM}?after=2%3A504`]);

    act(() => {
      Source.last.frame({ ...prompt(505, 'Started'), kind: 'session.started', data: {} });
      Source.last.frame(prompt(506, 'Start work on the item'));
    });
    expect(result.current.events.map(event => event.seq)).toEqual([506]);
    act(() => { Source.last.frame(step(507)); });
    expect(result.current.events.map(event => event.seq)).toEqual([506, 507]);

    /* The app showing again reads nothing and changes nothing. */
    act(() => setVisible(true));
    await settle();
    expect(requested()).toEqual([`${EVENTS}?after=0`]);
    expect(Source.instances).toHaveLength(1);
    expect(result.current.events.map(event => event.seq)).toEqual([506, 507]);
  });

  it("shows each event once while the app reads hidden, when its Chat opens between the session's first event and the stream's frame of it", async () => {
    visibility.visible = false;
    /* The window's shared stream, as the Inbox holds it, from before the launch. */
    const inbox = openFactoryStream(2, 504);
    const shared = Source.last;
    reply({ items: [prompt(506, 'Start work on the item')], as_of_seq: 506, epoch: 2 });
    const { result } = mount({ store: { epoch: 2, as_of_seq: 504 } });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.events.map(event => event.seq)).toEqual([506]);
    expect(Source.instances).toEqual([shared]);

    act(() => {
      shared.frame({ ...prompt(505, 'Started'), kind: 'session.started', data: {} });
      shared.frame(prompt(506, 'Start work on the item'));
      shared.frame(step(507));
    });
    expect(result.current.events.map(event => event.seq)).toEqual([506, 507]);
    inbox.close();
  });

  it("fails on a frame of its own it can't read, and reads again from before it", async () => {
    reply({ items: [], as_of_seq: 3, epoch: 1 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => { Source.last.frame({ ...prompt(4, 'Bad'), data: { turn_index: 4, opened_by: 'someone_new', prompt: 'x' } }); });
    expect(result.current.error).toBe(true);
    expect(Source.last.closed).toBe(true);
    reply({ items: [], as_of_seq: 4, epoch: 1 });
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.error).toBe(false));
    expect(requested()[1]).toBe(`${EVENTS}?after=3`);
  });

  it('fails on a frame that is not JSON', async () => {
    reply({ items: [], as_of_seq: 3, epoch: 1 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => { Source.last.frame('{not json'); });
    expect(result.current.error).toBe(true);
  });

  it('fails on a page that says more follow but holds none', async () => {
    reply({ items: [], as_of_seq: 3, epoch: 1, more: true });
    const { result } = mount();
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(requested()).toHaveLength(1);
  });

  it('reads and follows only while its Chat shows, and reads on from the seq it holds', async () => {
    const { result, rerender } = mount({ active: false });
    await settle();
    expect(requested()).toEqual([]);
    reply({ items: [prompt(1, 'One')], as_of_seq: 6, epoch: 2 });
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const first = Source.last;

    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    expect(first.closed).toBe(true);
    expect(result.current.events.map(event => event.seq)).toEqual([1]);
    reply({ items: [prompt(7, 'Two')], as_of_seq: 8, epoch: 2 });
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false });
    await waitFor(() => expect(result.current.events.map(event => event.seq)).toEqual([1, 7]));
    expect(requested()[1]).toBe(`${EVENTS}?after=6`);
    expect(Source.last.url).toBe(`${STREAM}?after=2%3A8`);
  });

  it('reads again after a failed read while the app reads hidden, as it does while the app shows', async () => {
    vi.useFakeTimers();
    visibility.visible = false;
    reply(500, { items: [prompt(1, 'One')], as_of_seq: 1, epoch: 1 });
    const { result } = mount();
    await settle();
    expect(result.current).toMatchObject({ loaded: false, error: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await settle();
    expect(result.current).toMatchObject({ loaded: true, error: false });
    expect(requested()).toEqual([`${EVENTS}?after=0`, `${EVENTS}?after=0`]);
    expect(Source.last.url).toBe(`${STREAM}?after=1%3A1`);
  });

  it('cancels a read that is still out when its Chat hides, and schedules no read while hidden', async () => {
    vi.useFakeTimers();
    reply('hang');
    const { result, rerender } = mount();
    await settle();
    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    await settle();
    expect(result.current).toMatchObject({ loaded: false, error: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requested()).toHaveLength(1);
  });

  it("schedules no read again after a hidden Chat's stream error", async () => {
    vi.useFakeTimers();
    reply({ items: [], as_of_seq: 1, epoch: 1 });
    const { result, rerender } = mount();
    await settle();
    const source = Source.last;
    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    act(() => { source.onerror?.(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requested()).toHaveLength(1);
    expect(result.current.error).toBe(false);
  });

  it("reads again from seq 0 when the row's records_deleted turns true, and not when it starts true or turns false", async () => {
    reply({ items: [prompt(1, 'One')], as_of_seq: 3, epoch: 1 });
    const { result, rerender } = mount({ recordsDeleted: true });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false });
    await settle();
    expect(requested()).toHaveLength(1);

    reply('hang');
    rerender({ sessionId: SESSION, active: true, recordsDeleted: true });
    expect(result.current).toMatchObject({ loaded: false, events: [] });
    expect(requested()[1]).toBe(`${EVENTS}?after=0`);
  });

  it("keeps the row's last known records_deleted while the row is unknown, so a row seen again flagged still reads again", async () => {
    reply({ items: [prompt(1, 'One')], as_of_seq: 3, epoch: 1 });
    const { result, rerender } = mount({ recordsDeleted: null });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    /* The first known value only records it. */
    rerender({ sessionId: SESSION, active: true, recordsDeleted: true });
    await settle();
    expect(requested()).toHaveLength(1);

    rerender({ sessionId: SESSION, active: true, recordsDeleted: false });
    rerender({ sessionId: SESSION, active: true, recordsDeleted: null });
    reply('hang');
    rerender({ sessionId: SESSION, active: true, recordsDeleted: true });
    expect(result.current).toMatchObject({ loaded: false, events: [] });
    expect(requested()[1]).toBe(`${EVENTS}?after=0`);
  });

  /* Even a delete that didn't commit may have removed the rows. */
  it('reads again from seq 0 after a records delete this window sent of this agent, or of all agents, committed or not', async () => {
    reply({ items: [prompt(1, 'One')], as_of_seq: 3, epoch: 1 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => announceRecordsDelete({ kind: 'agent', sessionId: 's2', committed: true }));
    expect(result.current.loaded).toBe(true);
    expect(requested()).toHaveLength(1);

    reply({ items: [], as_of_seq: 4, epoch: 1 });
    act(() => announceRecordsDelete({ kind: 'agent', sessionId: SESSION, committed: false }));
    expect(result.current).toMatchObject({ loaded: false, events: [] });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.events).toEqual([]);
    expect(requested()[1]).toBe(`${EVENTS}?after=0`);

    reply({ items: [], as_of_seq: 4, epoch: 1 });
    act(() => announceRecordsDelete({ kind: 'all', committed: true }));
    await waitFor(() => expect(requested()).toHaveLength(3));
    expect(requested()[2]).toBe(`${EVENTS}?after=0`);
  });

  it('drops a read for the session it showed before', async () => {
    reply('hang', { items: [prompt(1, 'Other agent')], as_of_seq: 2, epoch: 1 });
    const { result, rerender } = mount();
    await settle();
    rerender({ sessionId: 's2', active: true, recordsDeleted: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(requested()).toEqual([`${EVENTS}?after=0`, 'http://localhost/api/v1/factory/sessions/s2/events?after=0']);
  });
});
