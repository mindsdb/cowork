import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LibraryHttpError, type PageSummary } from './pages';
import { useLibraryPages } from './useLibraryPages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}
beforeEach(() => { Stream.instances = []; vi.stubGlobal('EventSource', Stream); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const page: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'The retry race',
  path: 'findings/2026-12-03-the-retry-race-p1.md', work_item_id: null, work_item_title: null, work_item_number: null,
  writer_session_id: 'start-12', writer_flow_agent: 'start_work', read_at: null, asked: null, head_version: 1,
  updated_at: '2026-12-03T11:10:00Z', trashed_at: null, purge_at: null, file_missing: false,
};
const inTrash: PageSummary = { ...page, trashed_at: '2026-12-05T10:00:00Z', purge_at: '2027-01-04T10:00:00Z' };

/* A sidecar whose list reads each wait until the test answers them, in the
   order they started, and whose Delete answers `deleteStatus`. */
function sidecar() {
  const state = {
    reads: [] as ((rows: PageSummary[]) => void)[],
    deleteStatus: 204,
  };
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/factory/state')) return json({ epoch: 1, as_of_seq: 0 });
    if (pathname.endsWith('/library/pages')) {
      return new Promise<Response>(resolve => { state.reads.push(rows => resolve(json({ pages: rows }))); });
    }
    if (options.method === 'DELETE') return new Response(null, { status: state.deleteStatus });
    return json({}, 404);
  });
  return state;
}

const ids = (pages: PageSummary[]) => pages.map(row => row.page_id);

/* Answers the list read numbered `read` (from 1) with `rows`. */
async function answer(state: ReturnType<typeof sidecar>, read: number, rows: PageSummary[]) {
  await waitFor(() => expect(state.reads).toHaveLength(read));
  await act(async () => { state.reads[read - 1](rows); });
}

it('holds a move through a list read that started before it ended, then takes the next read\'s word', async () => {
  const state = sidecar();
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page]);
  expect(ids(result.current.pages)).toEqual(['p1']);
  /* A stream frame starts a read that can't see the move. */
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(state.reads).toHaveLength(2));
  await act(async () => { await result.current.move('p1', 'trashed'); });
  expect(ids(result.current.trash)).toEqual(['p1']);

  await answer(state, 2, [page]);
  expect(ids(result.current.trash)).toEqual(['p1']);
  expect(result.current.pages).toEqual([]);
  /* The read the move asked for runs next. Its word wins, even when it lists
     the page again, as after a Restore in another window. */
  await answer(state, 3, [page]);
  expect(ids(result.current.pages)).toEqual(['p1']);
  expect(result.current.trash).toEqual([]);
});

it('puts a failed move back until a fresh read lands, and reads a 404 as the move already made', async () => {
  const state = sidecar();
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page]);

  state.deleteStatus = 500;
  let failure: unknown;
  await act(async () => { failure = await result.current.move('p1', 'trashed').catch((error: unknown) => error); });
  expect(failure).toBeInstanceOf(LibraryHttpError);
  expect(ids(result.current.pages)).toEqual(['p1']);
  /* A read that says the page moved after all wins over the put-back. */
  await answer(state, 2, [inTrash]);
  expect(ids(result.current.trash)).toEqual(['p1']);

  /* The page is already in the Trash, so a Delete answers 404. */
  state.deleteStatus = 404;
  await act(async () => { await result.current.move('p1', 'trashed'); });
  expect(ids(result.current.trash)).toEqual(['p1']);
  expect(result.current.moving.size).toBe(0);
  await answer(state, 3, [inTrash]);
  expect(ids(result.current.trash)).toEqual(['p1']);
});

it('keeps the listing the search keys on until a list read lands, whatever the moves show', async () => {
  const state = sidecar();
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page, { ...inTrash, page_id: 'p2' }]);
  const listing = result.current.listing;
  expect(ids(listing)).toEqual(['p1']);
  await act(async () => { await result.current.move('p1', 'trashed'); });
  expect(result.current.pages).toEqual([]);
  expect(result.current.listing).toBe(listing);
  await answer(state, 2, [inTrash, { ...inTrash, page_id: 'p2' }]);
  expect(result.current.listing).toEqual([]);
});

it("counts each page's tray_send.changed frames, and reads the list again for the watcher's stop but not for a tray send", async () => {
  const state = sidecar();
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page]);
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  const frame = (seq: number, kind: string, data: object) => act(() => {
    Stream.instances[0].dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ seq, project_id: 'auth', kind, data }) }));
  });
  frame(1, 'tray_send.changed', { page_id: 'p1', send_id: 'ts_1' });
  frame(2, 'tray_send.changed', { page_id: 'p1', send_id: 'ts_1' });
  /* A frame that names no page counts for none. */
  frame(3, 'tray_send.changed', { send_id: 'ts_2' });
  expect(result.current.trayChanges).toEqual({ p1: 2 });
  expect(state.reads).toHaveLength(1);
  frame(4, 'library.watcher_stopped', {});
  await waitFor(() => expect(state.reads).toHaveLength(2));
  expect(result.current.trayChanges).toEqual({ p1: 2 });
});
