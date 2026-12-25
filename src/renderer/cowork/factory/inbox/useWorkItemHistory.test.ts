import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow, WorkItemComment, WorkItemEvent, WorkItemEventsPage } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import type { WorkItemFrameCounts } from '../asks/workItemChanges';
import { listWorkItemSends } from '../library/trayRequests';
import { WorkItemRequestError, workItemComments } from '../workItems';
import { HISTORY_RETRY_MS, useWorkItemHistory } from './useWorkItemHistory';

vi.mock('../../api', async importOriginal => ({ ...await importOriginal<typeof import('../../api')>(), authFetch: vi.fn() }));
vi.mock('../library/trayRequests', () => ({ listWorkItemSends: vi.fn() }));
vi.mock('../workItems', async importOriginal => ({ ...await importOriginal<typeof import('../workItems')>(), workItemComments: vi.fn() }));

const ITEM = 'item-1';
const OTHER = 'item-2';

function event(seq: number, workItemId = ITEM): WorkItemEvent {
  return { seq, kind: 'stopped', at: '2026-12-13T10:00:00Z', session_id: 'build', work_item_id: workItemId, harness: 'claude_code',
    source: 'launcher', data: { how: 'now' } };
}

function send(id: string, workItemId = ITEM): TraySendRow {
  return { send_id: id, page_id: 'note', project_id: 'p1', session_id: 'build', agent_name: 'Build', state: 'answered', reason: null,
    note_count: 0, created_at: '2026-12-13T10:00:00Z', updated_at: '2026-12-13T10:00:00Z', read_at: null, answered_at: null,
    resolved_at: null, reply: null, answered_version: null, closed: false, notes: [], work_item_id: workItemId, sent_notes: [],
    sent_message: null };
}

/* A comment the user wrote on the work item while it was a to-do. */
function comment(id: string): WorkItemComment {
  return { id, work_item_id: ITEM, body: 'Check the CI secret too', created_at: '2026-12-13T09:00:00Z' };
}

function page(items: WorkItemEvent[], asOf: number, more = false, epoch = 1): WorkItemEventsPage {
  return { items, as_of_seq: asOf, epoch, more };
}

/* One events read the test answers by hand, by the query it was sent with. */
interface Pending { url: URL; resolve: (response: Response) => void }
let pending: Pending[] = [];

function answer(index: number, body: WorkItemEventsPage | null, status = 200) {
  const [read] = pending.splice(index, 1);
  read.resolve(new Response(body ? JSON.stringify(body) : '{}', { status }));
}

const queries = () => vi.mocked(authFetch).mock.calls.map(([url]) => {
  const parsed = new URL(String(url));
  return [parsed.pathname.split('/').at(-2), parsed.searchParams.get('after'), parsed.searchParams.get('epoch')];
});

const UNCHANGED: WorkItemFrameCounts = { events: 0, sends: 0, chat: 0, comments: 0 };

interface Props { id: string; epoch: number | undefined; live: boolean; change: WorkItemFrameCounts }
function mount(props: Partial<Props> = {}) {
  return renderHook(({ id, epoch, live, change }: Props) => useWorkItemHistory(id, epoch, live, change),
    { initialProps: { id: ITEM, epoch: 1, live: true, change: UNCHANGED, ...props } });
}

beforeEach(() => {
  pending = [];
  vi.mocked(authFetch).mockReset().mockImplementation(url => new Promise(resolve => {
    pending.push({ url: new URL(String(url)), resolve });
  }));
  vi.mocked(listWorkItemSends).mockReset().mockImplementation(async id => [send('s-' + id, id)]);
  vi.mocked(workItemComments).mockReset().mockResolvedValue([]);
});

describe("a work item's history", () => {
  it('reads every page of the events, then the sends, when it mounts', async () => {
    const { result } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.pathname).toBe('/api/v1/factory/work-items/' + ITEM + '/events');
    expect(Object.fromEntries(pending[0].url.searchParams)).toEqual({ after: '0', limit: '500', epoch: '1' });
    answer(0, page([event(3), event(5)], 9, true));
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('after')).toBe('5');
    answer(0, page([event(7)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    expect(result.current.events.map(row => row.seq)).toEqual([3, 5, 7]);
    expect(result.current.failed).toBe(false);
    expect(listWorkItemSends).toHaveBeenCalledWith(ITEM, expect.any(AbortSignal));
  });

  /* Until then, its empty events would read as no end, sign-off or Start,
     so the page's Start card waits for `loaded`. */
  it('reads as loaded once an events read succeeds, empty or not, and not before it, after a failed first read, or for a new work item', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(result.current.loaded).toBe(false);
    answer(0, null, 500);
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loaded).toBe(false);
    act(() => result.current.retry());
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 9));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.events).toEqual([]);
    /* A later read that fails keeps what the last one got. */
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, null, 500);
    await act(async () => {});
    expect(result.current.loaded).toBe(true);
    rerender({ id: OTHER, epoch: 1, live: true, change: UNCHANGED });
    expect(result.current.loaded).toBe(false);
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(4, OTHER)], 9));
    await waitFor(() => expect(result.current.loaded).toBe(true));
  });

  it('reads only the events after the last read when a frame names the work item, and adds them once each', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('after')).toBe('9');
    answer(0, page([event(3), event(10)], 10));
    await waitFor(() => expect(result.current.events.map(row => row.seq)).toEqual([3, 10]));
    expect(listWorkItemSends).toHaveBeenCalledTimes(1);
  });

  it("reads nothing for a frame of a chat kind the events route leaves out", async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 2, sends: 0, chat: 2, comments: 0 } });
    await act(async () => {});
    expect(pending).toHaveLength(0);
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 3, sends: 0, chat: 2, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('after')).toBe('9');
  });

  it('reads the sends again when a tray send of the work item changes', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    vi.mocked(listWorkItemSends).mockResolvedValueOnce([send('a'), send('b')]);
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 1, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 10));
    await waitFor(() => expect(result.current.sends.map(row => row.send_id)).toEqual(['a', 'b']));
    expect(listWorkItemSends).toHaveBeenCalledTimes(2);
  });

  it('reads everything again when the stream turns live after a drop, and not while it is down', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    rerender({ id: ITEM, epoch: 1, live: false, change: UNCHANGED });
    await act(async () => {});
    expect(pending).toHaveLength(0);
    rerender({ id: ITEM, epoch: 1, live: true, change: UNCHANGED });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('after')).toBe('0');
    answer(0, page([event(3), event(4)], 12));
    await waitFor(() => expect(result.current.events.map(row => row.seq)).toEqual([3, 4]));
    expect(listWorkItemSends).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(workItemComments).toHaveBeenCalledTimes(2));
  });

  it("reads the work item's comments when it mounts, and again, with no sends read, when a comment frame names it", async () => {
    vi.mocked(workItemComments).mockResolvedValueOnce([comment('c1')]).mockResolvedValueOnce([comment('c1'), comment('c2')]);
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 9));
    await waitFor(() => expect(result.current.comments.map(row => row.id)).toEqual(['c1']));
    expect(workItemComments).toHaveBeenCalledWith(ITEM, expect.any(AbortSignal));
    /* The events route serves the comment's own event, so the events after the last read are read too. */
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 1 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 10));
    await waitFor(() => expect(result.current.comments.map(row => row.id)).toEqual(['c1', 'c2']));
    expect(listWorkItemSends).toHaveBeenCalledTimes(1);
  });

  /* The comments' failure is their own: the events and sends still read as loaded. */
  it('says the comments read failed with Retry offered, reads them again on its own, and clears the failure once they land', async () => {
    vi.mocked(workItemComments).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([comment('c1')]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { result } = mount();
      await act(async () => {});
      answer(0, page([event(3)], 9));
      await act(async () => {});
      expect(workItemComments).toHaveBeenCalledTimes(1);
      expect(result.current).toMatchObject({ loaded: true, comments: [], failed: false, commentsFailure: { retry: true } });
      expect(result.current.events).toHaveLength(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS - 1); });
      expect(workItemComments).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(workItemComments).toHaveBeenCalledTimes(2);
      expect(result.current.comments.map(row => row.id)).toEqual(['c1']);
      expect(result.current).toMatchObject({ failed: false, commentsFailure: null });
      expect(pending).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /* A refusal a resend would only repeat offers no Retry and waits for a
     reason to read again, as the stream turning live again. */
  it('says a refused first comments read failed for good, reads them no more on its own, and reads them when the stream is live again', async () => {
    vi.mocked(workItemComments).mockRejectedValueOnce(new WorkItemRequestError(403, 'forbidden', null, 'forbidden'))
      .mockResolvedValueOnce([comment('c1')]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { result, rerender } = mount();
      await act(async () => {});
      answer(0, page([], 9));
      await act(async () => {});
      expect(result.current).toMatchObject({ loaded: true, comments: [], failed: false, commentsFailure: { retry: false } });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(workItemComments).toHaveBeenCalledTimes(1);
      rerender({ id: ITEM, epoch: 1, live: false, change: UNCHANGED });
      rerender({ id: ITEM, epoch: 1, live: true, change: UNCHANGED });
      await act(async () => {});
      answer(0, page([], 9));
      await act(async () => {});
      expect(workItemComments).toHaveBeenCalledTimes(2);
      expect(result.current.comments.map(row => row.id)).toEqual(['c1']);
      expect(result.current.commentsFailure).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the comments it has when a later read is refused, and reads them no more on its own', async () => {
    vi.mocked(workItemComments).mockResolvedValueOnce([comment('c1')])
      .mockRejectedValueOnce(new WorkItemRequestError(404, 'work_item_not_found', null, 'work_item_not_found'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { result, rerender } = mount();
      await act(async () => {});
      answer(0, page([], 9));
      await act(async () => {});
      expect(result.current.comments.map(row => row.id)).toEqual(['c1']);
      rerender({ id: ITEM, epoch: 1, live: true, change: { events: 0, sends: 0, chat: 0, comments: 1 } });
      await act(async () => {});
      expect(workItemComments).toHaveBeenCalledTimes(2);
      expect(result.current.comments.map(row => row.id)).toEqual(['c1']);
      expect(result.current).toMatchObject({ failed: false, commentsFailure: null });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(workItemComments).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a read the store's new epoch overtook, and reads the new epoch from the start", async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    rerender({ id: ITEM, epoch: 2, live: true, change: UNCHANGED });
    await waitFor(() => expect(pending).toHaveLength(2));
    answer(0, page([event(3)], 9));
    answer(0, page([event(1)], 1, false, 2));
    await waitFor(() => expect(result.current.events.map(row => row.seq)).toEqual([1]));
    expect(queries()).toEqual([[ITEM, '0', '1'], [ITEM, '0', '2']]);
  });

  it('drops a page that names another epoch and a 409, and says nothing failed', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9, false, 2));
    await waitFor(() => expect(listWorkItemSends).toHaveBeenCalled());
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, null, 409);
    await act(async () => {});
    expect(result.current.events).toEqual([]);
    expect(result.current.failed).toBe(false);
  });

  it('shows nothing of the last work item while the new one reads, and drops the old read when it lands', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    rerender({ id: OTHER, epoch: 1, live: true, change: UNCHANGED });
    expect(result.current).toMatchObject({ events: [], sends: [], failed: false });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].url.pathname).toBe('/api/v1/factory/work-items/' + OTHER + '/events');
    answer(0, page([event(11)], 11));
    answer(0, page([event(4, OTHER)], 9));
    await waitFor(() => expect(result.current.sends.map(row => row.send_id)).toEqual(['s-' + OTHER]));
    expect(result.current.events.map(row => [row.seq, row.work_item_id])).toEqual([[4, OTHER]]);
  });

  it('keeps the events it has when a later read fails, says it failed only with nothing to show, and reads again on Retry', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, null, 500);
    await act(async () => {});
    expect(result.current).toMatchObject({ failed: false });
    expect(result.current.events).toHaveLength(1);

    const other = mount({ id: OTHER });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, null, 500);
    await waitFor(() => expect(other.result.current.failed).toBe(true));
    act(() => other.result.current.retry());
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(4, OTHER)], 9));
    await waitFor(() => expect(other.result.current).toMatchObject({ failed: false }));
    expect(other.result.current.events).toHaveLength(1);
  });

  /* No Retry shows while the page has events, and the item's last frame,
     such as its agent's end, may already have come. */
  it('reads again on its own after a failed read with events to show, waiting longer each time it fails', async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.sends).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 0, chat: 0, comments: 0 } });
      await act(async () => {});
      expect(pending).toHaveLength(1);
      answer(0, null, 500);
      await act(async () => {});
      await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS - 1); });
      expect(pending).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(pending.map(read => read.url.searchParams.get('after'))).toEqual(['9']);
      answer(0, null, 500);
      await act(async () => {});
      await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS); });
      expect(pending).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS); });
      expect(pending).toHaveLength(1);
      answer(0, page([event(10)], 10));
      await act(async () => {});
      expect(result.current.events.map(row => row.seq)).toEqual([3, 10]);
      expect(result.current.failed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  /* A reader with no Retry, as the agent's page, still gets the history
     once the sidecar answers. */
  it('reads the whole history again on its own after a failed first read, and says it failed until one lands', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { result } = mount();
      await act(async () => {});
      answer(0, null, 500);
      await act(async () => {});
      expect(result.current).toMatchObject({ failed: true, loaded: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_RETRY_MS - 1); });
      expect(pending).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(pending.map(read => read.url.searchParams.get('after'))).toEqual(['0']);
      answer(0, null, 500);
      await act(async () => {});
      expect(result.current).toMatchObject({ failed: true, loaded: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * HISTORY_RETRY_MS); });
      expect(pending.map(read => read.url.searchParams.get('after'))).toEqual(['0']);
      answer(0, page([event(3)], 9));
      await act(async () => {});
      expect(result.current).toMatchObject({ failed: false, loaded: true });
      expect(result.current.events.map(row => row.seq)).toEqual([3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the events alone for a reader that needs no sends or comments, on mount, a frame, a live stream again and Retry', async () => {
    const { result, rerender } = renderHook(({ change, live }: { change: WorkItemFrameCounts; live: boolean }) =>
      useWorkItemHistory(ITEM, 1, live, change, { eventsOnly: true }), { initialProps: { change: UNCHANGED, live: true } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3)], 9));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    rerender({ change: { events: 1, sends: 1, chat: 0, comments: 1 }, live: true });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('after')).toBe('9');
    answer(0, page([event(10)], 10));
    await waitFor(() => expect(result.current.events.map(row => row.seq)).toEqual([3, 10]));
    rerender({ change: { events: 1, sends: 1, chat: 0, comments: 1 }, live: false });
    rerender({ change: { events: 1, sends: 1, chat: 0, comments: 1 }, live: true });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3), event(10)], 10));
    act(() => result.current.retry());
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([event(3), event(10)], 10));
    await act(async () => {});
    expect(listWorkItemSends).not.toHaveBeenCalled();
    expect(workItemComments).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ sends: [], comments: [], failed: false, commentsFailure: null });
  });

  it('says nothing failed when a later read fails after an empty history loaded', async () => {
    vi.mocked(listWorkItemSends).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    const { result, rerender } = mount();
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, page([], 9));
    await waitFor(() => expect(listWorkItemSends).toHaveBeenCalledTimes(1));
    rerender({ id: ITEM, epoch: 1, live: true, change: { events: 1, sends: 1, chat: 0, comments: 0 } });
    await waitFor(() => expect(pending).toHaveLength(1));
    answer(0, null, 500);
    await waitFor(() => expect(listWorkItemSends).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(result.current).toMatchObject({ events: [], sends: [], failed: false });
  });

  it('reads nothing before the page knows the store epoch', async () => {
    const { result, rerender } = mount({ epoch: undefined });
    await act(async () => {});
    expect(authFetch).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ events: [], sends: [], failed: false });
    rerender({ id: ITEM, epoch: 3, live: true, change: UNCHANGED });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].url.searchParams.get('epoch')).toBe('3');
  });
});
