/*
 * A sub-session's requests (cowork-server's cowork/factory/sub_sessions.py and
 * sub_session_reports.py): what the popover opens on, the start, and Report
 * to {agent}. Desktop main adds the window's proof and the signed-in
 * assertion to the two POSTs (isFactorySessionRequest in
 * src/main/server-token-listener.ts).
 */
import {
  FACTORY_SUB_SESSIONS_PATH, HOSTED_HARNESSES, PARENT_FOLDERS, PROPOSAL_LAUNCH_MODES, SESSION_SUB_SESSION_PATH,
  SESSION_SUB_SESSION_REPORT_PATH, START_HARNESSES, SUB_SESSION_REFUSALS, isOneOf,
  type SubSessionOpening, type SubSessionRefusal, type SubSessionStartReceipt, type SubSessionStartRequest,
} from '../../../../shared/factory-contract';
import type { SendRefusal } from '../../../../shared/factory-send-queue';
import { askFactorySubSessionForReport } from '../../../platform/host';
import { authFetch, BASE } from '../../api';
import { readRefusalObject } from '../../lib/httpRefusal';
import { sessionRoute } from '../agents/agentsRequests';
import { underBase } from '../contractRoute';
import { FACTORY_READ_TIMEOUT_MS } from '../factoryRead';
import { MalformedBody, count, oneOf, record, text } from '../health/parseHelpers';
import { SUB_SESSION_ROOTS, type InboxAgent } from '../inbox/inboxModel';

/* The sidecar answered no. Under HTTP 500 nothing started; from there up, a
   start may stand all the same (startMayStand). `reason` is one the popover
   words, `unknown_session` when the agent is gone, or null for any other.
   `git`: Git's own error behind a `folder_unavailable`, when Git gave one. */
export class SubSessionRefused extends Error {
  constructor(readonly status: number, readonly reason: SubSessionRefusal | 'unknown_session' | null, readonly git: string | null = null) {
    super(`Sub-session request returned HTTP ${status}`);
  }
}

/* Whether a start that failed with `error` may have been recorded, as when
   its answer was lost: only the same request can be sent again safely. */
export function startMayStand(error: unknown): boolean {
  return !(error instanceof SubSessionRefused) || error.status >= 500;
}

/* A start may fetch each repository's base branch first, which Git gets two
   minutes for (GitRunner in cowork-server's cowork/coding). */
const START_TIMEOUT_MS = 180_000;

async function refused(response: Response): Promise<SubSessionRefused> {
  const body = readRefusalObject(await response.text());
  const reason = body?.reason;
  return new SubSessionRefused(response.status, reason === 'unknown_session' || isOneOf(SUB_SESSION_REFUSALS, reason) ? reason : null,
    typeof body?.git === 'string' ? body.git : null);
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}

function parseOpening(body: unknown): SubSessionOpening {
  const row = record(body);
  if (!Array.isArray(row.numbers) || row.numbers.length === 0) throw new MalformedBody();
  return {
    root_agent: oneOf(SUB_SESSION_ROOTS, row.root_agent), numbers: row.numbers.map(count), forks: flag(row.forks),
    parent_conversation_empty: flag(row.parent_conversation_empty), may_write: flag(row.may_write), folder: oneOf(PARENT_FOLDERS, row.folder),
    harness: oneOf(START_HARNESSES, row.harness), launch_mode: row.launch_mode === null ? null : oneOf(PROPOSAL_LAUNCH_MODES, row.launch_mode),
    model: textOrNull(row.model), effort: textOrNull(row.effort), ultracode: flag(row.ultracode),
  };
}

export async function readSubSessionOpening(parentSessionId: string, signal: AbortSignal): Promise<SubSessionOpening> {
  const response = await authFetch(BASE + sessionRoute(SESSION_SUB_SESSION_PATH, parentSessionId), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS)]),
  });
  if (response.status !== 200) throw await refused(response);
  return parseOpening(await response.json());
}

/* Only its time limit stops it: the sidecar may record the go before it
   answers, and the same `request_id` makes a second send of the same start
   safe. */
export async function startSubSession(request: SubSessionStartRequest): Promise<SubSessionStartReceipt> {
  const response = await authFetch(BASE + underBase(FACTORY_SUB_SESSIONS_PATH), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    signal: AbortSignal.timeout(START_TIMEOUT_MS),
  });
  if (response.status !== 201) throw await refused(response);
  const receipt = record(await response.json());
  return { proposal_ask_id: text(receipt.proposal_ask_id), opened_seq: count(receipt.opened_seq), work_item_id: text(receipt.work_item_id) };
}

/* How a press of Report to {agent} went. `queued` waits in desktop main's
   queue until the agent's box takes it. */
export type ReportAsked =
  | { readonly kind: 'asked' }
  | { readonly kind: 'queued' }
  | { readonly kind: 'refused'; readonly reason: SendRefusal | 'agent_stopped' | 'folder_moved' | 'queue_full' | 'not_found' }
  | { readonly kind: 'failed' };

const REPORT_REFUSALS = ['agent_stopped', 'folder_moved', 'queue_full'] as const;

/* Asks a sub-session for its report. A hosted agent's line goes through
   desktop main's queue and every other agent's through the sidecar. */
export async function askForReport(agent: Pick<InboxAgent, 'session_id' | 'harness'>): Promise<ReportAsked> {
  try {
    if (isOneOf(HOSTED_HARNESSES, agent.harness)) {
      const outcome = await askFactorySubSessionForReport(agent.session_id);
      if (outcome.kind === 'refused') return { kind: 'refused', reason: outcome.refusal };
      return { kind: outcome.kind === 'typed' ? 'asked' : outcome.kind };
    }
    const response = await authFetch(BASE + sessionRoute(SESSION_SUB_SESSION_REPORT_PATH, agent.session_id), {
      method: 'POST', signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
    });
    if (response.status === 204) return { kind: 'asked' };
    if (response.status === 404) return { kind: 'refused', reason: 'not_found' };
    const reason = readRefusalObject(await response.text())?.reason;
    return isOneOf(REPORT_REFUSALS, reason) ? { kind: 'refused', reason } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}
