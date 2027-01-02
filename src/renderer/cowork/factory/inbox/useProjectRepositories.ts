/*
 * A Project's repository resources, for the Start card's Repositories row:
 * their names, and which ones a work item can take. A card shows the last
 * list any card read at once, and reads the Project again behind it when it
 * opens and when the window takes the focus, since another window can change
 * the Project. A change of the Project's settings in this window
 * ("anton:projects-changed") drops every list, whether or not a card shows.
 *
 * The row leaves out a repository the Project no longer holds, so a list that
 * lacks one of the card's repositories counts only once it was read after the
 * card held that repository. Until then the read is loading.
 */
import { useEffect, useEffectEvent, useState } from 'react';
import { codingApi, projectResources, type RepositoryResource } from '../../code/api';

export type ProjectRepositoriesRead =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly repositories: readonly RepositoryResource[] };

export interface ProjectRepositories {
  readonly project: ProjectRepositoriesRead;
  /* Reads the Project again for the card, as after a failed read. */
  readonly readAgain: () => Promise<readonly RepositoryResource[]>;
}

const LOADING: ProjectRepositoriesRead = { status: 'loading' };
const FAILED: ProjectRepositoriesRead = { status: 'failed' };

/* The newest answered read of each Project, by id, with its place in the
   order the reads began. */
const lists = new Map<string, { readonly began: number; readonly repositories: readonly RepositoryResource[] }>();
let reads = 0;
/* The reads begun before the last change of a Project's settings, whose
   answers no list keeps. */
let changedAt = 0;

function forgetLists() {
  lists.clear();
  changedAt = reads;
}
/* For the window's life, so a change made while no card shows counts too. It
   runs before a card's own listener, which came later. */
window.addEventListener('anton:projects-changed', forgetLists);

/* The Project's repositories as the sidecar has them now. */
export async function readProjectRepositories(projectId: string): Promise<readonly RepositoryResource[]> {
  reads += 1;
  const began = reads;
  const project = await codingApi.project(projectId);
  const repositories = projectResources(project).filter((row): row is RepositoryResource => row.kind === 'repository');
  if (began > changedAt && began > (lists.get(projectId)?.began ?? 0)) lists.set(projectId, { began, repositories });
  return repositories;
}

/* Drops every list, so each test reads its own Project. */
export const forgetProjectRepositoriesForTests = forgetLists;

/* What the card's own reads answered since the last change of the Project. */
interface CardRead {
  readonly projectId: string;
  readonly change: number;
  /* The newest list, and the repositories the card held when its read began;
     null before a read answered. */
  readonly list: { readonly repositories: readonly RepositoryResource[]; readonly held: readonly string[] } | null;
  /* The newest read failed. */
  readonly failed: boolean;
}

/* A failed read keeps the list the card has. */
function failedRead(last: CardRead | null, projectId: string, change: number): CardRead {
  return { projectId, change, list: last?.projectId === projectId && last.change === change ? last.list : null, failed: true };
}

/* `held` is the id of each repository the card can show. A null Project reads
   nothing, for a card that shows no row. */
export function useProjectRepositories(projectId: string | null, held: readonly string[]): ProjectRepositories {
  const [change, setChange] = useState(0);
  const [focus, setFocus] = useState(0);
  const [read, setRead] = useState<CardRead | null>(null);
  const own = read?.projectId === projectId && read.change === change ? read : null;
  const repositories = own?.list?.repositories ?? (projectId === null ? undefined : lists.get(projectId)?.repositories);
  const missing = repositories ? held.filter(id => !repositories.some(resource => resource.id === id)) : [];
  const missingKey = JSON.stringify(missing);

  useEffect(() => {
    const changed = () => setChange(value => value + 1);
    const focused = () => setFocus(value => value + 1);
    window.addEventListener('anton:projects-changed', changed);
    window.addEventListener('focus', focused);
    return () => {
      window.removeEventListener('anton:projects-changed', changed);
      window.removeEventListener('focus', focused);
    };
  }, []);

  const heldNow = useEffectEvent(() => held);
  useEffect(() => {
    if (projectId === null) return;
    let active = true;
    const asked = heldNow();
    readProjectRepositories(projectId).then(
      answer => { if (active) setRead({ projectId, change, list: { repositories: answer, held: asked }, failed: false }); },
      () => { if (active) setRead(last => failedRead(last, projectId, change)); },
    );
    return () => { active = false; };
  }, [projectId, change, focus, missingKey]);

  async function readAgain() {
    if (projectId === null) return [];
    try {
      const answer = await readProjectRepositories(projectId);
      setRead({ projectId, change, list: { repositories: answer, held }, failed: false });
      return answer;
    } catch (cause) {
      setRead(last => failedRead(last, projectId, change));
      throw cause;
    }
  }
  if (repositories && missing.every(id => own?.list?.held.includes(id))) return { project: { status: 'ready', repositories }, readAgain };
  return { project: own?.failed ? FAILED : LOADING, readAgain };
}
