import {
  BRANCH_COMPARE_ERRORS, LINEAR_WRITE_KINDS, type BranchCompareError, type DraftPr, type LinearWriteKind,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { parseDraftPr } from '../asks/types';
import { count, MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { OPEN_WORK_ITEM_STATES, optionalTexts, texts, type OpenWorkItemState } from './inboxModel';

import type { CloseHandoff } from '../../../../shared/factory-contract';
import type { WorkItem } from '../workItems';
import type { LifecycleOperation, PendingCheck } from './workItemLifecycleJournal';

export type CloseAction = 'done' | 'drop';
type ScopedFinding = { work_item_id: string };
/* What a listed agent does. Mirrors AgentDoing in cowork-server's
   cowork/factory/lifecycle_contracts.py. */
const AGENT_DOING = ['working', 'needs_you'] as const;
/* An agent the close would leave behind: it works, waits on the user, or has
   work of its own still to come. Mirrors RunningAgent there. */
export interface CheckedAgent extends ScopedFinding {
  session_id: string;
  name: string;
  harness: string;
  launch_seq: number | null;
  stop_capability: 'graceful' | null;
  doing: (typeof AGENT_DOING)[number];
}
/* An open ask the close withdraws. Mirrors OpenAsk in cowork-server's
   cowork/factory/lifecycle_contracts.py. */
export interface CheckedAsk extends ScopedFinding {
  ask_id: string;
  summary: string;
  /* The agent that asks, or null for an ask no agent opened. */
  session_id: string | null;
  /* A draft PR ask's push and PR, from which the close dialog words the
     ask's question in the window's language; missing on every other ask. */
  draft_pr?: DraftPr;
  /* What a Linear ask writes, from which the close dialog words it as its
     card's heading does; missing on every other ask. */
  linear_kind?: LinearWriteKind;
  /* A Claude Code agent's own question's texts, from which the close dialog
     words it as its card does, since its summary is only its tool's name;
     missing on every other ask. */
  question_texts?: string[];
}
/* A work item's branch with commits GitHub doesn't have. Mirrors
   LocalBranch in cowork-server's cowork/factory/lifecycle_contracts.py. */
export interface UnpushedBranch extends ScopedFinding {
  repo: string;
  branch: string;
  /* The commits GitHub doesn't have. When compare_error is set, the commits
     the clone's last-known copy of GitHub lacks, which may be 0. */
  commits: number;
  /* Why Cowork could not compare the branch with GitHub; null when it did. */
  compare_error: BranchCompareError | null;
}
/* A deleted project's repository whose checkout Cowork can't check. A
   confirmed Close or Drop retires the branch's records and removes nothing
   from disk. Mirrors MissingCheckout in cowork-server's
   cowork/factory/lifecycle_contracts.py. */
export interface MissingCheckout extends ScopedFinding {
  repo: string;
  branch: string;
  /* Where the checkout last was; null when no record names it. */
  path: string | null;
  /* The Factory worktree folder that stays on disk; null when none is there. */
  folder: string | null;
}
/* What the close loses with the folders of one session a person started from
   the work item's agents: the files no commit holds. Its commits are kept.
   Mirrors SessionFiles in cowork-server's
   cowork/factory/lifecycle_contracts.py. */
export interface SessionFiles extends ScopedFinding {
  session_id: string;
  /* The number in its name: 2 for Session 2. */
  number: number;
  /* Some of the paths, each with its repository's name in front when the
     session has several folders. */
  files: string[];
  count: number;
  /* The names of its folders Cowork couldn't read. */
  unread_folders: string[];
}
/* A work item as a lifecycle answer carries it, with the fields the window
   reads: the sidecar sends the whole work item (WorkItem in cowork-server's
   cowork/factory/work_item_contracts.py). */
export interface LifecycleRow {
  id: string;
  title: string;
  state: WorkItem['state'];
  updated_at: string;
  item_type: WorkItem['item_type'];
  /* While it is dropped, the open state its Reopen gives back; null
     otherwise, and from a sidecar that predates the field. */
  dropped_from: OpenWorkItemState | null;
}
export interface CloseCheck {
  kind: 'transition' | 'cleanup' | 'stale';
  closed: boolean;
  dropped: boolean;
  needs_confirm: boolean;
  results: LifecycleRow[];
  open_asks: CheckedAsk[];
  running_agents: CheckedAgent[];
  uncommitted_files: (ScopedFinding & { repo: string; branch: string; path: string })[];
  session_files: SessionFiles[];
  unpushed_branches: UnpushedBranch[];
  missing_checkouts: MissingCheckout[];
  unavailable: (ScopedFinding & { reason: string })[];
  confirmation_token: string | null;
  undo_token: string | null;
  /* The time the sidecar stops keeping the folders of a Close, Drop or Mark
     done that offers Undo, as an ISO 8601 UTC time; null when no Undo keeps
     folders. The Undo toast closes a second before it
     (WorkItemLifecycleHost). */
  undo_until: string | null;
}

function strings<K extends string>(value: unknown, keys: readonly K[]): (Record<K, string> & Record<string, unknown>)[] {
  if (!Array.isArray(value)) throw new Error('Invalid work item response');
  return value.map(entry => {
    const row = record(entry);
    for (const key of keys) if (typeof row[key] !== 'string') throw new MalformedBody();
    return row as Record<K, string> & Record<string, unknown>;
  });
}

/* The answer's work items. A state or type this window doesn't know passes,
   as it does in a snapshot's work items (workItem in inboxModel.ts). */
function resultItems(body: Record<string, unknown>): LifecycleRow[] {
  return strings(body.results, ['id', 'title', 'state', 'updated_at', 'item_type']).map(row => {
    const { id, title, updated_at, dropped_from } = row;
    return { id, title, updated_at, state: row.state as WorkItem['state'], item_type: row.item_type as WorkItem['item_type'],
      dropped_from: dropped_from == null ? null : oneOf(OPEN_WORK_ITEM_STATES, dropped_from) };
  });
}

/* An undo_until: null, or a time Date.parse reads. Anything else is a
   failed check. */
function undoUntil(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new MalformedBody();
  return value;
}

function checkedAsks(value: unknown): CheckedAsk[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => {
    const { work_item_id, ask_id, summary, session_id, draft_pr, linear_kind, question_texts } = record(entry);
    if (typeof work_item_id !== 'string' || typeof ask_id !== 'string' || typeof summary !== 'string') throw new MalformedBody();
    const draftPr = parseDraftPr(draft_pr);
    const linearKind = linear_kind == null ? null : oneOf(LINEAR_WRITE_KINDS, linear_kind);
    const questionTexts = optionalTexts(question_texts);
    return { work_item_id, ask_id, summary, session_id: session_id == null ? null : text(session_id), ...(draftPr && { draft_pr: draftPr }), ...(linearKind && { linear_kind: linearKind }),
      ...(questionTexts && { question_texts: questionTexts }) };
  });
}

function checkedAgents(value: unknown): CheckedAgent[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => {
    const row = record(entry);
    const seq = row.launch_seq;
    if (seq !== null && (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0)) throw new MalformedBody();
    const capability = row.stop_capability;
    if (capability !== null && capability !== 'graceful') throw new MalformedBody();
    return { stop_capability: capability, work_item_id: text(row.work_item_id), session_id: text(row.session_id),
      name: text(row.name), harness: text(row.harness), launch_seq: seq,
      doing: row.doing === undefined ? 'working' : oneOf(AGENT_DOING, row.doing) };
  });
}

function unpushedBranches(value: unknown): UnpushedBranch[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => {
    const { work_item_id, repo, branch, commits, compare_error } = record(entry);
    if (typeof work_item_id !== 'string' || typeof repo !== 'string' || typeof branch !== 'string') throw new MalformedBody();
    return { work_item_id, repo, branch, commits: count(commits),
      compare_error: compare_error == null ? null : oneOf(BRANCH_COMPARE_ERRORS, compare_error) };
  });
}

/* Missing with no session that loses files. */
function sessionFiles(value: unknown): SessionFiles[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => {
    const row = record(entry);
    return { work_item_id: text(row.work_item_id), session_id: text(row.session_id), number: count(row.number),
      files: texts(row.files), count: count(row.count), unread_folders: texts(row.unread_folders) };
  });
}

/* A sidecar that predates the field finds no missing checkout: it answers one
   as `unavailable`. */
function missingCheckouts(value: unknown): MissingCheckout[] {
  if (value === undefined) return [];
  return strings(value, ['work_item_id', 'repo', 'branch']).map(({ work_item_id, repo, branch, path, folder }) => ({
    work_item_id, repo, branch, path: path === null ? null : text(path), folder: folder === null ? null : text(folder),
  }));
}

/* A Done or Drop answer's body, read as CloseCheck. A body of another shape
   throws. */
export function parseWorkItemCloseCheck(value: unknown): CloseCheck {
  const body = record(value);
  if (typeof body.needs_confirm !== 'boolean' || typeof body.closed !== 'boolean' || typeof body.dropped !== 'boolean') throw new Error('Invalid work item response');
  if (body.kind !== 'stale' && body.kind !== 'cleanup' && body.kind !== 'transition') throw new MalformedBody();
  return {
    kind: body.kind, closed: body.closed, dropped: body.dropped, needs_confirm: body.needs_confirm,
    results: resultItems(body),
    open_asks: checkedAsks(body.open_asks),
    running_agents: checkedAgents(body.running_agents),
    uncommitted_files: strings(body.uncommitted_files, ['work_item_id', 'repo', 'branch', 'path']),
    session_files: sessionFiles(body.session_files),
    unpushed_branches: unpushedBranches(body.unpushed_branches),
    missing_checkouts: missingCheckouts(body.missing_checkouts),
    unavailable: strings(body.unavailable, ['work_item_id', 'reason']),
    confirmation_token: body.confirmation_token == null ? null : text(body.confirmation_token),
    undo_token: body.undo_token == null ? null : text(body.undo_token),
    undo_until: undoUntil(body.undo_until),
  };
}

export class WorkItemRestoreConflict extends Error {}

/* A Close, Drop, Reopen or Undo the sidecar refused because the work item no
   longer allows it, with what it found in `state`: the work item's state,
   such as `done` or `dropped`, or `undo_expired` once an Undo's group is
   gone. The sidecar answers it as a 409 with
   {"error": "invalid_transition", "state": ...} (InvalidTransition in
   cowork-server's cowork/factory/work_item_lifecycle.py, answered in
   cowork/factory/lifecycle_routes.py). */
export class WorkItemTransitionRefused extends Error {
  constructor(readonly state: string) {
    super('Work item transition refused: ' + state);
  }
}

async function post(path: string, body: object, signal: AbortSignal): Promise<unknown> {
  const response = await authFetch(BASE + '/factory/work-items/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (response.status === 409) {
    const conflict: unknown = await response.json().catch(() => null);
    if (conflict && typeof conflict === 'object') {
      if ('error' in conflict && conflict.error === 'invalid_transition' && 'state' in conflict && typeof conflict.state === 'string') {
        throw new WorkItemTransitionRefused(conflict.state);
      }
      if ((path.endsWith('/reopen') || path === 'bulk/undo') && 'detail' in conflict && typeof conflict.detail === 'string') {
        throw new WorkItemRestoreConflict(conflict.detail);
      }
    }
  }
  if (!response.ok) throw new Error('Work item request failed: ' + response.status);
  return response.json();
}

/* What a Done or Drop request sends beside the work items. Mirrors
   Confirmation in cowork-server's cowork/factory/lifecycle_contracts.py. */
export interface TransitionConfirmation {
  operation_id: string;
  pending?: PendingCheck;
  close_handoff?: CloseHandoff;
  replay_only?: true;
  confirm?: true;
  confirmation_token?: string;
  /* Whether the close keeps the work item's branches and their commits that
     GitHub doesn't have. Every confirming request names it, so the sidecar
     never falls back on its own default. */
  keep_branches?: boolean;
}

export function transitionConfirmation(operation: LifecycleOperation, replayOnly: boolean): TransitionConfirmation {
  const { confirmation_token, operation_id, pending, keep_branches } = operation;
  return { operation_id, pending, ...(operation.close_handoff && { close_handoff: operation.close_handoff }), ...(replayOnly ? { replay_only: true } : {}),
    ...(confirmation_token ? { confirm: true, confirmation_token, keep_branches } : {}) };
}

export async function transition(operation: LifecycleOperation, signal: AbortSignal, replayOnly = false) {
  const { action, ids } = operation;
  const confirmation = transitionConfirmation(operation, replayOnly);
  const response = ids.length === 1
    ? await post(encodeURIComponent(ids[0]) + '/' + action, confirmation, signal)
    : await post('bulk', { ids, action, ...confirmation }, signal);
  const check = parseWorkItemCloseCheck(response);
  // Dispatch Stop only after the sidecar confirms the whole selection made the requested transition.
  if (check.kind !== 'stale' && !check.needs_confirm && (!(action === 'done' ? check.closed : check.dropped)
      || check.results.length !== ids.length || !ids.every(id => check.results.some(item => item.id === id)))) {
    throw new MalformedBody();
  }
  return check;
}

export const reopenWorkItem = (id: string, signal: AbortSignal) =>
  post(encodeURIComponent(id) + '/reopen', {}, signal).then(body => resultItems(record(body)));
export const undoTransition = (token: string, signal: AbortSignal) =>
  post('bulk/undo', { undo_token: token }, signal).then(body => resultItems(record(body)));
