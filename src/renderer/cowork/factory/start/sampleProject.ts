/*
 * The public sample repository, cloned into the home folder, on a project of
 * its own. Try it and the starter examples fill the Start box with work on
 * that project, and nothing starts until the user clicks Start.
 */

import { diagnostic } from '../../../../shared/diagnostics';
import {
  createProject, fetchDatasources, fetchFactoryProjectConnections, SHORT_REQUEST_TIMEOUT_MS, updateFactoryProjectConnections,
} from '../../api';
import { codingApi, type CodeProject } from '../../code/api';
import { connectionUnavailable } from '../../code/developerTools';
import { repositoryKey } from '../../code/RepositoryPicker';
import type { ProjectResource } from '../../code/resourceModels';
import { GITHUB_HOST, readGitHubHosts } from '../projects/githubAccounts';
import { listedConnectionIdentity } from '../projects/typedShell';

const LOGGER = 'renderer.factory';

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

/* Gives the sample project the user's own github.com account when it has
   none, so its agents and tasks reach GitHub with that account: they read
   the repository, its issues and its PRs with it. It lets no one push who
   couldn't before. Only mindsdb's own members can push to
   mindsdb/factory-sample, so for anyone else a draft PR there is refused.

   A name the project holds that is no longer in the user's accounts counts as
   none, and a repository bound to it goes back to the project's one account.
   An account on another GitHub host can't reach github.com. With several
   accounts the user picks, and an account that needs a reconnect, or that
   someone else provides, is never picked for them. Cowork can't tell an
   account the user took off the project from one never set, so a later setup
   gives it again, and the card names it each time.

   A failure, or no answer within SHORT_REQUEST_TIMEOUT_MS, stops nothing and
   gives none: the work item's account line then asks for a pick. */
async function attachOnlyAccount(projectId: string): Promise<SampleAccounts> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), SHORT_REQUEST_TIMEOUT_MS);
  try {
    return await attach(projectId, deadline.signal);
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'factory_sample_account_not_attached', error);
    return { given: null, held: null };
  } finally {
    clearTimeout(timer);
  }
}

async function attach(projectId: string, signal: AbortSignal): Promise<SampleAccounts> {
  const { connections, repository_connections: bindings } = await fetchFactoryProjectConnections(projectId, signal);
  const inventory = (await fetchDatasources({ signal })).connections;
  const accounts = inventory.filter(account => account.engine === 'github');
  const listed = new Set(accounts.map(account => account.name));
  const kept = connections.filter(connection => connection.provider !== 'github' || listed.has(connection.name));
  const held = kept.flatMap(connection => connection.provider === 'github' ? [connection.name] : []);
  if (held.length) return { given: null, held };
  const usable = accounts.filter(account => !connectionUnavailable(account));
  const hosts = await readGitHubHosts(usable, signal);
  const onGitHub = usable.filter(account => hosts.get(account.name) === GITHUB_HOST);
  if (onGitHub.length !== 1 || onGitHub[0].managed) return { given: null, held: [] };
  const [account] = onGitHub;
  const gone = new Set(connections.filter(connection => !kept.includes(connection)).map(connection => connection.name));
  try {
    await updateFactoryProjectConnections(projectId, {
      connections: [...kept, { provider: 'github', name: account.name }],
      // The sidecar refuses to drop an account that a repository is still bound to.
      repository_connections: Object.fromEntries(Object.entries(bindings).flatMap(([resource, name]) =>
        name !== null && gone.has(name) ? [[resource, null]] : [])),
      // The sidecar refuses a connections save that doesn't name the Linear account it read.
      expected_linear_connection: connections.find(connection => connection.provider === 'linear')?.name ?? null,
    }, { signal });
  } catch (error) {
    // The deadline can end the wait after the sidecar saved the account, so
    // one more read, with a deadline of its own, tells whether the project
    // holds it and the card must name it.
    const after = await fetchFactoryProjectConnections(projectId, AbortSignal.timeout(SHORT_REQUEST_TIMEOUT_MS));
    if (!after.connections.some(connection => connection.provider === 'github' && connection.name === account.name)) throw error;
  }
  return { given: { name: account.name, label: listedConnectionIdentity(account, inventory).subtitle || account.name }, held: [account.name] };
}

/** A GitHub account in Connect Apps and Data: its name, and the label the user knows it by. */
export interface SampleGitHubAccount {
  name: string;
  label: string;
}

/** The sample project's GitHub accounts after a setup. */
export interface SampleAccounts {
  /** The account this setup gave the project, or null when it gave none. */
  given: SampleGitHubAccount | null;
  /** The names of the user's GitHub accounts the project holds, or null when the setup couldn't read them. */
  held: readonly string[] | null;
}

/** The sample project, and what the setup did with its GitHub account. */
export interface SampleSetUp extends SampleAccounts {
  projectId: string;
}

/**
 * Sets up the sample project. An existing sample project answers, and its
 * checkout comes back in the same place when it was removed. One of
 * `projects` comes first, and then any other project the sidecar has, so a
 * project list that hasn't caught up never makes a second sample project.
 * Otherwise the sample is cloned into `~/factory-sample` and a new project is
 * made from the clone's row. A failed clone makes no project. Either project
 * gets the user's only github.com account when it has none.
 */
export async function setUpSampleProject(projects: readonly ProjectChoice[]): Promise<SampleSetUp> {
  const rows = (await codingApi.projects()).items;
  const existing = holdingSample(rows, projects)[0] ?? holdingSample(rows, rows)[0];
  if (!existing) {
    const cloned = await cloneSample(SAMPLE_PARENT);
    const { id } = await createProject(SAMPLE_NAME, undefined, [cloned]);
    return { projectId: id, ...await attachOnlyAccount(id) };
  }
  const parent = checkoutParent(existing.checkout);
  if (parent) await cloneSample(parent);
  return { projectId: existing.id, ...await attachOnlyAccount(existing.id) };
}
