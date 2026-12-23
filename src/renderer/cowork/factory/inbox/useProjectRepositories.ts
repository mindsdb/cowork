/*
 * A Project's repository resources, for the Start card's Repositories row:
 * their names, and which ones a work item can take. One read per Project
 * serves every card, so the card reads nothing again when its ask reopens. A
 * change of the Project's settings ("anton:projects-changed") reads it again.
 */
import { useEffect, useState } from 'react';
import { codingApi, projectResources, type RepositoryResource } from '../../code/api';

export type ProjectRepositoriesRead =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly repositories: readonly RepositoryResource[] };

const LOADING: ProjectRepositoriesRead = { status: 'loading' };

/* The read under way or answered, by Project id. A failed read leaves, so
   the next card reads again. */
const reads = new Map<string, Promise<readonly RepositoryResource[]>>();
/* The answered reads, so a card that mounts again shows them at once. */
const answered = new Map<string, readonly RepositoryResource[]>();

function readProjectRepositories(projectId: string): Promise<readonly RepositoryResource[]> {
  const known = reads.get(projectId);
  if (known) return known;
  const read = codingApi.project(projectId).then(project => {
    const repositories = projectResources(project).filter((row): row is RepositoryResource => row.kind === 'repository');
    answered.set(projectId, repositories);
    return repositories;
  });
  reads.set(projectId, read);
  read.catch(() => { if (reads.get(projectId) === read) reads.delete(projectId); });
  return read;
}

function forget(projectId: string) {
  reads.delete(projectId);
  answered.delete(projectId);
}

/* The Project's repositories as the sidecar has them now, past any read a
   card already made. */
export function readProjectRepositoriesAgain(projectId: string): Promise<readonly RepositoryResource[]> {
  forget(projectId);
  return readProjectRepositories(projectId);
}

/* Drops every read, so each test reads its own Project. */
export function forgetProjectRepositoriesForTests() {
  reads.clear();
  answered.clear();
}

export function useProjectRepositories(projectId: string): ProjectRepositoriesRead {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ projectId: string; revision: number; read: ProjectRepositoriesRead } | null>(null);
  useEffect(() => {
    const refresh = () => {
      forget(projectId);
      setRevision(value => value + 1);
    };
    window.addEventListener('anton:projects-changed', refresh);
    return () => window.removeEventListener('anton:projects-changed', refresh);
  }, [projectId]);
  useEffect(() => {
    let active = true;
    readProjectRepositories(projectId).then(
      repositories => { if (active) setResult({ projectId, revision, read: { status: 'ready', repositories } }); },
      () => { if (active) setResult({ projectId, revision, read: { status: 'failed' } }); },
    );
    return () => { active = false; };
  }, [projectId, revision]);
  if (result?.projectId === projectId && result.revision === revision) return result.read;
  const known = answered.get(projectId);
  return known ? { status: 'ready', repositories: known } : LOADING;
}
