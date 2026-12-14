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

/* A read that answers only when the test says so. */
function heldRead() {
  let answer!: (list: ArtifactViewerArtifact[]) => void;
  const read = new Promise<ArtifactViewerArtifact[]>(done => { answer = done; });
  return { read, answer: async (list: ArtifactViewerArtifact[]) => { await act(async () => { answer(list); await read; }); } };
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
    const view = renderHook(({ rows }) => useProjectArtifacts(rows), { initialProps: { rows: [anton('a1')] } });
    view.rerender({ rows: [anton('a1', { group: 'idle', state: 'idle', line_code: 'idle' })] });
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
    await second.answer([card(2, 'Retry chart', 'a1')]);
    await first.answer([card(1, 'Sync dashboard', 'a1')]);
    expect(view.result.current.get('p1')?.map(artifact => artifact.title)).toEqual(['Retry chart']);
  });

  it('reads each project once for all its Anton agents, and again only when one of them changes state', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    const rows = [anton('a1'), anton('a2'), anton('a3', { project_id: 'p2' }), agent('n1', null)];
    const view = renderHook(({ rows }) => useProjectArtifacts(rows), { initialProps: { rows } });
    view.rerender({ rows: [...rows].reverse() });
    view.rerender({ rows: rows.map(row => (row.session_id === 'n1' ? { ...row, state: 'idle' as const } : row)) });
    expect(vi.mocked(fetchArtifactsStrict).mock.calls).toEqual([[{ projectId: 'p1' }], [{ projectId: 'p2' }]]);
    view.rerender({ rows: rows.map(row => (row.session_id === 'a2' ? { ...row, state: 'idle' as const } : row)) });
    expect(vi.mocked(fetchArtifactsStrict).mock.calls.slice(2)).toEqual([[{ projectId: 'p1' }]]);
    await act(async () => {});
  });

  /* A read with no project would list every project's artifacts. */
  it('reads no list for an Anton agent the snapshot files under no project', async () => {
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
    renderHook(() => useProjectArtifacts([anton('a1', { project_id: '' })]));
    await act(async () => {});
    expect(fetchArtifactsStrict).not.toHaveBeenCalled();
  });
});
