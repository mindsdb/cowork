import { describe, expect, it, vi } from 'vitest';
import { FACTORY_TRAY_SENDS_PATH, type TraySendRow, type TraySendState } from '../../../../shared/factory-contract';
import type { FollowFactoryEvents } from '../followFactoryEvents';
import { createOpenTraySendsStore, trayReadingSince, TRAY_SEND_CHANGED, type OpenTraySendsSource } from './openTraySends';
import { listOpenTraySends } from './trayRequests';

function send(id: string, state: TraySendState, more: Partial<TraySendRow> = {}): TraySendRow {
  return {
    send_id: id, page_id: 'pg', project_id: 'auth', session_id: 'build-1', agent_name: 'build-1', state, reason: null,
    note_count: 2, created_at: '2026-12-13T10:00:00Z', updated_at: '2026-12-13T10:00:00Z', read_at: null, answered_at: null,
    resolved_at: null, reply: null, answered_version: null, closed: false, notes: [], work_item_id: null, sent_notes: [],
    sent_message: null, ...more,
  };
}

const settle = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

/* A source whose list answers what the test sets, and whose follow the
   test drives: `followed` holds what the store asked to follow. */
function fakeSource(lists: TraySendRow[][]) {
  const followed: { current: FollowFactoryEvents | null; stopped: number } = { current: null, stopped: 0 };
  const source: OpenTraySendsSource = {
    list: vi.fn(async () => {
      const next = lists.shift();
      if (!next) throw new Error('offline');
      return next;
    }),
    follow: follow => {
      followed.current = follow;
      follow.read();
      return () => { followed.stopped += 1; };
    },
  };
  return { source, followed };
}

describe('the window’s open tray sends', () => {
  it('reads the list once a view subscribes, and again on each tray send change', async () => {
    const { source, followed } = fakeSource([[send('s1', 'typed')], [send('s1', 'read', { read_at: '2026-12-13T10:01:00Z' })]]);
    const store = createOpenTraySendsStore(source);
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    await settle();
    expect(store.getState().map(row => row.state)).toEqual(['typed']);
    expect(followed.current?.kinds).toEqual(new Set([TRAY_SEND_CHANGED]));
    followed.current!.onFrame({ kind: TRAY_SEND_CHANGED, sessionId: 'build-1', workItemId: null, data: {} });
    await settle();
    expect(store.getState().map(row => row.state)).toEqual(['read']);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    expect(followed.stopped).toBe(1);
  });

  it('keeps the list it holds when a read fails', async () => {
    const { source, followed } = fakeSource([[send('s1', 'read')]]);
    const store = createOpenTraySendsStore(source);
    const stop = store.subscribe(() => {});
    await settle();
    followed.current!.read();
    await settle();
    expect(store.getState().map(row => row.send_id)).toEqual(['s1']);
    stop();
  });

  it('follows once for every view, and stops when the last view leaves', async () => {
    const { source, followed } = fakeSource([[]]);
    const follow = vi.spyOn(source, 'follow');
    const store = createOpenTraySendsStore(source);
    const first = store.subscribe(() => {});
    const second = store.subscribe(() => {});
    await settle();
    expect(follow).toHaveBeenCalledTimes(1);
    first();
    expect(followed.stopped).toBe(0);
    second();
    expect(followed.stopped).toBe(1);
  });
});

describe('when a writer started reading a tray send', () => {
  it('is the newest read time of its sends in `read`', () => {
    const sends = [
      send('s1', 'read', { read_at: '2026-12-13T10:01:00Z' }),
      send('s2', 'read', { read_at: '2026-12-13T10:04:00Z' }),
      send('s3', 'answered', { read_at: '2026-12-13T10:09:00Z' }),
    ];
    expect(trayReadingSince(sends, 'build-1')).toBe('2026-12-13T10:04:00Z');
  });

  it('is null while none of its sends is in `read`, whatever the other states or writers', () => {
    const sends = [
      send('s1', 'typed'), send('s2', 'next_step'), send('s3', 'answered'), send('s4', 'needs_attention', { reason: 'writer_stopped' }),
      send('s5', 'read', { session_id: 'review-1', read_at: '2026-12-13T10:01:00Z' }),
    ];
    expect(trayReadingSince(sends, 'build-1')).toBeNull();
  });
});

describe('the open sends read', () => {
  it('asks for every open send with no page, and keeps each row’s page and writer', async () => {
    const rows = [send('s1', 'read', { page_id: 'pg-a' }), send('s2', 'queued', { page_id: 'pg-b', session_id: 'review-1' })];
    const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () => new Response(JSON.stringify({ sends: rows }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    try {
      const sends = await listOpenTraySends(new AbortController().signal);
      const url = new URL(String(fetch.mock.calls[0][0]));
      expect(url.pathname).toBe(FACTORY_TRAY_SENDS_PATH);
      expect([...url.searchParams]).toEqual([['open', 'true']]);
      expect(sends.map(row => [row.send_id, row.page_id, row.session_id])).toEqual([['s1', 'pg-a', 'build-1'], ['s2', 'pg-b', 'review-1']]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['proposed', true], ['queued', false],
  ] as const)('reads a %s row with a reopen only while it is proposed (%s)', async (state, reads) => {
    const reopen = { ask_id: 'ask_1', opened_seq: 3, go: 'open' } as const;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sends: [send('s1', state, { reopen })] }))));
    try {
      const listed = listOpenTraySends(new AbortController().signal);
      if (reads) expect((await listed)[0].reopen).toEqual(reopen);
      else await expect(listed).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a list with a state the contract doesn’t allow', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sends: [{ ...send('s1', 'read'), state: 'working' }] }))));
    try {
      await expect(listOpenTraySends(new AbortController().signal)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
