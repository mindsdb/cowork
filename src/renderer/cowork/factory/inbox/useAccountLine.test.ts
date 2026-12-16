import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchDatasources, fetchFactoryProjectConnections, fetchSavedConnection, type FactoryProjectConnections } from '../../api';
import { codingApi, type CodeProject } from '../../code/api';
import type { WorkItemRepository } from '../workItems';
import { remoteHost, unconnectedRepositories, useAccountLine } from './useAccountLine';

vi.mock('../../api', () => ({ fetchFactoryProjectConnections: vi.fn(), fetchDatasources: vi.fn(), fetchSavedConnection: vi.fn() }));
vi.mock('../../code/api', () => ({ codingApi: { project: vi.fn() } }));

const cowork: WorkItemRepository = { resource_id: 'r-cowork', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/mindsdb/cowork' };
const server: WorkItemRepository = { resource_id: 'r-server', repo: 'mindsdb/cowork-server', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/mindsdb/cowork-server' };
const local: WorkItemRepository = { resource_id: 'r-local', repo: 'notes', base_branch: 'main', branch_created_at: null, tier_key: null };
const REPOSITORIES = [cowork, server, local];
/* Repositories on a self-hosted GitLab and on a GitHub Enterprise Server, which the read also lists. */
const gitlab: WorkItemRepository = { resource_id: 'r-gitlab', repo: 'team/app', base_branch: 'main', branch_created_at: null, tier_key: 'gitlab.acme.com/team/app' };
const enterprise: WorkItemRepository = { resource_id: 'r-ghe', repo: 'team/api', base_branch: 'main', branch_created_at: null, tier_key: 'github.acme.com/team/api' };
/* Repositories of a work item made before tier keys: one on github.com and one on a self-hosted GitLab. */
const oldGitHub: WorkItemRepository = { resource_id: 'r-old-github', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null, tier_key: null };
const oldGitLab: WorkItemRepository = { resource_id: 'r-old-gitlab', repo: 'team/app', base_branch: 'main', branch_created_at: null, tier_key: null };
const UNTIERED = [oldGitHub, oldGitLab];
const ON_GITHUB = new Set(['github.com']);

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

beforeEach(() => {
  vi.mocked(fetchFactoryProjectConnections).mockReset();
  vi.mocked(fetchDatasources).mockReset();
  vi.mocked(fetchSavedConnection).mockReset();
  vi.mocked(codingApi.project).mockReset();
});

describe('unconnectedRepositories', () => {
  it('lists a repository bound to no connection in a Project with two GitHub connections', () => {
    expect(unconnectedRepositories(connections(), REPOSITORIES, ON_GITHUB)).toEqual([cowork]);
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-cowork': null, 'r-server': null } }), REPOSITORIES, ON_GITHUB))
      .toEqual([cowork, server]);
  });

  it('lists a repository bound to no connection in a Project with none, and leaves a local one out', () => {
    expect(unconnectedRepositories(connections({ connections: [], repository_connections: { 'r-cowork': null, 'r-server': null } }), REPOSITORIES, ON_GITHUB))
      .toEqual([cowork, server]);
    expect(unconnectedRepositories(connections({ connections: [{ provider: 'linear', name: 'beta' }], repository_connections: { 'r-cowork': null } }), REPOSITORIES, ON_GITHUB))
      .toEqual([cowork]);
  });

  it('lists a repository bound to a connection the Project no longer has', () => {
    expect(unconnectedRepositories(connections({ connections: [github('alpha')], repository_connections: { 'r-cowork': 'gamma', 'r-server': 'alpha' } }), REPOSITORIES, ON_GITHUB))
      .toEqual([cowork]);
  });

  it('lists nothing with one GitHub connection, or when a Linear connection makes the second', () => {
    expect(unconnectedRepositories(connections({ connections: [github('alpha')] }), REPOSITORIES, ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(connections({ connections: [github('alpha'), { provider: 'linear', name: 'beta' }] }), REPOSITORIES, ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(connections({ connections: [github('alpha'), github('alpha')] }), REPOSITORIES, ON_GITHUB)).toEqual([]);
  });

  it('lists no repository on a host no GitHub account serves, and lists one on a GitHub Enterprise Server one serves', () => {
    const none = connections({ connections: [], repository_connections: { 'r-gitlab': null, 'r-ghe': null } });
    expect(unconnectedRepositories(none, [gitlab, enterprise], ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(none, [gitlab, enterprise], new Set(['github.com', 'github.acme.com']))).toEqual([enterprise]);
    const gone = connections({ connections: [github('alpha'), github('beta')], repository_connections: { 'r-gitlab': 'gamma', 'r-ghe': null } });
    expect(unconnectedRepositories(gone, [gitlab, enterprise], ON_GITHUB)).toEqual([]);
  });

  it('keeps the two-account rule for a repository whose host is unknown', () => {
    const open = { 'r-old-github': null, 'r-old-gitlab': null };
    expect(unconnectedRepositories(connections({ repository_connections: open }), UNTIERED, ON_GITHUB)).toEqual(UNTIERED);
    expect(unconnectedRepositories(connections({ connections: [], repository_connections: open }), UNTIERED, ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(connections({ connections: [github('alpha')], repository_connections: open }), UNTIERED, ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-old-github': 'gamma', 'r-old-gitlab': 'alpha' } }), UNTIERED, ON_GITHUB))
      .toEqual([oldGitHub]);
  });

  it("takes an untiered repository's host from its remote in the Project", () => {
    const remotes = new Map([['r-old-github', 'github.com'], ['r-old-gitlab', 'gitlab.acme.com']]);
    const open = { 'r-old-github': null, 'r-old-gitlab': null };
    expect(unconnectedRepositories(connections({ connections: [], repository_connections: open }), UNTIERED, ON_GITHUB, remotes)).toEqual([oldGitHub]);
    expect(unconnectedRepositories(connections({ repository_connections: open }), UNTIERED, ON_GITHUB, remotes)).toEqual([oldGitHub]);
    expect(unconnectedRepositories(connections({ connections: [], repository_connections: open }), UNTIERED, new Set(['github.com', 'gitlab.acme.com']), remotes))
      .toEqual(UNTIERED);
  });

  it('lists a repository whose connection is gone from Connect Apps and Data', () => {
    const one = connections({ connections: [github('alpha')], repository_connections: { 'r-cowork': null, 'r-server': 'alpha' } });
    expect(unconnectedRepositories(one, REPOSITORIES, ON_GITHUB, undefined, new Set(['beta']))).toEqual([cowork, server]);
    expect(unconnectedRepositories(one, REPOSITORIES, ON_GITHUB, undefined, new Set(['alpha']))).toEqual([]);
    expect(unconnectedRepositories(one, REPOSITORIES, ON_GITHUB)).toEqual([]);
    /* With no host, the Project's only connection keeps the quiet rule, and a pick that is gone still counts. */
    const untiered = connections({ connections: [github('alpha')], repository_connections: { 'r-old-github': null, 'r-old-gitlab': 'alpha' } });
    expect(unconnectedRepositories(untiered, UNTIERED, ON_GITHUB, undefined, new Set(['beta']))).toEqual([oldGitLab]);
  });

  it('lists no repository the read leaves out or one bound to a connection', () => {
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-server': 'alpha' } }), REPOSITORIES, ON_GITHUB)).toEqual([]);
    expect(unconnectedRepositories(connections({ repository_connections: { 'r-cowork': 'beta' } }), REPOSITORIES, ON_GITHUB)).toEqual([]);
  });
});

describe('remoteHost', () => {
  it.each([
    ['https://github.com/mindsdb/cowork.git', 'github.com'],
    ['git@github.com:mindsdb/cowork.git', 'github.com'],
    ['ssh://git@ssh.github.com:443/mindsdb/cowork.git', 'github.com'],
    ['https://www.GitHub.com/mindsdb/cowork', 'github.com'],
    ['https://gitlab.acme.com/team/app.git', 'gitlab.acme.com'],
    ['/Users/ada/notes', null],
    ['', null],
    [null, null],
  ])('reads %s as %s', (remote, host) => {
    expect(remoteHost(remote)).toBe(host);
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

  it('lists a repository whose connection is gone from Connect Apps and Data, and none for one that needs a reconnect', async () => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(connections({
      connections: [github('alpha')], repository_connections: { 'r-cowork': null, 'r-server': 'alpha' },
    }));
    vi.mocked(fetchDatasources).mockResolvedValueOnce({ connections: [{ engine: 'github', name: 'beta', status: null }] });
    const { result } = mount();
    await waitFor(() => expect(result.current).toEqual([cowork, server]));
    expect(fetchDatasources).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    expect(fetchSavedConnection).not.toHaveBeenCalled();
    vi.mocked(fetchDatasources).mockResolvedValueOnce({ connections: [{ engine: 'github', name: 'alpha', status: 'needs_reconnect' }] });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current).toEqual([]));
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

  describe('on a host other than github.com', () => {
    const OTHER_HOSTS = [cowork, gitlab, enterprise];
    const none = connections({ connections: [], repository_connections: { 'r-cowork': null, 'r-gitlab': null, 'r-ghe': null } });
    const accounts = (...rows: { name: string; status?: string | null }[]) =>
      vi.mocked(fetchDatasources).mockResolvedValue({ connections: rows.map(row => ({ engine: 'github', status: null, ...row })) });
    const hosted = (byName: Record<string, string | undefined>) => vi.mocked(fetchSavedConnection)
      .mockImplementation(async (_engine, name) => ({ fields: byName[name] ? { base_url: byName[name] } : {} }));
    const mountOn = () => renderHook(() => useAccountLine('p1', OTHER_HOSTS));

    it('shows the line where an account names the host, one that needs a reconnect included, and none on a host no account names', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(none);
      accounts({ name: 'work' }, { name: 'stale', status: 'needs_reconnect' });
      hosted({ stale: 'https://GitHub.acme.com/api/v3' });
      const { result } = mountOn();
      await waitFor(() => expect(result.current).toEqual([cowork, enterprise]));
      expect(fetchDatasources).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
      expect(fetchSavedConnection).toHaveBeenCalledTimes(2);
      expect(fetchSavedConnection).toHaveBeenCalledWith('github', 'stale', { signal: expect.any(AbortSignal) });
    });

    it('shows only the github.com line until the hosts answer, and keeps them when a later read fails', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(none);
      let answer!: (value: { connections: [] }) => void;
      vi.mocked(fetchDatasources).mockReturnValueOnce(new Promise(resolve => { answer = resolve as typeof answer; }));
      const { result } = mountOn();
      await waitFor(() => expect(result.current).toEqual([cowork]));
      accounts({ name: 'enterprise' });
      hosted({ enterprise: 'https://github.acme.com' });
      await act(async () => { answer({ connections: [] }); });
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(result.current).toEqual([cowork, enterprise]));
      vi.mocked(fetchDatasources).mockRejectedValueOnce(refusal(500));
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(fetchDatasources).toHaveBeenCalledTimes(3));
      await act(async () => {});
      expect(result.current).toEqual([cowork, enterprise]);
    });

    it('reads no hosts while every repository there is on github.com', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(connections());
      const { result } = renderHook(() => useAccountLine('p1', REPOSITORIES));
      await waitFor(() => expect(result.current).toEqual([cowork]));
      expect(fetchSavedConnection).not.toHaveBeenCalled();
    });
  });

  describe('for a repository with no tier key', () => {
    const open = connections({ connections: [], repository_connections: { 'r-old-github': null, 'r-old-gitlab': null } });
    const project = (remotes: Record<string, string>) => ({
      resources: Object.entries(remotes).map(([id, source_url]) => ({ kind: 'repository', id, name: id, source_url, commands: [], checkout_strategy: 'worktree' })),
      folders: [],
    }) as unknown as CodeProject;

    it("reads the Project's remotes and shows the line only on GitHub", async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(open);
      vi.mocked(codingApi.project).mockResolvedValue(project({ 'r-old-github': 'git@github.com:mindsdb/cowork.git', 'r-old-gitlab': 'https://gitlab.acme.com/team/app.git' }));
      vi.mocked(fetchDatasources).mockResolvedValue({ connections: [] });
      const { result } = renderHook(() => useAccountLine('p1', UNTIERED));
      await waitFor(() => expect(result.current).toEqual([oldGitHub]));
      expect(codingApi.project).toHaveBeenCalledWith('p1');
      await waitFor(() => expect(fetchDatasources).toHaveBeenCalledOnce());
    });

    it('keeps the two-account rule while the Project read fails', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(connections({ repository_connections: { 'r-old-github': null, 'r-old-gitlab': null } }));
      vi.mocked(codingApi.project).mockRejectedValue(new Error('offline'));
      const { result } = renderHook(() => useAccountLine('p1', UNTIERED));
      await waitFor(() => expect(result.current).toEqual(UNTIERED));
      await waitFor(() => expect(codingApi.project).toHaveBeenCalledOnce());
      expect(fetchDatasources).not.toHaveBeenCalled();
    });

    it('reads no Project while every listed repository has a tier key', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(connections());
      const { result } = renderHook(() => useAccountLine('p1', REPOSITORIES));
      await waitFor(() => expect(result.current).toEqual([cowork]));
      expect(codingApi.project).not.toHaveBeenCalled();
    });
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
