import { isAbsolute, posix, win32 } from 'node:path';
import { diagnostic } from '../../shared/diagnostics';
import {
  CLAUDE_TRUST_WAIT_MARKER,
  EXTRA_FOLDER_MAX_CHARS,
  SIGN_OFF_NEXT_START_MARKER,
  type LaunchFailedRequest,
  CODEX_CONVERSATION_ID_PATTERN,
  CODEX_HOME_MAX_CHARS,
  ENGINE_RECORDS_DELETED,
  ERROR_CODE_HEADER,
  ERROR_FOLDER_HEADER,
  FACTORY_SESSION_SKILL_FILES_PATH,
  LAUNCH_EXTRA_FOLDERS_MAX,
  READ_FOLDERS_MAX,
  FLOW_AGENTS,
  GO_CHECK_PATH,
  GO_CHECK_TIMEOUT_SECONDS,
  GO_REFUSALS, ANTON_START_UNCONFIRMED, parseAntonTooOld, isServiceHarness, type AntonTooOld, type ServiceHarness,
  HELD_PLAN_GO_MODES,
  HOSTED_HARNESSES, START_HARNESSES,
  HOSTED_TAB_EXIT_PATH,
  HOSTED_TAB_PATH,
  HOSTED_TAB_RELAUNCH_PATH,
  HOSTED_TAB_REOPEN_PATH,
  HOSTED_TAB_VISIBILITY_PATH,
  HOSTED_TABS_RESTORABLE_PATH,
  REPAIR_MCP_SHIM_PATH,
  SIDELOAD_PATH,
  SESSION_ID_PATTERN,
  LAUNCH_FAILED_PATH,
  SESSION_END_PATH,
  CODEX_START_LINE_SHELL, WORK_KINDS,
  KNOWN_EXIT_HEADER, LAUNCH_SEQ_HEADER, SKILL_PAGING_HEADER, PROJECT_SKILLS_OFF_HEADER, REPLACED_SESSION_HEADER,
  NEWEST_LAUNCH_SEQ_HEADER,
  PERMISSION_MODE_FLAGS,
  PLUGIN_SKILL_NAME_PATTERN,
  PLUGIN_SKILLS_MAX,
  pluginSkillFilesRefusal,
  RELAUNCH_REFUSALS,
  SESSION_STATES,
  harnessOffers,
  isOneOf,
  type AgentWorkItem,
  type FlowAgent,
  type HostedHarness,
  type StartHarness,
  type GoCheckAnswer,
  type GoCheckRequest,
  type GoRefusal,
  type HeldPlanGo,
  type HostedTabExit,
  type HostedTabSpawned,
  type LaunchFailedReason,
  type PluginSkill,
  type PluginSkillFile,
  type RefusedSkill,
  type RelaunchAnswer,
  type SideloadAnswer,
  type RelaunchRefusal,
  type RelaunchRequest,
  type TrayReopenRequest,
  type KeptOnQuit,
  type RestorableTab,
  type SessionCloseEnd,
  type SubSessionLaunch,
  type SessionEndRequest,
  type WorktreeResource,
} from '../../shared/factory-contract';
import {
  WORKTREE_AUTHORITY_PATH, WORKTREE_PREVIEW_PATH, WORKTREE_REACQUIRE_PATH, WORKTREE_RECORDS_DELETED, WORKTREE_UNREACHABLE, parseHeld, validAuthority,
  refusedPortName, validPorts, validPreview, writesCode, type WorktreeAuthority, type WorktreeCall, type WorktreeOpening, type WorktreePreview,
} from '../../shared/factory-worktree';
import {
  decodedHeader, refusedSkill, refusedSkillDependency, type EndAgentResult, type LaunchAnswer, type LaunchRefusal, type RelaunchNoReason,
  type WriteUnansweredReason, type WriteUnavailableReason,
} from '../../shared/factory-launch';
import {
  QUEUED_START_HOLD_PATH, QUEUED_START_PATH, QUEUED_STARTS_PATH,
  type CancelQueuedStartResult, type QueuedStartHold, type QueuedStarts, type ReadyQueuedStart,
} from '../../shared/factory-queued-start';
export { refusedSkill } from '../../shared/factory-launch';
import { isResumeSignal, SESSION_RESUME_MISSING_TRANSCRIPT_PATH, SESSION_RESUME_SIGNAL_PATH, type ResumeSignal } from '../../shared/factory-resume';
import { parseClaudeTrust } from './claude-trust';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import { UI_LOCALE_HEADER, type SupportedLocale } from '../../shared/i18n/locales';

/*
 * Desktop main's calls to the sidecar for a Claude Code launch. Every call goes
 * only to the sidecar this app spawned and proved at start, with the bearer
 * token and the launch's app secret, and never follows a redirect. The go
 * check reads anything but a well-formed yes from that same sidecar run as a
 * no: an untrusted or stopped sidecar, a refusal, a timeout, a refused
 * connection, a redirect, an answer it can't read, or a secret that changed
 * while the call ran.
 */

/* The sidecar this app spawned, while it is proven and its child runs. */
export interface SidecarTarget {
  readonly origin: string;
  /* The bearer token and the app secret. */
  readonly headers: Record<string, string>;
  /* Changes when the sidecar restarts with a new secret. */
  readonly generation: string;
}

export interface LaunchClientDeps {
  readonly fetch: typeof fetch;
  /* null unless the sidecar is `protected` and its child is live. */
  readonly sidecar: () => SidecarTarget | null;
  readonly goCheckTimeoutMs?: number;
  readonly callTimeoutMs?: number;
}

/* A refusal for one of the Project's extra folders names the folder when
   the sidecar's header holds one desktop main can read, and null when not.
   A skill_unavailable refusal names the skill the same way. The folder and
   the skill go only to the window, never into a log. */
export type GoCheckNo =
  | { readonly kind: 'refused'; readonly code: Exclude<GoRefusal,
    'extra_folder_unavailable' | 'skill_unavailable' | 'skill_missing' | 'skill_cycle' | 'anton_too_old' | 'anton_port_name_not_supported'> }
  | { readonly kind: 'refused'; readonly code: 'extra_folder_unavailable'; readonly folder: string | null }
  | { readonly kind: 'refused'; readonly code: 'skill_unavailable'; readonly skill: RefusedSkill | null }
  | { readonly kind: 'refused'; readonly code: 'skill_missing' | 'skill_cycle'; readonly slug: string | null; readonly chain: readonly string[] }
  | { readonly kind: 'refused'; readonly code: 'anton_port_name_not_supported'; readonly port: string | null }
  | { readonly kind: 'refused'; readonly code: 'anton_too_old'; readonly refusal: AntonTooOld }
  | { readonly kind: 'app_secret_required' }
  | { readonly kind: 'sidecar_untrusted' }
  /* The Anton go was written, and a later step failed with an error that
     isn't a refusal, so the sidecar can't say whether its first turn started
     (503 ANTON_START_UNCONFIRMED). */
  | { readonly kind: 'anton_start_unconfirmed' }
  /* The yes may have been written: the caller ends that launch. */
  | { readonly kind: 'unanswered'; readonly reason: WriteUnansweredReason; readonly status: number | null }
  /* Nothing was written. */
  | { readonly kind: 'unavailable'; readonly reason: WriteUnavailableReason; readonly status: number | null };

export type GoCheckResult =
  | { readonly ok: true; readonly answer: GoCheckAnswer; readonly target: SidecarTarget }
  | { readonly ok: false; readonly no: GoCheckNo };

export type CallResult = { readonly ok: true } | { readonly ok: false; readonly status: number | null };

/* The restorable list. `status` is null when no proven sidecar answered,
   and the answer's status when it refused or its body couldn't be read. */
export type RestorableTabsResult =
  | { readonly ok: true; readonly tabs: readonly RestorableTab[] }
  | { readonly ok: false; readonly status: number | null };

/* Why a relaunch launched nothing. `refused`: the sidecar's refusal.
   `stale_launch`: 412 or
   428, the launch seq the request named is not the session's newest launch;
   `newestSeq` is the newest launch's seq when the answer names it in
   NEWEST_LAUNCH_SEQ_HEADER, else null. `unanswered` and `unavailable` read
   as the go check's do: the first may have written the new launch, the
   second wrote nothing. */
export type RelaunchNo =
  | {
    readonly kind: 'refused';
    readonly code: Exclude<RelaunchRefusal, 'extra_folder_unavailable' | 'skill_unavailable' | 'skill_missing' | 'skill_cycle' | 'stale_passage'>;
    readonly status: number;
  }
  | { readonly kind: 'refused'; readonly code: 'skill_missing' | 'skill_cycle'; readonly status: number; readonly slug?: string | null; readonly chain?: readonly string[] }
  /* A tray send's reopen whose note is still on an older version than the
     page's head. `staleNoteIds` are the notes its body names, absent when
     the body named none desktop main could read. */
  | { readonly kind: 'refused'; readonly code: 'stale_passage'; readonly status: number; readonly staleNoteIds?: readonly string[] }
  | { readonly kind: 'refused'; readonly code: 'extra_folder_unavailable'; readonly status: number; readonly folder: string | null }
  | { readonly kind: 'refused'; readonly code: 'skill_unavailable'; readonly status: number; readonly skill: RefusedSkill | null }
  | { readonly kind: 'stale_launch'; readonly status: number; readonly newestSeq: number | null }
  | { readonly kind: 'sidecar_untrusted' }
  | Extract<GoCheckNo, { readonly kind: 'unanswered' | 'unavailable' }>;

export type RelaunchResult =
  | { readonly ok: true; readonly answer: RelaunchAnswer }
  | { readonly ok: false; readonly no: RelaunchNo };

/* A hosted reopen's answer (TrayReopenAnswer): the relaunch's, and its send
   as the sidecar sent it, which the tray's parser reads
   (tray-send.ts's parseTraySendAnswer). */
export type ReopenResult =
  | { readonly ok: true; readonly answer: RelaunchAnswer; readonly send: unknown }
  | { readonly ok: false; readonly no: RelaunchNo };

/* A short reason for a relaunch's no, for a log line or a Resume's failure. */
export function relaunchNoReason(no: RelaunchNo): RelaunchNoReason {
  if (no.kind === 'refused') return no.code;
  if (no.kind === 'unanswered') return `relaunch_unanswered_${no.reason}`;
  if (no.kind === 'unavailable') return `relaunch_unavailable_${no.reason}`;
  return no.kind;
}

/* The hosted tab's row. `launchEnded`: the sidecar answered 404
   launch_ended, since the user ended the launch, so no retry of the row can
   land. The sidecar still takes the exit's receipt. */
export type HostedTabPutResult =
  | { readonly ok: true; readonly replacedSession?: string }
  | { readonly ok: false; readonly status: number | null; readonly launchEnded: boolean };

/* End agent's post. `status` is null when the post got no answer (a timeout
   or a transport failure), which the launcher asks again, as it does a 5xx. */
export type EndSessionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: Extract<EndAgentResult, { ok: false }>['reason']; readonly status: number | null };

export interface TokenHashes {
  readonly hooks: string;
  readonly mcp: string;
  readonly telemetry: string;
  readonly inference?: string;
}

export interface EngineOpening {
  readonly flowAgent: Exclude<FlowAgent, 'coordinator'>;
  readonly sessionId: string | null;
}

export interface LaunchClient {
  previewWorktree(opening: WorktreeOpening): Promise<WorktreeCall<WorktreePreview>>;
  worktreeAuthority(sessionId: string): Promise<WorktreeCall<WorktreeAuthority>>;
  reacquireWorktree(sessionId: string, expectedHolder: string | null): Promise<WorktreeCall<true>>;
  engineOpening(workItemId: string, askId: string, openedSeq: number, harness?: ServiceHarness): Promise<EngineOpening | null>;
  /* `uiLocale` names the app's language to the sidecar in UI_LOCALE_HEADER,
     and null sends no header. */
  goCheck(request: GoCheckRequest, uiLocale?: SupportedLocale | null): Promise<GoCheckResult>;
  registerTokens(sessionId: string, launchSeq: number, hashes: TokenHashes): Promise<CallResult>;
  repairMcpShim(helper: 'cowork-mcp' | 'cowork-mail'): Promise<CallResult>;
  /* Whether the user's last managed settings lock the sideload flags, and
     whether `projectId` has no repository. null when no proven sidecar
     answered with a readable body. */
  sideload(projectId: string | null): Promise<SideloadAnswer | null>;
  setVisible(sessionId: string, visible: boolean, launchSeq?: number): Promise<CallResult>;
  revokeTokens(sessionId: string, launchSeq: number): Promise<CallResult>;
  /* `folder` names the extra folder an `extra_folder_unavailable` failure
     found missing. A sidecar without SIGN_OFF_NEXT_START_MARKER refuses it,
     so it goes only to one that serves the marker. */
  launchFailed(sessionId: string, reason: LaunchFailedReason, askId?: string, expectedOpenedSeq?: number, folder?: string): Promise<CallResult>;
  putHostedTab(sessionId: string, body: HostedTabSpawned & { readonly knownExit?: HostedTabExit }, launchSeq?: number): Promise<HostedTabPutResult>;
  hostedTabExit(sessionId: string, body: HostedTabExit, launchSeq?: number): Promise<CallResult>;
  /* Records the user's End agent: the sidecar ends the agent and withdraws its
     asks. `askIds` are the asks the confirm named; null ends without
     comparing them with the asks the end withdraws. `close` ends the agent
     for its work item's close instead, once that close's end is due. */
  endSession(sessionId: string, askIds: readonly string[] | null, close?: SessionCloseEnd): Promise<EndSessionResult>;
  /* The signed-in owner's hosted agents a start brings back. */
  restorableTabs(includeStopped?: boolean): Promise<RestorableTabsResult>;
  /* Appends a new launch of the session. `launchSeq` names its newest
     launch, which the sidecar requires. */
  relaunch(sessionId: string, body: RelaunchRequest, launchSeq: number): Promise<RelaunchResult>;
  /* Reopens an ended hosted writer with a Proposed tray send's notes, on the
     user's recorded go (HOSTED_TAB_REOPEN_PATH). It reads as the relaunch. */
  reopen(sessionId: string, body: TrayReopenRequest, launchSeq: number): Promise<ReopenResult>;
  /* Whether the proven sidecar lists `marker` among the Factory API markers
     it speaks (GET FACTORY_API_VERSION_PATH), read once per sidecar run:
     `unread` when no proven sidecar answered with a readable list. */
  servesMarker(marker: string): Promise<MarkerRead>;
  /* The session's launch and state as the sidecar's projection holds them
     now (SESSION_RESUME_SIGNAL_PATH), or null when no proven sidecar
     answered with a readable signal. */
  resumeSignal(sessionId: string, timeoutMs?: number): Promise<ResumeSignal | null>;
}

/* The route that answers the sidecar's Factory API markers
   (FACTORY_VERSION_PATH in src/renderer/cowork/factory/factoryVersion.js). */
export const FACTORY_API_VERSION_PATH = '/api/v1/factory/version';

/* Whether the sidecar serves a Factory API marker: it lists the marker
   (`served`), lists others but not it (`not_served`), or no list could be
   read (`unread`), as when no proven sidecar answered or the read failed. */
export type MarkerRead = 'served' | 'not_served' | 'unread';

const LOGGER = 'main.factory.launch';

const GO_CHECK_TIMEOUT_MS = GO_CHECK_TIMEOUT_SECONDS * 1000;
const CALL_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The ids of the notes a stale_passage refusal names: the tray send
   route's 422 body (TrayStaleNotes), read at the top or under FastAPI's
   `detail`, and the hosted reopen's 409, whose `notes` sit beside its
   `detail`. Null when the body names none. */
export function staleNoteIds(body: unknown): string[] | null {
  const stale = isRecord(body) && Array.isArray(body.notes) ? body : isRecord(body) && isRecord(body.detail) ? body.detail : null;
  const notes = stale?.notes;
  return Array.isArray(notes) && notes.every(note => typeof note === 'string' && note.length > 0) ? notes : null;
}

function stringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/* A Cowork or Claude Code session id, which names a folder or a transcript. */
function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

/* A folder claude runs in or reads, which desktop main passes as a path. */
function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0');
}

/* Claude Code's memory folder for the launch: absolute, as its
   autoMemoryDirectory setting takes it, or null when none is in effect. */
function memoryFolderOrNull(value: unknown): value is string | null {
  return value === null || isAbsolutePath(value);
}

/* The fields of a go check's and a relaunch's yes that this desktop requires
   and that the sidecar's answers gained last. Any sidecar older than this
   desktop's contract leaves them out. */
const NEWEST_ANSWER_FIELDS = ['library_folders'] as const;

/* Why desktop main couldn't take a yes: `version_mismatch` when the body
   lacks one of NEWEST_ANSWER_FIELDS, as a sidecar older than this desktop
   sends it, and `unreadable` for any other body. */
function unusableAnswer(body: unknown): Extract<WriteUnansweredReason, 'version_mismatch' | 'unreadable'> {
  return isRecord(body) && NEWEST_ANSWER_FIELDS.some((field) => body[field] === undefined) ? 'version_mismatch' : 'unreadable';
}

/* The Project's extra folders on a go check's or a relaunch's answer. A
   sidecar that predates the field sends none, which reads as no folders. A
   present value is a list of at most LAUNCH_EXTRA_FOLDERS_MAX absolute,
   NUL-free paths, the Project's saved extra folders and its own Library
   folder, or null, which refuses the whole answer, since each becomes an
   --add-dir. */
function parseExtraFolders(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > LAUNCH_EXTRA_FOLDERS_MAX || !value.every(isAbsolutePath)) return null;
  return [...value];
}

/* Every Project's Library folder on a go check's or a relaunch's answer: a
   list of absolute, NUL-free paths, which desktop main compares with the
   tab's agent config folders, or null, which refuses the whole answer. A
   sidecar that predates the field sends none, which NEWEST_ANSWER_FIELDS
   reads as a sidecar older than this desktop. */
function parseLibraryFolders(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(isAbsolutePath)) return null;
  return [...value];
}

/* The folders the agent reads and never writes on a go check's or a
   relaunch's answer: a list of at most READ_FOLDERS_MAX absolute, NUL-free
   paths, or null, which refuses the whole answer, since each becomes a read
   rule in a Claude Code tab's settings. The sidecar leaves the field out
   when the list is empty, so a missing field reads as no folders, and it
   never joins NEWEST_ANSWER_FIELDS. A Codex tab gets nothing for them:
   Cowork starts it with the user's sandbox or a read-only or
   workspace-write one (codexAskFirstArgs in codex-args.ts), and each of
   those reads the whole disk. */
function parseReadFolders(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > READ_FOLDERS_MAX || !value.every(isAbsolutePath)) return null;
  return [...value];
}

/* The folder a refusal names in ERROR_FOLDER_HEADER. null when the header
   is absent, isn't valid percent-encoding, or decodes to anything but an
   absolute, NUL-free path. */
export function refusedFolder(headers: Headers): string | null {
  const folder = decodedHeader(headers, ERROR_FOLDER_HEADER);
  return folder !== null && isAbsolutePath(folder) ? folder : null;
}

/* The server names of a UNC root that Python's pathlib reads as Windows's
   device namespace (\\?\ and \\.\), whose roots it splits differently from
   path.win32. */
const WINDOWS_DEVICE_SERVERS: ReadonlySet<string> = new Set(['?', '.', '?.']);

/* Whether the sidecar's HostedTabSpawned takes a Codex home or Claude config directory
   (_absolute_path in cowork-server's cowork/factory/contract.py), which
   answers 422 to a spawn record that names any other: at most
   CODEX_HOME_MAX_CHARS, no NUL, and absolute as Python's pathlib reads a
   path on the platform the sidecar shares with desktop main. On macOS and
   Linux that is a leading slash. On Windows it is a drive with a root
   (C:\codex, D:/codex) or a UNC share (\\server\share\codex), so the root
   path.win32 parses must be more than a separator: path.win32.isAbsolute
   also takes a rooted path with no drive (\codex), which resolves against
   each process's current drive. A device-namespace root goes unsent too,
   since Python 3.12 refuses some that path.win32 parses as a share. */
export function sidecarTakesConfigDir(home: string, platform: NodeJS.Platform = process.platform): boolean {
  if (home.length > CODEX_HOME_MAX_CHARS || home.includes('\0')) return false;
  if (platform !== 'win32') return posix.isAbsolute(home);
  const { root } = win32.parse(home);
  const server = root.split(/[\\/]/)[2];
  return win32.isAbsolute(home) && root.length > 1 && (server === undefined || !WINDOWS_DEVICE_SERVERS.has(server));
}

/* The agent and its work item: null for the coordinator, which works for its
   whole Cowork project, and a string for every other agent. null for any
   other pairing, which the go check's answer never carries. */
function agentWorkItem(agent: FlowAgent, value: unknown): AgentWorkItem | null {
  if (agent === 'coordinator') return value === null ? { flow_agent: agent, work_item_id: null } : null;
  return typeof value === 'string' ? { flow_agent: agent, work_item_id: value } : null;
}

/* A sub-session's launch facts, which come exactly with a sub-session's
   answer. null refuses the whole answer, and undefined is another agent's. */
function parseSubSession(agent: FlowAgent, value: unknown): SubSessionLaunch | undefined | null {
  if (agent !== 'sub_session') return value === undefined ? undefined : null;
  if (!isRecord(value) || typeof value.parent_session_id !== 'string' || value.parent_session_id === '') return null;
  const { fork_of: forkOf, fork_config_dir: configDir, parent_folders: folders } = value;
  if (forkOf !== null && !isSessionId(forkOf)) return null;
  if (configDir !== null && (typeof configDir !== 'string' || !sidecarTakesConfigDir(configDir))) return null;
  if (!Array.isArray(folders) || !folders.every(isAbsolutePath) || typeof value.may_write !== 'boolean') return null;
  return {
    parent_session_id: value.parent_session_id, fork_of: forkOf, fork_config_dir: configDir, parent_folders: [...folders],
    may_write: value.may_write,
  };
}

/* The yes, only when every field has the contract's type and it names the
   session the request named; anything else reads as no answer. */
export function parseGoCheckAnswer(body: unknown, sessionId: string, harness: StartHarness = 'claude_code'): GoCheckAnswer | null {
  if (!isRecord(body)) return null;
  const b = body;
  if (b.session_id !== sessionId) return null;
  if (typeof b.launch_seq !== 'number' || !Number.isSafeInteger(b.launch_seq) || b.launch_seq < 1) return null;
  if (typeof b.name !== 'string' || b.name === '') return null;
  if (!isOneOf(FLOW_AGENTS, b.flow_agent)) return null;
  const workItem = agentWorkItem(b.flow_agent, b.work_item_id);
  if (!workItem) return null;
  /* The coordinator runs in a hosted tab alone, so a Codex engine start always has a work item. */
  if (isServiceHarness(harness) && workItem.work_item_id === null) return null;
  const subSession = parseSubSession(b.flow_agent, b.sub_session);
  if (subSession === null) return null;
  const launchMode = b.launch_mode === undefined && harness === 'claude_code' ? 'own_login' : b.launch_mode;
  if (launchMode !== null && launchMode !== 'own_login' && launchMode !== 'mindshub') return null;
  if (b.harness !== harness || (harness === 'claude_code') !== (launchMode !== null)) return null;
  if (launchMode === 'mindshub' && typeof b.project_id !== 'string') return null;
  if (!stringOrNull(b.model) || !stringOrNull(b.effort)) return null;
  if (typeof b.ultracode !== 'boolean') return null;
  if (b.mode !== 'manual' && b.mode !== 'auto') return null;
  if (b.permission_mode !== null && !isOneOf(PERMISSION_MODE_FLAGS, b.permission_mode)) return null;
  if (typeof b.start_line !== 'string' || typeof b.memory_md !== 'string') return null;
  if (!memoryFolderOrNull(b.auto_memory_directory)) return null;
  if (b.ask_first !== undefined && typeof b.ask_first !== 'boolean') return null;
  if (b.plan_approved !== undefined && typeof b.plan_approved !== 'boolean') return null;
  /* The sidecar approves a part's edits only for a Claude Code Build part
     that asks first in the Inbox or starts in auto mode (_part_plan_approved
     in cowork-server's cowork/factory/launches.py). */
  const approvesPart = (b.ask_first === true || b.permission_mode === 'auto') && b.flow_agent === 'build' && harness === 'claude_code';
  if (b.plan_approved === true && !approvesPart) return null;
  const pluginSkills = parsePluginSkills(b.plugin_skills);
  if (!pluginSkills || typeof b.sideload_locked !== 'boolean' || typeof b.hooks_locked !== 'boolean') return null;
  if (b.start_line_without_plugin != null && typeof b.start_line_without_plugin !== 'string') return null;
  if (b.memory_without_plugin != null && typeof b.memory_without_plugin !== 'string') return null;
  if (b.factory_plugin_enabled != null && typeof b.factory_plugin_enabled !== 'boolean') return null;
  if (b.plugin_skills_next != null && (b.plugin_skills_next !== pluginSkills.length || pluginSkills.length === 0)) return null;
  const extraFolders = parseExtraFolders(b.extra_folders);
  const libraryFolders = parseLibraryFolders(b.library_folders);
  const claudeTrust = parseClaudeTrust(b.claude_trust);
  const readFolders = parseReadFolders(b.read_folders);
  if (!extraFolders || !libraryFolders || !claudeTrust || !readFolders) return null;
  return {
    session_id: sessionId,
    launch_seq: b.launch_seq,
    name: b.name,
    ...workItem,
    ...(b.ask_first === true && { ask_first: true }),
    ...(b.plan_approved === true && { plan_approved: true }),
    harness,
    launch_mode: launchMode,
    ...(typeof b.project_id === 'string' && { project_id: b.project_id }),
    ...(subSession && { sub_session: subSession }),
    model: b.model,
    effort: b.effort,
    ultracode: b.ultracode,
    mode: b.mode,
    permission_mode: b.permission_mode,
    start_line: b.start_line,
    ...(typeof b.start_line_without_plugin === 'string' && { start_line_without_plugin: b.start_line_without_plugin }),
    memory_md: b.memory_md,
    auto_memory_directory: b.auto_memory_directory,
    plugin_skills: pluginSkills,
    ...(typeof b.plugin_skills_next === 'number' && { plugin_skills_next: b.plugin_skills_next }),
    ...(typeof b.memory_without_plugin === 'string' && { memory_without_plugin: b.memory_without_plugin }),
    ...(typeof b.factory_plugin_enabled === 'boolean' && { factory_plugin_enabled: b.factory_plugin_enabled }),
    sideload_locked: b.sideload_locked,
    hooks_locked: b.hooks_locked,
    extra_folders: extraFolders,
    claude_trust: claudeTrust,
    library_folders: libraryFolders,
    read_folders: readFolders,
  };
}

/* What a quit keeps of the row's agent, only when each count is a
   non-negative safe integer, else null. The count only words the quit
   dialog's line, so a count out of shape leaves the row whole without it,
   and never stops the agent's restore. */
function readKeptOnQuit(value: unknown): KeptOnQuit | null {
  if (!isRecord(value)) return null;
  const { plans, questions, requests } = value;
  const counted = (count: unknown): count is number => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
  return counted(plans) && counted(questions) && counted(requests) ? { plans, questions, requests } : null;
}

/* One restorable row, only when every field has the contract's type. Its
   `kept_on_quit` is the exception: it reads leniently (readKeptOnQuit). */
function parseRestorableTab(row: unknown): RestorableTab | null {
  if (!isRecord(row)) return null;
  if (!isSessionId(row.session_id) || !isPositiveInteger(row.launch_seq)) return null;
  if (typeof row.name !== 'string' || row.name === '' || !isOneOf(FLOW_AGENTS, row.flow_agent)) return null;
  if (!stringOrNull(row.work_item_id) || !stringOrNull(row.work_item_title) || !stringOrNull(row.project_label)) return null;
  if (!isOneOf(SESSION_STATES, row.state) || typeof row.tab_open !== 'boolean') return null;
  if (row.project_id !== undefined && typeof row.project_id !== 'string') return null;
  if (row.launch_mode !== undefined && row.launch_mode !== null && !isOneOf(['own_login', 'mindshub'] as const, row.launch_mode)) return null;
  if (row.conversation_empty !== undefined && typeof row.conversation_empty !== 'boolean') return null;
  if (row.claude_config_dir != null && (typeof row.claude_config_dir !== 'string' || !sidecarTakesConfigDir(row.claude_config_dir))) return null;
  if (row.inspect_only !== undefined && typeof row.inspect_only !== 'boolean') return null;
  if (row.cwd != null && !isAbsolutePath(row.cwd)) return null;
  if (row.worktree != null && (typeof row.worktree !== 'string' || !row.worktree)) return null;
  if (row.interrupted_step !== undefined && typeof row.interrupted_step !== 'boolean') return null;
  if (row.pid !== null && !isPositiveInteger(row.pid)) return null;
  if (!isOneOf(HOSTED_HARNESSES, row.harness) || !conversationIdOrNull(row.harness, row.harness_session_id)) return null;
  const keptOnQuit = readKeptOnQuit(row.kept_on_quit);
  return {
    session_id: row.session_id,
    ...(row.cwd !== undefined && { cwd: row.cwd }),
    ...(row.worktree !== undefined && { worktree: row.worktree }),
    launch_seq: row.launch_seq,
    name: row.name,
    flow_agent: row.flow_agent,
    work_item_id: row.work_item_id,
    work_item_title: row.work_item_title,
    project_label: row.project_label,
    state: row.state,
    ...(row.project_id !== undefined && { project_id: row.project_id }),
    ...(row.launch_mode !== undefined && { launch_mode: row.launch_mode }),
    ...(row.conversation_empty !== undefined && { conversation_empty: row.conversation_empty }),
    ...(row.claude_config_dir !== undefined && { claude_config_dir: row.claude_config_dir }),
    ...(row.inspect_only !== undefined && { inspect_only: row.inspect_only }),
    ...(row.interrupted_step !== undefined && { interrupted_step: row.interrupted_step }),
    tab_open: row.tab_open,
    pid: row.pid,
    harness: row.harness,
    harness_session_id: row.harness_session_id,
    ...(keptOnQuit && { kept_on_quit: keptOnQuit }),
  };
}

/* A conversation id as its harness keeps one: Claude Code's session UUID, or
   Codex's lowercase UUID, which no `codex resume` reads as a flag. */
function conversationIdOrNull(harness: HostedHarness, value: unknown): value is string | null {
  if (value === null) return true;
  return harness === 'claude_code' ? isSessionId(value) : typeof value === 'string' && CODEX_CONVERSATION_ID_PATTERN.test(value);
}

/* The restorable list's rows, or null when any row breaks the contract, so a
   drift fails the whole list instead of dropping agents one by one. */
export function parseRestorableTabs(body: unknown): RestorableTab[] | null {
  if (!isRecord(body) || !Array.isArray(body.tabs)) return null;
  const tabs: RestorableTab[] = [];
  for (const row of body.tabs) {
    const tab = parseRestorableTab(row);
    if (!tab) return null;
    tabs.push(tab);
  }
  return tabs;
}

/* A Claude Code relaunch answer's held approval of the agent's plan: a mode
   the go starts in, a line with no NUL to type, and the approval's note,
   also with no NUL, or null. A note a sidecar from before it leaves out
   reads as null, as a blank one does. Any other value reads as none, so the
   relaunch starts as one without it would, and types nothing. */
export function parseHeldPlanGo(value: unknown): HeldPlanGo | undefined {
  if (!isRecord(value) || !isOneOf(HELD_PLAN_GO_MODES, value.permission_mode)) return undefined;
  const { line } = value;
  const note = value.note ?? null;
  if (typeof line !== 'string' || line.trim() === '' || line.includes('\0')) return undefined;
  if (note !== null && (typeof note !== 'string' || note.includes('\0'))) return undefined;
  return { permission_mode: value.permission_mode, line, note: note !== null && note.trim() !== '' ? note : null };
}

/* A relaunch's start line as a CLI argument takes it: text with a word and
   no NUL. */
function startLineText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
}

/* A Claude Code relaunch's worktree_resources: each folder's absolute,
   NUL-free path and its repository's resource id. A sidecar that predates
   the field, or has no folder to name, sends none, which reads as absent.
   null refuses the whole answer. */
function parseWorktreeResources(value: unknown): WorktreeResource[] | undefined | null {
  if (value == null) return undefined;
  if (!Array.isArray(value)) return null;
  const resources: WorktreeResource[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !isAbsolutePath(entry.path) || typeof entry.resource_id !== 'string' || entry.resource_id === '') return null;
    resources.push({ path: entry.path, resource_id: entry.resource_id });
  }
  return resources;
}

/* The relaunch's yes, only when every field has the contract's type and it
   names the session the request named. The folders are absolute, the
   conversation id is its harness's form and the name holds no NUL, since
   they become the CLI's arguments. The agent and its work item pair as the
   go check's answer pairs them. Each harness's answer takes its own efforts
   and leaves the other harness's fields empty. A Claude Code answer
   carries a start line only with an empty conversation, its line for an
   agent without Cowork's skills only beside that start line, and the
   resource id of each of its folders that is a worktree. A Codex answer
   carries at most one of a trust step and a start line, and a pick hint
   only when it opens Codex's picker. A Codex answer's plan_approved, which
   lets the resume take the agent's after-approval setting, holds only for
   an ask-first agent that writes code and resumes its conversation by id,
   with no trust step and no start line. A Claude Code answer's holds only
   for an agent that writes code and whose go asked first in the Inbox or
   picked auto mode. A Codex field that a sidecar from before it leaves
   out, or sends as null, reads as empty: false for trust_step, ask_first
   and plan_approved, and null for the others. */
export function parseRelaunchAnswer(body: unknown, sessionId: string): RelaunchAnswer | null {
  if (!isRecord(body)) return null;
  const b = body;
  if (b.session_id !== sessionId || !isPositiveInteger(b.launch_seq)) return null;
  if (typeof b.name !== 'string' || b.name === '' || b.name.includes('\0') || !isOneOf(FLOW_AGENTS, b.flow_agent)) return null;
  const workItem = agentWorkItem(b.flow_agent, b.work_item_id);
  if (!workItem) return null;
  const subSession = parseSubSession(b.flow_agent, b.sub_session);
  if (subSession === null) return null;
  if (!isAbsolutePath(b.cwd) || !stringOrNull(b.worktree)) return null;
  if (!Array.isArray(b.extra_dirs) || !b.extra_dirs.every(isAbsolutePath)) return null;
  if (!stringOrNull(b.model) || typeof b.conversation_empty !== 'boolean') return null;
  if (typeof b.memory_md !== 'string' || typeof b.tab_open !== 'boolean' || !validPorts(b.ports)) return null;
  if (!memoryFolderOrNull(b.auto_memory_directory)) return null;
  const pluginSkills = parsePluginSkills(b.plugin_skills);
  if (!pluginSkills || typeof b.sideload_locked !== 'boolean' || typeof b.hooks_locked !== 'boolean') return null;
  if (b.memory_without_plugin != null && typeof b.memory_without_plugin !== 'string') return null;
  if (b.factory_plugin_enabled != null && typeof b.factory_plugin_enabled !== 'boolean') return null;
  if (b.plugin_skills_next != null && (b.plugin_skills_next !== pluginSkills.length || pluginSkills.length === 0)) return null;
  const extraFolders = parseExtraFolders(b.extra_folders);
  const libraryFolders = parseLibraryFolders(b.library_folders);
  const claudeTrust = parseClaudeTrust(b.claude_trust);
  const readFolders = parseReadFolders(b.read_folders);
  if (!extraFolders || !libraryFolders || !claudeTrust || !readFolders) return null;
  const startLine = b.start_line ?? null;
  const trustStep = b.trust_step ?? false;
  const askFirst = b.ask_first ?? false;
  const planApproved = b.plan_approved ?? false;
  const pickHint = b.pick_hint ?? null;
  if (typeof trustStep !== 'boolean' || typeof askFirst !== 'boolean' || typeof planApproved !== 'boolean' || !stringOrNull(pickHint)) return null;
  const fields = {
    session_id: sessionId, launch_seq: b.launch_seq, name: b.name, ...workItem, ...(subSession && { sub_session: subSession }),
    cwd: b.cwd, worktree: b.worktree,
    extra_dirs: [...b.extra_dirs], extra_folders: extraFolders, claude_trust: claudeTrust, library_folders: libraryFolders, read_folders: readFolders, model: b.model,
    conversation_empty: b.conversation_empty,
    memory_md: b.memory_md, auto_memory_directory: b.auto_memory_directory, plugin_skills: pluginSkills,
    ...(typeof b.plugin_skills_next === 'number' && { plugin_skills_next: b.plugin_skills_next }),
    ...(typeof b.memory_without_plugin === 'string' && { memory_without_plugin: b.memory_without_plugin }),
    ...(typeof b.factory_plugin_enabled === 'boolean' && { factory_plugin_enabled: b.factory_plugin_enabled }),
    sideload_locked: b.sideload_locked,
    hooks_locked: b.hooks_locked,
    tab_open: b.tab_open, ports: { ...b.ports },
  };
  const oneOrNull = <T extends string>(values: readonly T[], value: unknown): value is T | null => value === null || isOneOf(values, value);
  if (b.harness === 'claude_code') {
    const launchMode = b.launch_mode ?? 'own_login';
    if (launchMode !== 'mindshub' && launchMode !== 'own_login') return null;
    if (b.claude_config_dir !== undefined && (typeof b.claude_config_dir !== 'string' || !sidecarTakesConfigDir(b.claude_config_dir))) return null;
    if (launchMode === 'mindshub' && typeof b.project_id !== 'string') return null;
    const effort = { harness: b.harness, effort: b.effort } as const;
    const resumeEffort = { harness: b.harness, effort: b.resume_effort } as const;
    if (!isSessionId(b.harness_session_id) || typeof b.ultracode !== 'boolean' || !stringOrNull(b.resume_model)) return null;
    if (!harnessOffers(effort) || !harnessOffers(resumeEffort)) return null;
    if (!oneOrNull(PERMISSION_MODE_FLAGS, b.permission_pick) || !oneOrNull(PERMISSION_MODE_FLAGS, b.permission_mode)) return null;
    if (b.permission_pick_holds !== undefined && typeof b.permission_pick_holds !== 'boolean') return null;
    if (trustStep || pickHint !== null) return null;
    /* Start again's start line starts a fresh session, so it comes only
       with an empty conversation, and the line for an agent without
       Cowork's skills only beside it. */
    if (startLine !== null && (!startLineText(startLine) || !b.conversation_empty)) return null;
    const withoutPlugin = b.start_line_without_plugin ?? null;
    if (withoutPlugin !== null && (startLine === null || !startLineText(withoutPlugin))) return null;
    const worktreeResources = parseWorktreeResources(b.worktree_resources);
    if (worktreeResources === null) return null;
    /* The sidecar sends an approved plan only for a writer whose go asked
       first in the Inbox, or for a Build part whose go picked auto mode
       (part_takes_worktree_rules in cowork-server's
       cowork/factory/launches.py). */
    if (planApproved && (!(askFirst || b.permission_pick === 'auto') || !writesCode(b.flow_agent))) return null;
    const heldPlanGo = parseHeldPlanGo(b.held_plan_go);
    return {
      ...fields, harness: 'claude_code', ...(b.launch_mode != null && { launch_mode: launchMode }),
      ...(typeof b.claude_config_dir === 'string' && { claude_config_dir: b.claude_config_dir }),
      ...(typeof b.project_id === 'string' && { project_id: b.project_id }), harness_session_id: b.harness_session_id, effort: effort.effort, ultracode: b.ultracode,
      resume_effort: resumeEffort.effort, resume_model: b.resume_model, permission_pick: b.permission_pick,
      permission_mode: b.permission_mode, ...(b.permission_pick_holds === true && { permission_pick_holds: true }), ...(heldPlanGo && { held_plan_go: heldPlanGo }),
      start_line: startLine, ...(withoutPlugin !== null && { start_line_without_plugin: withoutPlugin }),
      ...(worktreeResources !== undefined && { worktree_resources: worktreeResources }),
      trust_step: false, ask_first: askFirst, plan_approved: planApproved, pick_hint: null,
    };
  }
  if (b.harness !== 'codex_tab' || !conversationIdOrNull(b.harness, b.harness_session_id)) return null;
  const effort = { harness: b.harness, effort: b.effort } as const;
  const resumeEffort = { harness: b.harness, effort: b.resume_effort } as const;
  if (!harnessOffers(effort) || !harnessOffers(resumeEffort)) return null;
  if (b.ultracode !== false || b.resume_model !== null || b.permission_pick !== null || b.permission_mode !== null) return null;
  if (startLine !== null && !startLineText(startLine)) return null;
  if (trustStep && startLine !== null) return null;
  if (planApproved && (!askFirst || !writesCode(b.flow_agent) || b.harness_session_id === null || trustStep || startLine !== null)) return null;
  if (pickHint !== null && (b.harness_session_id !== null || startLine !== null || trustStep)) return null;
  return {
    ...fields, harness: 'codex_tab', harness_session_id: b.harness_session_id, effort: effort.effort, resume_effort: resumeEffort.effort,
    start_line: startLine, trust_step: trustStep, ask_first: askFirst, plan_approved: planApproved, pick_hint: pickHint,
    ultracode: false, resume_model: null, permission_pick: null, permission_mode: null,
  };
}

export function parseSideloadAnswer(body: unknown): SideloadAnswer | null {
  if (!isRecord(body) || typeof body.sideload_locked !== 'boolean' || typeof body.project_folder !== 'boolean') return null;
  if (body.factory_plugin_enabled != null && typeof body.factory_plugin_enabled !== 'boolean') return null;
  return {
    sideload_locked: body.sideload_locked, project_folder: body.project_folder,
    ...(typeof body.factory_plugin_enabled === 'boolean' && { factory_plugin_enabled: body.factory_plugin_enabled }),
  };
}

/* Each skill becomes a folder under plugin/skills, so a name is one lowercase
   folder name, and no two share one. Its files must pass
   pluginSkillFilesRefusal(), the rule both writers check again. A skill
   from a sidecar that predates `files` carries none, which reads as no
   files, so this desktop still starts agents beside an older sidecar; a
   null or any other value refuses the whole answer. A file's `executable`
   reads the same way: absent is false, and a value that isn't a boolean
   refuses. */
function parsePluginSkills(value: unknown): PluginSkill[] | null {
  if (!Array.isArray(value) || value.length > PLUGIN_SKILLS_MAX) return null;
  const skills: PluginSkill[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.markdown !== 'string') return null;
    if (!PLUGIN_SKILL_NAME_PATTERN.test(entry.name) || skills.some((skill) => skill.name === entry.name)) return null;
    const files = parsePluginSkillFiles(entry.files);
    if (!files) return null;
    skills.push({ name: entry.name, markdown: entry.markdown, files });
  }
  return skills;
}

function parsePluginSkillFiles(value: unknown): PluginSkillFile[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const files: PluginSkillFile[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.text !== 'string') return null;
    const executable = entry.executable === undefined ? false : entry.executable;
    if (typeof executable !== 'boolean') return null;
    files.push({ path: entry.path, text: entry.text, ...(executable && { executable: true }) });
  }
  return pluginSkillFilesRefusal(files) === null ? files : null;
}

/* The reacquire route's body. */
export function reacquireBody(sessionId: string, expectedHolder: string | null): { session_id: string; expected_holder_session_id: string | null } {
  return { session_id: sessionId, expected_holder_session_id: expectedHolder };
}

function sessionPath(template: string, sessionId: string): string {
  return template.replace('{session_id}', encodeURIComponent(sessionId));
}

// A caller without a recorded launch sequence omits the header.
export function launchHeaders(seq: number | undefined): Record<string, string> {
  return seq === undefined ? {} : { [LAUNCH_SEQ_HEADER]: String(seq) };
}

/* A launch seq a response header names, or null for a header that is
   missing or names no positive integer. */
function launchSeqHeader(value: string | null): number | null {
  if (value === null || !/^[0-9]+$/.test(value)) return null;
  const seq = Number(value);
  return isPositiveInteger(seq) ? seq : null;
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/* undici reports a refused redirect as a TypeError whose cause says so. */
function isRedirect(error: unknown): boolean {
  const cause = (error as { cause?: { message?: unknown } } | null)?.cause;
  return typeof cause?.message === 'string' && cause.message.includes('redirect');
}

/* A write that got no answer: a timeout or a lost connection may follow a
   committed write, while a refused connection or redirect wrote nothing. */
function writeNotAnswered(error: unknown): Extract<GoCheckNo, { readonly kind: 'unanswered' | 'unavailable' }> {
  if (isTimeout(error)) return { kind: 'unanswered', reason: 'timeout', status: null };
  if (isRedirect(error)) return { kind: 'unavailable', reason: 'redirect', status: null };
  if ((error as { cause?: { code?: string } })?.cause?.code === 'ECONNREFUSED') {
    return { kind: 'unavailable', reason: 'unreachable', status: null };
  }
  return { kind: 'unanswered', reason: 'transport', status: null };
}

/* A refused call's status, and its `detail` when the sidecar sent one as a string. */
interface Refusal {
  readonly status: number;
  readonly detail: string | null;
}

/* A worktree route's answer. The sidecar's 404, 409 and 422 refuse until
   something changes; any other failure may pass, so it reads as unreachable.
   A 409 is Held, or reacquire's refusal of an agent whose records were
   deleted, which names ENGINE_RECORDS_DELETED in ERROR_CODE_HEADER and holds
   no Held body. */
async function worktreeCall<T>(response: Response | null, valid: (body: unknown) => body is T): Promise<WorktreeCall<T>> {
  if (!response) return WORKTREE_UNREACHABLE;
  const body = await readJson(response);
  if (response.ok) return valid(body) ? { kind: 'ok', value: body } : WORKTREE_UNREACHABLE;
  if (response.status === 409) {
    if (response.headers.get(ERROR_CODE_HEADER) === ENGINE_RECORDS_DELETED) return WORKTREE_RECORDS_DELETED;
    const held = parseHeld(body);
    return held ? { kind: 'refused', status: 409, error: held.error, detail: held.held_by } : WORKTREE_UNREACHABLE;
  }
  if (response.status !== 404 && response.status !== 422) return WORKTREE_UNREACHABLE;
  const error = isRecord(body) && typeof body.error === 'string' ? body.error : 'invalid_request';
  return { kind: 'refused', status: response.status, error, detail: isRecord(body) && typeof body.git === 'string' ? body.git : null };
}

function acquired(body: unknown): body is { acquired: true } {
  return isRecord(body) && body.acquired === true;
}

export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/* One call's outcome: the sidecar's response, no sidecar this app can prove,
   or the error fetch threw (a timeout, a refused redirect or connection). */
export type SidecarCall =
  | { readonly kind: 'response'; readonly response: Response; readonly target: SidecarTarget }
  | { readonly kind: 'no_sidecar' }
  | { readonly kind: 'failed'; readonly error: unknown };

export interface SidecarRequest {
  readonly method: 'GET' | 'PUT' | 'POST' | 'DELETE';
  readonly path: string;
  /* Sent as JSON when present. */
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly timeoutMs: number;
}

/* One call to the sidecar this app spawned and proved, with the bearer token
   and the app secret, never following a redirect. */
export async function callSidecar(
  deps: Pick<LaunchClientDeps, 'fetch' | 'sidecar'>,
  { method, path, body, headers = {}, timeoutMs }: SidecarRequest,
): Promise<SidecarCall> {
  const target = deps.sidecar();
  if (!target) return { kind: 'no_sidecar' };
  try {
    const response = await deps.fetch(`${target.origin}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...target.headers,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { kind: 'response', response, target };
  } catch (error) {
    return { kind: 'failed', error };
  }
}

/* The restore pass, or a tray reopen, confirmed the recorded, nonempty
   conversation has no file. The proof names its exact launch so a
   concurrent relaunch remains untouched. */
export async function reportMissingTranscript(
  deps: Pick<LaunchClientDeps, 'fetch' | 'sidecar'>, row: Pick<RestorableTab, 'session_id' | 'launch_seq' | 'harness_session_id'>,
): Promise<boolean> {
  const result = await callSidecar(deps, {
    method: 'POST', path: sessionPath(SESSION_RESUME_MISSING_TRANSCRIPT_PATH, row.session_id),
    body: { launch_seq: row.launch_seq, harness_session_id: row.harness_session_id },
    headers: { [FACTORY_SIGNED_IN_HEADER]: '1' }, timeoutMs: CALL_TIMEOUT_MS,
  });
  return result.kind === 'response' && result.response.ok;
}

/* What the ask's answer route said to a queued Start's click:
   - recorded: the go is recorded.
   - refused: the route recorded no go, and `refusal` is what the launch ends
     with.
   - unknown: the post may have recorded it and its answer was lost, so only
     the launch's next step can tell. */
export type QueuedGoAnswer =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'refused'; readonly refusal: LaunchRefusal }
  | { readonly kind: 'unknown' };

/* Desktop main's calls for the queued Starts (queued-start.ts). */
export interface QueuedStartClient {
  /* The queued Starts that can start now and how many still wait, or null
     when no proven sidecar answered with a readable list. */
  list(): Promise<QueuedStarts | null>;
  /* Posts the stored click, with its `queued_at`, to the ask's answer route,
     as the window posts a Start (postFactoryAnswer in the renderer's
     useFactoryAsks.ts). */
  answer(askId: string, answer: LaunchAnswer): Promise<QueuedGoAnswer>;
  /* Keeps the queue from starting until the user clicks. `gone`: the ask no
     longer holds that queue, since it was canceled, replaced or answered. */
  hold(askId: string, queuedAt: string, hold: QueuedStartHold): Promise<'held' | 'gone' | 'failed'>;
  cancel(askId: string, queuedAt: string): Promise<CancelQueuedStartResult>;
}

/* A path of one ask, its id kept in one segment as askSegment() in the
   renderer's askRoute.ts keeps it: a plain id as it is, and any other as `~`
   and its UTF-8 bytes in base64url, which `id_encoding` names to the sidecar. */
function askPath(template: string, askId: string, query: Readonly<Record<string, string>> = {}): string {
  const plain = /^[A-Za-z0-9_-]{1,256}$/.test(askId);
  const segment = plain ? askId : '~' + Buffer.from(askId, 'utf8').toString('base64url');
  const search = new URLSearchParams({ ...query, ...(!plain && { id_encoding: 'base64url' }) }).toString();
  return template.replace('{ask_id}', () => segment) + (search && '?' + search);
}

const ASK_ANSWER_PATH = '/api/v1/factory/asks/{ask_id}/answer';

/* A listed queued Start desktop main can read. Its launch options are checked
   whole before the launch (readQueuedStartOptions in launch-wiring.ts). */
function isReadyQueuedStart(value: unknown): value is ReadyQueuedStart {
  if (!isRecord(value) || !isRecord(value.answer) || !isRecord(value.accepted)) return false;
  const { answer, accepted } = value;
  return typeof value.ask_id === 'string' && value.ask_id !== '' && typeof value.queued_at === 'string' && value.queued_at !== ''
    && typeof value.project_id === 'string' && typeof value.work_item_id === 'string' && isOneOf(FLOW_AGENTS, value.flow_agent)
    && (value.work_kind === null || isOneOf(WORK_KINDS, value.work_kind))
    && [value.part_label, value.branch_name, value.ui_locale, value.expected_holder].every(stringOrNull)
    && answer.decision === 'start' && isPositiveInteger(answer.opened_seq) && isRecord(answer.pick)
    && Array.isArray(accepted.acknowledged_warnings) && stringOrNull(accepted.skill_warning_revision)
    && Array.isArray(accepted.codex_checkouts) && (accepted.check_context === null || isRecord(accepted.check_context));
}

/* The list, without the rows desktop main can't read, or null for any other
   body. */
function parseQueuedStarts(body: unknown): QueuedStarts | null {
  if (!isRecord(body) || !Array.isArray(body.ready) || typeof body.waiting !== 'number') return null;
  const ready = body.ready.filter(isReadyQueuedStart);
  if (ready.length !== body.ready.length) diagnostic(LOGGER, 'WARNING', 'factory_queued_start_unreadable');
  return { ready, waiting: body.waiting };
}

/* Why a queued Start's click recorded no go, as the launch ends with it. Any
   reason the launch has no words of its own for says the ask changed. */
function clickRefusal(reason: unknown): LaunchRefusal {
  if (reason === 'queue_waits') return { code: 'worktree_busy' };
  if (reason === 'queue_changed') return { code: 'go_refused', go: 'go_changed' };
  if (reason === 'code_worktree_unavailable') return { code: 'launch_failed', reason: 'agent_writes_code' };
  if (reason === CODEX_START_LINE_SHELL) return { code: 'launch_failed', reason: 'start_line_refused' };
  if (isOneOf(GO_REFUSALS, reason)) return { code: 'go_refused', go: reason };
  return { code: 'start_answer_refused', reason: 'ask_changed' };
}

export function createQueuedStartClient(deps: LaunchClientDeps): QueuedStartClient {
  const call = (method: SidecarRequest['method'], path: string, body?: unknown) => callSidecar(deps, {
    method, path, body, headers: { [FACTORY_SIGNED_IN_HEADER]: '1' }, timeoutMs: deps.callTimeoutMs ?? CALL_TIMEOUT_MS,
  });
  const unsent: QueuedGoAnswer = { kind: 'refused', refusal: { code: 'go_unanswered' } };

  async function putHold(askId: string, queuedAt: string, hold: QueuedStartHold): Promise<number | null> {
    const sent = await call('PUT', askPath(QUEUED_START_HOLD_PATH, askId), { queued_at: queuedAt, hold });
    return sent.kind === 'response' ? sent.response.status : null;
  }

  return {
    async list() {
      const sent = await call('GET', QUEUED_STARTS_PATH);
      return sent.kind === 'response' && sent.response.ok ? parseQueuedStarts(await readJson(sent.response)) : null;
    },
    async answer(askId, answer) {
      const sent = await call('POST', askPath(ASK_ANSWER_PATH, askId), answer);
      if (sent.kind === 'no_sidecar') return unsent;
      if (sent.kind === 'failed') return writeNotAnswered(sent.error).kind === 'unanswered' ? { kind: 'unknown' } : unsent;
      const { response } = sent;
      if (response.ok) return { kind: 'recorded' };
      /* A 5xx can follow a committed go. */
      if (response.status >= 500) return { kind: 'unknown' };
      /* Any other status refuses the call itself, as a 401 does, and says
         nothing of the click. */
      if (response.status !== 404 && response.status !== 409 && response.status !== 422) return unsent;
      const body = await readJson(response);
      return { kind: 'refused', refusal: clickRefusal(isRecord(body) ? body.reason ?? body.detail : undefined) };
    },
    async hold(askId, queuedAt, hold) {
      let status = await putHold(askId, queuedAt, hold);
      /* The sidecar refuses a hold whose check carries more detail than it
         keeps (LAUNCH_CHECK_MAX_BYTES in cowork-server's ask_records.py).
         The hold stands without its checks, so the start isn't tried again
         and again. */
      if (status === 422 && hold.checks.length > 0) status = await putHold(askId, queuedAt, { ...hold, checks: [] });
      if (status === 200) return 'held';
      return status === 409 || status === 404 ? 'gone' : 'failed';
    },
    async cancel(askId, queuedAt) {
      const sent = await call('DELETE', askPath(QUEUED_START_PATH, askId, { queued_at: queuedAt }));
      if (sent.kind !== 'response') return { ok: false, reason: 'failed' };
      if (sent.response.ok) return { ok: true };
      const body = sent.response.status === 409 ? await readJson(sent.response) : undefined;
      return { ok: false, reason: isRecord(body) && body.reason === 'start_began' ? 'began' : 'failed' };
    },
  };
}

export function createLaunchClient(deps: LaunchClientDeps): LaunchClient {
  const goCheckTimeoutMs = deps.goCheckTimeoutMs ?? GO_CHECK_TIMEOUT_MS;
  const callTimeoutMs = deps.callTimeoutMs ?? CALL_TIMEOUT_MS;
  /* Each sidecar run's markers, by its generation. A read that failed is
     not kept, so the next call asks again. */
  const servedMarkers = new Map<string, Promise<readonly string[] | null>>();

  /* The markers the proven sidecar lists, or null when it answered no
     readable list. */
  async function readMarkers(): Promise<readonly string[] | null> {
    const sent = await callSidecar(deps, { method: 'GET', path: FACTORY_API_VERSION_PATH, timeoutMs: callTimeoutMs });
    if (sent.kind !== 'response' || !sent.response.ok) return null;
    const body = await readJson(sent.response);
    const markers = isRecord(body) ? body.factory_api_markers : undefined;
    return Array.isArray(markers) && markers.every((marker) => typeof marker === 'string') ? markers : null;
  }

  async function servesMarker(marker: string): Promise<MarkerRead> {
    const target = deps.sidecar();
    if (!target) return 'unread';
    let read = servedMarkers.get(target.generation);
    if (!read) {
      read = readMarkers();
      servedMarkers.set(target.generation, read);
    }
    const markers = await read;
    if (markers === null) {
      if (servedMarkers.get(target.generation) === read) {
        servedMarkers.delete(target.generation);
        diagnostic(LOGGER, 'WARNING', 'factory_api_markers_unread');
      }
      return 'unread';
    }
    return markers.includes(marker) ? 'served' : 'not_served';
  }

  /* servesMarker, asked once more after a read that failed. */
  async function servesMarkerRetried(marker: string): Promise<MarkerRead> {
    const served = await servesMarker(marker);
    return served === 'unread' ? servesMarker(marker) : served;
  }

  /* The sidecar's answer, or null when there is no proven sidecar or the
     call got no answer: a timeout, a refused redirect or a transport failure. */
  async function send(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
    timeoutMs = callTimeoutMs,
  ): Promise<Response | null> {
    const sent = await callSidecar(deps, { method, path, body, headers: extraHeaders, timeoutMs });
    return sent.kind === 'response' ? sent.response : null;
  }

  async function call(
    method: 'PUT' | 'POST' | 'DELETE',
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<CallResult> {
    const response = await send(method, path, body, extraHeaders);
    if (!response) return { ok: false, status: null };
    return response.ok ? { ok: true } : { ok: false, status: response.status };
  }

  /* Each page must advance by exactly the number of skills it carries, and
     every page must come from the same proven sidecar as the launch. */
  async function completeBundle<T extends GoCheckAnswer | RelaunchAnswer>(answer: T, target: SidecarTarget): Promise<T | null> {
    if (answer.plugin_skills_next == null) return answer;
    const skills = [...answer.plugin_skills];
    const names = new Set(skills.map(skill => skill.name));
    let next: number | null = answer.plugin_skills_next;
    const path = sessionPath(FACTORY_SESSION_SKILL_FILES_PATH, answer.session_id);
    while (next !== null) {
      if (deps.sidecar()?.generation !== target.generation) return null;
      const receipt = await callSidecar(deps, {
        method: 'GET', path: path + '?offset=' + next + (answer.harness === 'claude_code' && !answer.sideload_locked ? '&namespace_requires=true' : ''),
        headers: launchHeaders(answer.launch_seq), timeoutMs: callTimeoutMs,
      });
      if (receipt.kind !== 'response' || receipt.target.generation !== target.generation || !receipt.response.ok) return null;
      const page = await readJson(receipt.response);
      if (!isRecord(page) || deps.sidecar()?.generation !== target.generation) return null;
      const entries = parsePluginSkills(page.skills);
      if (!entries?.length || (page.next !== null && page.next !== next + entries.length)) return null;
      for (const skill of entries) {
        if (names.has(skill.name)) return null;
        names.add(skill.name);
        skills.push(skill);
      }
      next = page.next === null ? null : next + entries.length;
    }
    return { ...answer, plugin_skills: skills, plugin_skills_next: null };
  }

  async function readRefusal(response: Response): Promise<Refusal> {
    const json = await readJson(response);
    return { status: response.status, detail: isRecord(json) && typeof json.detail === 'string' ? json.detail : null };
  }

  return {
    async previewWorktree(opening) {
      return worktreeCall(await send('POST', WORKTREE_PREVIEW_PATH, opening), validPreview);
    },
    async worktreeAuthority(sessionId) {
      return worktreeCall(await send('GET', sessionPath(WORKTREE_AUTHORITY_PATH, sessionId), undefined), validAuthority);
    },
    async reacquireWorktree(session_id, expected_holder_session_id) {
      const call = await worktreeCall(await send('POST', WORKTREE_REACQUIRE_PATH, reacquireBody(session_id, expected_holder_session_id)), acquired);
      return call.kind === 'ok' ? { kind: 'ok', value: true } : call;
    },
    async engineOpening(workItemId, askId, openedSeq, harness = 'codex_engine') {
      const target = deps.sidecar();
      if (!target) throw new Error('Sidecar unavailable');
      const url = target.origin + '/api/v1/factory/work-items/' + encodeURIComponent(workItemId)
        + '/launch-opening?' + new URLSearchParams({ ask_id: askId });
      const response = await deps.fetch(url, {
        headers: { ...target.headers, [FACTORY_SIGNED_IN_HEADER]: '1' }, redirect: 'error', signal: AbortSignal.timeout(callTimeoutMs),
      });
      /* Any other harness reads every 404 as no opening, even from a sidecar
         that restarted during the read, so the launcher refuses go_changed. */
      if (response.status === 404 && harness !== 'anton') return null;
      const row = await readJson(response);
      if (deps.sidecar()?.generation !== target.generation) throw new Error('Sidecar changed');
      if (response.status === 404 && isRecord(row) && row.detail === 'launch_opening_not_found') return null;
      if (!response.ok) throw new Error('Launch opening unavailable');
      // Only a confirmed missing or superseded opening lets recovery release
      // an Anton worktree. An unreadable reply may hide a committed first turn.
      if (!isRecord(row) || row.work_item_id !== workItemId || row.ask_id !== askId || !isPositiveInteger(row.opened_seq)
        || !isRecord(row.pick) || !isOneOf(START_HARNESSES, row.pick.harness)
        || !isOneOf(FLOW_AGENTS, row.flow_agent) || row.flow_agent === 'coordinator') {
        if (harness === 'anton') throw new Error('Unreadable launch opening');
        return null;
      }
      if (row.opened_seq !== openedSeq || row.pick.harness !== harness) return null;
      if (row.state === 'approved' && row.session_id === null) return { flowAgent: row.flow_agent, sessionId: null };
      if (row.state === 'used' && isSessionId(row.session_id)) return { flowAgent: row.flow_agent, sessionId: row.session_id };
      if (harness === 'anton') throw new Error('Unreadable launch opening');
      return null;
    },
    async goCheck(request, uiLocale = null) {
      const sent = await callSidecar(deps, {
        method: 'POST', path: GO_CHECK_PATH, body: request, timeoutMs: goCheckTimeoutMs,
        headers: { [SKILL_PAGING_HEADER]: '1', ...(uiLocale !== null && { [UI_LOCALE_HEADER]: uiLocale }) },
      });
      if (sent.kind === 'no_sidecar') return { ok: false, no: { kind: 'sidecar_untrusted' } };
      if (sent.kind === 'failed') return { ok: false, no: writeNotAnswered(sent.error) };
      const { response, target } = sent;
      const json = await readJson(response);
      if (!response.ok) {
        const detail = isRecord(json) ? json.detail : undefined;
        if (response.status === 403 && detail === 'app_secret_required') {
          return { ok: false, no: { kind: 'app_secret_required' } };
        }
        if ((response.status === 404 || response.status === 409) && isOneOf(GO_REFUSALS, detail)) {
          if (detail === 'skill_missing' || detail === 'skill_cycle') {
            if (response.status !== 409) return { ok: false, no: { kind: 'unavailable', reason: 'status', status: response.status } };
            return { ok: false, no: refusedSkillDependency(detail, response.headers) };
          }
          if (detail === 'anton_port_name_not_supported') {
            let port: string | null = null;
            try {
              port = refusedPortName(decodeURIComponent(response.headers.get('X-Cowork-Port-Name') ?? ''));
            } catch { /* Keep the generic port refusal for an unreadable name. */ }
            return { ok: false, no: { kind: 'refused', code: detail, port } };
          }
          if (detail === 'anton_too_old') {
            const refusal = parseAntonTooOld((name) => response.headers.get(name));
            if (!refusal) return { ok: false, no: { kind: 'unavailable', reason: 'status', status: response.status } };
            return { ok: false, no: { kind: 'refused', code: detail, refusal } };
          }
          if (detail === 'extra_folder_unavailable') {
            return { ok: false, no: { kind: 'refused', code: detail, folder: refusedFolder(response.headers) } };
          }
          if (detail === 'skill_unavailable') {
            return { ok: false, no: { kind: 'refused', code: detail, skill: refusedSkill(response.headers) } };
          }
          return { ok: false, no: { kind: 'refused', code: detail } };
        }
        if (response.status === 503 && detail === ANTON_START_UNCONFIRMED) return { ok: false, no: { kind: 'anton_start_unconfirmed' } };
        /* A 5xx can follow a committed yes. */
        if (response.status >= 500) {
          return { ok: false, no: { kind: 'unanswered', reason: 'server_error', status: response.status } };
        }
        return { ok: false, no: { kind: 'unavailable', reason: 'status', status: response.status } };
      }
      if (deps.sidecar()?.generation !== target.generation) {
        return { ok: false, no: { kind: 'unanswered', reason: 'restarted', status: response.status } };
      }
      const answer = parseGoCheckAnswer(json, request.session_id, request.harness);
      if (!answer) return { ok: false, no: { kind: 'unanswered', reason: unusableAnswer(json), status: response.status } };
      const complete = await completeBundle(answer, target);
      return complete ? { ok: true, answer: complete, target }
        : { ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: response.status } };
    },
    registerTokens: (sessionId, launchSeq, hashes) =>
      call('PUT', `/api/v1/factory/sessions/${encodeURIComponent(sessionId)}/tokens`, hashes, launchHeaders(launchSeq)),
    revokeTokens: (sessionId, launchSeq) =>
      call('DELETE', `/api/v1/factory/sessions/${encodeURIComponent(sessionId)}/tokens`, undefined, launchHeaders(launchSeq)),
    repairMcpShim: (helper) => call('POST', REPAIR_MCP_SHIM_PATH + '?helper=' + helper, undefined),
    async sideload(projectId) {
      const query = projectId === null ? '' : '?' + new URLSearchParams({ project_id: projectId });
      const response = await send('GET', SIDELOAD_PATH + query, undefined, { [FACTORY_SIGNED_IN_HEADER]: '1' });
      if (!response?.ok) return null;
      return parseSideloadAnswer(await readJson(response));
    },
    setVisible: (sessionId, visible, seq) => call('PUT', sessionPath(HOSTED_TAB_VISIBILITY_PATH, sessionId), { tab_open: visible }, launchHeaders(seq)),
    async launchFailed(sessionId, reason, askId, expectedOpenedSeq, folder) {
      /* A folder the sidecar would refuse as too long would cost the whole
         report, and with it the ask's reopen. */
      const named = folder !== undefined && folder.length > 0 && folder.length <= EXTRA_FOLDER_MAX_CHARS
        && reason === 'extra_folder_unavailable' && await servesMarkerRetried(SIGN_OFF_NEXT_START_MARKER) === 'served';
      const body: LaunchFailedRequest = { reason, ask_id: askId, expected_opened_seq: expectedOpenedSeq, ...(named && { folder }) };
      return call('POST', sessionPath(LAUNCH_FAILED_PATH, sessionId), body);
    },
    async putHostedTab(sessionId, { knownExit, project_skills_off, trust_folders, ...rest }, seq) {
      const headers = launchHeaders(seq);
      if (project_skills_off === true) headers[PROJECT_SKILLS_OFF_HEADER] = '1';
      if (knownExit) headers[KNOWN_EXIT_HEADER] = JSON.stringify(knownExit);
      /* A sidecar without the marker refuses a field it doesn't know. While
         its markers stay unread, the field stays off, as for such a
         sidecar. */
      const served = trust_folders !== undefined && await servesMarkerRetried(CLAUDE_TRUST_WAIT_MARKER) === 'served';
      const body = served ? { ...rest, trust_folders } : rest;
      const response = await send('PUT', sessionPath(HOSTED_TAB_PATH, sessionId), body, headers);
      if (!response) return { ok: false, status: null, launchEnded: false };
      if (response.ok) {
        const replaced = response.headers.get(REPLACED_SESSION_HEADER);
        return { ok: true, ...(replaced && replaced !== sessionId && { replacedSession: replaced }) };
      }
      const { status, detail } = await readRefusal(response);
      return { ok: false, status, launchEnded: status === 404 && detail === 'launch_ended' };
    },
    hostedTabExit: (sessionId, body, seq) => call('POST', sessionPath(HOSTED_TAB_EXIT_PATH, sessionId), body, launchHeaders(seq)),
    async endSession(sessionId, askIds, close) {
      const body: SessionEndRequest = { ask_ids: askIds, ...(close && { close }) };
      const response = await send('POST', sessionPath(SESSION_END_PATH, sessionId), body);
      if (!response) return { ok: false, reason: 'failed', status: null };
      if (response.ok) return { ok: true };
      const { status, detail } = await readRefusal(response);
      if (status === 404) return { ok: false, reason: 'not_found', status };
      if (status === 409 && detail === 'close_check_changed') return { ok: false, reason: 'close_check_changed', status };
      return { ok: false, reason: 'failed', status };
    },
    async restorableTabs(includeStopped = false) {
      const path = HOSTED_TABS_RESTORABLE_PATH + (includeStopped ? '?include_stopped=true' : '');
      const response = await send('GET', path, undefined);
      if (!response) return { ok: false, status: null };
      if (!response.ok) return { ok: false, status: response.status };
      const tabs = parseRestorableTabs(await readJson(response));
      return tabs ? { ok: true, tabs } : { ok: false, status: response.status };
    },
    async relaunch(sessionId, body, seq) {
      const result = await postRelaunch(HOSTED_TAB_RELAUNCH_PATH, sessionId, body, seq, json => json);
      if (!result.ok) return result;
      if (body.launch_mode && (result.answer.harness !== 'claude_code' || result.answer.launch_mode !== body.launch_mode)) {
        return { ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: result.status } };
      }
      return { ok: true, answer: result.answer };
    },
    async reopen(sessionId, body, seq) {
      const result = await postRelaunch(HOSTED_TAB_REOPEN_PATH, sessionId, body, seq, json => (isRecord(json) ? json.launch : undefined));
      return result.ok ? { ok: true, answer: result.answer, send: isRecord(result.json) ? result.json.send : undefined } : result;
    },
    servesMarker,
    async resumeSignal(sessionId, timeoutMs) {
      const response = await send('GET', sessionPath(SESSION_RESUME_SIGNAL_PATH, sessionId), undefined, { [FACTORY_SIGNED_IN_HEADER]: '1' }, timeoutMs);
      if (!response?.ok) return null;
      const signal = await readJson(response);
      return isResumeSignal(signal) ? signal : null;
    },
  };

  /* The relaunch's post and its refusals, shared by the hosted reopen, whose
     answer holds the relaunch's under `launch` (`launchOf`). */
  async function postRelaunch(
    path: string, sessionId: string, body: RelaunchRequest | TrayReopenRequest, seq: number, launchOf: (json: unknown) => unknown,
  ): Promise<{ readonly ok: true; readonly answer: RelaunchAnswer; readonly json: unknown; readonly status: number } | { readonly ok: false; readonly no: RelaunchNo }> {
    const target = deps.sidecar();
    if (!target) return { ok: false, no: { kind: 'sidecar_untrusted' } };
    let response: Response;
    try {
      response = await deps.fetch(`${target.origin}${sessionPath(path, sessionId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...target.headers, ...launchHeaders(seq), [SKILL_PAGING_HEADER]: '1' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(goCheckTimeoutMs),
      });
    } catch (error) {
      return { ok: false, no: writeNotAnswered(error) };
    }
    const json = await readJson(response);
    if (!response.ok) {
      const { status } = response;
      const detail = isRecord(json) ? json.detail : undefined;
      if (status === 404 && detail === 'session_not_found') return { ok: false, no: { kind: 'refused', code: detail, status } };
      if (status === 409 && isOneOf(RELAUNCH_REFUSALS, detail)) {
        if (detail === 'skill_missing' || detail === 'skill_cycle') {
          const no = refusedSkillDependency(detail, response.headers);
          return { ok: false, no: no.slug || no.chain.length ? { ...no, status } : { kind: 'refused', code: detail, status } };
        }
        if (detail === 'extra_folder_unavailable') {
          return { ok: false, no: { kind: 'refused', code: detail, status, folder: refusedFolder(response.headers) } };
        }
        if (detail === 'skill_unavailable') {
          return { ok: false, no: { kind: 'refused', code: detail, status, skill: refusedSkill(response.headers) } };
        }
        if (detail === 'stale_passage') {
          const stale = staleNoteIds(json);
          return { ok: false, no: stale ? { kind: 'refused', code: detail, status, staleNoteIds: stale } : { kind: 'refused', code: detail, status } };
        }
        return { ok: false, no: { kind: 'refused', code: detail, status } };
      }
      if (status === 412 || status === 428) {
        return { ok: false, no: { kind: 'stale_launch', status, newestSeq: launchSeqHeader(response.headers.get(NEWEST_LAUNCH_SEQ_HEADER)) } };
      }
      /* A shim the sidecar couldn't repair is refused before the write,
         with a 503, so nothing was written. */
      if (status === 503 && detail === 'mcp_shim_unavailable') return { ok: false, no: { kind: 'refused', code: detail, status } };
      /* Any other 5xx can follow a committed relaunch. */
      if (status >= 500) return { ok: false, no: { kind: 'unanswered', reason: 'server_error', status } };
      return { ok: false, no: { kind: 'unavailable', reason: 'status', status } };
    }
    if (deps.sidecar()?.generation !== target.generation) {
      return { ok: false, no: { kind: 'unanswered', reason: 'restarted', status: response.status } };
    }
    const answer = parseRelaunchAnswer(launchOf(json), sessionId);
    if (!answer) return { ok: false, no: { kind: 'unanswered', reason: unusableAnswer(launchOf(json)), status: response.status } };
    const complete = await completeBundle(answer, target);
    return complete ? { ok: true, answer: complete, json, status: response.status }
      : { ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: response.status } };
  }
}
