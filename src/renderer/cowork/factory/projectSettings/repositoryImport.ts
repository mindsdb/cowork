import {
  REPOSITORY_IMPORT_SELECTION_REFUSALS, REPOSITORY_IMPORT_FOLDER_REFUSALS, REPOSITORY_IMPORT_ADD_PATH, REPOSITORY_IMPORT_PREVIEW_PATH, REPOSITORY_IMPORT_STATUSES,
  type RepositoryImportFolder, type RepositoryImportPreview, type RepositoryImportSelection,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import type { CodeProject, ProjectResource } from '../../code/api';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

const REVISION = /^[0-9a-f]{64}$/;

type ImportRefusal = (typeof REPOSITORY_IMPORT_FOLDER_REFUSALS)[number] | (typeof REPOSITORY_IMPORT_SELECTION_REFUSALS)[number] | 'stale_settings';

export class RepositoryImportError extends Error {
  constructor(readonly code: ImportRefusal, readonly folder: string) {
    super(code);
  }
}

async function post(path: string, projectId: string, body: RepositoryImportFolder, grant: string, signal: AbortSignal): Promise<Response> {
  const url = new URL(path.replace('{project_id}', encodeURIComponent(projectId)), new URL(BASE, window.location.href));
  const response = await authFetch(url.href, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cowork-Repository-Folder-Grant': grant }, body: JSON.stringify(body), signal,
  });
  if (response.ok) return response;
  const { detail } = await response.json();
  if (response.status === 409 && detail?.code === 'stale_settings') {
    throw new RepositoryImportError('stale_settings', body.folder);
  }
  // A restarted sidecar no longer holds the native picker grant. Reopen the picker to renew it.
  if (response.status === 403 && detail === 'repository_folder_pick_required') {
    throw new RepositoryImportError('selection_changed', body.folder);
  }
  if (response.status === 422) {
    const code = oneOf([...REPOSITORY_IMPORT_FOLDER_REFUSALS, ...REPOSITORY_IMPORT_SELECTION_REFUSALS] as const, detail?.code);
    throw new RepositoryImportError(code, text(detail.folder));
  }
  throw new Error('repository_import_failed');
}

export function parseRepositoryImportPreview(body: unknown): RepositoryImportPreview {
  const fields = record(body);
  if (!Array.isArray(fields.rows) || typeof fields.preview_revision !== 'string' || !REVISION.test(fields.preview_revision)) {
    throw new MalformedBody();
  }
  const rows = fields.rows.map((value: unknown) => {
    const row = record(value);
    const status = oneOf(REPOSITORY_IMPORT_STATUSES, row.status);
    const remote = row.remote === null ? null : text(row.remote);
    const default_branch = row.default_branch === null ? null : text(row.default_branch);
    if (status === 'available' && !(remote && default_branch)) throw new MalformedBody();
    const revision = text(row.revision);
    if (!REVISION.test(revision)) throw new MalformedBody();
    return { name: text(row.name), remote, default_branch, status, revision };
  });
  return { rows, preview_revision: fields.preview_revision };
}

export async function previewRepositories(projectId: string, folder: string, grant: string, signal: AbortSignal): Promise<RepositoryImportPreview> {
  const response = await post(REPOSITORY_IMPORT_PREVIEW_PATH, projectId, { folder }, grant, signal);
  return parseRepositoryImportPreview(await response.json());
}

export type ImportedProject = CodeProject & { settings_revision: string };

export async function addRepositories(projectId: string, body: RepositoryImportSelection, grant: string, signal: AbortSignal): Promise<ImportedProject> {
  const response = await post(REPOSITORY_IMPORT_ADD_PATH, projectId, body, grant, signal);
  // Add returns the same project record as codingApi.project. Its revision protects the next settings save.
  const project: ImportedProject = await response.json();
  if (project?.id !== projectId || !Array.isArray(project.resources) || !REVISION.test(project.settings_revision)) {
    throw new MalformedBody();
  }
  window.dispatchEvent(new Event('anton:projects-changed'));
  return project;
}

/* Add saved only the selected repositories. Carry them into the draft without
   undoing local removals, base branch edits, or other unsaved additions. */
export function withImportedResources(draft: ProjectResource[], before: ProjectResource[], after: ProjectResource[]): ProjectResource[] {
  const knownIds = new Set([...before, ...draft].map(resource => resource.id));
  return [...draft, ...after.filter(resource => !knownIds.has(resource.id))];
}
