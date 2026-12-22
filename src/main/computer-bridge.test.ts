/*
 * The computer bridge: who may call it (the browser bridge's hardening), and
 * its routes against the contract fixtures with a fake helper.
 */

import * as http from 'http';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actTimeoutMs, type ComputerBridge, type ComputerBridgeDeps, keyMatches, startComputerBridge } from './computer-bridge';
import { ComputerError, frameToGlobal, MAX_COMPUTER_BODY_BYTES } from '../shared/computer-contract';

const FIXTURES = path.resolve(__dirname, '__fixtures__/computer-contract');
const fixture = (name: string): Record<string, unknown> => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf-8'));

const GEOMETRY = { x: 0, y: 0, width_pt: 1512, height_pt: 982, scale: 2 };

/* The helper's observe answer: the fixture's, plus the geometry the helper adds for the bridge. */
function helperObserve(): Record<string, unknown> {
  const { ok: _ok, ...rest } = fixture('observe.json');
  const frame = rest.frame as Record<string, unknown>;
  return { ...rest, frame: { ...frame, geometry: GEOMETRY } };
}

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

let bridge: ComputerBridge;
let key: string;
let deps: ComputerBridgeDeps & { helperRequest: ReturnType<typeof vi.fn> };

function call(method: string, route: string, options: { body?: unknown; raw?: Buffer; headers?: Record<string, string>; auth?: string | null } = {}): Promise<Reply> {
  const payload = options.raw ?? (options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body)));
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  const auth = options.auth === undefined ? key : options.auth;
  if (auth !== null) headers.authorization = `Bearer ${auth}`;
  if (payload) headers['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: bridge.port, method, path: route, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf-8') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const json = (reply: Reply) => JSON.parse(reply.body);

beforeEach(async () => {
  key = randomBytes(32).toString('base64url');
  deps = {
    token: () => key,
    helperRequest: vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'observe') return helperObserve();
      if (method === 'act') {
        const commands = params.commands as unknown[];
        return { results: commands.map((_, i) => ({ i, ok: true, via: 'hid-events', observed: null, at: 1 })), stopped: null, last_seq: 43 };
      }
      if (method === 'stop') return { stopped: true };
      throw new Error(`unexpected ${method}`);
    }),
    helperStatus: () => 'ready',
    permissions: async () => ({ screen: true, accessibility: true, microphone: true }),
    displays: async () => [{ id: 1, x: 0, y: 0, width_pt: 1512, height_pt: 982, scale: 2, main: true }],
    busy: () => false,
    stopControls: () => true,
    confirm: vi.fn(async () => ({ approved: false, reason: 'timeout' as const })),
    overlay: vi.fn(),
    forbiddenRects: () => [[100, 100, 50, 20]],
    stopped: vi.fn(),
    acting: vi.fn(),
  };
  bridge = await startComputerBridge(deps);
});

afterEach(async () => {
  await bridge.close();
  vi.restoreAllMocks();
});

describe('who may call the bridge', () => {
  it('listens on 127.0.0.1 only', () => {
    expect(bridge.address).toBe('127.0.0.1');
    expect(bridge.url).toBe(`http://127.0.0.1:${bridge.port}`);
  });

  it.each([
    ['no key', null],
    ['a wrong key', randomBytes(32).toString('base64url')],
    ['a short key', 'abc'],
  ])('answers 401 to %s', async (_name, auth) => {
    const reply = await call('GET', '/healthz', { auth });
    expect(reply.status).toBe(401);
    expect(json(reply)).toEqual({ ok: false, error: 'unauthorized', message: 'missing or invalid credential' });
  });

  it.each([
    ['a wrong host', { host: 'localhost' }],
    ['a rebinding host', { host: 'evil.example:80' }],
    ['an Origin', { origin: 'https://evil.example' }],
    ['a null Origin', { origin: 'null' }],
    ['a web fetch', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }],
  ])('answers 403 to %s, even with the key', async (_name, headers) => {
    const reply = await call('GET', '/healthz', { headers });
    expect(reply.status).toBe(403);
    expect(json(reply)).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('sends no CORS headers', async () => {
    const reply = await call('GET', '/healthz');
    expect(Object.keys(reply.headers).filter((name) => name.startsWith('access-control'))).toEqual([]);
  });

  it('answers 413 over 256 KB', async () => {
    const reply = await call('POST', '/act', { raw: Buffer.alloc(MAX_COMPUTER_BODY_BYTES + 10, 0x20) });
    expect(reply.status).toBe(413);
    expect(json(reply)).toMatchObject({ ok: false, error: 'too_large' });
  });

  it('never writes the key into its diagnostics', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    }
    await call('GET', '/healthz', { auth: `${key}x` });
    await call('GET', '/healthz', { headers: { origin: 'https://evil.example' } });
    await call('POST', '/act', { raw: Buffer.from('{bad') });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(key);
  });

  it('compares only keys of the launch form', () => {
    expect(keyMatches(`Bearer ${key}`, key)).toBe(true);
    expect(keyMatches(`Bearer ${key}`, '')).toBe(false);
    expect(keyMatches(key, key)).toBe(false);
  });
});

describe('routes against the contract fixtures', () => {
  it('answers healthz in the fixture\'s shape', async () => {
    const reply = json(await call('GET', '/healthz'));
    // The contract's fields, plus stop_controls: whether Esc twice and taking over can stop the agent.
    expect(reply).toEqual({ ...fixture('healthz.json'), stop_controls: true });
  });

  it('answers observe as the fixture, without the geometry, and keeps the frame mapped', async () => {
    const reply = await call('POST', '/observe', { body: { after_seq: 41, timeout_ms: 1500 } });
    expect(reply.status).toBe(200);
    expect(json(reply)).toEqual(fixture('observe.json'));
    expect(deps.helperRequest).toHaveBeenCalledWith('observe', { after_seq: 41, timeout_ms: 1500, elements: true, max_edge: 1280 }, 16_500);
    expect(bridge.geometry.get(42)).toEqual({ x: 0, y: 0, width_pt: 1512, height_pt: 982, width: 1280, height: 832 });
  });

  it("answers a terminal's read as observe-terminal.json, its secret masked on the way out (v1.7)", async () => {
    const expected = fixture('observe-terminal.json') as { elements: { text: { lines: Array<{ text: string; path: string }> } } } & Record<string, unknown>;
    // What the helper read, the key in the clear.
    const lines = expected.elements.text.lines.map((l) => (l.text.includes('[redacted]') ? { ...l, text: '$ export OPENAI_API_KEY=sk-live-1234567890abcdef' } : l));
    deps.helperRequest.mockImplementation(async (method: string) => {
      if (method !== 'observe') return { results: [], stopped: null, last_seq: 0 };
      const { ok: _ok, ...answer } = expected;
      return { ...answer, elements: { ...expected.elements, text: { ...expected.elements.text, lines } } };
    });
    const reply = json(await call('POST', '/observe', { body: { frame: false, text: true } }));
    expect(reply).toEqual(expected);
  });

  it('maps act-request.json to points and answers in the fixture\'s shape', async () => {
    await call('POST', '/observe', { body: {} });
    const request = fixture('act-request.json');
    const reply = await call('POST', '/act', { body: request });
    expect(reply.status).toBe(200);
    const body = json(reply);
    expect(Object.keys(body).sort()).toEqual(Object.keys(fixture('act-response.json')).sort());
    expect(body.results).toHaveLength(11);
    const sent = deps.helperRequest.mock.calls.find(([m]) => m === 'act')![1] as { commands: Array<Record<string, unknown>>; table_id: string; forbidden_rects: unknown };
    expect(sent.table_id).toBe('t42');
    expect(sent.forbidden_rects).toEqual([[100, 100, 50, 20]]);
    const g = { x: 0, y: 0, width_pt: 1512, height_pt: 982, width: 1280, height: 832 };
    expect(sent.commands[2]).toEqual({ op: 'click', ...frameToGlobal(g, 640, 400), button: 'left', count: 1 });
    expect(sent.commands[0]).toEqual({ op: 'el_type', n: 3, text: 'invoice' });
    expect(deps.acting).toHaveBeenNthCalledWith(1, true);
    expect(deps.acting).toHaveBeenLastCalledWith(false);
  });

  it('runs the commands before a bad one, fails it in place and skips the rest', async () => {
    await call('POST', '/observe', { body: {} });
    const reply = json(await call('POST', '/act', { body: {
      frame_seq: 42,
      commands: [{ op: 'move', x: 5, y: 5 }, { op: 'click', x: 5000, y: 5 }, { op: 'type', text: 'x' }],
    } }));
    expect(reply.results).toEqual([
      { i: 0, ok: true, via: 'hid-events', observed: null, at: 1 },
      { i: 1, ok: false, error: 'off_screen', message: expect.any(String) },
      { i: 2, ok: false, error: 'skipped' },
    ]);
  });

  it('refuses a lock or force-quit chord without reaching the helper', async () => {
    const reply = json(await call('POST', '/act', { body: { frame_seq: 1, commands: [{ op: 'press', keys: ['cmd', 'opt', 'esc'] }, { op: 'wait', ms: 1 }] } }));
    expect(reply.results).toEqual([
      { i: 0, ok: false, error: 'refused_chord', message: expect.any(String) },
      { i: 1, ok: false, error: 'skipped' },
    ]);
    expect(deps.helperRequest).not.toHaveBeenCalledWith('act', expect.anything(), expect.anything());
  });

  it('refuses a refused chord with an extra key, without reaching the helper', async () => {
    await call('POST', '/observe', { body: {} });
    const reply = json(await call('POST', '/act', { body: { frame_seq: 42, commands: [{ op: 'press', keys: ['cmd', 'alt', 'shift', 'q', 'a'] }] } }));
    expect(reply.results).toEqual([{ i: 0, ok: false, error: 'refused_chord', message: expect.any(String) }]);
    expect(deps.helperRequest).not.toHaveBeenCalledWith('act', expect.anything(), expect.anything());
  });

  it('refuses a Host of localhost at the right port', async () => {
    const reply = await call('POST', '/observe', { body: {}, headers: { host: `localhost:${bridge.port}` } });
    expect(reply.status).toBe(403);
  });

  it('forgets the geometry of frames from before the helper\'s capture restarted', async () => {
    let capture = 1;
    deps.helperRequest.mockImplementation(async (method: string) => {
      if (method !== 'observe') return { results: [], stopped: null, last_seq: 0 };
      const answer = helperObserve();
      return { ...answer, frame: { ...(answer.frame as object), capture } };
    });
    const first = json(await call('POST', '/observe', { body: {} }));
    expect(first.frame).not.toHaveProperty('capture');
    expect(bridge.geometry.get(42)).not.toBeNull();
    capture = 2;
    deps.helperRequest.mockImplementation(async (method: string) => {
      if (method !== 'observe') return { results: [], stopped: null, last_seq: 0 };
      const answer = helperObserve();
      return { ...answer, frame: { ...(answer.frame as object), seq: 43, capture } };
    });
    await call('POST', '/observe', { body: {} });
    expect(bridge.geometry.get(42)).toBeNull();
    expect(bridge.geometry.get(43)).not.toBeNull();
  });

  it('stops the helper when an act outlives its time', async () => {
    deps.helperRequest.mockImplementation(async (method: string) => {
      if (method === 'act') throw new ComputerError('timeout', 'the helper did not answer act in time');
      return {};
    });
    const reply = await call('POST', '/act', { body: { frame_seq: 1, commands: [{ op: 'type', text: 'x' }] } });
    expect(reply.status).toBe(504);
    expect(deps.helperRequest).toHaveBeenCalledWith('stop', {}, 5000);
  });

  it('fails a pointer command whose frame is no longer mapped', async () => {
    const reply = json(await call('POST', '/act', { body: { frame_seq: 7, commands: [{ op: 'click', x: 1, y: 1 }] } }));
    expect(reply.results).toEqual([{ i: 0, ok: false, error: 'no_frame_mapping', message: expect.any(String) }]);
  });

  it('passes the helper\'s stop through', async () => {
    deps.helperRequest.mockImplementation(async (method: string) => (method === 'act'
      ? { results: [{ i: 0, ok: false, error: 'stopped', message: 'Stopped by the person.' }], stopped: 'escape', last_seq: 50 }
      : helperObserve()));
    const reply = json(await call('POST', '/act', { body: { frame_seq: 1, commands: [{ op: 'type', text: 'x' }, { op: 'wait', ms: 1 }] } }));
    expect(reply.stopped).toBe('escape');
    expect(reply.last_seq).toBe(50);
    expect(reply.results[1]).toEqual({ i: 1, ok: false, error: 'skipped' });
  });

  it('reports Esc twice in the next observe, once', async () => {
    let pending: string | null = null;
    deps.helperRequest.mockImplementation(async (method: string) => {
      if (method !== 'observe') return {};
      const stopped = pending;
      pending = null;
      return { ...helperObserve(), stopped };
    });
    pending = 'escape'; // the helper's tap saw Esc twice
    expect(json(await call('POST', '/observe', { body: {} })).stopped).toBe('escape');
    expect(json(await call('POST', '/observe', { body: {} })).stopped).toBeNull();
  });

  it('answers 503 when the helper is not there', async () => {
    deps.helperRequest.mockRejectedValue(new ComputerError('helper_unavailable', 'the helper is missing'));
    const reply = await call('POST', '/observe', { body: {} });
    expect(reply.status).toBe(503);
    expect(json(reply)).toEqual({ ok: false, error: 'helper_unavailable', message: 'the helper is missing' });
  });

  it('asks the widget to confirm, with the target in points, and answers as confirm-response.json', async () => {
    await call('POST', '/observe', { body: {} });
    const reply = json(await call('POST', '/confirm', { body: fixture('confirm-request.json') }));
    expect(reply).toEqual(fixture('confirm-response.json'));
    const g = { x: 0, y: 0, width_pt: 1512, height_pt: 982, width: 1280, height: 832 };
    const p = frameToGlobal(g, 700, 120);
    expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-6f1d2a', countdown_s: 10 }), { gx: p.x, gy: p.y });
  });

  it('drives the widget from overlay calls', async () => {
    await call('POST', '/observe', { body: {} });
    expect(json(await call('POST', '/overlay', { body: { op: 'state', state: 'working', label: 'Clicking Reply…' } }))).toEqual({ ok: true });
    await call('POST', '/overlay', { body: { op: 'preview', x: 700, y: 120, frame_seq: 42, label: 'Reply' } });
    await call('POST', '/overlay', { body: { op: 'answer', text: 'Done — sent to Ana.' } });
    expect(deps.overlay).toHaveBeenCalledWith({ op: 'state', state: 'working', label: 'Clicking Reply…' });
    expect(deps.overlay).toHaveBeenCalledWith(expect.objectContaining({ op: 'preview', label: 'Reply' }));
    expect(deps.overlay).toHaveBeenCalledWith({ op: 'answer', text: 'Done — sent to Ana.' });
    expect((await call('POST', '/overlay', { body: { op: 'dance' } })).status).toBe(400);
  });

  it('stops the helper and the widget\'s turn', async () => {
    expect(json(await call('POST', '/stop', { body: {} }))).toEqual({ ok: true });
    expect(deps.helperRequest).toHaveBeenCalledWith('stop', {}, 5000);
    expect(deps.stopped).toHaveBeenCalled();
  });

  it.each([['GET', '/observe'], ['POST', '/eval'], ['DELETE', '/stop']])('answers 404 to %s %s', async (method, route) => {
    const reply = await call(method, route);
    expect(reply.status).toBe(404);
    expect(json(reply)).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('gives a batch time for its waits', () => {
    expect(actTimeoutMs([{ op: 'wait', ms: 10_000 }, { op: 'wait', ms: 5000 }])).toBe(75_000);
  });
});
