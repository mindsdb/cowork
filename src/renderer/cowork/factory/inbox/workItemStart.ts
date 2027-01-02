/*
 * The calls behind a work item page's Start and sign-off controls, with no
 * drawing. Start <Agent> posts the next-agent route, sign-off by hand posts
 * the manual gate with `sign_off`, and a Draft's Start reads its first-start
 * ask. Each answers an outcome the control acts on: an ask to focus
 * (focusAsk), a refusal to show, or an open ask that the refusal doesn't
 * name, to find in the snapshot: the hand-off ask that holds a sign-off's
 * gate (gateOpenAsk), and the declared stop that a person still has to
 * approve (openSkillStop). Desktop main adds the window's proof to each POST
 * (src/main/server-token-listener.ts).
 * Start and sign-off by hand post nothing while the Inbox's stream is down
 * (`live` false), as an answer waits until Cowork reconnects, and answer
 * `reconnecting`. A status or body that a POST's route doesn't name, such
 * as a 500, throws WorkItemStartFailed. A lost connection or an abort
 * rejects as fetch does, and the Draft's read rejects as readFirstStart does.
 */
import {
  NEXT_AGENT_REFUSALS, SIGN_OFF_REFUSALS, WORK_ITEM_GATE_PATH, WORK_ITEM_NEXT_AGENT_PATH,
  type DeniedDraftPrRequest, type FactoryFirstStart, type FlowAgent, type GateRequest, type NextAgentRefusalCode, type NextAgentRequest,
  type SignOffRefusalCode,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import type { FactoryAsk } from '../asks/types';
import { readFirstStart } from '../start/firstStart';
import { workItemPath } from '../workItems';
import { compareAsks } from './inboxModel';

/* A status or body that neither route names. */
export class WorkItemStartFailed extends Error {}

/* What Start <Agent> answered: an ask to focus, which the route opened (201)
   or found open for that agent (200); another hand-off ask of the current
   agent that waits first, to focus instead (409 `ask_open`); a refusal by
   its code, or `other` for a code outside NEXT_AGENT_REFUSALS, which only a
   sidecar of another version answers; or nothing sent while the stream is
   down. */
export type NextAgentOutcome =
  | { kind: 'ask'; ask_id: string; opened: boolean }
  | { kind: 'ask_open'; ask_id: string }
  | { kind: 'refused'; code: Exclude<NextAgentRefusalCode, 'ask_open'> | 'work_item_not_found' | 'other' }
  | { kind: 'reconnecting' };

/* What sign-off by hand answered: the sign-off ask it opened (201); an open
   hand-off ask of the current agent, or a recorded go not used yet, which
   the 409 `gate_open` doesn't name; a refusal; or nothing sent while the
   stream is down. */
export type SignOffOutcome =
  | { kind: 'ask'; ask_id: string }
  | { kind: 'gate_open' }
  | { kind: 'refused'; code: Exclude<SignOffRefusalCode, 'gate_open'> | 'work_item_not_found' }
  | { kind: 'reconnecting' };

/* What a Draft's Start finds: its first-start ask open, to focus; the go
   recorded and not used, which the launch-opening path starts again; the
   first agent started; or no first-start ask (404). */
export type DraftStartOutcome =
  | { kind: 'ask'; ask_id: string }
  | { kind: 'approved'; opening: FactoryFirstStart }
  | { kind: 'used'; opening: FactoryFirstStart }
  | { kind: 'none' };

/* A non-empty string field of a JSON object body, else null. */
function field(body: unknown, name: string): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' && value ? value : null;
}

function member<T extends string>(allowed: readonly T[], value: string | null): T | null {
  return allowed.find(entry => entry === value) ?? null;
}

/* POSTs `request` to `route`, a route under BASE (workItemPath). */
async function post(route: string, request: NextAgentRequest | GateRequest, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
  const response = await authFetch(BASE + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body };
}

/** Start `flowAgent` on the work item by hand: POST its next-agent route,
    once the Inbox's stream is `live`. */
export async function startNextAgent(workItemId: string, flowAgent: FlowAgent, live: boolean, signal: AbortSignal,
  denial?: DeniedDraftPrRequest): Promise<NextAgentOutcome> {
  if (!live) return { kind: 'reconnecting' };
  const request: NextAgentRequest = { flow_agent: flowAgent, ...(denial && { denied_draft_pr: denial }) };
  const { status, body } = await post(workItemPath(WORK_ITEM_NEXT_AGENT_PATH, workItemId), request, signal);
  const askId = field(body, 'ask_id');
  if ((status === 200 || status === 201) && askId) return { kind: 'ask', ask_id: askId, opened: status === 201 };
  if (status === 404 && field(body, 'detail') === 'work_item_not_found') return { kind: 'refused', code: 'work_item_not_found' };
  const error = field(body, 'error');
  const code = member(NEXT_AGENT_REFUSALS, error);
  if (status === 409 && code === 'ask_open' && askId) return { kind: 'ask_open', ask_id: askId };
  if (code && code !== 'ask_open' && status === (code === 'invalid_agent' ? 422 : 409)) return { kind: 'refused', code };
  /* The paired sidecar answers only NEXT_AGENT_REFUSALS (open_next_agent in
     cowork-server's cowork/factory/handoff_answers.py), so a code outside
     them comes from a sidecar of another version. */
  if (error && !code && (status === 409 || status === 422)) return { kind: 'refused', code: 'other' };
  throw new WorkItemStartFailed('Next agent request failed: ' + status);
}

/** Ask for the current agent's sign-off by hand: POST the manual gate with
    `sign_off`, once the Inbox's stream is `live`. */
export async function requestSignOff(workItemId: string, live: boolean, signal: AbortSignal): Promise<SignOffOutcome> {
  if (!live) return { kind: 'reconnecting' };
  const { status, body } = await post(workItemPath(WORK_ITEM_GATE_PATH, workItemId), { kind: 'sign_off' }, signal);
  const askId = field(body, 'gate_ask_id');
  if (status === 201 && askId) return { kind: 'ask', ask_id: askId };
  const detail = field(body, 'detail');
  if (status === 404 && detail === 'work_item_not_found') return { kind: 'refused', code: 'work_item_not_found' };
  const code = member(SIGN_OFF_REFUSALS, detail);
  if (code && status === (code === 'invalid_argument' ? 422 : 409)) return code === 'gate_open' ? { kind: 'gate_open' } : { kind: 'refused', code };
  throw new WorkItemStartFailed('Sign-off request failed: ' + status);
}

/**
 * The open hand-off ask that kept a sign-off by hand from opening (409
 * `gate_open`): the oldest open ask of `sessionId`, the work item's current
 * agent, that carries a hand-off. Undefined when none is open, as while a
 * recorded go waits for its tab to start.
 */
export function gateOpenAsk(asks: readonly FactoryAsk[], workItemId: string, sessionId: string): FactoryAsk | undefined {
  return openAsksOf(asks, workItemId, sessionId).find(ask => ask.handoff);
}

/**
 * The open card of a stop that the skill of `sessionId`, the work item's
 * current agent, declares, which a Start or a sign-off by hand refused as
 * `skill_stop_due` waits for: the newest, since a new summary opens a new
 * ask before the one it replaces closes. Undefined while the agent hasn't
 * reported the step, which leaves no card to approve yet.
 */
export function openSkillStop(asks: readonly FactoryAsk[], workItemId: string, sessionId: string): FactoryAsk | undefined {
  return openAsksOf(asks, workItemId, sessionId).filter(ask => ask.kind === 'skill_stop').at(-1);
}

/* The open asks of the work item's agent `sessionId`, oldest first. */
function openAsksOf(asks: readonly FactoryAsk[], workItemId: string, sessionId: string): FactoryAsk[] {
  return asks.filter(ask => ask.state === 'open' && ask.work_item_id === workItemId && ask.session_id === sessionId).sort(compareAsks);
}

/** A Draft's Start: read its first-start ask (readFirstStart) and say what Start does with it. */
export async function readDraftStart(workItemId: string, signal: AbortSignal): Promise<DraftStartOutcome> {
  const opening = await readFirstStart(workItemId, signal);
  if (!opening) return { kind: 'none' };
  return opening.state === 'open' ? { kind: 'ask', ask_id: opening.ask_id } : { kind: opening.state, opening };
}
