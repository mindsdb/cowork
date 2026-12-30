import { authFetch, BASE } from '../../api';
import { FACTORY_LIBRARY_FOLDER_TREE_PATH, type FlowAgent, type TrayWriterContext } from '../../../../shared/factory-contract';
import type { PageSyncSummary } from '../../../../shared/library-linear';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { pagePathKey, samePagePath, type RelativePageTarget } from './relativePage';

// The six Library tabs group the stored kinds. Some pages belong only to
// their work item or session and are absent from the Library list.
export const libraryKinds = {
  findings: ['findings', 'security', 'architecture'],
  plans: ['plan', 'design'],
  answers: ['answer', 'explainer', 'how_to'],
  projectNotes: ['readme', 'context', 'state', 'log', 'learned', 'bill_of_materials'],
  sources: ['source'],
  images: ['image'],
} as const;

export type LibraryGroup = keyof typeof libraryKinds;
export type PageKind = (typeof libraryKinds)[LibraryGroup][number] | 'user_story' | 'resume';

/* The kinds a listing gives the files it finds in a project's own Library
   folder: a Markdown file's and an image file's. Mirrors LISTED_FILE_KINDS in
   cowork-server's cowork/factory/library_contracts.py. An image's page holds
   no text and stays at `head_version` 0. */
export const LISTED_FILE_KINDS = ['source', 'image'] as const satisfies readonly PageKind[];
export type ListedFileKind = (typeof LISTED_FILE_KINDS)[number];

/* The kinds an agent writes as its analysis, which "Update it with an agent"
   offers. Mirrors ANALYSIS_KINDS in cowork-server's
   cowork/factory/library_contracts.py. */
export const ANALYSIS_KINDS = [
  'findings', 'plan', 'design', 'how_to', 'learned', 'explainer', 'architecture', 'security', 'bill_of_materials',
] as const satisfies readonly PageKind[];

export const groups = Object.keys(libraryKinds) as LibraryGroup[];
export function pageGroup(kind: string): LibraryGroup | undefined {
  return groups.find(group => (libraryKinds[group] as readonly string[]).includes(kind));
}

/* The kinds a person can archive, as the sidecar's `DELETABLE_KINDS`
   lists them (cowork-server, cowork/factory/library_contracts.py). Every
   other kind (a work item's User story, the project's README, Context, State and Log
   pages, and a resume card) stays in the Library. */
export const DELETABLE_KINDS = [...ANALYSIS_KINDS, 'answer', 'source', 'image'] as const satisfies readonly PageKind[];

export function isDeletable(kind: PageKind): boolean {
  return (DELETABLE_KINDS as readonly PageKind[]).includes(kind);
}

/* An agent updates only a page it could have written as its analysis. */
export function canUpdateWithAgent(kind: PageKind): boolean {
  return (ANALYSIS_KINDS as readonly PageKind[]).includes(kind);
}

/* What the page's file held when the sidecar read the page, as its
   `PageDetail.file_state` names it. The body always comes from the head
   version in the database. `missing`: no regular file is at the page's path.
   `unreadable`: the sidecar couldn't read it. `not_text`: it isn't valid
   UTF-8. `too_large`: it is over LIBRARY_MAX_BODY_BYTES. `link`: the path
   contains a symbolic link, which the sidecar refuses to read. */
export const PAGE_FILE_STATES = ['ok', 'missing', 'unreadable', 'not_text', 'too_large', 'link'] as const;
export type PageFileState = (typeof PAGE_FILE_STATES)[number];

/* Who made the page's file, as the sidecar's `PageFileOrigin` names it
   (cowork-server, cowork/factory/models.py). `cowork`: Cowork wrote it.
   `folder` means the file is the person's, whether listing made it a page
   or Save found it at an earlier page's path in the project's own Library
   folder. Only a `folder` page's row shows its path. */
export const PAGE_FILE_ORIGINS = ['cowork', 'folder'] as const;
export type PageFileOrigin = (typeof PAGE_FILE_ORIGINS)[number];

// The fields used here come from the window's Factory Library page routes.
export interface PageSummary {
  page_id: string;
  project_id: string;
  project_name: string | null;
  kind: PageKind;
  title: string;
  path: string;
  writer_name?: string | null;
  writer_session_id: string | null;
  writer_flow_agent: FlowAgent | null;
  /** The work item already owns the Linear document and its sync controls. */
  is_findings_document?: boolean;
  /** The page's Linear sync, or null for a page with none. Absent on a sidecar that predates it. */
  linear_sync?: PageSyncSummary | null;
  work_item_id: string | null;
  work_item_title: string | null;
  /* The page's newest version. A file the Save of a project's own Library
     folder listed holds 0 until Cowork first reads it: the listing reads no
     file's text, and that first read, when a page opens, keeps the file as
     version 1 by an outside writer (the library-unread-text marker). A list
     row may still say 0 after the page's read took version 1, so the page
     takes its version, its first version, its versions and its threads from
     its detail (PageDetail.version), never from a list row. An image holds 0
     for good, in its detail too. */
  head_version: number;
  updated_at: string;
  read_at: string | null;
  remind_later?: PageReminder | null;
  asked: string | null;
  answered_at?: string | null;
  /* When the page was archived; null while the page is listed. The sidecar
     keeps an archived page until the user deletes it. */
  trashed_at: string | null;
  /* No regular file sits at the page's path. Only the list fills it in. */
  file_missing: boolean;
  /* A link can appear or disappear without changing the head version.
     Absent on sidecars that predate the Library watcher. */
  file_link?: boolean;
  /* Absent on a sidecar without the project-library-folder marker, which
     predates a Project's own Library folder and lists only Cowork's pages. */
  file_origin?: PageFileOrigin;
  /* For an archived page in a list read: whether Delete for good leaves a
     file at the page's path. In a project's own Library folder, Delete
     keeps the person's files and those whose file or folder can't be read.
     It also keeps a file matching no session or window save, including one
     matching only an outside edit or automatic log entry. The dialog says
     which, and the delete sends it back as `keep_file` (ArchivedPageDelete).
     A page the window hasn't read archived yet doesn't have it. */
  delete_keeps_file?: boolean;
}

/* How the Library names one page's work item, on the page's row and on the
   page itself: its title, or its short ID when the page carries no title for
   it. Empty for a page with no work item. */
export function pageWorkItemLabel(page: Pick<PageSummary, 'work_item_id' | 'work_item_title'>): string {
  if (page.work_item_title) return page.work_item_title;
  return page.work_item_id ? shortWorkItemId(page.work_item_id) : '';
}

/* The labels a list of work item options shows, by ID, from each work item's
   title by ID (empty or null for none): the title alone, or the short ID
   alone for a work item with no title. A title that two or more of the work
   items share takes " · " and the short ID after it on each of them, so each
   option still says which work item it picks: "Fix login · 3f9a1c2e". */
export function workItemOptionLabels(titles: ReadonlyMap<string, string | null>): Map<string, string> {
  const shared = sharedTitles(titles.values());
  const labels = new Map<string, string>();
  for (const [id, title] of titles) {
    if (!title) labels.set(id, shortWorkItemId(id));
    else if (shared.has(title)) labels.set(id, title + ' · ' + shortWorkItemId(id));
    else labels.set(id, title);
  }
  return labels;
}

/* The titles that two or more of a list of work item options share, which a
   filter or picker names with the short ID after them. Empty and null titles
   are no title. */
export function sharedTitles(titles: Iterable<string | null>): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const title of titles) {
    if (!title) continue;
    if (seen.has(title)) shared.add(title);
    seen.add(title);
  }
  return shared;
}

export interface PageDetail extends PageSummary {
  writer_context?: TrayWriterContext | null;
  // Absent on older sidecars. Only a recorded attachment can create a file card.
  attachment?: { name: string } | null;
  version: number;
  body_markdown: string;
  file_state: PageFileState;
  // A regular image's file stamp, opaque to the viewer. Older sidecars supply only the date.
  image_revision?: string;
  watcher_stopped?: WatcherStopped | null;
}

/* The file whose card the page's text shows for a link to it, by the name the
   card reads as. Only a source page has one. */
export function attachmentNameOf(page: Pick<PageDetail, 'kind' | 'attachment'>): string | undefined {
  return page.kind === 'source' ? page.attachment?.name : undefined;
}

/* Who saved a page version, as the sidecar's `PageActor.kind` names it
   (cowork-server, cowork/factory/library_contracts.py). `auto` saves each
   line of a work item's Auto decision log, a page with no writer. */
export const PAGE_ACTOR_KINDS = ['session', 'user', 'external', 'auto'] as const;
export type PageActorKind = (typeof PAGE_ACTOR_KINDS)[number];

/* Who saved a page version, as the sidecar's `PageActor` sends it. For an
   `external` version, `id` names the suspected writer when there is one. */
export interface PageActor {
  kind: PageActorKind;
  id: string | null;
  /** The provider whose text the sidecar imported for this version. */
  provider?: 'linear' | null;
  /* The suspected session's display name at capture, when known. */
  name?: string | null;
}

/* The version a `report.written` event names, and the version it raced: the
   head its save replaced when the writer's `base_version` was older, and the
   kind of actor that saved that head (`external` for an edit made outside
   Cowork). The sidecar's `ReportWrittenData` (cowork-server,
   cowork/factory/events.py) sends `page_id`, `version`, `concurrent_with`,
   `concurrent_actor` and `actor_name` under these names. */
export interface WrittenVersion {
  version: number;
  concurrent_with: number | null;
  concurrent_actor: PageActorKind | null;
  /* The agent that saved this version when it isn't the page's writer, an
     agent started to update the page; null for the writer's own saves. */
  actor_name: string | null;
}

/* One stored version of a page, without its body, as the sidecar's
   `PageVersion` sends it (cowork-server, cowork/factory/library_contracts.py).
   `restored_from` names the version a restore copied; `summary` is the
   one-line summary the saving session gave, if any. */
export interface PageVersion {
  page_id: string;
  version: number;
  sha256: string;
  base_version: number | null;
  actor: PageActor;
  /* The agent that saved a `session` version. The sidecar leaves the key out
     when it has no name for the version's actor. */
  actor_name?: string;
  /* The flow agent of that agent's launch, such as `start_work`, which names
     the version by the agent's label. Left out where `actor_name` is. */
  actor_flow_agent?: FlowAgent;
  summary: string | null;
  restored_from: number | null;
  created_at: string;
}

export interface PageVersionDetail extends PageVersion {
  body_markdown: string;
}

/* The version list route's answer, as the sidecar's `PageVersionList` sends it
   (cowork-server, cowork/factory/library_contracts.py): every version, and
   the runs among them, both newest first. */
export interface PageVersionList {
  versions: PageVersion[];
  runs: PageVersionRun[];
}

/* Versions in a row that the user saved while they typed, which the window
   shows as one entry, as the sidecar's `PageVersionRun` sends them. */
export interface PageVersionRun {
  first_version: number;
  last_version: number;
  /* The version the run's first save started from, which the run's diff
     compares with `last_version`. */
  base_version: number;
}

/* The restore route's request body, the sidecar's `PageRestore`: the head the
   window showed, and the restore's own id. A restore sent again with its id
   answers the version the first one made, so a restore with no answer can be
   sent again without saving twice. */
export interface PageRestore {
  base_version: number;
  restore_id: string;
}

/* What a restore saved: the new head and, when the head moved after the
   window read it, the head the restore landed on. */
export interface PageWriteResult {
  page_id: string;
  version: number;
  concurrent_with: number | null;
}

export interface PageReminder {
  until: string;
}

export type PageAction = 'mark_read' | 'remind' | 'remind_now' | 'trash';
export interface PageActionTarget {
  page_id: string;
  head_version: number;
}
export interface PageActionRequest {
  request_id: string;
  project_id: string;
  action: PageAction;
  pages: PageActionTarget[];
  until?: string;
}
export interface PageActionResult {
  action_id: string;
  changed_page_ids: string[];
}

async function postAction(path: string, body: object, signal: AbortSignal): Promise<PageActionResult> {
  const response = await authFetch(BASE + '/factory/library/pages/actions' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw await refusal(response, true);
  return response.json();
}

export function applyPageAction(body: PageActionRequest, signal: AbortSignal) {
  return postAction('', body, signal);
}

export function undoPageAction(actionId: string, projectId: string, signal: AbortSignal) {
  return postAction('/' + encodeURIComponent(actionId) + '/undo', { project_id: projectId }, signal);
}

export interface FactoryCursor {
  epoch: number;
  as_of_seq: number;
}

/* A Library request the sidecar refused. `code` is the `detail.error` of a
   page write route's 409 body, or a page action's 409 or 422 string
   `detail`, the reason the route gives, and null otherwise. `reason` is the
   word a 403, 409, 413, 422, 503 or 507 body gives for the refusal: a string
   `detail`, such as the window proof's `window_proof_required`, or
   `detail.error`, such as a save's `too_large`. It is null for any other
   status, and for a body that names neither. */
export class LibraryHttpError extends Error {
  constructor(readonly status: number, readonly code: string | null = null, readonly reason: string | null = null) {
    super(`Library request returned HTTP ${status}`);
  }
}

/* The `detail` of a refused request's JSON body, or null when it has none. */
export async function refusalDetail(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail ?? null : null;
}

/* The statuses whose body names the refusal's reason. */
const REASON_STATUSES: ReadonlySet<number> = new Set([403, 409, 413, 422, 503, 507]);

/* The refusal a failed Library request answered. Delete, Restore file, the
   version restore and the save answer 409 with `{"detail": {"error": "<code>"}}`,
   and the error carries that code. A page action's 409 or 422 may name its
   code as a string `detail`, such as `reminder_in_past`. The intake routes'
   409s carry a plain string `detail`, which `createRefusal` in sourcePages.ts
   reads. */
async function refusal(response: Response, pageAction = false): Promise<LibraryHttpError> {
  if (!REASON_STATUSES.has(response.status)) return new LibraryHttpError(response.status);
  const detail = await refusalDetail(response);
  const error = typeof detail === 'object' && detail !== null && 'error' in detail ? detail.error : null;
  const reason = typeof detail === 'string' ? detail : typeof error === 'string' ? error : null;
  const coded = response.status === 409 || (pageAction && response.status === 422);
  const code = !coded ? null
    : pageAction && typeof detail === 'string' ? detail
    : typeof error === 'string' ? error : null;
  return new LibraryHttpError(response.status, code, reason);
}

async function read(path: string, signal: AbortSignal): Promise<Response> {
  return authFetch(BASE + path, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
}

export async function readCursor(signal: AbortSignal): Promise<FactoryCursor> {
  const response = await read('/factory/state', signal);
  if (!response.ok) throw await refusal(response);
  const { epoch, as_of_seq }: FactoryCursor = await response.json();
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(as_of_seq)) {
    throw new Error('Invalid Factory cursor');
  }
  return { epoch, as_of_seq };
}

/* PageList.watcher_stopped names the project's stopped folder with the
   most direct entries. PageDetail.watcher_stopped names only the page's own
   folder, and only if its watch stopped. Older sidecars omit the field.
   The sidecar stops watching each folder that holds more than
   LIBRARY_WATCH_ENTRY_LIMIT direct entries. */
export interface WatcherStopped {
  entries: number;
  /* The stopped folder's path relative to the project's Library folder,
     `/`-separated, or "." for the Library folder itself (cowork-server's
     WatchedFolder.relative, cowork/factory/library.py). */
  largest_folder: string;
}

export interface PageList {
  pages: PageSummary[];
  watcher_stopped?: WatcherStopped | null;
}

/* A folder inside a level of the project's own Library folder, as the
   Library list's folder group shows it folded (cowork-server's FolderNode,
   cowork/factory/library_contracts.py): its name as the disk spells it, its
   path from the Library folder's root, how many of the group's notes it
   holds at any depth, how many of those are unread, and how many images it
   holds at any depth. */
export interface FolderNode {
  name: string;
  path: string;
  total: number;
  unread: number;
  images: number;
}

/* One level of the project's own Library folder (cowork-server's
   FolderLevel). The folder group holds the folder's listed Sources, its
   notes, and its images that belong to no work item and wait for no reminder
   (isFolderTreePage). `total` and `unread` count the level's notes at any
   depth, and `images` its images, whichever kind the read asked for.
   `folders` holds by name its folders with a page of the asked kind at any
   depth, and `pages` a part of its own files of that kind, unread first and
   then the newest change first; `next` reads the part after it, of the same
   kind, and is null after the last part. `folder_name` names the Library
   folder, and is null for a project whose pages live in Cowork's data folder.
   `away` says the folder isn't there, so each of its pages counts as missing. */
export interface FolderLevel {
  dir: string;
  folder_name: string | null;
  total: number;
  unread: number;
  images: number;
  away: boolean;
  folders: FolderNode[];
  pages: PageSummary[];
  next: string | null;
}

function isListedFileKind(kind: PageKind): kind is ListedFileKind {
  return (LISTED_FILE_KINDS as readonly PageKind[]).includes(kind);
}

/* Whether the Library list shows the page in the folder group, not in the
   main list: a listed Source or image that the listing found in the project's
   own Library folder, with no work item and no reminder. It mirrors the rule
   cowork-server's list leaves out under `folder_tree=true`
   (folder_tree_page in cowork/factory/library_listing.py). An archived or a
   reminded one shows in Archived or Reminders, as any page does. */
export function isFolderTreePage(page: Pick<PageSummary, 'kind' | 'file_origin' | 'work_item_id' | 'remind_later' | 'trashed_at'>): boolean {
  return isListedFileKind(page.kind) && page.file_origin === 'folder' && !page.work_item_id && !page.remind_later && !page.trashed_at;
}

/* The folder of the Library folder that holds a page at `path`: '' for a file
   at the folder's root. */
export function folderOfPath(path: string): string {
  const end = path.lastIndexOf('/');
  return end < 0 ? '' : path.slice(0, end);
}

/* One level of the project's own Library folder: `dir` is '' for its root.
   `kind` picks the files and the folders it answers, and changes no count.
   `limit` caps the level's own files in the answer, and `after` reads the
   part after the one of the same kind whose `next` it is. */
export async function readFolderLevel(
  projectId: string, dir: string, kind: ListedFileKind, part: { limit?: number; after?: string | null }, signal: AbortSignal,
): Promise<FolderLevel> {
  const params = new URLSearchParams({ project_id: projectId, dir, kind });
  if (part.limit !== undefined) params.set('limit', String(part.limit));
  if (part.after) params.set('after', part.after);
  const response = await read(FACTORY_LIBRARY_FOLDER_TREE_PATH.replace(/^\/api\/v1/, '') + '?' + params, signal);
  if (!response.ok) throw await refusal(response);
  const level = await response.json() as FolderLevel;
  return { ...level, pages: level.pages.filter(page => page.project_id === projectId && page.kind === kind) };
}

async function readPageList(projectId: string, params: URLSearchParams, signal: AbortSignal): Promise<PageList> {
  const response = await read('/factory/library/pages?' + params, signal);
  if (!response.ok) throw await refusal(response);
  const { pages, watcher_stopped } = await response.json() as PageList;
  return { pages: pages.filter(page => page.project_id === projectId && pageGroup(page.kind)), watcher_stopped };
}

/* One work item's listed pages, as a work item's page nests them under
   their writers. The list leaves the work item's User story out, because
   a note page belongs to no Library group (pageGroup). */
export async function listWorkItemPages(projectId: string, workItemId: string, signal: AbortSignal): Promise<PageSummary[]> {
  const params = new URLSearchParams({ project_id: projectId, work_item_id: workItemId });
  return (await readPageList(projectId, params, signal)).pages.filter(page => page.work_item_id === workItemId);
}

/* The id of the page `pages` holds at `path`, as for a file the listing
   found in the project's own Library folder. The sidecar keys that folder's
   pages by how its volume compares names, so on a volume that tells case
   apart, `Both.md` and `both.md` are two pages. A page at exactly that path
   comes first, then the one page whose path shares the path's folded key
   (pagePathKey), as a link spelled in another case or Unicode normalization
   names on a volume that folds them. Null when `pages` holds no page there,
   or two pages that match only by the folded key, such as `Both.md` and
   `both.md` for a link to `BOTH.md`, since the link can't say which one it
   means. */
function pageIdAt(pages: readonly PageSummary[], path: string): string | null {
  const exact = pages.find(page => page.path === path);
  if (exact) return exact.page_id;
  const key = pagePathKey(path);
  const matches = pages.filter(page => pagePathKey(page.path) === key);
  return matches.length === 1 ? matches[0].page_id : null;
}

/* The project's listed and reminded pages at `path`, as the folder's volume
   compares names. The sidecar answers from its list and opens no page's file. */
async function readPagesAt(projectId: string, path: string, signal: AbortSignal): Promise<PageSummary[]> {
  return (await readPageList(projectId, new URLSearchParams({ project_id: projectId, include_reminded: 'true', path }), signal)).pages;
}

/* The page as its project lists it now, or null once the list holds it no more. */
export async function readListedPage(page: PageSummary, signal: AbortSignal): Promise<PageSummary | null> {
  return (await readPagesAt(page.project_id, page.path, signal)).find(row => row.page_id === page.page_id) ?? null;
}

/* The project's page a relative link names, read. The page whose id the
   file's name carries comes first when it sits at exactly the link's path.
   Otherwise only an exact path in `listed` can answer the link. Its rows
   can include a reminded file and omit its sibling in another case, so
   the sidecar resolves other spellings on the folder's volume. Reminded pages
   count, since a link still opens one. The page the id names opens last,
   when the list holds no page there and its path shares the link's folded
   key. The sidecar takes an id from a file's name only at a path Cowork
   wrote (cowork-server's created_page_id, cowork/factory/library_contracts.py),
   so it lists a user's move or copy of Cowork's file as a page of its own
   under a new id. On a volume that tells case apart, a copy at `Findings/`
   beside Cowork's `findings/` is the page a link to `Findings/` opens. Null
   when no page of the project is at that path. */
export async function readRelativeLinkPage(
  projectId: string, target: RelativePageTarget, signal: AbortSignal, listed?: readonly PageSummary[],
): Promise<PageDetail | null> {
  const named = target.id ? await readPage(target.id, signal, projectId) : null;
  if (named?.path === target.path) return named;
  /* A refused first read names the page the link found, so the caller can
     open that page in a tab that says why (RefusedLinkPage). */
  async function readListed(id: string): Promise<PageDetail | null> {
    if (id === named?.page_id) return named;
    try {
      return await readPage(id, signal, projectId);
    } catch (error) {
      throw firstReadRefusal(error) ? new RefusedLinkPage(id, error) : error;
    }
  }
  const exact = listed?.find(row => row.path === target.path);
  if (exact) {
    const page = await readListed(exact.page_id);
    if (page?.path === target.path) return page;
  }
  const id = pageIdAt(await readPagesAt(projectId, target.path, signal), target.path);
  const page = id ? await readListed(id) : null;
  if (page && samePagePath(page.path, target.path)) return page;
  return named && samePagePath(named.path, target.path) ? named : null;
}

/* The project's listed pages and its archived pages, in one read, without
   the folder group's pages (isFolderTreePage), which readFolderLevel reads a
   folder at a time. Only the Library list asks for the archived pages. */
export async function listPagesWithTrash(projectId: string, signal: AbortSignal): Promise<PageList> {
  return readPageList(projectId, new URLSearchParams({
    project_id: projectId, include_trashed: 'true', include_reminded: 'true', folder_tree: 'true',
  }), signal);
}

/* Reads the page and its head version's text, or null for a page the
   sidecar doesn't hold. The first read of a page with no version yet takes
   its version 1 from the file, or throws the file's refusal when Cowork
   can't keep the file (refusedFileState). */
export async function readPage(pageId: string, signal: AbortSignal, projectId?: string): Promise<PageDetail | null> {
  const response = await read('/factory/library/pages/' + encodeURIComponent(pageId), signal);
  if (response.status === 404) return null;
  if (!response.ok) throw await refusal(response);
  const page: PageDetail = await response.json();
  if (page.writer_context != null && !['same', 'restarted', 'ended', 'unknown'].includes(page.writer_context)) page.writer_context = 'unknown';
  if (page.page_id !== pageId) throw new Error('Library returned a different page');
  return projectId === undefined || page.project_id === projectId ? page : null;
}

export interface LibraryPreferences {
  unread_only: boolean;
  kind_tab: LibraryGroup | 'all';
  work_item_id: string | null;
}

export const defaultPreferences: LibraryPreferences = {
  unread_only: false, kind_tab: 'all', work_item_id: null,
};

export async function libraryPreferences(
  projectId: string, signal: AbortSignal, changes?: Partial<LibraryPreferences>,
): Promise<LibraryPreferences> {
  const params = new URLSearchParams({ project_id: projectId });
  const response = await authFetch(BASE + '/factory/library/preferences?' + params, {
    ...(changes && { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw await refusal(response);
  return response.json();
}

/* The version is the one the window displayed on open. A manual Mark unread
 * applies to the page even if its writer saved again before the request. */
export async function markLibraryPage(pageId: string, version: number | null, signal: AbortSignal): Promise<void> {
  const action = version === null ? 'unread' : 'read';
  const response = await authFetch(BASE + '/factory/library/pages/' + encodeURIComponent(pageId) + '/' + action, {
    method: 'POST',
    ...(version !== null && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw await refusal(response);
}

function pagePath(pageId: string): string {
  return '/factory/library/pages/' + encodeURIComponent(pageId);
}

/* Every version of the page and the runs among them, newest first. The
   sidecar keeps an edit made outside Cowork as its own version before it
   answers. */
export async function readVersionList(pageId: string, signal: AbortSignal): Promise<PageVersionList> {
  const response = await read(pagePath(pageId) + '/versions', signal);
  if (!response.ok) throw await refusal(response);
  const list: PageVersionList = await response.json();
  return { ...list, versions: list.versions.filter(version => version.page_id === pageId) };
}

/* Every version of the page, newest first, for a reader that needs no runs. */
export async function listVersions(pageId: string, signal: AbortSignal): Promise<PageVersion[]> {
  return (await readVersionList(pageId, signal)).versions;
}

export async function readVersion(pageId: string, version: number, signal: AbortSignal): Promise<PageVersionDetail> {
  const response = await read(pagePath(pageId) + '/versions/' + version, signal);
  if (!response.ok) throw await refusal(response);
  const detail: PageVersionDetail = await response.json();
  if (detail.page_id !== pageId || detail.version !== version) throw new Error('Mismatched Library page version');
  return detail;
}

/* Saves `version`'s body as a new version. `baseVersion` is the head the
   window showed; the sidecar never refuses a restore because the head moved.
   `restoreId` names this restore: the caller sends a restore that got no
   answer again with the same id. Leaving the page lets a sent restore
   finish, so only the timeout ends it. */
export async function restoreVersion(
  pageId: string, version: number, baseVersion: number, restoreId: string,
): Promise<PageWriteResult> {
  const restore: PageRestore = { base_version: baseVersion, restore_id: restoreId };
  const response = await authFetch(BASE + pagePath(pageId) + '/versions/' + version + '/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(restore),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw await refusal(response);
  return response.json();
}

/* The save route's request body, the sidecar's `PageSave`: the version the
   draft started from, the draft's exact text with its byte order mark and
   line endings, the save's own id, and an optional one-line summary. A post
   sent again with its id answers the version the first one made, so a post
   with no answer can be sent again without saving twice. */
export interface PageSave {
  base_version: number;
  body_markdown: string;
  save_id: string;
  summary?: string | null;
}

/* Saves the user's draft as a new version. A save whose base isn't the head
   still becomes the head, and `concurrent_with` names the head it raced.
   Leaving the page lets a sent save finish, so only the timeout ends it. The
   error's `reason` names a refusal, such as `too_large` for a 413. */
export async function savePageVersion(pageId: string, save: PageSave): Promise<PageWriteResult> {
  const response = await send('POST', pagePath(pageId) + '/versions', save);
  if (!response.ok) throw await refusal(response);
  const result: PageWriteResult = await response.json();
  if (result.page_id !== pageId || !Number.isSafeInteger(result.version)) throw new Error('Mismatched Library page save');
  return result;
}

/* The file states no version can keep. */
export type UnkeptFileState = Exclude<PageFileState, 'ok' | 'missing'>;

/* The file state each of the sidecar's file refusals names. A version
   restore that the page's file holds back answers 409 with one of these, and
   so does the first read of a page with no version yet (head_version 0),
   whose file Cowork can't keep as its version 1. */
const FILE_REFUSALS = new Map<string, UnkeptFileState>([
  ['page_file_unreadable', 'unreadable'], ['page_file_not_text', 'not_text'], ['page_file_too_large', 'too_large'],
  ['page_file_link', 'link'],
]);

/* The file state a refused version restore or first read names, or null for
   any other failure. */
export function refusedFileState(error: unknown): UnkeptFileState | null {
  if (!(error instanceof LibraryHttpError) || error.status !== 409 || error.code === null) return null;
  return FILE_REFUSALS.get(error.code) ?? null;
}

/* The code of each refusal that the first read of a page with no version yet
   (head_version 0) answers with a status of its own: a file Cowork won't keep
   as version 1 (409), no file there (409 `page_file_missing`), a store
   another process holds (503), and a disk without room (507). Mirrors the
   sidecar's FirstReadRefusal (cowork-server, cowork/factory/contract.py). */
export const FIRST_READ_REFUSALS = [
  'page_file_unreadable', 'page_file_link', 'page_file_too_large', 'page_file_not_text', 'page_file_missing',
  'store_busy', 'disk_full',
] as const;
export type FirstReadRefusal = (typeof FIRST_READ_REFUSALS)[number];

/* The file state a refused first read names: a file state no version can
   keep, or `missing` for 409 `page_file_missing`, when no file is there. A
   read of the same file gets the same refusal. A busy store or a full disk
   names none, since a later read can succeed. */
export type FirstReadFileState = UnkeptFileState | 'missing';

/* A relative link's page whose first read the sidecar refused: the link
   named a path, and this names the page the path led to, with the
   sidecar's refusal as its cause. */
export class RefusedLinkPage extends Error {
  constructor(readonly pageId: string, cause: unknown) {
    super(`The first read of ${pageId} was refused`, { cause });
    this.name = 'RefusedLinkPage';
  }
}

/* The file state the sidecar's refusal of a first read names, or null for
   any other failure. */
export function firstReadRefusal(error: unknown): FirstReadFileState | null {
  if (error instanceof RefusedLinkPage) return firstReadRefusal(error.cause);
  if (error instanceof LibraryHttpError && error.status === 409 && error.code === 'page_file_missing') return 'missing';
  return refusedFileState(error);
}

/* The page a link's refused first read names: the relative link's page
   (RefusedLinkPage), else the page an absolute link names; null when the
   read wasn't refused. */
export function refusedLinkPageId(error: unknown, linkedPageId: string | undefined): string | null {
  if (!firstReadRefusal(error)) return null;
  return error instanceof RefusedLinkPage ? error.pageId : linkedPageId ?? null;
}

/* Why a page's read failed: `notFound` for a page the sidecar doesn't hold,
   `refused` for a first read it refused (firstReadRefusal), and `error` for
   any other failure, which a Retry can fix. */
export type ReadFailure = { kind: 'error' } | { kind: 'notFound' } | { kind: 'refused'; refusal: FirstReadFileState };

/* The failure a page read's thrown error names. */
export function readFailure(error: unknown): ReadFailure {
  const refusal = firstReadRefusal(error);
  return refusal ? { kind: 'refused', refusal } : { kind: 'error' };
}

/* Leaving the Library lets sent writes, a save among them, finish, so only
   the timeout ends them. An account-scoped Undo can also cancel its restore
   when the account or store changes. */
async function send(method: 'DELETE' | 'POST', path: string, body?: object, signal?: AbortSignal): Promise<Response> {
  return authFetch(BASE + path, {
    method, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
}

/* Archives the page. The sidecar refuses a kept kind with 409
   `kind_not_deletable`, which the thrown error's code names, and answers 404
   for a page already archived. */
export async function moveToTrash(pageId: string): Promise<void> {
  const response = await send('DELETE', pagePath(pageId));
  if (!response.ok) throw await refusal(response);
}

/* Moves an archived page back to its list with every version. */
export async function restoreFromTrash(pageId: string, signal?: AbortSignal): Promise<void> {
  const response = await send('POST', pagePath(pageId) + '/restore', undefined, signal);
  if (!response.ok) throw await refusal(response);
}

/* The image types the sidecar stores a pasted image as, the literals of its
   `PastedImage.media_type` (cowork-server, cowork/factory/library_files.py). */
export const PASTED_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type PastedImageMediaType = (typeof PASTED_IMAGE_MEDIA_TYPES)[number];

/* A pasted image as the sidecar stored it, its `PastedImage`: the file's path
   in the project's Library folder, such as `images/<32 hex>.png`, the link a
   page writes to it, relative to the page's own folder, its size in bytes and
   the type its bytes show. */
export interface PastedImage {
  path: string;
  link: string;
  size: number;
  media_type: PastedImageMediaType;
}

/* An image stored where no page exists yet, as the sidecar's `ProjectImage`
   holds it: a pasted image's fields, with `link` as a work item's note page
   under `note/` writes it, `../images/<name>`, and the image file's absolute
   path on this computer, for a surface that hands the image to an agent by
   its path. */
export interface ProjectImage extends PastedImage {
  absolute_path: string;
}

/* What an image upload did: `stored` it, or the sidecar refused it for a
   reason the window names on its own. `too_large`: the image is over
   LIBRARY_MAX_FILE_BYTES (413). `unsupported`: its bytes are no PNG, JPEG,
   GIF or WebP (415). */
export type ImageUpload<Image extends PastedImage> =
  | { ok: true; image: Image }
  | { ok: false; refusal: 'too_large' | 'unsupported' };
export type PageImageUpload = ImageUpload<PastedImage>;
export type ProjectImageUpload = ImageUpload<ProjectImage>;

/* Posts an image as the form field `file` to an images route, and answers
   what it stored, whose `fields` must each be a string that isn't empty.
   Any refusal but the two ImageUpload names throws LibraryHttpError, as the
   Library's other writes do: 404 for a page or project gone, 403
   `window_proof_required`, 409 with the code `images_folder_link`,
   `images_folder_read_only`, `images_folder_not_a_folder` or
   `images_folder_missing`, the last while the project's own Library folder,
   which holds its images, isn't there, and 507 `disk_full`. A 404's string
   `detail` is the error's reason: the sidecar's own is `not_found`, and a
   sidecar older than the route answers the router's `Not Found`. A 10 MiB
   body takes longer to send than a save, so the upload waits 30 seconds. */
async function postImage<Image extends PastedImage>(
  path: string, file: Blob, fields: readonly (keyof Image & string)[],
): Promise<ImageUpload<Image>> {
  const form = new FormData();
  form.append('file', file);
  const response = await authFetch(BASE + path, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  if (response.status === 413) return { ok: false, refusal: 'too_large' };
  if (response.status === 415) return { ok: false, refusal: 'unsupported' };
  if (response.status === 404) {
    const detail = await refusalDetail(response);
    throw new LibraryHttpError(404, null, typeof detail === 'string' ? detail : null);
  }
  if (!response.ok) throw await refusal(response);
  const image: Image = await response.json();
  for (const field of fields) {
    if (typeof image[field] !== 'string' || image[field] === '') throw new Error(`Library returned no image ${field}`);
  }
  return { ok: true, image };
}

/* Stores an image the user pasted or dropped into the page under `images/`
   in the page's project Library folder, as postImage() says. The sidecar
   names the file and never reads the upload's own name. Its 404 is a page
   gone or in the Trash. */
export function uploadPageImage(pageId: string, file: Blob): Promise<PageImageUpload> {
  return postImage<PastedImage>(pagePath(pageId) + '/images', file, ['link']);
}

/* Stores an image under `images/` in the project's Library folder, for a
   surface with no page yet, such as the Start box or an agent's terminal, as
   postImage() says. Its 404 is a project the sidecar doesn't hold. */
export function uploadProjectImage(projectId: string, file: Blob): Promise<ProjectImageUpload> {
  return postImage<ProjectImage>(
    '/factory/library/projects/' + encodeURIComponent(projectId) + '/images', file, ['link', 'absolute_path'],
  );
}

/* Delete for good's body, the sidecar's `ArchivedPageDelete`: what the
   Delete dialog said about the page's file, true when it said the file stays
   (PageSummary.delete_keeps_file). */
export interface ArchivedPageDelete {
  keep_file: boolean;
}

/* Deletes an archived page for good: the page and every version, and its
   file unless the request keeps it. The sidecar answers 204 once it is gone
   and 404 for a page it doesn't hold. It answers 409 `not_archived` for a
   page that is listed, 409 `page_file_unwritable` when it can't remove or
   settle the page's file, and 409 `page_file_kept` when the request doesn't
   keep a file the delete would keep, as one the person changed after the
   list was read. Each 409 leaves the page archived with every version and
   its file. A desktop launch answers 403 to a request without the window's
   proof. Each refusal throws LibraryHttpError, whose code names a 409's
   reason. */
export async function deleteArchivedPage(pageId: string, request: ArchivedPageDelete, signal?: AbortSignal): Promise<void> {
  const response = await send('POST', pagePath(pageId) + '/delete', request, signal);
  if (!response.ok) throw await refusal(response);
}

/* The Restore file route's request body, the sidecar's `FileRestore`.
   `confirmed` is true only after the user confirmed replacing a file Cowork
   can't keep as a version. */
export interface FileRestore {
  confirmed: boolean;
}

/* What a Restore file request did: `written` put the head version back in
   the page's file, or found it there already. The two others are the
   sidecar's 409s, and neither changed the file. `file_changed`: the file held
   valid text that differs from the head, and the sidecar kept that text as a
   new version. `file_state_changed`: the file now holds something Cowork
   can't keep as a version, and the request wasn't confirmed. */
export type FileRestoreResult = 'written' | 'file_changed' | 'file_state_changed';

/* Writes the head version back to the page's file. Any other refusal throws
   LibraryHttpError. */
export async function restoreFile(pageId: string, restore: FileRestore = { confirmed: false }): Promise<FileRestoreResult> {
  const response = await send('POST', pagePath(pageId) + '/file', restore);
  if (response.ok) return 'written';
  const error = await refusal(response);
  if (error.code === 'file_changed' || error.code === 'file_state_changed') return error.code;
  throw error;
}
