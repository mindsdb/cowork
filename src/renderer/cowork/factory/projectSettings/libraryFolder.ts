import {
  fetchFactoryProjectLibraryFolder, listFactoryProjectLibraryFolder, saveFactoryProjectLibraryFolder,
} from '../../api';
import {
  LIBRARY_FOLDER_LIMITS, LIBRARY_FOLDER_REFUSALS, LIBRARY_PAGE_ID_PATTERN, type LibraryFolderRefused, type ProjectLibraryFolder,
  type ProjectLibraryFolderListing,
} from '../../../../shared/factory-contract';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* The sidecar's answers for a project's own Library folder, checked against
   the contract in src/shared/factory-contract.ts rather than trusted. */

function optionalText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new MalformedBody();
  return value;
}

/* The sidecar sets and clears `over_limit` together with `over_limit_at`, so
   an answer with one and not the other is malformed. */
export function parseLibraryFolder(body: unknown): ProjectLibraryFolder {
  const fields = record(body);
  const overLimitAt = optionalText(fields.over_limit_at);
  const overLimit = fields.over_limit === null ? null : oneOf(LIBRARY_FOLDER_LIMITS, fields.over_limit);
  if ((overLimitAt === null) !== (overLimit === null)) throw new MalformedBody();
  return {
    project_id: text(fields.project_id),
    folder: optionalText(fields.folder),
    saved_at: optionalText(fields.saved_at),
    listed_at: optionalText(fields.listed_at),
    over_limit_at: overLimitAt,
    over_limit: overLimit,
    file_limit: count(fields.file_limit),
    entry_limit: count(fields.entry_limit),
  };
}

export function parseLibraryFolderListing(body: unknown): ProjectLibraryFolderListing {
  return { ...parseLibraryFolder(body), listed: count(record(body).listed) };
}

export async function readLibraryFolder({ projectId, signal }: { projectId: string; signal: AbortSignal }) {
  return parseLibraryFolder(await fetchFactoryProjectLibraryFolder(projectId, signal));
}

export async function saveLibraryFolder({ projectId, folder }: { projectId: string; folder: string }) {
  return parseLibraryFolderListing(await saveFactoryProjectLibraryFolder(projectId, folder));
}

export async function lookForNewFiles({ projectId }: { projectId: string }) {
  return parseLibraryFolderListing(await listFactoryProjectLibraryFolder(projectId));
}

/* Why a read, a Save or a Look failed, for the row's one line. `refused` is a
   409 the contract names. `gone` is the routes' own 404 for a project that no
   longer exists, whose detail is "not_found". `access` is a 401 or 403, which
   a window that isn't the signed-in Cowork window gets. `failed` is everything
   else: another status, another 404 (such as a sidecar without the routes),
   a body the contract doesn't name, a network failure. */
export type LibraryFolderFailure =
  | { readonly kind: 'refused'; readonly refusal: LibraryFolderRefused }
  | { readonly kind: 'gone' }
  | { readonly kind: 'access' }
  | { readonly kind: 'failed' };

/* A 409's detail, with the extra its code needs. A code the contract doesn't
   name, or a missing extra, throws MalformedBody. */
export function parseRefusal(detail: unknown): LibraryFolderRefused {
  const fields = record(detail);
  const error = oneOf(LIBRARY_FOLDER_REFUSALS, fields.error);
  switch (error) {
    case 'library_folder_project_folder':
    case 'library_folder_in_use':
      return { error, project_name: text(fields.project_name) };
    case 'library_folder_too_large':
    case 'library_folder_too_many_entries':
      return { error, limit: count(fields.limit) };
    case 'library_folder_file_exists':
    case 'library_folder_page_file_unkept':
    case 'library_folder_image_exists':
      return { error, path: text(fields.path) };
    default:
      return { error };
  }
}

/* What api.js's RefusalError says about a failed call: its HTTP status and
   its parsed JSON body. */
export function libraryFolderFailure(error: unknown): LibraryFolderFailure {
  const { status, body } = (error ?? {}) as { status?: unknown; body?: unknown };
  if (status === 401 || status === 403) return { kind: 'access' };
  if (status !== 404 && status !== 409) return { kind: 'failed' };
  try {
    const { detail } = record(body);
    if (status === 404) return detail === 'not_found' ? { kind: 'gone' } : { kind: 'failed' };
    return { kind: 'refused', refusal: parseRefusal(detail) };
  } catch (cause) {
    if (cause instanceof MalformedBody) return { kind: 'failed' };
    throw cause;
  }
}

/* LIBRARY_PAGE_ID_PATTERN without its ^ and $, to find each page id that
   Cowork put in a file name. */
const PAGE_ID_IN_PATH = new RegExp(LIBRARY_PAGE_ID_PATTERN.source.replace(/^\^|\$$/g, ''), 'g');

/* A relative path as the refusal line names it, with each page id cut to
   `pg_…`. */
export function shortPagePath(path: string): string {
  return path.replace(PAGE_ID_IN_PATH, 'pg_…');
}
