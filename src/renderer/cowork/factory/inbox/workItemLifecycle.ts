import { LINEAR_WRITE_KINDS, type DraftPr, type LinearWriteKind } from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { parseDraftPr } from '../asks/types';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { optionalTexts } from './inboxModel';

import type { LifecycleOperation } from './workItemLifecycleJournal';

export type CloseAction = 'done' | 'drop';
type ScopedFinding = { work_item_id: string };
export interface CheckedAgent extends ScopedFinding { session_id: string; name: string; harness: string; launch_seq: number | null; stop_capability: 'graceful' | null }
/* An open ask the close withdraws. Mirrors OpenAsk in cowork-server's
   cowork/factory/lifecycle_contracts.py. */
export interface CheckedAsk extends ScopedFinding {
  ask_id: string;
  summary: string;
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
export interface CloseCheck {
  kind: 'transition' | 'cleanup' | 'stale';
  closed: boolean;
  dropped: boolean;
  needs_confirm: boolean;
  results: { id: string; title: string; state: string; updated_at: string }[];
  open_asks: CheckedAsk[];
  running_agents: CheckedAgent[];
  uncommitted_files: (ScopedFinding & { repo: string; branch: string; path: string })[];
  unpushed_branches: (ScopedFinding & { repo: string; branch: string })[];
  unavailable: (ScopedFinding & { reason: string })[];
  confirmation_token: string | null;
  undo_token: string | null;
}

function strings<K extends string>(value: unknown, keys: readonly K[]): Record<K, string>[] {
  if (!Array.isArray(value)) throw new Error('Invalid work item response');
  return value.map(entry => {
    const row = record(entry);
    for (const key of keys) if (typeof row[key] !== 'string') throw new MalformedBody();
    return row as Record<K, string>;
  });
}

function resultItems(body: Record<string, unknown>) {
  return strings(body.results, ['id', 'title', 'state', 'updated_at']);
}

function checkedAsks(value: unknown): CheckedAsk[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => {
    const { work_item_id, ask_id, summary, draft_pr, linear_kind, question_texts } = record(entry);
    if (typeof work_item_id !== 'string' || typeof ask_id !== 'string' || typeof summary !== 'string') throw new MalformedBody();
    const draftPr = parseDraftPr(draft_pr);
    const linearKind = linear_kind == null ? null : oneOf(LINEAR_WRITE_KINDS, linear_kind);
    const questionTexts = optionalTexts(question_texts);
    return { work_item_id, ask_id, summary, ...(draftPr && { draft_pr: draftPr }), ...(linearKind && { linear_kind: linearKind }),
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
      name: text(row.name), harness: text(row.harness), launch_seq: seq };
  });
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
    unpushed_branches: strings(body.unpushed_branches, ['work_item_id', 'repo', 'branch']),
    unavailable: strings(body.unavailable, ['work_item_id', 'reason']),
    confirmation_token: body.confirmation_token == null ? null : text(body.confirmation_token),
    undo_token: body.undo_token == null ? null : text(body.undo_token),
  };
}

export class WorkItemRestoreConflict extends Error {}

async function post(path: string, body: object, signal: AbortSignal): Promise<unknown> {
  const response = await authFetch(BASE + '/factory/work-items/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  if (response.status === 409 && (path.endsWith('/reopen') || path === 'bulk/undo')) {
    const conflict: unknown = await response.json().catch(() => null);
    if (conflict && typeof conflict === 'object' && 'detail' in conflict && typeof conflict.detail === 'string') {
      throw new WorkItemRestoreConflict(conflict.detail);
    }
  }
  if (!response.ok) throw new Error('Work item request failed: ' + response.status);
  return response.json();
}

export async function transition(operation: LifecycleOperation, signal: AbortSignal, replayOnly = false) {
  const { action, ids, confirmation_token, operation_id, pending } = operation;
  const confirmation = { operation_id, pending, ...(replayOnly ? { replay_only: true } : {}),
    ...(confirmation_token ? { confirm: true, confirmation_token } : {}) };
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
