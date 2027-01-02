import { afterEach, describe, expect, it, vi } from 'vitest';

import { setDiagnosticSink } from '../shared/diagnostics';
import { FACTORY_STREAM_PATH, HELD_REQUEST_NOTE_MS, REPEATED_FAILURE_MS, noteHeldRequest, requestRoute, windowRequestLog } from './window-request-log';

const SIDECAR = 'http://127.0.0.1:26866';
const STREAM_URL = `${SIDECAR}${FACTORY_STREAM_PATH}?after=${encodeURIComponent('epoch-private:7')}`;

afterEach(() => {
  setDiagnosticSink(null);
  vi.restoreAllMocks();
});

/* Every line diagnostic() writes from INFO up, in order, parsed: the lines
   desktop.log takes. The console's own copies are silenced. */
function captureLines(): () => Record<string, unknown>[] {
  for (const write of ['log', 'warn', 'error'] as const) vi.spyOn(console, write).mockImplementation(() => {});
  const lines: string[] = [];
  setDiagnosticSink((line) => lines.push(line));
  return () => lines.map((line) => JSON.parse(line));
}

describe('requestRoute', () => {
  it.each([
    ['/api/v1/factory/stream', '/api/v1/factory/stream'],
    ['/api/v1/factory/work-items/00000001-0000-4000-8000-000000000001/gate', '/api/v1/factory/work-items/{}/gate'],
    ['/api/v1/factory/asks/~YXNrLzE/rules/0/source', '/api/v1/factory/asks/{}/rules/{}/source'],
    ['/api/v1/factory/default-picks/claude_code', '/api/v1/factory/default-picks/claude_code'],
    ['/api/v1/factory/library/pages/pg_1/files/notes/secret.md', '/api/v1/factory/library/pages/{}/files/*'],
    ['/api/v1/factory/library/pages/pg_1/files', '/api/v1/factory/library/pages/{}/files'],
    ['/api/v1/coding/sessions/s-1/turns', '/api/v1/coding/sessions/{}/turns'],
    ['/api/v1/projects/acme/files/plans/budget.md', '/api/v1/projects/*'],
    ['/api/v1/files/raw/private/page.html', '/api/v1/files/*'],
    ['/api/v1/health', '/api/v1/health'],
    ['/api/v1/factory/My%20Project', '/api/v1/factory/{}'],
  ])('names %s as %s', (pathname, route) => {
    expect(requestRoute(pathname)).toBe(route);
  });
});

describe('noteHeldRequest', () => {
  it('logs only a wait past the note threshold, by method and route, without the query', () => {
    const lines = captureLines();
    noteHeldRequest('PUT', `${SIDECAR}/api/v1/factory/model-menu?private=1`, HELD_REQUEST_NOTE_MS);
    noteHeldRequest('PUT', `${SIDECAR}/api/v1/factory/model-menu?private=1`, HELD_REQUEST_NOTE_MS + 1);
    expect(lines()).toEqual([expect.objectContaining({
      event: 'window_request_held_for_server_start', log_level: 'WARNING', http_method: 'PUT', route: '/api/v1/factory/model-menu',
      duration_ms: HELD_REQUEST_NOTE_MS + 1,
    })]);
    expect(JSON.stringify(lines())).not.toContain('private');
  });
});

describe('windowRequestLog', () => {
  const sidecarOnly = (url: URL) => url.hostname === '127.0.0.1' && url.port === '26866';

  it("logs a failed sidecar request's method, route, error and time since it was sent, and nothing of another host's", () => {
    const lines = captureLines();
    let clock = 100;
    const log = windowRequestLog(sidecarOnly, () => clock);
    const failed = { id: 1, method: 'POST', url: `${SIDECAR}/api/v1/factory/work-items/00000001-0000-4000-8000-000000000001/gate?q=private` };
    log.sent(failed);
    clock = 1_350;
    log.failed({ ...failed, error: 'net::ERR_CONNECTION_RESET' });
    log.sent({ id: 2, method: 'GET', url: 'http://127.0.0.1:5173/src/main.tsx' });
    log.failed({ id: 2, method: 'GET', url: 'http://127.0.0.1:5173/src/main.tsx', error: 'net::ERR_CONNECTION_REFUSED' });

    expect(lines()).toEqual([expect.objectContaining({
      event: 'window_request_failed', log_level: 'WARNING', http_method: 'POST', route: '/api/v1/factory/work-items/{}/gate',
      net_error: 'net::ERR_CONNECTION_RESET', duration_ms: 1_250,
    })]);
    expect(JSON.stringify(lines())).not.toContain('private');
  });

  it('logs an aborted request at INFO, since the window aborts requests as a matter of course', () => {
    const lines = captureLines();
    const log = windowRequestLog(sidecarOnly, () => 0);
    log.failed({ id: 3, method: 'GET', url: `${SIDECAR}/api/v1/search/factory?q=private`, error: 'net::ERR_ABORTED' });
    expect(lines()).toEqual([expect.objectContaining({ event: 'window_request_failed', log_level: 'INFO', route: '/api/v1/search/factory' })]);
  });

  it('logs the same failure of the same route once a minute, and counts the ones it skipped', () => {
    const lines = captureLines();
    let clock = 0;
    const log = windowRequestLog(sidecarOnly, () => clock);
    const fail = (id: number) => log.failed({ id, method: 'GET', url: `${SIDECAR}/api/v1/factory/health`, error: 'net::ERR_CONNECTION_REFUSED' });
    fail(1);
    clock = 1_000;
    fail(2);
    fail(3);
    log.failed({ id: 4, method: 'GET', url: `${SIDECAR}/api/v1/factory/health`, error: 'net::ERR_EMPTY_RESPONSE' });
    clock = REPEATED_FAILURE_MS + 1;
    fail(5);

    expect(lines().map((line) => [line.net_error, line.count])).toEqual([
      ['net::ERR_CONNECTION_REFUSED', undefined],
      ['net::ERR_EMPTY_RESPONSE', undefined],
      ['net::ERR_CONNECTION_REFUSED', 2],
    ]);
  });

  it("logs the Factory stream's open with its status, and its end with its status and the time it stayed open", () => {
    const lines = captureLines();
    let clock = 0;
    const log = windowRequestLog(sidecarOnly, () => clock);
    const stream = { id: 7, method: 'GET', url: STREAM_URL };
    log.sent(stream);
    clock = 40;
    log.responseStarted({ ...stream, statusCode: 200 });
    clock = 90_040;
    log.completed({ ...stream, statusCode: 200 });

    expect(lines()).toEqual([
      expect.objectContaining({ event: 'factory_stream_opened', log_level: 'INFO', http_status: 200, duration_ms: 40 }),
      expect.objectContaining({ event: 'factory_stream_ended', log_level: 'INFO', http_status: 200, duration_ms: 90_000 }),
    ]);
    expect(JSON.stringify(lines())).not.toContain('private');
  });

  it("logs a refused stream's open at WARNING, and a stream that fails with Chromium's error", () => {
    const lines = captureLines();
    let clock = 0;
    const log = windowRequestLog(sidecarOnly, () => clock);
    log.sent({ id: 8, method: 'GET', url: STREAM_URL });
    log.responseStarted({ id: 8, method: 'GET', url: STREAM_URL, statusCode: 401 });
    log.completed({ id: 8, method: 'GET', url: STREAM_URL, statusCode: 401 });
    log.sent({ id: 9, method: 'GET', url: STREAM_URL });
    clock = 30;
    log.failed({ id: 9, method: 'GET', url: STREAM_URL, error: 'net::ERR_CONNECTION_REFUSED' });

    expect(lines()).toEqual([
      expect.objectContaining({ event: 'factory_stream_opened', log_level: 'WARNING', http_status: 401 }),
      expect.objectContaining({ event: 'factory_stream_ended', http_status: 401 }),
      expect.objectContaining({
        event: 'factory_stream_ended', log_level: 'WARNING', net_error: 'net::ERR_CONNECTION_REFUSED', duration_ms: 30,
      }),
    ]);
  });

  it('logs nothing for an ordinary request that completes', () => {
    const lines = captureLines();
    const log = windowRequestLog(sidecarOnly, () => 0);
    log.sent({ id: 10, method: 'GET', url: `${SIDECAR}/api/v1/factory/work-items` });
    log.responseStarted({ id: 10, method: 'GET', url: `${SIDECAR}/api/v1/factory/work-items`, statusCode: 200 });
    log.completed({ id: 10, method: 'GET', url: `${SIDECAR}/api/v1/factory/work-items`, statusCode: 200 });
    expect(lines()).toEqual([]);
  });
});
