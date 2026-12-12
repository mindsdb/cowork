import { authFetch, BASE } from '../../api';
import {
  EXTRA_FOLDER_REFUSAL_CODES, FACTORY_PROJECT_EXTRA_FOLDERS_PATH, type ExtraFolderRefusalDetail, type ExtraFolders,
} from '../../../../shared/factory-contract';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* A Project's extra folders, read and saved through the sidecar's
   extra-folders route, with each answer checked against the contract in
   src/shared/factory-contract.ts rather than trusted. Desktop main adds the
   window proof and the signed-in assertion that Save needs. */

function routeUrl(projectId: string): string {
  const path = FACTORY_PROJECT_EXTRA_FOLDERS_PATH.replace('{project_id}', encodeURIComponent(projectId));
  return new URL(path, new URL(BASE, window.location.href)).href;
}

export function parseExtraFolders(body: unknown): ExtraFolders {
  const fields = record(body);
  if (!Array.isArray(fields.folders)) throw new MalformedBody();
  return { project_id: text(fields.project_id), folders: fields.folders.map(text) };
}

/* A 422's detail: the first folder Save refused, as the user sent it, and
   why. A code the contract doesn't name throws MalformedBody. */
export function parseRefusal(detail: unknown): ExtraFolderRefusalDetail {
  const fields = record(detail);
  return { code: oneOf(EXTRA_FOLDER_REFUSAL_CODES, fields.code), folder: text(fields.folder) };
}

/* Why a read or a Save failed, for the row's one line. `refused` is Save's
   422 for one folder. `gone` is the route's 404 for a Project that no longer
   exists. `access` is a 401 or 403, which a window that isn't the signed-in
   Cowork window gets. `failed` is everything else: another status, a body
   the contract doesn't name, a network failure. */
export type ExtraFoldersFailure =
  | { readonly kind: 'refused'; readonly refusal: ExtraFolderRefusalDetail }
  | { readonly kind: 'gone' }
  | { readonly kind: 'access' }
  | { readonly kind: 'failed' };

/* A failed call, with the failure the row shows. */
export class ExtraFoldersError extends Error {
  constructor(readonly failure: ExtraFoldersFailure) {
    super(failure.kind);
  }
}

async function failureOf(response: Response): Promise<ExtraFoldersFailure> {
  if (response.status === 401 || response.status === 403) return { kind: 'access' };
  if (response.status !== 404 && response.status !== 422) return { kind: 'failed' };
  try {
    const { detail } = record(await response.json());
    if (response.status === 404) return detail === 'project_not_found' ? { kind: 'gone' } : { kind: 'failed' };
    return { kind: 'refused', refusal: parseRefusal(detail) };
  } catch {
    return { kind: 'failed' };
  }
}

async function call(projectId: string, init: RequestInit): Promise<ExtraFolders> {
  let response: Response;
  try {
    response = await authFetch(routeUrl(projectId), init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ExtraFoldersError({ kind: 'failed' });
  }
  if (!response.ok) throw new ExtraFoldersError(await failureOf(response));
  try {
    return parseExtraFolders(await response.json());
  } catch {
    throw new ExtraFoldersError({ kind: 'failed' });
  }
}

export function readExtraFolders({ projectId, signal }: { projectId: string; signal: AbortSignal }): Promise<ExtraFolders> {
  return call(projectId, { method: 'GET', signal });
}

/* Save: replaces the Project's whole list. Its answer holds the stored
   resolved paths, in the user's order. */
export function saveExtraFolders({ projectId, folders }: { projectId: string; folders: readonly string[] }): Promise<ExtraFolders> {
  return call(projectId, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folders }),
  });
}

export function extraFoldersFailure(error: unknown): ExtraFoldersFailure {
  return error instanceof ExtraFoldersError ? error.failure : { kind: 'failed' };
}
