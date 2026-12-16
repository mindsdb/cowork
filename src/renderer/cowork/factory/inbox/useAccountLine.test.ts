import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFactoryProjectConnections, type FactoryProjectConnections } from '../../api';
import type { WorkItemRepository } from '../workItems';
import { unconnectedRepositories, useAccountLine } from './useAccountLine';

vi.mock('../../api', () => ({ fetchFactoryProjectConnections: vi.fn() }));

const cowork: WorkItemRepository = { resource_id: 'r-cowork', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/mindsdb/cowork' };
const server: WorkItemRepository = { resource_id: 'r-server', repo: 'mindsdb/cowork-server', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/mindsdb/cowork-server' };
const local: WorkItemRepository = { resource_id: 'r-local', repo: 'notes', base_branch: 'main', branch_created_at: null, tier_key: null };
const REPOSITORIES = [cowork, server, local];

const github = (name: string) => ({ provider: 'github' as const, name });

function connections(fields: Partial<FactoryProjectConnections> = {}): FactoryProjectConnections {
  return {
    connections: [github('alpha'), github('beta')],
    repository_connections: { 'r-cowork': null, 'r-server': 'alpha' },
    linear_team: null,
    ...fields,
  };
}

function refusal(status: number) {
  return Object.assign(new Error('refused'), { status });
}

beforeEach(() => { vi.mocked(fetchFactoryProjectConnections).mockReset(); });

describe('unconnectedRepositories', () => {
  it('lists a repository bound to no connection in a Project with two GitHub connections', () => {
    expect(unconnectedRepositories(connections(), REPOSITORIES)).toEqual([cowork]);
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-cowork': null, 'r-server': null } }), REPOSITORIES))
      .toEqual([cowork, server]);
  });

  it('lists a repository bound to no connection in a Project with none, and leaves a local one out', () => {
    expect(unconnectedRepositories(connections({ connections: [], repository_connections: { 'r-cowork': null, 'r-server': null } }), REPOSITORIES))
      .toEqual([cowork, server]);
    expect(unconnectedRepositories(connections({ connections: [{ provider: 'linear', name: 'beta' }], repository_connections: { 'r-cowork': null } }), REPOSITORIES))
      .toEqual([cowork]);
  });

  it('lists a repository bound to a connection the Project no longer has', () => {
    expect(unconnectedRepositories(connections({ connections: [github('alpha')], repository_connections: { 'r-cowork': 'gamma', 'r-server': 'alpha' } }), REPOSITORIES))
      .toEqual([cowork]);
  });

  it('lists nothing with one GitHub connection, or when a Linear connection makes the second', () => {
    expect(unconnectedRepositories(connections({ connections: [github('alpha')] }), REPOSITORIES)).toEqual([]);
    expect(unconnectedRepositories(connections({ connections: [github('alpha'), { provider: 'linear', name: 'beta' }] }), REPOSITORIES)).toEqual([]);
    expect(unconnectedRepositories(connections({ connections: [github('alpha'), github('alpha')] }), REPOSITORIES)).toEqual([]);
  });

  it('lists no repository the read leaves out or one bound to a connection', () => {
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-server': 'alpha' } }), REPOSITORIES)).toEqual([]);
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-cowork': 'beta' } }), REPOSITORIES)).toEqual([]);
  });
});

describe('useAccountLine', () => {
  function mount(projectId: string | null = 'p1') {
    return renderHook(({ id }) => useAccountLine(id, REPOSITORIES), { initialProps: { id: projectId } });
  }

  it("reads the Project's connections and lists the repository to pick an account for", async () => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(connections());
    const { result } = mount();
    await waitFor(() => expect(result.current).toEqual([cowork]));
    expect(fetchFactoryProjectConnections).toHaveBeenCalledWith('p1', expect.any(AbortSignal));
  });

  it.each([403, 404])('shows no line on a %i, and drops the line it had', async status => {
    vi.mocked(fetchFactoryProjectConnections).mockRejectedValueOnce(refusal(status));
    const { result } = mount();
    await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalledOnce());
    expect(result.current).toEqual([]);

    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce(connections());
    act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });
    await waitFor(() => expect(result.current).toEqual([cowork]));
    vi.mocked(fetchFactoryProjectConnections).mockRejectedValueOnce(refusal(status));
    act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });
    await waitFor(() => expect(result.current).toEqual([]));
  });

  it('keeps the last answer when a read fails another way', async () => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce(connections());
    const { result } = mount();
    await waitFor(() => expect(result.current).toEqual([cowork]));
    vi.mocked(fetchFactoryProjectConnections).mockRejectedValueOnce(refusal(500));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(result.current).toEqual([cowork]);
  });

  it('reads again when Projects change or the window gains focus, and the line goes once the repository is bound', async () => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce(connections());
    const { result } = mount();
    await waitFor(() => expect(result.current).toEqual([cowork]));
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce(connections({ repository_connections: { 'r-cowork': null, 'r-server': null } }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current).toEqual([cowork, server]));
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce(connections({ repository_connections: { 'r-cowork': 'beta', 'r-server': 'alpha' } }));
    act(() => { window.dispatchEvent(new Event('anton:projects-changed')); });
    await waitFor(() => expect(result.current).toEqual([]));
    expect(fetchFactoryProjectConnections).toHaveBeenCalledTimes(3);
  });

  it("drops an earlier Project's answer that lands after the page moved to another Project", async () => {
    let answerFirst!: (value: FactoryProjectConnections) => void;
    vi.mocked(fetchFactoryProjectConnections)
      .mockImplementationOnce(() => new Promise(resolve => { answerFirst = resolve; }))
      .mockResolvedValueOnce(connections({ connections: [github('alpha')] }));
    const { result, rerender } = mount('p1');
    rerender({ id: 'p2' });
    await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalledWith('p2', expect.any(AbortSignal)));
    await act(async () => { answerFirst(connections()); });
    expect(result.current).toEqual([]);
  });

  it('reads nothing for no Project, and shows no line for a body off the contract', async () => {
    const { result, rerender } = mount(null);
    expect(fetchFactoryProjectConnections).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValueOnce({ detail: 'unexpected' } as unknown as FactoryProjectConnections);
    rerender({ id: 'p1' });
    await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(result.current).toEqual([]);
  });
});
