// The store's job is to be careful. Every test here is about a way it could
// wrongly conclude "deleted": a failed request read as an empty list, an index
// that predates the artifact, a scope it was never fetched for.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api', () => ({
  fetchArtifactsStrict: vi.fn(),
  deleteArtifact: vi.fn(),
}));

import { deleteArtifact, fetchArtifactsStrict } from '../api';
import {
  __resetForTests,
  artifactCardById,
  artifactCardBySlug,
  artifactDeletedNow,
  deleteArtifactAndSync,
  noteArtifactChanged,
  noteArtifactCreated,
  noteArtifactRenamed,
  noteArtifactsFromSteps,
  onArtifactChanged,
  onArtifactDeleted,
  onArtifactRenamed,
  revalidate,
  scopeKeyOf,
  setArtifactsScope,
  useArtifactLiveness,
} from './artifactsStore';
import { renderHook } from '@testing-library/react';

const serverCard = (o = {}) => ({
  id: '7db94eb8',
  slug: 'clock-7db94eb8',
  projectId: 'proj-1',
  folder: '/proj/.anton/artifacts/clock-7db94eb8',
  path: '/proj/.anton/artifacts/clock-7db94eb8/index.html',
  ...o,
});

const chatCard = (o = {}) => ({
  id: '7db94eb8',
  slug: 'clock-7db94eb8',
  projectId: 'proj-1',
  canonicalPath: '/proj/.anton/artifacts/clock-7db94eb8/index.html',
  ...o,
});

const SCOPE = { projectId: 'proj-1', projectPath: '/proj' };

// A deferred promise so a test can observe the store mid-load.
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  __resetForTests();
  vi.mocked(fetchArtifactsStrict).mockReset();
  vi.mocked(deleteArtifact).mockReset();
});

describe('scopeKeyOf', () => {
  it('prefers projectId, falls back to projectPath, then global', () => {
    expect(scopeKeyOf({ projectId: 'a', projectPath: '/p' })).toBe('p:a');
    expect(scopeKeyOf({ projectPath: '/p' })).toBe('d:/p');
    expect(scopeKeyOf({})).toBe('g:');
    expect(scopeKeyOf(null)).toBe('g:');
  });
});

describe('loading the index', () => {
  it('reports a card the loaded list omits', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    artifactDeletedNow(chatCard());
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(true);
  });

  it('does not report a card the loaded list contains', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    setArtifactsScope(SCOPE);
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('passes the scope through to the fetcher', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    await revalidate();

    expect(fetchArtifactsStrict).toHaveBeenCalledWith({ projectId: 'proj-1', projectPath: '/proj' });
  });

  it('does not read a failed request as an empty list', async () => {
    // fetchArtifacts() (the non-strict sibling) swallows and returns [], which
    // would mark every card in the conversation deleted. This is why the store
    // has its own fetcher.
    vi.mocked(fetchArtifactsStrict).mockRejectedValue(new Error('offline'));
    setArtifactsScope(SCOPE);
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('keeps a previously loaded index when a later load fails', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    artifactDeletedNow(chatCard());
    await revalidate();
    vi.mocked(fetchArtifactsStrict).mockRejectedValue(new Error('offline'));
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(true);
  });

  it('coalesces concurrent loads into one request', async () => {
    const gate = deferred();
    vi.mocked(fetchArtifactsStrict).mockReturnValue(gate.promise);
    setArtifactsScope(SCOPE);
    const a = revalidate();
    const b = revalidate();
    gate.resolve([]);
    await Promise.all([a, b]);

    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1);
  });
});

describe('scope', () => {
  it('drops the index on a scope change', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    artifactDeletedNow(chatCard());
    await revalidate();
    expect(artifactDeletedNow(chatCard())).toBe(true);

    setArtifactsScope({ projectId: 'proj-2', projectPath: '/other' });

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('ignores a scope object with the same values', async () => {
    // ChatView rebuilds `{ projectId, projectPath }` on every render, so a
    // by-reference comparison would reload forever.
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope({ ...SCOPE });
    artifactDeletedNow(chatCard());
    await revalidate();
    setArtifactsScope({ ...SCOPE });
    setArtifactsScope({ ...SCOPE });

    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1);
    expect(artifactDeletedNow(chatCard())).toBe(true);
  });
});

describe('tombstones', () => {
  it('reports a deleted artifact without waiting for a refetch', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    setArtifactsScope(SCOPE);
    await revalidate();
    expect(artifactDeletedNow(chatCard())).toBe(false);

    // The list still contains it — only the tombstone can be the reason.
    await deleteArtifactAndSync(serverCard());

    expect(artifactDeletedNow(chatCard())).toBe(true);
  });

  it('does not tombstone when the DELETE fails, and rethrows', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    vi.mocked(deleteArtifact).mockRejectedValue(new Error('Delete failed (500)'));
    setArtifactsScope(SCOPE);
    await revalidate();

    await expect(deleteArtifactAndSync(serverCard())).rejects.toThrow('Delete failed (500)');
    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('survives a load, unlike born', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    setArtifactsScope(SCOPE);
    await revalidate();
    await deleteArtifactAndSync(serverCard());
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(true);
  });
});

describe('onArtifactDeleted', () => {
  it('hands listeners the card once the server confirms the delete', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    const listener = vi.fn();
    onArtifactDeleted(listener);

    await deleteArtifactAndSync(serverCard());

    expect(listener).toHaveBeenCalledWith(serverCard());
  });

  it('stays silent when the DELETE fails', async () => {
    vi.mocked(deleteArtifact).mockRejectedValue(new Error('Delete failed (500)'));
    const listener = vi.fn();
    onArtifactDeleted(listener);

    await expect(deleteArtifactAndSync(serverCard())).rejects.toThrow('Delete failed (500)');
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not turn a listener error into a failed delete', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    const after = vi.fn();
    onArtifactDeleted(() => { throw new Error('boom'); });
    onArtifactDeleted(after);

    await expect(deleteArtifactAndSync(serverCard())).resolves.toEqual({ status: 'deleted' });
    expect(after).toHaveBeenCalled();
  });

  it('stops calling a listener after it unsubscribes', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    const listener = vi.fn();
    const unsubscribe = onArtifactDeleted(listener);
    unsubscribe();

    await deleteArtifactAndSync(serverCard());

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('born', () => {
  it('shields an artifact created after the index was loaded', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    artifactDeletedNow(chatCard()); // on screen before the list was asked for
    await revalidate();
    expect(artifactDeletedNow(chatCard())).toBe(true);

    noteArtifactCreated(chatCard());

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('expires once the list has been read again at every re-check and still lacks it', async () => {
    // Otherwise born would permanently mask an out-of-app deletion (§8.7),
    // which is the very symptom this ticket is about.
    vi.useFakeTimers();
    try {
      vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
      setArtifactsScope(SCOPE);
      await revalidate();
      noteArtifactCreated(chatCard());
      await revalidate();
      // The turn-end load missed it: covered while the list is read again.
      expect(artifactDeletedNow(chatCard())).toBe(false);
      const calls = vi.mocked(fetchArtifactsStrict).mock.calls.length;
      for (const wait of [2000, 5000, 10000]) {
        await vi.advanceTimersByTimeAsync(wait);
        expect(artifactDeletedNow(chatCard())).toBe(false);
      }
      await vi.advanceTimersByTimeAsync(20000);
      expect(vi.mocked(fetchArtifactsStrict).mock.calls.length).toBe(calls + 4);
      expect(artifactDeletedNow(chatCard())).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays alive when a re-check finds an artifact the server listed late', async () => {
    // The server moves a turn's artifact into the project just after the turn
    // ends, so the turn-end load can miss it (ENG-6072).
    vi.useFakeTimers();
    try {
      vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
      setArtifactsScope(SCOPE);
      await revalidate();
      noteArtifactCreated(chatCard());
      await revalidate();
      expect(artifactDeletedNow(chatCard())).toBe(false);
      vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(artifactDeletedNow(chatCard())).toBe(false);
      // Confirmed: no more re-checks.
      const calls = vi.mocked(fetchArtifactsStrict).mock.calls.length;
      await vi.advanceTimersByTimeAsync(60000);
      expect(vi.mocked(fetchArtifactsStrict).mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the list again when the window comes back, at most every few seconds', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
      setArtifactsScope(SCOPE);
      const { unmount } = renderHook(() => useArtifactLiveness(chatCard()));
      await vi.advanceTimersByTimeAsync(0);
      const calls = vi.mocked(fetchArtifactsStrict).mock.calls.length;
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(fetchArtifactsStrict).mock.calls.length).toBe(calls);
      await vi.advanceTimersByTimeAsync(3000);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(fetchArtifactsStrict).mock.calls.length).toBe(calls + 1);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not expire an entry added while a load was already in flight', async () => {
    // That load's snapshot cannot possibly contain it.
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    await revalidate();

    const gate = deferred();
    vi.mocked(fetchArtifactsStrict).mockReturnValue(gate.promise);
    const inFlight = revalidate();
    noteArtifactCreated(chatCard());
    gate.resolve([]);
    await inFlight;

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('keeps its cover when the load that promised to replace it fails', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    await revalidate();
    noteArtifactCreated(chatCard());
    vi.mocked(fetchArtifactsStrict).mockRejectedValue(new Error('offline'));
    await revalidate();

    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('loses to a tombstone', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    vi.mocked(deleteArtifact).mockResolvedValue({ status: 'deleted' });
    setArtifactsScope(SCOPE);
    await revalidate();
    noteArtifactCreated(chatCard());
    await deleteArtifactAndSync(serverCard());

    expect(artifactDeletedNow(chatCard())).toBe(true);
  });
});

describe('a card the list was not asked about yet', () => {
  it('is not called deleted by a list fetched before it appeared, and is asked about once', async () => {
    // A turn that finished while the page was away (or in another tab) is
    // replayed from history: its artifact card first shows after the list was
    // read, and no artifact_created ever reached this page to cover it.
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([]);
    setArtifactsScope(SCOPE);
    await revalidate();
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1);

    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    expect(artifactDeletedNow(chatCard())).toBe(false);
    expect(artifactDeletedNow(chatCard())).toBe(false);
    await vi.waitFor(() => expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2));
    await revalidate();
    expect(artifactDeletedNow(chatCard())).toBe(false);
  });

  it('reads as deleted once a list asked for after it appeared lacks it', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    await revalidate();
    expect(artifactDeletedNow(chatCard())).toBe(false);
    await vi.waitFor(() => expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(artifactDeletedNow(chatCard())).toBe(true));
    // Asked once: no load per render.
    artifactDeletedNow(chatCard());
    await Promise.resolve();
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
  });

  it('stays as it is when that load fails, without asking again', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([]);
    setArtifactsScope(SCOPE);
    await revalidate();
    vi.mocked(fetchArtifactsStrict).mockRejectedValue(new Error('offline'));
    expect(artifactDeletedNow(chatCard())).toBe(false);
    await vi.waitFor(() => expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(artifactDeletedNow(chatCard())).toBe(false);
    await Promise.resolve();
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
  });
});

describe('noteArtifactsFromSteps', () => {
  it('takes the data of Artifact steps and ignores the rest', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    artifactDeletedNow(chatCard({ id: 'nope', slug: '', canonicalPath: '' }));
    await revalidate();

    noteArtifactsFromSteps([
      { badge: 'Tool', data: { id: 'nope' } },
      { badge: 'Artifact' },
      { badge: 'Artifact', data: chatCard() },
    ]);

    expect(artifactDeletedNow(chatCard())).toBe(false);
    // The Tool step's data must NOT have entered born. Had it, the miss on the
    // empty index would be shielded and this would read false — so `true` is
    // what proves the badge filter held.
    expect(artifactDeletedNow(chatCard({ id: 'nope', slug: '', canonicalPath: '' }))).toBe(true);
  });

  it('tolerates a non-array', () => {
    expect(() => noteArtifactsFromSteps(undefined)).not.toThrow();
  });
});

describe('live cards', () => {
  it('are never reported, whatever the index says', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    setArtifactsScope(SCOPE);
    await revalidate();

    expect(artifactDeletedNow(chatCard(), { live: true })).toBe(false);
  });
});

// The chat's quick-edit pill names an artifact by its slug (ENG-4227).
describe('noteArtifactRenamed', () => {
  it('retitles the loaded card and tells every listener, even after one throws', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard({ title: 'Clock' })]);
    await revalidate();
    const after = vi.fn();
    onArtifactRenamed(() => { throw new Error('boom'); });
    const stop = onArtifactRenamed(after);

    noteArtifactRenamed('7db94eb8', 'World clock');

    expect(artifactCardBySlug('clock-7db94eb8')).toMatchObject({ title: 'World clock' });
    expect(after).toHaveBeenCalledWith({ id: '7db94eb8', title: 'World clock' });
    stop();
    noteArtifactRenamed('7db94eb8', 'Clock');
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe('artifactCardBySlug', () => {
  beforeEach(() => {
    __resetForTests();
    vi.mocked(fetchArtifactsStrict).mockReset();
  });

  it('finds a loaded card by slug, and nothing before the load or for another slug', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard({ title: 'Clock' })]);
    expect(artifactCardBySlug('clock-7db94eb8')).toBeNull();
    await revalidate();
    expect(artifactCardBySlug('clock-7db94eb8')).toMatchObject({ title: 'Clock' });
    expect(artifactCardBySlug('other')).toBeNull();
    expect(artifactCardBySlug('')).toBeNull();
  });

  it('forgets the cards when the scope changes, and a deleted one', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard()]);
    await revalidate();
    vi.mocked(deleteArtifact).mockResolvedValue({ ok: true });
    await deleteArtifactAndSync(serverCard());
    expect(artifactCardBySlug('clock-7db94eb8')).toBeNull();

    vi.mocked(fetchArtifactsStrict).mockResolvedValue([serverCard({ slug: 'kept-1', id: 'aaaaaaaa', folder: '/x', path: '/x/i.html' })]);
    await revalidate();
    expect(artifactCardBySlug('kept-1')).not.toBeNull();
    setArtifactsScope(SCOPE);
    expect(artifactCardBySlug('kept-1')).toBeNull();
  });
});

describe('artifactCardById', () => {
  it('finds a loaded card by id', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([
      serverCard({ title: 'A' }),
      serverCard({ id: 'bbbbbbbb', slug: 'b-bbbbbbbb', title: 'B', folder: '/b', path: '/b/i.html' }),
    ]);
    await revalidate();
    expect(artifactCardById('7db94eb8')?.title).toBe('A');
    expect(artifactCardById('bbbbbbbb')?.title).toBe('B');
    expect(artifactCardById('missing')).toBeNull();
    expect(artifactCardById('')).toBeNull();
  });
});

describe('renames brought by a load', () => {
  it('tells rename listeners when a load brings a new title', async () => {
    const heard = [];
    onArtifactRenamed((e) => heard.push(e));
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A' })]);
    await revalidate();
    expect(heard).toEqual([]);
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A2' })]);
    await revalidate();
    expect(heard).toEqual([{ id: '7db94eb8', title: 'A2' }]);
  });

  it('keeps a rename made here from a load that started before it', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A' })]);
    await revalidate();
    const heard = [];
    onArtifactRenamed((e) => heard.push(e));
    const pending = deferred();
    vi.mocked(fetchArtifactsStrict).mockImplementationOnce(() => pending.promise);
    const load = revalidate();
    noteArtifactRenamed('7db94eb8', 'New');
    pending.resolve([serverCard({ title: 'A' })]);
    await load;
    expect(artifactCardById('7db94eb8').title).toBe('New');
    expect(heard).toEqual([{ id: '7db94eb8', title: 'New' }]);
  });

  it('starts a fresh load that supersedes one already in flight', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A' })]);
    await revalidate();
    const early = deferred();
    vi.mocked(fetchArtifactsStrict).mockImplementationOnce(() => early.promise)
      .mockResolvedValueOnce([serverCard({ title: 'Agent name' })]);
    const stale = revalidate();
    await revalidate({ fresh: true });
    early.resolve([serverCard({ title: 'A' })]);
    await stale;
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(3);
    expect(artifactCardById('7db94eb8').title).toBe('Agent name');
  });

  it('keeps a rename made here from a fresh load that started before it', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A' })]);
    await revalidate();
    const early = deferred();
    const late = deferred();
    vi.mocked(fetchArtifactsStrict).mockImplementationOnce(() => early.promise)
      .mockImplementationOnce(() => late.promise);
    const stale = revalidate();
    const fresh = revalidate({ fresh: true });
    noteArtifactRenamed('7db94eb8', 'New');
    late.resolve([serverCard({ title: 'A' })]);
    early.resolve([serverCard({ title: 'A' })]);
    await Promise.all([stale, fresh]);
    expect(artifactCardById('7db94eb8').title).toBe('New');
  });

  it('takes a title from a load that started after the rename', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'A' })]);
    await revalidate();
    noteArtifactRenamed('7db94eb8', 'New');
    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([serverCard({ title: 'Agent name' })]);
    await revalidate();
    expect(artifactCardById('7db94eb8').title).toBe('Agent name');
  });
});

describe('noteArtifactChanged', () => {
  it('hands listeners the identity and the publish fields only', () => {
    const seen = [];
    const off = onArtifactChanged((change) => seen.push(change));
    noteArtifactChanged({
      id: '01234567', stableId: '0123456789abcdef0123456789abcdef', path: '/p/static/index.html',
      file_path: '/p/static/index.html', folder: '/p', slug: 'p', title: 'Chat title',
      publishedUrl: 'https://x/p', accessMode: 'restricted', accessEmails: ['a@b.c'], reportId: 'r1',
      modified: false, mtime: 12, accessPassword: 'secret',
    });
    off();
    noteArtifactChanged({ id: 'x', publishedUrl: 'https://y' });
    expect(seen).toEqual([{
      id: '01234567', stableId: '0123456789abcdef0123456789abcdef', path: '/p/static/index.html',
      publishedUrl: 'https://x/p', accessMode: 'restricted', accessEmails: ['a@b.c'], reportId: 'r1',
      modified: false, mtime: 12,
    }]);
  });

  it('keeps going when a listener throws', () => {
    const second = vi.fn();
    onArtifactChanged(() => { throw new Error('boom'); });
    onArtifactChanged(second);
    noteArtifactChanged({ id: 'x', publishedUrl: '' });
    expect(second).toHaveBeenCalledWith({ id: 'x', publishedUrl: '' });
  });
});
