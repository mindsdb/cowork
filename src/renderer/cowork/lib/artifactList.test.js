import { describe, expect, it, vi } from 'vitest';

import {
  createLatestLoader,
  withArtifactChange,
  withArtifactPublishChange,
  withArtifactTitle,
  withoutArtifact,
  withoutProjectArtifacts,
} from './artifactList';

const a = { path: '/p1/.anton/artifacts/a/index.html', projectId: 'p1', publishedUrl: '' };
const b = { path: '/p2/.anton/artifacts/b/index.html', projectId: 'p2', publishedUrl: '' };
const p1 = { id: 'p1', path: '/p1' };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('list updates', () => {
  it('drops the card with the exact path', () => {
    expect(withoutArtifact([a, b], b.path)).toEqual([a]);
  });

  it('returns the same list when nothing matches, so React skips the update', () => {
    const list = [a, b];
    expect(withoutArtifact(list, '/p2/.anton/artifacts/b/static/index.html')).toBe(list);
    expect(withoutArtifact(list, undefined)).toBe(list);
    expect(withoutProjectArtifacts(list, { id: 'p3', path: '/p3' })).toBe(list);
    expect(withoutProjectArtifacts(list, undefined)).toBe(list);
    expect(withArtifactChange(list, { path: '/elsewhere', publishedUrl: 'x' })).toBe(list);
  });

  it('drops every card of a project, by id or under its path', () => {
    const byPath = { path: '/p1/.anton/artifacts/c/index.html' };
    expect(withoutProjectArtifacts([a, b, byPath], p1)).toEqual([b]);
  });

  it('retitles the card with the id, and keeps the list when the title is already that', () => {
    const doc = { ...a, id: 'd1', title: 'Plan' };
    expect(withArtifactTitle([doc, b], 'd1', 'Hiring plan')).toEqual([{ ...doc, title: 'Hiring plan' }, b]);
    const list = [doc, b];
    expect(withArtifactTitle(list, 'd1', 'Plan')).toBe(list);
    expect(withArtifactTitle(list, 'other', 'Hiring plan')).toBe(list);
    expect(withArtifactTitle(list, 'd1', '')).toBe(list);
  });

  it('merges a change into the card with the same path', () => {
    const next = withArtifactChange([a, b], { path: a.path, publishedUrl: 'https://x' });
    expect(next).toEqual([{ ...a, publishedUrl: 'https://x' }, b]);
  });

  it('merges only the publish fields of a change, matched by identity', () => {
    const id = 'a'.repeat(32);
    const row = { ...a, id, title: 'Plan', mtime: 1 };
    const list = [row, b];
    const change = { id: 'aaaaaaaa', stableId: id, path: '/p1/.anton/artifacts/a/static/index.html', title: 'Old', mtime: 2 };
    expect(withArtifactPublishChange(list, change)).toEqual([{ ...row, mtime: 2 }, b]);
    expect(withArtifactPublishChange(list, { path: '/elsewhere', mtime: 2 })).toBe(list);
  });
});

describe('createLatestLoader', () => {
  it('applies a loaded list', async () => {
    const apply = vi.fn();
    await createLatestLoader(async () => [a], apply).reload();
    expect(apply).toHaveBeenCalledWith([a]);
  });

  it('drops a response that a newer reload superseded, whatever order they land in', async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const apply = vi.fn();
    const loader = createLatestLoader(load, apply);

    const r1 = loader.reload();
    const r2 = loader.reload();
    second.resolve([a]);
    await r2;
    first.resolve([a, b]);
    await r1;

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith([a]);
  });

  it('leaves the list alone when the load fails', async () => {
    const apply = vi.fn();
    await createLatestLoader(async () => { throw new Error('offline'); }, apply).reload();
    expect(apply).not.toHaveBeenCalled();
  });

  // The first list's "loaded" must wait for a list that was actually applied:
  // a superseded first load ending the skeleton showed "No artifacts yet"
  // (ENG-4585).
  it('says what became of each reload: applied, superseded or failed', async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const loader = createLatestLoader(load, vi.fn());

    const r1 = loader.reload();
    const r2 = loader.reload();
    first.resolve([a]);
    await expect(r1).resolves.toBe('superseded');
    second.resolve([a]);
    await expect(r2).resolves.toBe('applied');

    await expect(createLatestLoader(async () => { throw new Error('offline'); }, vi.fn()).reload()).resolves.toBe('failed');
  });

  it('reports a failed load that a newer reload superseded as superseded', async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const loader = createLatestLoader(load, vi.fn());
    const r1 = loader.reload();
    const r2 = loader.reload();
    first.reject(new Error('offline'));
    await expect(r1).resolves.toBe('superseded');
    second.resolve([]);
    await expect(r2).resolves.toBe('applied');
  });

  it('tells onFailed when the latest reload fails, whichever caller started it', async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onFailed = vi.fn();
    const loader = createLatestLoader(load, vi.fn(), { onFailed });
    const r1 = loader.reload();
    const r2 = loader.reload();
    first.resolve([a]);
    await r1;
    expect(onFailed).not.toHaveBeenCalled();
    second.reject(new Error('offline'));
    await expect(r2).resolves.toBe('failed');
    expect(onFailed).toHaveBeenCalledTimes(1);
  });

  it('never rejects, even when applying the list throws', async () => {
    const loader = createLatestLoader(async () => [a], () => { throw new Error('boom'); });
    await expect(loader.reload()).resolves.toBe('failed');
  });

  it('supersedes a reload in flight when a local change runs', async () => {
    const stale = deferred();
    const fresh = deferred();
    const load = vi.fn().mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
    const apply = vi.fn();
    const loader = createLatestLoader(load, apply);
    const change = vi.fn();

    const r1 = loader.reload();
    await Promise.resolve();
    loader.change(change);
    expect(change).toHaveBeenCalled();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    stale.resolve([a, b]);
    await r1;
    fresh.resolve([a]);
    await vi.waitFor(() => expect(apply).toHaveBeenCalledWith([a]));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not load for a local change when nothing is in flight', async () => {
    const load = vi.fn(async () => [a]);
    const loader = createLatestLoader(load, () => {});
    await loader.reload();

    loader.change(() => {});

    expect(load).toHaveBeenCalledTimes(1);
  });
});
