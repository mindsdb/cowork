import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listVersions, listWorkItemPages, readVersion, type PageSummary, type PageVersion } from '../library/pages';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';

vi.mock('../library/pages', () => ({ listWorkItemPages: vi.fn(), listVersions: vi.fn(), readVersion: vi.fn() }));

const ITEM = 'item-1';

function page(id: string): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title: 'Page ' + id, path: id + '.md',
    writer_session_id: 'build', writer_flow_agent: null, work_item_id: ITEM, work_item_title: 'Retry', head_version: 1,
    updated_at: '2026-12-13T10:00:00Z', read_at: null, asked: null, trashed_at: null, purge_at: null, file_missing: false };
}

function version(n: number, kind: PageVersion['actor']['kind']): PageVersion {
  return { page_id: 'note', version: n, sha256: 'x', base_version: n - 1, actor: { kind, id: kind === 'session' ? 'build' : null } as PageVersion['actor'],
    summary: null, restored_from: null, created_at: '2026-12-13T10:0' + n + ':00Z' };
}

const BODIES: Record<number, string> = { 1: 'Retry the sync job.', 2: 'Retry the sync job.\n- Keep the timeout.', 3: 'Retry the sync job.\n- Keep the timeout.\n- Log each wait.' };

beforeEach(() => {
  vi.mocked(listWorkItemPages).mockReset();
  vi.mocked(listVersions).mockReset();
  vi.mocked(readVersion).mockReset();
  vi.mocked(readVersion).mockImplementation(async (pageId, n) => ({ ...version(n, 'session'), page_id: pageId, body_markdown: BODIES[n] }));
});

describe('the findings read', () => {
  it('lists the pages again when the Inbox reports a Library change, so a new finding shows with no reload', async () => {
    vi.mocked(listWorkItemPages).mockResolvedValueOnce([page('a')]).mockResolvedValueOnce([page('b'), page('a')]);
    const { result, rerender } = renderHook(({ fileRead }) => useWorkItemPages('p1', ITEM, fileRead), { initialProps: { fileRead: 1 } });
    await waitFor(() => expect(result.current.value.map(row => row.page_id)).toEqual(['a']));
    rerender({ fileRead: 2 });
    await waitFor(() => expect(result.current.value.map(row => row.page_id)).toEqual(['b', 'a']));
    expect(vi.mocked(listWorkItemPages).mock.calls.map(([project, item]) => [project, item])).toEqual([['p1', ITEM], ['p1', ITEM]]);
  });

  it('keeps the last pages when a read fails, says it failed only with none, and reads again on retry', async () => {
    vi.mocked(listWorkItemPages).mockResolvedValueOnce([page('a')]).mockRejectedValueOnce(new Error('offline'));
    const { result, rerender } = renderHook(({ fileRead }) => useWorkItemPages('p1', ITEM, fileRead), { initialProps: { fileRead: 1 } });
    await waitFor(() => expect(result.current.value).toHaveLength(1));
    rerender({ fileRead: 2 });
    await waitFor(() => expect(listWorkItemPages).toHaveBeenCalledTimes(2));
    expect(result.current).toMatchObject({ value: [page('a')], failed: false });

    vi.mocked(listWorkItemPages).mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([page('c')]);
    const other = renderHook(() => useWorkItemPages('p1', 'item-2', 1));
    await waitFor(() => expect(other.result.current.failed).toBe(true));
    act(() => other.result.current.retry());
    await waitFor(() => expect(other.result.current).toMatchObject({ value: [page('c')], failed: false }));
  });
});

describe('the description read', () => {
  it("keeps only the agents' versions, each with the first line it added", async () => {
    vi.mocked(listVersions).mockResolvedValue([version(3, 'session'), version(2, 'user'), version(1, 'session')]);
    const { result } = renderHook(() => useDescriptionChanges('note', 1));
    await waitFor(() => expect(result.current.value).toHaveLength(2));
    expect(result.current.value.map(change => [change.version.version, change.added])).toEqual([[3, '- Log each wait.'], [1, 'Retry the sync job.']]);
  });

  it('reads each saved body once, so a Library change reads only the version list', async () => {
    vi.mocked(listVersions).mockResolvedValue([version(3, 'session'), version(2, 'user'), version(1, 'session')]);
    const { result, rerender } = renderHook(({ fileRead }) => useDescriptionChanges('note', fileRead), { initialProps: { fileRead: 1 } });
    await waitFor(() => expect(result.current.value).toHaveLength(2));
    const reads = vi.mocked(readVersion).mock.calls.length;
    expect(reads).toBe(3);
    rerender({ fileRead: 2 });
    rerender({ fileRead: 3 });
    await waitFor(() => expect(listVersions).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.value).toHaveLength(2));
    expect(readVersion).toHaveBeenCalledTimes(reads);
  });

  it('says it failed when it has nothing to show, and reads again on retry', async () => {
    vi.mocked(listVersions).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([version(1, 'session')]);
    const { result } = renderHook(() => useDescriptionChanges('note', 1));
    await waitFor(() => expect(result.current.failed).toBe(true));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current).toMatchObject({ failed: false }));
    expect(result.current.value).toHaveLength(1);
  });
});
