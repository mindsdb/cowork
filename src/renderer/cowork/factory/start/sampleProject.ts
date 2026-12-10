/*
 * Try it: the public sample repository, cloned into the home folder, on a
 * project of its own. The card then fills the Start box with a small fix on
 * that project, and nothing starts until the user clicks Start.
 */

import { createProject } from '../../api';
import { codingApi } from '../../code/api';
import { repositoryKey } from '../../code/RepositoryPicker';

export const SAMPLE_REPOSITORY_URL = 'https://github.com/mindsdb/factory-sample';
/** Where the clone lands: the sidecar expands `~` and clones into `<parent>/factory-sample`. */
export const SAMPLE_FOLDER = '~/factory-sample';
const SAMPLE_PARENT = '~';
const SAMPLE_NAME = 'factory-sample';
/* The server names a second project `factory-sample-2`, and so on. */
const SAMPLE_PROJECT_NAME = /^factory-sample(?:-\d+)?$/;

interface ProjectChoice { id: string; name: string }

/** The project that holds the sample repository, or null when no project
 *  named for the sample holds it. A failed read raises. */
export async function findSampleProject(projects: readonly ProjectChoice[]): Promise<string | null> {
  const sample = repositoryKey(SAMPLE_REPOSITORY_URL);
  for (const project of projects.filter(row => SAMPLE_PROJECT_NAME.test(row.name))) {
    const { items } = await codingApi.projectResources(project.id);
    if (items.some(({ resource }) => resource.kind === 'repository' && resource.source_url
      && repositoryKey(resource.source_url) === sample)) return project.id;
  }
  return null;
}

/**
 * The sample project's id. An existing sample project answers. Otherwise the
 * sidecar clones the sample into `~/factory-sample`, or answers the checkout
 * already there, and a new project is made from the clone's row. A failed
 * clone makes no project, and the sidecar removes what it wrote.
 */
export async function setUpSampleProject(projects: readonly ProjectChoice[]): Promise<string> {
  const existing = await findSampleProject(projects);
  if (existing) return existing;
  const cloned = await codingApi.cloneResource({
    id: `${SAMPLE_NAME}-${crypto.randomUUID().slice(0, 8)}`,
    source_url: SAMPLE_REPOSITORY_URL,
    parent_path: SAMPLE_PARENT,
  });
  const project = await createProject(SAMPLE_NAME, undefined, [cloned]);
  return project.id;
}
