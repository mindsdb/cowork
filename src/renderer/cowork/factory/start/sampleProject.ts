/*
 * The public sample repository, cloned into the home folder, on a project of
 * its own. Try it and the starter examples fill the Start box with work on
 * that project, and nothing starts until the user clicks Start.
 */

import { createProject, fetchDatasources, fetchFactoryProjectConnections, updateFactoryProjectConnections } from '../../api';
import { codingApi, type CodeProject } from '../../code/api';
import { repositoryKey } from '../../code/RepositoryPicker';
import type { ProjectResource } from '../../code/resourceModels';

export const SAMPLE_REPOSITORY_URL = 'https://github.com/mindsdb/factory-sample';
/** Where the clone lands: the sidecar expands `~` and clones into `<parent>/factory-sample`. */
export const SAMPLE_FOLDER = '~/factory-sample';
const SAMPLE_PARENT = '~';
const SAMPLE_NAME = 'factory-sample';
/* The server names a second project `factory-sample-2`, and so on. */
const SAMPLE_PROJECT_NAME = /^factory-sample(?:-\d+)?$/;

/** A project the Start box can pick. */
export interface ProjectChoice { id: string; name: string }

interface SampleProject { id: string; checkout: string | null }

/* Each of `projects` that holds the sample repository in the sidecar's
   `rows`, with the sample's checkout path. A project named for the sample
   comes first, and a renamed one still counts. */
function holdingSample(rows: readonly CodeProject[], projects: readonly ProjectChoice[]): SampleProject[] {
  const sample = repositoryKey(SAMPLE_REPOSITORY_URL);
  const resources = new Map(rows.map(row => [row.id, row.resources]));
  const named = (project: ProjectChoice) => Number(SAMPLE_PROJECT_NAME.test(project.name));
  return [...projects].sort((one, other) => named(other) - named(one)).flatMap(project => {
    const held = resources.get(project.id)?.find(resource => resource.kind === 'repository'
      && resource.source_url && repositoryKey(resource.source_url) === sample);
    return held?.kind === 'repository' ? [{ id: project.id, checkout: held.local_path ?? null }] : [];
  });
}

/** Each of `projects` that holds the sample repository, with the sample's
 *  checkout path. A project named for the sample comes first, and a renamed
 *  one still counts. A failed read raises. */
export async function findSampleProjects(projects: readonly ProjectChoice[]): Promise<SampleProject[]> {
  return holdingSample((await codingApi.projects()).items, projects);
}

/* The folder that holds a checkout named for the sample, so a removed one
   comes back in the same place. Null for a checkout under another name. The
   sidecar answers a Windows path with backslashes. */
function checkoutParent(checkout: string | null): string | null {
  const path = checkout?.replace(/[\\/]+$/, '') ?? '';
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return at >= 0 && path.slice(at + 1) === SAMPLE_NAME ? path.slice(0, at) || '/' : null;
}

/* The sidecar answers a checkout of the sample already in `<parent>/factory-sample`,
   brought up to date unless the user changed it, so an older clone holds every
   example's files. It refuses any other folder there, and removes what a failed clone wrote. */
function cloneSample(parent: string): Promise<ProjectResource> {
  return codingApi.cloneResource({
    id: `${SAMPLE_NAME}-${crypto.randomUUID().slice(0, 8)}`,
    source_url: SAMPLE_REPOSITORY_URL,
    parent_path: parent,
    update_existing: true,
  });
}

/* Gives a sample project with no GitHub account the user's own one, so its
   agents can push and open PRs. With several accounts the user picks, and an
   account that needs a reconnect, or that someone else provides, is never
   picked for them. A failure stops nothing: the work item's account line
   then asks for a pick. */
async function attachOnlyAccount(projectId: string): Promise<void> {
  try {
    const { connections } = await fetchFactoryProjectConnections(projectId);
    if (connections.some(connection => connection.provider === 'github')) return;
    const usable = (await fetchDatasources()).connections
      .filter(account => account.engine === 'github' && account.status !== 'missing' && account.status !== 'needs_reconnect');
    if (usable.length !== 1 || usable[0].managed) return;
    await updateFactoryProjectConnections(projectId, {
      connections: [...connections, { provider: 'github', name: usable[0].name }],
      // The sidecar refuses a connections save that doesn't name the Linear account it read.
      expected_linear_connection: connections.find(connection => connection.provider === 'linear')?.name ?? null,
    });
  } catch (error) {
    console.warn('The sample project got no GitHub account', error);
  }
}

/**
 * The sample project's id. An existing sample project answers, and its
 * checkout comes back in the same place when it was removed. One of
 * `projects` comes first, and then any other project the sidecar has, so a
 * project list that hasn't caught up never makes a second sample project.
 * Otherwise the sample is cloned into `~/factory-sample` and a new project is
 * made from the clone's row. A failed clone makes no project. Either project
 * gets the user's only GitHub account when it has none.
 */
export async function setUpSampleProject(projects: readonly ProjectChoice[]): Promise<string> {
  const rows = (await codingApi.projects()).items;
  const existing = holdingSample(rows, projects)[0] ?? holdingSample(rows, rows)[0];
  if (!existing) {
    const cloned = await cloneSample(SAMPLE_PARENT);
    const { id } = await createProject(SAMPLE_NAME, undefined, [cloned]);
    await attachOnlyAccount(id);
    return id;
  }
  const parent = checkoutParent(existing.checkout);
  if (parent) await cloneSample(parent);
  await attachOnlyAccount(existing.id);
  return existing.id;
}
