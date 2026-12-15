import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listVersions, listWorkItemPages, readVersion, type PageSummary, type PageVersion } from '../library/pages';
import { DESCRIPTION_VERSIONS, descriptionChanges, useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';

vi.mock('../library/pages', () => ({ listWorkItemPages: vi.fn(), listVersions: vi.fn(), readVersion: vi.fn() }));

const ITEM = 'item-1';

function page(id: string): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title: 'Page ' + id, path: id + '.md',
    writer_session_id: 'build', writer_flow_agent: null, work_item_id: ITEM, work_item_title: 'Retry', head_version: 1,
    updated_at: '2026-12-13T10:00:00Z', read_at: null, asked: null, trashed_at: null, file_missing: false };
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
  vi.mocked(readVersion).mockImplementation(async (pageId, n) => ({ ...version(n, 'session'), page_id: pageId, body_markdown: BODIES[n] ?? BODIES[3] }));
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

  /* An agent started to update one of the work item's pages saves under its
     own work item, so only the page's id ties its save to this list. The
     Inbox counts each page's saves (LibraryWrites). */
  it("lists the pages again for a version saved to a page it shows, and not for a page it doesn't show", async () => {
    const shown = [page('c'), page('a')];
    vi.mocked(listWorkItemPages).mockResolvedValueOnce([page('a')]).mockResolvedValue(shown);
    const writes = (entries: [string, number][]): ReadonlyMap<string, number> => new Map(entries);
    const { result, rerender } = renderHook(({ written }) => useWorkItemPages('p1', ITEM, 1, written), { initialProps: { written: writes([]) } });
    await waitFor(() => expect(result.current.value.map(row => row.page_id)).toEqual(['a']));
    /* Saves to pages the list doesn't show read nothing: b, another work item's, and c, before the list shows it. */
    rerender({ written: writes([['b', 1], ['c', 1]]) });
    await act(async () => {});
    expect(listWorkItemPages).toHaveBeenCalledTimes(1);
    /* A save to a, which the list shows, lists the pages again, and the list now shows c. */
    rerender({ written: writes([['b', 1], ['c', 1], ['a', 1]]) });
    await waitFor(() => expect(result.current.value.map(row => row.page_id)).toEqual(['c', 'a']));
    expect(listWorkItemPages).toHaveBeenCalledTimes(2);
    /* c's earlier save brings no read now that the list shows c, nor does another save to b. */
    rerender({ written: writes([['b', 2], ['c', 1], ['a', 1]]) });
    await act(async () => {});
    expect(listWorkItemPages).toHaveBeenCalledTimes(2);
    /* A later save to c does. */
    rerender({ written: writes([['b', 2], ['c', 2], ['a', 1]]) });
    await waitFor(() => expect(listWorkItemPages).toHaveBeenCalledTimes(3));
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
  it("keeps only the agents' versions, each with the first line of each block it added", async () => {
    vi.mocked(listVersions).mockResolvedValue([version(3, 'session'), version(2, 'user'), version(1, 'session')]);
    const { result } = renderHook(() => useDescriptionChanges('note', 1));
    await waitFor(() => expect(result.current.value).toHaveLength(2));
    expect(result.current.value.map(change => [change.version.version, change.blocks]))
      .toEqual([[3, ['- Log each wait.']], [1, ['Retry the sync job.']]]);
  });

  it("caps the agents' versions after it drops the user's, so the user's edits never push an agent's note out", async () => {
    const user = Array.from({ length: DESCRIPTION_VERSIONS }, (_, index) => version(DESCRIPTION_VERSIONS + 2 - index, 'user'));
    vi.mocked(listVersions).mockResolvedValue([...user, version(2, 'session'), version(1, 'user')]);
    const { result } = renderHook(() => useDescriptionChanges('note', 1));
    await waitFor(() => expect(result.current.value).toHaveLength(1));
    expect(result.current.value[0]).toMatchObject({ version: { version: 2 }, blocks: ['- Keep the timeout.'] });

    const agents = Array.from({ length: DESCRIPTION_VERSIONS + 2 }, (_, index) => version(DESCRIPTION_VERSIONS + 2 - index, 'session'));
    vi.mocked(listVersions).mockResolvedValue([...agents].reverse());
    const many = renderHook(() => useDescriptionChanges('note', 1));
    await waitFor(() => expect(many.result.current.value).toHaveLength(DESCRIPTION_VERSIONS));
    expect(many.result.current.value[0].version.version).toBe(DESCRIPTION_VERSIONS + 2);
  });

  /* The work item's page moves the count it passes as `fileRead` after an
     agent's append to its note (workItemFileRead), so the list read again
     holds the append's version with its actor. */
  it("reads the versions again when the Inbox reports a Library change, so an agent's append shows with its writer and no reload", async () => {
    const appended: PageVersion = {
      ...version(3, 'session'), actor: { kind: 'session', id: 'coordinator-1' },
      actor_name: 'coordinator-general', actor_flow_agent: 'coordinator',
    };
    vi.mocked(listVersions).mockResolvedValueOnce([version(2, 'session'), version(1, 'user')])
      .mockResolvedValueOnce([appended, version(2, 'session'), version(1, 'user')]);
    const { result, rerender } = renderHook(({ fileRead }) => useDescriptionChanges('note', fileRead), { initialProps: { fileRead: 1 } });
    await waitFor(() => expect(result.current.value).toHaveLength(1));
    expect(result.current.value.map(change => [change.version.version, change.blocks])).toEqual([[2, ['- Keep the timeout.']]]);
    rerender({ fileRead: 2 });
    await waitFor(() => expect(result.current.value).toHaveLength(2));
    expect(listVersions).toHaveBeenCalledTimes(2);
    expect(result.current.value[0]).toEqual({ version: appended, blocks: ['- Log each wait.'] });
    /* The append's body is the only one the second read gets. */
    expect(vi.mocked(readVersion).mock.calls.map(([, n]) => n)).toEqual([2, 1, 3]);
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

  /* An open page reads the description again after each append, so the
     bodies it keeps stay those the description shows, however long the
     page stays open. */
  it('keeps only the bodies of the versions it shows and of the version before each', async () => {
    const saved = new Map<string, string>();
    const signal = new AbortController().signal;
    const kept = (pageId: string) => [...saved.keys()].filter(key => key.startsWith(pageId + '\n')).map(key => Number(key.split('\n')[1]))
      .sort((a, b) => a - b);
    const through = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
    vi.mocked(listVersions).mockResolvedValueOnce([version(3, 'session'), version(2, 'user'), version(1, 'session')]);
    await descriptionChanges('note', signal, saved);
    /* The user's version 2 is the one before version 3, whose blocks it reads. */
    expect(kept('note')).toEqual([1, 2, 3]);
    expect(saved.size).toBe(3);

    /* Agents append until the newest DESCRIPTION_VERSIONS run from version 3:
       version 2 stays as the one before it, and version 1 goes. */
    const newest = DESCRIPTION_VERSIONS + 2;
    vi.mocked(listVersions).mockResolvedValueOnce(through(1, newest).map(n => version(n, 'session')).reverse());
    const changes = await descriptionChanges('note', signal, saved);
    expect(changes.map(change => change.version.version)).toEqual(through(3, newest).reverse());
    expect(kept('note')).toEqual(through(2, newest));
    expect(saved.size).toBe(newest - 1);

    /* A read of another work item's note keeps none of this one's. */
    vi.mocked(listVersions).mockResolvedValueOnce([{ ...version(1, 'session'), page_id: 'other' }]);
    await descriptionChanges('other', signal, saved);
    expect([...saved.keys()]).toEqual(['other\n1']);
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
