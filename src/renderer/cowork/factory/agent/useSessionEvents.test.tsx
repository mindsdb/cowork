import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

/* The app's visibility, which a test turns off and on. */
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
import { announceRecordsDelete } from '../records/recordsDeletes';
import { SESSION_EVENTS_RETRY_MAX_MS, useSessionEvents, type SessionEventsOptions } from './useSessionEvents';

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

function mount(options: Partial<SessionEventsOptions> & { sessionId?: string } = {}) {
  const initial = { sessionId: SESSION, active: true, recordsDeleted: false, ...options };
  return renderHook(({ sessionId, active, recordsDeleted }) => useSessionEvents(sessionId, { active, recordsDeleted }), { initialProps: initial });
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

  it('reads and follows only while its Chat shows and the app is visible, and reads on from the seq it holds', async () => {
    const { result, rerender } = mount({ active: false });
    await settle();
    expect(requested()).toEqual([]);
    reply({ items: [prompt(1, 'One')], as_of_seq: 6, epoch: 2 });
    rerender({ sessionId: SESSION, active: true, recordsDeleted: false });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const first = Source.last;

    act(() => setVisible(false));
    expect(first.closed).toBe(true);
    expect(result.current.events.map(event => event.seq)).toEqual([1]);
    reply({ items: [prompt(7, 'Two')], as_of_seq: 8, epoch: 2 });
    act(() => setVisible(true));
    await waitFor(() => expect(result.current.events.map(event => event.seq)).toEqual([1, 7]));
    expect(requested()[1]).toBe(`${EVENTS}?after=6`);
    expect(Source.last.url).toBe(`${STREAM}?after=2%3A8`);

    rerender({ sessionId: SESSION, active: false, recordsDeleted: false });
    expect(Source.last.closed).toBe(true);
  });

  it("reads a Chat's history once while the app reads hidden, and follows it only once the app shows", async () => {
    visibility.visible = false;
    reply({ items: [prompt(1, 'One')], as_of_seq: 6, epoch: 2 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(requested()).toEqual([`${EVENTS}?after=0`]);
    expect(result.current.events.map(event => event.seq)).toEqual([1]);
    expect(Source.instances).toHaveLength(0);

    reply({ items: [prompt(7, 'Two')], as_of_seq: 8, epoch: 2 });
    act(() => setVisible(true));
    await waitFor(() => expect(result.current.events.map(event => event.seq)).toEqual([1, 7]));
    expect(requested()[1]).toBe(`${EVENTS}?after=6`);
    expect(Source.last.url).toBe(`${STREAM}?after=2%3A8`);
  });

  it('reads again after a failed first read while the app reads hidden only on Retry, and follows once it shows', async () => {
    vi.useFakeTimers();
    visibility.visible = false;
    reply(500);
    const { result } = mount();
    await settle();
    expect(result.current).toMatchObject({ loaded: false, error: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requested()).toHaveLength(1);

    reply({ items: [prompt(1, 'One')], as_of_seq: 1, epoch: 1 });
    act(() => { result.current.retry(); });
    await settle();
    expect(result.current).toMatchObject({ loaded: true, error: false });
    expect(Source.instances).toHaveLength(0);

    reply({ items: [], as_of_seq: 1, epoch: 1 });
    act(() => setVisible(true));
    await settle();
    expect(requested()).toEqual([`${EVENTS}?after=0`, `${EVENTS}?after=0`, `${EVENTS}?after=1`]);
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

  it('reads again from seq 0 after a records delete this window sent of this agent, or of all agents', async () => {
    reply({ items: [prompt(1, 'One')], as_of_seq: 3, epoch: 1 });
    const { result } = mount();
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => announceRecordsDelete({ kind: 'agent', sessionId: 's2' }));
    expect(result.current.loaded).toBe(true);
    expect(requested()).toHaveLength(1);

    reply({ items: [], as_of_seq: 4, epoch: 1 });
    act(() => announceRecordsDelete({ kind: 'agent', sessionId: SESSION }));
    expect(result.current).toMatchObject({ loaded: false, events: [] });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.events).toEqual([]);
    expect(requested()[1]).toBe(`${EVENTS}?after=0`);

    reply({ items: [], as_of_seq: 4, epoch: 1 });
    act(() => announceRecordsDelete({ kind: 'all' }));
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
