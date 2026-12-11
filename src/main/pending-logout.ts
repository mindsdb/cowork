/*
 * Ending the Keycloak session at sign-out, with a guarantee.
 *
 * Sign-out clears local tokens at once and must not wait on the network, so
 * the call that ends the Keycloak session runs in the background. Before the
 * local tokens are cleared, the refresh token is written to the OS keychain as
 * pending, so an exit or crash during the attempt cannot lose it. It counts as
 * done only when Keycloak confirms it: 204 (the session, offline sessions
 * included, is gone or was already gone) or 400 invalid_grant (the token can
 * no longer be used). Anything else (timeout, network error, 5xx, another
 * 4xx, a redirect) keeps it pending, and it is sent again at the next launch
 * and periodically. Keycloak's logout does not check `exp`, so expiry only
 * ends the retries after a send Keycloak did not confirm.
 */
import { decodeJwtPayload } from './jwt';

export type LogoutOutcome = 'ended' | 'retry';

/** One send: the outcome, and the HTTP status when a response arrived. */
export interface LogoutResult {
  outcome: LogoutOutcome;
  status: number | null;
}

/** What a retry pass did with one held token, for the log. */
export interface RetryResult extends LogoutResult {
  kept: boolean;
}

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
  return (await sendKeycloakLogout(refreshToken, req)).outcome;
}

async function sendKeycloakLogout(refreshToken: string, req: LogoutRequest): Promise<LogoutResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs);
  try {
    const res = await req.fetch(req.logoutUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: req.clientId, refresh_token: refreshToken }).toString(),
      signal: controller.signal,
    });
    // Only 204: a followed redirect turns the POST into a GET of the logout page.
    if (res.status === 204) return { outcome: 'ended', status: res.status };
    if (res.status === 400) {
      const body = await res.json().catch(() => null) as { error?: unknown } | null;
      if (body?.error === 'invalid_grant') return { outcome: 'ended', status: res.status };
    }
    return { outcome: 'retry', status: res.status };
  } catch {
    return { outcome: 'retry', status: null };
  } finally {
    clearTimeout(timer);
  }
}

/** True once the token's `exp` has passed; a token without one never expires here. */
function expired(token: string, now: number): boolean {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === 'number' && exp * 1000 <= now;
}

/** The Keycloak session a token belongs to. */
function sessionId(token: string): string | null {
  const payload = decodeJwtPayload(token);
  const sid = payload?.sid ?? payload?.session_state;
  return typeof sid === 'string' ? sid : null;
}

/** Hold the token before anything else can lose it. Never throws; false if nothing could hold it. */
export async function holdPendingLogout(refreshToken: string, store: PendingLogoutStore): Promise<boolean> {
  try {
    await store.add(refreshToken);
    return true;
  } catch {
    // No keychain and no fallback file: nothing left to hold it in.
    return false;
  }
}

/**
 * End the session, or hold the token for a later attempt. Never throws.
 * `held` says whether the token is in the store when this returns.
 */
export async function endSessionOrHold(
  refreshToken: string,
  req: LogoutRequest,
  store: PendingLogoutStore,
): Promise<LogoutResult & { held: boolean }> {
  const result = await sendKeycloakLogout(refreshToken, req);
  if (result.outcome === 'ended') {
    await store.remove(refreshToken).catch(() => {});
    return { ...result, held: false };
  }
  return { ...result, held: await holdPendingLogout(refreshToken, store) };
}

let retrying: Promise<void> | null = null;

export interface RetryOptions {
  now?: () => number;
  /** The signed-in refresh token, if any. */
  currentRefreshToken?: () => string | null;
  onResult?: (result: RetryResult) => void;
}

/** Send every held token again; drop the ones Keycloak confirms, or that expired after an unconfirmed send. */
export function retryPendingLogouts(
  req: LogoutRequest,
  store: PendingLogoutStore,
  { now = Date.now, currentRefreshToken = () => null, onResult }: RetryOptions = {},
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
      const current = currentRefreshToken();
      // Still the signed-in token: its sign-out is under way and sends it itself.
      if (token === current) continue;
      // A sign-in that rejoined the same SSO session carries the same sid.
      // Sending this would end the session the person is using now.
      const sid = sessionId(token);
      if (current && sid && sid === sessionId(current)) {
        await store.remove(token).catch(() => {});
        continue;
      }
      const result = await sendKeycloakLogout(token, req);
      const drop = result.outcome === 'ended' || expired(token, now());
      if (drop) await store.remove(token).catch(() => {});
      onResult?.({ ...result, kept: !drop });
    }
  })().finally(() => { retrying = null; });
  return retrying;
}

/** Retry now and then every `intervalMs`, for the life of the process. */
export function startPendingLogoutRetries(
  req: () => LogoutRequest,
  store: PendingLogoutStore,
  intervalMs = PENDING_LOGOUT_RETRY_MS,
  options: Omit<RetryOptions, 'now'> = {},
): () => void {
  void retryPendingLogouts(req(), store, options);
  const timer = setInterval(() => { void retryPendingLogouts(req(), store, options); }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
