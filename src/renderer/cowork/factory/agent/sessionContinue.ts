/*
 * Continue on an agent's page (ContinueCard): whether the sidecar counts the
 * agent's Sign off line as due, and the click that carries it out
 * (SESSION_CONTINUE_PATH). The read goes through readFactoryRoute and the
 * write through authFetch. Desktop main signs the write for the signed-in
 * document (isFactorySessionRequest in src/main/server-token-listener.ts),
 * as it signs a running agent's picks.
 */
import {
  CONTINUE_DELIVERIES, CONTINUE_LINES, CONTINUE_NOT_DUE, CONTINUE_ON_ITS_WAY, ENGINE_RECORDS_DELETED, isOneOf, SESSION_CONTINUE_PATH,
  type SessionContinue, type SessionContinueSent,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { sessionRoute } from '../agents/agentsRequests';
import { FACTORY_READ_TIMEOUT_MS, readFactoryRoute } from '../factoryRead';
import { MalformedBody, record, text } from '../health/parseHelpers';

export function sessionContinuePath(sessionId: string): string {
  return sessionRoute(SESSION_CONTINUE_PATH, sessionId);
}

/* The GET's answer, as SessionContinue. Throws MalformedBody on any other shape. */
export function parseContinueDue(value: unknown): SessionContinue {
  const body = record(value);
  if (typeof body.due !== 'boolean' || (body.line !== null && !isOneOf(CONTINUE_LINES, body.line))) throw new MalformedBody();
  return { due: body.due, ask_id: body.ask_id === null ? null : text(body.ask_id), line: body.line };
}

/* The POST's answer, as SessionContinueSent. Throws MalformedBody on any other shape. */
export function parseContinueAnswer(value: unknown): SessionContinueSent {
  const body = record(value);
  if (!isOneOf(CONTINUE_DELIVERIES, body.delivery) || !isOneOf(CONTINUE_LINES, body.line)) throw new MalformedBody();
  return { delivery: body.delivery, ask_id: text(body.ask_id), line: body.line };
}

/**
 * Whether Continue is due for `sessionId`. A session the sidecar doesn't
 * know (404 `session_not_found`) is not due. Any other failure rejects, and
 * the card then shows nothing.
 */
export async function readContinueDue(sessionId: string, signal: AbortSignal): Promise<SessionContinue> {
  const read = await readFactoryRoute(sessionContinuePath(sessionId), signal);
  return read.kind === 'body' ? parseContinueDue(read.body) : { due: false, ask_id: null, line: null };
}

/* Why a Continue carried nothing: `not_due`, the line is not due, which a
   later try can't change; `on_its_way`, a hosted tab's line may still reach
   the agent (CONTINUE_ON_ITS_WAY); `records_deleted`, an engine agent whose
   records were deleted (ENGINE_RECORDS_DELETED), which can never take it;
   and `unavailable`, any other answer, a network failure or the time bound,
   which a later try can get past. */
export type ContinueRefusal = 'not_due' | 'on_its_way' | 'records_deleted' | 'unavailable';

export type ContinueOutcome =
  | { readonly ok: true; readonly answer: SessionContinueSent }
  | { readonly ok: false; readonly refusal: ContinueRefusal };

/* The refusal a failed answer names. */
async function refusalOf(response: Response): Promise<ContinueRefusal> {
  if (response.status !== 409) return 'unavailable';
  const body: unknown = await response.json().catch(() => null);
  const detail = typeof body === 'object' && body !== null && 'detail' in body ? body.detail : null;
  if (detail === CONTINUE_NOT_DUE) return 'not_due';
  if (detail === CONTINUE_ON_ITS_WAY) return 'on_its_way';
  return detail === ENGINE_RECORDS_DELETED ? 'records_deleted' : 'unavailable';
}

/* Carries Continue out for `sessionId`. Never rejects. */
export async function postContinue(sessionId: string): Promise<ContinueOutcome> {
  try {
    const response = await authFetch(BASE + sessionContinuePath(sessionId), {
      method: 'POST', signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
    });
    if (response.ok) return { ok: true, answer: parseContinueAnswer(await response.json()) };
    return { ok: false, refusal: await refusalOf(response) };
  } catch {
    return { ok: false, refusal: 'unavailable' };
  }
}
