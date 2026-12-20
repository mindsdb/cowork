import { authFetch } from '../../api';
import { host } from '../../../platform/host';
import {
  FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
  isOneOf, LIBRARY_FOLDER_CLASH_KINDS, LIBRARY_FOLDER_LIMITS, LIBRARY_FOLDER_REFUSALS, LIBRARY_FOLDER_RUN_KINDS,
  LIBRARY_FOLDER_RUN_PHASES, LIBRARY_PAGE_ID_PATTERN, LIBRARY_SKIP_REASONS, PROJECT_PAGE_KINDS, type LibraryFolderClashRefused, type LibraryFolderRefused,
  type LibraryFolderRun, type ProjectLibraryFolder, type ProjectLibraryFolderListing, type ProjectLibraryFolderPlan,
  type ProjectLibraryFolderPlanRequest, type ProjectLibraryFolderSave, type ProjectPageFile, type ProjectPageFileOffer,
  type ProjectPageHandOver, type SkippedFile,
} from '../../../../shared/factory-contract';
import type { Translate } from '../../../../shared/i18n/translate';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { factoryRouteUrl } from '../factoryRead';
import { count, MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* A project's own Library folder, read, saved and listed again through the
   sidecar's Library folder routes, with each answer checked against the
   contract in src/shared/factory-contract.ts rather than trusted. Desktop
   main adds the window proof and the signed-in assertion that the Save and
   the Look need. */

function optionalText(value: unknown): string | null {
  return value === null ? null : text(value);
}

/* A count that a sidecar older than it leaves out of its answer, read as 0. */
function optionalCount(value: unknown): number {
  return value === undefined ? 0 : count(value);
}

function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

/* At most one entry of each kind, in PROJECT_PAGE_KINDS order, as the
   sidecar answers them. */
function oneOfEachKind<T extends { readonly kind: string }>(entries: readonly T[]): readonly T[] {
  const order = entries.map(entry => PROJECT_PAGE_KINDS.indexOf(entry.kind as never));
  if (order.some((at, index) => index > 0 && at <= order[index - 1])) throw new MalformedBody();
  return entries;
}

function parseProjectPageFile(body: unknown): ProjectPageFile {
  const fields = record(body);
  return { path: text(fields.path), kind: oneOf(PROJECT_PAGE_KINDS, fields.kind) };
}

function parseOffer(body: unknown): ProjectPageFileOffer {
  const fields = record(body);
  const mayTake = flag(fields.may_take);
  const projectPagePath = optionalText(fields.project_page_path);
  if (mayTake !== (projectPagePath === null)) throw new MalformedBody();
  return {
    path: text(fields.path),
    kind: oneOf(PROJECT_PAGE_KINDS, fields.kind),
    holds_text: flag(fields.holds_text),
    sha256: text(fields.sha256),
    may_take: mayTake,
    project_page_path: projectPagePath,
  };
}

export function parseLibraryFolderPlan(body: unknown): ProjectLibraryFolderPlan {
  return { project_page_files: oneOfEachKind(list(record(body).project_page_files).map(parseOffer)) };
}

/* A run that still goes: it finds files, lists them, or waits for the
   watches. */
export type GoingRun = Extract<LibraryFolderRun, { readonly phase: 'finding' | 'listing' | 'watches' }>;

export function runGoes(run: LibraryFolderRun): run is GoingRun {
  return run.phase === 'finding' || run.phase === 'listing' || run.phase === 'watches';
}

/* A run as the sidecar's LibraryFolderRun answers it. The sidecar knows
   `total` once the walk ends, so a run that finds files has none and one that
   lists files or waits for the watches has one. Only a failed run names the
   phase it stopped in, and only a failed run names a reason. */
export function parseRun(body: unknown): LibraryFolderRun {
  const fields = record(body);
  const counts = {
    id: count(fields.id),
    kind: oneOf(LIBRARY_FOLDER_RUN_KINDS, fields.kind),
    found: count(fields.found),
    done: count(fields.done),
    listed: count(fields.listed),
    unlisted_files: count(fields.unlisted_files),
    unread_folders: count(fields.unread_folders),
    skipped_files: skippedFileList(fields.skipped_files),
  };
  const phase = oneOf(LIBRARY_FOLDER_RUN_PHASES, fields.phase);
  const total = fields.total === null ? null : count(fields.total);
  const failedIn = fields.failed_in === null ? null : oneOf(LIBRARY_FOLDER_RUN_PHASES, fields.failed_in);
  const reason = fields.reason === null ? null : oneOf(LIBRARY_FOLDER_REFUSALS, fields.reason);
  if (phase === 'failed') {
    if (failedIn === null) throw new MalformedBody();
    return { ...counts, phase, total, failed_in: failedIn, reason };
  }
  if (failedIn !== null || reason !== null) throw new MalformedBody();
  switch (phase) {
    case 'finding':
      if (total !== null) throw new MalformedBody();
      return { ...counts, phase, total, failed_in: null, reason: null };
    case 'listing':
    case 'watches':
      if (total === null) throw new MalformedBody();
      return { ...counts, phase, total, failed_in: null, reason: null };
    case 'listed':
      return { ...counts, phase, total, failed_in: null, reason: null };
  }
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
    project_page_files: oneOfEachKind(list(fields.project_page_files).map(parseProjectPageFile)),
    run: fields.run === null ? null : parseRun(fields.run),
  };
}

/* The files a listing skipped, each with its reason. An entry whose reason
   this build doesn't name, from a newer sidecar, is dropped rather than
   failing the answer; `unlisted_files` still counts it. */
function skippedFileList(value: unknown): readonly SkippedFile[] {
  return list(value).flatMap((entry) => {
    const fields = record(entry);
    const path = text(fields.path);
    const reason = text(fields.reason);
    return isOneOf(LIBRARY_SKIP_REASONS, reason) ? [{ path, reason }] : [];
  });
}

/* A Look's skipped files. A sidecar older than the list leaves it out, read
   as empty. */
function skippedFiles(value: unknown): readonly SkippedFile[] {
  return value === undefined ? [] : skippedFileList(value);
}

export function parseLibraryFolderListing(body: unknown): ProjectLibraryFolderListing {
  const fields = record(body);
  return {
    ...parseLibraryFolder(body),
    listed: count(fields.listed),
    unlisted_files: optionalCount(fields.unlisted_files),
    unread_folders: optionalCount(fields.unread_folders),
    skipped_files: skippedFiles(fields.skipped_files),
  };
}

/* Why a read, a Save or a Look failed, for the row's one line. `refused` is a
   409 the contract names. `gone` is the routes' own 404 for a project that no
   longer exists, whose detail is "not_found". The sidecar answers the same
   404 to a Look on a folder another owner saved, which a desktop store never
   holds: desktop main opens one account's store for each sidecar
   (accountDataHome in src/main/account-data.ts) and names that account as
   the owner (factoryOwnerUserId in src/main/server-process.ts). `access` is
   a 401 or 403, which a window that isn't the signed-in Cowork window gets.
   `failed` is everything else: another status, another 404 (such as a
   sidecar without the routes), a body the contract doesn't name, a network
   failure. */
export type LibraryFolderFailure =
  | { readonly kind: 'refused'; readonly refusal: LibraryFolderRefused }
  | { readonly kind: 'gone' }
  | { readonly kind: 'access' }
  | { readonly kind: 'failed' };

/* A failed call, with the failure the row shows. */
export class LibraryFolderError extends Error {
  constructor(readonly failure: LibraryFolderFailure) {
    super(failure.kind);
  }
}

/* An overlap refusal's extras. A kind the contract doesn't give that code,
   or a project of its own with an extra folder, which the sidecar saves,
   throws MalformedBody. */
function parseClash(error: 'library_folder_project_folder' | 'library_folder_in_use', fields: Record<string, unknown>): LibraryFolderRefused {
  const clash = { project_name: text(fields.project_name), folder: text(fields.folder) };
  const folderKind = oneOf(LIBRARY_FOLDER_CLASH_KINDS, fields.folder_kind);
  const thisProject = flag(fields.this_project);
  if (error === 'library_folder_in_use') {
    if (folderKind !== 'library' || thisProject) throw new MalformedBody();
    return { error, ...clash, folder_kind: folderKind, this_project: thisProject };
  }
  if (folderKind === 'library') throw new MalformedBody();
  if (!thisProject) return { error, ...clash, folder_kind: folderKind, this_project: thisProject };
  if (folderKind === 'location' || folderKind === 'extra') throw new MalformedBody();
  return { error, ...clash, folder_kind: folderKind, this_project: thisProject };
}

/* A 409's detail, with the extras its code needs. A code the contract doesn't
   name, or a missing extra, throws MalformedBody. */
export function parseRefusal(detail: unknown): LibraryFolderRefused {
  const fields = record(detail);
  const error = oneOf(LIBRARY_FOLDER_REFUSALS, fields.error);
  switch (error) {
    case 'library_folder_project_folder':
    case 'library_folder_in_use':
      return parseClash(error, fields);
    case 'library_folder_too_large':
    case 'library_folder_too_many_entries':
      return { error, limit: count(fields.limit) };
    case 'library_folder_file_exists':
    case 'library_folder_page_file_unkept':
    case 'library_folder_image_exists':
    case 'library_folder_project_pages_changed':
      return { error, path: text(fields.path) };
    default:
      return { error };
  }
}

async function failureOf(response: Response): Promise<LibraryFolderFailure> {
  if (response.status === 401 || response.status === 403) return { kind: 'access' };
  if (response.status !== 404 && response.status !== 409) return { kind: 'failed' };
  try {
    const { detail } = record(await response.json());
    if (response.status === 404) return detail === 'not_found' ? { kind: 'gone' } : { kind: 'failed' };
    return { kind: 'refused', refusal: parseRefusal(detail) };
  } catch {
    return { kind: 'failed' };
  }
}

/* One call to a Library folder route, the contract's path with the project's
   id in it, and its answer read with `parse`. Every failure throws a
   LibraryFolderError, except a call its own signal aborted, which throws as
   fetch does. */
async function call<T>({ route, projectId, init, parse }: {
  route: string;
  projectId: string;
  init: RequestInit;
  parse: (body: unknown) => T;
}): Promise<T> {
  const url = factoryRouteUrl(route.replace('{project_id}', encodeURIComponent(projectId))).href;
  let response: Response;
  try {
    response = await authFetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new LibraryFolderError({ kind: 'failed' });
  }
  if (!response.ok) throw new LibraryFolderError(await failureOf(response));
  try {
    return parse(await response.json());
  } catch {
    throw new LibraryFolderError({ kind: 'failed' });
  }
}

export function readLibraryFolder({ projectId, signal }: { projectId: string; signal: AbortSignal }): Promise<ProjectLibraryFolder> {
  return call({ route: FACTORY_PROJECT_LIBRARY_FOLDER_PATH, projectId, init: { method: 'GET', signal }, parse: parseLibraryFolder });
}

/* What a Save of the folder would offer to make the project's own pages. It
   writes nothing, and refuses as the Save does before its write. */
export function planLibraryFolder({ projectId, folder }: { projectId: string; folder: string }): Promise<ProjectLibraryFolderPlan> {
  const plan: ProjectLibraryFolderPlanRequest = { folder };
  return call({
    route: FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, projectId,
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(plan) },
    parse: parseLibraryFolderPlan,
  });
}

/* Saves the folder, copies the project's earlier pages into it and makes
   each handed-over file the project's page of its kind. It answers once the
   folder is saved, with the run that lists the rest, which the GET then
   reports. While another run goes, it saves nothing and answers that run. */
export function saveLibraryFolder({ projectId, folder, handOver }: {
  projectId: string;
  folder: string;
  handOver: readonly ProjectPageHandOver[];
}): Promise<ProjectLibraryFolder> {
  const save: ProjectLibraryFolderSave = { folder, hand_over: handOver };
  return call({
    route: FACTORY_PROJECT_LIBRARY_FOLDER_PATH, projectId,
    init: { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(save) },
    parse: parseLibraryFolder,
  });
}

/* Look for new files: lists the saved folder again, and answers once the
   listing ends. While another run goes, it lists nothing and answers that
   run. */
export function lookForNewFiles({ projectId }: { projectId: string }): Promise<ProjectLibraryFolderListing> {
  return call({
    route: FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, projectId, init: { method: 'POST' }, parse: parseLibraryFolderListing,
  });
}

export function libraryFolderFailure(error: unknown): LibraryFolderFailure {
  return error instanceof LibraryFolderError ? error.failure : { kind: 'failed' };
}

/* LIBRARY_PAGE_ID_PATTERN without its ^ and $, to find each page id that
   Cowork put in a file name. */
const PAGE_ID_IN_PATH = new RegExp(LIBRARY_PAGE_ID_PATTERN.source.replace(/^\^|\$$/g, ''), 'g');

/* A relative path as the refusal line names it, with each page id cut to
   `pg_…`. */
export function shortPagePath(path: string): string {
  return path.replace(PAGE_ID_IN_PATH, 'pg_…');
}

/* An overlap refusal's line, which names the folder the pick overlaps, whose
   folder it is, and what the person can change to save a folder. */
function clashText({ t, refusal }: { t: Translate; refusal: LibraryFolderClashRefused }): string {
  const vars = { folder: displayFolder(refusal.folder, host.homeDir), project: refusal.project_name };
  if (refusal.error === 'library_folder_in_use') return t('projectSettings.libraryFolder.refusals.inUse', vars);
  if (refusal.this_project) {
    switch (refusal.folder_kind) {
      case 'listed': return t('projectSettings.libraryFolder.refusals.clash.thisListed', vars);
      case 'repository': return t('projectSettings.libraryFolder.refusals.clash.thisRepository', vars);
    }
  }
  switch (refusal.folder_kind) {
    case 'location': return t('projectSettings.libraryFolder.refusals.clash.otherLocation', vars);
    case 'listed': return t('projectSettings.libraryFolder.refusals.clash.otherListed', vars);
    case 'repository': return t('projectSettings.libraryFolder.refusals.clash.otherRepository', vars);
    case 'extra': return t('projectSettings.libraryFolder.refusals.clash.otherExtra', vars);
  }
}

/* A refused Save's line under the Library folder row. The contract's test
   reads each overlap refusal the sidecar sends through it. */
export function refusalText({ t, refusal }: { t: Translate; refusal: LibraryFolderRefused }): string {
  switch (refusal.error) {
    case 'library_folder_not_found': return t('projectSettings.libraryFolder.refusals.notFound');
    case 'library_folder_link': return t('projectSettings.libraryFolder.refusals.link');
    case 'library_folder_data_folder': return t('projectSettings.libraryFolder.refusals.dataFolder');
    case 'library_folder_worktrees_folder': return t('projectSettings.libraryFolder.refusals.worktreesFolder');
    case 'library_folder_memory_folder': return t('projectSettings.libraryFolder.refusals.memoryFolder');
    case 'library_folder_agent_config': return t('projectSettings.libraryFolder.refusals.agentConfig');
    case 'library_folder_project_folder':
    case 'library_folder_in_use':
      return clashText({ t, refusal });
    case 'library_folder_too_large': return t('projectSettings.libraryFolder.refusals.tooLarge', { limit: refusal.limit });
    case 'library_folder_file_exists':
      return t('projectSettings.libraryFolder.refusals.fileExists', { path: shortPagePath(refusal.path) });
    case 'library_folder_already_set': return t('projectSettings.libraryFolder.refusals.alreadySet');
    case 'library_folder_unreadable': return t('projectSettings.libraryFolder.refusals.unreadable');
    case 'library_folder_unwritable': return t('projectSettings.libraryFolder.refusals.unwritable');
    case 'library_folder_too_many_entries':
      return t('projectSettings.libraryFolder.refusals.tooManyEntries', { limit: refusal.limit });
    case 'library_folder_page_file_unkept':
      return t('projectSettings.libraryFolder.refusals.pageFileUnkept', { path: shortPagePath(refusal.path) });
    case 'library_folder_images_read_only': return t('projectSettings.libraryFolder.refusals.imagesReadOnly');
    case 'library_folder_images_link': return t('projectSettings.libraryFolder.refusals.imagesLink');
    case 'library_folder_images_not_a_folder': return t('projectSettings.libraryFolder.refusals.imagesNotAFolder');
    case 'library_folder_image_exists':
      return t('projectSettings.libraryFolder.refusals.imageExists', { path: refusal.path });
    case 'library_folder_images_unreadable': return t('projectSettings.libraryFolder.refusals.imagesUnreadable');
    case 'library_folder_project_pages_changed':
      return t('projectSettings.libraryFolder.refusals.projectPagesChanged', { path: refusal.path });
  }
}
