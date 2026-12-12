/*
 * A running hosted agent's picks from its Chat's composer: the model, effort
 * and Ultracode it takes at its next resume (SESSION_PICKS_PATH). The write
 * goes through authFetch, and desktop main adds the window's proof and the
 * signed-in assertion (isFactorySessionRequest in
 * src/main/server-token-listener.ts), so the window sends neither.
 */
import {
  SESSION_PICKS_LOCKED, SESSION_PICKS_PATH, type SessionPicks, type SessionPicksWrite,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { sessionRoute } from '../agents/agentsRequests';
import { MalformedBody, record, text } from '../health/parseHelpers';

const SESSION_PICKS_TIMEOUT_MS = 15_000;

/* What a save came to. `locked` is the sidecar's 409 SESSION_PICKS_LOCKED
   for an agent whose picks the Chat can't change. */
export type SessionPicksSave =
  | { readonly ok: true; readonly picks: SessionPicks }
  | { readonly ok: false; readonly reason: 'locked' | 'failed' };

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

async function lockedRefusal(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' && body !== null && 'detail' in body && body.detail === SESSION_PICKS_LOCKED;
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
    return { ok: false, reason: await lockedRefusal(response) ? 'locked' : 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
