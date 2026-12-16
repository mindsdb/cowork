/*
 * The account line's read: the work item's repositories that need a GitHub
 * account picked in Project settings. It joins the Project's connections
 * read (GET /projects/{project_id}/connections) to the work item's
 * repositories by the rule cowork-server's ProjectGitHubScope.connection
 * (cowork/factory/connector_reads.py) answers `connection_missing` and
 * `connection_ambiguous` by: a repository whose binding names no connection,
 * unless the Project has exactly one GitHub connection, which it then uses,
 * or whose binding names one the Project no longer has. A repository the
 * read leaves out, such as a local one, gets no line.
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
import type { WorkItemRepository } from '../workItems';

/* The work item's repositories that need an account picked, in their order. */
export function unconnectedRepositories(connections: FactoryProjectConnections,
  repositories: readonly WorkItemRepository[]): WorkItemRepository[] {
  const github = new Set(connections.connections.filter(connection => connection.provider === 'github').map(connection => connection.name));
  const bindings = connections.repository_connections;
  return repositories.filter(repository => {
    if (!Object.hasOwn(bindings, repository.resource_id)) return false;
    const account = bindings[repository.resource_id];
    return account === null ? github.size !== 1 : !github.has(account);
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
  return connections ? unconnectedRepositories(connections, repositories) : [];
}
