/*
 * The read behind the account line and the Properties card's PR row: the work
 * item's repositories that need a GitHub account picked in Project settings.
 * It joins the Project's connections read
 * (GET /projects/{project_id}/connections) to the work item's
 * repositories by the rule cowork-server's ProjectGitHubScope.connection
 * (cowork/factory/connector_reads.py) answers `connection_missing` and
 * `connection_ambiguous` by: a repository whose binding names no connection,
 * unless the Project has exactly one GitHub connection, which it then uses,
 * or whose binding names one the Project no longer has. The connection a
 * repository settles on also needs to be among the user's GitHub accounts in
 * Connect Apps and Data, since the sidecar's draft PR check answers
 * `connection_missing` for one that is gone from there (_place in
 * cowork/factory/draft_prs.py). One that needs a reconnect still counts,
 * since the sidecar asks for a reconnect there, not a pick. A repository the
 * read leaves out, such as a local one, gets no line.
 *
 * The read also lists a repository on a host that isn't GitHub, such as a
 * self-hosted GitLab, which no GitHub account can serve, so it gets no line
 * either. A repository's host is the first part of its tier key. A work item
 * from before tier keys, or one whose Project remote now names another path,
 * has none. The hook then reads the Project (GET /projects/{id}) and takes
 * the host of the repository's remote there, the remote that
 * project_github_repository (cowork/factory/connector_reads.py) reads too.
 * github.com always counts as GitHub, and another host counts once one of
 * the user's GitHub accounts names it as its GitHub Enterprise Server, one
 * that needs a reconnect included, as the sidecar's _github_hosts reads them.
 * The hook reads the remotes, the accounts and their hosts only while a
 * listed repository needs them, and a failed read keeps what it had. While a
 * repository's host stays unknown, it gets a line only for two or more
 * GitHub connections and no pick, or for a pick the Project no longer has or
 * that is gone from Connect Apps and Data, so an old work item on a
 * self-hosted GitLab stays quiet.
 *
 * A 403 (a shared deployment) or a 404 (the Project is gone) shows no line,
 * never an error. Any other failure keeps the last answer, since the line is
 * advice and an agent's read still refuses on its own. The hook reads again
 * on the window event `anton:projects-changed`, which a connections save
 * sends, and when the window gains focus, which covers a save in another
 * window. No stream frame carries a connections change.
 */
import { useEffect, useState } from 'react';
import { fetchFactoryProjectConnections, type FactoryProjectConnections } from '../../api';
import { codingApi } from '../../code/api';
import { repositoryKey } from '../../code/RepositoryPicker';
import { projectResources } from '../../code/resourceModels';
import { GITHUB_HOST, readGitHubAccountHosts, readGitHubAccounts } from '../projects/githubAccounts';
import type { WorkItemRepository } from '../workItems';

const ON_GITHUB: ReadonlySet<string> = new Set([GITHUB_HOST]);
const NO_REMOTES: ReadonlyMap<string, string> = new Map();
/* Hosts in a remote that stand for github.com, which project_github_repository also reads as github.com. */
const GITHUB_ALIASES = new Set(['www.github.com', 'ssh.github.com']);

/** The host a Git remote names, lowercased, or null for a local path or a
    remote that names none. */
export function remoteHost(remote: string | null | undefined): string | null {
  if (!remote) return null;
  try {
    const host = new URL(repositoryKey(remote)).hostname;
    return GITHUB_ALIASES.has(host) ? GITHUB_HOST : host || null;
  } catch {
    return null;
  }
}

/* A repository's host: the first part of its tier key ("host/owner/repo"),
   else the host of its remote in the Project, else null while neither names one. */
function repositoryHost(repository: WorkItemRepository, remotes: ReadonlyMap<string, string>): string | null {
  return repository.tier_key?.split('/')[0] || remotes.get(repository.resource_id) || null;
}

/* The work item's repositories the read lists, in their order. */
function listedRepositories(connections: FactoryProjectConnections, repositories: readonly WorkItemRepository[]) {
  return repositories.filter(repository => Object.hasOwn(connections.repository_connections, repository.resource_id));
}

/* The names of the Project's GitHub connections. */
function projectGitHub(connections: FactoryProjectConnections): Set<string> {
  return new Set(connections.connections.filter(connection => connection.provider === 'github').map(connection => connection.name));
}

/* The connection ProjectGitHubScope.connection settles a repository on: its
   pick when the Project has it, else the Project's only GitHub connection
   when the repository has no pick, else null. */
function settledConnection(github: ReadonlySet<string>, pick: string | null): string | null {
  if (pick !== null) return github.has(pick) ? pick : null;
  return github.size === 1 ? [...github][0] : null;
}

/* The work item's repositories that need an account picked, in their order.
   `githubHosts` holds the hosts a GitHub account can serve, `remotes` the
   host of each repository's remote in the Project, by resource id, and
   `accounts` the names of the user's GitHub accounts in Connect Apps and
   Data, or null while they are unknown. */
export function unconnectedRepositories(connections: FactoryProjectConnections,
  repositories: readonly WorkItemRepository[], githubHosts: ReadonlySet<string>,
  remotes: ReadonlyMap<string, string> = NO_REMOTES, accounts: ReadonlySet<string> | null = null): WorkItemRepository[] {
  const github = projectGitHub(connections);
  const bindings = connections.repository_connections;
  return listedRepositories(connections, repositories).filter(repository => {
    const host = repositoryHost(repository, remotes);
    if (host && !githubHosts.has(host)) return false;
    const pick = bindings[repository.resource_id];
    const settled = settledConnection(github, pick);
    const gone = settled !== null && accounts !== null && !accounts.has(settled);
    if (pick !== null) return settled === null || gone;
    /* A Project with no GitHub connection needs one only for a repository on a GitHub host. */
    return host ? settled === null || gone : github.size > 1;
  });
}

/* The read's body when it has the two fields the join reads, else null, so
   a body off the contract shows no line rather than breaking the page. */
function joinable(body: FactoryProjectConnections): FactoryProjectConnections | null {
  const bindings: unknown = body?.repository_connections;
  return Array.isArray(body?.connections) && !!bindings && typeof bindings === 'object' && !Array.isArray(bindings) ? body : null;
}

function refusedStatus(error: unknown): boolean {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  return status === 403 || status === 404;
}

/** The work item's repositories that need an account picked. A null
    `projectId` reads nothing and shows no line. */
export function useAccountLine(projectId: string | null, repositories: readonly WorkItemRepository[]): WorkItemRepository[] {
  const [read, setRead] = useState<{ projectId: string; connections: FactoryProjectConnections | null } | null>(null);
  const [remoteRead, setRemoteRead] = useState<{ projectId: string; remotes: ReadonlyMap<string, string> } | null>(null);
  const [githubHosts, setGitHubHosts] = useState(ON_GITHUB);
  const [accountRead, setAccountRead] = useState<{ settled: string; accounts: ReadonlySet<string> } | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const again = () => setRevision(value => value + 1);
    window.addEventListener('focus', again);
    window.addEventListener('anton:projects-changed', again);
    return () => {
      window.removeEventListener('focus', again);
      window.removeEventListener('anton:projects-changed', again);
    };
  }, []);

  useEffect(() => {
    if (!projectId) return undefined;
    const controller = new AbortController();
    fetchFactoryProjectConnections(projectId, controller.signal).then(
      connections => { if (!controller.signal.aborted) setRead({ projectId, connections: joinable(connections) }); },
      (error: unknown) => {
        if (!controller.signal.aborted && refusedStatus(error)) setRead({ projectId, connections: null });
      },
    );
    return () => controller.abort();
  }, [projectId, revision]);

  const connections = projectId !== null && read?.projectId === projectId ? read.connections : null;
  const listed = connections ? listedRepositories(connections, repositories) : [];
  /* The listed repositories with no tier key, whose remotes the Project read names, as one key. */
  const untiered = listed.filter(repository => !repository.tier_key).map(repository => repository.resource_id).sort().join(' ');

  useEffect(() => {
    if (!projectId || !untiered) return undefined;
    let current = true;
    codingApi.project(projectId).then(
      project => {
        if (!current) return;
        const remotes = new Map(projectResources(project).flatMap(row => {
          const host = row.kind === 'repository' ? remoteHost(row.source_url) : null;
          return host ? [[row.id, host] as const] : [];
        }));
        setRemoteRead({ projectId, remotes });
      },
      () => {},
    );
    return () => { current = false; };
  }, [projectId, untiered, revision]);

  const remotes = projectId !== null && remoteRead?.projectId === projectId ? remoteRead.remotes : NO_REMOTES;
  /* The hosts other than github.com that a listed repository is on, as one key. */
  const otherHosts = [...new Set(listed.map(repository => repositoryHost(repository, remotes)))]
    .filter(host => host && host !== GITHUB_HOST).sort().join(' ');

  useEffect(() => {
    if (!otherHosts) return undefined;
    const controller = new AbortController();
    readGitHubAccountHosts(controller.signal).then(
      hosts => { if (!controller.signal.aborted) setGitHubHosts(new Set([GITHUB_HOST, ...hosts])); },
      () => {},
    );
    return () => controller.abort();
  }, [otherHosts, revision]);

  /* The connections the listed repositories settle on, as one key. An
     accounts read counts only for the key it was made for, so a connection
     just picked never reads as gone from an older read. */
  const github = connections ? projectGitHub(connections) : null;
  const settled = github && connections ? [...new Set(listed.map(repository =>
    settledConnection(github, connections.repository_connections[repository.resource_id])))]
    .filter(name => name !== null).sort().join(' ') : '';

  useEffect(() => {
    if (!settled) return undefined;
    const controller = new AbortController();
    readGitHubAccounts(controller.signal).then(
      found => {
        if (!controller.signal.aborted) setAccountRead({ settled, accounts: new Set(found.map(account => account.name)) });
      },
      () => {},
    );
    return () => controller.abort();
  }, [settled, revision]);

  const accounts = settled && accountRead?.settled === settled ? accountRead.accounts : null;
  return connections ? unconnectedRepositories(connections, repositories, githubHosts, remotes, accounts) : [];
}
