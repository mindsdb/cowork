/*
 * The public sample repository, cloned into the home folder, on a project of
 * its own. Try it and the starter examples fill the Start box with work on
 * that project, and nothing starts until the user clicks Start.
 */

import { createProject } from '../../api';
import { codingApi } from '../../code/api';
import { repositoryKey } from '../../code/RepositoryPicker';
import type { ProjectResource } from '../../code/resourceModels';

export const SAMPLE_REPOSITORY_URL = 'https://github.com/mindsdb/factory-sample';
/** Where the clone lands: the sidecar expands `~` and clones into `<parent>/factory-sample`. */
export const SAMPLE_FOLDER = '~/factory-sample';
const SAMPLE_PARENT = '~';
const SAMPLE_NAME = 'factory-sample';
/* The server names a second project `factory-sample-2`, and so on. */
const SAMPLE_PROJECT_NAME = /^factory-sample(?:-\d+)?$/;

interface ProjectChoice { id: string; name: string }

interface SampleProject { id: string; checkout: string | null }

/** Each of `projects` that holds the sample repository, with the sample's
 *  checkout path. A project named for the sample comes first, and a renamed
 *  one still counts. A failed read raises. */
export async function findSampleProjects(projects: readonly ProjectChoice[]): Promise<SampleProject[]> {
  const sample = repositoryKey(SAMPLE_REPOSITORY_URL);
  const resources = new Map((await codingApi.projects()).items.map(row => [row.id, row.resources]));
  const named = (project: ProjectChoice) => Number(SAMPLE_PROJECT_NAME.test(project.name));
  return [...projects].sort((one, other) => named(other) - named(one)).flatMap(project => {
    const held = resources.get(project.id)?.find(resource => resource.kind === 'repository'
      && resource.source_url && repositoryKey(resource.source_url) === sample);
    return held?.kind === 'repository' ? [{ id: project.id, checkout: held.local_path ?? null }] : [];
  });
}

/* The folder that holds a checkout named for the sample, so a removed one
   comes back in the same place. Null for a checkout under another name. */
function checkoutParent(checkout: string | null): string | null {
  const path = checkout?.replace(/\/+$/, '') ?? '';
  const at = path.lastIndexOf('/');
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

/**
 * The sample project's id. An existing sample project answers, and its
 * checkout comes back in the same place when it was removed. Otherwise the
 * sample is cloned into `~/factory-sample` and a new project is made from the
 * clone's row. A failed clone makes no project.
 */
export async function setUpSampleProject(projects: readonly ProjectChoice[]): Promise<string> {
  const [existing] = await findSampleProjects(projects);
  if (!existing) {
    const cloned = await cloneSample(SAMPLE_PARENT);
    return (await createProject(SAMPLE_NAME, undefined, [cloned])).id;
  }
  const parent = checkoutParent(existing.checkout);
  if (parent) await cloneSample(parent);
  return existing.id;
}
