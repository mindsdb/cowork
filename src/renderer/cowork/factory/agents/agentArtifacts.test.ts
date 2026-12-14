import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchArtifactsStrict } from '../../api';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { agentArtifacts, useProjectArtifacts, type ProjectArtifacts } from './agentArtifacts';

vi.mock('../../api', () => ({ fetchArtifactsStrict: vi.fn() }));

const card = (n: number, title: string, chat: string): ArtifactViewerArtifact => ({
  id: n.toString(16).padStart(32, '0'), path: `/general/.anton/artifacts/${n}/index.html`, title, originConversationId: chat,
});
const anton = (sessionId: string, fields: Partial<InboxAgent> = {}) => agent(sessionId, '00000001-0000-4000-8000-000000000001', {
  harness: 'anton', flow_agent: 'answer', ...fields,
});

/* A read that answers, or fails, only when the test says so. */
function heldRead() {
  let answer!: (list: ArtifactViewerArtifact[]) => void;
  let refuse!: (error: Error) => void;
  const read = new Promise<ArtifactViewerArtifact[]>((done, failed) => { answer = done; refuse = failed; });
  return {
    read,
    answer: async (list: ArtifactViewerArtifact[]) => { await act(async () => { answer(list); await read; }); },
    fail: async () => { await act(async () => { refuse(new Error('offline')); await read.catch(() => undefined); }); },
  };
}

afterEach(() => { vi.resetAllMocks(); });

describe("an Anton agent's artifacts", () => {
  const mine = card(1, 'Sync dashboard', 'a1');
  const lists: ProjectArtifacts = new Map([
    ['p1', [card(2, 'Q3 plan', 'chat-from-last-week'), mine, card(3, 'Old notes', ''), card(4, 'Login notes', 'n1')]],
  ]);

  it('lists only what its own chat made, from its own project', () => {
    expect(agentArtifacts(lists, anton('a1'))).toEqual([mine]);
    expect(agentArtifacts(lists, anton('a1', { project_id: 'p2' }))).toEqual([]);
  });

  it("lists none for another harness's agent, though its session names one", () => {
    expect(agentArtifacts(lists, anton('n1', { harness: 'claude_code' }))).toEqual([]);
  });
});

describe("the Agents view's artifact lists", () => {
  it('lands only the latest read of a project, so a slow earlier answer never replaces it', async () => {
    const first = heldRead();
    const second = heldRead();
    vi.mocked(fetchArtifactsStrict).mockReturnValueOnce(first.read).mockReturnValueOnce(second.read);
    const view = renderHook(({ rows }) => useProjectArtifacts(rows, true), { initialProps: { rows: [anton('a1')] } });
    view.rerender({ rows: [anton('a1', { group: 'idle', state: 'idle', line_code: 'idle' })] });
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
    await second.answer([card(2, 'Retry chart', 'a1')]);
    await first.answer([card(1, 'Sync dashboard', 'a1')]);
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Retry chart']);
  });

  it('reads each project once for all its Anton agents, and again only when one of them changes state', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    const rows = [anton('a1'), anton('a2'), anton('a3', { project_id: 'p2' }), agent('n1', null)];
    const view = renderHook(({ rows }) => useProjectArtifacts(rows, true), { initialProps: { rows } });
    view.rerender({ rows: [...rows].reverse() });
    view.rerender({ rows: rows.map(row => (row.session_id === 'n1' ? { ...row, state: 'idle' as const } : row)) });
    expect(vi.mocked(fetchArtifactsStrict).mock.calls).toEqual([[{ projectId: 'p1' }], [{ projectId: 'p2' }]]);
    view.rerender({ rows: rows.map(row => (row.session_id === 'a2' ? { ...row, state: 'idle' as const } : row)) });
    expect(vi.mocked(fetchArtifactsStrict).mock.calls.slice(2)).toEqual([[{ projectId: 'p1' }]]);
    await act(async () => {});
  });

  it('reads a project again once the service answers again after its read failed, with its agents in the same states', async () => {
    vi.mocked(fetchArtifactsStrict).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([card(1, 'Sync dashboard', 'a1')]);
    const rows = [anton('a1')];
    const view = renderHook(({ online }) => useProjectArtifacts(rows, online), { initialProps: { online: true } });
    await act(async () => {});
    view.rerender({ online: false });
    view.rerender({ online: true });
    await act(async () => {});
    expect(vi.mocked(fetchArtifactsStrict).mock.calls).toEqual([[{ projectId: 'p1' }], [{ projectId: 'p1' }]]);
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Sync dashboard']);
  });

  it('reads a project again on the next snapshot after its read failed, though its agents kept their states', async () => {
    vi.mocked(fetchArtifactsStrict).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([card(1, 'Sync dashboard', 'a1')]);
    const view = renderHook(({ rows }) => useProjectArtifacts(rows, true), { initialProps: { rows: [anton('a1')] } });
    await act(async () => {});
    view.rerender({ rows: [anton('a1')] });
    await act(async () => {});
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Sync dashboard']);
  });

  it("keeps a later read's place when an earlier read of the project fails", async () => {
    const first = heldRead();
    vi.mocked(fetchArtifactsStrict).mockReturnValueOnce(first.read).mockResolvedValue([card(1, 'Sync dashboard', 'a1')]);
    const idle = [anton('a1', { group: 'idle', state: 'idle', line_code: 'idle' })];
    const view = renderHook(({ rows }) => useProjectArtifacts(rows, true), { initialProps: { rows: [anton('a1')] } });
    view.rerender({ rows: idle });
    await first.fail();
    view.rerender({ rows: [...idle] });
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
    await act(async () => {});
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Sync dashboard']);
  });

  it('reads no list while the service is offline, and reads it once the service answers', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([card(1, 'Sync dashboard', 'a1')]);
    const rows = [anton('a1')];
    const view = renderHook(({ online }) => useProjectArtifacts(rows, online), { initialProps: { online: false } });
    await act(async () => {});
    expect(fetchArtifactsStrict).not.toHaveBeenCalled();
    view.rerender({ online: true });
    await act(async () => {});
    expect(fetchArtifactsStrict).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1' });
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Sync dashboard']);
  });

  /* A read with no project would list every project's artifacts. */
  it('reads no list for an Anton agent the snapshot files under no project', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    renderHook(() => useProjectArtifacts([anton('a1', { project_id: '' })], true));
    await act(async () => {});
    expect(fetchArtifactsStrict).not.toHaveBeenCalled();
  });
});
