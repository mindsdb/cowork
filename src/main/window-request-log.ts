import { diagnostic } from '../shared/diagnostics';

/*
 * The main window's requests to the sidecar, in desktop main's diagnostics,
 * which desktop.log keeps (desktop-log.ts). app.ts feeds windowRequestLog from
 * the window session's webRequest events: a request that fails, and the
 * Factory stream's open and its end. holdWhileServerStarts
 * (server-token-listener.ts) notes a request a server start held for long.
 *
 * A line names a request by its method and its route's shape (requestRoute),
 * never by its query, its headers or a value its path holds.
 */

const LOGGER = 'main.window-requests';

/* The window's Factory stream, one EventSource per window
   (src/renderer/cowork/factory/factoryStream.ts). */
export const FACTORY_STREAM_PATH = '/api/v1/factory/stream';

/* A request a server start held longer than this gets a line at its release. */
export const HELD_REQUEST_NOTE_MS = 2_000;

/* The same failure of the same route gets at most one line in this time, and
   the next line counts the ones skipped, so a reconnect loop against a stopped
   sidecar does not fill the file. */
export const REPEATED_FAILURE_MS = 60_000;

/* A segment that reads as an API word: lowercase words joined by `-` or `_`,
   or a version such as `v1`. */
const API_WORD = /^(?:[a-z]+(?:[-_][a-z]+)*|v[0-9]+)$/;

/* The prefixes whose paths hold only API words and ids. Under any other, a
   segment can be a name the user chose, such as a project's. */
const SHAPED_PREFIXES = ['/api/v1/factory/', '/api/v1/coding/sessions/', '/api/v1/search/'];

/* The segments kept of a path outside SHAPED_PREFIXES: `/api/v1/<resource>`. */
const UNSHAPED_SEGMENTS = 3;

/* The most segments a shape keeps. */
const MAX_SEGMENTS = 15;

/**
 * A request path as a route's shape. Under SHAPED_PREFIXES each segment that
 * reads as an API word stays and any other, such as an id or an encoded value,
 * reads `{}`, and the shape ends at a `files` segment, whose tail is a file's
 * path. Any other path keeps its first three segments. A shape that ends early
 * ends in `*`. So `/api/v1/factory/work-items/<id>/gate` reads
 * `/api/v1/factory/work-items/{}/gate`, and `/api/v1/projects/<name>/files`
 * reads `/api/v1/projects/*`.
 */
export function requestRoute(pathname: string): string {
  const segments = pathname.split('/').slice(1);
  const shaped = SHAPED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const limit = shaped ? MAX_SEGMENTS : UNSHAPED_SEGMENTS;
  const kept: string[] = [];
  for (const segment of segments) {
    if (kept.length === limit) {
      kept.push('*');
      break;
    }
    kept.push(segment === '' || API_WORD.test(segment) ? segment : '{}');
    if (shaped && segment === 'files' && kept.length < segments.length) {
      kept.push('*');
      break;
    }
  }
  return '/' + kept.join('/');
}

/* The request fields a line carries: its method and its route's shape. */
function requestFields(method: string, pathname: string): { http_method: string; route: string } {
  return { http_method: method, route: requestRoute(pathname) };
}

/* Logs a request that a server start held for longer than
   HELD_REQUEST_NOTE_MS, once, at its release. */
export function noteHeldRequest(method: string, url: string, waitedMs: number): void {
  if (waitedMs <= HELD_REQUEST_NOTE_MS) return;
  let pathname: string;
  try { pathname = new URL(url).pathname; } catch { return; }
  diagnostic(LOGGER, 'WARNING', 'window_request_held_for_server_start', {
    ...requestFields(method, pathname), duration_ms: Math.round(waitedMs),
  });
}

/* The parts of Electron's webRequest details the log reads. `id` names one
   request across its events, a redirect's included. */
export interface WindowRequestDetails {
  readonly id: number;
  readonly url: string;
  readonly method: string;
}

export interface WindowResponseDetails extends WindowRequestDetails {
  readonly statusCode: number;
}

export interface WindowFailureDetails extends WindowRequestDetails {
  /* Chromium's error name, such as net::ERR_CONNECTION_REFUSED. */
  readonly error: string;
}

/* One handler for each webRequest event app.ts registers on the main
   window's session. */
export interface WindowRequestLog {
  /* The request's headers went out, after any gate held it. */
  readonly sent: (details: WindowRequestDetails) => void;
  /* The response's status line and headers arrived. */
  readonly responseStarted: (details: WindowResponseDetails) => void;
  readonly completed: (details: WindowResponseDetails) => void;
  readonly failed: (details: WindowFailureDetails) => void;
}

/* Electron reports a request the window aborted, such as a closed stream or a
   fetch it gave up on, with this error. It is routine, so it logs at INFO. */
const ABORTED = 'net::ERR_ABORTED';

/**
 * The log of the main window's requests to the sidecar. `isSidecarUrl` says
 * which requests are the sidecar's; `now` reads a clock that only moves
 * forward.
 *
 * - A request that fails logs `window_request_failed` with its method, route,
 *   Chromium's error and the time since it was sent.
 * - The Factory stream logs `factory_stream_opened` with its status and the
 *   time since it was sent, and `factory_stream_ended` with its status, or
 *   with Chromium's error when it failed, and the time it stayed open.
 */
export function windowRequestLog(isSidecarUrl: (url: URL) => boolean, now: () => number = () => performance.now()): WindowRequestLog {
  const sentAt = new Map<number, number>();
  const openedAt = new Map<number, number>();
  const repeats = new Map<string, { at: number; skipped: number }>();

  const sidecarPath = (raw: string): string | null => {
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    return isSidecarUrl(url) ? url.pathname : null;
  };
  const since = (start: number | undefined): number | undefined => (start === undefined ? undefined : Math.round(now() - start));
  /* Forgets the request and answers when it was sent and when its response began. */
  const finish = (id: number): { sent?: number; opened?: number } => {
    const times = { sent: sentAt.get(id), opened: openedAt.get(id) };
    sentAt.delete(id);
    openedAt.delete(id);
    return times;
  };

  return {
    sent: (details) => {
      if (sidecarPath(details.url) !== null) sentAt.set(details.id, now());
    },
    responseStarted: (details) => {
      if (sidecarPath(details.url) !== FACTORY_STREAM_PATH) return;
      openedAt.set(details.id, now());
      diagnostic(LOGGER, details.statusCode === 200 ? 'INFO' : 'WARNING', 'factory_stream_opened', {
        http_status: details.statusCode, duration_ms: since(sentAt.get(details.id)),
      });
    },
    completed: (details) => {
      const { opened } = finish(details.id);
      if (sidecarPath(details.url) !== FACTORY_STREAM_PATH) return;
      diagnostic(LOGGER, 'INFO', 'factory_stream_ended', { http_status: details.statusCode, duration_ms: since(opened) });
    },
    failed: (details) => {
      const { sent, opened } = finish(details.id);
      const pathname = sidecarPath(details.url);
      if (pathname === null) return;
      const fields = requestFields(details.method, pathname);
      const key = `${fields.http_method} ${fields.route} ${details.error}`;
      const repeat = repeats.get(key);
      if (repeat && now() - repeat.at < REPEATED_FAILURE_MS) {
        repeat.skipped += 1;
        return;
      }
      repeats.set(key, { at: now(), skipped: 0 });
      const level = details.error === ABORTED ? 'INFO' : 'WARNING';
      const skipped = repeat?.skipped ? { count: repeat.skipped } : {};
      if (pathname === FACTORY_STREAM_PATH) {
        diagnostic(LOGGER, level, 'factory_stream_ended', {
          net_error: details.error, duration_ms: since(opened ?? sent), ...skipped,
        });
      } else {
        diagnostic(LOGGER, level, 'window_request_failed', {
          ...fields, net_error: details.error, duration_ms: since(sent), ...skipped,
        });
      }
    },
  };
}
