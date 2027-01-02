/*
 * The names desktop main and the sidecar both hold. Each one's comment names
 * where cowork-server mirrors it, and factory-contract.test.ts pins every
 * value. Most are the names both read when a factory data migration fails,
 * or the route desktop main counts redirects through, which
 * cowork/factory/contract.py mirrors under the same names.
 *
 * The sidecar copies the database before it migrates an existing one. When a
 * new build's sidecar then fails its start, desktop main writes that copy back
 * over the database and leaves the restore marker
 * (src/main/factory/restore-guard.ts). The store's next start moves its event
 * stream's epoch when it finds that marker. A start that applies another
 * store's records marker reads the restore's copy and set-aside files, and
 * keeps that marker while desktop main still owes that store the restore. A
 * sidecar that finds data a newer build migrated refuses to start with one
 * refusal line, and desktop main never restores over that data.
 */

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The sidecar writes the backup at `<database path> + FACTORY_BACKUP_SUFFIX`
   (cowork.db.factory-backup beside cowork.db), by VACUUM INTO a `.tmp` file and
   a rename, and only when a migration is pending on an existing database. */
export const FACTORY_BACKUP_SUFFIX = '.factory-backup';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The temp file the sidecar writes the backup to before the rename
   (cowork.db.factory-backup.tmp beside cowork.db). A crash can leave it,
   holding every record, so Delete all removes it with the backup
   (src/main/pending-records-delete.ts). */
export const FACTORY_BACKUP_TEMP_SUFFIX = '.factory-backup.tmp';

/* Mirrored in cowork-server's cowork/factory/search.py. Each hit carries
   the persistent ID used for navigation. */
export const FACTORY_SEARCH_PATH = '/api/v1/search/factory';
export const FACTORY_SEARCH_TYPES = ['work_item', 'agent', 'page', 'message'] as const;

/* Mirrored in cowork-server as FACTORY_STATE_INCLUDES and FactoryStateInclude.
   `GET /api/v1/factory/state` leaves each part out unless the read names it
   in a repeated `include` parameter: each work item's `repositories`, which
   the snapshot then sends as null, and the dropped work items. */
export const FACTORY_STATE_INCLUDES = ['repositories', 'dropped'] as const;
export type FactoryStateInclude = typeof FACTORY_STATE_INCLUDES[number];

/* The state route's query for `parts`, sorted and each once: "" for none. */
export function factoryStateQuery(parts: Iterable<FactoryStateInclude>): string {
  const query = [...new Set(parts)].sort().map(part => 'include=' + part).join('&');
  return query ? '?' + query : '';
}

/* Mirrored in cowork-server's cowork/factory/repository_memory_routes.py.
   Memories reads every repository fact and each saved project lesson here,
   each with its source, and removes one fact or lesson through the second
   route. Both check the signed-in account. */
export const FACTORY_REPOSITORY_MEMORY_PATH = '/api/v1/factory/memory/repositories';
export const FACTORY_REPOSITORY_FACT_REMOVE_PATH = `${FACTORY_REPOSITORY_MEMORY_PATH}/remove` as const;

/* Mirrored in cowork-server's cowork/factory/start_routes.py. The detail of
   the 401 a Factory route answers when no signed-in account owns the window,
   such as the repository facts read while nobody is signed in. */
export const FACTORY_SIGNED_IN_ACCOUNT_REQUIRED = 'signed_in_account_required';

/* Mirrored in cowork-server's cowork/factory/contract.py. The detail of the
   401 a route of FACTORY_SIGNED_IN_ROUTES answers when a signed-in account
   owns the window but the request lacks FACTORY_SIGNED_IN_HEADER
   (src/shared/server-launch.ts), which desktop main's token listener adds
   (src/main/server-token-listener.ts). */
export const FACTORY_ASSERTION_REQUIRED = 'factory_assertion_required';

/* Mirrored as FactorySignedInRoute in cowork-server's
   cowork/factory/contract.py: one route that needs FACTORY_SIGNED_IN_HEADER on
   the window's request, by its method and its full path template. Each
   `{name}` in the template stands for one path segment. */
export interface FactorySignedInRoute {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  /* Desktop's own field, not the sidecar's: desktop main alone sends this
     route and adds the header where it sends it, so the main window's request
     on it never gets the header from the token listener. The sidecar takes
     the launch's app secret on most of these, and the paired test in
     factory-contract.test.ts checks which. */
  readonly mainOnly?: true;
}

/** The Library window and desktop main share the page-upload routes in cowork/factory/library_linear_routes.py. */
export const LIBRARY_LINEAR_PATH = '/api/v1/factory/library/pages/{page_id}/linear-sync';
export const LIBRARY_LINEAR_ROUTES = [
  { method: 'GET', path: LIBRARY_LINEAR_PATH },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/confirm' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/preview' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/resolve' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/retry' },
  { method: 'POST', path: LIBRARY_LINEAR_PATH + '/stop' },
  { method: 'GET', path: LIBRARY_LINEAR_PATH + '/targets' },
] as const;

/* Mirrored as FACTORY_SIGNED_IN_ROUTES in cowork-server's
   cowork/factory/contract.py, sorted by path and then method, and checked
   against it in factory-contract.test.ts. A route is here when it takes its
   owner from start_owner (cowork/factory/start_routes.py), which answers 401
   FACTORY_ASSERTION_REQUIRED without FACTORY_SIGNED_IN_HEADER, or when it reads
   the header itself, as the Library's routes and the work item, connections
   and extra folders writes do; those answer 401
   FACTORY_SIGNED_IN_ACCOUNT_REQUIRED without it. Desktop main's token listener
   adds the header to the main window's requests on these routes
   (src/main/server-token-listener.ts), except on the routes marked mainOnly:
   desktop main's own requests, such as Delete all's DELETE of the records, an
   agent's resume and a tray send, add it where they are sent. */
export const FACTORY_SIGNED_IN_ROUTES: readonly FactorySignedInRoute[] = [
  { method: 'POST', path: '/api/v1/coding/sessions/{session_id}/queue' },
  { method: 'POST', path: '/api/v1/coding/sessions/{session_id}/steer' },
  { method: 'POST', path: '/api/v1/coding/sessions/{session_id}/turns' },
  { method: 'POST', path: '/api/v1/factory/asks/{ask_id}/answer' },
  { method: 'GET', path: '/api/v1/factory/asks/{ask_id}/hunks' },
  { method: 'GET', path: '/api/v1/factory/asks/{ask_id}/memory-change/diff' },
  { method: 'POST', path: '/api/v1/factory/asks/{ask_id}/more-time' },
  { method: 'GET', path: '/api/v1/factory/asks/{ask_id}/rules/{index}/source' },
  { method: 'POST', path: '/api/v1/factory/asks/{ask_id}/undo' },
  { method: 'POST', path: '/api/v1/factory/coordinator' },
  { method: 'POST', path: '/api/v1/factory/coordinator/lifecycle', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/coordinator/replacements/hold', mainOnly: true },
  { method: 'DELETE', path: '/api/v1/factory/default-picks/{harness}' },
  { method: 'PUT', path: '/api/v1/factory/default-picks/{harness}' },
  { method: 'PUT', path: '/api/v1/factory/inbox/in-view' },
  { method: 'DELETE', path: '/api/v1/factory/kind-of-work/{work_kind}' },
  { method: 'PUT', path: '/api/v1/factory/kind-of-work/{work_kind}' },
  { method: 'POST', path: '/api/v1/factory/kind-of-work/{work_kind}/reset' },
  { method: 'POST', path: '/api/v1/factory/kind-stages/{work_kind}/reset' },
  { method: 'POST', path: '/api/v1/factory/library/pages' },
  { method: 'POST', path: '/api/v1/factory/library/pages/attachment' },
  { method: 'GET', path: '/api/v1/factory/library/pages/attachment/availability' },
  ...LIBRARY_LINEAR_ROUTES,
  { method: 'POST', path: '/api/v1/factory/library/pages/{page_id}/threads' },
  { method: 'PATCH', path: '/api/v1/factory/library/pages/{page_id}/threads/{thread_id}' },
  { method: 'POST', path: '/api/v1/factory/library/tray/notes' },
  { method: 'DELETE', path: '/api/v1/factory/library/tray/notes/{note_id}' },
  { method: 'POST', path: '/api/v1/factory/library/tray/preview' },
  { method: 'POST', path: '/api/v1/factory/library/tray/send', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/coordinator', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/delivery', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/notes', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/release', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/reopen', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/resolve' },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/retry', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/library/tray/sends/{send_id}/take_back' },
  { method: 'DELETE', path: '/api/v1/factory/memory-folder' },
  { method: 'PUT', path: '/api/v1/factory/memory-folder' },
  { method: 'GET', path: '/api/v1/factory/memory/repositories' },
  { method: 'POST', path: '/api/v1/factory/memory/repositories/remove' },
  { method: 'PUT', path: '/api/v1/factory/model-menu' },
  { method: 'PUT', path: '/api/v1/factory/projects/{project_id}/claude-trust' },
  { method: 'PATCH', path: '/api/v1/factory/projects/{project_id}/connections' },
  { method: 'PUT', path: '/api/v1/factory/projects/{project_id}/extra-folders' },
  { method: 'PATCH', path: '/api/v1/factory/projects/{project_id}/library-folder' },
  { method: 'POST', path: '/api/v1/factory/projects/{project_id}/library-folder/listing' },
  { method: 'POST', path: '/api/v1/factory/projects/{project_id}/library-folder/plan' },
  { method: 'PUT', path: '/api/v1/factory/projects/{project_id}/message-sessions' },
  { method: 'POST', path: '/api/v1/factory/projects/{project_id}/repository-import/add' },
  { method: 'POST', path: '/api/v1/factory/projects/{project_id}/repository-import/preview' },
  { method: 'PATCH', path: '/api/v1/factory/projects/{project_id}/shared-context' },
  { method: 'GET', path: '/api/v1/factory/queued-sends', mainOnly: true },
  { method: 'DELETE', path: '/api/v1/factory/records', mainOnly: true },
  { method: 'PUT', path: '/api/v1/factory/send-records/{record_id}', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/send-records/{record_id}/resolve', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/send-records/{record_id}/taken', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/continue' },
  { method: 'PUT', path: '/api/v1/factory/sessions/{session_id}/picks' },
  { method: 'DELETE', path: '/api/v1/factory/sessions/{session_id}/records' },
  { method: 'GET', path: '/api/v1/factory/sessions/{session_id}/resume', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/resume/confirm', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/resume/continuation', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/resume/missing-transcript', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/resume/receipt', mainOnly: true },
  { method: 'GET', path: '/api/v1/factory/sessions/{session_id}/resume/signal', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/sub-session/report' },
  { method: 'GET', path: '/api/v1/factory/sessions/{session_id}/submitted-input' },
  { method: 'POST', path: '/api/v1/factory/sessions/{session_id}/submitted-input' },
  { method: 'DELETE', path: '/api/v1/factory/standards/{kind}' },
  { method: 'PUT', path: '/api/v1/factory/standards/{kind}' },
  { method: 'POST', path: '/api/v1/factory/sub-sessions' },
  { method: 'POST', path: '/api/v1/factory/work-items' },
  { method: 'POST', path: '/api/v1/factory/work-items/bulk' },
  { method: 'POST', path: '/api/v1/factory/work-items/bulk/undo' },
  { method: 'POST', path: '/api/v1/factory/work-items/todos' },
  { method: 'DELETE', path: '/api/v1/factory/work-items/{work_item_id}' },
  { method: 'PATCH', path: '/api/v1/factory/work-items/{work_item_id}' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/branch', mainOnly: true },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/comments' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/done' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/drop' },
  { method: 'GET', path: '/api/v1/factory/work-items/{work_item_id}/findings-sync' },
  { method: 'PUT', path: '/api/v1/factory/work-items/{work_item_id}/findings-sync' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/findings-sync/resolve' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/findings-sync/retry' },
  { method: 'GET', path: '/api/v1/factory/work-items/{work_item_id}/first-start' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/gate' },
  { method: 'GET', path: '/api/v1/factory/work-items/{work_item_id}/launch-opening' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/next-agent' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/read' },
  { method: 'POST', path: '/api/v1/factory/work-items/{work_item_id}/reopen' },
  { method: 'PUT', path: '/api/v1/factory/work-items/{work_item_id}/snooze' },
  { method: 'GET', path: '/api/v1/responses/factory-tray' },
  { method: 'POST', path: '/api/v1/responses/factory-tray' },
  { method: 'GET', path: '/api/v1/search/factory' },
];

interface SearchRecord {
  readonly id: string;
  readonly title: string;
  readonly project_id?: string | null;
  readonly project_name?: string | null;
}

export interface FactoryWorkItemHit extends SearchRecord {
  readonly type: 'work_item';
  readonly item_type: 'work_item' | 'todo';
  readonly state: 'draft' | 'in_progress' | 'done' | 'dropped' | 'combined';
  readonly work_kind: WorkKind | null;
  readonly flow_step: FlowAgent | null;
  readonly agent_step: string | null;
  /** The declared label of `agent_step`. A step Factory names has none. */
  readonly agent_step_label?: string | null;
  readonly needs_you: boolean;
  readonly running: boolean;
  readonly created_at: string;
  readonly updated_at: string;
  readonly snoozed_until: string | null;
}

export interface FactoryAgentHit extends SearchRecord {
  readonly type: 'agent';
  readonly work_item_title: string | null;
  readonly harness: 'claude_code' | 'codex_engine' | 'codex_tab' | 'anton';
  /* Claude Code only: the Claude path of the agent's stored pick, null when
     the pick names none. The parser fills it, so only a hand-built hit leaves it out. */
  readonly launch_mode?: ProposalLaunchMode | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly state: SessionState;
  readonly group: 'needs_you' | 'working' | 'idle' | 'stopped' | 'ended';
}

export interface FactoryPageHit extends SearchRecord {
  readonly type: 'page';
  readonly kind: string;
  /** An image's path relative to its Library folder. Older sidecars omit it. */
  readonly path?: string;
  readonly writer: FlowAgent | null;
  readonly writer_name?: string | null;
  readonly writer_is_user?: boolean;
  readonly work_item_title: string | null;
}

export interface FactoryMessageHit extends SearchRecord {
  readonly type: 'message';
  readonly sender_id: string;
  readonly sender_name: string;
  readonly recipient_name: string | null;
  /* 'claude_session' when recipient_name names a Claude Code session Cowork
     doesn't host, which can hold any name, 'user' included. Null for the user
     and for an agent. */
  readonly recipient_fallback?: 'claude_session' | null;
  readonly work_item_title: string | null;
  readonly created_at: string;
}

export type FactorySearchHit = FactoryWorkItemHit | FactoryAgentHit | FactoryPageHit | FactoryMessageHit;

/* Mirrored in cowork-server's cowork/factory/contract.py. The position
   desktop main has processed on this store's event stream. */
export const FACTORY_NOTIFIER_CURSOR_PATH = '/api/v1/factory/notifier/cursor';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Desktop main writes `<database path> + RESTORE_MARKER_SUFFIX`
   (cowork.db.restored) when it restores the backup, through a temp file and a
   rename, before the restored file takes the database's place. Its content is
   restoreMarkerJson's. The sidecar reads only whether the marker exists: the
   store's next start moves the event stream's epoch and then deletes the
   marker (settle_stream_epoch in cowork-server's cowork/factory/epoch.py).
   Nothing reads its body, and a start that applies another store's records
   marker ignores it, since it stays after a finished or abandoned swap. */
export const RESTORE_MARKER_SUFFIX = '.restored';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Desktop main restores the backup by copying it to `<database path> +
   RESTORE_TEMP_SUFFIX` (cowork.db.factory-restore.tmp) and then renaming that
   copy over the database (src/main/factory/restore-guard.ts). */
export const RESTORE_TEMP_SUFFIX = '.factory-restore.tmp';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Before that rename, desktop main moves each of SQLite's companion files
   aside, to its own name plus this suffix, so cowork.db-wal goes to
   cowork.db-wal.factory-restore-old. A set-aside file means the swap began.
   The next spawn of that store finishes the swap only while the copy and a
   set-aside file are both there. A start that applies another store's
   records marker reads the same two files, and keeps that store's marker
   while they say a restore is still owed (_restore_owed in cowork-server's
   cowork/factory/records_delete.py). */
export const SET_ASIDE_SUFFIX = '.factory-restore-old';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   SQLite's own files beside a database, which the restore sets aside. The
   sidecar runs WAL, which keeps `-wal` and `-shm`, and a database an older
   build left in the rollback journal can hold a hot `-journal`. Any of them
   left from the migrated database would replay onto the restored one. */
export const SQLITE_COMPANION_SUFFIXES = ['-journal', '-wal', '-shm'] as const;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The refusal a sidecar prints when the data is from a newer factory build, as
   one stderr line that starts with SERVER_REFUSAL_PREFIX + FACTORY_NEWER_REFUSAL
   (src/shared/server-launch.ts), then the commit and revision. */
export const FACTORY_NEWER_REFUSAL = 'factory data is from a newer factory-m0 commit';

/* Mirrored as RestoreMarker in cowork-server's cowork/factory/contract.py.
   The restore marker's JSON body. `restored_at` is ISO 8601 in UTC. */
export interface RestoreMarker {
  readonly restored_at: string;
}

/* The restore marker's content for a restore made at `restoredAt`. */
export function restoreMarkerJson(restoredAt: Date): string {
  const marker: RestoreMarker = { restored_at: restoredAt.toISOString() };
  return JSON.stringify(marker);
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The sidecar route desktop main posts a redirect to: an Enter the user
   pressed on a line in an agent's terminal (src/main/factory/redirects.ts).
   `{session_id}` is the Factory session's id. */
export const FACTORY_REDIRECTS_PATH = '/api/v1/factory/sessions/{session_id}/redirects';

/* FACTORY_REDIRECTS_PATH for one session, its id encoded as one path segment. */
export function factoryRedirectsPath(sessionId: string): string {
  return FACTORY_REDIRECTS_PATH.replace('{session_id}', () => encodeURIComponent(sessionId));
}

/* Mirrored as RedirectSent in cowork-server's cowork/factory/contract.py.
   The redirect's body: when the user pressed Enter, ISO 8601 in UTC. It never
   carries the line's text. */
export interface RedirectSent {
  readonly at: string;
}

/* Mirrored as RedirectCounted in cowork-server's cowork/factory/contract.py.
   The sidecar's answer: false when the session has no record, no open turn,
   or an ask waiting on the user. */
export interface RedirectCounted {
  readonly recorded: boolean;
}

/*
 * The Claude Code launch. Desktop main is the only caller of these sidecar
 * routes, with the bearer token and the launch's app secret. Each name below
 * is mirrored under the same name in cowork-server's
 * cowork/factory/contract.py, and factory-contract.test.ts pins the values.
 */

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST: is this ask's go recorded and unused? A yes marks it used. */
export const GO_CHECK_PATH = '/api/v1/factory/launches/go';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST after a step that follows the go check's yes fails: the sidecar ends
   the launch and reopens the ask. */
export const LAUNCH_FAILED_PATH = '/api/v1/factory/launches/{session_id}/failed';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   PUT the tab-to-session row once the pty host reports the pid. */
export const HOSTED_TAB_PATH = '/api/v1/factory/hosted-tabs/{session_id}';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST when the process exits. */
export const HOSTED_TAB_EXIT_PATH = '/api/v1/factory/hosted-tabs/{session_id}/exit';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The `detail` of the go check's refusals (404 go_not_found and
   project_not_found, 409 the rest); a 403 carries `app_secret_required`
   instead. project_not_found: the coordinator's Cowork project is gone.
   coordinator_running: the project's coordinator is open, as when two starts
   were recorded before the first one launched. folder_busy: another agent is
   working in one of the Codex engine's in-place folders.
   extra_folder_unavailable: one of the Project's extra folders is missing,
   can't be read, or now fails a check Save runs. Its 409 names the folder in
   ERROR_FOLDER_HEADER, and the sidecar refuses before any write, so the ask
   stays open. skill_unavailable: a skill from a layer above the built-in that
   holds one of the agent's skill names is over the 8 MB per skill limit or
   can't be read, so it can't go in the agent's bundle. Its 409 names the
   skill and its layer in ERROR_SKILL_HEADER and ERROR_SKILL_LAYER_HEADER, and
   a team skill's source in ERROR_SKILL_SOURCE_HEADER.
   team_sources_unreadable: the catalog of team skill sources that Code's
   Skills Library keeps can't be read, so the team layer can't be resolved. */
export const GO_REFUSALS = [
  'go_not_found', 'go_used', 'go_auto_own_login', 'go_auto_skips_asks', 'go_unsupported', 'go_invalid_origin', 'go_work_item_closed',
  'go_cancelled', 'mcp_shim_unavailable', 'go_changed', 'engine_start_failed', 'engine_worktree_not_ready',
  'folder_busy', 'project_not_found', 'coordinator_running', 'extra_folder_unavailable', 'mindshub_cost_records_pending',
  'anton_too_old', 'anton_git_source_unwritable', 'anton_port_name_not_supported', 'anton_worktree_not_ready', 'anton_start_failed',
  'skill_unavailable', 'skill_warnings_changed', 'skill_missing', 'skill_cycle', 'skill_files_unsupported', 'skill_paging_required', 'team_sources_unreadable',
] as const;
export type GoRefusal = (typeof GO_REFUSALS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Why a launch ended after the go check's yes. */
export const WORKTREES_FOLDER_UNAVAILABLE = ['worktrees_folder_project_unavailable', 'worktrees_folder_default_unavailable'] as const;
export type WorktreesFolderUnavailable = (typeof WORKTREES_FOLDER_UNAVAILABLE)[number];

export function isWorktreesFolderUnavailable(value: string): value is WorktreesFolderUnavailable {
  return isOneOf(WORKTREES_FOLDER_UNAVAILABLE, value);
}

/* Mirrored as WorktreesFolderRefusal in cowork-server's cowork/factory/contract.py.
   Why the sidecar refused to save a picked worktrees folder, as Settings or
   Project settings asked. Each is a 422 whose detail is `{ code, message }`. */
export const WORKTREES_FOLDER_REFUSALS = [
  /* The picked folder is in Cowork's data folders, or in a _cowork-factory folder. */
  'worktrees_folder_private',
  /* The picked folder, or its _cowork-factory folder, is in a Git checkout. */
  'worktrees_folder_git',
  /* The picked folder isn't an absolute path, isn't the user's or isn't
     writable, or its _cowork-factory folder is a link or isn't a writable
     folder of theirs. */
  'worktrees_folder_unwritable',
  /* Its _cowork-factory folder overlaps a Project's extra folder, or an extra
     folder can't be checked. */
  'worktrees_folder_overlap',
  /* Its _cowork-factory folder overlaps a Project's Library folder. */
  'worktrees_folder_library',
] as const;
export type WorktreesFolderRefusal = (typeof WORKTREES_FOLDER_REFUSALS)[number];

export const LAUNCH_FAILED_REASONS = [
  /* The go check timed out or its answer couldn't be read, so desktop main
     can't tell whether the yes was written; a launch it wrote is ended. */
  'go_check_unanswered',
  'start_line_refused',
  'model_refused',
  'effort_refused',
  'permission_mode_refused',
  'agent_writes_code',
  /* A Build or Debug go whose branch step didn't run for that work item and agent. */
  'branch_missing',
  'worktree_failed',
  ...WORKTREES_FOLDER_UNAVAILABLE,
  /* A Project's port name would replace a variable the agent needs. */
  'port_name_reserved',
  'tokens_failed',
  'config_unreadable',
  'files_failed',
  'spawn_failed',
  /* Under disableSideloadFlags, the agent would run in its Project's folder
     with none of Cowork's tools, and the go carried no acknowledgment of the
     launch check that says so. */
  'sideload_unconfirmed',
  /* Right before the spawn, one of the go's extra_folders was missing,
     couldn't be read, or resolved somewhere other than the answer's path.
     Only the window hears which folder. */
  'extra_folder_unavailable',
] as const;
export type LaunchFailedReason = (typeof LAUNCH_FAILED_REASONS)[number];

/* Mirrored in cowork-server's cowork/factory/go_records.py. The sidecar
   answers a 422 with it, before the go is spent, when a Codex tab's start
   line opens with `!`, which Codex would run as a shell command. The window
   refuses the same line first (isRefusedCodexStartLine in
   factory-start-line.ts). The ask answer route sends it as its `detail`, and
   the branch route as a `detail[].type`. */
export const CODEX_START_LINE_SHELL = 'codex_start_line_shell';

/* Mirrored as FlowAgent in cowork-server's cowork/factory/work_item_contracts.py.
   The agents of a work item's flow, the coordinator, and a sub-session, which
   the person starts from another agent's work and which holds no stage. */
export const FLOW_AGENTS = ['start_work', 'build', 'review', 'debug', 'answer', 'pr_review', 'coordinator', 'sub_session'] as const;
export type FlowAgent = (typeof FLOW_AGENTS)[number];

/* Mirrored as NO_CODE_AGENTS in cowork-server's cowork/factory/work_item_contracts.py.
   The agents that write no code, the only ones the sidecar prepares a folder
   for. It refuses every other agent with `agent_writes_code`. The coordinator
   works on no work item: the sidecar gives it one worktree per repository of
   its Cowork project and runs no setup. */
export const NO_CODE_FLOW_AGENTS = ['start_work', 'answer', 'pr_review', 'coordinator'] as const satisfies readonly FlowAgent[];
export type NoCodeFlowAgent = (typeof NO_CODE_FLOW_AGENTS)[number];

/* Mirrored as DETACHED_AGENTS in cowork-server's cowork/factory/work_item_contracts.py.
   The agents that work in a detached worktree of their own and never hold the
   branch's folder. A sub-session may commit there, for its parent to
   cherry-pick. */
export const DETACHED_FLOW_AGENTS = [...NO_CODE_FLOW_AGENTS, 'sub_session'] as const satisfies readonly FlowAgent[];

/* How many levels of sub-sessions nest under an agent. Mirrored in
   cowork-server's cowork/factory/work_item_contracts.py. */
export const SUB_SESSION_MAX_DEPTH = 10;

/* Mirrored as SubSessionLink in cowork-server's cowork/factory/work_item_contracts.py.
   Where a sub-session came from, fixed at its start. People see it as
   "Session 1". */
export interface SubSessionLink {
  readonly parent_session_id: string;
  /* The agent at the top of its tree, however deep this one is. */
  readonly root_agent: Exclude<FlowAgent, 'coordinator' | 'sub_session'>;
  /* The numbers from the top down to it: [1, 3] for Session 3, started from
     Session 1. A work item numbers its sessions once, in start order. */
  readonly numbers: readonly number[];
  readonly fork_of: string | null;
  readonly may_write: boolean;
}

/* Mirrored as SubSessionLaunch in cowork-server's cowork/factory/contract.py.
   What desktop main needs to launch or relaunch a sub-session. */
export interface SubSessionLaunch {
  readonly parent_session_id: string;
  /* The parent's Claude Code conversation the first start copies, with
     `--resume <id> --fork-session`. null starts a new conversation. */
  readonly fork_of: string | null;
  /* The Claude Code config folder that holds that conversation, or null when
     the parent's process recorded none. */
  readonly fork_config_dir: string | null;
  /* The parent's own folders, which the sub-session reads and never edits. */
  readonly parent_folders: readonly string[];
  readonly may_write: boolean;
}

/* Mirrored as EventSource in cowork-server's cowork/factory/measurement_contracts.py.
   Who wrote a Factory event, and who opened an ask: an open ask's `source`
   and each stream event's own `source`. The type isn't named EventSource here,
   since that is the browser's stream class. */
export const EVENT_SOURCES = [
  'hook', 'agent_view', 'otel', 'engine', 'anton_stream', 'window', 'mcp', 'launcher', 'pr_worker', 'mod', 'sidecar',
] as const;
export type FactoryEventSource = (typeof EVENT_SOURCES)[number];

/* Mirrored as AnswerRefusal in cowork-server's cowork/factory/contract.py.
   The reason a 409 to an Inbox answer gives when the agent no longer waits on
   it: its own view settled the ask first (moved_on), or the sidecar lost its
   wait (hold_lost). */
export const ANSWER_REFUSALS = ['moved_on', 'hold_lost'] as const;
export type AnswerRefusal = (typeof ANSWER_REFUSALS)[number];

/* Mirrored as AnswerReceipt in cowork-server's cowork/factory/ask_routes.py:
   what an answer's POST returns. `continue_line` is true when the answer
   signed off an agent whose own work goes on after its sign-off, such as
   Review's closing note or PR review's Post, and the sidecar leaves it
   out when false. `restart` is true when the answer approved a Claude Code
   agent's own plan with an effort or Ultracode its process doesn't run at:
   the sidecar allows the plan, stops the agent at the plan's PostToolUse
   hook, and keeps the approval's note for the agent's start again, so the
   window types no note into the process that is about to end. The agent's
   row then says `plan_restart` (InboxAgent in
   src/renderer/cowork/factory/inbox/inboxModel.ts), which is what starts it
   again. The sidecar leaves it out when false. */
export interface AnswerReceipt {
  readonly ask_id: string;
  /* `withdrawn` answers only a Dismiss on a Sent kept card: the card's Ask
     again or Answer already queued its line, and the sidecar closes the card
     as withdrawn with the reason "Dismissed" (`_dismiss_kept` in
     cowork-server's cowork/factory/ask_broker.py). */
  readonly state: 'open' | 'answered' | 'withdrawn';
  readonly sent_at?: string;
  readonly continue_line?: boolean;
  readonly restart?: boolean;
}

/* Mirrored as PLAN_RESTART_UNAVAILABLE in cowork-server's
   cowork/factory/plan_picks.py: the 409 `reason` of a plan's approval whose
   effort and Ultracode can't be saved for the agent's next start. Nothing
   was sent, and the plan's ask stays open. */
export const PLAN_RESTART_UNAVAILABLE = 'plan_restart_unavailable';

/* Mirrored as START_DRAFT_SIGN_OFF_REFUSALS in cowork-server's
   cowork/factory/contract.py. The 409 `reason` of an answer whose text the
   work item's User story can't take: Plan's Sign off or Stop here, and a
   Create that carries the user's edit on a Linear ticket's card. The page's
   file isn't text, became a link, is past the Library's size limit or can't
   be read, the text is past that limit (`invalid_argument`), or the work item
   has no User story (`not_found`). Nothing of the answer stays, and the ask
   stays open. The ask card words each code (FactoryAskCard.tsx). */
export const START_DRAFT_SIGN_OFF_REFUSALS = [
  'page_file_not_text', 'page_file_link', 'page_file_too_large', 'invalid_argument', 'page_file_unreadable', 'not_found',
] as const;
export type StartDraftSignOffRefusal = (typeof START_DRAFT_SIGN_OFF_REFUSALS)[number];

/** A hand-off refused by the findings file leaves the approval open for retry. */
export const FINDINGS_WRITE_REFUSAL = { status: 409, detail: 'findings' } as const;

/* Mirrored as AUTO_DECLINED in cowork-server's cowork/factory/auto_mode.py:
   the 409 `reason` of an answer marked `by_auto` that isn't the one Auto
   gives the ask now, and the branch route's 409 `error` for such a start.
   The ask stays for the user. */
export const AUTO_DECLINED = 'auto_declined';

/* Mirrored as EngineWithdrawal in cowork-server's cowork/factory/contract.py.
   Every reason the sidecar writes when it withdraws a Codex engine's ask that
   no one answered: the engine's own closes, a Stop, a quit, a lost hold, and
   the session events that end the agent's wait. It also holds the reason a
   pr_create_draft call writes when it withdraws an older Claude Code hook ask
   for the same draft, because the agent's retry raised a newer one that
   answers the call, and the reason a Claude Code or Codex tab's draft PR or
   Linear call writes when the agent cancels it, as at the user's Esc, and the
   reason a Claude Code ask closes with when another PermissionRequest hook
   denied its call before anyone answered it. The ask card labels each one
   (withdrawalLabels in src/renderer/cowork/factory/asks/FactoryAskCard.tsx). */
export const ENGINE_WITHDRAWALS = [
  'Agent withdrew the request', 'Approval could not start', 'Agent withdrew the question', 'Agent interrupted',
  'Cowork restarted', 'Hold lost', 'Agent ended', 'Agent relaunched', 'Agent failed', 'Superseded by a newer request',
  'Request canceled', 'Denied by another hook', 'Agent stopped',
] as const;
export type EngineWithdrawal = (typeof ENGINE_WITHDRAWALS)[number];

/* A Library question withdrawn because its answer was saved on the finding.
   The history route carries the reason the sidecar writes in findings_asks.py. */
export const ANSWERED_ON_PAGE_REASON = 'answered on the page';

/* Mirrored as FINAL_HANDOFF_WITHDRAWAL in cowork-server's cowork/factory/contract.py.
   The reason the sidecar closes a flow's last agent's hand-off with, in the
   same write that records it, so the closing note asks nothing and stays in
   History. The ask card labels it (withdrawalLabels in
   src/renderer/cowork/factory/asks/FactoryAskCard.tsx). */
export const FINAL_HANDOFF_WITHDRAWAL = 'Work done';

/* Mirrored as CODE_FIRST_AGENTS in cowork-server's cowork/factory/work_item_contracts.py.
   The agents whose first start makes the work item's branch: Build, and Debug
   in a Debug work item. Fix my PR's Review takes its PR's branch at its first
   start too, which makesBranch (src/shared/factory-branch.ts) adds. */
export const CODE_FIRST_FLOW_AGENTS = ['build', 'debug'] as const satisfies readonly FlowAgent[];
export type CodeFirstFlowAgent = (typeof CODE_FIRST_FLOW_AGENTS)[number];

/* Mirrored as DRAFT_PR_AGENTS in cowork-server's cowork/factory/draft_prs.py
   and as DraftPrAgent in cowork/factory/ask_records.py. The agents that call
   pr_create_draft, which a draft PR ask names as its asker. */
export const DRAFT_PR_AGENTS = ['build', 'debug', 'review'] as const satisfies readonly FlowAgent[];
export type DraftPrAgent = (typeof DRAFT_PR_AGENTS)[number];

/* ConnectionSummaryResponse in cowork-server's cowork/schemas/connectors.py
   records whether GitHub refused a PR opened with the connection's token. */
export const GITHUB_PR_PERMISSION_REFUSED = 'github_pr_permission_refused';

/* Mirrored as DraftPrMissing in cowork-server's cowork/factory/ask_records.py.
   What a draft PR's push or PR lacks on GitHub, which the user can fix. */
export const DRAFT_PR_MISSING = ['connection', 'sign_in', 'contents', 'workflow', 'pull_requests', 'organization'] as const;
export type DraftPrMissing = (typeof DRAFT_PR_MISSING)[number];

/* Mirrored as DraftPrFailure in cowork-server's cowork/factory/ask_records.py.
   Why an answered ask's Allow once didn't finish: it pushed nothing, opened
   no PR, or opened one Cowork couldn't link. `missing` is null for any
   failure but a missing connection or permission. The window then shows
   `reason` alone: a sentence the sidecar writes for the user, which can say
   that the push landed or that a PR is open. */
export interface DraftPrFailure {
  missing: DraftPrMissing | null;
  reason: string;
}

/* The requesting agent's report for this repository. Older asks have none. */
export type DraftPrTestResult =
  | { status: 'passed' | 'not_run' }
  | { status: 'failed'; failed_count: number };

/* Mirrored as DraftPr in cowork-server's cowork/factory/ask_records.py. A
   draft PR ask's push and PR: Allow once pushes `head` to `repo`
   (owner/name) and opens a draft PR into `base` whose title is `title` and
   whose body is publishedBody(). When the branch already has an open PR, the
   allow pushes `head` and returns that PR, whose title and body stay as they
   were. `merge_after` names the work item's PRs that merge first, as
   owner/name#number, and `agent` is the work item's agent that asks. Desktop
   main's OS banner reads it from the ask's opening event, and the window's
   card from the snapshot's ask. */
export interface DraftPr {
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
  merge_after: string[];
  agent: DraftPrAgent;
  test_result?: DraftPrTestResult;
  /* The Depends-On lines the sidecar adds after `body`, after a blank line
     when `body` isn't empty. Missing when it adds none. */
  published_body_tail?: string;
  /* Set on an answered ask whose Allow once didn't finish. */
  failure?: DraftPrFailure;
}

/* The body a PR that Allow once opens gets, as draft_prs.py's
   _push_and_open writes it: the agent's body as written, then its tail. */
export function publishedBody(draft: DraftPr): string {
  return draft.body + (draft.published_body_tail ?? '');
}

/* A failure with a `missing` this build doesn't know still shows its
   `reason`. Null when `value` carries no reason to show. */
function readDraftPrFailure(value: unknown): DraftPrFailure | null {
  if (typeof value !== 'object' || value === null) return null;
  const { missing, reason } = value as Record<string, unknown>;
  return typeof reason === 'string' ? { missing: isOneOf(DRAFT_PR_MISSING, missing) ? missing : null, reason } : null;
}

function readTestResult(value: unknown): DraftPrTestResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { status, failed_count } = value as Record<string, unknown>;
  const fields = Object.keys(value).length;
  if ((status === 'passed' || status === 'not_run') && fields === 1) return { status };
  if (status === 'failed' && fields === 2 && typeof failed_count === 'number'
    && Number.isSafeInteger(failed_count) && failed_count > 0) return { status, failed_count };
  return null;
}

/* `value` as a draft PR, or null when it has another shape. The sidecar's
   model takes any string in each text field, defaults `merge_after` to an
   empty list, and leaves `published_body_tail` off when it is empty and
   `failure` off until an allow didn't finish. */
export function readDraftPr(value: unknown): DraftPr | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { repo, head, base, title, body, agent, merge_after: mergeAfter = [], published_body_tail: tail, failure: failed, test_result: report } = value as Record<string, unknown>;
  if (typeof repo !== 'string' || typeof head !== 'string' || typeof base !== 'string' || typeof title !== 'string'
    || typeof body !== 'string' || !isOneOf(DRAFT_PR_AGENTS, agent)
    || !Array.isArray(mergeAfter) || !mergeAfter.every((pr: unknown): pr is string => typeof pr === 'string')
    || (tail !== undefined && typeof tail !== 'string')) return null;
  const failure = readDraftPrFailure(failed);
  const test_result = readTestResult(report);
  if (report != null && !test_result) return null;
  return {
    repo, head, base, title, body, merge_after: mergeAfter, agent,
    ...(test_result && { test_result }), ...(tail && { published_body_tail: tail }), ...(failure && { failure }),
  };
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The agents a work item's first Start launches: PR review for a pr_review
   item, Review for a pr_fix item, and Start work for every other kind. On
   this build, a proposal's Start launches only these and the coordinator. */
export const FIRST_AGENTS = ['start_work', 'pr_review', 'review'] as const satisfies readonly FlowAgent[];
export type FirstAgent = (typeof FIRST_AGENTS)[number];

/* Mirrored as first_agent in cowork-server's cowork/factory/first_start.py.
   The agent a work item's first Start launches, by its kind of work: Start
   work for a work item with no kind, which Start work picks. */
export function firstAgentFor(kind: WorkKind | null): FirstAgent {
  if (kind === 'pr_review') return 'pr_review';
  return kind === 'pr_fix' ? 'review' : 'start_work';
}

/* Whether a proposal no hand-off opened proposes a first agent, which its
   card's Start launches. Review is one only on Fix my PR, whose first agent
   it is: on every other kind it comes after Build, through a hand-off. */
export function proposesFirstAgent(flowAgent: FlowAgent, workKind: WorkKind | null | undefined): boolean {
  if (flowAgent === 'review') return workKind === 'pr_fix';
  return (FIRST_AGENTS as readonly FlowAgent[]).includes(flowAgent);
}

/* Mirrored as SessionState in cowork-server's cowork/factory/contract.py.
   Where an agent is in its run, as the sidecar's state reducer names it. */
export const SESSION_STATES = [
  'starting', 'waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval', 'working', 'needs_you', 'waiting_outside',
  'limit_reached', 'idle', 'stopping', 'stopped', 'interrupted', 'failed', 'done',
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/* The latest Library page an agent's session wrote with library_write, as the
   Agents snapshot's row carries it in cowork-server's
   SnapshotSessionRow.latest_page (cowork/factory/schemas.py): null while it
   wrote none. A resume card or an archived page doesn't count. */
export interface AgentLatestPage {
  readonly page_id: string;
  readonly title: string;
}

/* The Sign off that counts for a work item's current Plan, as the
   next-agent route reads it: the Plan's own, or the one an earlier Plan's
   draft left it when Plan runs again. Mirrors StartSignOff in
   cowork-server's cowork/factory/schemas.py, which the snapshot's work item
   carries as `start_sign_off`. */
export interface StartSignOff {
  /* The current Plan's session, which the Sign off counts for. */
  readonly session_id: string;
  /* Build waits for the signed draft's Linear ticket: the Sign off left it
     due and the work item can still take it. The route refuses Build as
     `linear_ticket_due` while this is true. */
  readonly linear_ticket_due: boolean;
}

/* Mirrors CloseHandoff in cowork-server's cowork/factory/work_item_contracts.py.
   The signed-off hand-off the user can close in the current snapshot. The
   same reference goes to the sidecar on Done and its confirmation, so Start
   and Close can only settle the hand-off the user saw. */
export interface CloseHandoff {
  readonly session_id: string;
  readonly sign_off_seq: number;
  readonly next_agent: FlowAgent;
  readonly handoff_seq: number | null;
}

/* The coordinator works for its whole Cowork project, on no work item, and
   every other agent works on one. The sidecar's GoCheckAnswer and its
   worktree PrepareRequest refuse any other pairing. */
export type AgentWorkItem =
  | { readonly flow_agent: 'coordinator'; readonly work_item_id: null }
  | { readonly flow_agent: Exclude<FlowAgent, 'coordinator'>; readonly work_item_id: string };

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Claude Code's --permission-mode values a go can pick for one agent. */
export const PERMISSION_MODE_FLAGS = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const;
export type PermissionModeFlag = (typeof PERMISSION_MODE_FLAGS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. The session
   folder's token file, and the key the sidecar's cowork-mcp bridge reads its
   token from. */
export const SESSION_TOKENS_FILE = 'tokens.json';
export const MCP_TOKEN_KEY = 'mcp';

/* The private hook transport's body limit. The native relay client uses
   MaxBody in factory-hook-relay-client.m and cowork-server uses MAX_HOOK_BYTES. */
export const MAX_HOOK_BYTES = 4 * 1024 * 1024;

/* Mirrored in cowork-server's cowork/factory/credentials.py. The route on the
   private hook socket that decides one SendMessage call of a Claude Code
   agent, with the session's hooks token. bin/cowork-send-gate asks it
   (src/main/factory/send-gate.ts). */
export const SEND_GATE_PATH = '/api/v1/factory/hooks/send-gate';

/* The live Claude Code session on this computer that a send's `to` names.
   `socket` is the path a `uds:` address reaches it by. */
export interface SendGateTarget {
  readonly name: string;
  readonly session_id: string;
  readonly socket: string;
}

/* The send-gate route's body. `target` is null when no live session on this
   computer matched `to`. The project and the sending session come from the
   token, never from the body. */
export interface SendGateQuestion {
  readonly tool_use_id: string;
  readonly to: string;
  readonly target: SendGateTarget | null;
}

/* The send-gate route's 200 answer. `reason` is what the agent reads on a
   deny, and empty on an allow. `own_agent` says that the agent's own subagent
   or teammate has the name `to`, so an allowed `to` is never rewritten. */
export interface SendGateAnswer {
  readonly decision: 'allow' | 'deny';
  readonly reason: string;
  readonly own_agent: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The MCP server name
   mcp.json gives Cowork's tools, so Claude Code names them
   mcp__cowork__<tool>. */
export const COWORK_MCP_SERVER = 'cowork';

/* Mirrored in cowork-server's cowork/factory/contract.py (SESSION_FOLDER_ENV),
   which cowork/factory/mcp_bridge.py repeats. The variable every hosted
   Claude Code tab gets, naming its session folder, so the shared local-scope
   `cowork` entry's cowork-mcp, which has no argument, finds the session. A
   Codex tab's launch and resume set it in the `cowork_hooks` entry's own
   environment table, so `cowork-mcp hooks` finds the session too. */
export const COWORK_SESSION_FOLDER_ENV = 'COWORK_SESSION_FOLDER';

/* Mirrored in cowork-server's cowork/factory/contract.py. How long a hosted
   tab's harness waits on one of Cowork's own tools: 24 hours, so an agent's
   question can wait while an older ask of the same agent holds it, and still
   get its full ten minutes. */
export const COWORK_TOOL_TIMEOUT_SECONDS = 86_400;

/* Mirrored in cowork-server's cowork/factory/contract.py
   (COWORK_TOOL_TIMEOUT_ENV), which cowork/factory/mcp_bridge.py repeats. The
   variable that tells cowork-mcp the harness's tool timeout, in seconds.
   Every entry that sets the timeout sets it too, so the sidecar holds a
   question past ten minutes only for a tab whose harness waits that long. */
export const COWORK_TOOL_TIMEOUT_ENV = 'COWORK_MCP_TOOL_TIMEOUT';

/* Mirrored in cowork-server's cowork/factory/mcp_bridge.py
   (HOOKS_PERMISSION_TOOL["name"]). The one tool of `cowork-mcp hooks`,
   which a Codex tab's PermissionRequest hook calls on the `cowork_hooks`
   entry. The bridge answers any other name as an unknown tool, so the hook
   fails and no card opens. */
export const CODEX_PERMISSION_TOOL = 'permission_request';

/* Mirrored in cowork-server's cowork/factory/codex_hook_inputs.py
   (BeforeTool.tool_name). The tool through which Codex asks the user a
   question in Plan mode. A Codex tab's PreToolUse hook fires for it alone,
   and the sidecar opens its question ask with this name as the summary
   (_open_question in cowork/factory/codex_hook_adapter.py). */
export const CODEX_QUESTION_TOOL = 'request_user_input';

/* Mirrored in cowork-server's cowork/factory/claude_hook_decisions.py
   (QUESTION_TOOL). The tool through which Claude Code asks the user a
   question. The sidecar stores this name as the summary of a Claude Code
   agent's own question, so the window words the question from its texts
   instead (claudeQuestionHeading in factory-notifications.ts). */
export const CLAUDE_QUESTION_TOOL = 'AskUserQuestion';

/* Mirrored in cowork-server's cowork/factory/contract.py. Cowork's MCP tools
   that write outside Cowork, to GitHub or Linear: a hosted session asks
   before each one and allows every other Cowork tool. The sidecar's test
   fails when one of its tools can write outside Cowork and is missing here. */
export const COWORK_WRITE_TOOLS = ['pr_create_draft', 'linear_issue_create', 'linear_issue_update'] as const;

/* Mirrored in cowork-server's cowork/factory/linear_contracts.py as
   LinearWriteKind. What a Linear ask writes: the work item's ticket, a
   sub-issue for each approved part, or one issue's update. An ask's
   `linear_write` and a close check's `linear_kind` name it. */
export const LINEAR_WRITE_KINDS = ['ticket', 'sub_issues', 'update'] as const;
export type LinearWriteKind = (typeof LINEAR_WRITE_KINDS)[number];

/* Mirrored in cowork-server's cowork/factory/lifecycle_contracts.py, on a
   close check's unpushed branch. Why Cowork could not compare the branch
   with GitHub: it could not reach GitHub, or the fetch failed. The branch's
   `commits` then counts the commits the clone's last-known copy of GitHub
   lacks. */
export const BRANCH_COMPARE_ERRORS = ['remote_unreachable', 'fetch_failed'] as const;
export type BranchCompareError = (typeof BRANCH_COMPARE_ERRORS)[number];

/* Mirrored as KeptCut in cowork-server's cowork/factory/contract.py. What
   cut off the ask a `kept_ask` card copies: a crash or a relaunch
   (`restart`), a quit's exit receipt or, for a Codex engine agent, the end
   of Cowork (`quit`), or the time limit of an agent's question or request
   (`timeout`). */
export const KEPT_CUTS = ['restart', 'quit', 'timeout'] as const;
export type KeptCut = (typeof KEPT_CUTS)[number];
/* Mirrored as KeptAction. What a kept card offers: Ask again and Answer type
   a line into the agent (a `kept_ask` send record's KeptLine), and Dismiss
   closes the card through the answer route (KeptDismiss). */
export const KEPT_ACTIONS = ['ask_again', 'answer', 'dismiss'] as const;
export type KeptAction = (typeof KEPT_ACTIONS)[number];
/* Mirrored as KeptShows. What a kept card shows, which names the shape of
   its `kept.shown`: a plan, the agent's questions, a draft PR's head, or a
   Linear request's summary. */
export const KEPT_SHOWS = ['plan', 'questions', 'draft_pr', 'linear_write'] as const;
export type KeptShows = (typeof KEPT_SHOWS)[number];

/* Mirrored as KeptLine in cowork-server's cowork/factory/send_record_contracts.py. The
   line a kept card's Ask again or Answer asks desktop main to type, which a
   `kept_ask` send record carries as its `kept`. The sidecar checks it
   against the card and builds the line itself. An answer names each
   question by its index in the card's questions, with the labels picked or
   the text typed (AnswerItem in cowork/factory/ask_answers.py). */
export type KeptLine =
  | { readonly decision: 'ask_again' }
  | { readonly decision: 'answer'; readonly answers: readonly KeptAnswerItem[] };
export interface KeptAnswerItem {
  readonly index: number;
  readonly values: readonly string[];
  readonly text?: string;
}
/* Mirrored as KeptLineRefusal in cowork-server's cowork/factory/contract.py.
   The 409 `reason` of an Ask again or Answer on a Codex engine agent's kept
   card, which the sidecar gives the agent itself. The card stays open:
   the user stopped the agent, another agent holds its folder, its queue is
   full, or Code didn't take the line. */
export const KEPT_LINE_REFUSALS = ['agent_stopped', 'folder_moved', 'queue_full', 'line_not_sent'] as const;
export type KeptLineRefusal = (typeof KEPT_LINE_REFUSALS)[number];
/* Mirrored as KeptDismiss in cowork-server's cowork/factory/ask_answers.py:
   Dismiss on a kept card. The answer route takes it for every kept card, and
   a KeptLine only for a Codex engine agent's. */
export interface KeptDismiss {
  readonly decision: 'dismiss';
}
/* Mirrored as KeptOnQuit in cowork-server's cowork/factory/contract.py. How
   many plans, questions, and draft PR or Linear requests of one agent come
   back as kept cards if Cowork quits now: its open ones that a quit keeps,
   and its kept cards already open. */
export interface KeptOnQuit {
  readonly plans: number;
  readonly questions: number;
  readonly requests: number;
}

/* The decision the sidecar records when the user approves each Linear write:
   LINEAR_DECISIONS in cowork-server's cowork/factory/linear_contracts.py. */
export const LINEAR_DECISIONS = {
  ticket: 'create_ticket', sub_issues: 'create_sub_issues', update: 'update_issue',
} as const satisfies Record<LinearWriteKind, string>;

/* Mirrored in cowork-server's cowork/factory/linear_contracts.py as the
   labels of LinearTextChange (status and description) and
   LinearRelationChange (relation). What one row of an update's card
   changes. */
export const LINEAR_CHANGE_LABELS = ['status', 'description', 'relation'] as const;

/* Mirrored in cowork-server's cowork/factory/linear_contracts.py. The most of
   a title and a description Linear takes, counted in code points, as Python's
   len() counts them. */
export const LINEAR_TITLE_MAX_CHARS = 255;
export const LINEAR_DESCRIPTION_MAX_CHARS = 65_536;

/* Mirrored in cowork-server's cowork/factory/contract.py. Why the answer
   route refuses a Linear card, as the body's `reason`. `linear_changed`, a
   409: the Project's team or connection, or the work item's priority, changed
   since the card opened, or the answer names another version of the User story
   than the ticket's card shows now. `linear_text_refused`, a 422: the title or
   the description is blank, past its limit, or holds text Cowork hides as a
   credential. The card stays open after both. A Create whose edit the User
   story can't take answers a code of START_DRAFT_SIGN_OFF_REFUSALS. */
export const LINEAR_ANSWER_REFUSALS = ['linear_changed', 'linear_text_refused'] as const;
export type LinearAnswerRefusal = (typeof LINEAR_ANSWER_REFUSALS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. Where a hosted
   session's OTLP exporter sends; the exporter adds /v1/logs and /v1/metrics. */
export const OTLP_PATH = '/api/v1/factory/otlp';

/* Mirrored in cowork-server's cowork/factory/contract.py. A model id a go
   may pass as --model: a letter, then letters, digits, `.`, `-`, `_`, `:`,
   `[` and `]`, so it can't read as a flag and holds no space or quote. */
export const MODEL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._:[\]-]{0,255}$/;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Cowork's session id, a lowercase UUID4 desktop main mints before the go
   check; it names the session's folder, tokens and HostedTab row. */
export const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/* Mirrored in cowork-server's cowork/factory/contract.py. A Codex
   conversation id, which `codex resume <id>` takes: a lowercase UUID of any
   version, so it never reads as a flag. */
export const CODEX_CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* Mirrored in cowork-server's cowork/factory/contract.py. The longest ask id
   the go check takes; desktop main refuses a longer one before it asks. */
export const ASK_ID_MAX_CHARS = 256;

/* Mirrored in cowork-server's cowork/factory/contract.py. The longest Codex
   home a spawn record names, in characters; desktop main leaves a longer one
   off the row. */
export const CODEX_HOME_MAX_CHARS = 4096;

/* Mirrored in cowork-server's cowork/factory/contract.py. A go check that
   runs past the budget writes nothing and answers 503 go_check_late. The
   budget stays below desktop main's timeout, so a yes never commits after
   desktop main stops waiting and reports the launch failed. */
export const GO_CHECK_BUDGET_SECONDS = 10;
export const GO_CHECK_TIMEOUT_SECONDS = 15;

/* Mirrored in cowork-server's cowork/factory/contract.py. The oldest Claude
   Code whose PermissionRequest hook an Inbox answer can decide: the first
   release that passed the hook test with Cowork's command hook. The sidecar
   keeps an older release's asks in the terminal, and the launch warns below
   it (claude_below_2_1_337). */
export const CLAUDE_CODE_INBOX_ANSWERS_VERSION = '2.1.337';

/* Mirrored in cowork-server's cowork/factory/contract.py. The most code
   points in the input a person adds to a Claude Code agent's own plan, with
   Keep planning or Approve plan (PlanAnswer in cowork/factory/ask_answers.py).
   A hand-off's Send back takes the same bound (AskNoteText there). */
export const PLAN_NOTE_MAX_CHARS = 4_000;

/* Mirrored in cowork-server's cowork/factory/contract.py. Whether the launch
   writes Cowork's telemetry block into the session's settings.json (cowork)
   or leaves it out because the user already exports telemetry (user_exporter). */
export const TELEMETRY_CHOICES = ['cowork', 'user_exporter'] as const;
export type TelemetryChoice = (typeof TELEMETRY_CHOICES)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export interface GoCheckRequest {
  readonly skill_paging?: boolean;
  readonly skill_warning_revision?: string;
  readonly harness?: StartHarness;
  readonly allow_failed_setup?: boolean;
  readonly ask_id: string;
  readonly expected_opened_seq?: number;
  readonly session_id: string;
  /* Read before the check, so session.launching records it. */
  readonly telemetry: TelemetryChoice;
  /* `claude --version` or `codex --version` as the checks read it, for the
     session record; null when they couldn't read one, which doesn't stop the
     launch. */
  readonly harness_version: string | null;
  /* Known Claude effort exported in the environment desktop main will give the process. */
  readonly shell_effort_override?: ClaudeEffortLevel;
  /* A Codex tab's trust step: this launch opens `codex` with only Cowork's
     hook definitions and no start line, so the user can trust the hooks. */
  readonly trust_step?: boolean;
  /* A Claude · MindsHub launch whose shared config folder hasn't finished
     Claude Code's first-run setup, so the row waits on that setup rather
     than on folder trust. */
  readonly first_run_setup?: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   A skill folder's name in the session's plugin/skills. */
export const PLUGIN_SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/* Mirrored in cowork-server's cowork/factory/contract.py. The most skills one
   go check answer carries; desktop main refuses an answer with more. */
export const PLUGIN_SKILLS_MAX = 32;

/* Mirrored in cowork-server's cowork/factory/contract.py. The most files one
   plugin skill carries beside its SKILL.md; desktop main refuses a skill with
   more. */
export const PLUGIN_SKILL_FILES_MAX = 256;

/* Mirrored in cowork-server's cowork/factory/contract.py. The longest path a
   plugin skill file may have, in code points, as Python's len() counts them. */
export const PLUGIN_SKILL_FILE_PATH_MAX = 512;

/* Mirrored in cowork-server's cowork/factory/contract.py. A file of a skill's
   folder other than its SKILL.md: desktop main writes `text` at `path`, a
   relative POSIX path under the skill's folder that
   pluginSkillFilesRefusal() accepts. */
export interface PluginSkillFile {
  readonly path: string;
  readonly text: string;
  /* Whether the skill's own file has an executable bit, so a script the
     skill runs by its path runs on Claude Code as it does on Codex. Absent
     from an older sidecar's answer, which means false; the go check's and
     the relaunch's parse keep it only when true. */
  readonly executable?: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. A skill the sidecar
   packages for every hosted session: desktop main writes `markdown` to
   plugin/skills/<name>/SKILL.md, and each of `files` at its path beside it. */
export interface PluginSkill {
  readonly name: string;
  readonly markdown: string;
  readonly files: readonly PluginSkillFile[];
}

/* Why desktop main refuses a skill's files. */
export type PluginSkillFileRefusal =
  | 'too_many_files'
  | 'path_length'
  | 'absolute'
  | 'backslash'
  | 'nul'
  | 'empty_segment'
  | 'dot_segment'
  | 'skill_md'
  | 'duplicate';

/* Mirrored as plugin_skill_file_path_key in cowork-server's
   cowork/factory/contract.py. The key under which two skill file paths of
   one skill count as one file, so no writer meets a second path that a
   case-insensitive disk takes for the first: lower case, then upper, then
   lower. The fold is at least as wide as APFS's case folding (ß and ẞ to
   ss, the long s to s, the Kelvin sign to k), plus the dotless ı to i, and
   applies no Unicode normalization. The sidecar's PluginSkillFile refuses a
   path that holds a code point its Unicode tables leave unassigned, so
   both runtimes' tables fold every path it sends alike. */
export function pluginSkillFilePathKey(path: string): string {
  return path.toLowerCase().toUpperCase().toLowerCase();
}

/* Why `path` can't name a skill file, or null when it can. A path is 1 to
   PLUGIN_SKILL_FILE_PATH_MAX code points of segments joined by "/", none
   empty, "." or "..", with no "\" or NUL, and is not the skill's own SKILL.md
   in any letter case. */
export function pluginSkillFilePathRefusal(path: string): PluginSkillFileRefusal | null {
  const length = [...path].length;
  if (length < 1 || length > PLUGIN_SKILL_FILE_PATH_MAX) return 'path_length';
  if (path.startsWith('/')) return 'absolute';
  if (path.includes('\\')) return 'backslash';
  if (path.includes('\0')) return 'nul';
  const segments = path.split('/');
  if (segments.includes('')) return 'empty_segment';
  if (segments.includes('.') || segments.includes('..')) return 'dot_segment';
  if (pluginSkillFilePathKey(path) === 'skill.md') return 'skill_md';
  return null;
}

/* Why a skill's files can't be written, or null when they can: at most
   PLUGIN_SKILL_FILES_MAX of them, each path as pluginSkillFilePathRefusal()
   takes it, and no two paths with one pluginSkillFilePathKey(). The go
   check's parse and both of desktop main's writers ask this one rule. */
export function pluginSkillFilesRefusal(files: readonly PluginSkillFile[]): PluginSkillFileRefusal | null {
  if (files.length > PLUGIN_SKILL_FILES_MAX) return 'too_many_files';
  const keys = new Set<string>();
  for (const file of files) {
    const refusal = pluginSkillFilePathRefusal(file.path);
    if (refusal) return refusal;
    const key = pluginSkillFilePathKey(file.path);
    if (keys.has(key)) return 'duplicate';
    keys.add(key);
  }
  return null;
}

/* Why desktop main refuses to write a skill: a name that
   PLUGIN_SKILL_NAME_PATTERN doesn't take, or a refusal of its files. */
export type PluginSkillRefusal = 'name_pattern' | PluginSkillFileRefusal;

/* Why `skill` can't be written, or null when it can: its name becomes a
   folder, so it must match PLUGIN_SKILL_NAME_PATTERN, and its files must pass
   pluginSkillFilesRefusal(). Both of desktop main's writers ask this of every
   skill before they write anything. */
export function pluginSkillRefusal(skill: PluginSkill): PluginSkillRefusal | null {
  if (!PLUGIN_SKILL_NAME_PATTERN.test(skill.name)) return 'name_pattern';
  return pluginSkillFilesRefusal(skill.files);
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The go check's yes: the pick the user clicked Start on. Its work item is
   null only for the coordinator (AgentWorkItem). */
export type GoCheckAnswer = GoCheckPick & AgentWorkItem;

/* The go check's yes beside its agent and work item. */
export interface GoCheckPick {
  readonly session_id: string;
  /* The session.launching seq, sent with token and hosted-tab writes. */
  readonly launch_seq: number;
  /* Unique among the project's open launches; passed as --name. */
  readonly name: string;
  readonly harness: StartHarness;
  /* Claude's approved billing path. Codex selects its path through the harness. */
  readonly launch_mode: 'own_login' | 'mindshub' | null;
  readonly project_id?: string;
  /* Set exactly for a sub-session. */
  readonly sub_session?: SubSessionLaunch;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  readonly mode: 'manual' | 'auto';
  /* null keeps the user's own Claude Code setting: no flag. Always null on Codex. */
  readonly permission_mode: PermissionModeFlag | null;
  /* Whether the agent asks first, as the go recorded it. On a Codex tab,
     desktop main then passes the agent's Codex recommendation flags. Absent
     from an older sidecar's answer, which means false. */
  readonly ask_first?: boolean;
  /* A Claude Code Build part's go under Ask in the Inbox or in auto mode,
     when the user approved the split plan that started it: a part never
     plans, so its settings get the writer's worktree edit rules at once.
     Absent from an older sidecar's answer, which means false. */
  readonly plan_approved?: boolean;
  readonly start_line: string;
  /* memory.md's text, composed by the sidecar: the user's memory, then the
     standards the agent takes. */
  readonly memory_md: string;
  readonly memory_without_plugin?: string;
  readonly start_line_without_plugin?: string;
  /* The memory folder Claude Code takes for the launch's project: the
     project's own, else the user's default, else null. Absolute. A Claude
     Code launch writes it as autoMemoryDirectory in settings.json; a Codex
     tab never reads it. */
  readonly auto_memory_directory: string | null;
  readonly plugin_skills: readonly PluginSkill[];
  readonly plugin_skills_next?: number | null;
  /* Whether the user's last managed_settings_resolved shows
     disableSideloadFlags, so the launch leaves out --plugin-dir and
     --mcp-config. */
  readonly sideload_locked: boolean;
  /* Whether the last managed_settings_resolved the user received whole stops
     the hooks a launch passes, by the rule of stopsHooks() in
     src/main/factory/permission-keys.ts for the three managed keys, so the
     launch refuses SendMessage by rule in place of the send gate. False for
     a Codex agent. */
  readonly hooks_locked: boolean;
  readonly factory_plugin_enabled?: boolean | null;
  /* Mirrored as GoCheckAnswer.extra_folders in cowork-server's
     cowork/factory/contract.py. The Project's extra folders, each an absolute
     path the sidecar resolved and checked again for this go, in the user's
     order, minus any that is the agent's working folder or another of its
     worktrees. Desktop main passes each one after the worktrees, with
     --add-dir to Claude Code and as a writable root to a Codex tab. Empty for a Codex · MindsHub go, whose engine reads the list
     itself. An answer without the field reads as an empty list. */
  readonly extra_folders: readonly string[];
  /* Mirrored as GoCheckAnswer.claude_trust in cowork-server's
     cowork/factory/contract.py. Desktop main acts on it for a Claude Code
     tab alone. An answer without the field reads as no answers. */
  readonly claude_trust: ClaudeTrust;
  /* Mirrored as GoCheckAnswer.library_folders in cowork-server's
     cowork/factory/contract.py. Every Project's own Library folder in
     this build's readable stores, as saved. The sidecar skips stores it
     can't read so a launch can proceed. It refuses Claude Code's
     and the other agents' config folders as a Library folder as its own
     environment names them, and a tab runs with the login shell's, which can
     move them, so desktop main, which knows the tab's environment, stops the
     launch before it writes the session files when one of the tab's own
     config folders is, holds or sits inside one of these (checkLibraryFolders
     in src/main/factory/launcher.ts). Empty for a Codex · MindsHub go and an
     Anton go, which the sidecar starts with its own environment. Required: an
     answer without it comes from a sidecar older than this desktop. */
  readonly library_folders: readonly string[];
  /* Mirrored as GoCheckAnswer.read_folders in cowork-server's
     cowork/factory/contract.py. The folders the agent reads and never
     writes, each by its real path: the project's Library `images/`, which
     holds the images pasted or dropped into its work item, its Terminal and
     its Chat. Desktop main gives a Claude Code tab one read rule per folder
     (buildSessionSettings in src/main/factory/session-settings.ts). The
     sidecar leaves the field out when the list is empty, and desktop main
     reads a missing field as an empty list (parseReadFolders in
     src/main/factory/launch-client.ts). */
  readonly read_folders: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export interface LaunchFailedRequest {
  readonly ask_id?: string;
  readonly expected_opened_seq?: number;
  readonly reason: LaunchFailedReason;
  /* The extra folder desktop main's own check found missing, with the
     reason `extra_folder_unavailable` alone. The reopened ask keeps it as
     its `launch_failure_folder`. Sent only to a sidecar that serves
     SIGN_OFF_NEXT_START_MARKER, since an older one refuses the field. */
  readonly folder?: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export interface HostedTabSpawned {
  /* The conversation the process runs: Claude Code's v4 session id, which
     the sidecar requires on Claude Code, or the Codex conversation a restore
     resumed (CODEX_CONVERSATION_ID_PATTERN). null on a Codex tab whose first
     id hasn't reached Cowork. */
  readonly harness_session_id: string | null;
  readonly pid: number;
  readonly cwd: string;
  /* The sidecar's worktree id of the working folder; null for a Project's own folder. */
  readonly worktree: string | null;
  /* The other repositories' worktree paths, each passed as --add-dir, or as
     a writable root to a Codex tab. The Project's extra folders never go here: a relaunch reads them again from
     RelaunchAnswer.extra_folders. */
  readonly extra_dirs: readonly string[];
  readonly resume_effort: string | null;
  readonly permission_pick: PermissionModeFlag | null;
  /* Claude's bypass availability at spawn, absent on older desktop receipts. */
  readonly bypass_available?: boolean | null;
  /* The Claude profile this PTY actually uses. The sidecar verifies native notifications in its transcript. */
  readonly claude_config_dir?: string | null;
  readonly cowork_tools: CoworkTools;
  /** Desktop main sends this as PROJECT_SKILLS_OFF_HEADER on its spawn receipt. */
  readonly project_skills_off?: true;
  /* A Codex tab's Codex home: $CODEX_HOME when the tab's login shell sets it
     to an absolute path, else ~/.codex (codexLocations() in
     permission-reading.ts). The sidecar reads a usage limit's reset time in
     the rollout under it. Absent on a Claude Code tab, and on a Codex tab
     whose home the sidecar would refuse (sidecarTakesConfigDir() in
     src/main/factory/launch-client.ts). */
  readonly codex_home?: string;
  /* True when the process runs Codex's trust step: a go's, or one desktop
     main opens in place of a relaunch's resume while Codex doesn't trust
     Cowork's hooks. The sidecar's trust watcher counts its ten seconds from
     it. The process's own exit, whatever its code, then leaves the agent
     Stopped with its folders, and a quit's receipt leaves its launch open
     for the next start's restore. Absent otherwise, which the sidecar reads
     as false. */
  readonly trust_step?: boolean;
  /* The folders the Claude Code process will ask to trust, in Claude Code's
     order, read after Cowork's own trust write (trustWaitFolders() in
     src/main/factory/claude-trust.ts). Sent only to a sidecar that serves
     CLAUDE_TRUST_WAIT_MARKER, since an older one refuses a field it doesn't
     know. Absent on Codex. */
  readonly trust_folders?: readonly ClaudeTrustWaitFolder[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. How a launch gave
   the agent Cowork's skills and MCP server: `flags` with --plugin-dir and
   --mcp-config, `local_entry` with skill folders in its worktree and the
   shared local-scope `cowork` entry under disableSideloadFlags, `none` when
   the lock left an agent with no worktree without them. */
export const COWORK_TOOLS = ['flags', 'local_entry', 'none'] as const;
export type CoworkTools = (typeof COWORK_TOOLS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. Identifies the original launch on a retry. */
export const PROJECT_SKILLS_OFF_HEADER = 'X-Cowork-Project-Skills-Off';
export const LAUNCH_SEQ_HEADER = 'X-Cowork-Launch-Seq';
export const SKILL_PAGING_HEADER = 'X-Cowork-Skill-Paging';

/* Mirrored in cowork-server's cowork/streaming/turn_observers.py. The
   Inbox list and a work item's page send it as ANSWER_SOURCE_INBOX on
   POST /api/v1/responses/answer, so the sidecar records an answer to Anton's
   question as given in the Inbox. The agent's tab and the coordinator's panel
   send no header, which the sidecar records as an answer in the agent's tab. */
export const ANSWER_SOURCE_HEADER = 'X-Cowork-Answer-Source';
export const ANSWER_SOURCE_INBOX = 'inbox';

/* Mirrored in cowork-server's cowork/streaming/turn_observers.py. The
   live-only frame that More time puts on a chat's stream; its `timeout_s`
   states the seconds the question has left. */
export const ASK_USER_EXTENDED_EVENT = 'response.ask_user_extended';

/* Mirrored in cowork-server's cowork/factory/anton_asks.py. More time
   moves an Anton ask's deadline by MORE_TIME_SECONDS, which the waits lines
   state as "More time adds 5 minutes" (factory.json's asks.anton). */
export const MORE_TIME_SECONDS = 300;

/* Mirrored in cowork-server's cowork/factory/contract.py. A work item's or
   an agent's closed asks, newest close first, read with `work_item_id` or
   `session_id`, and paged with `before`, the last page's `next_before`. */
export const FACTORY_ANSWERS_PATH = '/api/v1/factory/answers';

/* The query of FACTORY_ANSWERS_PATH, as cowork-server's AnswerHistoryQuery
   (cowork/factory/schemas.py) reads it: exactly one of `work_item_id` and
   `session_id`, and `before`, a page's opaque `next_before` sent back
   unchanged. History sends no `limit`, so the sidecar's page size applies. */
export interface AnswerHistoryQuery {
  readonly work_item_id?: string;
  readonly session_id?: string;
  readonly before?: string;
  readonly limit?: number;
}

/* The part of cowork-server's GoPick (cowork/factory/go_records.py) that
   History names a Start's answer by, as "Claude · Sonnet 5.5 · Medium". */
export interface AnsweredPick {
  readonly harness: StartHarness | 'anton';
  readonly launch_mode?: 'own_login' | 'mindshub' | null;
  readonly model: string | null;
  readonly effort: string | null;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export const ASK_MORE_TIME_PATH = '/api/v1/factory/asks/{ask_id}/more-time';

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export const HOSTED_TAB_VISIBILITY_PATH = '/api/v1/factory/hosted-tabs/{session_id}/visibility';
export const REPAIR_MCP_SHIM_PATH = '/api/v1/factory/launches/repair-mcp-shim';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   GET, from desktop main's launch checks: whether the user's last
   managed_settings_resolved shows disableSideloadFlags, and, with a
   `project_id` query, whether that project has no repository, so an agent
   started for it runs in the Project's own folder. */
export const SIDELOAD_PATH = '/api/v1/factory/sideload';

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export interface SideloadAnswer {
  readonly sideload_locked: boolean;
  readonly factory_plugin_enabled?: boolean | null;
  readonly project_folder: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   quitting: true while Cowork quits, so the row stays open for a restore. */
export interface HostedTabExit {
  readonly pid?: number;
  readonly exit_code: number | null;
  /* While Cowork quits, the row stays open for a restore. */
  readonly quitting: boolean;
  /* Only with `quitting`: when desktop main hung up the tab's process, an
     aware wall-clock time. The sidecar keeps the asks the dying process
     closed at or after it as kept cards. */
  readonly hung_up_at?: string | null;
  /* Only with `quitting`: desktop main ended the process to relaunch the
     agent at once, as for Start again or a plan's go, or closed a relaunch
     that started none and can be tried again, so the sends in its queue
     wait for the process that follows. */
  readonly relaunching?: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   GET the signed-in owner's hosted Claude Code agents that a start brings
   back: each session whose newest launch is still open, whose tab row the
   user did not close by ending it, and which is not stopped. */
export const HOSTED_TABS_RESTORABLE_PATH = '/api/v1/factory/hosted-tabs/restorable';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST appends a new launch of a hosted Claude Code session, with
   LAUNCH_SEQ_HEADER naming the session's newest launch (428 without it, 412
   for an older one), and answers what desktop main relaunches it with. */
export const HOSTED_TAB_RELAUNCH_PATH = '/api/v1/factory/hosted-tabs/{session_id}/relaunch';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST reopens an ended hosted writer with a Proposed tray send's notes, on
   the go the user's Reopen recorded (TrayReopenRequest), with
   LAUNCH_SEQ_HEADER as the relaunch takes it, and answers TrayReopenAnswer.
   It refuses as the relaunch does, and with 409 reopen_unavailable, go_used,
   branch_not_held, stale_passage (`{"detail": "stale_passage", "notes":
   [note ids]}`) and page_check_failed. A retry on the reopen's own launch
   answers the same send again. */
export const HOSTED_TAB_REOPEN_PATH = '/api/v1/factory/hosted-tabs/{session_id}/reopen';

/* Mirrored in cowork-server's cowork/factory/contract.py. The relaunch's 412
   names the session's newest launch seq in this response header, so desktop
   main can ask again for that launch. */
export const NEWEST_LAUNCH_SEQ_HEADER = 'X-Cowork-Newest-Launch-Seq';

/* Mirrored as RelaunchIntent in cowork-server's cowork/factory/contract.py.
   restore: a start brings back an agent whose launch is still open. resume:
   the user's Resume after the process exited on its own. reopen: a new
   launch of an agent whose launch ended. start_again: the user's Start again
   after a Codex tab's trust step, which starts it with its start line. */
export const RELAUNCH_INTENTS = ['restore', 'resume', 'reopen', 'start_again'] as const;
export type RelaunchIntent = (typeof RELAUNCH_INTENTS)[number];

/* Mirrored as RelaunchRefusal in cowork-server's cowork/factory/contract.py.
   The `detail` of a relaunch's refusals: 404 session_not_found, 409 the rest.
   branch_not_held: another Start took the writer's branch folders.
   conversation_unknown: the row's conversation id is no session id.
   mcp_shim_unavailable: the shim the session's MCP config names could not be
   put back. extra_folder_unavailable: one of the Project's extra folders is
   missing, can't be read, or now fails a check Save runs; its 409 names the
   folder in ERROR_FOLDER_HEADER, and nothing was written. skill_unavailable
   and team_sources_unreadable: as the go check's, with the same headers, for
   a relaunch that resolves the agent's skills again. reopen_unavailable and
   go_used: a reopen with a tray send's notes (HOSTED_TAB_REOPEN_PATH) whose
   send no longer waits on the writer's reopen or has no recorded go, and one
   whose go an earlier reopen used. stale_passage: one of the reopen's notes
   is on a version older than the page's head, even after the notes the
   reader found again, so the sidecar returned the send to the tray with that
   reason and used no go; the 409's body names those notes beside `detail`,
   as TrayStaleNotes does. page_check_failed: the sidecar couldn't check the
   send's page file, and wrote nothing. */
export const RELAUNCH_REFUSALS = [
  'session_not_found', 'relaunch_unsupported', 'launch_cancelled', 'not_restorable', 'not_resumable', 'not_reopenable',
  'not_startable_again', 'branch_not_held', 'conversation_unknown', 'mcp_shim_unavailable', 'extra_folder_unavailable',
  'mindshub_cost_records_pending', 'skill_unavailable', 'skill_missing', 'skill_cycle', 'skill_files_unsupported', 'skill_paging_required', 'team_sources_unreadable',
  'reopen_unavailable', 'go_used', 'stale_passage', 'page_check_failed', 'checkout_unavailable',
] as const;
export type RelaunchRefusal = (typeof RELAUNCH_REFUSALS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py.
   One row of HOSTED_TABS_RESTORABLE_PATH's answer. */
export interface RestorableTab {
  readonly cwd?: string | null;
  readonly worktree?: string | null;
  readonly session_id: string;
  /* The session's newest launch, sent as LAUNCH_SEQ_HEADER with the relaunch. */
  readonly launch_seq: number;
  readonly name: string;
  readonly flow_agent: FlowAgent;
  readonly work_item_id: string | null;
  /* null for the coordinator. */
  readonly work_item_title: string | null;
  /* The coordinator's Cowork project label; null for every other agent. */
  readonly project_label: string | null;
  /* The agent's state before Cowork closed. An older sidecar omits the
     interrupted-step check, so its restore card offers no automatic input. */
  readonly state: SessionState;
  readonly interrupted_step?: boolean;
  /* A retained Stopped conversation is checked on startup but never relaunched. */
  readonly inspect_only?: boolean;
  readonly claude_config_dir?: string | null;
  /* Older sidecars omit the metadata used to check for a missing transcript. */
  readonly project_id?: string;
  readonly launch_mode?: 'own_login' | 'mindshub' | null;
  readonly conversation_empty?: boolean;
  readonly tab_open: boolean;
  /* The last pid the row recorded; null once an exit receipt cleared it. */
  readonly pid: number | null;
  readonly harness_session_id: string | null;
  readonly harness: HostedHarness;
  /* What a quit now keeps of the agent's asks, which the quit dialog counts.
     An older sidecar omits it. */
  readonly kept_on_quit?: KeptOnQuit;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export interface RestorableTabs {
  readonly tabs: readonly RestorableTab[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The relaunch's body. The sidecar records telemetry and harness_version on
   the new launch, as the go check's request does. */
export interface RelaunchRequest {
  readonly intent: RelaunchIntent;
  readonly skill_paging?: boolean;
  /** The payer explicitly selected on the failed or interrupted Claude tab. */
  readonly launch_mode?: 'own_login' | 'mindshub';
  readonly harness_version: string | null;
  readonly telemetry: TelemetryChoice;
  /* Known Claude effort exported in the environment desktop main will give
     the process; it replaces the pick's effort on the new launch. */
  readonly shell_effort_override?: ClaudeEffortLevel | null;
  /* As GoCheckRequest's. */
  readonly first_run_setup?: boolean;
  /* The user confirmed this `resume`, whose prompt desktop main types into
     the new process, so the sidecar keeps a Stopped agent Stopped until a
     turn starts. A resume that types nothing leaves it out, and the agent
     then waits at its prompt. The sidecar refuses it on any other intent. */
  readonly prompt_follows?: boolean;
  /* Desktop main ended the agent's running process to start it again on the
     picks the window saved. A turn that end cut leaves the agent offering
     Continue. The sidecar refuses it on any intent but `resume`. */
  readonly for_picks?: boolean;
}

/* The fields a relaunch answers on either hosted harness. */
interface RelaunchAnswerFields {
  readonly session_id: string;
  /* The new launch's seq, sent with token and hosted-tab writes. */
  readonly launch_seq: number;
  readonly name: string;
  readonly flow_agent: FlowAgent;
  readonly work_item_id: string | null;
  /* Set exactly for a sub-session. A relaunch copies the parent's
     conversation again only with a start line, when no process of the
     sub-session reached Claude Code. */
  readonly sub_session?: SubSessionLaunch;
  readonly cwd: string;
  readonly worktree: string | null;
  /* The other repositories' worktrees, which desktop main puts back through
     the restore route when one is missing. */
  readonly extra_dirs: readonly string[];
  /* Mirrored as RelaunchAnswer.extra_folders in cowork-server's
     cowork/factory/contract.py. The Project's extra folders as the list
     stands now, filled as GoCheckAnswer.extra_folders is. Desktop main
     passes them after extra_dirs, as at a go, refuses the relaunch when
     one is missing, and never asks the sidecar to put one back. An answer
     without the field reads as an empty list. */
  readonly extra_folders: readonly string[];
  /* Mirrored as RelaunchAnswer.claude_trust in cowork-server's
     cowork/factory/contract.py, as GoCheckAnswer's. */
  readonly claude_trust: ClaudeTrust;
  /* Mirrored as RelaunchAnswer.library_folders in cowork-server's
     cowork/factory/contract.py. As GoCheckPick's, read when the relaunch
     writes. */
  readonly library_folders: readonly string[];
  /* Mirrored as RelaunchAnswer.read_folders in cowork-server's
     cowork/factory/contract.py. As GoCheckPick's, read before the relaunch
     writes. */
  readonly read_folders: readonly string[];
  /* The agent's current pick, which a fresh session starts with. */
  readonly model: string | null;
  /* Whether the newest conversation has nothing to resume: a first start, or
     a /clear, with no turn since. True starts a fresh session. */
  readonly conversation_empty: boolean;
  readonly memory_md: string;
  readonly memory_without_plugin?: string;
  /* As GoCheckPick's, read again at the relaunch. */
  readonly auto_memory_directory: string | null;
  readonly plugin_skills: readonly PluginSkill[];
  readonly plugin_skills_next?: number | null;
  readonly tab_open: boolean;
  /* The ports the session reserved with its branch folders, by variable
     name: the new process gets them in its environment, as the go's did. */
  readonly ports: Readonly<Record<string, number>>;
  /* As GoCheckPick's, read again at the relaunch. The launcher reads it for
     a Claude Code agent only. */
  readonly sideload_locked: boolean;
  /* As GoCheckPick's, read again at the relaunch. */
  readonly hooks_locked: boolean;
  readonly factory_plugin_enabled?: boolean | null;
}

/* Mirrored as HeldPlanGo in cowork-server's cowork/factory/contract.py. The
   mode the process starts in, in place of plan mode: the one Approve plan
   sets, or `default` for Auto's approval where Approve plan would set
   `acceptEdits`. An agent that started in `auto`, as a work item in Auto
   starts its Claude Code agents, goes back to `auto` on either approval.
   `line` is the first prompt desktop
   main types once the process is ready, and `note` is the note the user
   wrote on the approval, which main types after the line and a blank line
   in the same prompt; null when the approval carried none. */
export const HELD_PLAN_GO_MODES = ['default', 'acceptEdits', 'auto'] as const satisfies readonly PermissionModeFlag[];
export interface HeldPlanGo {
  readonly permission_mode: (typeof HELD_PLAN_GO_MODES)[number];
  readonly line: string;
  readonly note: string | null;
}

/* Mirrored as WorktreeResource in cowork-server's
   cowork/factory/contract.py. A relaunch folder that is a worktree of one of
   the Project's repositories: the folder's path and the repository's
   resource id. */
export interface WorktreeResource {
  readonly path: string;
  readonly resource_id: string;
}

/* Mirrored as ClaudeRelaunchAnswer in cowork-server's
   cowork/factory/contract.py. A Claude Code agent's relaunch: `claude
   --resume` on its recorded session, or a fresh start with the go's start
   line when the launch's process never ran it (`start_line`). It names a
   Codex tab's fields too, always empty, as the sidecar sends them. */
export interface ClaudeRelaunchAnswer extends RelaunchAnswerFields {
  readonly claude_config_dir?: string;
  readonly harness: 'claude_code';
  /** Older Claude sessions use their personal login. */
  readonly launch_mode?: 'own_login' | 'mindshub';
  readonly project_id?: string;
  /* The session `claude --resume <id>` reopens: always a v4 id. */
  readonly harness_session_id: string;
  readonly effort: ClaudeEffortLevel | null;
  readonly ultracode: boolean;
  /* The effort a resume passes; null once an event reported another level. */
  readonly resume_effort: ClaudeEffortLevel | null;
  /* The model a resume passes: the user's /model pick while no turn has ended
     since, as --resume takes the model of the conversation's last reply;
     null otherwise. */
  readonly resume_model: string | null;
  /* The --permission-mode the go picked for this agent, or `default` once
     the user's approval of its plan sent an agent whose go picked auto on in
     `default`, which every later relaunch keeps. */
  readonly permission_pick: PermissionModeFlag | null;
  /* The mode the last hook reported; null when it is no --permission-mode value. */
  readonly permission_mode: PermissionModeFlag | null;
  /* `permission_pick` wins over the mode the conversation was last in: an
     approval of the agent's plan took it out of auto mode, which the
     transcript may still name. Left out when false. */
  readonly permission_pick_holds?: boolean;
  /* Set on each start that carries out an approval of the agent's own plan
     that held its launch for new picks: every relaunch that resumes
     the plan's conversation carries it until a prompt starts a turn in a
     launch after the plan's, so a Resume after a start again that failed
     carries it too. The process starts in its `permission_mode`, whatever
     the two fields above say, and desktop main types its `line` once the
     hooks are ready, once for each launch (plan-restart.ts). Left out
     otherwise. */
  readonly held_plan_go?: HeldPlanGo;
  /* The go's start line, on a relaunch of a launch whose process never ran
     it: Start again after a process that stopped at Claude Code's
     folder-trust prompt, and a restore or Resume of a launch whose start
     line never ran, such as one whose process waited on that prompt when
     Cowork quit, or exited at it. `conversation_empty` is then true and no
     held plan's go rides along, so the relaunch starts a fresh session with
     this line as its prompt, as the go's launch did. null on every relaunch
     that resumes a conversation. */
  readonly start_line: string | null;
  /* The go's start line for an agent that runs without Cowork's skills, as
     GoCheckPick's start_line_without_plugin, sent only beside `start_line`.
     Left out otherwise. */
  readonly start_line_without_plugin?: string;
  /* Each folder of the relaunch, `cwd` and each `extra_dirs` entry, that is
     a worktree of one of the Project's repositories, with that repository's
     resource id. Left out when no folder is one. */
  readonly worktree_resources?: readonly WorktreeResource[];
  readonly trust_step: false;
  /* The go's Ask in the Inbox, or true with a `permission_pick` of
     `default` that left auto mode. Claude Code resumes its recorded
     permission flags, so this changes no flag: the session's settings get
     `useAutoModeDuringPlan: false`, as at the go. */
  readonly ask_first: boolean;
  /* The user approved the writer's plan in this conversation under Ask in
     the Inbox, or the split plan that started this Build part under Ask in
     the Inbox or in auto mode, and the tab has only been restored or
     resumed since. The session's settings then get the writer's worktree
     edit rules (worktreeEditRules). */
  readonly plan_approved: boolean;
  readonly pick_hint: null;
}

/* Mirrored as CodexRelaunchAnswer in cowork-server's
   cowork/factory/contract.py. A Codex tab's relaunch: `codex resume`,
   Codex's trust step again, or Start again's first start. It names Claude
   Code's fields too, always empty, as the sidecar sends them. */
export interface CodexRelaunchAnswer extends RelaunchAnswerFields {
  readonly harness: 'codex_tab';
  /* The conversation `codex resume <id>` reopens. null while no id reached
     Cowork: `codex resume` then runs with no id in cwd and opens Codex's
     picker. */
  readonly harness_session_id: string | null;
  readonly effort: CodexEffortLevel | null;
  readonly resume_effort: CodexEffortLevel | null;
  /* The go's start line on Start again, which starts the agent with it as a
     first launch does; null on every other relaunch. */
  readonly start_line: string | null;
  /* The relaunch opens Codex's trust step again; never beside a start line. */
  readonly trust_step: boolean;
  /* Whether the go recorded that the agent asks first, so the new process
     gets the same ask-first flags. */
  readonly ask_first: boolean;
  /* The window approved the current plan on this writer’s resumed conversation. */
  readonly plan_approved: boolean;
  /* The go's start line on a relaunch that opens Codex's picker: no
     conversation id, no start line and no trust step. Codex shows each
     conversation by its first message, so the user picks the one that
     starts with it, or pastes it when none does. null otherwise. */
  readonly pick_hint: string | null;
  readonly ultracode: false;
  readonly resume_model: null;
  readonly permission_pick: null;
  readonly permission_mode: null;
}

/* Mirrored in cowork-server's cowork/factory/contract.py, as a union keyed
   on `harness`. The relaunch's yes: what desktop main rebuilds the session's
   files and arguments from. */
export type RelaunchAnswer = ClaudeRelaunchAnswer | CodexRelaunchAnswer;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST ends an agent for good, after the user's yes on End agent's confirm.
   Only desktop main opens it: the route takes the launch's app secret, which
   the window never holds. */
export const SESSION_END_PATH = '/api/v1/factory/sessions/{session_id}/end';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The body of a POST to SESSION_END_PATH. ask_ids holds the open asks End
   agent's confirm named, from the close check's open_asks; the sidecar writes
   nothing when they differ from the asks the end would withdraw. null ends
   without comparing, as the window does when its close check failed.
   close ends the agent for its work item's close instead, as the Stop poll's
   ending_agents names it, with ask_ids null; the sidecar answers 409
   close_end_not_due when that close owes the launch no end now. */
export interface SessionEndRequest {
  readonly ask_ids: readonly string[] | null;
  readonly close?: SessionCloseEnd;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The closed work
   item and the launch its close ends. */
export interface SessionCloseEnd {
  readonly work_item_id: string;
  readonly launch_seq: number;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   GET what End agent's confirm names: the asks the end withdraws, a running
   turn, background tasks and wakeups. */
export const SESSION_CLOSE_CHECK_PATH = '/api/v1/factory/sessions/{session_id}/close-check';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST the user's Cancel on an agent's own request to end: the agent keeps
   running. */
export const SESSION_CLOSE_KEEP_PATH = '/api/v1/factory/sessions/{session_id}/close-request/keep';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   GET a file in one of an agent's working folders, named by its absolute
   path in the `path` query: its bytes, typed and pinned as files-raw serves
   a Project file. It takes the window proof, and answers when the path,
   with no `..` part, lies below a folder the signed-in account's session
   was given that Cowork hasn't removed, both as spelled (against the folder
   as recorded or with its links resolved, checked before anything on disk
   is asked about the path) and with its own links resolved: the session's
   own folders and each branch folder it leased, after the agent ends or
   another agent takes the branch folder too. Any other path gets 404 with
   WORKTREE_FILE_NOT_FOUND. The Anton agent tab reads an image the agent
   saved in its checkout through it. */
export const SESSION_WORKTREE_FILE_PATH = '/api/v1/factory/sessions/{session_id}/worktree-file';
export const WORKTREE_FILE_NOT_FOUND = 'worktree_file_not_found';

/* SESSION_WORKTREE_FILE_PATH for one session's file, the id encoded as one
   path segment and the path as the query's one value. */
export function sessionWorktreeFilePath(sessionId: string, path: string): string {
  return SESSION_WORKTREE_FILE_PATH.replace('{session_id}', () => encodeURIComponent(sessionId)) + '?' + new URLSearchParams({ path });
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   GET one session's stored chat events, a page at a time, as a
   SessionEventsPage: `?after=<seq>` (a bare seq, 0 by default) and
   `?limit=<n>` (1 to SESSION_EVENTS_MAX_LIMIT, SESSION_EVENTS_DEFAULT_LIMIT by
   default). The route takes the bearer token as the stream does, and no
   window proof. In the Factory desktop it answers 401
   `signed_in_account_required` while the window is signed out, which the
   Chat reads as a failed read, and 404 `session_not_found` for a session the
   signed-in owner has no row of, which the Chat reads as unavailable
   (src/renderer/cowork/factory/agent/useSessionEvents.ts). */
export const SESSION_EVENTS_PATH = '/api/v1/factory/sessions/{session_id}/events';
/* Mirrored in cowork-server's cowork/factory/contract.py. */
export const SESSION_EVENTS_DEFAULT_LIMIT = 200;
/* Mirrored in cowork-server's cowork/factory/contract.py. */
export const SESSION_EVENTS_MAX_LIMIT = 500;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   PUT a running hosted agent's model, effort and Ultracode from its info
   line or its Chat's composer, as a SessionPicksWrite, behind the window proof and the
   signed-in assertion, as the default-picks and kind-of-work PUTs go. The
   agent takes them when its process next starts. It answers the saved SessionPicks,
   401 `signed_in_account_required` while the window is signed out, 403
   from the window proof, 404 `session_not_found` for a session the
   signed-in owner has no row of, 409 SESSION_PICKS_LOCKED for an agent
   whose picks the Chat can't change, 422 SESSION_PICKS_EFFORT_REQUIRED for
   Ultracode with no level to ride on, and the standard 422 for a body the
   sidecar's model refuses. */
export const SESSION_PICKS_PATH = '/api/v1/factory/sessions/{session_id}/picks';
/* Mirrored in cowork-server's cowork/factory/contract.py: the 409 detail
   for an agent whose picks the Chat can't change. That is a codex_tab,
   codex_engine or anton session, whose picks keep their own paths; a Done
   agent, whose row takes no event; a Claude Code agent with no hosted tab
   row; a Claude Code agent whose newest launch is open with no process
   registered yet, a brief window during its spawn; and a coordinator whose
   newest launch is open, whose picks stay as they are while it runs. The
   Chat shows each as locked picks, not as a failed save. */
export const SESSION_PICKS_LOCKED = 'picks_locked';
/* Mirrored in cowork-server's cowork/factory/contract.py: the 422 detail
   for a write that turns on or keeps Ultracode while the next resume would
   pass no --effort, since desktop main passes Ultracode only beside
   --effort. The Chat asks the user to pick an effort. */
export const SESSION_PICKS_EFFORT_REQUIRED = 'effort_required';

/* Mirrored as SessionPicksWrite in cowork-server's
   cowork/factory/schemas.py. The composer sends its whole pick: a null
   model keeps the agent's model, and a null effort is Default effort, which
   the next resume passes as no --effort. The sidecar refuses a field it
   doesn't name, a malformed body, and an effort Claude Code doesn't take
   (ClaudeStartEffort), with the standard 422. */
export interface SessionPicksWrite {
  readonly model: string | null;
  readonly effort: ClaudeEffortLevel | null;
  readonly ultracode: boolean;
}

/* Mirrored as SessionPicks in cowork-server's cowork/factory/schemas.py:
   the picks the agent takes at its next resume. */
export interface SessionPicks {
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Continue on an agent's page and its work item's page. The sidecar counts
   the Sign off line as due while the owner's session has a newest sign-off
   ask answered Sign off whose hand-off carries `continue_line`, the
   session's harness has a sender of the line (LINE_HARNESSES), and no
   `turn.started` of the session has a seq past that answer's `ask.answered`
   event. With none due, a Codex tab writer's newest plan, approved or sent
   back with Keep planning, has its line due while no turn started after the
   answer and the tab runs the conversation that reported it
   (cowork-server's cowork/factory/plan_line.py). GET answers a
   SessionContinue. POST, behind the window proof, checks the same and
   carries the click out: for a hosted tab it re-arms the ask's line claim
   and answers `window`, so the window sends the line through desktop main
   (box `sign_off_delivery` or `plan_delivery`, as `line` names it); for a
   Codex engine agent it claims the line
   and gives it as a turn, and answers `sent`. Both answer 404
   `session_not_found` for a session the owner has no row of. POST answers
   409 CONTINUE_NOT_DUE when the line is not due, or when an engine
   agent can't take it now, 409 CONTINUE_ON_ITS_WAY while a hosted tab's
   line is still on its way, 409 ENGINE_RECORDS_DELETED for an engine agent
   whose records were deleted, and 503 CONTINUE_UNAVAILABLE when the
   engine's send failed or can't run. */
export const SESSION_CONTINUE_PATH = '/api/v1/factory/sessions/{session_id}/continue';
/* Mirrored in cowork-server's cowork/factory/contract.py: the 409 detail
   of a Continue whose line is not due. */
export const CONTINUE_NOT_DUE = 'continue_not_due';
/* Mirrored in cowork-server's cowork/factory/contract.py: the 409 detail
   of a Continue while a hosted tab's line is still on its way, as it waits
   in desktop main's queue or was typed moments ago and its turn isn't
   reported yet. The claim stays, and a later try can get past it. */
export const CONTINUE_ON_ITS_WAY = 'continue_on_its_way';
/* Mirrored in cowork-server's cowork/factory/contract.py: the 503 detail
   of a Continue whose engine send failed or found no Code service or
   MindsHub key, which a later try can get past. */
export const CONTINUE_UNAVAILABLE = 'continue_unavailable';

export interface StageStepDefinition {
  readonly id: string;
  /** Null for a built-in label translated by the desktop. */
  readonly label: string | null;
  readonly kind: 'work' | 'stop';
}

/* Mirrored in cowork-server's cowork/factory/contract.py: which line
   Continue carries, a Sign off's, or the approval or Keep planning of a
   Codex tab writer's plan. */
export const CONTINUE_LINES = ['sign_off', 'skill_stop', 'plan_approved', 'keep_planning'] as const;
export type ContinueLine = (typeof CONTINUE_LINES)[number];

/* The answer of a GET to SESSION_CONTINUE_PATH: whether Continue is due, and
   the answered ask whose line it sends and that line, or null. */
export interface SessionContinue {
  readonly due: boolean;
  readonly ask_id: string | null;
  readonly line: ContinueLine | null;
}

/* How a POST to SESSION_CONTINUE_PATH carried the line: `window`, the
   window sends it through desktop main; `sent`, the sidecar gave it to the
   Codex engine agent. */
export const CONTINUE_DELIVERIES = ['window', 'sent'] as const;
export type ContinueDelivery = (typeof CONTINUE_DELIVERIES)[number];

/* The answer of a POST to SESSION_CONTINUE_PATH that carried the line. */
export interface SessionContinueSent {
  readonly delivery: ContinueDelivery;
  readonly ask_id: string;
  readonly line: ContinueLine;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The kinds
   SESSION_EVENTS_PATH serves, and the only stream frames the Chat keeps. */
export const SESSION_EVENT_KINDS = ['turn.started', 'turn.ended', 'tool.used', 'compacted', 'conversation.started'] as const;
export type SessionEventKind = (typeof SESSION_EVENT_KINDS)[number];

/* Mirrored as TurnOpener in cowork-server's
   cowork/factory/measurement_contracts.py: what opened a turn. */
export const TURN_OPENERS = ['user', 'mail', 'peer_message', 'task_notification', 'resume', 'wrap_up', 'start_line'] as const;
export type TurnOpener = (typeof TURN_OPENERS)[number];

/* Mirrored as PromptSpan.origin in cowork-server's cowork/factory/events.py:
   where a range of a prompt's text came from. */
export const PROMPT_SPAN_ORIGINS = ['typed', 'pasted', 'tray_fence', 'start_line', 'mail', 'subagent'] as const;
export type PromptSpanOrigin = (typeof PROMPT_SPAN_ORIGINS)[number];

/* A field the append cut, as `partial_fields` names it on a chat event: a
   turn.started's `prompt`, a turn.ended's `reply`, and a tool.used's `input`
   and `output`. Redaction alone never names a field. */
export type SessionEventCutField = 'prompt' | 'reply' | 'input' | 'output';

/* Mirrored as PromptSpan in cowork-server's cowork/factory/events.py. */
export interface PromptSpan {
  readonly start: number;
  readonly end: number;
  readonly origin: PromptSpanOrigin;
}

/* The fields the Chat reads of each kind's `data`, mirrored from
   TurnStartedData, ToolUsedData, TurnEndedData, CompactedData and
   ConversationStartedData in cowork-server's cowork/factory/events.py. The
   sidecar leaves a flag out while it is false, so a missing flag reads as
   false here. */
export interface TurnStartedData {
  readonly turn_index: number;
  readonly opened_by: TurnOpener;
  /* null for a turn Cowork saw without its prompt, as from Claude Code's agent view. */
  readonly prompt: string | null;
  readonly spans: readonly PromptSpan[];
  /* 'compact' for a turn a /compact ran; null for a prompt's turn. */
  readonly command: 'compact' | null;
}

export interface ToolUsedData {
  readonly tool_name: string;
  readonly tool_use_id: string | null;
  /* The turn the sidecar placed the call in, as it places an otel row; null
     for a hook row, which takes the turn the newest turn.started opened. */
  readonly turn_index: number | null;
  readonly success: boolean;
  readonly input: unknown;
  readonly output: string | null;
  /* A subagent's or a teammate's step. */
  readonly from_agent: boolean;
  readonly measurement_source: 'hook' | 'otel' | null;
}

export interface TurnEndedData {
  readonly turn_index: number;
  readonly reason: string;
  readonly reply: string | null;
  readonly historical: boolean;
  /* The sidecar's end of a turn no hook confirmed. */
  readonly phantom: boolean;
  /* The sidecar's end of a turn whose prompt went back into the input. */
  readonly restored: boolean;
}

export interface CompactedData {
  readonly trigger: string;
}

export interface ConversationStartedData {
  readonly opened_by: string;
}

/* The envelope fields the Chat reads of a stored event, as both the
   SESSION_EVENTS_PATH item and the stream's frame carry them. A row stored
   before the cut marks carries no `partial_fields`, which reads as []. */
interface SessionEventEnvelope {
  readonly seq: number;
  readonly at: string;
  readonly session_id: string;
  readonly harness: string | null;
  /* The producer, such as `hook`, `otel` or `agent_view`. */
  readonly source: string;
  readonly prompt_id: string | null;
  readonly partial_fields: readonly SessionEventCutField[];
}

export type SessionEvent =
  | SessionEventEnvelope & { readonly kind: 'turn.started'; readonly data: TurnStartedData }
  | SessionEventEnvelope & { readonly kind: 'tool.used'; readonly data: ToolUsedData }
  | SessionEventEnvelope & { readonly kind: 'turn.ended'; readonly data: TurnEndedData }
  | SessionEventEnvelope & { readonly kind: 'compacted'; readonly data: CompactedData }
  | SessionEventEnvelope & { readonly kind: 'conversation.started'; readonly data: ConversationStartedData };

/* Mirrored in cowork-server as the answer of SESSION_EVENTS_PATH. `items`
   are the session's events of SESSION_EVENT_KINDS with after < seq <=
   as_of_seq, in seq order. `as_of_seq` is the store's last seq when the read
   ran, and `epoch` the stream's epoch from the same read. `more` says rows
   remain: ask again from the last item's seq. Once it is false, follow the
   stream from `<epoch>:<as_of_seq>`. */
export interface SessionEventsPage {
  readonly items: readonly SessionEvent[];
  readonly as_of_seq: number;
  readonly epoch: number;
  readonly more: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   DELETE one agent's records, from its row in Agents. The sidecar answers
   204, 409 `agent_running` while the agent runs, 404 `unknown_agent`, or 500
   with RECORDS_DELETE_CLEANUP_FAILED once the rows are gone and a step after
   the commit failed, which a retry finishes. */
export const SESSION_RECORDS_PATH = '/api/v1/factory/sessions/{session_id}/records';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   DELETE all of the signed-in user's records in the running store, which
   Settings › Factory › Records asks for. Desktop main calls it and, once it
   answers 204, or 500 with RECORDS_DELETE_CLEANUP_FAILED, marks the user's
   other stores with PENDING_RECORDS_DELETE_MARKER. */
export const FACTORY_RECORDS_PATH = '/api/v1/factory/records';

/* Mirrored in cowork-server's cowork/factory/contract.py. The `detail` of
   the 500 either records route answers when its delete committed and a step
   after the commit failed: the scrub, an engine agent's file step or a
   backup removal. The rows are gone then, so Delete all still marks the
   other stores (src/main/factory/records-delete.ts). A failure before or
   during the commit is an ordinary 500 with no such detail. The 500 also
   carries it in ERROR_CODE_HEADER, which desktop main reads where it sees a
   row's delete complete without its body (sessionRecordsDeleted in
   src/main/server-token-listener.ts). */
export const RECORDS_DELETE_CLEANUP_FAILED = 'records_delete_cleanup_failed';

/* Mirrored in cowork-server's cowork/factory/contract.py. The response header
   that names a refusal's code: Code's routes and the worktree reacquire route
   answer ENGINE_RECORDS_DELETED in it, and both records routes answer
   RECORDS_DELETE_CLEANUP_FAILED in it. The renderer's readErrorHeaders
   (src/renderer/cowork/lib/httpRefusal.js) reads it for Code's client and
   for the refusals api.js throws. */
export const ERROR_CODE_HEADER = 'X-MindsHub-Error-Code';

/* Mirrored in cowork-server's cowork/factory/contract.py. The response
   header that names the folder a refusal is about, percent-encoded since a
   header carries only Latin-1: the sidecar encodes it as `_reason_headers`
   in cowork/api/v1/endpoints/coding.py does, with quote(folder, safe="").
   Save's 422 and the go check's and the relaunch's 409
   extra_folder_unavailable carry it. The renderer's readErrorHeaders
   (src/renderer/cowork/lib/httpRefusal.js) reads it for Code's client and
   for the refusals api.js throws. */
export const ERROR_FOLDER_HEADER = 'X-MindsHub-Error-Folder';

/* Mirrored in cowork-server's cowork/factory/contract.py. The response
   headers that name the skill a go check's or a relaunch's 409
   skill_unavailable refuses: the agent's skill name, its layer (one of
   REFUSED_SKILL_LAYERS) and, for a team skill only, its team source's
   display name. The sidecar percent-encodes each value as it encodes
   ERROR_FOLDER_HEADER's, with quote(value, safe=""), so a source name
   outside Latin-1 survives. */
export const ERROR_SKILL_HEADER = 'X-MindsHub-Error-Skill';
export const ERROR_SKILL_CHAIN_HEADER = 'X-MindsHub-Error-Skill-Chain';
export const ERROR_SKILL_LAYER_HEADER = 'X-MindsHub-Error-Skill-Layer';
export const ERROR_SKILL_SOURCE_HEADER = 'X-MindsHub-Error-Skill-Source';

/* Mirrored as SkillLayer in cowork-server's cowork/coding/skill_layers.py:
   the layers a Factory skill name resolves through, highest first. An agent
   gets the skill of the highest layer that holds the name, and the
   built-in holds every Factory name. */
export const SKILL_LAYERS = ['managed', 'yours', 'team', 'built_in'] as const;
export type SkillLayer = (typeof SKILL_LAYERS)[number];

/* Mirrored as SkillLayer, less built_in, in cowork-server's
   cowork/coding/skill_layers.py: the layers above the built-in whose skill
   a go check or a relaunch can refuse. */
export const REFUSED_SKILL_LAYERS = ['managed', 'yours', 'team'] as const satisfies readonly SkillLayer[];
export type RefusedSkillLayer = (typeof REFUSED_SKILL_LAYERS)[number];

/* The skill a 409 skill_unavailable names in its headers. A team skill
   carries its team source's display name, which tells the user where to fix
   it. */
export type RefusedSkill =
  | { readonly name: string; readonly layer: Exclude<RefusedSkillLayer, 'team'> }
  | { readonly name: string; readonly layer: 'team'; readonly source: string };

/* Mirrored in cowork-server's cowork/factory/skill_layer_contract.py. GET
   answers FactorySkillLayers: which layer each Factory skill comes from, for
   a new Project and for each Project the person sees, or with
   `?project_id=<uuid>` for that Project alone. It resolves each name as a
   launch does (cowork/factory/skill_layer_reads.py), so a label agrees with
   the skills an agent gets. It answers 404 project_not_found for a Project
   the person doesn't see, and 403 in org mode (require_single_user in
   cowork/api/v1/endpoints/guards.py). */
export const FACTORY_SKILL_LAYERS_PATH = '/api/v1/factory/skill-layers';

/* The contract marker the sidecar lists once it serves the skill layer
   reads: a file of this name sits in the window's
   src/renderer/cowork/factory/api-markers and in cowork-server's
   cowork/factory/api_markers. */
export const SKILL_LAYERS_MARKER = 'skill-layers';
export const SKILL_DEPENDENCIES_MARKER = 'skill-dependencies';
export const SKILL_STAGE_STEPS_MARKER = 'skill-stage-steps';
export const FACTORY_SKILL_DEPENDENCIES_PATH = '/api/v1/factory/skill-dependencies';
export const FACTORY_SESSION_SKILLS_PATH = '/api/v1/factory/sessions/{session_id}/skills';
export const FACTORY_SESSION_SKILL_FILES_PATH = '/api/v1/factory/sessions/{session_id}/skill-files';

export interface FactoryPinnedSkill {
  readonly name: string;
  readonly layer: SkillLayer;
  readonly source_name: string;
  readonly version: string;
  readonly replaced: readonly SkillLayer[];
}

export interface FactorySessionSkills {
  readonly skills: readonly FactoryPinnedSkill[];
}

export interface FactorySkillPreview {
  readonly warning_revision?: string | null;
  readonly roots: readonly string[];
  readonly skills: readonly (Omit<FactoryPinnedSkill, 'version'> & {
    readonly version: string | null;
    readonly requires: readonly string[];
  })[];
  readonly warnings: readonly {
    readonly code: 'skill_disabled' | 'skill_depth' | 'skill_entry_budget' | 'skill_catalog_budget' | 'skill_step_invalid' | 'skill_step_reserved'
      | 'skill_stop_reserved' | 'skill_stop_replaced' | 'skill_steps_unused' | 'stage_skill_disabled';
    /* On `skill_steps_unused`, the skill whose step declaration this launch's agent doesn't read. */
    readonly name: string;
    /* On `skill_step_reserved` and `skill_stop_reserved`, the id of the
       Factory step that the declaration gave a label of its own. On
       `skill_stop_replaced`, the label of the stop that `name` declares and
       the kind's own steps leave out. */
    readonly parent: string | null;
    /* Why Factory can't follow the step declaration, a StepsError code of
       cowork-server's cowork/factory/stage_steps.py. Only
       `skill_step_invalid` carries one. */
    readonly reason?: string | null;
  }[];
  readonly refusal: {
    readonly code: 'skill_missing' | 'skill_cycle';
    readonly name: string;
    readonly chain: readonly string[];
  } | null;
}

/* Mirrored in cowork-server's cowork/factory/kind_stage_contract.py. GET
   answers FactoryKindStages for the `project_id` in its query, or for a new
   Project without one. PUT .../{work_kind}/{flow_agent} takes a
   KindStageWrite and POST .../{work_kind}/reset takes no body, and both
   answer the whole FactoryKindStages again. PUT refuses with 409
   `stage_changed` when the stage's steps aren't the ones `shown` any more,
   and `version_unused` when agents don't get the person's version here. */
export const FACTORY_KIND_STAGES_PATH = '/api/v1/factory/kind-stages';
export const KIND_STAGES_MARKER = 'kind-stages';

/* `disabled`: the skill is switched off. `unavailable`: a layer holds it but
   it can't be read. A start with a skill that isn't `ready` waits for the
   person or is refused. */
export const STAGE_SKILL_STATES = ['ready', 'disabled', 'missing', 'unavailable'] as const;
/* `managed`: the organization's skill of the name wins. `own_skill`: Skills
   holds a skill of the person's under the name that doesn't replace the
   built-in, or a link in its place. `unavailable`: a layer's skill can't be
   read. */
export const KIND_LOCKS = ['managed', 'own_skill', 'unavailable'] as const;
/* `factory`: only Factory sets the stage's steps. `managed`: the
   organization's skill for the stage declares them. */
export const STAGE_LOCKS = ['factory', 'managed'] as const;
/* `managed`: a managed skill of the stage's own name, or one that a team's
   version of the kind picks, declares steps. */
export const STAGE_SKILL_LOCKS = ['managed'] as const;
export const STEPS_BELOW = ['stage_skill', 'team'] as const;
export const KIND_VERSION_FORMS = ['thin', 'copy'] as const;
export const KIND_VERSION_APPLIES = ['yes', 'off', 'other_projects', 'managed'] as const;
/* The agents whose own plan and sign-off Auto can approve
   (cowork-server's cowork/factory/auto_mode.py). */
export const AUTO_SIGN_OFF_AGENTS = ['build', 'debug', 'review'] as const satisfies readonly FlowAgent[];
/* The longest label a step can have (StageStepWrite). */
export const STAGE_STEP_LABEL_MAX = 80;

/* A null label is one of Factory's own steps, which the window names. */
export interface KindStageStep {
  readonly id: string;
  readonly label: string | null;
  readonly kind: 'work' | 'stop';
}

export interface StageSkill {
  readonly name: string;
  readonly state: (typeof STAGE_SKILL_STATES)[number];
  /* null when no layer holds the skill. */
  readonly layer: SkillLayer | null;
  readonly source_name: string | null;
  readonly replaced: readonly SkillLayer[];
}

export interface KindStage {
  readonly flow_agent: FlowAgent;
  readonly skill: StageSkill;
  /* The skill Factory built for the stage. */
  readonly factory_skill: string;
  readonly steps: readonly KindStageStep[];
  /* The places a new step can go, each as the index in `steps` it takes. */
  readonly slots: readonly number[];
  /* The ids of Factory's steps the person can rename or remove, in order.
     Both are empty where the stage doesn't run the person's own text. */
  readonly rename_steps: readonly string[];
  readonly remove_steps: readonly string[];
  /* The kind's skill declares the steps, in place of the stage's skill. */
  readonly steps_from_kind: boolean;
  /* The person's own version declares them, so a save of null steps brings
     back `steps_below`. */
  readonly steps_are_mine: boolean;
  readonly steps_below: (typeof STEPS_BELOW)[number];
  /* The kinds whose stage takes its steps from the same skill. */
  readonly shared_kinds: number;
  /* The declaration can't be used, so the stage runs Factory's own steps and
     its start waits for the person. */
  readonly steps_invalid: boolean;
  readonly steps_lock: (typeof STAGE_LOCKS)[number] | null;
  readonly skill_lock: (typeof STAGE_SKILL_LOCKS)[number] | null;
  /* The stage a sign-off's Send back runs, or null where it takes none. */
  readonly send_back_to: FlowAgent | null;
}

/* The person's own version of a kind's skill. */
export interface KindVersion {
  readonly form: (typeof KIND_VERSION_FORMS)[number];
  /* It holds text of its own, which a reset deletes. */
  readonly has_text: boolean;
  /* Whether agents get it in this Project. */
  readonly applies: (typeof KIND_VERSION_APPLIES)[number];
}

export interface KindStages {
  readonly work_kind: WorkKind;
  readonly skill: StageSkill;
  readonly version: KindVersion | null;
  /* A reset deletes the person's version, one that can't be read included. */
  readonly reset_deletes: boolean;
  readonly lock: (typeof KIND_LOCKS)[number] | null;
  readonly stages: readonly KindStage[];
}

export interface FactoryKindStages {
  readonly project_id: string | null;
  readonly kinds: readonly KindStages[];
}

/* One step of a save. Factory's own step is its id alone. A step of the
   person's has a label, and an id only when it has been saved before. */
export type StageStepWrite =
  | { readonly id: string }
  | { readonly id?: string; readonly label: string; readonly waits: boolean };

/* One change to one stage. null takes what applies without the person's
   version. `shown` is the stage's `steps` as the last answer gave them:
   a save replaces every step there, so one made from an older view would
   take out what another save added. */
export type KindStageWrite =
  | { readonly skill: string | null }
  | { readonly steps: readonly StageStepWrite[] | null; readonly shown: readonly KindStageStep[] };

/* Mirrored in cowork-server's cowork/factory/skill_layer_contract.py. GET
   answers SkillSourceUpdate: what a team Git skill source's fetched revision
   changes from the one its Projects read. `{source_id}` is the source's id,
   a team winner's `source_id`. It refuses with one of
   SKILL_SOURCE_UPDATE_REFUSALS. */
const FACTORY_SKILL_SOURCES_PATH = '/api/v1/factory/skill-sources';
export const FACTORY_SKILL_SOURCE_UPDATE_PATH = `${FACTORY_SKILL_SOURCES_PATH}/{source_id}/update` as const;

/* FACTORY_SKILL_SOURCE_UPDATE_PATH for one source, its id encoded as one path segment. */
export function skillSourceUpdatePath(sourceId: string): `${typeof FACTORY_SKILL_SOURCES_PATH}/${string}/update` {
  return `${FACTORY_SKILL_SOURCES_PATH}/${encodeURIComponent(sourceId)}/update`;
}

/* The `detail` of the update read's refusals, as cowork-server's
   cowork/factory/skill_layer_routes.py answers them. skill_source_not_found
   (404): no team source has that id. skill_source_unavailable (409): the
   source's clone is gone, which reconnecting the source in Code's Skills
   Library fixes. team_sources_unreadable (409): the catalog of team sources
   can't be read, as a go check refuses it. */
export const SKILL_SOURCE_UPDATE_REFUSALS = ['skill_source_not_found', 'skill_source_unavailable', 'team_sources_unreadable'] as const;
export type SkillSourceUpdateRefusal = (typeof SKILL_SOURCE_UPDATE_REFUSALS)[number];

/* Mirrored as SkillLayerAnswer's error in cowork-server's
   cowork/factory/skill_layer_contract.py: a Project's answer when the catalog
   of team skill sources can't be read, so none of its names resolves and a
   go there is refused with the same code. */
export const TEAM_SOURCES_UNREADABLE = 'team_sources_unreadable' satisfies GoRefusal & SkillSourceUpdateRefusal;

/* Mirrored as SkillLayerWinner's and SkillLayerUnavailable's `state` in
   cowork-server's cowork/factory/skill_layer_contract.py. */
export const SKILL_LAYER_STATES = ['resolved', 'unavailable'] as const;

interface SkillLayerWinnerFields {
  readonly state: 'resolved';
  /* A team skill's applied revision, the user's own skill's last save, or a
     managed or built-in skill's `metadata.version`; null when it carries none. */
  readonly version: string | null;
  /* The lower layers that also hold the name, highest first. The built-in
     is always last. */
  readonly replaced: readonly SkillLayer[];
}

/* Mirrored as SkillLayerWinner in cowork-server's
   cowork/factory/skill_layer_contract.py: the skill an agent of the Project
   gets for a name. A team winner names its team source's id and display
   name, and a winner of any other layer names neither, as the sidecar's
   LayerCandidate (cowork/coding/skill_layers.py) requires. */
export type SkillLayerWinner =
  | SkillLayerWinnerFields & { readonly layer: 'team'; readonly source_id: string; readonly source_name: string }
  | SkillLayerWinnerFields & { readonly layer: Exclude<SkillLayer, 'team'>; readonly source_id: null; readonly source_name: null };

/* Mirrored as SkillLayerUnavailable in cowork-server's
   cowork/factory/skill_layer_contract.py: a skill above the built-in holds the
   name but can't be read, so a launch that needs it is refused. A team skill
   names its source's display name, and a skill of any other layer names
   none, as the sidecar's SkillUnavailable requires. */
export type SkillLayerUnavailable =
  | { readonly state: 'unavailable'; readonly layer: 'team'; readonly source_name: string }
  | { readonly state: 'unavailable'; readonly layer: Exclude<SkillLayer, 'team'>; readonly source_name: null };

export type SkillLayerState = SkillLayerWinner | SkillLayerUnavailable;

/* Mirrored as SkillLayerAnswer in cowork-server's
   cowork/factory/skill_layer_contract.py: each Factory skill's layer, for one
   Project or for a new one. */
export interface SkillLayerAnswer {
  /* Null for the answer a new Project gets. */
  readonly project_id: string | null;
  /* The Project's name; null for a new Project. */
  readonly project_name: string | null;
  /* TEAM_SOURCES_UNREADABLE when the catalog of team skill sources can't be
     read; `skills` is then empty. */
  readonly error: typeof TEAM_SOURCES_UNREADABLE | null;
  /* Every Factory skill by its slug, such as `kickoff-ticket`. */
  readonly skills: Readonly<Record<string, SkillLayerState>>;
}

/* Mirrored as FactorySkillLayers in cowork-server's
   cowork/factory/skill_layer_contract.py: the answer of
   FACTORY_SKILL_LAYERS_PATH. */
export interface FactorySkillLayers {
  /* Each kind of work's skill slug (KIND_SKILLS in cowork-server's
     cowork/factory/starter_skills.py). */
  readonly kinds: Readonly<Record<WorkKind, string>>;
  /* Each agent's skill slug (AGENT_SKILLS there). */
  readonly agents: Readonly<Record<FlowAgent, string>>;
  /* What a new Project gets: the managed skills, the user's own skills that
     no `projects` field limits, and the built-ins. */
  readonly default: SkillLayerAnswer;
  /* One answer for each Project the person sees, or only the Project the
     read asked for. */
  readonly projects: readonly SkillLayerAnswer[];
}

/* Mirrored as SkillSourceUpdate in cowork-server's
   cowork/factory/skill_layer_contract.py: the answer of
   FACTORY_SKILL_SOURCE_UPDATE_PATH. */
export interface SkillSourceUpdate {
  readonly source_id: string;
  /* The source's display name. */
  readonly name: string;
  /* The revision the source's Projects read. */
  readonly applied_revision: string;
  /* The revision the source's last refresh fetched; it equals
     `applied_revision` when there is no update. */
  readonly available_revision: string;
  /* The unified diff of the source's files from `applied_revision` to
     `available_revision`, empty when they match, cut at the sidecar's
     DIFF_MAX_CHARS (cowork/coding/skill_library.py). */
  readonly patch: string;
  /* True when `patch` was cut. */
  readonly truncated: boolean;
}

/* Mirrored as RecordsDeleteRefusal in cowork-server's
   cowork/factory/contract.py: the `detail` of the records routes' refusals. */
export const RECORDS_DELETE_REFUSALS = ['agent_running', 'unknown_agent'] as const;
export type RecordsDeleteRefusal = (typeof RECORDS_DELETE_REFUSALS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py: the HTTP status
   each refusal of SESSION_RECORDS_PATH comes with. */
export const RECORDS_DELETE_REFUSAL_STATUS: Readonly<Record<RecordsDeleteRefusal, number>> = {
  agent_running: 409, unknown_agent: 404,
};

/* Mirrored as EngineRecordsDeleted.code in cowork-server's
   cowork/coding/control_errors.py. Code's routes answer 409 with this
   ERROR_CODE_HEADER when something would go on with a Codex · MindsHub
   agent whose records were deleted: a turn, a steer, a queued instruction,
   the open of its runtime and a fork. The sidecar's
   refuse_deleted_engine_thread (cowork/factory/records_delete.py) refuses
   them, called from CodingService._submit_turn, steer and queue_turn
   (cowork/coding/service_turns.py) and from RuntimeManager.open_locked and
   fork_thread. The sidecar's worktree reacquire route (WORKTREE_REACQUIRE_PATH
   in src/shared/factory-worktree.ts) answers the same 409 for such an agent.
   The agent's Chat (EngineAgentChat.tsx) says for this refusal that the send
   failed and to start a new agent, and its Resume (ReclaimWorktree in
   WorktreeCheck.tsx) says the same. */
export const ENGINE_RECORDS_DELETED = 'records_deleted';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Desktop main writes this file beside each other store's database when
   Delete all deletes the user's records, and then finishes the restore it
   still owes that store (markStoresForRecordsDelete in
   src/main/pending-records-delete.ts). Each start, before its sidecar serves,
   applies its own store's marker and then the marker of each of the
   account's other stores whose schema stands at the starting build's heads,
   and removes each marker it applied (apply_pending_records_delete_at_start
   in cowork-server's cowork/factory/records_delete.py). A quarantine bucket
   behind those heads is brought to them on a copy, which has the marker
   applied and then takes the bucket's place, unless
   PROCESS_QUARANTINE_BUCKET_ENV names it. A store whose marker says
   `served_again` false is treated as such a bucket. Any other organization's
   store behind them, the account root's included, clears at its own next
   start, and a store newer than the starting build waits for a build that
   knows its schema. Another store also keeps its marker while desktop main
   owes it a restore, and until every engine agent the delete marked there has
   lost its Code task. A marker whose delete fails stays too. Its content is
   pendingRecordsDeleteJson's. */
export const PENDING_RECORDS_DELETE_MARKER = '.pending-records-delete';

/* Mirrored as PendingRecordsDelete in cowork-server's
   cowork/factory/contract.py. `requested_at` is ISO 8601 in UTC, and the
   store deletes the records of the sessions it had by then. `served_again`
   is false for a store under ORGS_FOLDER whose organization the person's
   organizations, read in full, didn't hold at Delete all: no process serves
   that store again, so a start applies its marker as it does a quarantine
   bucket's. The sidecar refuses any other field. */
export interface PendingRecordsDelete {
  readonly user_id: string;
  readonly requested_at: string;
  readonly served_again: boolean;
}

/* The marker's content: whose records the store deletes, when Delete all
   asked, and whether any process serves the store again. */
export function pendingRecordsDeleteJson(userId: string, requestedAt: Date, servedAgain: boolean): string {
  const marker: PendingRecordsDelete = { user_id: userId, requested_at: requestedAt.toISOString(), served_again: servedAgain };
  return JSON.stringify(marker);
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The folder in an
   account's data root that holds each organization's store, `orgs/<id>`,
   quarantine buckets included. The app's src/main/account-data.ts keeps its
   own name for it (ORGS_DIR), and factory-contract.test.ts checks that the two
   match. A start walks it to apply the other stores' records markers. */
export const ORGS_FOLDER = 'orgs';

/* Mirrored in cowork-server's cowork/factory/contract.py. A store's Code
   root, which orgStoreEnv in src/main/account-data.ts sets as
   COWORK_CODING_DIR. Applying a records marker removes a deleted engine
   agent's Code task under it. */
export const STORE_CODING_FOLDER = 'coding';

/* Mirrored in cowork-server's cowork/factory/contract.py. Desktop main names
   a quarantine bucket, the folder a process makes when it can't name the
   account or the organization (resolveAccountRoot and orgStoreRoot in
   src/main/account-data.ts), with this prefix and random hex. A start applies
   the records marker of a bucket in the account's `orgs` folder on a copy
   brought to its build's heads when the bucket is behind them, unless
   PROCESS_QUARANTINE_BUCKET_ENV names it. The app's account-data.ts keeps its
   own QUARANTINE_PREFIX, which factory-contract.test.ts checks against this
   one. */
export const QUARANTINE_PREFIX = '_unresolved-';

/* Mirrored in cowork-server's cowork/factory/contract.py. The variable that
   names this desktop process's own quarantine bucket (QUARANTINE_ACCOUNT in
   src/main/account-data.ts) in every sidecar spawn's environment, whether or
   not that bucket exists (processQuarantineBucketEnv in
   src/main/pending-records-delete.ts). The process can serve that bucket
   again, and the server updater (src/main/server-updater.ts) runs a trial
   start of a new build in the same process and can roll back to the previous
   build, which would refuse a bucket the trial start migrated. So a start
   treats the bucket this variable names like an organization's store: behind
   its build's heads, the bucket keeps its marker for a later start. A sidecar
   started without the variable treats no bucket that way. */
export const PROCESS_QUARANTINE_BUCKET_ENV = 'COWORK_PROCESS_QUARANTINE_BUCKET';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The most UTF-8 bytes one Library page version holds; intake refuses a text
   file over it. */
export const LIBRARY_MAX_BODY_BYTES = 2 * 1024 * 1024;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The most bytes one file in a project's Library folder holds: the sidecar
   reads no larger page image, and refuses a larger pasted image with 413. */
export const LIBRARY_MAX_FILE_BYTES = 10 * 1024 * 1024;

/* Maximum direct entries in one watched Library folder before the sidecar
   stops watching that folder for the rest of its run. Every other folder
   stays watched. Mirrored by cowork-server in cowork/factory/contract.py. */
export const LIBRARY_WATCH_ENTRY_LIMIT = 10_000;

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The sidecar's route that adds a page to the Library. Desktop main adds
   FACTORY_SIGNED_IN_HEADER (src/shared/server-launch.ts) to a POST here, as it
   does to a work item edit (src/main/server-token-listener.ts). */
export const FACTORY_LIBRARY_PAGES_PATH = '/api/v1/factory/library/pages';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   A POST that only reads: its body is the TrayAnchor of a selected passage,
   and it answers PassageWriter. */
export const FACTORY_LIBRARY_PASSAGE_WRITER_PATH = FACTORY_LIBRARY_PAGES_PATH + '/{page_id}/passage-writer';

/** The path that answers who wrote a passage of one page. */
export function passageWriterPath(pageId: string): string {
  return FACTORY_LIBRARY_PASSAGE_WRITER_PATH.replace('{page_id}', encodeURIComponent(pageId));
}

/* The agent that wrote a selected passage. Mirrored as PassageWriter in
   cowork-server's cowork/factory/library_threads.py. */
export interface PassageWriter {
  /* Null when a person wrote it, or no single agent did. */
  readonly session_id: string | null;
}

/** Mirrored in cowork/factory/contract.py. Titles count Unicode code points. */
export const LIBRARY_MAX_TITLE_CHARS = 512;

/* The kind of the event the sidecar appends for each version a session saves
   to a Library page: a report an agent writes, and an agent's change to a
   work item's User story, whose `report_kind` is `user_story`. Mirrored as
   the `kind` of ReportWritten in cowork-server's cowork/factory/events.py,
   which keeps no constant of its own for it. The event's data names the page
   and the version (WrittenVersion in
   src/renderer/cowork/factory/library/pages.ts). */
export const REPORT_WRITTEN_KIND = 'report.written';

/** The same window and store bound the attachment and its page. */
export const FACTORY_LIBRARY_ATTACHMENT_PATH = FACTORY_LIBRARY_PAGES_PATH + '/attachment';

/** A filename check for the selected project. The write still rechecks atomically. */
export const FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH = FACTORY_LIBRARY_ATTACHMENT_PATH + '/availability';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   One level of a project's own Library folder, which the Library list's
   folder group reads as each folder opens. */
export const FACTORY_LIBRARY_FOLDER_TREE_PATH = '/api/v1/factory/library/folder-tree';

/* Mirrored in cowork-server's cowork/factory/contract.py.
   How many of a folder level's own files one read answers when it names no
   `limit`, and the most one read answers. The list reads a long folder a part
   at a time, and a refresh reads each open level's loaded rows again in one
   read, up to the most. */
export const LIBRARY_FOLDER_LEVEL_PART = 200;
export const LIBRARY_FOLDER_LEVEL_MAX = 1_000;

export function isLibraryCreatePath(path: string): boolean {
  return path === FACTORY_LIBRARY_PAGES_PATH || path === FACTORY_LIBRARY_ATTACHMENT_PATH;
}

/*
 * A project's own Library folder, a folder the user keeps that Cowork lists
 * as the project's pages. GET reads it, PATCH saves it, and a POST to the
 * listing looks for new files. A POST to the plan, before the Save, names the
 * top-level files the Save may make the project's own pages, and the PATCH
 * hands over the ones the person picks. Desktop main adds
 * FACTORY_SIGNED_IN_HEADER to the PATCH and both POSTs
 * (src/main/server-token-listener.ts). The limits, the
 * over-limit kinds, the skip reasons and the refusal codes are mirrored under the same names in
 * cowork-server's cowork/factory/contract.py, and the routes in its Factory
 * router; factory-contract.test.ts pins them against the paired sidecar.
 */
export const FACTORY_PROJECT_LIBRARY_FOLDER_PATH = '/api/v1/factory/projects/{project_id}/library-folder';
export const FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH = FACTORY_PROJECT_LIBRARY_FOLDER_PATH + '/listing';
export const FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH = FACTORY_PROJECT_LIBRARY_FOLDER_PATH + '/plan';

/* The most Markdown files, at any depth, a project's Library folder may hold.
   Save refuses a larger folder, and a listing that finds more lists nothing. */
export const LIBRARY_FOLDER_FILE_LIMIT = 50_000;

/* The most image files, at any depth, a listing of a Library folder takes.
   Images never count toward LIBRARY_FOLDER_FILE_LIMIT. Past this limit the
   listing takes no more images and goes on for Markdown files, and its
   skipped files say `too_many_images`. */
export const LIBRARY_FOLDER_IMAGE_LIMIT = 50_000;

/* The most entries of any kind a walk of a Library folder visits before it
   stops. Save refuses such a folder as library_folder_too_many_entries, and a
   listing that visits more lists nothing. */
export const LIBRARY_FOLDER_WALK_ENTRY_LIMIT = 1_000_000;

/* The limit a listing found the saved folder over, the sidecar's
   LibraryFolderLimit. A listing over either limit lists no new file. */
export const LIBRARY_FOLDER_LIMITS = [
  /* More than LIBRARY_FOLDER_FILE_LIMIT Markdown files. */
  'markdown_files',
  /* More than LIBRARY_FOLDER_WALK_ENTRY_LIMIT entries of any kind, however
     few Markdown files. */
  'entries',
] as const;
export type LibraryFolderLimit = (typeof LIBRARY_FOLDER_LIMITS)[number];

/* Why a listing skipped a Markdown or an image file, the sidecar's LibrarySkipReason. */
export const LIBRARY_SKIP_REASONS = [
  /* A Markdown file over LIBRARY_MAX_BODY_BYTES. */
  'too_large',
  /* The sidecar couldn't open or read it. */
  'unreadable',
  /* A name a page can't hold. */
  'name',
  /* An image past LIBRARY_FOLDER_IMAGE_LIMIT. */
  'too_many_images',
] as const;
export type LibrarySkipReason = (typeof LIBRARY_SKIP_REASONS)[number];

/* The most skipped files a listing's answer names. `unlisted_files` still
   counts every one, so it can be larger than the list. */
export const LIBRARY_SKIPPED_FILES_LIMIT = 1000;

/* Why the sidecar refused to save a Library folder, or to list it. Each is a
   409 whose detail is `{ error: <code>, ...extras }` (LibraryFolderRefused). */
export const LIBRARY_FOLDER_REFUSALS = [
  'library_folder_not_found',
  'library_folder_link',
  /* The picked folder is Cowork's data folder, is inside it, or holds it. */
  'library_folder_data_folder',
  /* The picked folder is, is inside, or holds a folder a project's agents
     edit in place: the project's own folder, a folder it lists, a checkout
     with no remote, or, for another project, a folder it lists as an extra
     folder. Save takes a folder over a checkout with a remote, and one of
     the project's own extra folders. */
  'library_folder_project_folder',
  'library_folder_in_use',
  'library_folder_too_large',
  'library_folder_file_exists',
  'library_folder_already_set',
  /* The sidecar may not read the folder or its parent (EACCES, EPERM, or
     macOS privacy protection), on Save or on a listing. */
  'library_folder_unreadable',
  /* The sidecar can't write to the folder, including when the disk is full
     or the owner's quota is exhausted. */
  'library_folder_unwritable',
  /* The walk visited more than LIBRARY_FOLDER_WALK_ENTRY_LIMIT entries. */
  'library_folder_too_many_entries',
  /* An earlier page's file in Cowork's store holds an outside edit Cowork
     can't keep (a link, not UTF-8, too large, unreadable), so Save can't
     copy it. */
  'library_folder_page_file_unkept',
  /* The picked folder is a folder Factory keeps worktrees in, is inside one,
     or holds one: the first root, the _cowork-factory folder of each chosen
     worktrees folder, or a root a worktree recorded. A folder named
     _cowork-factory, or one inside it, counts for any store. */
  'library_folder_worktrees_folder',
  /* The picked folder overlaps a Claude Code memory folder (the default
     or any project's own in any of this build's stores), or Claude Code's
     config folder (the sidecar's own or one a hosted tab ran with). Claude
     Code writes Markdown files there without asking, and a listing would add
     those files as pages every agent in the project reads. The memory folder's PUT
     refuses the same overlap as memory_folder_overlaps_library. */
  'library_folder_memory_folder',
  /* The picked folder is another agent's or tool's config folder, is inside
     one, or holds one: ~/.codex or $CODEX_HOME, ~/.agents, ~/.ssh, ~/.config
     and the rest of the folders a Project's extra folders refuse as
     user_config_folder. Cowork writes each page's file into the Library
     folder, so a page edit would change that agent's settings or skills.
     Claude Code's config folder answers library_folder_memory_folder, which
     the sidecar checks first. */
  'library_folder_agent_config',
  /* Save copies the project's pasted images to images/ in the picked folder,
     so this code and the next three come only while the project has one; the
     same folder saves for a project with no paste. Here the sidecar may not
     write in images/, which is read-only or locked, though the pages could be
     saved. */
  'library_folder_images_read_only',
  /* images in the picked folder is a link. */
  'library_folder_images_link',
  /* images in the picked folder is a file, a FIFO or a socket rather than a
     folder. */
  'library_folder_images_not_a_folder',
  /* A pasted image's name in images/ holds something other than that very
     image with one name: another image, a part-written copy, the image with a
     second name someone made, a link, a folder or a file the sidecar may not
     read. The refusal's path is images/<name>. */
  'library_folder_image_exists',
  /* A pasted image the Save copies, or a folder on the way to it, in Cowork's
     own data folder, where the paste stored it, is one the sidecar may not
     read. The picked folder is fine, and another folder fails the same way. */
  'library_folder_images_unreadable',
  /* A file the Save hands over changed since its plan, or its kind's page was
     written since: the plan read other bytes than the Save's write found. The
     refusal's path is the file's. The window plans the Save again. */
  'library_folder_project_pages_changed',
] as const;
export type LibraryFolderRefusal = (typeof LIBRARY_FOLDER_REFUSALS)[number];

/* What kind of folder a Library folder Save's overlap refusal clashed with,
   as cowork-server's LibraryFolderClashKind names them: a project's own
   folder (its working folder), a folder a project lists, a checkout with no remote
   that a project names, another project's extra folder, or another project's
   Library folder. */
export const LIBRARY_FOLDER_CLASH_KINDS = ['location', 'listed', 'repository', 'extra', 'library'] as const;
export type LibraryFolderClashKind = (typeof LIBRARY_FOLDER_CLASH_KINDS)[number];

/* The project whose folder a picked Library folder overlaps, as its window
   names it, and that folder's absolute path as the sidecar stored it. */
interface LibraryFolderClash {
  readonly project_name: string;
  readonly folder: string;
}

/* A 409's detail, as the sidecar's LibraryFolderRefused sends it, with the
   extras each code carries: the folder the picked one overlaps, its kind,
   its project and whether that project is the one saving; the limit the
   folder went over, LIBRARY_FOLDER_FILE_LIMIT or LIBRARY_FOLDER_WALK_ENTRY_LIMIT;
   or a relative path: where an earlier page or a pasted image would be
   copied, the page whose file Save can't copy, or a handed-over file that
   changed since the plan. The sidecar saves a folder that overlaps the
   project's own working folder or its own extra folder, so only another project's
   Location or extra folder refuses, and only library_folder_in_use names a
   Library folder
   (LibraryFolderRefusal's comments in cowork-server's
   cowork/factory/contract.py). */
export type LibraryFolderRefused =
  | LibraryFolderClash & {
    readonly error: 'library_folder_project_folder';
    readonly folder_kind: 'listed' | 'repository';
    readonly this_project: true;
  }
  | LibraryFolderClash & {
    readonly error: 'library_folder_project_folder';
    readonly folder_kind: 'location' | 'listed' | 'repository' | 'extra';
    readonly this_project: false;
  }
  | LibraryFolderClash & { readonly error: 'library_folder_in_use'; readonly folder_kind: 'library'; readonly this_project: false }
  | { readonly error: 'library_folder_too_large' | 'library_folder_too_many_entries'; readonly limit: number }
  | {
    readonly error: 'library_folder_file_exists' | 'library_folder_page_file_unkept' | 'library_folder_image_exists'
      | 'library_folder_project_pages_changed';
    readonly path: string;
  }
  | { readonly error: Exclude<LibraryFolderRefusal,
    | 'library_folder_project_folder' | 'library_folder_in_use' | 'library_folder_too_large'
    | 'library_folder_too_many_entries' | 'library_folder_file_exists' | 'library_folder_page_file_unkept'
    | 'library_folder_image_exists' | 'library_folder_project_pages_changed'> };

/* The two overlap refusals, which name the folder the picked one overlaps. */
export type LibraryFolderClashRefused = Extract<LibraryFolderRefused, LibraryFolderClash>;

/* The project's own page kinds, as cowork-server's PROJECT_NOTE_KINDS orders
   them: the kinds a top-level README.md, context.md, state.md or log.md can
   take at a Save. */
export const PROJECT_PAGE_KINDS = ['readme', 'context', 'state', 'log'] as const;
export type ProjectPageKind = (typeof PROJECT_PAGE_KINDS)[number];

/* A project page whose file the person handed over from the folder at the
   Save, the sidecar's ProjectPageFile. */
export interface ProjectPageFile {
  readonly path: string;
  readonly kind: ProjectPageKind;
}

/* What started a run over a project's own Library folder: the Save of a
   picked folder, Look for new files, or the sidecar's listing of each saved
   folder at its start. Mirrored in cowork-server's cowork/factory/contract.py. */
export const LIBRARY_FOLDER_RUN_KINDS = ['save', 'look', 'start'] as const;
export type LibraryFolderRunKind = (typeof LIBRARY_FOLDER_RUN_KINDS)[number];

/* Where a run over a project's own Library folder stands. Mirrored in
   cowork-server's cowork/factory/contract.py. */
export const LIBRARY_FOLDER_RUN_PHASES = [
  /* The walk counts the folder's Markdown files (`found`). */
  'finding',
  /* The listing writes a page for each new file (`done` of `total`). */
  'listing',
  /* A Save waits for the file watcher to watch the folder's pages. */
  'watches',
  /* The run ended, with what it listed and left out. */
  'listed',
  /* The run stopped on an error, after `listed` pages, in the phase
     `failed_in` names. */
  'failed',
] as const;
export type LibraryFolderRunPhase = (typeof LIBRARY_FOLDER_RUN_PHASES)[number];

/* The counts every run carries. `id` is a number the sidecar gives each run
   in the order they start. `found` counts the Markdown files the walk found
   so far, `done` the files of `total` the listing has read, and `listed` the
   pages it wrote; a failed run counts only the pages its writes committed.
   `done` counts every file the listing took up, read, skipped or gone, so it
   reaches `total`. `unlisted_files`, `unread_folders` and `skipped_files` are
   set once the run ends, as ProjectLibraryFolderListing names them, and
   `skipped_files` is empty while it goes. */
interface LibraryFolderRunCounts {
  readonly id: number;
  readonly kind: LibraryFolderRunKind;
  readonly found: number;
  readonly done: number;
  readonly listed: number;
  readonly unlisted_files: number;
  readonly unread_folders: number;
  readonly skipped_files: readonly SkippedFile[];
}

/* A run over the project's Library folder, the sidecar's LibraryFolderRun in
   cowork/factory/library_folder_runs.py. `total` is the count of files the
   listing reads, known once the walk ends, so it is null while the run finds
   files and set while it lists or waits for the watches. A failed run names
   the phase it stopped in as `failed_in`, and the refusal it stopped on as
   `reason`, or null for an error no refusal names, such as a full disk. */
export type LibraryFolderRun = LibraryFolderRunCounts & (
  | { readonly phase: 'finding'; readonly total: null; readonly failed_in: null; readonly reason: null }
  | { readonly phase: 'listing' | 'watches'; readonly total: number; readonly failed_in: null; readonly reason: null }
  | { readonly phase: 'listed'; readonly total: number | null; readonly failed_in: null; readonly reason: null }
  | {
    readonly phase: 'failed';
    readonly total: number | null;
    readonly failed_in: LibraryFolderRunPhase;
    readonly reason: LibraryFolderRefusal | null;
  }
);

/* The answer of GET and PATCH, the sidecar's ProjectLibraryFolder. `folder`
   is null while the project keeps its pages in Cowork's data folder, else the
   absolute path as saved. The times are ISO 8601: when the folder was saved,
   last listed, and found over a limit, which a later listing under both
   limits clears. `over_limit` names that limit: `markdown_files` for more
   than `file_limit` Markdown files, `entries` for more than `entry_limit`
   entries of any kind. It is null exactly when `over_limit_at` is. `run` is
   the run over the folder that goes now, or the last one that ended in this
   sidecar, null before the first. A PATCH answers once the folder is saved,
   and the sidecar lists the folder in a run of its own, which the GET
   reports. A Save or a Look while a run goes starts nothing and answers
   that run. */
export interface ProjectLibraryFolder {
  readonly project_id: string;
  readonly folder: string | null;
  readonly saved_at: string | null;
  readonly listed_at: string | null;
  readonly over_limit_at: string | null;
  readonly over_limit: LibraryFolderLimit | null;
  readonly file_limit: number;
  readonly entry_limit: number;
  /* Each project page whose file came from the folder, in PROJECT_PAGE_KINDS order. */
  readonly project_page_files: readonly ProjectPageFile[];
  readonly run: LibraryFolderRun | null;
}

/* One file the person makes the project's page of its kind, as the plan
   offered it, the sidecar's ProjectPageHandOver. */
export interface ProjectPageHandOver {
  readonly path: string;
  readonly sha256: string;
}

/* PATCH's body, the sidecar's ProjectLibraryFolderSave: the absolute path of
   the folder to save, and the files the person hands over, at most one of
   each kind. */
export interface ProjectLibraryFolderSave {
  readonly folder: string;
  readonly hand_over: readonly ProjectPageHandOver[];
}

/* The plan's body, the sidecar's ProjectLibraryFolderPlanRequest. */
export interface ProjectLibraryFolderPlanRequest {
  readonly folder: string;
}

/* A top-level file the Save may hand over, the sidecar's
   ProjectPageFileOffer. `holds_text` is false for a file of only whitespace
   after a byte order mark. `may_take` is false when the project's page of
   the kind is one somebody wrote, which `project_page_path` names and which
   stays; the window shows such a file as an ordinary page. */
export interface ProjectPageFileOffer {
  readonly path: string;
  readonly kind: ProjectPageKind;
  readonly holds_text: boolean;
  readonly sha256: string;
  readonly may_take: boolean;
  readonly project_page_path: string | null;
}

/* The plan's answer, the sidecar's ProjectLibraryFolderPlan, at most one
   offer of each kind, in PROJECT_PAGE_KINDS order. Empty for the folder the
   project already has. */
export interface ProjectLibraryFolderPlan {
  readonly project_page_files: readonly ProjectPageFileOffer[];
}

/* The answer of a listing (Look for new files), the sidecar's
   ProjectLibraryFolderListing: the folder after it, with the count of files the
   listing added as pages. A Look while another run goes lists nothing and
   answers 0 with that run. `unlisted_files` counts the Markdown files the
   listing found and couldn't list: not valid UTF-8, over
   LIBRARY_MAX_BODY_BYTES, a name a page can't hold, or unreadable.
   `unread_folders` counts the folders below the Library folder the sidecar
   couldn't open. A sidecar older than the two counts leaves them out, and the
   desktop reads them as 0. `skipped_files` names the skipped files, sorted
   by path, at most LIBRARY_SKIPPED_FILES_LIMIT of them. A sidecar older than
   the list leaves it out, and the desktop reads it as empty. */
export interface ProjectLibraryFolderListing extends ProjectLibraryFolder {
  readonly listed: number;
  readonly unlisted_files: number;
  readonly unread_folders: number;
  readonly skipped_files: readonly SkippedFile[];
}

/* A Markdown file a listing skipped, the sidecar's SkippedFile: its path
   relative to the Library folder and why it wasn't listed. */
export interface SkippedFile {
  readonly path: string;
  readonly reason: LibrarySkipReason;
}

/*
 * The Library tray. The window adds, lists and removes a page's notes, and
 * resolves a send or takes it back to the tray (Back to tray). Desktop main alone posts a send and its delivery, with the
 * window's proof and the launch's app secret, and types the send's parts into
 * the writer's terminal. A send that desktop main or the sidecar held before
 * any typing waits in desktop main's send queue
 * (src/shared/factory-send-queue.ts), and desktop main posts its release
 * checks and the user's edits of its notes. The
 * paths and limits are mirrored under the same
 * names in cowork-server's cowork/factory/contract.py, and the literals and
 * bodies in cowork/factory/tray_contracts.py; factory-contract.test.ts pins
 * both against the paired sidecar.
 */
export const FACTORY_TRAY_PATH = '/api/v1/factory/library/tray';
export const FACTORY_TRAY_NOTES_PATH = FACTORY_TRAY_PATH + '/notes';
export const FACTORY_TRAY_NOTE_PATH = FACTORY_TRAY_NOTES_PATH + '/{note_id}';
export const FACTORY_TRAY_SEND_PATH = FACTORY_TRAY_PATH + '/send';
export const FACTORY_TRAY_ANTON_RESPONSE_PATH = '/api/v1/responses/factory-tray';
export const FACTORY_TRAY_ATTEMPT_HEADER = 'X-Cowork-Tray-Attempt';
export const FACTORY_TRAY_PREVIEW_PATH = FACTORY_TRAY_PATH + '/preview';
export const FACTORY_TRAY_SENDS_PATH = FACTORY_TRAY_PATH + '/sends';
export const FACTORY_TRAY_DELIVERY_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/delivery';
export const FACTORY_TRAY_RESOLVE_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/resolve';
/* Back to tray: the sidecar returns the notes with `taken_back_by_user` and
   closes the send for good. The window posts it as it posts a Resolve, from
   `typed`, `next_step`, `read` and `answered`; the sidecar refuses it while
   the send is `sending`. */
export const FACTORY_TRAY_TAKE_BACK_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/take_back';
/* A queued send's release check. Desktop main posts a TrayRelease before it
   types a `queued` send, and the sidecar answers a TraySendAnswer from a
   fresh read of the send's own session: `to_type` with the stored parts,
   which moves the send to `sending`; `queued` with a new reason; or `held`
   when its terminal is gone. The sidecar refuses a send that is not queued
   with `send_not_queued`. */
export const FACTORY_TRAY_RELEASE_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/release';
/* The user's Edit of a queued send's notes. Desktop main posts a
   TrayNotesEdit, and the sidecar writes each note's new words to its tray
   note, rebuilds the send's message from its stored lines, and answers the
   TraySendRow. Only on a `queued` send (`send_not_queued`). */
export const FACTORY_TRAY_SEND_NOTES_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/notes';
/* The user's Retry on a `needs_attention` send, or Ask again on a
   `finished_unanswered` one. Desktop main posts a TrayRetry, and the sidecar
   checks every note against the page's head, as Send does, and answers a
   TraySendAnswer under the same send id: `to_type`, `queued` or `held`, or
   the 422 `stale_passage` that returns the notes. Any other state answers
   `send_not_retryable`. */
export const FACTORY_TRAY_RETRY_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/retry';
/* The send of a Proposed send's notes on its recorded go, with a TrayRetry
   body: the user's Send from the Chat composer that holds them, which
   reopens an ended Codex · MindsHub or Anton writer, or desktop main's
   hosted reopen of a writer whose tab is live again. It answers as a Retry
   to a running writer does, and refuses 409 reopen_unavailable, go_used and
   branch_not_held, 409 skill_unavailable and team_sources_unreadable before
   it writes anything (so the go stays unused), and 422 stale_passage. The
   same attempt id replays. */
export const FACTORY_TRAY_REOPEN_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/reopen';

/* A tray route with its `{note_id}` or `{send_id}` filled, encoded as one path segment. */
export function trayNotePath(noteId: string): string {
  return FACTORY_TRAY_NOTE_PATH.replace('{note_id}', () => encodeURIComponent(noteId));
}
export function trayDeliveryPath(sendId: string): string {
  return FACTORY_TRAY_DELIVERY_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function trayResolvePath(sendId: string): string {
  return FACTORY_TRAY_RESOLVE_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function trayTakeBackPath(sendId: string): string {
  return FACTORY_TRAY_TAKE_BACK_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function trayReleasePath(sendId: string): string {
  return FACTORY_TRAY_RELEASE_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function traySendNotesPath(sendId: string): string {
  return FACTORY_TRAY_SEND_NOTES_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export const FACTORY_TRAY_COORDINATOR_PATH = FACTORY_TRAY_SENDS_PATH + '/{send_id}/coordinator';
export function trayCoordinatorPath(sendId: string): string {
  return FACTORY_TRAY_COORDINATOR_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function trayRetryPath(sendId: string): string {
  return FACTORY_TRAY_RETRY_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}
export function trayReopenPath(sendId: string): string {
  return FACTORY_TRAY_REOPEN_PATH.replace('{send_id}', () => encodeURIComponent(sendId));
}

/* The longest message desktop main types into a Claude Code tab; a longer set
   types only the send id, and the writer reads the notes with tray_read. */
export const TRAY_TYPED_MAX_CHARS = 16_000;
export const TRAY_CODEX_ENGINE_MAX_CHARS = 200_000;
export const TRAY_CODEX_TAB_MAX_CHARS = 1_048_576;
/* The most UTF-8 bytes of a Codex tab reopen's prompt, which rides
   `codex resume`'s command line, well under the 1 MiB that macOS allows
   for a process's arguments and environment together. The sidecar stores
   a longer Proposed send to a Codex tab in the tray_read form, whose prompt
   names only the send id, and the writer reads the notes with tray_read. */
export const TRAY_CODEX_TAB_PROMPT_MAX_BYTES = 262_144;

export type TrayRecipientKind = 'writer' | 'coordinator';
export type TrayIntent = 'discuss' | 'start_line';
export type TrayWriterContext = 'same' | 'restarted' | 'ended' | 'unknown';
/* The most code points in one note's text. */
export const TRAY_NOTE_MAX_CHARS = 4_000;
/* The most notes one send carries. */
export const TRAY_SEND_MAX_NOTES = 200;
/* The highest source line a send names for a note. */
export const TRAY_LINE_MAX = 10_000_000;
/* The most prompts a send's answer lists in recent_prompts. */
export const TRAY_RECENT_PROMPTS = 20;
/* A prompt the user submitted, or Claude Code's idle reminder, closes a Claude
   Code tab's open dialog only when the dialog opened at least this long
   before. A prompt queued while a permission dialog's hook was in flight, or
   an idle reminder sent just before a teammate's dialog opened, never closes
   the dialog it raced, and nobody reads a dialog, closes it and submits a
   prompt this fast. */
export const DIALOG_PROMPT_GRACE_SECONDS = 2;
/* A take-back key less than this long after a queued prompt's drained_at
   still counts as before the drain. drained_at is when the sidecar answered
   the turn end's Stop hook, or received any other turn end, and Claude Code
   drains its queue only after its Stop hooks return, which is after that. */
export const TRAY_DRAIN_MARGIN_SECONDS = 2;
/* How long a tray send may stay `sending`, and a `typed` send that no prompt
   holds may go without a `written` report, before the sidecar takes it for
   lost and returns it with `not_delivered`. Desktop main repeats `written`
   well inside it while a dialog that fires no hook holds the message, and
   the window reloads the tray once it passes. */
export const TRAY_SENDING_TIMEOUT_SECONDS = 120;
/* How long a typed tray send or text send may wait for the prompt that
   holds its message before it reads Needs attention, "typed, not sent":
   counted from Cowork's Enter, from the latest `written` report while a
   dialog holds the message, or, for a send typed while the writer's turn
   ran, from that turn's end. A send typed to a writer whose hooks can't
   confirm its prompt gets no such check, and stays `typed`. */
export const TRAY_SUBMIT_CHECK_SECONDS = 30;
/* How long a send may wait in desktop main's send queue, past the later of
   its queuing and the writer's last turn end, before it reads Needs
   attention. A send held because the writer waits on the user (`needs_you`)
   keeps waiting, since that ask waits in the Inbox. */
export const TRAY_QUEUED_CHECK_SECONDS = 600;

/* Where a send stands. `read` is recorded when a prompt the writer submitted
   holds the send's whole message: its send id and every typed part, in order
   (cowork-server's holds_whole_message). A prompt that holds the id with
   only part of the message reads nothing. A prompt that is not queued moves
   the send to `read` at once. A queued prompt (TrayPrompt.queued) leaves it
   `next_step` until the prompt drains, and moves it to `read` at its
   `drained_at`. `read` shows as the writer working on the notes, with no line
   of its own. `next_step` is a send typed while the writer worked. `returned`
   is a send whose notes are back in the tray, with `reason` saying why: the
   sidecar held it, desktop main typed none of it or stopped before Enter,
   Cowork lost track of it (`not_delivered`), or a key of the user's may have
   put its message back in the input before the writer acted on it
   (`taken_back`), as TRAY_REASONS says. A returned
   send whose whole message a later prompt holds, as when the user submits
   what a stopped send left in the input, is read after all, and its notes
   leave the tray.

   `queued` is a send held before Cowork typed any of it: the sidecar keeps
   its message parts and its hold reason (TRAY_HOLD_REASONS), and desktop
   main keeps it in the writer's send queue. A release check that finds the
   writer can take text moves it to `sending`. Desktop main's `removed` or
   `tab_gone` report returns it and closes it for good.

   `needs_attention` is a send that stalled after it left the tray, with a
   reason in TRAY_ATTENTION_REASONS: its notes stay out of the tray, and only
   the user's Retry types it again. `finished_unanswered` is a send whose
   reading turn ended with a Stop and no answer, which the user's Ask again
   types again. Resolve or Back to tray ends either, and a late prompt that
   reads a `typed_not_sent` or `reopen_unconfirmed` send moves it to `read`.

   `proposed` is a send to a writer whose Agents row is Ended: its notes left
   the tray, and nothing types until the user's go reopens the writer
   (TrayReopen). */
export const TRAY_SEND_STATES = [
  'proposed', 'sending', 'queued', 'typed', 'next_step', 'read', 'answered', 'returned', 'resolved', 'needs_attention',
  'finished_unanswered',
] as const;
export type TraySendState = (typeof TRAY_SEND_STATES)[number];
/* The states the Sent tab lists and counts as open, with Resolve and Back to
   tray, and that desktop main's limit of open sends for one tab counts. */
export const TRAY_OPEN_STATES = [
  'proposed', 'sending', 'queued', 'typed', 'next_step', 'read', 'answered', 'needs_attention', 'finished_unanswered',
] as const satisfies readonly TraySendState[];
/* The states the user's Retry (`needs_attention`) and Ask again
   (`finished_unanswered`) type again, under the same send id. */
export const TRAY_RETRY_STATES = ['needs_attention', 'finished_unanswered'] as const satisfies readonly TraySendState[];

/* Why a send typed nothing, or waits in desktop main's send queue.
   The sidecar refuses an unavailable recipient, stale passages, a full engine queue
   or an oversized Codex message with 422. A reason in TRAY_HOLD_REASONS holds
   a hosted send in the queue. `input_not_clear` means the writer's input, by desktop
   main's key counter or its screen check, holds what Cowork must not type
   after, so Send anyway is not offered. The window turns each into its own
   words.

   `not_delivered` means Cowork lost track of the send: desktop main typed
   none of it, the send stayed in `sending` past the sidecar's 120 s, a
   `typed` send no prompt held 120 s after its written report, or the
   writer's launch ended or relaunched while the send sat typed in its input
   or queued under its turn, since Claude Code's input and queue go with its
   process. At a relaunch, a send whose queued prompt drained before the
   launch ended reads instead.

   `taken_back` means desktop main reported a key that may have put the
   send's message back in the input, and the sidecar's rules (cowork-server's
   tray._take_back) took it: Up or Ctrl+P while Claude Code still
   queued the message, or less than TRAY_DRAIN_MARGIN_SECONDS after its
   queue drained; any take-back key on a send still `sending` for a working
   writer, whose typing report hasn't landed, or on a `typed` send no prompt
   holds while the writer works, since a message typed while the turn's own
   UserPromptSubmit hook ran gets no hook until it drains; or the user's Esc
   or Ctrl+C that stopped the send's reading turn before the writer took a
   tool step, with nothing queued, since Claude Code puts that turn's prompt
   back in the input. The sidecar sees no streamed text, so the last also
   returns notes the writer may have read, which errs toward sending them
   twice.

   `taken_back_by_user` means the user took the send back with Back to tray;
   the sidecar closed it for good, so the writer may get the notes twice if
   it already read the message. `stopped_by_hook` means a UserPromptSubmit
   hook of the user's own answered `{"continue": false}` for Cowork's
   message, and Claude Code drew "Operation stopped by hook" instead of
   running it; Claude Code keeps the stopped prompt in the writer's
   conversation, so the sidecar closes the send for good. `open_sends_limit`
   holds a send that would take the writer's tab to more open sends, the ones
   the Sent tab lists with Resolve and Back to tray, than desktop main
   watches for one tab (tray-send.ts's OPEN_SENDS_MAX); Resolve or Back to
   tray on one of them frees one.

   `removed_by_user`, `restarted` and `switched_accounts`
   (TRAY_REMOVED_REASONS) return a queued send that desktop main took out of
   its send queue unsent: the user's Remove, a quit or restart of Cowork, or
   a sign-out or account switch while the send was queued. Each closes the
   send for good.

   The last nine, with `tab_gone`, are a `needs_attention` send's reasons
   (TRAY_ATTENTION_REASONS). */
export const TRAY_REASONS = [
  'needs_you', 'no_input_state', 'stopped', 'unsent_text', 'tab_gone',
  'stale_passage', 'no_writer', 'harness_not_supported', 'queue_full', 'engine_unavailable', 'message_too_long', 'no_coordinator',
  'input_not_clear', 'not_delivered', 'taken_back',
  'writer_paused', 'taken_back_by_user', 'stopped_by_hook', 'open_sends_limit',
  'removed_by_user', 'restarted', 'switched_accounts',
  'typed_not_sent', 'queued_too_long', 'writer_stopped', 'writer_interrupted', 'writer_failed', 'writer_limited',
  'turn_error', 'writer_ended', 'reopen_unconfirmed', 'checkout_unavailable',
] as const;
export type TrayReason = (typeof TRAY_REASONS)[number];
/* Why a send is `needs_attention`. `typed_not_sent`: no prompt held the
   typed message within TRAY_SUBMIT_CHECK_SECONDS. `queued_too_long`: it
   waited in the send queue TRAY_QUEUED_CHECK_SECONDS past the writer's last
   turn end. `tab_gone`: its terminal went away while desktop main typed it.
   The `writer_*` reasons and `turn_error` say how the turn that read the
   notes ended: Cowork's Stop, an Interrupt the user's take-back didn't
   cause or a quit of Cowork, a failure, the usage limit, an error the writer
   reported, or the end of the writer's launch. `reopen_unconfirmed`: a
   Claude Code or Codex tab writer reopened with a Proposed send's notes as
   its prompt, and no prompt read the send within TRAY_SUBMIT_CHECK_SECONDS
   of the reopen; a prompt that reads it later still moves it to `read`. */
export const TRAY_ATTENTION_REASONS = [
  'typed_not_sent', 'queued_too_long', 'tab_gone', 'writer_stopped', 'writer_interrupted', 'writer_failed',
  'writer_limited', 'turn_error', 'writer_ended', 'reopen_unconfirmed',
] as const satisfies readonly TrayReason[];
export type TrayAttentionReason = (typeof TRAY_ATTENTION_REASONS)[number];
/* The reasons desktop main reports with a `queued` delivery. `needs_you`
   and `no_input_state` come from the agent list's fresh read just before
   Cowork types, and only where the screen shows something over the input
   box (tray-send.ts's agentListHold): the writer waits on the user
   (`waitingFor`), or the list reads it busy while the sidecar's answer said
   idle. A box that reads clear or holds text takes neither from the list.
   `no_input_state` also comes at a clear box from a Claude Code tab whose
   hooks don't reach Cowork, while a turn runs that the sidecar's answer
   missed.
   `writer_paused`: factory-m0 paused the writer, so Cowork typed nothing:
   it froze the tab while another agent's Start takes its branch's folder, or
   the code writer's worktree authority is not authorized or did not answer.
   Keys of the user's still waiting to reach the tab hold the send as
   `input_not_clear` instead. `open_sends_limit`: the tab already has as
   many sends in TRAY_OPEN_STATES as desktop main watches for one tab. A
   returned send a resubmit may still read never counts: at most
   TRAY_REOPENABLE_KEPT of them stay open per writer. `stopped`: an older
   item of the writer's send queue waits for Resume after an exit that can
   resume, and a new send waits behind it (send-queue.ts). A report whose
   reason is also in TRAY_HOLD_REASONS queues the send, and one of
   `not_delivered` or `open_sends_limit` returns it. */
export const TRAY_QUEUED_REASONS = [
  'unsent_text', 'input_not_clear', 'not_delivered', 'needs_you', 'no_input_state', 'writer_paused',
  'open_sends_limit', 'stopped',
] as const satisfies readonly TrayReason[];
/* The reasons a `queued` send carries, which its line in the send queue
   names: the writer waits on the user (`needs_you`), takes no text yet
   (`no_input_state`), stopped and waits for Resume (`stopped`), may hold the
   user's unsent text (`unsent_text`), holds a menu, a command or a paste in
   its input (`input_not_clear`), or Factory paused it (`writer_paused`). */
export const TRAY_HOLD_REASONS = [
  'needs_you', 'no_input_state', 'stopped', 'unsent_text', 'input_not_clear', 'writer_paused',
] as const satisfies readonly TrayReason[];
export type TrayHoldReason = (typeof TRAY_HOLD_REASONS)[number];
/* Why desktop main took a queued send out of its queue unsent, which its
   `removed` delivery carries. */
export const TRAY_REMOVED_REASONS = ['removed_by_user', 'restarted', 'switched_accounts'] as const satisfies readonly TrayReason[];
export type TrayRemovedReason = (typeof TRAY_REMOVED_REASONS)[number];
/* The returned sends a resubmit of Cowork's message may still read
   (TraySendRow.closed is false for them while the writer's launch that
   returned them runs): the user's key or a restore put the message back in
   the input, and the user can submit it again. Such a send closes for good
   once a newer send to the same writer carries any of its notes, or when
   the writer holds more than TRAY_REOPENABLE_KEPT of them, oldest first.
   Every other return closes the send for good. */
export const TRAY_REOPENABLE_REASONS = ['taken_back'] as const satisfies readonly TrayReason[];
export const TRAY_REOPENABLE_KEPT = 10;
export type TrayQueuedReason = (typeof TRAY_QUEUED_REASONS)[number];
/* What the writer's screen showed of its turn just before desktop main
   posted a send (TraySendRequest.screen), by claude-screen.ts's
   readScreenTurn. `idle` only on a positive idle sign: "? for shortcuts" in
   a normal-mode footer under an empty input, or the finished turn's row
   right above the input box. `working` only on a positive running sign: the
   running-turn footer or status row. The read's turn is null when the
   screen can't tell, as during a streamed reply in a vim launch or with a
   draft in the input, and desktop main sends no screen read when it can
   tell neither the turn nor the input box (TRAY_SCREEN_BOXES). The sidecar
   reads the turn to end a drained turn that no hook of the writer's
   confirmed, and, under a box that reads `clear` or `text`, to answer the
   writer idle or working. */
export const TRAY_SCREEN_TURNS = ['idle', 'working'] as const;
export type TrayScreenTurn = (typeof TRAY_SCREEN_TURNS)[number];
/* What the writer's screen showed of its input box (TrayScreenRead.box),
   for a Claude Code or Codex tab: it shows, nothing covers it, and it is
   empty (`clear`) or holds text (`text`). A read of anything else, such as
   a dialog or a menu over the box, names no box. */
export const TRAY_SCREEN_BOXES = ['clear', 'text'] as const;
export type TrayScreenBox = (typeof TRAY_SCREEN_BOXES)[number];
/* What the writer's screen showed at the user's take-back key
   (TrayDelivery.evidence), by claude-screen.ts. `queued`: Cowork's message
   still showed queued under the running turn, as its queued rows or "Press
   up to edit queued messages". `fresh`: the screen showed nothing of the
   turn after Cowork's prompt, no text row and no tool row, so the key put
   the prompt back in the input. Desktop main reads both right before the
   key, with Cowork's known message text marking where its prompt entry
   starts and ends (readTakeBackScreen); those two come with the key's own
   time. `restored`: the writer's input box newly held Cowork's message, its
   first line, a note's line, its last line, or a placeholder of one of its
   pasted parts, and not under a "History" label: desktop main's pty host
   watches the box after every chunk its screen mirror parses, from Cowork's
   Enter until the send leaves the open states, with no key needed first
   (restore-watch.ts). Its `at` is when the mirror got the chunk that drew
   the restore, on desktop main's clock. The box must read out of the message
   before the same send reports `restored` again, and when it could hold
   several sends' messages, each open send whose own text shows reports
   (restore-watch.ts). `stopped`: Claude Code drew its "Operation stopped by
   hook" row for Cowork's message after its Enter, because a
   UserPromptSubmit hook of the user's answered `{"continue": false}`; the
   box stays empty. Its `at` is when the mirror got the chunk that drew the
   row. The sidecar returns the send with `stopped_by_hook`. */
export const TRAY_TAKE_BACK_EVIDENCE = ['queued', 'fresh', 'restored', 'stopped'] as const;
export type TrayTakeBackEvidence = (typeof TRAY_TAKE_BACK_EVIDENCE)[number];
/* The `detail` codes of the tray routes' 404, 409 and 422 refusals, beside
   the 422 reasons above. `send_queued` (409) refuses Resolve and Back to tray
   on a `queued` send, so the sidecar never closes a send desktop main may be
   typing. `send_not_queued` (409) refuses a release or a notes edit on a send
   that is not `queued`. `send_not_retryable` (409) refuses Retry or Ask
   again on a send outside TRAY_RETRY_STATES. `work_item_not_found` (404)
   refuses a read of a work item's sends when the work item isn't the
   signed-in account's. `reopen_unavailable`, `go_used` and
   `branch_not_held` (409) refuse FACTORY_TRAY_REOPEN_PATH: the send no
   longer waits on its writer's reopen or has no recorded go, an earlier
   send used that go, or the writer's branch folders can't come back.
   `skill_unavailable` and `team_sources_unreadable` (409) refuse it too,
   before anything is written, so the go stays unused: a skill the writer
   uses is over its size limit or can't be read, or the list of team skill
   sources can't be read. */
export const TRAY_REFUSALS = [
  'not_found', 'request_conflict', 'note_not_in_tray', 'delivery_conflict', 'send_not_open',
  'delivery_pending', 'page_check_failed', 'invalid_argument', 'send_queued', 'send_not_queued',
  'send_not_retryable', 'work_item_not_found', 'reopen_unavailable', 'go_used', 'branch_not_held',
  'skill_unavailable', 'team_sources_unreadable', 'checkout_unavailable',
] as const;
export type TrayRefusal = (typeof TRAY_REFUSALS)[number];
/* The harnesses a page's writer can run, as its launch names them. */
export const TRAY_WRITER_HARNESSES = ['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const;
export type TrayWriterHarness = (typeof TRAY_WRITER_HARNESSES)[number];

/* What desktop main reports after a send's answer said `to_type`, and after
   `written`: `taken_back` at each key, restore or stop row that may have
   taken the message back, `hooks_running` when the writer's screen draws
   Claude Code's "running UserPromptSubmit hooks" row after the message's
   submit, and `hooks_done` when that row clears or a stop or restore row
   resolves it (restore-watch.ts). Claude Code 2.1.337 folds a queued
   message into the running turn only after its UserPromptSubmit hooks end,
   so the sidecar folds no prompt that holds the send while the row shows.
   Neither changes the send.

   On a `queued` send: `queued` with a reason in TRAY_HOLD_REASONS changes
   its reason, `written` follows a release that moved it to `sending`,
   `tab_gone` returns it, and `removed` returns it with a
   TRAY_REMOVED_REASONS reason. The last two close it for good. The sidecar
   refuses `removed` on a send in any other state with `delivery_conflict`. */
export const TRAY_DELIVERY_RESULTS = [
  'written', 'queued', 'tab_gone', 'taken_back', 'hooks_running', 'hooks_done', 'removed',
] as const;
export type TrayDeliveryResult = (typeof TRAY_DELIVERY_RESULTS)[number];
/* How a send's answer reached desktop main. `to_type` names the tab and the
   parts to type. `queued`: the sidecar holds the send, with its parts, and
   desktop main keeps it in its send queue. `held`: the sidecar returned the
   notes with the answer's reason. A native engine answers `started` for a new turn.
   A replay answers `already_dispatched` so the window refreshes Sent. A send
   to an ended writer answers `proposed`: nothing types until the user's go
   reopens the writer (TrayReopen). */
export const TRAY_DELIVERED = ['to_type', 'queued', 'held', 'started', 'already_dispatched', 'proposed'] as const;
export type TrayDelivered = (typeof TRAY_DELIVERED)[number];
/* Where a Proposed send's go stands: `open` until the user's Reopen records
   it, `recorded` until the reopen's launch uses it, then `used`. */
export const TRAY_REOPEN_GOS = ['open', 'recorded', 'used'] as const;
export type TrayReopenGo = (typeof TRAY_REOPEN_GOS)[number];
/* Why a Proposed send's Reopen is off, in the order the sidecar tests them
   (cowork-server's tray_reopen.reopen_of), where the first that holds wins.
   `work_item_closed`: the send's work item is no longer Draft or In
   progress. `task_deleted` and `chat_deleted`: the writer ended because its
   Code task or its Anton chat was deleted. `coordinator_replaced`: the
   writer is a coordinator, and the project's newest coordinator launch
   names another session. These four hold at any go state.
   `conversation_unknown`: the writer is an ended Codex tab whose
   conversation id Cowork never learned. `transcript_missing`: desktop main
   reported the writer's transcript gone before or while this send waited
   on its reopen. It marks this send alone, and the send's go clears it.
   The window keeps Reopen on for it, since its Reopen checks the
   transcript again before it records the go. `branch_folder_removed`: a folder
   of the ended writer's branch was removed. `branch_held`: another agent
   holds the ended writer's branch (TrayReopen.held_by names it). These
   four hold only while the go is not used. `harness_missing`, the writer's
   CLI missing from this laptop, is the window's own off, which the sidecar
   never sends. */
export const TRAY_REOPEN_OFFS = [
  'work_item_closed', 'task_deleted', 'chat_deleted', 'coordinator_replaced', 'conversation_unknown', 'transcript_missing',
  'branch_folder_removed', 'branch_held', 'checkout_unavailable',
] as const;
export type TrayReopenOff = (typeof TRAY_REOPEN_OFFS)[number];
/* Mirrored as TrayReopen: a Proposed send's reopen of its ended writer. The
   go the user's Reopen answers at `opened_seq` (TrayReopenGoAnswer), its
   state, and why Reopen is off. The sidecar sends `off` as null while
   Reopen is on. `held_by` names the agent or agents that hold the writer's
   branch while `off` is `branch_held`, and is null otherwise. */
export interface TrayReopen {
  readonly ask_id: string;
  readonly opened_seq: number;
  readonly go: TrayReopenGo;
  readonly off?: TrayReopenOff | null;
  readonly held_by?: string | null;
}
/* Mirrored as TrayReopenGoAnswer: the window's Reopen, the answer it posts
   to the send's `writer_reopen` ask, at /api/v1/factory/asks/{ask_id}/answer. */
export interface TrayReopenGoAnswer {
  readonly decision: 'reopen';
  readonly opened_seq: number;
}
/* A typed part is the user's words, typed as keys; a pasted part is a fenced
   passage of the page's text, typed as one bracketed paste. */
export const TRAY_PART_KINDS = ['typed', 'pasted'] as const;
export type TrayPartKind = (typeof TRAY_PART_KINDS)[number];

/* The anchor a note keeps, as cowork-server's library_contracts.Anchor and the
   reader's anchorResolver.ts hold it. */
export interface TrayAnchor {
  readonly page_id: string;
  readonly version: number;
  readonly block_line: number;
  readonly quote: string;
  readonly end_quote: string | null;
  readonly prefix: string;
  readonly suffix: string;
  readonly block_id?: null;
}

/* Mirrored as TrayNoteCreate. A highlight has no `note`. */
export interface TrayNoteCreate {
  readonly page_id: string;
  readonly anchor: TrayAnchor;
  readonly note: string | null;
  readonly request_id: string;
}

/* Mirrored as TrayNote and TrayNoteList. */
export interface TrayNote {
  readonly note_id: string;
  readonly page_id: string;
  readonly project_id: string;
  readonly anchor: TrayAnchor;
  readonly note: string | null;
  readonly created_at: string;
}
/* Mirrored as TrayWriter: the page's writer, from the page record and its
   launch. */
export interface TrayWriter {
  /* A note to this original writer on its Done item takes the tray Reopen path.
     Older sidecars omit the field. */
  readonly closed_item_reopen?: boolean;
  readonly state?: SessionState | null;
  readonly session_id: string;
  readonly agent_name: string;
  readonly harness: TrayWriterHarness;
}
/* Mirrored as TrayReturned: the page's latest return that gave back a note
   still in the tray, by when it returned (cowork-server's _last_return).
   A send the tray took for lost after a newer send went out still names it.
   The notes list names none when the tray is empty, or when every returned
   send's notes went out again or were removed. */
export interface TrayReturned {
  readonly send_id: string;
  readonly agent_name: string;
  readonly reason: TrayReason;
  readonly returned_at: string;
  /* The notes the returned send carried when it was made. */
  readonly note_count: number;
}
export interface TrayNoteList {
  readonly coordinator?: TrayWriter | null;
  readonly notes: readonly TrayNote[];
  readonly writer: TrayWriter | null;
  readonly returned: TrayReturned | null;
}

/* Mirrored as TraySendNote and TraySendRequest: each note as the reader
   resolved it on the page's head just before Send. */
export interface TraySendNote {
  readonly note_id: string;
  readonly resolved_version: number;
  readonly line: number;
  /* The note's number in the tray, as the user saw it at Send, from 1. The
     message names the passage by it, so the writer's answer can too. */
  readonly number: number;
}
/* Mirrored as TrayScreenRead: what desktop main's mirror of one hosted tab
   read of its turn and its input box. The sidecar ignores a read of any
   session other than the writer it resolves for the page. `turn` is null
   when the screen shows no positive sign of its turn. `box` says the tab's
   input box shows with nothing over it, empty or with text in it
   (TRAY_SCREEN_BOXES). The sidecar then answers its writer `idle` or
   `working` from the turn, whatever its own record of the agent says, so
   desktop main's read of the prompt decides whether the send types: a draft
   in the box holds it as `unsent_text`. A Claude Code writer whose hooks
   aren't known to reach the sidecar answers `no_input_state` in place of `working`,
   since no hook would hold Cowork's Enter off a permission dialog that its
   running turn opens. The box changes nothing while the writer is stopped,
   gone, stopping, or in its trust, approval or setup states, nor at a usage
   limit until its stored reset time has passed.
   Absent reads as null. */
export interface TrayScreenRead {
  readonly session_id: string;
  readonly turn: TrayScreenTurn | null;
  readonly box?: TrayScreenBox | null;
}
/* Mirrored as TrayThreadReply in cowork-server's cowork/factory/tray_contracts.py.
   Only the current line comes from the reader. The sidecar uses the thread's
   saved anchor and binds a single send to the request id. */
export interface TrayThreadReply {
  readonly thread_id: string;
  readonly revision: number;
  readonly version: number;
  readonly line: number;
  readonly text: string;
  readonly to: TrayRecipientKind;
  readonly to_explicit?: boolean;
  readonly request_id: string;
}
export interface TraySendRequest {
  readonly page_id: string;
  readonly to: TrayRecipientKind;
  readonly intent?: TrayIntent;
  readonly summary?: string | null;
  readonly notes: readonly TraySendNote[];
  /** Main generates the transport attempt after validating the renderer's reply. */
  readonly thread_reply?: TrayThreadReply & { readonly handoff_attempt?: string };
  /* Null when the screen reads neither: no mirror, or a screen with no
     positive sign of its turn and something over its input box. */
  readonly screen: TrayScreenRead | null;
}

/* Mirrored as TrayPart, TrayPrompt and TraySendAnswer. */
export interface TrayPart {
  readonly kind: TrayPartKind;
  readonly text: string;
}
/* One of the writer's prompts. `at` is when the sidecar answered its hook,
   an aware time on the same machine clock as desktop main, so it never falls
   before the Enter that submitted it. `digest` is promptDigest of its text
   (claude-submit-text.ts): 64 lowercase hex characters. `queued` says Claude
   Code queued the prompt under a running turn, where Up or Ctrl+P can take
   it back into the input: its `turn.started` came while an earlier turn of
   the same launch ran, or it carries a `prompt_id` that an earlier prompt or
   turn end of the launch carried, as under a lead turn a teammate's message
   started or in the window while the turn's Stop hooks run (an orphan
   prompt). Only the writer's own hooks and Cowork's Stop place a turn
   (cowork-server's tray_turns), so the agent list's turns never do.
   That includes the drained turn: a turn end that finds prompts no
   main-agent tool step folded runs them at once as one turn of its own,
   with a new prompt id and no UserPromptSubmit, which ends at the launch's
   next main-agent turn end. A turn end under a new prompt id while a prompt
   is queued, as Ctrl+X Ctrl+S makes (it backgrounds the running tool and
   runs the queue under a new id), drains it too, and a new-id prompt joins
   an orphan's drained turn. A drained turn no hook of the writer's confirmed
   ends as a phantom when a send's screen read says `idle` more than
   TRAY_DRAIN_MARGIN_SECONDS after it opened.
   `drained_at` is the aware time of the turn end the queued prompt left the
   queue at: the one that drained it into a turn of its own, or the one that
   ended the turn a main-agent tool step folded it into. After it, Up recalls
   history instead. It is null while none has come, and for a prompt that is
   not queued. A turn end is a Stop's or an Interrupt's `turn.ended`, a
   StopFailure's `failed` or `limit.reached`, a `stopped` event, which
   Cowork's Stop button records, or the sidecar's own end of a drained turn
   that never ran. A Stop's time is when the sidecar answered its hook, and
   every other end's is when the sidecar received it. */
export interface TrayPrompt {
  readonly at: string;
  readonly digest: string;
  readonly queued: boolean;
  readonly drained_at: string | null;
}
export interface TraySendAnswer {
  readonly anton_attempt_id?: string;
  readonly send_id: string;
  readonly session_id: string;
  readonly agent_name: string;
  readonly harness: TrayWriterHarness;
  readonly conversation_id?: string;
  readonly project_id?: string;
  readonly delivered: TrayDelivered;
  /* Set with `queued`, from TRAY_HOLD_REASONS, and with `held`. */
  readonly reason: TrayReason | null;
  /* Set with `to_type` only. */
  readonly writer_state: 'idle' | 'working' | null;
  /* The message, with `to_type` and with `queued`; empty with `held`. */
  readonly parts: readonly TrayPart[];
  readonly inline: boolean;
  /* The writer answered an ask in its tab since its latest prompt, so a lone
     digit in its input may be that dialog's answer, not a draft. Set with
     `to_type` only. */
  readonly asked_since_prompt: boolean;
  /* The writer's latest prompts, newest first, at most TRAY_RECENT_PROMPTS.
     Empty unless the answer is `to_type`. */
  readonly recent_prompts: readonly TrayPrompt[];
  /* Set only with `proposed`. */
  readonly reopen?: TrayReopen;
}

/* Mirrored as TrayReopenRequest: desktop main's reopen of an ended hosted
   writer with a Proposed send's notes (HOSTED_TAB_REOPEN_PATH). `notes` are
   the send's notes the reader found again on the version it showed at the
   user's Reopen, as a Retry carries them (TrayRetry.notes), at most
   TRAY_SEND_MAX_NOTES. The other fields are the relaunch's own
   (RelaunchRequest), whose intent the sidecar sets to `reopen`. */
export interface TrayReopenRequest {
  readonly send_id: string;
  readonly harness_version: string | null;
  readonly telemetry: TelemetryChoice;
  readonly shell_effort_override?: ClaudeEffortLevel | null;
  readonly first_run_setup?: boolean;
  readonly notes: readonly TrayRetryNote[];
}

/* Mirrored as TrayReopenAnswer: how to start the reopened writer's process,
   and its send, which stays `proposed`: its parts are the prompt, after `--`
   for Claude Code and behind the conversation's id for `codex resume`. */
export interface TrayReopenAnswer {
  readonly launch: RelaunchAnswer;
  readonly send: TraySendAnswer;
}

export type HostedTraySendAnswer = TraySendAnswer & { readonly harness: 'claude_code' | 'codex_tab' };

/* Mirrored as TrayStaleNotes: the 422 stale_passage body. */
export interface TrayStaleNotes {
  readonly notes: readonly string[];
}

/* Mirrored as TrayDelivery. `reason` is required with `queued`, from
   TRAY_QUEUED_REASONS, and with `removed`, from TRAY_REMOVED_REASONS, and
   refused with any other result. `at` is the
   aware time of the user's take-back key, required with `taken_back` and
   refused with any other result. `entered_at` is the aware time just before
   desktop main wrote Cowork's Enter, required with `written` and refused
   with any other result. The sidecar returns the send with reason
   `taken_back` under the rules TRAY_REASONS gives, and answers any other
   send as it stands. A `read` send keeps a key that came at or after its
   `entered_at`, since Claude Code 2.1.337 puts the prompt back in the input
   at an Esc 50 to 300 ms after Enter, before the prompt's hook reaches
   anyone, and the Interrupt that ends its reading turn returns it when that
   stop puts the prompt back in the input. `evidence` is what the writer's
   screen showed at the take-back key, allowed only with `taken_back` and
   null when the screen couldn't tell. With evidence the sidecar returns the
   send whatever its time rules say, and with `restored` from any open
   state, `answered` included. Desktop main reports every take-back key,
   with or without evidence. A prompt whose hook the relay started before a
   key's `at` (the `started_at` cowork-hook.ts adds to each hook's body)
   never reads the send that key returned. */
export interface TrayDelivery {
  readonly anton_attempt_id?: string | null;
  readonly recipient_session_id?: string | null;
  readonly result: TrayDeliveryResult;
  /* Required when `result` is `queued` or `removed`. */
  readonly reason: TrayQueuedReason | TrayRemovedReason | null;
  /* When the user's take-back key reached desktop main, or with `restored`
     or `stopped` evidence when its mirror first drew the restore or the
     stop row; for `hooks_running` and `hooks_done`, when its mirror first
     drew the hooks row or saw it resolved. Required for those three results
     and refused with any other. */
  readonly at: string | null;
  /* When desktop main pressed Cowork's Enter; required with `written` only. */
  readonly entered_at: string | null;
  /* What the writer's screen showed (TRAY_TAKE_BACK_EVIDENCE); allowed with
     `taken_back` only. A report on a closed send (TraySendRow.closed)
     answers the send as it stands, and only ends the turn of the prompt
     that holds its message when the evidence says Claude Code runs nothing
     of it. */
  readonly evidence: TrayTakeBackEvidence | null;
  /* The user's Send now typed the queued send, which counts one `redirect`
     intervention. Allowed with `written` only. Absent reads as false, the
     sidecar's default, so a delivery that isn't a Send now's `written`
     leaves it out. */
  readonly send_now?: boolean;
  /* The typing stopped after Cowork's first key reached the terminal, so
     some of Cowork's words may sit in the writer's input: the sidecar
     returns the send with its reason rather than queue it. Allowed with
     `queued` only. Absent reads as false, the sidecar's default, so a report
     of a hold before any key leaves it out. */
  readonly after_keys?: boolean;
  /* Cowork typed into a running turn that the sidecar's answer said was
     idle: its own agent list or screen read the turn. The sidecar then keeps
     the send as typed at a working writer, so it reads `next_step`. Allowed
     with `written` only, and left out otherwise. */
  readonly writer_state?: 'working';
}

/* Mirrored as TraySendRowNote: one note of a queued send, for Edit and Copy
   as Markdown. `note` is the user's words, null for a highlight, and `line`
   is the source line the send names for the note's passage. */
export interface TraySendRowNote {
  readonly note_id: string;
  readonly anchor: TrayAnchor;
  readonly note: string | null;
  readonly line: number;
}

/* One passage in send order, with the version and line the reader sent it from. */
export interface TraySentPassage extends TraySendNote {
  readonly anchor: TrayAnchor;
}

/* Mirrored as TraySendRow and TraySendList. */
export interface TraySendRow {
  /* Present for a reply composed in a Library thread. */
  readonly thread_id?: string | null;
  readonly harness?: TrayWriterHarness;
  readonly to?: TrayRecipientKind;
  readonly intent?: TrayIntent;
  readonly send_id: string;
  readonly page_id: string;
  readonly project_id: string;
  readonly session_id: string;
  readonly agent_name: string;
  readonly state: TraySendState;
  readonly reason: TrayReason | null;
  readonly note_count: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly read_at: string | null;
  readonly answered_at: string | null;
  readonly resolved_at: string | null;
  readonly reply: string | null;
  readonly answered_version: number | null;
  /* Only the page's Sent list includes the passages. The delivery watch
     and mutation responses omit them. */
  readonly passages?: readonly TraySentPassage[];
  /* The sidecar closed the send for good: it is `resolved`, or `returned`
     for a reason outside TRAY_REOPENABLE_REASONS (Back to tray,
     `stopped_by_hook`, `not_delivered`, `tab_gone` or a hold before any
     typing), or `returned` in a launch of the writer's that has since
     ended, or a newer send to the writer carried one of its notes, or the
     writer held more than TRAY_REOPENABLE_KEPT returned sends that may
     still read. No later prompt, restore, key report or Stop changes it.
     Desktop main watches a send from its `written` report until this is
     true, and keeps reporting its prompt for the turns alone until that
     prompt has left the box and the queue (TrayDelivery.evidence). */
  readonly closed: boolean;
  /* The send's notes in its note order, only while it is `queued`; empty in
     every other state. */
  readonly notes: readonly TraySendRowNote[];
  /* The page's work item when the send was made, or null for a page on no
     work item. */
  readonly work_item_id: string | null;
  /* The notes the send carried, in their order, in every state: what a work
     item's Activity shows as the comment. A note the user removed from the
     tray after the send came back leaves this list, so it can hold fewer
     notes than `note_count`. */
  readonly sent_notes: readonly TraySendRowNote[];
  /* The text the send typed, its stored message parts joined, while
     `sent_notes` holds fewer notes than `note_count`; null while it holds
     them all, and for a send that typed no message. */
  readonly sent_message: string | null;
  /* Set only while the send is `proposed`. */
  readonly reopen?: TrayReopen;
  /* The message the composer's Send of a Proposed send would deliver now to
     its Codex · MindsHub or Anton writer, which the sidecar builds from the
     notes the send still carries. Absent in every other state and for any
     other harness. */
  readonly reopen_message?: string;
}
export interface TraySendList {
  readonly sends: readonly TraySendRow[];
}

/* Mirrored as TrayRelease: desktop main's body for a queued send's release
   check. `screen` is the writer's screen read, as TraySendRequest.screen
   carries it, or null when the screen reads neither its turn nor its box.
   `send_now` is the user's Send now or Send anyway: the sidecar answers
   `to_type` whatever the writer's state, except while the writer waits on the user (`needs_you`)
   under a read that names no box (TrayScreenRead.box), waits for Resume
   (`stopped`), or its terminal is gone. `attempt_id` names the release
   attempt (TRAY_RELEASE_ATTEMPT_ID_PATTERN): desktop main makes one for each
   release and posts it again while it doesn't know how the release came
   out (no answer, or one it couldn't read). The sidecar answers a repeat of
   the attempt that moved the send to `sending`, while nothing typed it yet
   (no delivery result, no `entered_at`, no reading turn), with `to_type` and
   the stored parts again and starts no new clock. Any other release of a
   send that isn't `queued` answers `send_not_queued`. Absent reads as null,
   the sidecar's default. */
export interface TrayRelease {
  readonly recipient_session_id?: string | null;
  readonly screen: TrayScreenRead | null;
  readonly send_now: boolean;
  readonly attempt_id?: string | null;
}

/* Mirrored as TrayRetry: desktop main's body for the user's Retry or Ask
   again. `attempt_id` names the try as a release's does, and the sidecar
   answers a repeat of the try that moved the send to `sending`, while
   nothing typed it yet, with `to_type` and the stored parts again. */
/* Mirrored as TrayRetryNote: one note a send carries, as the reader found
   it again on the page's head just before the user's Retry or Ask again. */
export interface TrayRetryNote {
  readonly note_id: string;
  readonly resolved_version: number;
  readonly line: number;
}

export interface TrayRetry {
  readonly screen: TrayScreenRead | null;
  readonly attempt_id: string;
  /* The send's notes the reader found on the version it shows, so a version
     saved since the send leaves a passage the reader still finds sendable.
     A note left out keeps the version the send carried it from. */
  readonly notes: readonly TrayRetryNote[];
}

/* A release attempt's id (TrayRelease.attempt_id), which desktop main makes:
   `ra_` and 32 lowercase hex digits. */
export const TRAY_RELEASE_ATTEMPT_ID_PATTERN = /^ra_[0-9a-f]{32}$/;

/* Mirrored as TrayNoteEdit and TrayNotesEdit: the user's Edit of a queued
   send's notes. Each `note_id` names one of the send's notes, and `note` is
   its new words, at most TRAY_NOTE_MAX_CHARS code points, or null for a
   highlight. The quotes stay as the send holds them. */
export interface TrayNoteEdit {
  readonly note_id: string;
  readonly note: string | null;
}
export interface TrayNotesEdit {
  readonly notes: readonly TrayNoteEdit[];
}

/* Mirrored as TraySendChangedData in cowork-server's cowork/factory/events.py:
   the data of a `tray_send.changed` event, whose envelope names the writer's
   session and the page's work item. */
export interface TraySendChangedData {
  readonly send_id: string;
  readonly page_id: string;
  readonly state: TraySendState;
  readonly reason: TrayReason | null;
  readonly note_count: number;
}

/* Mirrored as SendRecordChangedData in cowork-server's
   cowork/factory/events.py: the data of a `send_record.changed` event, which
   the sidecar writes at each move of a record that exists: desktop main's
   writes, the sidecar's checks and joins, and the user's Resolve. The
   envelope names the session the text went to. */
export interface SendRecordChangedData {
  readonly record_id: string;
  readonly box: SendBox;
  readonly state: SendRecordState;
  readonly reason: SendRecordReason | null;
}

/*
 * Send records. A text send is the user's text that desktop main types into
 * a hosted tab from Chat or the coordinator's panel. Desktop main makes each
 * record's id and writes the record, with the window's proof, as the text
 * waits in its send queue, types, or leaves the queue. The sidecar keeps the
 * text while the record is `queued`, and after it left the queue unsent
 * (`tab_gone` or `removed`) until a box takes the words back (the taken
 * route). Only `written` drops the text. The literals and bodies are
 * mirrored under the same names in cowork-server's
 * cowork/factory/send_record_contracts.py, and the paths under the same
 * names in its cowork/factory package; factory-contract.test.ts pins both
 * against the paired sidecar.
 */
export const FACTORY_SEND_RECORDS_PATH = '/api/v1/factory/send-records';
/* The route that writes a record: a PUT of a SendRecordWrite, answered with
   a SendRecordAnswer. Without the window's proof it answers 403 and records
   nothing. */
export const FACTORY_SEND_RECORD_PATH = FACTORY_SEND_RECORDS_PATH + '/{record_id}';
/* A box took a closed record's words back: a POST with no body, behind the
   window's proof and scoped to the owner as the PUT is. The sidecar sets
   the record's `taken_at` the first time and drops its text, and answers
   the SendRecordRow. A record still `queued` answers 409
   `send_record_queued`, an unknown or malformed id 404 `not_found`, and a
   record already taken answers as it stands. */
export const FACTORY_SEND_RECORD_TAKEN_PATH = FACTORY_SEND_RECORD_PATH + '/taken';
/* The user's Resolve of a `needs_attention` or `finished_unanswered` record:
   a POST with no body, behind the window's proof and scoped to the owner as
   the PUT is. The sidecar moves the record to `resolved`, drops its text and
   answers the SendRecordRow; a record already resolved answers as it
   stands, and any other state answers 409 `send_record_not_open`. */
export const FACTORY_SEND_RECORD_RESOLVE_PATH = FACTORY_SEND_RECORD_PATH + '/resolve';
/* The start read: the owner's `queued` tray sends, with their notes, the
   `queued` send records nothing typed, with their text, and the closed
   records whose words no box took (QueuedSends). The sidecar first closes,
   as `written`, each `queued` record whose prompt its hook already matched
   (`typed_at`). Desktop main reads it at the first sidecar ready of each
   store in an app run, and never after a sidecar-only restart. */
export const FACTORY_QUEUED_SENDS_PATH = '/api/v1/factory/queued-sends';

/* The send record route with its `{record_id}` filled, encoded as one path segment. */
export function sendRecordPath(recordId: string): string {
  return FACTORY_SEND_RECORD_PATH.replace('{record_id}', () => encodeURIComponent(recordId));
}
export function sendRecordTakenPath(recordId: string): string {
  return FACTORY_SEND_RECORD_TAKEN_PATH.replace('{record_id}', () => encodeURIComponent(recordId));
}
export function sendRecordResolvePath(recordId: string): string {
  return FACTORY_SEND_RECORD_RESOLVE_PATH.replace('{record_id}', () => encodeURIComponent(recordId));
}

/* The method of each sidecar route desktop main's send queue calls
   (send-queue.ts), by the queue's name for the call. The paired contract
   test reads each route's method from the sidecar. */
export const SEND_QUEUE_ROUTES = {
  release: { method: 'POST', path: FACTORY_TRAY_RELEASE_PATH },
  retry: { method: 'POST', path: FACTORY_TRAY_RETRY_PATH },
  deliver: { method: 'POST', path: FACTORY_TRAY_DELIVERY_PATH },
  editNotes: { method: 'POST', path: FACTORY_TRAY_SEND_NOTES_PATH },
  writeRecord: { method: 'PUT', path: FACTORY_SEND_RECORD_PATH },
  takeRecord: { method: 'POST', path: FACTORY_SEND_RECORD_TAKEN_PATH },
  resolveRecord: { method: 'POST', path: FACTORY_SEND_RECORD_RESOLVE_PATH },
  records: { method: 'GET', path: FACTORY_SEND_RECORDS_PATH },
  queuedSends: { method: 'GET', path: FACTORY_QUEUED_SENDS_PATH },
} as const;

/* A send record's id, which desktop main makes: `rec_` and 32 lowercase hex
   digits. */
export const SEND_RECORD_ID_PATTERN = /^rec_[0-9a-f]{32}$/;
/* The most characters a text send carries, counted in code points as the
   sidecar's model counts them: TRAY_TYPED_MAX_CHARS, the longest message
   desktop main types. */
export const SEND_RECORD_TEXT_MAX_CHARS = TRAY_TYPED_MAX_CHARS;

/* The box a text send came from: Chat's own box (`chat_view`) or the
   coordinator's panel (`dock`), whose words go back there when the send
   leaves the queue unsent; or a fixed line desktop main supplies, which no
   box takes back: a Deliver now or Continue click on held mail
   (`mail_delivery`), a Sign off whose agent's own work goes on after it
   (`sign_off_delivery`), the approval or Keep planning of a Codex tab
   writer's plan (`plan_delivery`), the Create that asks the
   project's coordinator to prepare the new work item
   (`coordinator_prepare`), Capture's Add or Add and open that asks it to
   suggest picks for the new to-do (`coordinator_suggest`), a kept card's Ask
   again or Answer (`kept_ask`), and Report to {agent} on a sub-session
   (`sub_session_report`). The sidecar builds the last two's lines
   (SIDECAR_LINE_BOXES). */
export const SEND_BOXES = [
  'chat_view', 'dock', 'mail_delivery', 'sign_off_delivery', 'plan_delivery', 'coordinator_prepare', 'coordinator_suggest',
  'kept_ask', 'sub_session_report',
] as const;
export type SendBox = (typeof SEND_BOXES)[number];
/* Mirrored as SIDECAR_LINE_BOXES in cowork-server's
   cowork/factory/send_record_contracts.py. The boxes whose line the sidecar
   builds: their queued write carries no text, and the record's answer names
   the line to type. */
export const SIDECAR_LINE_BOXES = ['kept_ask', 'sub_session_report'] as const satisfies readonly SendBox[];
/* The states desktop main writes. `queued` waits in desktop main's send
   queue. `written` is typed; its text's SHA-256 and length mark the turn
   whose prompt holds it as the user's typed words. `tab_gone` and `removed`
   left the queue unsent, and keep the text until a box takes the words back
   (FACTORY_SEND_RECORD_TAKEN_PATH). */
export const SEND_RECORD_WRITE_STATES = ['queued', 'written', 'tab_gone', 'removed'] as const;
export type SendRecordWriteState = (typeof SEND_RECORD_WRITE_STATES)[number];
/* Where a send record stands: the states desktop main writes, and the ones
   the sidecar moves a `written` record to after its typing. `read`: a prompt
   of the writer's held the text. `answered`: its reading turn answered,
   with the turn's reply, which Chat and the coordinator's panel both show,
   or for the panel also with a message to the user or a work item change
   card. `needs_attention` stalled, with a reason
   in SEND_RECORD_ATTENTION_REASONS. `finished_unanswered`: the reading turn
   ended with a Stop and no answer. A record keeps its text from `queued`
   until it is `answered` or `resolved` (SEND_RECORD_TEXT_STATES), so Retry
   or Ask again, a `queued` write of the same text, can type it again. */
export const SEND_RECORD_STATES = [
  'queued', 'written', 'tab_gone', 'removed', 'read', 'answered', 'needs_attention', 'finished_unanswered',
  'resolved',
] as const;
export type SendRecordState = (typeof SEND_RECORD_STATES)[number];
/* The states Retry or Ask again, a `queued` write, and Resolve take a
   record from. */
export const SEND_RECORD_RETRY_STATES = ['needs_attention', 'finished_unanswered'] as const satisfies readonly SendRecordState[];
/* The states the list of a session's records after their typing returns
   (GET FACTORY_SEND_RECORDS_PATH?session_id=…, a SendRecordList, behind the
   desktop's bearer and scoped to the owner), which the box that sent them
   shows, oldest first. */
export const SEND_RECORD_AFTER_STATES = [
  'written', 'read', 'needs_attention', 'finished_unanswered',
] as const satisfies readonly SendRecordState[];
/* The states whose record keeps its text for a later Retry or Ask again. */
export const SEND_RECORD_TEXT_STATES = [
  'queued', 'written', 'read', 'needs_attention', 'finished_unanswered',
] as const satisfies readonly SendRecordState[];
/* A record's reason: why a `queued` record waits, the same hold reasons as
   TRAY_HOLD_REASONS or `writer_working`, a plan's line that waits for the
   writer's turn to end; or why a `removed` record left the queue, the same
   as TRAY_REMOVED_REASONS, `not_delivered`: its typing stopped after
   Cowork's first key reached the terminal, so it never types again, or
   `not_due`: the sidecar removed a plan's line that a revised plan, a new
   turn or another conversation made stale. */
export const SEND_RECORD_REASONS = [
  'needs_you', 'no_input_state', 'stopped', 'unsent_text', 'input_not_clear', 'writer_paused', 'writer_working',
  'removed_by_user', 'restarted', 'switched_accounts', 'not_delivered', 'not_due',
  'typed_not_sent', 'queued_too_long', 'writer_stopped', 'writer_interrupted', 'writer_failed', 'writer_limited',
  'turn_error', 'writer_ended',
] as const satisfies readonly (TrayReason | 'writer_working' | 'not_due')[];
export type SendRecordReason = (typeof SEND_RECORD_REASONS)[number];
/* Why a record is `needs_attention`, as TRAY_ATTENTION_REASONS names them
   for a tray send; a record whose terminal is gone closes `tab_gone`, and a
   record never reopens a writer, so it never reads `reopen_unconfirmed`. */
export const SEND_RECORD_ATTENTION_REASONS = [
  'typed_not_sent', 'queued_too_long', 'writer_stopped', 'writer_interrupted', 'writer_failed', 'writer_limited',
  'turn_error', 'writer_ended',
] as const satisfies readonly SendRecordReason[];
export type SendRecordAttentionReason = (typeof SEND_RECORD_ATTENTION_REASONS)[number];
/* The `detail` codes of the send record routes' refusals, which the sidecar
   also puts in ERROR_CODE_HEADER: `not_found` (404) for an unknown session
   or one the owner doesn't hold, `send_record_closed` (409) for a write on a
   record no longer `queued` that doesn't repeat its final state,
   `invalid_argument` (422) for a body that breaks SendRecordWrite's rules,
   `harness_not_supported` (422) for a session that runs neither
   `claude_code` nor `codex_tab`, and `send_record_queued` (409) for a take
   of a record still `queued`, and `send_record_not_open` (409) for a
   Resolve of a record outside SEND_RECORD_RETRY_STATES. */
export const SEND_RECORD_REFUSALS = [
  'not_found', 'send_record_closed', 'invalid_argument', 'harness_not_supported', 'send_record_queued',
  'send_record_not_open',
] as const;
export type SendRecordRefusal = (typeof SEND_RECORD_REFUSALS)[number];

/* Mirrored as SendRecordWrite: desktop main's body for a record write. The
   first write sets the record's session and box, and every later write must
   repeat them. A `queued` write creates the record or updates a queued one
   (the first write, a release check, or an Edit with new text) and answers
   the writer's fresh state for the session. `written` drops the text, and
   `tab_gone` and `removed` close the record and keep the text until a box
   takes it. A write on a record
   that is no longer `queued` answers the record as it stands when it repeats
   the record's final state. */
export interface SendRecordWrite {
  readonly mail_batch_id?: string | null;
  /* The answered sign-off whose line a `sign_off_delivery` record types,
     or the kept card whose line a `kept_ask` record types: required with a
     queued write of those boxes, and refused otherwise. */
  readonly ask_id?: string | null;
  /* The kept card's Ask again or Answer: required with a queued write of
     `kept_ask`, and refused otherwise. */
  readonly kept?: KeptLine | null;
  /* The work item or to-do whose line a `coordinator_prepare` or
     `coordinator_suggest` record types: required with a queued write of
     those boxes, and refused otherwise. */
  readonly work_item_id?: string | null;
  /* A `queued` write with `retry` on a record in SEND_RECORD_RETRY_STATES
     is the user's Retry or Ask again, and carries the record's text. */
  readonly state: SendRecordWriteState;
  /* The hosted tab's Cowork session id. */
  readonly session_id: string;
  readonly box: SendBox;
  /* 1 to SEND_RECORD_TEXT_MAX_CHARS code points; required with `queued`
     of every box but SIDECAR_LINE_BOXES, whose line the sidecar builds, and
     refused otherwise. */
  readonly text: string | null;
  /* Only with `removed`, and then required, from TRAY_REMOVED_REASONS or
     `not_delivered`. */
  readonly reason: SendRecordReason | null;
  /* The writer's screen read, as TrayRelease.screen; only with `queued`. */
  readonly screen: TrayScreenRead | null;
  /* With `queued`, the user's Send now or Send anyway asks for a `to_type`
     answer as TrayRelease.send_now does. With `written`, a Send now counts
     one `redirect` intervention, on the record's first move to `written` only. */
  readonly send_now: boolean;
  /* When desktop main pressed Cowork's Enter, an aware time; required with
     `written`, refused otherwise. */
  readonly entered_at: string | null;
  /* The user's Retry or Ask again, only with `queued`. The release check
     writes `queued` again each second for an item still in the queue, so
     without it a `queued` write on a record in SEND_RECORD_RETRY_STATES
     answers the record as it stands, with no `delivered`. */
  readonly retry: boolean;
  /* As TrayDelivery.writer_state: Cowork typed into a running turn that the
     sidecar's answer said was idle. Allowed with `written` only, and left
     out otherwise. */
  readonly writer_state?: 'working';
}

/* Mirrored as SendRecordRow and SendRecordList: one text send as the
   sidecar keeps it. */
export interface SendRecordRow {
  readonly record_id: string;
  readonly session_id: string;
  readonly agent_name: string;
  readonly box: SendBox;
  readonly state: SendRecordState;
  readonly reason: SendRecordReason | null;
  /* The text, while the record is `queued`, and while a `tab_gone` or
     `removed` record waits for a box to take it. */
  readonly text: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly written_at: string | null;
  /* When a box took the words of a closed record back, or null. */
  readonly taken_at: string | null;
  /* When a prompt of the writer's held the text, when its turn answered,
     and when the user resolved the record. */
  readonly read_at: string | null;
  readonly answered_at: string | null;
  readonly resolved_at: string | null;
}
export interface SendRecordList {
  readonly records: readonly SendRecordRow[];
}

/* Mirrored as SendRecordAnswer: the record write's answer. `delivered` is
   set for a `queued` write that leaves the record queued (`queued`, with
   the record's new reason) or ready to type (`to_type`), and null for every
   other write, a `queued` write whose writer's terminal is gone included,
   which moves the record to `tab_gone`. `writer_state`, `asked_since_prompt`
   and `recent_prompts` carry what TraySendAnswer carries with `to_type`. */
export interface SendRecordAnswer {
  readonly record: SendRecordRow;
  readonly delivered: 'to_type' | 'queued' | null;
  readonly harness: 'claude_code' | 'codex_tab';
  readonly writer_state: 'idle' | 'working' | null;
  readonly asked_since_prompt: boolean;
  /* The writer's latest prompts, newest first, at most TRAY_RECENT_PROMPTS. */
  readonly recent_prompts: readonly TrayPrompt[];
}

/* Mirrored as QueuedSends: the start read's answer. `records` are the
   `queued` records nothing typed (`typed_at` unset). `returned` are the
   owner's `tab_gone` and `removed` records that still keep their text, which
   no box took, oldest first. */
export interface QueuedSends {
  readonly tray: readonly TraySendRow[];
  readonly records: readonly SendRecordRow[];
  readonly returned: readonly SendRecordRow[];
}

/* Desktop main and cowork/factory/contract.py share the stop command routes.
   Only desktop main can obtain a command or report a harness observation. */
export const STOP_NOW_PATH = '/api/v1/factory/agents/stop';
export const STOP_ALL_NOW_PATH = '/api/v1/factory/agents/stop-all';
export const STOP_READY_PATH = '/api/v1/factory/agents/stop-ready';
export const STOP_OBSERVATION_PATH = '/api/v1/factory/agents/stop-observation';
export const STOP_SESSION_ID_MAX_CHARS = 255;
/* Mirrored as StopHow in cowork-server's cowork/factory/contract.py. "now" is
   Stop, which sends the stop key at once; "wrap_up" is Pause, which lets the
   running turn end and has the agent write its resume card before it stops. */
export const STOP_HOWS = ['now', 'wrap_up'] as const;
export type StopHow = typeof STOP_HOWS[number];
/* Mirrored as WRAP_UP_TEXT in cowork-server's cowork/factory/contract.py.
   Desktop main types it once into an agent's terminal after its running turn
   ends. The sidecar recognizes the wrap-up turn by this exact text, so it stays
   English and never enters a locale catalog. */
export const WRAP_UP_TEXT = 'Write your resume card, then stop.';

/* Values mirrored by StopCommand and StopObservation in cowork.factory.stop_commands.
   An Anton command names its conversation in harness_session_id and the turn's
   run in engine_turn_id. */
export const STOP_HARNESSES = ['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const;
export type StopHarness = typeof STOP_HARNESSES[number];
/* `typed_not_sent` is a wrap-up's alone: some of its text may sit in the
   agent's box with no Enter, and pressing it back out left the box holding
   something. `process_settled`: Cowork is done with the process of a
   coordinator that already stopped. It ended the process, found none to end,
   or kept one for the user's unsent text. */
export const STOP_OBSERVATION_OUTCOMES = [
  'authorized', 'force_authorized', 'dispatched', 'forced', 'no_row', 'dialog', 'force_offered',
  'unconfirmed', 'awaiting_confirmation', 'stopped', 'typed_not_sent', 'process_settled',
] as const;
export type StopObservationOutcome = typeof STOP_OBSERVATION_OUTCOMES[number];
/* Mirrored as StopObservation.reason in cowork.factory.stop_commands, which
   takes it only on an `unconfirmed` receipt for a wrap-up. `draft`: the
   user's own input in the agent's box refused or stopped the wrap-up's
   typing, so the row says the wrap-up waits for it. */
export const STOP_OBSERVATION_REASONS = ['draft'] as const;
export type StopObservationReason = typeof STOP_OBSERVATION_REASONS[number];

/* Mirrored as StopRequest in cowork.factory.stop_commands: Stop's and
   Pause's body for one agent. A wrap-up takes neither `force` nor
   `interrupt_pending`. */
export interface StopRequest {
  readonly session_id: string;
  /** A Stop chosen while closing this work item, bound to its confirmed launch. */
  readonly close_work_item_id?: string;
  readonly close_operation_id?: string;
  readonly how?: StopHow;
  readonly force: boolean;
  readonly interrupt_pending: boolean;
}

/* Mirrored as StopAllRequest in cowork.factory.stop_commands. An empty body
   is the Stop in Pause all's dialog. */
export interface StopAllRequest {
  readonly how?: StopHow;
}

/* Mirrored as StopObservation in cowork.factory.stop_commands: one receipt
   desktop main reports for a claimed stop. */
export interface StopObservation {
  readonly session_id: string;
  readonly attempt_id: string;
  readonly outcome: StopObservationOutcome;
  readonly at: string;
  readonly watching?: boolean;
  readonly reason?: StopObservationReason;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Desktop main POSTs what `claude agents --json` lists for the Claude Code
   processes it launched, each matched to its tab by pid, with the dialog
   that blocks each agent on its tab's screen, and the sidecar answers the
   current turn of each live tab that had a row. A session id
   stays within STOP_SESSION_ID_MAX_CHARS. */
export const AGENT_VIEW_PATH = '/api/v1/factory/agent-view';
/* Mirrored in cowork-server's cowork/factory/contract.py. The most
   sessions one agent-view post lists. */
export const AGENT_VIEW_SESSIONS_MAX = 256;
/* Mirrored in cowork-server's cowork/factory/contract.py. The longest
   waiting_for one row carries. Desktop main cuts it at this many UTF-16 code
   units, which is never more code points, and keeps the text well-formed. */
export const AGENT_VIEW_WAITING_FOR_MAX_CHARS = 200;
/* Mirrored in cowork-server's cowork/factory/contract.py as
   AgentViewStatus. The statuses `claude agents --json` reports, which a row's
   `status` carries as they are. */
export const AGENT_VIEW_STATUSES = ['busy', 'waiting', 'idle'] as const;
export type AgentViewStatus = typeof AGENT_VIEW_STATUSES[number];

export interface AgentViewRow {
  readonly status: AgentViewStatus;
  readonly waiting_for: string | null;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The longest tool
   label, and the longest agent name, one screen read carries. Desktop main
   cuts each at this many UTF-16 code units and keeps the text well-formed,
   as it cuts waiting_for. */
export const AGENT_VIEW_SCREEN_TOOL_MAX_CHARS = 200;
/* Mirrored in cowork-server's cowork/factory/contract.py as
   AgentViewScreenDialog. The dialog that blocks the agent on its tab's
   screen (claude-screen.ts's readScreenDialog): Claude Code's tool
   permission dialog, or a dialog that is neither that nor one Factory
   handles elsewhere or leaves alone on purpose. Desktop main posts
   `unreadable` only while the session's row reads `waiting` for something
   other than "dialog open", or while the row doesn't read `waiting` for
   "dialog open" and the last screen the sidecar accepted for the session in
   its launch was a dialog of the same shape, with the same first row or the
   same row over its first choice (AgentViewSession.screen). */
export const AGENT_VIEW_SCREEN_DIALOGS = ['permission', 'unreadable'] as const;
export type AgentViewScreenDialog = typeof AGENT_VIEW_SCREEN_DIALOGS[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. What desktop main
   read off a Claude Code tab's screen mirror at the poll. */
export interface AgentViewScreen {
  readonly dialog: AgentViewScreenDialog;
  /* The label Claude Code draws for the tool a permission dialog asks about,
     as "Bash" or "Claude Docs — Create doc, tab, or comment", or the part of
     an MCP tool's label a narrow window left, "…" included, as "rec4-srv —
     Publish V…"; null when the screen shows none desktop main can read, and
     always for `unreadable`. */
  readonly tool: string | null;
  /* The name Claude Code draws in a permission dialog's header for the
     teammate or subagent that asks, as "worker3" for " Edit file · from the
     worker3 agent"; null for the agent's own dialog, when the header is off
     the screen, and always for `unreadable`. */
  readonly agent: string | null;
  /* Whether the dialog's header row, the tool's title row that carries
     " · from the worker3 agent" for another agent's dialog, was on the
     screen, so `agent` was read off it. false when the header is off the
     top, as for a dialog taller than a short window, when it holds
     " · from" but no name desktop main can read, as one cut with "…", or
     when the window cut it with "…" before a whole " · from the <name>
     agent" could show, as " Bash command · fr…" or " Bash comm…", where a
     null `agent` says only that the name couldn't be read, not that the
     dialog is the agent's own; false always for `unreadable`. Desktop main sends it on
     every reading; the sidecar reads a reading without it as true. */
  readonly header_shown?: boolean;
}

export interface AgentViewSession {
  readonly session_id: string;
  readonly launch_seq: number;
  readonly pid: number;
  /* When desktop main learned the process's pid, ISO 8601 with its offset. */
  readonly spawned_at: string;
  /* null: the list had no row with this pid. */
  readonly row: AgentViewRow | null;
  /* The dialog that blocks the agent. Desktop main posts a `permission`
     reading whatever the row says. It posts an `unreadable` reading when
     the row reads `waiting` with waiting_for other than "dialog open", and
     when the row doesn't read `waiting` for "dialog open" and the last
     screen the sidecar accepted (answered 200) for this session in this
     launch was a dialog, `permission` or `unreadable`, of the same shape
     (claude-screen.ts's readDialogShape and sameDialogShape: the same first
     row or the same row over the first choice), so a dialog already on the
     screen keeps posting through a redraw while the row lags; any other
     `unreadable` reading, a dialog of another shape included, posts null.
     null: desktop main read the screen and no dialog that blocks the agent
     shows, or, with screen_lost, the tab has no screen to read. Left out:
     this one read timed out or threw, or Claude Code's transcript view,
     which it draws over the whole screen, hid any dialog under it
     (claude-screen.ts's coveringViewShows), and the sidecar keeps its last
     reading. */
  readonly screen?: AgentViewScreen | null;
  /* true, with a null screen: the tab has no screen to read for as long as
     its pty host lasts (no mirror, a dropped mirror or a host that is
     gone). Left out otherwise, which the sidecar reads as false, so a null
     screen without it means desktop main read the screen and found no
     dialog. */
  readonly screen_lost?: boolean;
}

export interface AgentViewRequest {
  /* When the poll started, ISO 8601. */
  readonly polled_at: string;
  readonly sessions: readonly AgentViewSession[];
}

export interface AgentViewTurn {
  readonly session_id: string;
  readonly turn_index: number | null;
  readonly harness_session_id: string | null;
}

export interface AgentViewAnswer {
  readonly sessions: readonly AgentViewTurn[];
}

/* Mirrored in cowork/factory/contract.py; cowork/factory/start_box.py
   defines the request, proposal answer and receipt served at these routes. */
export const FACTORY_WORK_ITEMS_PATH = '/api/v1/factory/work-items';

export const WORK_ITEM_FINDINGS_SYNC_PATH = `${FACTORY_WORK_ITEMS_PATH}/{work_item_id}/findings-sync` as const;
export const WORK_ITEM_FINDINGS_RESOLVE_PATH = `${WORK_ITEM_FINDINGS_SYNC_PATH}/resolve` as const;
export const WORK_ITEM_FINDINGS_RETRY_PATH = `${WORK_ITEM_FINDINGS_SYNC_PATH}/retry` as const;
export const FINDINGS_SYNC_STATES = ['local', 'needs_consent', 'stopped', 'pending', 'synced', 'conflict', 'unavailable'] as const;

/** Identity returned by the sidecar for the Linear issue and account the user sees. */
export interface FindingsSyncTarget {
  readonly owner_user_id: string;
  readonly project_id: string;
  readonly work_item_id: string;
  readonly page_id: string;
  readonly issue_id: string;
  readonly workspace_id: string;
  readonly viewer_id: string;
  readonly connection: string;
  readonly team: string;
  readonly ticket: string;
  readonly ticket_url: string;
}

export interface FindingsSyncState {
  readonly page_id: string;
  readonly state: typeof FINDINGS_SYNC_STATES[number];
  readonly destination: FindingsSyncTarget | null;
  readonly document_url: string | null;
  readonly last_synced_at: string | null;
  readonly error: string | null;
  readonly common_version: number | null;
  readonly conflict_version: number | null;
}

export interface FindingsSyncConsent {
  readonly enabled: boolean;
  readonly destination?: FindingsSyncTarget | null;
}

export interface FindingsSyncResolution {
  readonly action: 'apply' | 'discard';
  readonly destination: FindingsSyncTarget;
  readonly common_version: number;
  readonly conflict_version: number;
}

/* Mirrored in cowork-server's cowork/factory/contract.py, with the page in
   cowork/factory/schemas.py. GET one work item's events with a `seq` above
   `after`, oldest first, at most `limit` (1 to WORK_ITEM_EVENTS_MAX_LIMIT)
   a page. The work item's events are its own and those of its member
   sessions that name no work item, as the snapshot counts them, of every
   kind but `usage.request` and the chat kinds an agent's page reads. With
   `epoch`, a store on another epoch answers 409 `cursor_stale`, and so does
   an `after` past the newest event. An unknown work item, or another
   account's, answers 404 `work_item_not_found`. */
export const WORK_ITEM_EVENTS_PATH = `${FACTORY_WORK_ITEMS_PATH}/{work_item_id}/events` as const;
export const WORK_ITEM_EVENTS_MAX_LIMIT = 500;
/* Mirrored in cowork-server's cowork/factory/work_item_events.py. The kinds
   the events route leaves out: each model request's usage, and the chat
   kinds an agent's page reads by its session. */
export const WORK_ITEM_EVENTS_LEFT_OUT = [
  'usage.request', 'turn.started', 'turn.ended', 'tool.used', 'compacted', 'conversation.started',
] as const;

/* One event as the stream serves a frame's data, with the fields a work
   item's page reads. `at` is when its producer recorded it, and `harness`
   the session's harness, null for an event of no session. */
export interface WorkItemEvent {
  readonly seq: number;
  readonly kind: string;
  readonly at: string;
  readonly session_id: string | null;
  readonly work_item_id: string | null;
  readonly harness: string | null;
  readonly source: string;
  /* The person whose agent or window the event came from. */
  readonly user_id?: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/* The events route's answer, read in one transaction: `as_of_seq` is the
   store's newest `seq`, which a later read passes as `after`, and `more`
   says a matching event follows the last item. */
export interface WorkItemEventsPage {
  readonly items: readonly WorkItemEvent[];
  readonly as_of_seq: number;
  readonly epoch: number;
  readonly more: boolean;
}

/* POST a work item's next agent by hand, with the window's proof: 201 with
   the next-agent ask it opened, or 200 with the one already open for that
   agent. A refusal answers `{"error": code}`, with `ask_id` on `ask_open`,
   and an unknown work item 404 `work_item_not_found`. */
export const WORK_ITEM_NEXT_AGENT_PATH = `${FACTORY_WORK_ITEMS_PATH}/{work_item_id}/next-agent` as const;

/* A settled Deny on the current writer. Echo the opening the user saw so
   that an action cannot silently apply to a later retry. */
export interface DeniedDraftPr {
  readonly session_id: string;
  readonly ask_id: string;
  readonly opened_seq: number;
}

export interface DeniedDraftPrRequest {
  readonly ask_id: string;
  readonly opened_seq: number;
  /* Required for another attempt by the writer, absent for Review. */
  readonly note?: string;
}

export interface NextAgentRequest {
  readonly flow_agent: FlowAgent;
  readonly denied_draft_pr?: DeniedDraftPrRequest;
}

export interface NextAgentReceipt {
  readonly ask_id: string;
}

/* Why the route opened no ask: no current flow session (not_open), an agent
   outside the kind's flow (invalid_agent, a 422), neither the current agent
   nor the one after it (wrong_agent), another hand-off ask of the current
   agent waits (ask_open), the ended card's Rerun can't run because its
   session's records were deleted (redo_session_unavailable), a recorded go
   isn't used yet (go_pending), the current agent still runs
   (agent_running), Start work's draft isn't signed off, so the agent
   after it can't start (sign_off_required), the current agent was signed
   off with its draft PR due and hasn't handed off since, so the agent after
   it waits for that hand-off (draft_pr_due), Plan was signed off with the
   work item's Linear ticket due and the ticket can still be created
   (SnapshotWorkItem.takes_linear_ticket), so Build waits for the ticket
   (linear_ticket_due), or no person has approved yet a stop that the current
   agent's skill declares, whether the agent reported it or not, so the agent
   after it can't start (skill_stop_due). Mirrored as the Literal
   NextAgentRefusalCode in cowork-server's cowork/factory/contract.py, in the
   same order, which types NextAgentRefusal's `error`: the route answers the
   gate's and the ended card's own refusals as one of these codes. */
export const NEXT_AGENT_REFUSALS = [
  'not_open', 'invalid_agent', 'wrong_agent', 'ask_open', 'redo_session_unavailable', 'go_pending', 'agent_running',
  'sign_off_required', 'draft_pr_due', 'linear_ticket_due', 'skill_stop_due',
] as const;
export type NextAgentRefusalCode = (typeof NEXT_AGENT_REFUSALS)[number];

export interface NextAgentRefusal {
  readonly error: NextAgentRefusalCode;
  readonly ask_id?: string;
}

/* Mirrored in cowork-server's cowork/factory/router.py (open_gate) and
   cowork/factory/handoffs.py (GateRequest). POST a work item's manual gate,
   with the window's proof. `sign_off` opens a sign-off ask for the current
   agent, which keeps running, and `next_agent` hands on to the agent after
   it. 201 names the ask in `gate_ask_id`. A refusal answers
   `{"detail": code}`: 422 for `invalid_argument`, 409 for every other code,
   and 404 `work_item_not_found`. */
export const WORK_ITEM_GATE_PATH = `${FACTORY_WORK_ITEMS_PATH}/{work_item_id}/gate` as const;
export const GATE_KINDS = ['next_agent', 'sign_off'] as const;

export interface GateRequest {
  readonly kind: (typeof GATE_KINDS)[number];
}

export interface GateReceipt {
  readonly gate_ask_id: string;
}

/* Why a sign-off by hand opened no ask: the current agent already has a
   hand-off ask open, or a recorded go isn't used yet, and the 409 names
   neither (gate_open); its latest sign-off was answered Sign off
   (signed_off); the work item has no current agent (not_open); the current
   agent's launch is not the work item's step (wrong_agent); the step takes
   no sign-off, such as Answer's (invalid_argument, a 422); or no person has
   approved yet a stop that the current agent's skill declares, whether the
   agent reported it or not (skill_stop_due). */
export const SIGN_OFF_REFUSALS = ['gate_open', 'signed_off', 'not_open', 'wrong_agent', 'invalid_argument', 'skill_stop_due'] as const;
export type SignOffRefusalCode = (typeof SIGN_OFF_REFUSALS)[number];

/* The codes of an Inbox entry's New line. Mirrored as NewLineCode in
   cowork-server's cowork/factory/inbox_new.py, which decides which events
   mark an entry New. The `factoryInbox` catalogs hold each code's text under
   `newLine.<code>`. */
export const INBOX_NEW_LINE_CODES = [
  'ask.permission.command', 'ask.permission.file_write', 'ask.permission.network', 'ask.permission.tool',
  'ask.question', 'ask.plan_review', 'ask.next_agent', 'ask.next_agent_final', 'ask.next_agent_ended', 'ask.next_agent_sent_back', 'ask.sign_off', 'ask.skill_stop', 'ask.reaches_people',
  'ask.draft_pr', 'ask.linear_ticket', 'ask.linear_sub_issues', 'ask.linear_update',
  'trust_pending', 'setup_pending', 'waiting', 'report.findings', 'report.plan', 'report.answer',
  'pr.opened', 'pr.merged', 'pr.closed', 'ci.failing', 'ci.passing_again', 'part.done', 'part.failed',
  'failed', 'interrupted', 'resume_needed', 'mail.stopped', 'mail.loop_stopped', 'mail.permission_class',
  'notes_answered', 'reminder_due', 'stopped_by',
] as const;
export type InboxNewLineCode = (typeof INBOX_NEW_LINE_CODES)[number];

/* A New line's values, mirrored as NewLineParams in cowork-server's
   cowork/factory/inbox_new.py. The sidecar leaves out each value it has
   none of. The window names an agent by its flow agent's label. */
export interface InboxNewLineParams {
  readonly agent?: FlowAgent;
  readonly other_agent?: FlowAgent;
  /* With `agent` or `other_agent` a session, its number on the work item, as
     in "Session 2". */
  readonly agent_number?: number;
  readonly other_agent_number?: number;
  /* A permission's command, path, host or tool, a Reaches other people
     ask's action, the branch a draft PR ask pushes, or the Linear issue a
     sub-issues ask adds to or an update ask changes. */
  readonly target?: string;
  /* The repository, as owner/name, that a draft PR ask opens its PR on. */
  readonly repo?: string;
  readonly summary?: string;
  readonly number?: number;
  readonly checks?: readonly string[];
  readonly part?: string;
  /* The label a skill declares for the stop it asks about. */
  readonly step?: string | null;
  readonly count?: number;
  /* A trust_pending line's waiting folder, by its path, sent only for a
     folder the Project's trust question can't answer, which the agent's row
     names by its path. */
  readonly folder?: string;
  /* For a trust_pending line's folder inside a repository's checkout: the
     name the window shows for that checkout, its
     ClaudeTrustWaitFolder.inside_name, which is the Project's repository
     whose folder it is, or the checkout's last part. */
  readonly inside?: string;
  /* With stopped_by: the user id of the person who stopped the agent, who
     isn't its author. */
  readonly stopped_by?: string;
}

/* One New Inbox entry, as the snapshot's `unread` lists it. Mirrored as
   UnreadEntry in cowork-server's cowork/factory/inbox_new.py. The snapshot
   lists an entry only while its mark is above its read point
   (marked_seq > last_read_seq). */
export interface UnreadEntry {
  /* The work item's ID. */
  readonly entry_key: string;
  readonly last_read_seq: number;
  readonly unread_reason: InboxNewLineCode;
  readonly unread_params: InboxNewLineParams;
  readonly marked_seq: number;
}

/* The window's Inbox writes, served by cowork-server's
   cowork/factory/inbox_routes.py, which mirrors each body. Opening a work
   item posts WorkItemReadRequest to the read route, which answers 204. The
   window reports the agents whose page is in view with InboxInViewReport,
   answered with 204. Remind me later puts WorkItemSnoozeRequest, answered
   with the updated work item. */
export const FACTORY_WORK_ITEM_READ_PATH = '/api/v1/factory/work-items/{work_item_id}/read';
export const FACTORY_INBOX_IN_VIEW_PATH = '/api/v1/factory/inbox/in-view';
export const FACTORY_WORK_ITEM_SNOOZE_PATH = '/api/v1/factory/work-items/{work_item_id}/snooze';

export interface WorkItemReadRequest {
  /* The seq through which the user has seen the entry: the snapshot's, the
     entry's mark when that is newer, or the Start receipt's `last_seq`. */
  readonly through_seq: number;
}

export interface InboxInViewReport {
  /* The agent sessions whose page is the shown view of a visible pane while
     Factory is the picked mode. */
  readonly session_ids: readonly string[];
}

export interface WorkItemSnoozeRequest {
  /* When the work item comes back, in ISO 8601 with an offset; null clears
     the reminder. */
  readonly until: string | null;
}

/* The snooze route's refusals, each in `detail` with its status: a reminder
   on a done, dropped or combined work item, and a time more than 60 seconds
   past or more than 365 days ahead. A null `until` always clears. */
export const WORK_ITEM_SNOOZE_REFUSAL_STATUS = { work_item_closed: 409, until_out_of_range: 422 } as const;
export type WorkItemSnoozeRefusal = keyof typeof WORK_ITEM_SNOOZE_REFUSAL_STATUS;

export function isWorkItemSnoozeRefusal(value: unknown): value is WorkItemSnoozeRefusal {
  return typeof value === 'string' && Object.hasOwn(WORK_ITEM_SNOOZE_REFUSAL_STATUS, value);
}

/* Mirrored in cowork-server's cowork/factory/contract.py. GET reads a
   Project's extra folders, the folders outside the Project that its agents
   may read and write, and PUT (Save) replaces the whole list. The go check
   and the relaunch hand them to desktop main as `extra_folders`. */
export const FACTORY_PROJECT_EXTRA_FOLDERS_PATH = '/api/v1/factory/projects/{project_id}/extra-folders';
/* Mirrored in cowork-server's cowork/factory/contract.py. GET reads a
   Project's Shared context setting, and PATCH turns it on or off. While it
   is on, every agent of the Project reads the Project's README, Context and
   State pages and the other agents' notes and findings
   (cowork/factory/shared_context.py). */
export const FACTORY_PROJECT_SHARED_CONTEXT_PATH = '/api/v1/factory/projects/{project_id}/shared-context';

/* Mirrored as SharedContext and SharedContextWrite in cowork-server's
   cowork/factory/shared_context.py. */
export interface ProjectSharedContext {
  readonly project_id: string;
  readonly enabled: boolean;
}

export interface ProjectSharedContextWrite {
  readonly enabled: boolean;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. GET reads the names
   of the Claude Code sessions on this computer that a Project's Claude Code
   agents may message with SendMessage, and PUT (Save) replaces the whole
   list. A Project with no list answers an empty one. */
export const FACTORY_PROJECT_MESSAGE_SESSIONS_PATH = '/api/v1/factory/projects/{project_id}/message-sessions';

/* Mirrored as a file of the same name in cowork-server's
   cowork/factory/api_markers: a sidecar that serves the route above and
   SEND_GATE_PATH. */
export const MESSAGE_SESSIONS_MARKER = 'message-sessions';

/* Mirrored in cowork-server's cowork/factory/contract.py. The most names one
   Project lists, and the longest name, in Unicode code points. */
export const MESSAGE_SESSIONS_MAX = 16;
export const MESSAGE_SESSION_NAME_MAX_CHARS = 100;
/* Mirrored in cowork-server's cowork/factory/contract.py. The character that
   stands for any text in a listed name, which holds at most one, and the
   fewest characters a name holds beside it, spaces not counted. */
export const MESSAGE_SESSION_WILDCARD = '*';
export const MESSAGE_SESSION_WILDCARD_MIN_CHARS = 3;

/* Mirrored as MessageSessionRefusalCode in cowork-server's
   cowork/factory/contract.py. Why Save refused the list. too_many: more than
   MESSAGE_SESSIONS_MAX names. empty: a name of spaces alone. too_long: a name
   longer than MESSAGE_SESSION_NAME_MAX_CHARS. invalid_characters: a name that
   holds a control, newline or invisible format character. wildcard_too_wide:
   a name with more than one MESSAGE_SESSION_WILDCARD, or with fewer than
   MESSAGE_SESSION_WILDCARD_MIN_CHARS characters beside it. */
export const MESSAGE_SESSION_REFUSAL_CODES = ['too_many', 'empty', 'too_long', 'invalid_characters', 'wildcard_too_wide'] as const;
export type MessageSessionRefusalCode = (typeof MESSAGE_SESSION_REFUSAL_CODES)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py. The 422 `detail`
   of a Save that refused a name. Save changed nothing. */
export interface MessageSessionRefusalDetail {
  readonly code: MessageSessionRefusalCode;
  /* The name as the user sent it. */
  readonly name: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. A Project's list as
   GET and PUT answer it, in the user's order. */
export interface MessageSessions {
  readonly project_id: string;
  readonly names: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. Save's body. */
export interface MessageSessionsWrite {
  readonly names: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The most extra
   folders one Project lists, and the longest path one may have. */
export const EXTRA_FOLDERS_MAX = 16;
export const EXTRA_FOLDER_MAX_CHARS = 1024;
/* Mirrored in cowork-server's cowork/factory/contract.py. The most extra
   folders one go check or relaunch answer names in `extra_folders`: the
   Project's saved extra folders and its own Library folder. */
export const LAUNCH_EXTRA_FOLDERS_MAX = EXTRA_FOLDERS_MAX + 1;

/* The most read folders one launch answer may name. The sidecar sends one,
   the project's Library `images/` folder, and sets no bound of its own, so
   desktop main refuses an answer that names more than a few. */
export const READ_FOLDERS_MAX = 4;

/* Mirrored as ExtraFolderRefusalCode in cowork-server's
   cowork/factory/contract.py. Why Save refused a folder, in the order Save
   checks each one. folder_not_absolute: empty, relative, holding NUL, or
   longer than EXTRA_FOLDER_MAX_CHARS. folder_missing: the path doesn't exist
   or can't be read. not_a_folder: the path isn't a folder.
   inside_private_storage: Cowork's private storage, or a folder inside it,
   other than the Library folder and the folders inside it.
   contains_private_storage: a folder that holds Cowork's private storage,
   such as the home folder. user_config_folder: the user's agent settings or
   keys, a folder inside them, or one that holds them.
   overlaps_project_folder: a Project's repository checkout or plain folder,
   or the Factory worktrees folder, a folder inside one, or one that holds
   one. overlaps_library_folder: another Project's Library folder, a folder
   inside it, or one that holds it; the Project's own Library folder stays
   allowed. unsupported_characters: the folder's resolved path holds *, ?, [,
   ] or ", which a Codex · MindsHub engine can't be given. */
export const EXTRA_FOLDER_REFUSAL_CODES = [
  'folder_not_absolute', 'folder_missing', 'not_a_folder', 'inside_private_storage', 'contains_private_storage',
  'user_config_folder', 'overlaps_project_folder', 'overlaps_library_folder', 'unsupported_characters',
] as const;
export type ExtraFolderRefusalCode = (typeof EXTRA_FOLDER_REFUSAL_CODES)[number];

/* Shared by Code and Factory projects. Mirrored in cowork-server's cowork/coding/project_models.py. */
export const MAX_PROJECT_RESOURCES = 64;

/* Mirrored by cowork-server's cowork/factory/repository_import_contract.py. */
export const REPOSITORY_IMPORT_PREVIEW_PATH = '/api/v1/factory/projects/{project_id}/repository-import/preview';
export const REPOSITORY_IMPORT_ADD_PATH = '/api/v1/factory/projects/{project_id}/repository-import/add';
export const REPOSITORY_IMPORT_STATUSES = [
  'available', 'added', 'not_checkout', 'no_remote', 'no_default_branch', 'unavailable',
  'other_checkout', 'unsupported_layout', 'uninspected_config', 'invalid_identity',
] as const;
export const REPOSITORY_IMPORT_FOLDER_REFUSALS = [
  'folder_not_absolute', 'folder_missing', 'not_a_folder', 'inside_private_storage', 'contains_private_storage',
  'user_config_folder', 'overlaps_project_folder',
] as const satisfies readonly ExtraFolderRefusalCode[];
export const REPOSITORY_IMPORT_SELECTION_REFUSALS = ['capacity', 'selection_changed', 'duplicate_checkout', 'extra_folder_overlap'] as const;
export type RepositoryImportStatus = (typeof REPOSITORY_IMPORT_STATUSES)[number];
export interface RepositoryImportRow {
  revision: string;
  name: string;
  remote: string | null;
  default_branch: string | null;
  status: RepositoryImportStatus;
}
export interface RepositoryImportFolder {
  folder: string;
}
export interface RepositoryImportPreview {
  rows: RepositoryImportRow[];
  preview_revision: string;
}
export interface RepositoryImportSelection extends RepositoryImportFolder {
  names: string[];
  row_revisions: Record<string, string>;
  expected_settings_revision: string;
  preview_revision: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. The 422 `detail`
   of a Save that refused a folder, which also names the code in
   ERROR_CODE_HEADER and the folder in ERROR_FOLDER_HEADER. Save changed
   nothing. */
export interface ExtraFolderRefusalDetail {
  readonly code: ExtraFolderRefusalCode;
  /* The folder as the user sent it. */
  readonly folder: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. A Project's extra
   folders: the resolved paths Save stored, in the user's order. A Project
   with no list answers an empty one. */
export interface ExtraFolders {
  readonly project_id: string;
  readonly folders: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. Save's body, which
   replaces the Project's whole list. */
export interface ExtraFoldersWrite {
  readonly folders: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py. Where the window
   reads and saves a Project's answers to whether Claude Code agents may work
   in each of its repositories and extra folders. A yes makes desktop main
   record Claude Code's own lasting trust for the folder before a Claude Code
   tab starts (src/main/factory/claude-trust.ts), and a no keeps the folder off
   that tab's --add-dir list. The PUT needs the window proof. */
export const FACTORY_PROJECT_CLAUDE_TRUST_PATH = '/api/v1/factory/projects/{project_id}/claude-trust';
/* The Factory API marker of a sidecar that serves the route. */
export const CLAUDE_TRUST_MARKER = 'claude-folder-trust';
/* The 422 detail.code, and X-MindsHub-Error-Code, of a save that names a
   target the Project doesn't hold. The save stored nothing. */
export const CLAUDE_TRUST_TARGET_UNKNOWN = 'claude_trust_target_unknown';
/* The 404 detail of a read whose `session_id` query names no agent of the
   Project with a tab on its newest launch. The read with `session_id` lists
   only the folders that agent waits to trust and the question answers, in
   the order its spawn named them. */
export const CLAUDE_TRUST_SESSION_UNKNOWN = 'claude_trust_session_unknown';
/* The most answers one PUT takes: every repository and extra folder a
   Project can list, and its Library folder. */
export const CLAUDE_TRUST_ANSWERS_MAX = MAX_PROJECT_RESOURCES + LAUNCH_EXTRA_FOLDERS_MAX;
/* The longest target an answer names: the bound of a Project's Library
   folder path, the longest folder a target may be, as cowork-server's
   cowork/factory/library_folder.py takes it. */
export const CLAUDE_TRUST_TARGET_MAX_CHARS = 4096;
/* repository: one of the Project's resources, by id. extra_folder: one of
   its extra folders or its own Library folder, by the path it stored. */
export const CLAUDE_TRUST_TARGET_KINDS = ['repository', 'extra_folder'] as const;
export type ClaudeTrustTargetKind = typeof CLAUDE_TRUST_TARGET_KINDS[number];

export interface ClaudeTrustAnswer {
  readonly kind: ClaudeTrustTargetKind;
  readonly target: string;
  readonly trusted: boolean;
}

/* One folder a Claude Code agent of the Project gets, which the window asks
   about: a repository or local folder resource with a folder on this
   computer, an extra folder, or the Project's own Library folder while its
   Shared context is on. `target` is what an answer names, `name` the
   resource's name or the folder's last part, and `folder` the folder desktop
   main reads Claude Code's trust for. `working` is true only on the read
   with `session_id`, on the target that is that agent's working folder, and
   left out otherwise. */
export interface ClaudeTrustTarget {
  readonly kind: ClaudeTrustTargetKind;
  readonly target: string;
  readonly name: string;
  readonly folder: string;
  readonly library: boolean;
  readonly working?: boolean;
}

/* The folders a Claude Code agent of the Project may get, in the Project's
   order, and the Project's answers for the folders it holds, ordered by when
   each answer last changed, then by target. A target with no answer is absent
   from `answers`. */
export interface ClaudeTrustAnswers {
  readonly project_id: string;
  readonly targets: readonly ClaudeTrustTarget[];
  readonly answers: readonly ClaudeTrustAnswer[];
}

/* Save's body. Each answer replaces the target's earlier one. */
export interface ClaudeTrustWrite {
  readonly answers: readonly ClaudeTrustAnswer[];
}

export interface ClaudeTrustRefusalDetail {
  readonly code: typeof CLAUDE_TRUST_TARGET_UNKNOWN;
  readonly kind: ClaudeTrustTargetKind;
  readonly target: string;
}

/* Mirrored as ClaudeTrust in cowork-server's cowork/factory/contract.py: the
   answers a Claude Code launch acts on, on the go check's and the relaunch's
   answers. A target with no answer is in no list. */
export interface ClaudeTrust {
  readonly trusted_resources: readonly string[];
  readonly declined_resources: readonly string[];
  readonly trusted_folders: readonly string[];
  readonly declined_folders: readonly string[];
  /* The folder on this computer of each repository in declined_resources,
     its checkout as the Project stores it: desktop main records no trust for
     a trusted folder that is a linked worktree of one of them, since Claude
     Code keys a linked worktree's trust on its main checkout. Left out when
     empty. */
  readonly declined_checkouts?: readonly string[];
}
/* A launch with no answers, as an older sidecar's answer and a Codex tab's. */
export const NO_CLAUDE_TRUST: ClaudeTrust = {
  trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [],
};

/* The Factory API marker of a sidecar that takes HostedTabSpawned.trust_folders,
   names a waiting folder on the agent's row, and takes Start again for a
   Claude Code agent that stopped at its folder-trust prompt. */
export const CLAUDE_TRUST_WAIT_MARKER = 'claude-trust-wait';
/* The Factory API marker of a sign-off's preview of the next start
   (`then.next_start_line_heads`, the worktree preview of an open sign-off),
   a Send back's `sent_back_at`, and the folder a launch failure names. */
export const SIGN_OFF_NEXT_START_MARKER = 'sign-off-next-start';
/* Mirrored in cowork-server's cowork/factory/contract.py. The most folders
   one Claude Code launch's spawn names as waiting to trust, one per
   repository, extra folder and Library folder of the Project. A launch that
   waits on more, as on the Project's own folder, names the first this
   many. */
export const CLAUDE_TRUST_WAIT_FOLDERS_MAX = CLAUDE_TRUST_ANSWERS_MAX;
/* Mirrored in cowork-server's cowork/factory/contract.py. The longest folder
   a ClaudeTrustWaitFolder names: a Project folder path's bound. */
export const CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS = 32_768;

/* Mirrored as ClaudeTrustWaitFolder in cowork-server's
   cowork/factory/contract.py. One folder a Claude Code process asks to trust
   when it starts. `target` and `name` are ClaudeTrustTarget's, `folder` is
   the folder Claude Code asks about, `working` marks the launch's working
   folder, and `answerable` says whether the Project's trust question can
   answer it: false for a folder that gets no lasting trust, as one inside a
   repository, and for a folder the Project declined, which only the agent's
   terminal answers. The row's and the event's copy read the question as it
   stood when the wait was stored, so there it is also false for a folder
   whose target the Project no longer holds. `inside` comes only
   with a folder inside a repository's checkout, and is always a path: the
   checkout's folder as git names it (desktop main's trustRoot), on the spawn
   receipt, the row and the event alike. `inside_name` comes only beside
   `inside`, on the row's and the event's copy: the display name the sidecar
   gives that checkout, the Project's repository whose folder it is, or the
   checkout's last part. */
export interface ClaudeTrustWaitFolder {
  readonly kind: ClaudeTrustTargetKind;
  readonly target: string;
  readonly name: string;
  readonly folder: string;
  readonly library: boolean;
  readonly working: boolean;
  readonly answerable: boolean;
  readonly inside?: string;
  readonly inside_name?: string;
}
/* cowork-server mirrors these routes and StartPrefill in
   cowork/factory/kind_pick_contract.py. */
export const FACTORY_KIND_OF_WORK_PATH = '/api/v1/factory/kind-of-work';
export const FACTORY_START_PREFILL_PATH = FACTORY_KIND_OF_WORK_PATH + '/prefill';
export const FACTORY_DEFAULT_PICKS_PATH = '/api/v1/factory/default-picks';
/* Mirrored in cowork-server's cowork/factory/standards_contract.py: the
   user's standards, and Claude Code's memory folder, as Settings reads and
   writes them. Each write needs the window proof and the signed-in assertion
   (server-token-listener.ts). */
export const FACTORY_STANDARDS_PATH = '/api/v1/factory/standards';
export const FACTORY_STANDARD_PATH = `${FACTORY_STANDARDS_PATH}/{kind}` as const;
export const FACTORY_MEMORY_FOLDER_PATH = '/api/v1/factory/memory-folder';
/* StandardSlot in cowork-server's cowork/harnesses/memory/registry.py, in
   the order the list answers. */
export const STANDARD_KINDS = ['coding', 'writing', 'review'] as const;
export type StandardKind = typeof STANDARD_KINDS[number];
/* Mirrored as StandardSource in cowork-server's
   cowork/factory/standards_contract.py. Where a standard's newest version
   came from: `imported` from Import or Re-import; `edited` from text the user
   typed or cleared in Cowork, or from Keep or Revert restoring such a
   version; `outside` from an edit made outside Cowork, which the sidecar
   recorded. */
export const STANDARD_SOURCES = ['imported', 'edited', 'outside'] as const;
export type StandardSource = typeof STANDARD_SOURCES[number];
/* The longest file name a save records as its source. */
export const STANDARD_SOURCE_MAX_CHARS = 255;
/* Mirrored as STANDARD_MAX_BYTES in cowork-server's
   cowork/factory/contract.py. The most UTF-8 bytes one standard holds: the
   sidecar refuses a longer save whole, with a 413 whose detail is a
   StandardTooLargeDetail. */
export const STANDARD_MAX_BYTES = 96_000;
/* The 409 `detail` of a save whose standards folder in Cowork's home is a
   link or not a folder. The save changed nothing. */
export const STANDARDS_FOLDER_UNUSABLE = 'standards_folder_unusable';

/* FACTORY_STANDARD_PATH for one kind. */
export function factoryStandardPath(kind: StandardKind): `${typeof FACTORY_STANDARDS_PATH}/${StandardKind}` {
  return `${FACTORY_STANDARDS_PATH}/${kind}`;
}

/* One standard as agents get it: the newest version within the sidecar's
   bound. */
export interface Standard {
  readonly kind: StandardKind;
  /* Empty when the user has none, or cleared it. */
  readonly text: string;
  /* text's UTF-8 bytes. */
  readonly bytes: number;
  /* How text's version was made; null before the first version. */
  readonly source: StandardSource | null;
  /* The imported file's name when source is `imported`, and null otherwise. */
  readonly source_name: string | null;
  /* The version text comes from; null before the first. */
  readonly version: number | null;
  readonly updated_at: string | null;
  /* The file in Cowork's home is over the bound, as only an edit outside
     Cowork can make it; agents then get text, the newest version within it. */
  readonly over_cap_on_disk: boolean;
  /* The file in Cowork's standards folder is a link or not a regular file,
     so agents load the last version saved in Cowork, and the next save
     replaces the file. */
  readonly unreadable_on_disk: boolean;
}

/* The body of a PUT to FACTORY_STANDARD_PATH. */
export interface StandardWrite {
  readonly text: string;
  /* The imported file's name; null when the user typed the text. */
  readonly source_name: string | null;
}

/* Mirrored in cowork-server's cowork/factory/standards_contract.py. The
   `detail` of the 413 that refuses a save over STANDARD_MAX_BYTES: the
   text's UTF-8 bytes and the bound. The save wrote nothing. */
export interface StandardTooLargeDetail {
  readonly error: 'too_large';
  readonly bytes: number;
  readonly limit: number;
}

/* Claude Code's memory folder: the user's default, the project's own, and
   the one a launch in the project takes. Cowork stores only the path. */
export interface MemoryFolders {
  readonly default: string | null;
  /* null when no project was asked for, or the project uses the default. */
  readonly project: string | null;
  /* project, else default. */
  readonly effective: string | null;
}

/* The body of a PUT to FACTORY_MEMORY_FOLDER_PATH. */
export interface MemoryFolderWrite {
  /* An absolute path. */
  readonly path: string;
  /* The project whose own folder this sets; null sets the default. */
  readonly project_id: string | null;
}

/* Mirrored as MemoryFolderRefusal in cowork-server's
   cowork/factory/standards_contract.py. The string `detail` of the 422 that
   refuses a PUT to FACTORY_MEMORY_FOLDER_PATH, which changes nothing. The
   sidecar's memory_folder_refusal() in cowork/factory/standards.py decides
   it, and runs the same rules again at each launch, where a refused folder
   reads as none.
   invalid_argument: a path that holds NUL, isn't absolute, is longer than
   EXTRA_FOLDER_MAX_CHARS, is a root or a bare drive once normalized, names a
   network share (a // or \\ prefix), or exists and isn't a folder; or a link
   loop keeps the folder's links, or the links of a folder it is checked
   against, from resolving.
   memory_folder_private: Cowork's private storage, a folder inside it, or a
   folder that holds it.
   memory_folder_overlaps_code: a folder that is, holds or sits inside a
   Project's own folder, a folder or repository a Project lists, one of
   Factory's worktrees folders, or another agent's or tool's config folder,
   such as ~/.codex (or $CODEX_HOME) and ~/.agents; and a folder that is or
   holds Claude Code's config folder or its projects folder, or sits inside
   the config folder anywhere but strictly inside projects, where Claude Code
   keeps each repository's own auto memory.
   memory_folder_overlaps_library: a folder that is, holds or sits inside
   any Project's own Library folder, whose Markdown files every sidecar
   start lists as pages every agent in the Project reads. A Library folder's
   Save refuses the same overlap as library_folder_memory_folder.
   Claude Code writes any Markdown file under its memory folder with no
   permission ask, so such a folder would let an agent rewrite CLAUDE.md, a
   subagent, a Codex skill or a repository's docs unasked. The sidecar reads
   these config folders from its own environment, and a tab runs with the
   login shell's, so desktop main also leaves a memory folder that reaches
   the tab's Claude Code or Codex config out of settings.json
   (memoryFolderReachesConfig() in src/main/factory/session-settings.ts). */
export const MEMORY_FOLDER_REFUSALS = [
  'invalid_argument', 'memory_folder_private', 'memory_folder_overlaps_code', 'memory_folder_overlaps_library',
] as const;
export type MemoryFolderRefusal = typeof MEMORY_FOLDER_REFUSALS[number];
/* One user default per family, in Settings' order (DefaultFamily in
   kind_pick_contract.py). `codex` is the Codex engine's line, which takes
   MindsHub model ids; `codex_tab` is the user's own Codex's line. */
export const DEFAULT_PICK_FAMILIES = ['claude_code', 'codex', 'codex_tab', 'anton'] as const;
export type DefaultFamily = typeof DEFAULT_PICK_FAMILIES[number];
/* Mirrored as _DEFAULT_FAMILY in cowork-server's
   cowork/factory/kind_of_work.py: the user default each harness reads at
   Start, and the line Settings edits it on. */
export const DEFAULT_FAMILY = {
  claude_code: 'claude_code', codex_engine: 'codex', codex_tab: 'codex_tab', anton: 'anton',
} as const satisfies Readonly<Record<StartHarness | 'anton', DefaultFamily>>;
/* `recommended` is the pick cowork-server recommends for a harness, which a
   start opens on when no kind's row, project default or saved default fills
   it (RECOMMENDED_PICKS in cowork/factory/kind_of_work.py). */
export const PREFILL_SOURCES = ['kind_of_work_table', 'project_default', 'user_default', 'recommended', 'harness_default', 'sent_back_attempt', 'previous_launch'] as const;
export type PrefillSource = typeof PREFILL_SOURCES[number];

export interface StartPrefill {
  readonly prefill: {
    readonly harness: 'claude_code' | 'codex_tab' | 'codex_engine' | 'anton';
    readonly launch_mode: 'own_login' | 'mindshub' | null;
    readonly model: string | null;
    readonly effort: string | null;
    readonly ultracode: boolean;
    readonly mode: 'manual' | 'auto';
  };
  readonly prefill_source: PrefillSource;
  /** The family behind a release displayed on MindsHub. Absent on pins. */
  readonly model_alias?: string | null;
}

export type KindPickFields = StartPrefill['prefill'];
export interface KindPickRow extends KindPickFields {
  /* An alias-backed row can show a version on MindsHub. Keep the family
     on edits to the other fields, even while the catalog changes. */
  model_alias?: string | null;
  id: string;
  owner_user_id: string;
  project_id: string | null;
  work_kind: WorkKind;
}
export type DefaultPickFields = Pick<KindPickFields, 'model' | 'effort' | 'ultracode'>;
export interface DefaultPickRow extends DefaultPickFields {
  harness: DefaultFamily;
}

/* The `error` of cowork-server's 409 to a work item PATCH that names a kind
   the work item can no longer take. The server's `patch_work_item`
   (cowork/factory/work_items.py) refuses for three causes: the work item's
   kind is fixed and the PATCH names another, the work item is closed and
   Reopen returns it to In progress, or the work item has started and the kind
   is PR review. */
export const WORK_KIND_FIXED = 'work_kind_fixed';

/* Mirrored as WorkItemChangeOutcome in cowork-server's cowork/factory/contract.py.
   What the answer did with one row of the coordinator's change card: the row
   ran, the sidecar refused it, or the user left it unticked. */
export const WORK_ITEM_CHANGE_OUTCOMES = ['applied', 'refused', 'skipped'] as const;
export type WorkItemChangeOutcome = (typeof WORK_ITEM_CHANGE_OUTCOMES)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py.
   Why the sidecar refused one ticked row of the coordinator's change card,
   as the row's `refusal` names it: the work item PATCH's own 409 for a kind
   that can no longer change (WORK_KIND_FIXED), or an action this build
   can't apply yet. One refused row never stops another. */
export const WORK_ITEM_CHANGE_REFUSALS = [WORK_KIND_FIXED, 'combine_unavailable', 'split_unavailable'] as const;
export type WorkItemChangeRefusal = (typeof WORK_ITEM_CHANGE_REFUSALS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The `reason` of the 409 to a change card's answer when the card gained a
   row after the window drew it. Nothing applies, and the window draws the
   card again and waits for another click. */
export const CARD_CHANGED = 'card_changed';

/* Mirrored as WorkKind in cowork-server's cowork/factory/work_item_contracts.py. */
export const WORK_KINDS = [
  'feature', 'small_fix', 'debug', 'pr_review', 'pr_fix', 'refactor', 'tests',
  'docs', 'dependency_update', 'security', 'ops', 'architecture', 'general',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/* Mirrored as SourceLink in cowork-server's cowork/factory/work_item_contracts.py.
   A link the Start box's text names. GitHub numbers issues and pull requests
   from one sequence, so `kind` tells them apart. The sidecar leaves `kind`
   out for an issue, so a missing kind reads as an issue. */
export interface SourceLink {
  readonly provider: 'linear' | 'github';
  readonly ref: string;
  readonly url: string;
  readonly kind?: 'issue' | 'pull_request';
}
export const MEMORY_LEVELS = ['normal', 'warning', 'critical'] as const;
export type MemoryLevel = (typeof MEMORY_LEVELS)[number];

/* Claude Code resolves these names on a personal sign-in. Matches
   cowork.factory.contract.CLAUDE_MODEL_ALIASES. */
export const CLAUDE_MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const;

/* The --effort values the user's Claude Code CLI accepts. */
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeEffortLevel = (typeof CLAUDE_EFFORT_LEVELS)[number];

/* Whether `value` is one of the strings `list` names, such as one of this
   module's literal lists, read from untrusted JSON. */
export function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

/* Mirrored as PlanRestart in cowork-server's cowork/factory/ask_records.py:
   the effort and Ultracode an approved plan's build runs at, where they
   differ from what the agent's process runs at. Approve plan sends it as
   `restart` (PlanAnswer in src/renderer/cowork/factory/asks/types.ts), and
   an agent's session row carries it as `plan_restart` while that approval
   holds the agent's launch (InboxAgent in
   src/renderer/cowork/factory/inbox/inboxModel.ts). */
export interface PlanRestart {
  readonly effort: ClaudeEffortLevel;
  readonly ultracode: boolean;
}

/* `value` as a PlanRestart, or undefined for one out of shape, such as a
   level this build doesn't know. */
export function parsePlanRestart(value: unknown): PlanRestart | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { effort, ultracode } = value as Record<string, unknown>;
  return isOneOf(CLAUDE_EFFORT_LEVELS, effort) && typeof ultracode === 'boolean' ? { effort, ultracode } : undefined;
}

/* Mirrored as CodexEffort in cowork-server's cowork/factory/contract.py.
   Codex's effort values: on Codex 0.173.0 every model offers low to max, and
   most add ultra. The set bounds a codex_tab proposal's effort and the effort
   a coordinator's session_propose recommends for Codex. A Codex engine
   proposal may carry any effort of ENGINE_EFFORT_PATTERN's shape. A Codex
   engine Start offers the levels its model advertises that
   CODEX_START_EFFORTS holds, such as "none", and turns any other effort into
   the default. It refuses an opening whose effort CODEX_START_EFFORTS
   doesn't hold (validStartPrefill). A running engine session takes every
   level its model advertises. */
export const CODEX_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type CodexEffortLevel = (typeof CODEX_EFFORT_LEVELS)[number];

/* Mirrored as Proposal's launch_mode in cowork-server's
   cowork/factory/ask_records.py: a proposed agent runs on the user's own
   sign-in or through MindsHub. */
export const PROPOSAL_LAUNCH_MODES = ['own_login', 'mindshub'] as const;
export type ProposalLaunchMode = (typeof PROPOSAL_LAUNCH_MODES)[number];

/** Mirrored in cowork-server's cowork/factory/contract.py (StartHarness):
    the paths the desktop Start box can offer when the shell carries their
    launcher. */
export const START_HARNESSES = ['claude_code', 'codex_engine', 'codex_tab', 'anton'] as const;
export type StartHarness = (typeof START_HARNESSES)[number];

/** The harnesses the sidecar starts after desktop main prepares the worktree. */
export type ServiceHarness = 'codex_engine' | 'anton';
export function isServiceHarness(harness: unknown): harness is ServiceHarness {
  return harness === 'codex_engine' || harness === 'anton';
}

/** Mirrored in cowork-server's cowork/factory/anton_launch.py: the headers of
    the anton_too_old refusal, which the go check and an Anton opening's
    worktree prepare answer. The required version comes always, the installed
    one unless the anton-agent package isn't installed, and the problem names
    one of ANTON_PROBLEMS. */
export const ANTON_INSTALLED_HEADER = 'X-Cowork-Anton-Installed';
export const ANTON_REQUIRED_HEADER = 'X-Cowork-Anton-Required';
export const ANTON_PROBLEM_HEADER = 'X-Cowork-Anton-Problem';

/* Mirrored in cowork-server's cowork/factory/anton_launch.py (AntonProblem):
   what keeps the sidecar's Anton from running a Factory agent. That is no
   anton-agent package, a version below the required one, or a version at or
   above it that lacks the worktree support Factory needs. */
export const ANTON_PROBLEMS = ['not_installed', 'too_old', 'missing_support'] as const;
export type AntonProblem = (typeof ANTON_PROBLEMS)[number];

/* The anton_too_old refusal as the window shows it. */
export type AntonTooOld =
  | { readonly code: 'anton_too_old'; readonly problem: 'not_installed'; readonly required: string }
  | { readonly code: 'anton_too_old'; readonly problem: Exclude<AntonProblem, 'not_installed'>; readonly installed: string; readonly required: string };

/* Mirrored in cowork-server's cowork/factory/anton_launch.py
   (AntonReopenReason): the refusals of an Anton go that the same go meets
   again until the user updates Anton or changes the Project. The worktree
   prepare and the go check that refuse an unused go for one reopen its ask
   with the refusal as the ask's launch_failure_reason, so the user can start
   the agent on another harness. */
export const ANTON_REOPEN_REASONS = ['anton_too_old', 'anton_git_source_unwritable', 'anton_port_name_not_supported'] as const;
export type AntonReopenReason = (typeof ANTON_REOPEN_REASONS)[number];

/* The sidecar reopened a first start with no go on the work item's new kind. */
export const KIND_CHANGED_REOPEN = 'work_kind_changed';
/* The sidecar reopened a next-agent ask on the work item's new repositories.
   The proposal keeps its agent and its picks. */
export const REPOSITORIES_CHANGED_REOPEN = 'repositories_changed';
/* Reasons the sidecar reopens a next-agent ask for the person's own edit of
   its card, such as a new kind or new repositories. They are not launch
   failures, so no surface words them as one. An approval an older build
   recorded reopens with `repositories_changed` too, when its checkouts no
   longer match the work item's. */
export const EDIT_REOPEN_REASONS = [KIND_CHANGED_REOPEN, REPOSITORIES_CHANGED_REOPEN] as const;
export type EditReopenReason = (typeof EDIT_REOPEN_REASONS)[number];

export function isEditReopenReason(value: string | null | undefined): boolean {
  return isOneOf(EDIT_REOPEN_REASONS, value);
}

export function isAntonReopenReason(value: string | null | undefined): value is AntonReopenReason {
  return isOneOf(ANTON_REOPEN_REASONS, value);
}

/* Mirrored in cowork-server's cowork/factory/anton_launch.py: the `detail`
   of the go check's 503 after an Anton go was written and a later step failed
   with an error that isn't a refusal. Retry reads the same opening. */
export const ANTON_START_UNCONFIRMED = 'anton_start_unconfirmed';

const ANTON_VERSION = /^[a-zA-Z0-9][a-zA-Z0-9.+!-]{0,79}$/;

/* The anton_too_old refusal its headers describe, or null when the problem
   is unknown or a version the problem needs is missing or isn't one.
   `header` reads one header by name, as Headers.get does. */
export function parseAntonTooOld(header: (name: string) => string | null): AntonTooOld | null {
  const problem = header(ANTON_PROBLEM_HEADER);
  const required = header(ANTON_REQUIRED_HEADER);
  if (!isOneOf(ANTON_PROBLEMS, problem) || required === null || !ANTON_VERSION.test(required)) return null;
  if (problem === 'not_installed') return { code: 'anton_too_old', problem, required };
  const installed = header(ANTON_INSTALLED_HEADER);
  return installed !== null && ANTON_VERSION.test(installed) ? { code: 'anton_too_old', problem, installed, required } : null;
}

/** Mirrored in cowork-server's cowork/factory/contract.py
    (HostedHarness): the harnesses desktop main runs in a hosted tab. */
export const HOSTED_HARNESSES = ['claude_code', 'codex_tab'] as const;
export type HostedHarness = (typeof HOSTED_HARNESSES)[number];
/** Mirrored in cowork-server's cowork/factory/sign_off_line.py
    (LINE_HARNESSES): the harnesses Cowork has a sender of the Sign off line
    for. Desktop main types it into a hosted tab, and the sidecar gives it to
    a Codex engine agent. An Anton agent's Sign off offers the next agent
    instead. */
export const LINE_HARNESSES: ReadonlySet<string> = new Set<HostedHarness | 'codex_engine'>([...HOSTED_HARNESSES, 'codex_engine']);
/** Mirrors the engine's ReasoningEffort in cowork/coding/contracts.py. */
export const ENGINE_EFFORT_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
/* Mirrors CODEX_START_EFFORTS in cowork-server's cowork/factory/kind_pick_contract.py. */
export const CODEX_START_EFFORTS = ['none', 'minimal', ...CODEX_EFFORT_LEVELS] as const;

/* A harness and an effort it takes: one of Claude Code's levels; one of
   Codex's for a Codex tab; for the Codex engine, any effort of
   ENGINE_EFFORT_PATTERN's shape, since the engine takes the levels its model
   advertises, such as "none", and the sidecar checks the level against that
   listing; or the catalog's level for Anton. No
   effort, the harness's own default, fits every harness. */
export type HarnessEffort =
  | { readonly harness: 'claude_code'; readonly effort: ClaudeEffortLevel | null }
  | { readonly harness: 'codex_tab'; readonly effort: CodexEffortLevel | null }
  | { readonly harness: 'codex_engine'; readonly effort: string | null }
  | { readonly harness: 'anton'; readonly effort: string | null };

/* Mirrored as harness_offers in cowork-server's cowork/factory/ask_records.py:
   whether a harness offers an effort, read from untrusted JSON. A proposal's
   parser, a Start pick's check and a relaunch answer's parser all ask it. */
export function harnessOffers(pair: { readonly harness: StartHarness | 'anton'; readonly effort: unknown }): pair is HarnessEffort {
  const { harness, effort } = pair;
  if (effort === null) return true;
  if (typeof effort !== 'string') return false;
  if (isServiceHarness(harness)) return ENGINE_EFFORT_PATTERN.test(effort);
  return isOneOf(harness === 'codex_tab' ? CODEX_EFFORT_LEVELS : CLAUDE_EFFORT_LEVELS, effort);
}

/** Mirrors the engine's PermissionMode in cowork-server's
    cowork/coding/contracts.py: Code mode's labels "Read only", "Ask for
    approval", "Approve for me" and "Full access". */
export const ENGINE_PERMISSION_MODES = ['read_only', 'supervised', 'workspace', 'full_access'] as const;
export type EnginePermissionMode = (typeof ENGINE_PERMISSION_MODES)[number];

export interface FactoryStartPick {
  /** Absent from earlier hosted-Claude requests and drafts. */
  readonly harness?: StartHarness;
  readonly launch_mode?: 'own_login' | 'mindshub' | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  /** Whether the agent asks first, as a recorded go holds it. The window
      sends none on any harness: the sidecar sets the agent's permission from
      its work item's Mode at the go, whatever this holds. Mirrored in
      cowork-server's cowork/factory/first_start.py (FactoryStartPick). */
  readonly ask_first?: boolean;
  /** The Code Project's mode the next-agent ask showed, sent for an engine
      pick only, so the go refuses when the Project changed to or from Read only
      since. */
  readonly engine_permission_mode?: EnginePermissionMode | null;
}

/* A Library page's id, as cowork-server's cowork/factory/library.py
   creates it: `pg_` and a uuid4's 32 lowercase hex digits. Mirrors
   PAGE_ID_PATTERN in cowork-server's cowork/factory/library_contracts.py. */
export const LIBRARY_PAGE_ID_PATTERN = /^pg_[0-9a-f]{32}$/;

/* The page a Start request carries as `update_page_id`: `id` when it is a
   page id and `text` still holds the page's `library:` address, that is
   `library:` and the id followed by a character that can't continue the id,
   or by the end of the text. A bare id, or `library:` and a longer id,
   doesn't hold it. cowork-server's `text_names_page`
   (cowork/factory/library_update.py) applies the same rule. */
export function keptUpdatePage(text: string, id: unknown): string | undefined {
  if (typeof id !== 'string' || !LIBRARY_PAGE_ID_PATTERN.test(id)) return undefined;
  return new RegExp('library:' + id + '(?![0-9a-f])').test(text) ? id : undefined;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   The `detail` of a Start request's 422 refusals for the page it names as
   `update_page_id`. Neither refusal makes anything. */
export const START_REFUSALS = ['update_page_not_found', 'update_page_not_in_text'] as const;
export type StartRefusal = (typeof START_REFUSALS)[number];

/* Mirrored as PrFixRefusal in cowork-server's cowork/factory/pr_fix_start.py.
   The `reason` of a Fix my PR Start's 409: the PR the text links is missing,
   outside the Project's repositories, unreadable from GitHub, closed, on a
   fork's branch, or opened by someone else. None of them makes anything. */
export const PR_FIX_REFUSALS = [
  'pr_link_missing', 'pr_out_of_project', 'pr_unreadable', 'pr_not_open', 'pr_head_in_fork', 'pr_not_yours',
] as const;
export type PrFixRefusal = (typeof PR_FIX_REFUSALS)[number];

/* Mirrored as StartOwnPicks in cowork-server's cowork/factory/ask_records.py.
   Which of a Start's picks the user made in the Start box. The picks also
   hold the defaults the box filled in, so their values can't say. */
export interface StartOwnPicks {
  /** The harness, with Claude Code's sign-in. */
  readonly harness: boolean;
  /** The model, which comes from its harness's menu, so it goes with `harness`. */
  readonly model: boolean;
  /** The effort, with Ultracode. */
  readonly effort: boolean;
}

export interface FactoryStartRequest {
  readonly request_id: string;
  readonly project_id: string;
  readonly text: string;
  /** Null when the user picked no kind: Plan then picks one as it
   *  hands off. */
  readonly work_kind: WorkKind | null;
  readonly pick: FactoryStartPick;
  readonly opening?: StartPrefill | null;
  readonly memory_level: MemoryLevel | null;
  /** The Library page the work item's first agent may update. Sent only when
   *  the user chose "Update it with an agent" on that page, and never null. */
  readonly update_page_id?: string;
  /** The Draft to-do this Create turns into a work item, in place. Sent only
   *  for a to-do's Start; without it, Create makes a new item. */
  readonly work_item_id?: string;
  /** The to-do's note version `text` was read from. Sent only
   *  with `work_item_id`. The sidecar saves the text as the note on this
   *  base, so a newer edit to the note is kept beside it rather than lost. */
  readonly note_base_version?: number;
  /** The mode the Mode pill picked. Sent only when the person picked one:
   *  the work item starts in it, and the project keeps it for its next work
   *  items only while the person's mode for new work items is Manual. Without
   *  it, the work item starts in Auto while that setting is Auto, else in the
   *  project's last pick, else in its kind's mode, else in Manual. The route
   *  takes the window proof, so only the window can start a work item in
   *  Auto. */
  readonly mode?: WorkItemMode;
  /** The mode the Mode pill showed, sent in place of `mode` when the person
   *  picked none. When the work item would start in another mode, as after a
   *  pick in another Start box of the project, the sidecar answers 409
   *  START_MODE_CHANGED and makes nothing, so the box reads the mode again
   *  before a Start. A request that sends `mode` doesn't send this. */
  readonly shown_mode?: WorkItemMode;
  /** The ticket ids of the last TICKETS_UNLINKED answer, as the New work item
   *  box shows them, at most SHOWN_TICKET_REFS_MAX, in upper case. The box
   *  sends it on every Create, empty on the first click. When it is empty and
   *  the text holds a bare ticket id that links nothing, the sidecar answers
   *  409 TICKETS_UNLINKED and makes nothing. When it names ids, the sidecar
   *  reads every id again, links those that now resolve and makes the work
   *  item without the rest. A request without the field, as a to-do's Start, is never refused
   *  for one. */
  readonly shown_ticket_refs?: readonly string[];
  /** True, as the window always sends it: the sidecar creates the work item
   *  and opens its first agent's Next agent ask with no go, with or without a
   *  coordinator, so the agent starts on the user's Start there. The sidecar
   *  reads a request without it as the go itself. */
  readonly coordinator_prepares?: boolean;
  /** Which of `pick`'s picks the user made. The first agent's card opens on
   *  them and keeps them over the coordinator's suggestion. Sent only when the
   *  user made one. */
  readonly own_picks?: StartOwnPicks;
}

/* Mirrored as Origin in cowork-server's cowork/factory/work_item_contracts.py.
   Where a captured to-do's text came from: a Library page and its line, an
   agent's session, or a URL. The sidecar takes exactly one of the three
   sources, so a capture with none sends `origin: null`. */
export interface WorkItemOrigin {
  readonly page_id: string | null;
  readonly session_id: string | null;
  readonly url: string | null;
  readonly line: number | null;
}

/* Mirrored as Origin.added_by in cowork-server's cowork/factory/work_item_contracts.py.
   A work item the project's coordinator added with work_item_create carries
   `added_by: 'coordinator'` in its snapshot origin; the sidecar leaves the
   field out otherwise, and refuses a capture that sends it, so the window
   only reads it. */
export const WORK_ITEM_ORIGIN_ADDED_BY = ['coordinator'] as const;
export type WorkItemOriginAddedBy = (typeof WORK_ITEM_ORIGIN_ADDED_BY)[number];
export interface SnapshotWorkItemOrigin extends WorkItemOrigin {
  readonly added_by?: WorkItemOriginAddedBy;
}

/* Mirrored as TodoCapture in cowork-server's cowork/factory/work_item_contracts.py.
   Capture's Add and Add and open post it to FACTORY_TODOS_PATH. The sidecar
   quotes `quote` in the to-do's note under a source-text label, after `note`
   (a tray row's note), and links the origin's line. */
export const FACTORY_TODOS_PATH = '/api/v1/factory/work-items/todos';
export interface TodoCapture {
  readonly title: string;
  readonly project_id: string;
  readonly note: string | null;
  readonly quote: string | null;
  readonly origin: WorkItemOrigin | null;
  readonly priority: 0 | 1 | 2 | 3 | 4;
  readonly due: string | null;
  /** Up to TODO_TICKET_REFS_MAX ticket-like words from the title, in order, or
   *  null when it has none. The sidecar links the first one Linear names. */
  readonly ticket_refs: readonly string[] | null;
}
/* A Linear ticket number in Capture's title, such as NW-128. The sidecar's
   TodoCapture.ticket_refs takes the same pattern. */
export const TODO_TICKET_REF = /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,8}$/;
export const TODO_TICKET_REFS_MAX = 3;
export const TODO_TEXT_MAX = 20_000;
/* Mirrored as TODO_TITLE_MAX_CHARS in cowork-server's
   cowork/factory/work_item_contracts.py: the most code points a to-do's
   title holds. */
export const TODO_TITLE_MAX = 512;

/* Mirrored as WorkItemComment in cowork-server's cowork/factory/work_item_contracts.py.
   A comment on a to-do's page, read and added at FACTORY_WORK_ITEM_COMMENTS_PATH. */
export interface WorkItemComment {
  readonly id: string;
  readonly work_item_id: string;
  readonly body: string;
  readonly created_at: string;
}
export const WORK_ITEM_COMMENT_MAX = 10_000;
/* Mirrored as TODO_COMMENTS_PATH in cowork-server's cowork/factory/todo_routes.py,
   under the Factory router's /api/v1/factory prefix. */
export const FACTORY_WORK_ITEM_COMMENTS_PATH = '/api/v1/factory/work-items/{work_item_id}/comments';

/* Mirrored as TODO_REFUSALS in cowork-server's cowork/factory/work_item_contracts.py.
   The codes of the sidecar's refusals on a to-do: a delete of anything but a
   fresh Draft to-do, a Start on an item that isn't a Draft to-do, a comment
   on a work item, and a capture whose origin names no Library page. */
export const TODO_REFUSALS = ['not_removable', 'not_a_draft_todo', 'not_a_todo', 'origin_page_unknown'] as const;
export type TodoRefusal = (typeof TODO_REFUSALS)[number];
/* Mirrored as TODO_NOTE_REFUSALS in cowork-server's cowork/factory/work_item_contracts.py.
   The `reason` of a 409 on a Start with `work_item_id` when the sidecar can't
   save the Start text as the to-do's note: the note's file became a link, an
   unreadable file, a file that isn't text or one too large, or the Library
   refused the text itself, as one too large or a base version the note
   doesn't have. */
export const TODO_NOTE_REFUSALS = [
  'page_file_link', 'page_file_unreadable', 'page_file_not_text', 'page_file_too_large', 'invalid_argument',
] as const;
export type TodoNoteRefusal = (typeof TODO_NOTE_REFUSALS)[number];

export interface FactoryStartReceipt {
  readonly id: string;
  readonly proposal_ask_id: string;
  /* The seq of the create's last event, which the window posts as the new
     work item's read point, so its own opening never marks it New. */
  readonly last_seq: number;
}

/* The Start box's answer (cowork-server's FactoryStartAnswer): the receipt
   and `started`, the new work item's row and its open asks as the lean state
   carries them, which createStartWorkItem hands to the window's stores
   (parseStartedRows, which reads it) and the receipt leaves out. `started`
   is null when the sidecar couldn't read the row. */
export interface FactoryStartAnswer extends FactoryStartReceipt {
  readonly started: unknown;
}

/* The answer to a next-agent ask, mirrored as FactoryProposalAnswer in
   cowork-server's cowork/factory/start_box.py. Start records the go with the
   final pick; Not now closes the ask and launches nothing. `opened_seq` names
   the opening the user saw, so an answer never lands on a later reopening.
   Both carry the memory pressure the window read at the click, null when it
   had no reading, so the usage summary counts each answer at its level. */
export interface FactoryProposalStart {
  readonly decision: 'start';
  readonly opened_seq: number;
  readonly pick: FactoryStartPick;
  readonly memory_level: MemoryLevel | null;
}

export interface FactoryProposalNotNow {
  readonly decision: 'not_now';
  readonly opened_seq: number;
  readonly memory_level: MemoryLevel | null;
}

export type FactoryProposalAnswer = FactoryProposalStart | FactoryProposalNotNow;

/* The coordinator's proposal whose card's Start answers a work item's open
   hand-off to the same agent, at the opening that card shows. Mirrored as
   CoordinatorProposalLink in cowork-server's cowork/factory/handoff_answers.py:
   the sidecar records the hand-off's go, answers the proposal, and holds the
   start line to the one that card shows. */
export interface CoordinatorProposalLink {
  readonly ask_id: string;
  readonly opened_seq: number;
}

export interface FactoryFirstStart {
  work_item_id: string;
  ask_id: string;
  opened_seq: number;
  /** True for the opening approved in the work item's original create transaction. */
  original_opening: boolean;
  launch_failure_reason?: string | null;
  /** Null for a work item started with no kind, whose first agent is Plan. */
  work_kind: WorkKind | null;
  flow_agent: FirstAgent;
  state: 'open' | 'approved' | 'used';
  pick: FactoryStartPick;
  opening?: StartPrefill | null;
  session_id: string | null;
}

export interface FactoryLaunchOpening extends Omit<FactoryFirstStart, 'flow_agent'> {
  flow_agent: FlowAgent;
  start_line: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py.
   POST starts the Cowork project's coordinator: one write opens its
   next-agent ask and records the go, so no ask waits on the user, and the
   answer names the ask desktop main launches. GET, with `?project_id=`, reads
   the project's coordinator. */
export const FACTORY_COORDINATOR_PATH = '/api/v1/factory/coordinator';
export const REPLACED_SESSION_HEADER = 'X-Factory-Replaced-Session';
/* Carries HostedTabExit on a registration retry when the process already exited. */
export const KNOWN_EXIT_HEADER = 'X-Cowork-Known-Exit';
export const FACTORY_COORDINATOR_LIFECYCLE_PATH = FACTORY_COORDINATOR_PATH + '/lifecycle';

/* Mirrored in cowork-server's cowork/factory/contract.py. A sub-session's
   start, from the popover on another agent's work: GET on that agent reads
   what the popover opens on, and POST starts it, opening its next-agent ask
   and recording the go in one write, as the coordinator's does. */
export const FACTORY_SUB_SESSIONS_PATH = '/api/v1/factory/sub-sessions';
export const SESSION_SUB_SESSION_PATH = '/api/v1/factory/sessions/{session_id}/sub-session';
/* "Report to {agent}" on a Codex · MindsHub or Anton sub-session. A hosted
   one's press is a `sub_session_report` send record, which desktop main types. */
export const SESSION_SUB_SESSION_REPORT_PATH = `${SESSION_SUB_SESSION_PATH}/report` as const;

/* The next seven mirror cowork-server's cowork/factory/sub_sessions.py, and
   PARENT_FOLDERS its cowork/factory/worktrees.py. */
export const SUB_SESSION_PASSAGE_MAX_CHARS = 200_000;
export const SUB_SESSION_PASSAGE_SOURCES = ['chat', 'terminal', 'findings'] as const;
export type SubSessionPassageSource = (typeof SUB_SESSION_PASSAGE_SOURCES)[number];
/* Why an agent takes no sub-session, or a start is refused. */
export const SUB_SESSION_REFUSALS = [
  'work_item_closed', 'work_item_not_started', 'coordinator', 'opening_changed', 'folder_unavailable',
  'start_request_conflict', 'unsupported_pick', 'too_deep',
] as const;
export type SubSessionRefusal = (typeof SUB_SESSION_REFUSALS)[number];
/* Where the parent works: worktrees, whose commit the sub-session's own
   folder starts at; the project's folder, which the two share; or a private
   folder, which the sub-session may only read. */
export const PARENT_FOLDERS = ['worktrees', 'project_folders', 'private_folder'] as const;
export type ParentFolders = (typeof PARENT_FOLDERS)[number];

/* What the popover opens on. */
export interface SubSessionOpening {
  /* Its place, as SubSessionLink holds it: the last number names it. */
  readonly root_agent: SubSessionLink['root_agent'];
  readonly numbers: readonly number[];
  /* It starts as a copy of the parent's conversation, else as a new one. */
  readonly forks: boolean;
  /* The parent runs on Claude Code and its conversation is empty, as after
     /clear, so there is none to copy. */
  readonly parent_conversation_empty: boolean;
  readonly may_write: boolean;
  readonly folder: ParentFolders;
  /* The parent's harness and payer, which the popover shows and can't change. */
  readonly harness: StartHarness;
  readonly launch_mode: 'own_login' | 'mindshub' | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
}

export interface SubSessionStartRequest {
  /* A UUID, the same on a retry of the same start. */
  readonly request_id: string;
  readonly parent_session_id: string;
  /* null from an agent's More menu, where nothing is selected. */
  readonly passage: { readonly text: string; readonly source: SubSessionPassageSource } | null;
  /* What should it look at?, at most PLAN_NOTE_MAX_CHARS, or null. */
  readonly note: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  /* What the popover said the sub-session would be. The sidecar refuses a
     start that would be anything else with `opening_changed`. */
  readonly forks: boolean;
  readonly may_write: boolean;
  readonly memory_level: MemoryLevel | null;
}

/* The ask desktop main launches. */
export interface SubSessionStartReceipt {
  readonly proposal_ask_id: string;
  readonly opened_seq: number;
  readonly work_item_id: string;
}
export const COORDINATOR_LIFECYCLE_KINDS = ['coordinator_replace', 'coordinator_restart'] as const;
export type CoordinatorLifecycleKind = typeof COORDINATOR_LIFECYCLE_KINDS[number];

/* Mirrored in cowork-server's cowork/factory/coordinator_lifecycle.py as
   LaunchCheck: a launch check as an accepted Replace or a held start keeps
   it. `code` is a LaunchCheckCode or a newer shell's code. */
export interface ReplaceCheck {
  readonly code: string;
  readonly level: 'refusal' | 'wait' | 'warning';
  readonly detail?: object;
}

/* Mirrored there as CodexCheckout: CodexCheckout (factory-launch.ts) on the wire. */
export interface ReplaceCheckout {
  readonly path: string;
  readonly base_ref: string | null;
  readonly include_copy: boolean;
}

/* Mirrored there as AcceptedChecks: what a Replace click accepted, the
   warnings it showed, the skill graph's warning revision and a Codex tab's
   checkouts. Desktop main launches the successor with exactly these. */
export interface AcceptedChecks {
  readonly acknowledged_warnings: readonly ReplaceCheck[];
  readonly skill_warning_revision: string | null;
  readonly codex_checkouts: readonly ReplaceCheckout[];
}

/* Mirrored there as ReplaceHold: why desktop main didn't start an accepted
   Replace's successor. `checks` when the launch checks held it, the
   launcher's refusal code otherwise, `go` with the go check's refusal, and
   `reason` with a failed launch's. */
export interface ReplaceHold {
  readonly code: string;
  readonly go: string | null;
  readonly reason?: string | null;
  readonly checks: readonly ReplaceCheck[];
}
export const REPLACE_HOLD_CHECKS = 'checks';

/* Whether `value` has AcceptedChecks' shape. The sidecar checks each value
   and its bounds (AcceptedChecks in cowork/factory/ask_records.py). */
export function isAcceptedChecks(value: unknown): value is AcceptedChecks {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const accepted = value as Record<string, unknown>;
  const records = (list: unknown) => Array.isArray(list) && list.every(row => typeof row === 'object' && row !== null && !Array.isArray(row));
  return records(accepted.acknowledged_warnings) && records(accepted.codex_checkouts)
    && (accepted.skill_warning_revision === null || typeof accepted.skill_warning_revision === 'string');
}

/* `accept` takes the warnings a held start showed, and `retry` tries a held
   start again. */
export const COORDINATOR_LIFECYCLE_ACTIONS = ['replace', 'cancel', 'accept', 'retry'] as const;

export interface CoordinatorLifecycleAction {
  readonly project_id: string;
  readonly session_id: string;
  readonly ask_id: string;
  readonly action: typeof COORDINATOR_LIFECYCLE_ACTIONS[number];
  /* On `replace` and `accept` only, and required on `accept`. */
  readonly accepted?: AcceptedChecks;
}

/* Why the Replace before a Restart card started nothing: its note changed
   after the old coordinator wrote it, or it can't open a session. */
export type ReplaceRefusal = 'note_changed' | 'note_invalid';

export interface CoordinatorLifecycle {
  readonly session_id: string;
  readonly ask_id: string;
  readonly kind: CoordinatorLifecycleKind;
  /* `writing` until the old coordinator stops with its note, `starting`
     while desktop main starts the new one, `held` once a start was held. */
  readonly stage: 'offer' | 'writing' | 'starting' | 'held';
  readonly stopped_at: string | null;
  readonly note: import('./factory-resume').ResumeNote | null;
  /* On a `held` card. */
  readonly hold?: ReplaceHold;
  /* On a Restart card. */
  readonly replace_refused?: ReplaceRefusal;
}

/* Mirrored in cowork-server's cowork/factory/contract.py. GET lists the
   owner's accepted Replaces, in every project, whose old coordinator stopped
   with the note it wrote after the click. POST /hold records why desktop
   main didn't start one. */
export const FACTORY_COORDINATOR_REPLACEMENTS_PATH = FACTORY_COORDINATOR_PATH + '/replacements';
export const FACTORY_COORDINATOR_REPLACEMENT_HOLD_PATH = FACTORY_COORDINATOR_REPLACEMENTS_PATH + '/hold';

/* Mirrored in cowork-server's cowork/factory/coordinator_lifecycle.py. */
export interface ReadyReplacement {
  readonly project_id: string;
  readonly ask_id: string;
  readonly session_id: string;
  readonly harness: HostedHarness;
  /* The old coordinator's resume page and the version it wrote. */
  readonly page_id: string;
  readonly version: number;
  readonly accepted: AcceptedChecks;
}
export interface FactoryReadyReplacements {
  readonly replacements: readonly ReadyReplacement[];
}
export interface ReplaceHoldRequest {
  readonly project_id: string;
  readonly session_id: string;
  readonly ask_id: string;
  readonly hold: ReplaceHold;
}

/* Mirrored in cowork-server's cowork/factory/note_continuation.py: the 409's
   `reason` of a replacement's continuation while that Replace's launch still
   holds the reservation, as after a lost reply. */
export const REPLACEMENT_PENDING = 'replacement_pending';

/* Mirrored in cowork-server's cowork/factory/contract.py: the 409's `reason`
   of a coordinator start, and the go check's refusal, while the project's
   coordinator runs. */
export const COORDINATOR_RUNNING = 'coordinator_running' satisfies GoRefusal;

/* Mirrored in cowork-server's cowork/factory/contract.py: the 422's `reason`
   of a Start's answer while a repository its work item holds has no checkout
   on this computer. The body's `repositories` names each one, and no go is
   recorded. */
export const REPOSITORY_NOT_CLONED = 'repository_not_cloned';

/* Mirrored in cowork-server's cowork/factory/contract.py: the 409's `reason`
   of a Start that sends no Mode pick and names the mode its pill showed
   (`shown_mode`), when its work item would start in another mode. The body's
   `mode` names that mode. The sidecar makes nothing for it. */
export const START_MODE_CHANGED = 'mode_changed';

/* Mirrored in cowork-server's cowork/factory/contract.py: the 409's `reason`
   of a Start whose text holds bare ticket ids that link nothing, when its
   `shown_ticket_refs` (start_box.py's FactoryStartRequest) is empty. The body's `tickets` holds each id (UnlinkedTicket). The sidecar makes
   nothing for it. */
export const TICKETS_UNLINKED = 'tickets_unlinked';

/* Mirrored as TicketRefResult in cowork-server's cowork/factory/contract.py:
   why a bare ticket id links nothing. Linear has no such ticket in the
   project's team, or Cowork couldn't ask. */
export const TICKET_REF_RESULTS = ['not_found', 'could_not_check'] as const;
export type TicketRefResult = (typeof TICKET_REF_RESULTS)[number];

/* Mirrored in cowork-server's cowork/factory/contract.py: the most ids a
   Start names in `shown_ticket_refs`. */
export const SHOWN_TICKET_REFS_MAX = 10;

/* Mirrored in cowork-server's cowork/factory/source_titles.py: a bare ticket
   id that links nothing, and why. */
export interface UnlinkedTicket {
  readonly ref: string;
  readonly result: TicketRefResult;
}

/* The depths the coordinator's suggestion names. A depth shapes Start work
   only: `lean` runs it at the lowest effort its model takes from `low` up,
   with Ultracode off, and `thorough` at the kind's row's effort, or the
   highest level the model takes below it, with the row's Ultracode. */
export const SUGGESTION_DEPTHS = ['lean', 'thorough'] as const;
export type SuggestionDepth = (typeof SUGGESTION_DEPTHS)[number];

/* Mirrored in cowork-server: the project's coordinator's suggestion for a
   work item or a to-do, which it stores with `work_item_suggest`. The work
   item and the to-do carry it as the window reads them, and the sidecar
   sends null while "Suggest each agent's picks" is off. Each pick is null
   where the coordinator left it to the kind's row. */
export interface WorkItemSuggestion {
  readonly work_kind: WorkKind | null;
  /* A model id on the MindsHub menu for Claude Code (FACTORY_MODEL_MENU_PATH). */
  readonly model: string | null;
  readonly depth: SuggestionDepth | null;
  /* One sentence. */
  readonly reason: string;
  /* The coordinator's name, such as coord-auth. */
  readonly coordinator_name: string;
  /* ISO 8601. */
  readonly stored_at: string;
  /* The resource ids of the repositories the coordinator picked for the work
     item, which the sidecar also set as its repositories while the user had
     not changed them; null when it picked none. */
  readonly repositories?: readonly string[] | null;
  /* What the pick came from, for the Start card's count line; null with no pick. */
  readonly repositories_from?: RepositoriesFrom | null;
}

/* Mirrored in cowork-server's cowork/factory/work_item_contracts.py as
   RepositoriesFrom: what the coordinator read to pick a work item's
   repositories. */
export const REPOSITORIES_FROM = ['ticket', 'start_text', 'context'] as const;
export type RepositoriesFrom = (typeof REPOSITORIES_FROM)[number];

/* Mirrored in cowork-server's cowork/factory/ask_records.py as
   RepositoryAddRequest: a running agent's ask to add one of the Project's
   repositories to its work item (`repository_add`), on an ask of kind
   `repository_add`. Allow (`allow_once`) adds it and gives the agent a folder
   there; Deny (`deny`) tells the agent no. */
export interface RepositoryAddRequest {
  readonly resource_id: string;
  /* The repository's name as Project settings lists it. */
  readonly name: string;
  /* owner/name. */
  readonly repo: string;
  /* The agent's one-line reason. */
  readonly reason: string;
}

/* Mirrored in cowork-server's cowork/factory/contract.py: the route the
   window sends the MindsHub menu for Claude Code to. The sidecar uses it
   to resolve families, check suggestions and map depth to effort. It keeps
   the newest menu per user and answers 204, or 422 for an unreadable body. */
export const FACTORY_MODEL_MENU_PATH = '/api/v1/factory/model-menu';

/* Mirrored as FactoryModelMenu in cowork-server's cowork/factory/model_menu.py. */
export interface FactoryModelMenu {
  /* The default harness, as the Start box names it. */
  readonly harness: StartHarness;
  /* Versioned models in menu order, empty before the catalog loads. */
  readonly models: readonly FactoryModelMenuEntry[];
}

/* One model of the menu, with the levels the Start box's effort menu offers
   for it, lowest first: the catalog's levels for the model, or the levels
   the window knows for its own defaults. Empty where the window doesn't know
   the model's levels. */
export interface FactoryModelMenuEntry {
  readonly id: string;
  readonly efforts: readonly string[];
}

/* Mirrored in cowork-server's cowork/factory/contract.py and
   work_settings.py: the route of "Suggest each agent's picks" and "Mode for
   new work items", whose GET and PUT carry FactoryWorkSettings. With nothing
   stored, suggestions are on and new work items start in Manual. A PUT
   needs both fields and the window's proof. */
export const FACTORY_WORK_SETTINGS_PATH = '/api/v1/factory/work-settings';

/* Mirrored in cowork-server's cowork/factory/work_settings.py as
   WorkItemMode: a work item's mode, and the one new work items start in. */
export const WORK_ITEM_MODES = ['manual', 'auto'] as const;
export type WorkItemMode = (typeof WORK_ITEM_MODES)[number];

export interface FactoryWorkSettings {
  readonly suggest_picks: boolean;
  readonly new_work_item_mode: WorkItemMode;
}

/* Mirrored in cowork-server's cowork/factory/start_box.py.
   The coordinator's start card's POST body. */
export interface FactoryCoordinatorStartRequest {
  readonly request_id: string;
  readonly project_id: string;
  readonly pick: FactoryStartPick;
  /* The memory pressure the panel showed at the click, as on the Start box's
     request; null when it had no reading. */
  readonly memory_level: MemoryLevel | null;
}

/* Mirrored in cowork-server's cowork/factory/start_box.py. */
export interface FactoryCoordinatorStartReceipt {
  readonly proposal_ask_id: string;
  /* `coord-` and the project's name, such as coord-auth. */
  readonly name: string;
}

/* Mirrored in cowork-server's cowork/factory/coordinator.py.
   The project's coordinator whose launch is open, a Stopped one included. */
export interface FactoryCoordinatorSession {
  readonly session_id: string;
  readonly name: string;
  /* `stopped` after the user's Stop, which keeps the launch open, and
     `failed` after its process failed, whose launch still takes a resume:
     a resume brings either back on its own conversation. */
  readonly state: SessionState;
  /* ISO 8601. */
  readonly launched_at: string;
  /* The newest launch's seq, which a resume names. */
  readonly launch_seq: number;
  readonly harness: HostedHarness;
  /* The registered Claude process's payer. Earlier sidecars omit it. */
  readonly launch_mode?: 'own_login' | 'mindshub' | null;
  /* True while the coordinator is `stopped` and the user chose Leave it
     stopped on this stop's Restart card, so entering Factory or picking the
     project leaves it stopped. False in any other state. */
  readonly left_stopped: boolean;
  /* For a coordinator a Replace started: the old coordinator's note. */
  readonly started_from?: CoordinatorStartedFrom;
}

/* Mirrored in cowork-server's cowork/factory/coordinator.py. */
export interface CoordinatorStartedFrom {
  /* The old coordinator's resume page and the version the start read. */
  readonly page_id: string;
  readonly version: number;
  /* The old coordinator's name. */
  readonly writer_name: string;
  /* ISO 8601. */
  readonly written_at: string;
}

/* Mirrored in cowork-server's cowork/factory/coordinator.py.
   A message a coordinator sent the user with `mail_send(to = "user")`, in
   the coordinator's own words. */
export interface FactoryCoordinatorReply {
  readonly id: string;
  /* The sending coordinator's name, as Agents shows it. */
  readonly sender: string;
  readonly subject: string;
  readonly body: string;
  /* ISO 8601. */
  readonly sent_at: string;
}

/* Mirrored in cowork-server's cowork/factory/coordinator.py.
   An agent the user started from one of the project's coordinator
   proposals, for the panel's start line. */
export interface FactoryCoordinatorStart {
  /* The proposal's ask. */
  readonly ask_id: string;
  readonly flow_agent: FlowAgent;
  readonly work_item_id: string;
  readonly work_item_title: string;
  /* ISO 8601: when the user's go launched it. */
  readonly started_at: string;
}

/* Mirrored in cowork-server's cowork/factory/coordinator.py.
   The GET's answer: the name a coordinator for the project takes, the one
   that runs, or null when none does, its replies and the agents the user
   started from its proposals. Each list holds at most the newest
   PANEL_LIST_LIMIT (cowork/factory/coordinator.py), oldest first. */
export interface FactoryCoordinator {
  readonly lifecycle?: CoordinatorLifecycle | null;
  readonly project_id: string;
  readonly name: string;
  readonly coordinator: FactoryCoordinatorSession | null;
  /* From this coordinator and any earlier one. */
  readonly replies: readonly FactoryCoordinatorReply[];
  /* From this coordinator's proposals and any earlier one's. */
  readonly started: readonly FactoryCoordinatorStart[];
}
