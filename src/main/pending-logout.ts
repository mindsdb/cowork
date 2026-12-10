/*
 * Ending the Keycloak session at sign-out, with a guarantee.
 *
 * Sign-out clears local tokens at once and must not wait on the network, so
 * the call that ends the Keycloak session runs in the background. It counts
 * as done only when Keycloak confirms it: 204 (the session, offline sessions
 * included, is gone or was already gone) or 400 invalid_grant (the token can
 * no longer be used). Anything else (timeout, network error, 5xx, another
 * 4xx) leaves the refresh token in the OS keychain as pending, and it is sent
 * again at the next launch and periodically until Keycloak confirms or the
 * token's own expiry passes, after which it cannot be used anyway.
 */
import { decodeJwtPayload } from './jwt';

export type LogoutOutcome = 'ended' | 'retry';

export interface PendingLogoutStore {
  list: () => Promise<string[]>;
  add: (token: string) => Promise<void>;
  remove: (token: string) => Promise<void>;
}

export interface LogoutRequest {
  logoutUrl: string;
  clientId: string;
  fetch: typeof fetch;
  timeoutMs: number;
}

export const PENDING_LOGOUT_RETRY_MS = 5 * 60 * 1000;

export async function requestKeycloakLogout(refreshToken: string, req: LogoutRequest): Promise<LogoutOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs);
  try {
    const res = await req.fetch(req.logoutUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: req.clientId, refresh_token: refreshToken }).toString(),
      signal: controller.signal,
    });
    if (res.status >= 200 && res.status < 300) return 'ended';
    if (res.status === 400) {
      const body = await res.json().catch(() => null) as { error?: unknown } | null;
      if (body?.error === 'invalid_grant') return 'ended';
    }
    return 'retry';
  } catch {
    return 'retry';
  } finally {
    clearTimeout(timer);
  }
}

/** True once the token's `exp` has passed; a token without one never expires here. */
function expired(token: string, now: number): boolean {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === 'number' && exp * 1000 <= now;
}

/** End the session, or hold the token for a later attempt. Never throws. */
export async function endSessionOrHold(
  refreshToken: string,
  req: LogoutRequest,
  store: PendingLogoutStore,
): Promise<LogoutOutcome> {
  const outcome = await requestKeycloakLogout(refreshToken, req);
  if (outcome === 'retry') {
    try {
      await store.add(refreshToken);
    } catch {
      // No keychain and no fallback file: nothing left to hold it in.
    }
  }
  return outcome;
}

let retrying: Promise<void> | null = null;

/** Send every held token again; drop the ones Keycloak confirms or that expired. */
export function retryPendingLogouts(
  req: LogoutRequest,
  store: PendingLogoutStore,
  now: () => number = Date.now,
): Promise<void> {
  if (retrying) return retrying;
  retrying = (async () => {
    let tokens: string[];
    try {
      tokens = await store.list();
    } catch {
      return;
    }
    for (const token of tokens) {
      const done = expired(token, now()) || (await requestKeycloakLogout(token, req)) === 'ended';
      if (done) await store.remove(token).catch(() => {});
    }
  })().finally(() => { retrying = null; });
  return retrying;
}

/** Retry now and then every `intervalMs`, for the life of the process. */
export function startPendingLogoutRetries(
  req: () => LogoutRequest,
  store: PendingLogoutStore,
  intervalMs = PENDING_LOGOUT_RETRY_MS,
): () => void {
  void retryPendingLogouts(req(), store);
  const timer = setInterval(() => { void retryPendingLogouts(req(), store); }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
