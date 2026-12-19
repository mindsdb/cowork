// The one way the renderer talks to cowork-server over HTTP.
//
// authFetch sends: it adds the web sign-in token, the organization headers
// and the UI language. readJson reads: every answer, from any endpoint
// module, turns into data or into one error shape (responseError), so a
// caller branches on err.status and err.code the same way everywhere.
// api.js re-exports both; endpoint modules (docApi, artifactWorkspaceApi,
// code/api) take authFetch from api.js, where tests stub it.
import { host } from '../../platform/host';
import { currentServerLocale } from '../../lib/i18n';
import { readRefusalBody, readRefusalObject, readRetryAfter, refusalMessage } from './httpRefusal';
import {
  expectedOrganizationHeaders,
  handleOrganizationBoundaryResponse,
} from './organizationRequestBoundary';

/* Settles with `promise`, or rejects with the abort reason, as fetch does,
   once `signal` aborts first. A request's own deadline or Stop then also
   covers the wait for its access token, which a stalled Keycloak refresh can
   hold. */
function _untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// Thin wrapper around fetch() for server calls.
//
// Web: attach the Keycloak access token as `Authorization: Bearer` so the
// ingress auth subrequest (auth-service /v1/authenticate) can validate the
// caller, mirroring the MindsHub console (mindshub_frontend). host.getAccessToken
// refreshes the token as needed.
//
// Electron: the main process injects the loopback server's bearer token (when
// COWORK_REQUIRE_AUTH=true) into every request via a session webRequest hook
// (src/main/app.ts). That token never reaches the renderer and is NOT the
// Keycloak token, so nothing is attached here.
//
// Both: every request carries the UI language as X-Cowork-UI-Locale (one of
// SUPPORTED_LOCALES), so cowork-server can tell Anton which language to fall
// back to (ENG-4149). Its own header, not Accept-Language, which browsers send
// on their own; and only while the language picker is on. A caller's own
// header wins.
export async function authFetch(url, options = {}) {
  options = withUiLocale(options);
  if (host.isWeb) {
    const token = await _untilAborted(host.getAccessToken(), options.signal);
    if (token) {
      options = {
        ...options,
        headers: {
          ...(options.headers || {}),
          Authorization: `Bearer ${token}`,
          ...expectedOrganizationHeaders(token),
        },
      };
    }
  }
  const response = await fetch(url, options);
  if (host.isWeb && handleOrganizationBoundaryResponse(response)) {
    throw new Error('The active organization changed; reload required');
  }
  return response;
}

function hasHeader(headers, name) {
  if (!headers) return false;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.has(name);
  const wanted = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === wanted);
}

export const UI_LOCALE_HEADER = 'X-Cowork-UI-Locale';

export function withUiLocale(options = {}) {
  if (hasHeader(options.headers, UI_LOCALE_HEADER)) return options;
  const locale = currentServerLocale();
  if (!locale) return options;
  if (typeof Headers !== 'undefined' && options.headers instanceof Headers) {
    const headers = new Headers(options.headers);
    headers.set(UI_LOCALE_HEADER, locale);
    return { ...options, headers };
  }
  return { ...options, headers: { ...(options.headers || {}), [UI_LOCALE_HEADER]: locale } };
}

/* Opt-in bound for a plain JSON request, so a dead server (a proxy holding
   the socket open with nothing behind it) can't hang a caller forever. Only
   callers on the "server may be dead" path opt in (Stop's cancelResponse and
   cancelScratchpad, the history reload after Stop/error, the health check
   every send waits on). Everything else stays unbounded, since some endpoints
   have their own longer server-side budget (e.g. connector validation allows
   15s). Streaming calls use authFetch directly and manage their own
   longer-lived idle timeout (see _streamResponse, tailInFlight and
   streamDataVaultSubmission). */
export const SHORT_REQUEST_TIMEOUT_MS = 10_000;

export function timeoutSignal(existingSignal, timeoutMs) {
  if (existingSignal || !timeoutMs) return { signal: existingSignal, cancel: () => {} };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return { signal: ctrl.signal, cancel: () => clearTimeout(timer) };
}

/**
 * A refused request, with what its body and headers said about it.
 * @typedef {Error & {
 *   status: number,
 *   code: string|null,
 *   retry_after: number|null,
 *   retry_at: string|null,
 *   body: Record<string, unknown>|null,
 *   detail: unknown,
 * }} RefusalError
 */

/**
 * Builds the Error a refused request throws. The message is the body's
 * sentence, else the size sentence for a 413, else the caller's fallback
 * (refusalMessage in lib/httpRefusal.js). status, code, retry_after and retry_at
 * let a caller tell a busy server from a turn already running, and wait as
 * long as the server asked. The body is read once, as text, and parsed from
 * there: reading it as JSON first would consume it, and a body that isn't JSON
 * would then have no text left to show.
 *
 * @param {Response} res
 * @param {string} fallback
 * @param {{fileUpload?: boolean}} [options]
 * @returns {Promise<RefusalError>}
 */
export async function responseError(res, fallback, { fileUpload = false } = {}) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    /* An unreadable body leaves the fallback. */
  }
  const { message, code } = readRefusalBody(text);
  const { retry_after, retry_at } = readRetryAfter(res.headers?.get?.('Retry-After'));
  const err = /** @type {RefusalError} */ (new Error(refusalMessage({ status: res.status, message, fallback, fileUpload })));
  err.status = res.status;
  err.code = code;
  err.retry_after = retry_after;
  err.retry_at = retry_at;
  err.body = readRefusalObject(text);
  err.detail = err.body?.detail ?? null;
  return err;
}

/** Init for a JSON request: the JSON content type, unless the body is a form or a file. */
export function jsonInit(options = {}) {
  const raw = typeof FormData !== 'undefined' && options.body instanceof FormData
    || typeof Blob !== 'undefined' && options.body instanceof Blob;
  if (raw) return options;
  return { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } };
}

/**
 * Reads a server answer as JSON, or throws the RefusalError it stands for.
 *
 * @param {Response} res
 * @param {{
 *   fallback?: string | ((status: number) => string),
 *   fileUpload?: boolean,
 *   notFound?: unknown,
 *   noContent?: unknown,
 * }} [options]
 *   fallback: the message when the body names none.
 *   notFound: present, a 404 answers this value instead of throwing, for a
 *     server older than the route or a thing already gone.
 *   noContent: what a 204 answers; { ok: true } unless given.
 */
export async function readJson(res, options = {}) {
  if (res.status === 404 && 'notFound' in options) return options.notFound;
  if (!res.ok) {
    const { fallback } = options;
    const message = typeof fallback === 'function' ? fallback(res.status) : fallback ?? `Request failed (${res.status})`;
    throw await responseError(res, message, { fileUpload: options.fileUpload });
  }
  if (res.status === 204) return 'noContent' in options ? options.noContent : { ok: true };
  return res.json();
}
