// PKCE OAuth helper for desktop OAuth 2.0 flows. Spawns a one-off
// loopback HTTP server on 127.0.0.1, opens the user's default
// browser to the provider's consent screen, waits for the redirect,
// and exchanges the authorization code for tokens.
//
// Supports two patterns:
//
//   A. "Sign in with X" — Anton's hosted desktop OAuth client.
//      Caller passes `clientId`, no `clientSecret`. PKCE handles the
//      authentication. Used when the connector JSON ships its own
//      `oauth.client_id`.
//
//   B. BYOK — user provides their own `client_id` + `client_secret`
//      (e.g. from Google Cloud Console). Same flow plus the secret
//      goes in the token-exchange POST body. Used when the JSON
//      doesn't ship a hosted client_id; the renderer collects the
//      values from the form and forwards them here.
//
// All shipped errors are user-friendly strings — the renderer paints
// them straight into the form's error banner.

import * as http from 'http';
import * as net from 'net';
import * as crypto from 'crypto';
import { shell, net as electronNet } from 'electron';
import { describeFetchError } from './fetch-error';

export interface OAuthConnectOpts {
  /** Provider's authorize endpoint, e.g. https://accounts.google.com/o/oauth2/v2/auth */
  authUrl: string;
  /** Provider's token endpoint, e.g. https://oauth2.googleapis.com/token */
  tokenUrl: string;
  /** OAuth client id — hosted (from spec) or user-supplied (BYOK) */
  clientId: string;
  /** Optional client secret — BYOK only; PKCE-only flows pass `undefined` */
  clientSecret?: string;
  /** Scopes to request, e.g. ["https://www.googleapis.com/auth/gmail.compose"] */
  scopes: string[];
  /** Joins `scopes` in the authorize URL. Defaults to a space (RFC 6749);
   *  Slack's v2 flow documents a comma. */
  scopeSeparator?: string;
  /** Client authentication style at the token endpoint. */
  tokenAuthStyle?: 'body' | 'basic';
  /**
   * Extra params merged into the auth URL. Provider-specific —
   * e.g. Google needs `access_type=offline` + `prompt=consent` to
   * always return a refresh_token.
   */
  extraAuthParams?: Record<string, string>;
  /**
   * Fixed loopback port to bind the redirect URI to — required for
   * providers (Linear, confirmed 2026-07-16) that reject any
   * redirect_uri not pre-registered exactly, including port. Google
   * accepts any 127.0.0.1 port, so this is omitted for it. Sourced
   * from the connector spec's oauth.redirect_port.
   */
  redirectPort?: number;
  /** Loopback hostname to advertise in the provider redirect URI. */
  redirectHost?: '127.0.0.1' | 'localhost' | '::1';
  /** See BrowserAuthorizeOpts.redirectUri. */
  redirectUri?: string;
  /**
   * How long the loopback server waits for the browser callback before
   * giving up. Defaults to CALLBACK_TIMEOUT_MS (3 min) — enough to type
   * credentials. Flows that legitimately pause mid-browser (ENG-917:
   * Keycloak parks sign-up on VERIFY_EMAIL until the user clicks the
   * emailed link, sometimes minutes later) pass a longer window.
   */
  callbackTimeoutMs?: number;
}

export interface OAuthConnectResult {
  ok: boolean;
  reason?: string;
  refresh_token?: string;
  access_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  /** The exchange response's remaining fields, for providers that return
   * identity data there (Notion's workspace_id) rather than from an API. */
  extra?: Record<string, unknown>;
}

const TOKEN_RESPONSE_FIELDS = new Set([
  'access_token', 'refresh_token', 'expires_in', 'scope', 'token_type', 'id_token',
]);

// Long enough to type credentials (or sign up), short enough that a
// lost callback — e.g. the user authorized a STALE tab from an earlier
// app launch, whose loopback port is dead — surfaces as an actionable
// error instead of an endless spinner.
const CALLBACK_TIMEOUT_MS = 3 * 60 * 1000;

// Hard deadline for the code→token exchange. Node's fetch has none by
// default, so a black-holed connection would hang forever — the browser
// already shows "You're authorized!" by then, and the app would just
// never sign in with zero feedback (ENG-761).
export const TOKEN_EXCHANGE_TIMEOUT_MS = 30_000;

// Tracks the in-flight OAuth attempt so cancelCurrentOAuth() can tear
// the loopback server down without waiting for the timeout.
// The desktop SSO flow uses this so the renderer's "Cancel login"
// button can abort an OAuth that's stalled (closed browser, blocked
// popup, user changed their mind) instead of leaving a phantom
// listener bound to a random loopback port for 5 minutes.
let _activeAttempt: { cancel: () => void } | null = null;

export function cancelCurrentOAuth(): void {
  const attempt = _activeAttempt;
  _activeAttempt = null;
  attempt?.cancel();
}

export { CUSTOM_MCP_REDIRECT_PORT, CUSTOM_MCP_REDIRECT_URI } from '../shared/custom-mcp';

export interface BrowserAuthorizeOpts {
  /** The authorization server's authorize endpoint; must be https. */
  authUrl: string;
  clientId: string;
  scopes: string[];
  /** Joins `scopes` in the authorize URL. Defaults to a space (RFC 6749);
   *  Slack's v2 flow documents a comma. */
  scopeSeparator?: string;
  /** Extra params merged into the authorize URL (`resource`, provider flags). */
  extraAuthParams?: Record<string, string>;
  redirectPort?: number;
  redirectHost?: '127.0.0.1' | 'localhost' | '::1';
  /**
   * An HTTPS redirect URI sent to the provider in place of the loopback one,
   * for a provider that refuses http redirect URLs (Slack, on a distributed
   * app). It is a relay page that forwards the browser to the loopback
   * listener, so it needs `redirectPort`, the port the relay forwards to.
   */
  redirectUri?: string;
  callbackTimeoutMs?: number;
}

/** Why a browser login ended without a code, when it is one of the known ends. */
export type BrowserLoginEnd = 'cancelled' | 'timed_out' | 'provider_error';

export type BrowserAuthorizeResult =
  | { ok: true; code: string; codeVerifier: string; redirectUri: string }
  /** `oauthError` is the provider's `error` parameter as sent; unchecked. */
  | { ok: false; reason: string; code?: BrowserLoginEnd; oauthError?: string };

/** The loopback redirect URI for `host` (default 127.0.0.1) and `port`;
 *  an IPv6 host is bracketed. */
export function loopbackRedirectUri(host: BrowserAuthorizeOpts['redirectHost'], port: number): string {
  const redirectHost = host || '127.0.0.1';
  return `http://${redirectHost.includes(':') ? `[${redirectHost}]` : redirectHost}:${port}/callback`;
}

/**
 * The authorize URL the browser opens for `opts`: the endpoint's own query
 * kept (RFC 6749 3.1), then the code-flow and PKCE parameters, then
 * `extraAuthParams`, which are applied last and so win over any of them.
 * Pure: the caller draws `state` and the PKCE challenge.
 */
export function buildAuthorizeUrl(
  opts: Pick<BrowserAuthorizeOpts, 'authUrl' | 'clientId' | 'scopes' | 'scopeSeparator' | 'extraAuthParams'>,
  flow: { redirectUri: string; state: string; codeChallenge: string },
): string {
  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: opts.clientId,
    redirect_uri: flow.redirectUri,
    ...(opts.scopes.length ? { scope: opts.scopes.join(opts.scopeSeparator ?? ' ') } : {}),
    state: flow.state,
    code_challenge: flow.codeChallenge,
    code_challenge_method: 'S256',
    ...(opts.extraAuthParams || {}),
  });
  const authorizeUrl = new URL(opts.authUrl);
  authParams.forEach((value, name) => authorizeUrl.searchParams.set(name, value));
  return authorizeUrl.href;
}

/* A rejection of the callback wait that names how the login ended. */
class BrowserLoginError extends Error {
  constructor(readonly end: BrowserLoginEnd, message: string, readonly oauthError?: string) {
    super(message);
    this.name = 'BrowserLoginError';
  }
}

/* One live OAuth attempt. `cancel` runs every hook the attempt's steps added,
   so a cancel reaches whichever step is running: the loopback wait or the
   token exchange. */
interface Attempt {
  cancelled: boolean;
  hooks: Array<() => void>;
  cancel: () => void;
}

/* Cancels any earlier attempt and makes a new one the active attempt. Done
   before the first await, so two calls that are both finding a port cannot
   each miss the other and create two live attempts. */
function beginAttempt(): Attempt {
  // Only one attempt at a time. A dangling previous attempt (double-
  // click, retry after a hung exchange) would otherwise keep its own
  // loopback server alive — two live callback ports and whichever tab
  // the user completes decides which promise wins (ENG-761).
  cancelCurrentOAuth();
  const attempt: Attempt = {
    cancelled: false,
    hooks: [],
    cancel: () => {
      attempt.cancelled = true;
      for (const hook of attempt.hooks) {
        try { hook(); } catch {}
      }
    },
  };
  _activeAttempt = attempt;
  return attempt;
}

function endAttempt(attempt: Attempt): void {
  if (_activeAttempt === attempt) _activeAttempt = null;
}

/* Why `value` cannot be opened as an authorize endpoint, or null: it must be
   an https URL, and may carry a query but never a fragment (RFC 6749 3.1). */
function authorizeUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'OAuth authorize URL must use https.';
  }
  if (url.protocol !== 'https:') return 'OAuth authorize URL must use https.';
  if (url.hash || value.includes('#')) return 'OAuth authorize URL must not have a fragment.';
  return null;
}

/* Why the options cannot start a sign-in, or null: the authorize URL must be
   one `authorizeUrlProblem` accepts, and a relay redirect URI must be https and
   come with the fixed port it forwards to. */
function signInProblem(opts: BrowserAuthorizeOpts): string | null {
  const problem = authorizeUrlProblem(opts.authUrl);
  if (problem || opts.redirectUri === undefined) return problem;
  let relay: URL | null = null;
  try { relay = new URL(opts.redirectUri); } catch {}
  if (relay?.protocol !== 'https:') return 'OAuth relay redirect URI must use https.';
  if (!opts.redirectPort) return 'OAuth relay redirect URI needs a fixed redirect port.';
  return null;
}

/**
 * Opens the authorize URL in the user's browser and waits on a loopback
 * server for the redirect. Returns the authorization code, the PKCE verifier
 * and the redirect URI the token exchange needs, or why it failed. Does not
 * exchange the code: callers whose token endpoint must go through the
 * guarded fetch do that themselves. Cancelled by `cancelCurrentOAuth`.
 */
export async function authorizeInBrowser(opts: BrowserAuthorizeOpts): Promise<BrowserAuthorizeResult> {
  if (!opts?.authUrl || !opts?.clientId) return { ok: false, reason: 'OAuth opts missing authUrl or clientId.' };
  const problem = signInProblem(opts);
  if (problem) return { ok: false, reason: problem };
  const attempt = beginAttempt();
  try {
    return await browserStep(opts, attempt);
  } finally {
    endAttempt(attempt);
  }
}

export async function oauthConnect(opts: OAuthConnectOpts): Promise<OAuthConnectResult> {
  if (!opts?.authUrl || !opts?.tokenUrl || !opts?.clientId) {
    return { ok: false, reason: 'OAuth opts missing authUrl, tokenUrl, or clientId.' };
  }

  // The authorize URL goes to shell.openExternal, which hands any scheme to the
  // OS (file:, custom app handlers). Only an https provider page may open, and
  // the check runs before cancelling, so a refused call leaves a live flow alone.
  const problem = signInProblem(opts);
  if (problem) return { ok: false, reason: problem };

  const attempt = beginAttempt();
  const exchangeController = new AbortController();
  attempt.hooks.push(() => exchangeController.abort());
  try {
    const step = await browserStep(opts, attempt);
    if (!step.ok) return { ok: false, reason: step.reason };
    return await exchangeCode(opts, step, exchangeController.signal, () => attempt.cancelled);
  } finally {
    endAttempt(attempt);
  }
}

async function browserStep(opts: BrowserAuthorizeOpts, attempt: Attempt): Promise<BrowserAuthorizeResult> {
  let server: http.Server | null = null;
  let rejectCode: ((err: Error) => void) | null = null;
  attempt.hooks.push(() => {
    rejectCode?.(new BrowserLoginError('cancelled', 'cancelled'));
    closeServer(server);
  });

  // PKCE: random verifier (43-128 chars), SHA-256 challenge. The
  // verifier is held in this process and only sent during the token
  // exchange; the challenge is what travels through the browser.
  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const challenge = base64UrlEncode(
    crypto.createHash('sha256').update(verifier).digest()
  );
  // Random state to bind the redirect to this attempt and reject
  // any callback that doesn't echo it back.
  const state = base64UrlEncode(crypto.randomBytes(16));

  let port: number;
  try {
    port = opts.redirectPort ? await bindFixedPort(opts.redirectPort) : await findFreePort();
  } catch (e) {
    if (attempt.cancelled) return { ok: false, reason: 'cancelled', code: 'cancelled' };
    return {
      ok: false,
      reason: opts.redirectPort
        ? `Port ${opts.redirectPort} (required for this connector's redirect URI) is already in use — close whatever's using it and try again.`
        : `Could not bind a loopback port: ${(e as Error | null)?.message || e}`,
    };
  }
  if (attempt.cancelled) return { ok: false, reason: 'cancelled', code: 'cancelled' };

  const redirectUri = opts.redirectUri ?? loopbackRedirectUri(opts.redirectHost, port);
  const authUrl = buildAuthorizeUrl(opts, { redirectUri, state, codeChallenge: challenge });

  // Wait for the redirect — server stays up until either the
  // callback fires, the safety timeout elapses, or the renderer
  // cancels the flow (via cancelCurrentOAuth()).
  const { server: loopbackServer, resultPromise: codePromise } = startLoopbackServer<string>(port, (resolve, reject) => {
    rejectCode = reject;
    return http.createServer((req, res) => {
      // Force the connection closed after this one response. For a
      // fixed-port provider (redirectPort set, e.g. Supabase) the *same*
      // port gets reused across repeated connects of the same connector —
      // and browsers pool/reuse HTTP/1.1 keep-alive connections per
      // host:port. Without this, a browser could still be holding a
      // keep-alive connection open from a PRIOR attempt's success page
      // (this server calls `server.close()` on completion, but that only
      // stops accepting *new* connections — it deliberately leaves already
      // -open ones alive). A later attempt's real redirect could then land
      // on that stale connection's original handler, which is still
      // checking against the PRIOR attempt's `state` — producing an
      // inexplicable state mismatch on an otherwise completely correct
      // callback (confirmed live: the "received state" matched the new
      // attempt's own authorize request exactly, but was checked against
      // the previous attempt's `state`). `Connection: close` plus
      // destroying the socket after responding guarantees every attempt's
      // callback is only ever answered by that attempt's own server.
      res.setHeader('Connection', 'close');
      res.on('finish', () => { try { req.socket.destroy(); } catch {} });
      try {
        const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        if (url.pathname !== '/callback') {
          res.statusCode = 404;
          res.end('Not found.');
          return;
        }
        const error = url.searchParams.get('error');
        if (error) {
          const desc = url.searchParams.get('error_description') || '';
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html');
          res.end(callbackPage('Authorization failed', desc || error));
          reject(new BrowserLoginError('provider_error', `Provider returned error: ${error}${desc ? ` — ${desc}` : ''}`, error));
          return;
        }
        const code = url.searchParams.get('code');
        const returnedState = url.searchParams.get('state');
        if (!code || !secureEqual(returnedState, state)) {
          // Don't reject (and tear the server down) on a callback hit that
          // doesn't carry our exact code+state — a stray hit (a link
          // preview/prefetch, or anything else that manages to reach this
          // port) would otherwise abort a legitimate, still-in-flight
          // authorization moments before its real callback arrives. Respond
          // blandly and keep listening; only an explicit provider `error`
          // above, or the overall CALLBACK_TIMEOUT_MS, ends the attempt.
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/html');
          res.end(callbackPage('Waiting for authorization…', 'This tab is not the active sign-in — you can close it.'));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html');
        res.end(callbackPage("You're authorized!", 'You can close this tab and return to MindsHub Cowork.'));
        resolve(code);
      } catch (e) {
        try { res.statusCode = 500; res.end('Internal callback error'); } catch {}
        reject(e as Error);
      }
    });
  });
  server = loopbackServer;

  const callbackTimeoutMs = opts.callbackTimeoutMs ?? CALLBACK_TIMEOUT_MS;
  let timeoutHandle: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<string>((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new BrowserLoginError('timed_out', `OAuth timed out — no callback received within ${Math.round(callbackTimeoutMs / 60000)} minutes.`)),
      callbackTimeoutMs,
    );
  });

  // Promise.race only subscribes AFTER the openExternal await below. A
  // cancel (double-click, logout, second flow) landing in that gap would
  // reject codePromise with no listener — an unhandledRejection, which
  // crashes the main process into Electron's error dialog. Mark both
  // promises as observed now; the race still receives the rejection.
  codePromise.catch(() => {});
  timeoutPromise.catch(() => {});

  // Open browser. Even on shell.openExternal failure we still wait —
  // the user may copy-paste the URL manually.
  try { await shell.openExternal(authUrl); } catch {}

  let code: string;
  try {
    code = await Promise.race([codePromise, timeoutPromise]);
  } catch (e) {
    closeServer(server);
    const reason = (e as Error | null)?.message || 'OAuth flow failed.';
    if (!(e instanceof BrowserLoginError)) return { ok: false, reason };
    return { ok: false, reason, code: e.end, ...(e.oauthError ? { oauthError: e.oauthError } : {}) };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    // Tiny delay so the success page actually paints in the user's
    // browser before we tear the server down.
    setTimeout(() => closeServer(server), 300);
  }
  return { ok: true, code, codeVerifier: verifier, redirectUri };
}

/* The code-for-tokens exchange of `oauthConnect`, through `electron.net`. */
async function exchangeCode(
  opts: OAuthConnectOpts,
  step: { code: string; codeVerifier: string; redirectUri: string },
  signal: AbortSignal,
  isCancelled: () => boolean,
): Promise<OAuthConnectResult> {
  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: step.code,
    redirect_uri: step.redirectUri,
    code_verifier: step.codeVerifier,
  });
  const tokenHeaders: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  if (opts.tokenAuthStyle === 'basic' && opts.clientSecret) {
    tokenHeaders.Authorization = `Basic ${Buffer.from(`${opts.clientId}:${opts.clientSecret}`).toString('base64')}`;
  } else {
    tokenBody.set('client_id', opts.clientId);
    if (opts.clientSecret) tokenBody.set('client_secret', opts.clientSecret);
  }

  try {
    // electron.net.fetch, not the global Node fetch: this request needs to
    // succeed everywhere the browser we just redirected from does. Node's
    // fetch (undici) has its own TLS stack and ignores OS proxy config, so on
    // a corporate Windows machine with TLS-inspecting AV or a proxy-only
    // egress it can fail here even though the browser leg above just
    // succeeded against the same host — surfacing as an opaque "fetch
    // failed" with no way in. net.fetch runs on Chromium's network stack
    // (same as shell.openExternal's browser), inheriting the OS proxy
    // config and certificate trust store.
    const res = await electronNet.fetch(opts.tokenUrl, {
      method: 'POST',
      headers: tokenHeaders,
      body: tokenBody.toString(),
      signal: AbortSignal.any([
        AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
        signal,
      ]),
    });
    if (isCancelled()) return { ok: false, reason: 'cancelled' };
    if (!res.ok) {
      const text = await safeReadText(res);
      if (isCancelled()) return { ok: false, reason: 'cancelled' };
      return { ok: false, reason: `Token exchange failed (${res.status}): ${text || 'no body'}` };
    }
    const data = (await res.json()) as Record<string, unknown>;
    if (isCancelled()) return { ok: false, reason: 'cancelled' };
    // Slack reports a failed exchange as HTTP 200 with {"ok": false, "error": ...}.
    if (data.ok === false) {
      return { ok: false, reason: `Token exchange failed: ${typeof data.error === 'string' ? data.error : 'unknown error'}` };
    }
    // GitHub reports a failed exchange (e.g. a wrong client secret) as HTTP 200
    // with a standard OAuth {"error", "error_description"} body.
    if (typeof data.error === 'string' && data.error) {
      const detail = typeof data.error_description === 'string' && data.error_description ? data.error_description : data.error;
      return { ok: false, reason: `Token exchange failed: ${detail}` };
    }
    if (typeof data.access_token !== 'string' || !data.access_token) {
      return { ok: false, reason: 'Token exchange response did not include an access token.' };
    }
    return {
      ok: true,
      refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      access_token: data.access_token,
      expires_in: typeof data.expires_in === 'number' ? data.expires_in : undefined,
      scope: typeof data.scope === 'string' ? data.scope : undefined,
      token_type: typeof data.token_type === 'string' ? data.token_type : undefined,
      extra: Object.fromEntries(Object.entries(data).filter(([k]) => !TOKEN_RESPONSE_FIELDS.has(k))),
    };
  } catch (e) {
    if (isCancelled()) return { ok: false, reason: 'cancelled' };
    const name = (e as Error | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { ok: false, reason: 'Token exchange timed out — check your network connection and try signing in again.' };
    }
    return { ok: false, reason: `Token exchange request failed: ${describeFetchError(e)}` };
  }
}

// Shared loopback-server scaffolding — binds an http.Server around a
// caller-supplied request handler and wires its resolve/reject into a
// promise. Used by both oauthConnect (above) and drive-picker-service.ts's
// openDrivePickerFlow, which otherwise hand-roll the identical
// server/promise wiring. Each caller keeps its OWN `_activeAttempt`
// singleton and cancel semantics — independent flows (an OAuth connect and
// a Drive picker session) can legitimately run concurrently, so that part
// isn't shared.
export function startLoopbackServer<T>(
  port: number,
  buildServer: (resolve: (value: T) => void, reject: (err: Error) => void) => http.Server,
): { server: http.Server; resultPromise: Promise<T> } {
  let server!: http.Server;
  const resultPromise = new Promise<T>((resolve, reject) => {
    server = buildServer(resolve, reject);
    server.on('error', (err) => reject(err));
    server.listen(port, '127.0.0.1');
  });
  return { server, resultPromise };
}

// Races `promise` against a timeout that rejects with `message` — the
// shared "safety timeout" shape both loopback flows use.
export function raceWithTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const timeoutPromise = new Promise<T>((_, reject) => {
    setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeoutPromise]);
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// Binds a specific port rather than letting the OS pick one — for
// providers that require an exact, pre-registered redirect_uri (see
// OAuthConnectOpts.redirectPort). Rejects if the port's already taken;
// callers surface that as an actionable "close whatever's using it" error
// rather than silently falling back to a random port, which would just
// reproduce the same redirect_uri mismatch against the provider.
function bindFixedPort(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(port));
    });
  });
}

export function closeServer(server: http.Server | null) {
  if (!server) return;
  try { server.close(); } catch {}
  // `.close()` alone only stops NEW connections — it leaves existing ones
  // (including ones that never sent a request at all, e.g. a browser's
  // speculative/idle keep-alive socket to this origin) tracked and alive
  // until they end on their own. For a fixed-port provider (redirectPort
  // set, e.g. Supabase) the same port is reused across repeated connects of
  // the same connector — a later attempt's real callback could land on such
  // a leftover idle connection and be answered by THIS (superseded)
  // server's original handler/state instead of the new attempt's. Per-
  // response `Connection: close` handles connections that complete a
  // request, but an idle one that never sent a request wouldn't trigger
  // that path at all — `closeAllConnections()` (Node 18.2+) force-ends
  // every socket this server is tracking, active or idle, so nothing from
  // a superseded attempt can ever answer a later one's callback.
  try { server.closeAllConnections(); } catch {}
}

export function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// Constant-time comparison for the PKCE state param, so response timing
// can't leak how much of it an attacker has guessed correctly. The length
// check is unavoidable (timingSafeEqual throws on mismatched lengths) and
// isn't itself sensitive — state is a fixed-length random value, so a
// length mismatch alone gives an attacker nothing to narrow down.
function secureEqual(a: string | null, b: string): boolean {
  if (a === null) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function safeReadText(res: Response): Promise<string> {
  try { return await res.text(); } catch { return ''; }
}

function callbackPage(title: string, body: string): string {
  // Minimal styled HTML returned to the browser tab — same theme
  // as Anton's onboarding so it doesn't feel like a default 404.
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    display: grid; place-items: center; padding: 40px;
    background: #FAFAFA; color: #0E0F10;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #080d18; color: #E8EDF7; }
    p { color: #8A97AE; }
  }
  .card { max-width: 420px; text-align: center; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 10px; letter-spacing: -0.01em; }
  p { font-size: 14px; line-height: 1.5; margin: 0; color: #6B6F73; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%;
         background: #187988; margin-right: 8px; vertical-align: middle; }
</style></head>
<body><div class="card">
  <h1><span class="dot"></span>${escapeHtml(title)}</h1>
  <p>${escapeHtml(body)}</p>
</div></body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
  ));
}

/**
 * The HTTPS relay redirect URI for a spec's `redirect_relay_path`, on the
 * MindsHub auth host of this build's environment, or undefined when the spec
 * names none. A path that is not an auth relay page gives null, so the caller
 * can refuse rather than send the browser somewhere else.
 */
export function relayRedirectUri(authHost: string, relayPath: unknown): string | null | undefined {
  if (relayPath === undefined || relayPath === null) return undefined;
  if (typeof relayPath !== 'string' || !/^\/v1\/oauth\/[a-z0-9-]+\/desktop-callback$/.test(relayPath)) return null;
  return new URL(relayPath, authHost).href;
}
