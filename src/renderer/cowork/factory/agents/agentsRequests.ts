/*
 * The Agents list's requests: its saved view, an agent's close check, an
 * agent's own request to end kept running, End agent itself, and the delete
 * of one agent's records. Reads go through readFactoryRoute and writes
 * through authFetch, the authenticated transport every Factory route uses.
 * Desktop main adds the window's proof to the main window's own requests,
 * and the signed-in assertion to the records route's DELETE
 * (isFactorySessionRequest in src/main/server-token-listener.ts), so the
 * window sends neither. End agent goes to desktop main over the bridge, since
 * the sidecar's end route takes the app secret, which the window never holds.
 */
import {
  LINEAR_WRITE_KINDS, RECORDS_DELETE_CLEANUP_FAILED, RECORDS_DELETE_REFUSAL_STATUS, RECORDS_DELETE_REFUSALS, SESSION_CLOSE_CHECK_PATH,
  SESSION_CLOSE_KEEP_PATH, SESSION_RECORDS_PATH, type DraftPr, type LinearWriteKind, type RecordsDeleteRefusal,
} from '../../../../shared/factory-contract';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { authFetch, BASE } from '../../api';
import { parseDraftPr } from '../asks/types';
import { underBase, type ContractPath } from '../contractRoute';
import { FACTORY_READ_TIMEOUT_MS, readFactoryRoute } from '../factoryRead';
import { MalformedBody, oneOf, record } from '../health/parseHelpers';
import { count, optionalTexts } from '../inbox/inboxModel';
import { announceRecordsDelete } from '../records/recordsDeletes';
import { isAgentHarness, type AgentsPreferences } from './agentsModel';

/* cowork-server's window routes. */
export const AGENTS_PREFERENCES_PATH = '/factory/agents/preferences';

/** A contract path for one agent, under BASE, its id encoded as one path
    segment. */
export function sessionRoute(contractPath: ContractPath<`factory/sessions/{session_id}/${string}`>, sessionId: string): string {
  return underBase(contractPath).replace('{session_id}', () => encodeURIComponent(sessionId));
}

export function closeCheckPath(sessionId: string): string {
  return sessionRoute(SESSION_CLOSE_CHECK_PATH, sessionId);
}

export function keepRunningPath(sessionId: string): string {
  return sessionRoute(SESSION_CLOSE_KEEP_PATH, sessionId);
}

export function recordsPath(sessionId: string): string {
  return sessionRoute(SESSION_RECORDS_PATH, sessionId);
}

/* A route answered something other than its success. A body of the wrong
   shape throws MalformedBody instead, as the Inbox's parser does. */
export class AgentsRequestFailed extends Error {
  constructor(readonly status: number) {
    super(`Agents request returned HTTP ${status}`);
  }
}

function preferences(body: unknown): AgentsPreferences {
  const { work_item_id: workItem, harness, show_cost: showCost } = record(body);
  if ((workItem !== null && typeof workItem !== 'string') || (harness !== null && !isAgentHarness(harness))
    || typeof showCost !== 'boolean') throw new MalformedBody();
  return { work_item_id: workItem, harness, show_cost: showCost };
}

export async function readAgentsPreferences(signal: AbortSignal): Promise<AgentsPreferences> {
  const read = await readFactoryRoute(AGENTS_PREFERENCES_PATH, signal);
  if (read.kind !== 'body') throw new AgentsRequestFailed(404);
  return preferences(read.body);
}

/* Sends only the fields that changed; the sidecar answers the whole view.
   A save outlives the view that made it, so only its time bound aborts it. */
export async function saveAgentsPreferences(changes: Partial<AgentsPreferences>): Promise<AgentsPreferences> {
  const response = await authFetch(BASE + AGENTS_PREFERENCES_PATH, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
    signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new AgentsRequestFailed(response.status);
  return preferences(await response.json());
}

/* One ask End agent would withdraw. Mirrors CloseCheckAsk in
   cowork-server's cowork/factory/session_end.py. */
export interface CloseCheckAsk {
  ask_id: string;
  kind: string;
  summary: string;
  /* A draft PR ask's push and PR, from which the confirm words the ask's
     question in the window's language; missing on every other ask. */
  draft_pr?: DraftPr;
  /* What a Linear ask writes, from which the confirm words it as its card's
     heading does; missing on every other ask. */
  linear_kind?: LinearWriteKind;
  /* A Claude Code agent's own question's texts, from which the confirm words
     it as its card does, since its summary is only its tool's name; missing
     on every other ask. */
  question_texts?: string[];
}

/* What is still open on an agent, so End agent's confirm can name it.
   Mirrors CloseCheck in cowork-server's cowork/factory/session_end.py. */
export interface CloseCheck {
  session_id: string;
  name: string;
  open_asks: CloseCheckAsk[];
  running_turn: boolean;
  background_tasks: number;
  recurring_crons: number;
  /* The latest Stop's scheduled wakeups, one-shot or recurring. */
  pending_wakeups: number;
  /* The End closes the agent's work item: the agent is a General work
     item's Answer that has written its answer, or hands off in its chat.
     Close may still find something else open, which keeps it open. A
     sidecar that predates the field sends none, read as false. */
  closes_question: boolean;
  /* The uncommitted files in a sub-session's folders, which its End loses:
     some of the paths, each with its repository's name in front when the
     session has several folders, and how many there are. Its commits are
     kept. Absent with none, and for every other agent. */
  uncommitted_files?: string[];
  uncommitted_count?: number;
  /* The names of its folders Cowork couldn't read, so what their end loses is
     unknown. Absent with none, and for every other agent. */
  unread_folders?: string[];
}

/* A close check's body, read as CloseCheck. A body of another shape throws
   MalformedBody. */
export function parseSessionCloseCheck(body: unknown): CloseCheck {
  const check = record(body);
  const unreadFolders = optionalTexts(check.unread_folders);
  if (typeof check.session_id !== 'string' || typeof check.name !== 'string'
    || !Array.isArray(check.open_asks) || typeof check.running_turn !== 'boolean') throw new MalformedBody();
  return {
    session_id: check.session_id,
    name: check.name,
    open_asks: check.open_asks.map(value => {
      const item = record(value);
      if (typeof item.ask_id !== 'string' || typeof item.kind !== 'string'
        || typeof item.summary !== 'string') throw new MalformedBody();
      const draftPr = parseDraftPr(item.draft_pr);
      const linearKind = item.linear_kind == null ? null : oneOf(LINEAR_WRITE_KINDS, item.linear_kind);
      const questionTexts = optionalTexts(item.question_texts);
      return { ask_id: item.ask_id, kind: item.kind, summary: item.summary, ...(draftPr && { draft_pr: draftPr }),
        ...(linearKind && { linear_kind: linearKind }), ...(questionTexts && { question_texts: questionTexts }) };
    }),
    running_turn: check.running_turn,
    background_tasks: count(check.background_tasks),
    recurring_crons: count(check.recurring_crons),
    pending_wakeups: count(check.pending_wakeups),
    closes_question: optionalFlag(check.closes_question),
    ...(check.uncommitted_count !== undefined && {
      uncommitted_files: optionalTexts(check.uncommitted_files) ?? [], uncommitted_count: count(check.uncommitted_count),
    }),
    ...(unreadFolders && { unread_folders: unreadFolders }),
  };
}

/* A flag a sidecar may leave out: missing reads as false, and anything but a
   boolean throws MalformedBody. */
function optionalFlag(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

/* A 404 means the sidecar holds no such agent. */
export async function readCloseCheck(sessionId: string, signal: AbortSignal): Promise<CloseCheck> {
  const read = await readFactoryRoute(closeCheckPath(sessionId), signal);
  if (read.kind !== 'body') throw new AgentsRequestFailed(404);
  return parseSessionCloseCheck(read.body);
}

/* Answers an agent's own request to end with "keep running". Like a save,
   it outlives the card that sent it. */
export async function keepRunning(sessionId: string): Promise<void> {
  const response = await authFetch(BASE + keepRunningPath(sessionId), {
    method: 'POST', signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new AgentsRequestFailed(response.status);
}

/* Ends the agent for good. `askIds` are the asks the confirm named: the
   sidecar refuses with `close_check_changed` when the asks the end would
   withdraw differ. null ends without that comparison, for a confirm whose
   close check failed and that says any open ask closes. A bridge call that
   throws, as on a shell without End agent, ended nothing. */
export async function endAgent(sessionId: string, askIds: readonly string[] | null): Promise<EndAgentResult> {
  try {
    return await factoryLaunch.endAgent(sessionId, askIds);
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/* Why Delete records… didn't answer 204: the refusal the sidecar named, which
   deleted nothing; RECORDS_DELETE_CLEANUP_FAILED, a 500 that says the rows are
   gone and a step after the commit failed; or `failed` for any other answer, a
   network failure or the time bound. A `failed` delete may have removed the
   rows already too, and a retry of either finishes it. */
export type DeleteRecordsFailure = RecordsDeleteRefusal | typeof RECORDS_DELETE_CLEANUP_FAILED | 'failed';
export type DeleteRecordsResult = { ok: true } | { ok: false; reason: DeleteRecordsFailure };

/* The delete also overwrites the freed pages and checkpoints the database,
   and the checkpoint waits on readers, so it gets a longer bound than a
   read: a delete cut off by the bound may still finish, and reads as failed. */
export const RECORDS_DELETE_TIMEOUT_MS = 60_000;

/* The refusal or cleanup failure a records route's answer names in its
   `detail`, with the status it comes with. Any other answer is `failed`, so
   the confirm never names a reason the sidecar didn't give. */
async function recordsRefusal(response: Response): Promise<DeleteRecordsFailure> {
  const body: unknown = await response.json().catch(() => null);
  const detail = typeof body === 'object' && body !== null && 'detail' in body ? body.detail : null;
  if (response.status === 500 && detail === RECORDS_DELETE_CLEANUP_FAILED) return RECORDS_DELETE_CLEANUP_FAILED;
  return RECORDS_DELETE_REFUSALS.find(code => code === detail && RECORDS_DELETE_REFUSAL_STATUS[code] === response.status)
    ?? 'failed';
}

/* Deletes one stopped or ended agent's records. Like a save, it outlives
   the confirm that sent it, so only its time bound aborts it. Desktop main
   sees the answer too, and once the records are gone, on a 204 or on the 500
   whose ERROR_CODE_HEADER names RECORDS_DELETE_CLEANUP_FAILED, it drops the
   kept Terminal output of the agent's exited Claude Code tab and the agent's
   unsent Chat text (sessionRecordsDeleted in
   src/main/server-token-listener.ts). The announcement says the delete
   committed on those same two answers. Whatever it answers, the agent's Chat
   reads its history again from the start, since even a failed delete may
   have removed the rows (records/recordsDeletes.ts). */
export async function deleteRecords(sessionId: string): Promise<DeleteRecordsResult> {
  let result: DeleteRecordsResult;
  try {
    const response = await authFetch(BASE + recordsPath(sessionId), {
      method: 'DELETE', signal: AbortSignal.timeout(RECORDS_DELETE_TIMEOUT_MS),
    });
    result = response.status === 204 ? { ok: true } : { ok: false, reason: await recordsRefusal(response) };
  } catch {
    result = { ok: false, reason: 'failed' };
  }
  announceRecordsDelete({ kind: 'agent', sessionId, committed: result.ok || result.reason === RECORDS_DELETE_CLEANUP_FAILED });
  return result;
}
