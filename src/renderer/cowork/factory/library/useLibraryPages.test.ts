import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { folderLevelAnswer } from './folderTreeFixtures';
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
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const page: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'The retry race',
  path: 'findings/2026-12-03-the-retry-race-p1.md', work_item_id: null, work_item_title: null,
  writer_session_id: 'start-12', writer_flow_agent: 'start_work', read_at: null, asked: null, head_version: 1,
  updated_at: '2026-12-03T11:10:00Z', trashed_at: null, file_missing: false,
};
const inTrash: PageSummary = { ...page, trashed_at: '2026-12-05T10:00:00Z' };

/* A sidecar whose list reads each wait until the test answers them, in the
   order they started, whose Delete answers `deleteStatus`, and whose Linear
   retries each answer as `retry` does. */
function sidecar() {
  const state = {
    reads: [] as ((rows: PageSummary[]) => void)[],
    deleteStatus: 204,
    retried: [] as string[],
    retry: async () => json({}),
  };
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const { pathname } = new URL(url);
    if (pathname.split('?')[0].endsWith('/factory/state')) return json({ epoch: 1, as_of_seq: 0 });
    if (pathname.endsWith('/library/pages')) {
      return new Promise<Response>(resolve => { state.reads.push(rows => resolve(json({ pages: rows }))); });
    }
    if (options.method === 'DELETE') return new Response(null, { status: state.deleteStatus });
    if (pathname.endsWith('/retry')) {
      state.retried.push(pathname.replace('/api/v1/factory', ''));
      return state.retry();
    }
    return folderLevelAnswer([], url) ?? json({}, 404);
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

it('holds a Linear retry through a list read that started before its answer, and sends no second one meanwhile', async () => {
  const state = sidecar();
  let answerRetry!: () => void;
  state.retry = () => new Promise(resolve => { answerRetry = () => resolve(json({})); });
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page]);
  expect(result.current.retryOf('p1')).toEqual({ busy: false, failure: null });
  act(() => { void result.current.retrySync(page); void result.current.retrySync(page); });
  expect(result.current.retryOf('p1').busy).toBe(true);
  expect(result.current.retryOf('p2').busy).toBe(false);
  await waitFor(() => expect(state.retried).toEqual(['/library/pages/p1/linear-sync/retry']));
  /* A stream frame starts a read that can't see what the retry did. */
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(state.reads).toHaveLength(2));
  await act(async () => { answerRetry(); });
  await answer(state, 2, [page]);
  expect(result.current.retryOf('p1').busy).toBe(true);
  /* The read that the retry asked for runs next, and the row takes its word. */
  await answer(state, 3, [page]);
  expect(result.current.retryOf('p1')).toEqual({ busy: false, failure: null });
  expect(state.retried).toHaveLength(1);
});

it('says why a Linear retry failed for ten seconds, whatever a list read brings', async () => {
  const state = sidecar();
  state.retry = async () => { throw new TypeError('Failed to fetch'); };
  const { result, unmount } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [page]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await act(async () => { await result.current.retrySync(page); });
  const failed = { busy: false, failure: { key: 'linearUpload.readError', image: null } };
  expect(result.current.retryOf('p1')).toEqual(failed);
  await act(async () => { state.reads[1]([page]); });
  act(() => { vi.advanceTimersByTime(9_000); });
  expect(result.current.listRead).toBe(2);
  expect(result.current.retryOf('p1')).toEqual(failed);
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(result.current.retryOf('p1')).toEqual({ busy: false, failure: null });
  /* A list that closes meanwhile leaves no timer behind. */
  await act(async () => { await result.current.retrySync(page); });
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('retries a findings document through its work item, and names its failure as the findings line does', async () => {
  const state = sidecar();
  state.retry = async () => json({ detail: 'document_unavailable' }, 409);
  const findings = { ...page, work_item_id: 'wi-1', is_findings_document: true };
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await answer(state, 1, [findings]);
  await act(async () => { await result.current.retrySync(findings); });
  expect(state.retried).toEqual(['/work-items/wi-1/findings-sync/retry']);
  expect(result.current.retryOf('p1').failure).toEqual({ key: 'findingsSync.documentUnavailable', image: null });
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

/* The folder group's reads: a sidecar whose list reads answer at once and
   whose level reads each wait until the test answers them, in the order
   they started, from `pages`. */
function treeSidecar(pages: PageSummary[]) {
  const state = { levels: [] as { dir: string; after: string | null; answer: () => void }[] };
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/factory/state')) return json({ epoch: 1, as_of_seq: 0 });
    if (pathname.endsWith('/library/pages')) return json({ pages: [] });
    const level = folderLevelAnswer(pages, url);
    if (!level) return json({}, 404);
    return new Promise<Response>(resolve => {
      state.levels.push({ dir: searchParams.get('dir') ?? '', after: searchParams.get('after'), answer: () => resolve(level) });
    });
  });
  return state;
}
const folderSource = (page_id: string, path: string, updated_at = '2026-12-03T11:10:00Z'): PageSummary =>
  ({ ...page, page_id, path, kind: 'source', file_origin: 'folder', writer_session_id: null, writer_flow_agent: null, updated_at });
/* Answers every level read still waiting, oldest first. */
async function answerLevels(state: ReturnType<typeof treeSidecar>) {
  await act(async () => { for (const read of state.levels.splice(0)) read.answer(); });
}

it('keeps a folder opened while a refresh runs, and forgets one folded while it runs', async () => {
  const state = treeSidecar([folderSource('a1', 'a/one.md'), folderSource('b1', 'b/one.md')]);
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await waitFor(() => expect(state.levels.length).toBeGreaterThan(0));
  await answerLevels(state);
  await waitFor(() => expect(result.current.tree.levels.get('')?.level.total).toBe(2));
  act(() => result.current.tree.openFolder('b'));
  await answerLevels(state);
  await waitFor(() => expect(ids(result.current.treePages)).toEqual(['b1']));
  /* A refresh starts with b open. While it reads, a opens and b folds. */
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(state.levels.map(read => read.dir)).toEqual(['', 'b']));
  const refresh = state.levels.splice(0);
  act(() => { result.current.tree.openFolder('a'); });
  act(() => { result.current.tree.closeFolder('b'); });
  await answerLevels(state);
  await act(async () => { for (const read of refresh) read.answer(); });
  await waitFor(() => expect(ids(result.current.treePages)).toEqual(['a1']));
  expect([...result.current.tree.open]).toEqual(['a']);
  expect([...result.current.tree.levels.keys()].sort()).toEqual(['', 'a']);
});

it('reads a level\'s next part again when a refresh replaces the rows that part follows', async () => {
  const files = Array.from({ length: 450 }, (_, n) => folderSource('m' + n, `memos/m${n}.md`,
    new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString()));
  const state = treeSidecar(files);
  const { result } = renderHook(() => useLibraryPages('auth', true));
  await waitFor(() => expect(state.levels.length).toBeGreaterThan(0));
  await answerLevels(state);
  act(() => result.current.tree.openFolder('memos'));
  await answerLevels(state);
  await waitFor(() => expect(result.current.treePages).toHaveLength(200));
  /* The next part's read starts, then a refresh reads the 200 loaded rows again and lands first. */
  act(() => { void result.current.tree.loadMore('memos'); });
  await waitFor(() => expect(state.levels.map(read => [read.dir, read.after])).toEqual([['memos', '200']]));
  const part = state.levels.splice(0);
  act(() => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
  await waitFor(() => expect(state.levels).toHaveLength(2));
  await answerLevels(state);
  await act(async () => { part[0].answer(); });
  // The overtaken part joins nothing, and the next part is read again after the refreshed rows.
  await waitFor(() => expect(state.levels.map(read => [read.dir, read.after])).toEqual([['memos', '200']]));
  expect(result.current.treePages).toHaveLength(200);
  await answerLevels(state);
  await waitFor(() => expect(result.current.treePages).toHaveLength(400));
  expect(new Set(ids(result.current.treePages)).size).toBe(400);
});
