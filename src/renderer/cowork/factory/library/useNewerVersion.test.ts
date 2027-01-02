import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetDocumentVisibility, setDocumentVisibility } from '../../../../../tests/helpers/visibility';
import { listVersions, type PageActorKind, type PageVersion } from './pages';
import { useNewerVersion, type UseNewerVersionOptions } from './useNewerVersion';

vi.mock('./pages', () => ({ listVersions: vi.fn() }));
/* The main window's hide and show signal, which the app's visibility joins
   to the document's. */
vi.mock('../../../platform/host', () => ({
  host: { onWindowVisibility: () => () => {} },
}));

const PAGE = 'pg_1';
const INTERVAL_MS = 30_000;

function version(number: number, kind: PageActorKind = 'session'): PageVersion {
  return {
    page_id: PAGE, version: number, sha256: 'sha-' + number, base_version: number - 1,
    actor: { kind, id: kind === 'session' ? 'build-12a' : null }, summary: null, restored_from: null,
    created_at: '2026-12-06T12:00:00Z',
  };
}

/* What each list answers, newest first. */
let versions: PageVersion[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  versions = [version(5, 'user'), version(4)];
  vi.mocked(listVersions).mockImplementation(async () => versions);
});

afterEach(() => {
  cleanup();
  /* The app's visibility remembers the last state it announced, so each test
     ends visible. */
  setDocumentVisibility('visible');
  resetDocumentVisibility();
  vi.resetAllMocks();
  vi.useRealTimers();
});

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const listings = () => vi.mocked(listVersions).mock.calls.length;
const focusWindow = () => act(() => { window.dispatchEvent(new FocusEvent('focus')); });

function watch(options: Partial<UseNewerVersionOptions> = {}) {
  return renderHook((props: UseNewerVersionOptions) => useNewerVersion(props), {
    initialProps: {
      pageId: PAGE, baseVersion: 5, ownVersions: new Set<number>(), headVersion: 5, connected: true, ...options,
    },
  });
}

/* Makes each list wait until the test answers it. */
function holdLists(): { signal: AbortSignal; answer: (versions: PageVersion[]) => void }[] {
  const held: { signal: AbortSignal; answer: (versions: PageVersion[]) => void }[] = [];
  vi.mocked(listVersions).mockImplementation((_pageId, signal) =>
    new Promise<PageVersion[]>(resolve => { held.push({ signal, answer: resolve }); }));
  return held;
}

it('answers null while no version is newer than the draft\'s base', async () => {
  const { result } = watch();
  await wait();
  expect(vi.mocked(listVersions).mock.calls).toEqual([[PAGE, expect.any(AbortSignal)]]);
  expect(result.current.newer).toBeNull();
});

it('answers the newest version above the base', async () => {
  versions = [version(7, 'external'), version(6), version(5, 'user')];
  const { result } = watch();
  await wait();
  expect(result.current.newer).toEqual(version(7, 'external'));
});

it('answers the listed versions with their links, which a join walks, and none before the first list answers', async () => {
  versions = [version(7, 'external'), { ...version(6), base_version: 4 }, version(5, 'user')];
  const held = holdLists();
  const { result } = watch();
  expect(result.current.versions).toEqual([]);
  await wait();
  held[0].answer(versions);
  await wait();
  expect(result.current.versions).toEqual(versions);
  expect(result.current.versions[1].base_version).toBe(4);
});

it('skips the versions this window saved, without listing again', async () => {
  versions = [version(7, 'user'), version(6), version(5, 'user')];
  const { result, rerender } = watch({ ownVersions: new Set([7]) });
  await wait();
  expect(result.current.newer).toEqual(version(6));

  /* The window's save raced version 6 and became version 7, the draft's new base. */
  rerender({ pageId: PAGE, baseVersion: 7, ownVersions: new Set([7]), headVersion: 5, connected: true });
  expect(result.current.newer).toBeNull();
  rerender({ pageId: PAGE, baseVersion: 5, ownVersions: new Set([6, 7]), headVersion: 5, connected: true });
  expect(result.current.newer).toBeNull();
  expect(listings()).toBe(1);
});

it('lists at once when the page\'s head moves', async () => {
  const { result, rerender } = watch();
  await wait();
  expect(result.current.newer).toBeNull();
  versions = [version(6), version(5, 'user')];
  rerender({ pageId: PAGE, baseVersion: 5, ownVersions: new Set(), headVersion: 6, connected: true });
  await wait();
  expect(listings()).toBe(2);
  expect(result.current.newer).toEqual(version(6));
});

it("lists at once when the sidecar refuses a save for a newer version's text", async () => {
  const { result, rerender } = watch();
  await wait();
  versions = [version(6, 'user'), version(5, 'user')];
  rerender({ pageId: PAGE, baseVersion: 5, ownVersions: new Set(), headVersion: 5, connected: true, refused: true });
  await wait();
  expect(listings()).toBe(2);
  expect(result.current.newer).toEqual(version(6, 'user'));
});

it('lists when the window gains focus', async () => {
  const { result } = watch();
  await wait();
  versions = [version(6, 'external'), version(5, 'user')];
  focusWindow();
  await wait();
  expect(listings()).toBe(2);
  expect(result.current.newer).toEqual(version(6, 'external'));
});

it('lists every 30 seconds while the window is visible, and once when it shows again', async () => {
  watch();
  await wait();
  await wait(INTERVAL_MS - 1);
  expect(listings()).toBe(1);
  await wait(1);
  expect(listings()).toBe(2);

  act(() => setDocumentVisibility('hidden'));
  await wait(3 * INTERVAL_MS);
  expect(listings()).toBe(2);

  act(() => setDocumentVisibility('visible'));
  await wait();
  expect(listings()).toBe(3);
  await wait(INTERVAL_MS);
  expect(listings()).toBe(4);
});

it('lists nothing while disconnected, and lists once the connection is back', async () => {
  versions = [version(6), version(5, 'user')];
  const { result, rerender } = watch({ connected: false });
  await wait(3 * INTERVAL_MS);
  focusWindow();
  act(() => setDocumentVisibility('hidden'));
  act(() => setDocumentVisibility('visible'));
  await wait();
  expect(listings()).toBe(0);
  expect(result.current.newer).toBeNull();

  rerender({ pageId: PAGE, baseVersion: 5, ownVersions: new Set(), headVersion: 5, connected: true });
  await wait();
  expect(listings()).toBe(1);
  expect(result.current.newer).toEqual(version(6));
});

it('keeps the last answer when a list fails', async () => {
  versions = [version(6), version(5, 'user')];
  const { result } = watch();
  await wait();
  expect(result.current.newer).toEqual(version(6));

  vi.mocked(listVersions).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  focusWindow();
  await wait();
  expect(listings()).toBe(2);
  expect(result.current.newer).toEqual(version(6));
});

it('aborts its list when it unmounts, and lists nothing after', async () => {
  const held = holdLists();
  const { unmount } = watch();
  await wait();
  expect(held).toHaveLength(1);
  expect(held[0].signal.aborted).toBe(false);
  unmount();
  expect(held[0].signal.aborted).toBe(true);

  /* No timer, focus or visibility change lists for a closed edit. */
  await wait(3 * INTERVAL_MS);
  focusWindow();
  act(() => setDocumentVisibility('hidden'));
  act(() => setDocumentVisibility('visible'));
  await wait();
  expect(listings()).toBe(1);
});

it('aborts a list when a newer one starts, and drops its late answer', async () => {
  const held = holdLists();
  const { result } = watch();
  await wait();
  focusWindow();
  expect(held).toHaveLength(2);
  expect(held[0].signal.aborted).toBe(true);
  expect(held[1].signal.aborted).toBe(false);

  held[0].answer([version(8), version(5, 'user')]);
  await wait();
  expect(result.current.newer).toBeNull();
  held[1].answer([version(6), version(5, 'user')]);
  await wait();
  expect(result.current.newer).toEqual(version(6));
});

it('uses Activity’s list for the same head and asks its owner to refresh on focus and idle polling', async () => {
  const history = { reload: vi.fn(), versions: [version(6)] };
  const { result } = watch({ headVersion: 6, history });
  await wait();
  expect(result.current.newer).toEqual(version(6));
  expect(history.reload).not.toHaveBeenCalled();
  focusWindow();
  await wait(INTERVAL_MS);
  expect(history.reload).toHaveBeenCalledTimes(2);
  expect(listings()).toBe(0);
});

it("asks Activity's list to load again at once when the sidecar refuses a save for a newer version's text", async () => {
  const history = { reload: vi.fn(), versions: [version(5, 'user')] };
  const { rerender } = watch({ history });
  await wait();
  expect(history.reload).not.toHaveBeenCalled();
  rerender({ pageId: PAGE, baseVersion: 5, ownVersions: new Set(), headVersion: 5, connected: true, history, refused: true });
  expect(history.reload).toHaveBeenCalledOnce();
  expect(listings()).toBe(0);
});
