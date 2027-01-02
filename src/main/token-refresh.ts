import { diagnostic } from '../shared/diagnostics';
import { BrowserWindow } from 'electron';
import { activeStoreRoot, getServerPort } from './server-process';
import { getRefreshToken, setRefreshToken } from './keychain-service';
import { OAUTH_CREDENTIALS } from './credentials';
import { authHeader } from './server-auth';
import { appSecretHeader, serverMayReceiveTokens } from './app-secret';
import { IPC } from '../shared/ipc-channels';
import { describeFetchError } from './fetch-error';
import { TOKEN_EXCHANGE_TIMEOUT_MS } from './oauth-service';

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const PRE_REFRESH_WINDOW_MS = 30 * 60 * 1000;
const FAILURE_NOTIFY_THRESHOLD = 3;
// keytar can fail for a while after sleep and reads as "no token", so a
// connection is only marked dead after this many misses in a row (~15 min).
const MISSING_REFRESH_TOKEN_THRESHOLD = 3;
// Errors in an HTTP 200 {"ok": false} refresh answer (Slack) that mean the
// grant is gone, not a transient failure.
const PERMANENT_REFRESH_ERRORS = new Set(['invalid_refresh_token', 'invalid_grant', 'token_revoked']);

interface LoopState {
  intervalId: ReturnType<typeof setInterval>;
  name: string;
  // The store whose sidecar holds the connection named `name`. Another store
  // may hold a connection of the same name for another account, so the loop
  // hands tokens only to this store's sidecar.
  storeRoot: string | null;
  tokenUrl: string;
  tokenAuthStyle?: 'body' | 'basic';
  // The spec's `refresh_token_optional`: only such a connector may lack a
  // refresh token by design, so only for it does a missing one mean "dead".
  refreshTokenOptional: boolean;
  expiresAt: number; // epoch ms
  failureCount: number;
  notifiedFailure: boolean;
  missingRefreshTokenCount: number;
}

const loops = new Map<string, LoopState>();

// Refreshes of one connection run one at a time: a rotating refresh token
// (Notion) used twice revokes the whole grant, and a forced refresh on server
// start can otherwise overlap a loop tick.
const refreshChains = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (refreshChains.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  refreshChains.set(key, run);
  run.finally(() => { if (refreshChains.get(key) === run) refreshChains.delete(key); }).catch(() => {});
  return run;
}

// keychain:revoke adds here before deleting from keychain so an in-flight
// tick sees the flag and exits without calling the token endpoint. Only a new
// connect clears it, so a loop that something else starts during the revoke
// stops at its first tick.
export const revokedConnections = new Set<string>();

/** The key of a connection's loop, and of its entry in `revokedConnections`. */
export function refreshLoopKey(engine: string, accountEmail: string): string {
  return `${engine}:${accountEmail}`;
}
const loopKey = refreshLoopKey;

/** Tells the window a connection's refresh failed; `engine` is the name its toast shows. */
export function notifyRenderer(payload: { engine: string; name: string; accountEmail: string; permanent: boolean }): void {
  BrowserWindow.getAllWindows()[0]?.webContents.send(IPC.OAUTH_REFRESH_ERROR, payload);
}

export function startRefreshLoop(
  engine: string,
  name: string,
  accountEmail: string,
  expiresAtIso: string,
  tokenUrl: string,
  tokenAuthStyle?: 'body' | 'basic',
  refreshTokenOptional = false,
): void {
  const key = loopKey(engine, accountEmail);
  stopRefreshLoop(engine, accountEmail);
  const expiresAtMs = new Date(expiresAtIso).getTime();
  diagnostic("main.token-refresh", "INFO", "token_refresh_loop_started_expires_refresh_in_min", `[token-refresh] loop started: ${key} expires ${new Date(expiresAtMs).toISOString()} refresh-in ${Math.round((expiresAtMs - PRE_REFRESH_WINDOW_MS - Date.now()) / 60000)}min`);
  const state: LoopState = {
    name,
    storeRoot: activeStoreRoot(),
    tokenUrl,
    tokenAuthStyle,
    refreshTokenOptional,
    expiresAt: expiresAtMs,
    failureCount: 0,
    notifiedFailure: false,
    missingRefreshTokenCount: 0,
    intervalId: setInterval(() => { tick(engine, accountEmail, key).catch(() => {}); }, REFRESH_INTERVAL_MS),
  };
  loops.set(key, state);
  tick(engine, accountEmail, key).catch(() => {});
}

export function stopRefreshLoop(engine: string, accountEmail: string): void {
  const key = loopKey(engine, accountEmail);
  const state = loops.get(key);
  if (state) {
    clearInterval(state.intervalId);
    loops.delete(key);
  }
}

export function stopAllRefreshLoops(): void {
  for (const [, state] of loops) {
    clearInterval(state.intervalId);
  }
  loops.clear();
}

/** Whether a loop runs for this account's connection `name` on the store the
 *  sidecar serves now. A loop from another store, or for another name, is not
 *  this connection's: starting this one's replaces it. */
export function hasRefreshLoop(engine: string, accountEmail: string, name: string): boolean {
  const state = loops.get(loopKey(engine, accountEmail));
  return state !== undefined && state.name === name && state.storeRoot === activeStoreRoot();
}

function stopLoopIfCurrent(key: string, state: LoopState): void {
  if (loops.get(key) !== state) return;
  clearInterval(state.intervalId);
  loops.delete(key);
}

/** Refreshes now, regardless of expiry, through the running loop for this
 *  connection, and returns the new access token. Null when there is no loop
 *  or the refresh did not produce a token. */
export function refreshAccessTokenNow(
  engine: string,
  accountEmail: string,
): Promise<{ access_token: string; expires_at: string } | null> {
  const key = loopKey(engine, accountEmail);
  return serialized(key, async () => {
    if (revokedConnections.has(key)) return null;
    const state = loops.get(key);
    if (!state) return null;
    return refresh(engine, accountEmail, key, state);
  });
}

function tick(engine: string, accountEmail: string, key: string): Promise<void> {
  return serialized(key, async () => {
    if (revokedConnections.has(key)) {
      stopRefreshLoop(engine, accountEmail);
      return;
    }

    const state = loops.get(key);
    if (!state) return;

    const msUntilWindow = state.expiresAt - PRE_REFRESH_WINDOW_MS - Date.now();
    diagnostic("main.token-refresh", "INFO", "token_refresh_tick_window_in_min", `[token-refresh] tick: ${key} window-in ${Math.round(msUntilWindow / 60000)}min`);
    if (msUntilWindow > 0) return;

    await refresh(engine, accountEmail, key, state);
  });
}

async function refresh(
  engine: string,
  accountEmail: string,
  key: string,
  state: LoopState,
): Promise<{ access_token: string; expires_at: string } | null> {
  // Checked before the provider call: a rotating refresh token spent while
  // the result cannot be delivered would be lost.
  if (!serverMayReceiveTokens()) {
    diagnostic("main.token-refresh", "INFO", "token_refresh_skipped_no_trusted_server", `[token-refresh] skipped for ${key}: no trusted server to deliver to`);
    return null;
  }
  // The sidecar moved to another store, which may hold another account's
  // connection under this name. That store's start begins its own loops.
  if (state.storeRoot !== activeStoreRoot()) {
    diagnostic("main.token-refresh", "INFO", "token_refresh_loop_left_its_store", `[token-refresh] stopped ${key}: the sidecar serves another store`);
    stopLoopIfCurrent(key, state);
    return null;
  }
  if (!OAUTH_CREDENTIALS[engine]) {
    diagnostic("main.token-refresh", "ERROR", "token_refresh_no_credentials_configured_for_engine", `[token-refresh] no credentials configured for engine: ${engine}`);
    return null;
  }

  let clientId: string;
  let clientSecret: string;
  try {
    const credsRes = await fetch(
      `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/${engine}/credentials`,
      { headers: authHeader() },
    );
    if (!credsRes.ok) {
      diagnostic("main.token-refresh", "ERROR", "token_refresh_credentials_endpoint_returned_for", `[token-refresh] credentials endpoint returned ${credsRes.status} for ${engine}`);
      return null;
    }
    const credsData = await credsRes.json() as { client_id: string; client_secret: string };
    clientId = credsData.client_id;
    clientSecret = credsData.client_secret;
  } catch (err) {
    diagnostic("main.token-refresh", "ERROR", "token_refresh_failed_to_fetch_credentials_for", `[token-refresh] failed to fetch credentials for ${engine}:`, err);
    return null;
  }

  const refreshToken = await getRefreshToken(engine, accountEmail);
  if (!refreshToken) {
    diagnostic("main.token-refresh", "ERROR", "token_refresh_no_refresh_token_in_keychain_for", `[token-refresh] no refresh token in keychain for ${key}`);
    // A provider can legitimately omit the refresh token (Notion sometimes
    // does), so once the access token has expired and the token is still
    // missing after a few ticks, the connection is dead. For any other
    // connector a missing token is a keychain miss, which the next tick retries.
    if (!state.refreshTokenOptional || state.expiresAt > Date.now()) return null;
    state.missingRefreshTokenCount++;
    if (state.missingRefreshTokenCount >= MISSING_REFRESH_TOKEN_THRESHOLD) {
      await patchToken(engine, state.name, { status: 'needs_reconnect' });
      notifyRenderer({ engine, name: state.name, accountEmail, permanent: true });
      stopRefreshLoop(engine, accountEmail);
    }
    return null;
  }
  state.missingRefreshTokenCount = 0;

  try {
    const refreshBody = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    const refreshHeaders: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };

    if (state.tokenAuthStyle === 'basic') {
      // Supabase authenticates the refresh request with HTTP Basic auth.
      refreshHeaders.Authorization = `Basic ${Buffer.from(
        `${clientId}:${clientSecret}`,
      ).toString('base64')}`;
    } else {
      refreshBody.set('client_id', clientId);
      // Public PKCE-only providers such as PostHog must not receive an
      // empty client_secret.
      if (clientSecret) refreshBody.set('client_secret', clientSecret);
    }

    const postRefresh = () => fetch(state.tokenUrl, {
      method: 'POST',
      headers: refreshHeaders,
      body: refreshBody.toString(),
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
    });
    // Providers that rotate refresh tokens (Notion) accept the previous one
    // only briefly, and replaying it later revokes the whole grant. So when
    // the request fails with no response, retry once now, not next tick.
    let res: Response;
    try {
      res = await postRefresh();
    } catch (err) {
      diagnostic("main.token-refresh", "WARNING", "token_refresh_refresh_request_failed_retrying_once", `[token-refresh] refresh request failed for ${key}, retrying once:`, err);
      res = await postRefresh();
    }

    // Google's token endpoint returns 400 { error: "invalid_grant" } for a
    // revoked/expired refresh token (RFC 6749) — 401 is what its resource
    // APIs return for a bad access token, not what this endpoint returns.
    const isRevoked = res.status === 401 || (
      res.status === 400 &&
      (await res.json().catch(() => null) as { error?: string } | null)?.error === 'invalid_grant'
    );

    if (isRevoked) {
      await patchToken(engine, state.name, { status: 'needs_reconnect' });
      notifyRenderer({ engine, name: state.name, accountEmail, permanent: true });
      stopRefreshLoop(engine, accountEmail);
      return null;
    }

    if (!res.ok) {
      throw new Error(`token endpoint returned ${res.status}`);
    }

    const data = await res.json() as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
      ok?: boolean;
      error?: string;
    };

    // Slack answers a failed refresh with HTTP 200 and {"ok": false}.
    if (data.ok === false) {
      if (data.error && PERMANENT_REFRESH_ERRORS.has(data.error)) {
        await patchToken(engine, state.name, { status: 'needs_reconnect' });
        notifyRenderer({ engine, name: state.name, accountEmail, permanent: true });
        stopRefreshLoop(engine, accountEmail);
        return null;
      }
      throw new Error(`token endpoint returned ok: false (${data.error || 'no error'})`);
    }

    // Re-check: a disconnect can land after the Google round-trip above but
    // before we write anything — without this, we could resurrect a keychain
    // entry (or vault token) for a connection the user just removed.
    if (revokedConnections.has(key)) return null;

    const newExpiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
    state.expiresAt = Date.now() + data.expires_in * 1000;
    state.failureCount = 0;
    state.notifiedFailure = false;

    if (data.refresh_token) {
      await setRefreshToken(engine, accountEmail, data.refresh_token);
    }
    // The keychain keeps the grant for every store, so a rotated refresh token
    // is saved even when the sidecar moved during the call. The access token
    // goes only to this loop's own store.
    if (state.storeRoot !== activeStoreRoot()) {
      diagnostic("main.token-refresh", "INFO", "token_refresh_loop_left_its_store", `[token-refresh] stopped ${key}: the sidecar serves another store`);
      stopLoopIfCurrent(key, state);
      return null;
    }

    await patchToken(engine, state.name, {
      access_token: data.access_token,
      expires_at: newExpiresAt,
    });
    diagnostic("main.token-refresh", "INFO", "token_refresh_refreshed_new_expiry", `[token-refresh] refreshed: ${key} new expiry ${newExpiresAt}`);
    return { access_token: data.access_token, expires_at: newExpiresAt };
  } catch (err) {
    state.failureCount++;
    diagnostic("main.token-refresh", "ERROR", "token_refresh_refresh_failed_for_attempt", `[token-refresh] refresh failed for ${key} (attempt ${state.failureCount}):`, err);

    if (state.failureCount >= FAILURE_NOTIFY_THRESHOLD && !state.notifiedFailure) {
      state.notifiedFailure = true;
      notifyRenderer({ engine, name: state.name, accountEmail, permanent: false });
    }
    return null;
  }
}

// Mints a fresh access_token + fetches the Picker API key on demand, for
// handoff to the renderer — the Google Picker widget runs client-side and
// needs both to let the user browse/select files outside what drive.file
// has already granted access to. Mirrors tick()'s refresh-token exchange
// but returns the token instead of writing it to the vault.
export async function getPickerAccess(
  engine: string,
  accountEmail: string,
): Promise<
  | { ok: true; accessToken: string; expiresAt: string; apiKey: string; appId: string }
  | { ok: false; reason: string }
> {
  if (!OAUTH_CREDENTIALS[engine]) {
    return { ok: false, reason: `No OAuth credentials configured for "${engine}".` };
  }

  let clientId: string;
  let clientSecret: string;
  let apiKey: string;
  try {
    const credsRes = await fetch(
      `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/${engine}/credentials`,
      { headers: authHeader() },
    );
    if (!credsRes.ok) return { ok: false, reason: `Credentials endpoint returned ${credsRes.status}.` };
    const credsData = await credsRes.json() as { client_id: string; client_secret: string; picker_api_key?: string };
    clientId = credsData.client_id;
    clientSecret = credsData.client_secret;
    apiKey = credsData.picker_api_key || '';
  } catch {
    return { ok: false, reason: `Could not fetch OAuth credentials for "${engine}".` };
  }
  if (!apiKey) {
    return { ok: false, reason: 'No Google Picker API key configured on the server (GOOGLE_PICKER_API_KEY).' };
  }

  const refreshToken = await getRefreshToken(engine, accountEmail);
  if (!refreshToken) return { ok: false, reason: `No refresh token in keychain for ${engine}:${accountEmail}.` };

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }).toString(),
    });
    if (!res.ok) return { ok: false, reason: `Token endpoint returned ${res.status}.` };
    const data = await res.json() as { access_token: string; expires_in: number };
    const appId = parseAppIdFromClientId(clientId);
    return {
      ok: true,
      accessToken: data.access_token,
      expiresAt: new Date(Date.now() + data.expires_in * 1000).toISOString(),
      apiKey,
      appId,
    };
  } catch (err) {
    return { ok: false, reason: `Token exchange failed: ${describeFetchError(err)}` };
  }
}

// PickerBuilder.setAppId() wants the numeric GCP project number, which is
// just the leading digits of the OAuth client id
// (<project-number>-<hash>.apps.googleusercontent.com) — no separate
// credential needed. This is required for Picker to actually attribute a
// drive.file per-file grant to this app; without it the PICKED callback
// fires normally but no real grant gets created, and every file (old or
// freshly picked) 404s as `notFound` when read back. Extracted as a pure
// function so a client-id shape that doesn't match (returning '') is
// covered by a direct test, not just exercised incidentally through the
// full network call above.
export function parseAppIdFromClientId(clientId: string): string {
  return /^(\d+)-/.exec(clientId)?.[1] || '';
}

async function patchToken(engine: string, name: string, updates: Record<string, string>): Promise<void> {
  if (!serverMayReceiveTokens()) throw new Error('no trusted server');
  const url = `http://127.0.0.1:${getServerPort()}/api/v1/connectors/connections/${engine}/${name}/token`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeader(), ...appSecretHeader() },
    body: JSON.stringify(updates),
  });
  // 404 = connection was deleted while we were mid-refresh — discard silently
  if (!res.ok && res.status !== 404) {
    throw new Error(`PATCH /token returned ${res.status}`);
  }
}
