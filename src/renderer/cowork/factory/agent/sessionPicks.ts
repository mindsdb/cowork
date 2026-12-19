/*
 * A running hosted agent's picks from its Chat's composer: the model, effort
 * and Ultracode it takes at its next resume (SESSION_PICKS_PATH). The write
 * goes through authFetch, and desktop main adds the window's proof and the
 * signed-in assertion (isFactorySessionRequest in
 * src/main/server-token-listener.ts), so the window sends neither.
 */
import {
  SESSION_PICKS_EFFORT_REQUIRED, SESSION_PICKS_LOCKED, SESSION_PICKS_PATH, type SessionPicks, type SessionPicksWrite,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { sessionRoute } from '../agents/agentsRequests';
import { MalformedBody, record, text } from '../health/parseHelpers';

const SESSION_PICKS_TIMEOUT_MS = 15_000;

/* Why the sidecar refused a save, which the same save gets again on a
   retry: `locked`, its 409 SESSION_PICKS_LOCKED for an agent whose picks the
   Chat can't change; `effort_required`, its 422
   SESSION_PICKS_EFFORT_REQUIRED for Ultracode with no level to ride on;
   `not_found`, its 404 for a session that isn't one of the signed-in
   account's agents; and `refused`, any other 422, a pick its model refuses. */
export type SessionPicksRefusal = 'locked' | 'effort_required' | 'not_found' | 'refused';

/* What a save came to. `failed` is any other answer, a network failure or
   the time bound, which a later try can get past. */
export type SessionPicksSave =
  | { readonly ok: true; readonly picks: SessionPicks }
  | { readonly ok: false; readonly reason: SessionPicksRefusal | 'failed' };

export function sessionPicksPath(sessionId: string): string {
  return sessionRoute(SESSION_PICKS_PATH, sessionId);
}

function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}

/* The sidecar's answer, as SessionPicks. Throws MalformedBody on any other
   shape. */
export function parseSessionPicks(value: unknown): SessionPicks {
  const body = record(value);
  if (typeof body.ultracode !== 'boolean') throw new MalformedBody();
  return { model: textOrNull(body.model), effort: textOrNull(body.effort), ultracode: body.ultracode };
}

/* The refusal a failed answer names, or `failed`. */
async function refusal(response: Response): Promise<SessionPicksRefusal | 'failed'> {
  if (response.status === 404) return 'not_found';
  if (response.status !== 409 && response.status !== 422) return 'failed';
  const body: unknown = await response.json().catch(() => null);
  const detail = typeof body === 'object' && body !== null && 'detail' in body ? body.detail : null;
  if (response.status === 409) return detail === SESSION_PICKS_LOCKED ? 'locked' : 'failed';
  return detail === SESSION_PICKS_EFFORT_REQUIRED ? 'effort_required' : 'refused';
}

/* Saves the picks. Never rejects. */
export async function saveSessionPicks(sessionId: string, picks: SessionPicksWrite): Promise<SessionPicksSave> {
  try {
    const response = await authFetch(BASE + sessionPicksPath(sessionId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(picks),
      signal: AbortSignal.timeout(SESSION_PICKS_TIMEOUT_MS),
    });
    if (response.ok) return { ok: true, picks: parseSessionPicks(await response.json()) };
    return { ok: false, reason: await refusal(response) };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
