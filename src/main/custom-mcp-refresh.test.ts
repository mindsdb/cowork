import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { GuardedFetch } from './guarded-fetch';

const run = vi.hoisted(() => ({ root: '/home/user/.cowork' as string | null, generation: 'run-1', customMcp: true }));
vi.mock('./server-process', () => ({ getServerPort: () => 4000, activeStoreRoot: () => run.root }));
vi.mock('./server-auth', () => ({ authHeader: () => ({ Authorization: 'Bearer bearer' }) }));
vi.mock('./app-secret', () => ({
  isCustomMcpAvailable: () => run.customMcp,
  appSecretGeneration: () => run.generation,
  appSecretHeader: () => ({ 'X-Cowork-App-Secret': 'secret' }),
}));
/** What main sends the window: the refresh-error warnings. */
const sent = vi.hoisted(() => [] as Array<{ channel: string; payload: unknown }>);
vi.mock('electron', () => ({
  session: { defaultSession: { resolveProxy: async () => 'DIRECT' } },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }] },
}));
vi.mock('./cowork-home', () => ({ buildKind: () => 'dev' }));
vi.mock('./keychain-fallback', () => ({ getFallbackPassword: vi.fn(), setFallbackPassword: vi.fn(), deleteFallbackPassword: vi.fn() }));

const keychain = vi.hoisted(() => ({ entries: new Map<string, string>() }));
vi.mock('keytar', () => ({
  default: {
    getPassword: async (_svc: string, account: string) => keychain.entries.get(account) ?? null,
    setPassword: async (_svc: string, account: string, password: string) => { keychain.entries.set(account, password); },
    deletePassword: async (_svc: string, account: string) => keychain.entries.delete(account),
    findCredentials: async () => [...keychain.entries].map(([account, password]) => ({ account, password })),
  },
}));

import {
  checkCustomMcpRefreshesAfterResume, hasRefreshLoop, startRefreshLoop, stopAllCustomRefreshLoops, stopRefreshLoop, withConnectionLock,
} from './custom-mcp-refresh';
import { listConnectionIds, readPart, writePart } from './custom-mcp-keychain';

const ROOT = '/home/user/.cowork';
const ID = `cm-${'a'.repeat(32)}`;
const AUTH = 'https://auth.example.com';
const SETTINGS = {
  serverUrl: 'https://mcp.example.com/mcp',
  label: 'Tracker',
  resource: 'https://mcp.example.com/mcp',
  authorizationServer: { issuer: AUTH, authorizationEndpoint: `${AUTH}/authorize`, tokenEndpoint: `${AUTH}/token` },
  clientId: 'client-1',
  authMethod: 'none',
};
const HOUR = 60 * 60_000;

const server = vi.hoisted(() => ({ puts: [] as Array<Record<string, unknown>>, putStatus: 200, putDetail: null as unknown }));
async function serverFetch(_input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  if (server.putStatus !== 200) return new Response(JSON.stringify({ detail: server.putDetail }), { status: server.putStatus });
  server.puts.push(JSON.parse(String(init.body)));
  return new Response('{}', { status: 200 });
}

const login = vi.hoisted(() => ({ calls: 0, status: 200, body: {} as Record<string, unknown>, fail: false }));
const fetchFn: GuardedFetch = async () => {
  login.calls += 1;
  if (login.fail) throw new TypeError('network down');
  return new Response(JSON.stringify(login.body), { status: login.status });
};

async function seed() {
  await writePart(ROOT, ID, 'settings', JSON.stringify(SETTINGS));
  await writePart(ROOT, ID, 'tools', '["search"]');
  await writePart(ROOT, ID, 'refresh', 'RT-1');
}

beforeEach(async () => {
  sent.length = 0;
  vi.useFakeTimers();
  run.root = ROOT;
  run.generation = 'run-1';
  run.customMcp = true;
  keychain.entries.clear();
  server.puts = [];
  server.putStatus = 200;
  server.putDetail = null;
  login.calls = 0;
  login.status = 200;
  login.body = { access_token: 'AT-2', refresh_token: 'RT-2', token_type: 'Bearer', expires_in: 3600 };
  login.fail = false;
  vi.stubGlobal('fetch', vi.fn(serverFetch));
  await seed();
});

afterEach(() => {
  stopAllCustomRefreshLoops();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('custom MCP refresh loops', () => {
  it('refreshes five minutes before expiry, hands the new token over and keeps the rotated refresh token', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);

    await vi.advanceTimersByTimeAsync(HOUR - 5 * 60_000 - 1_000);
    expect(login.calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(login.calls).toBe(1);
    expect(server.puts).toEqual([expect.objectContaining({ access_token: 'AT-2' })]);
    expect(await readPart(ROOT, ID, 'refresh')).toBe('RT-2');
    expect(hasRefreshLoop(ROOT, ID)).toBe(true);
  });

  it('keeps refreshing on the new lifetime', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(1);

    await vi.advanceTimersByTimeAsync(HOUR - 5 * 60_000);
    expect(login.calls).toBe(2);
  });

  it.each([
    ['the account switched', () => { run.root = '/home/user/.cowork/orgs/acme'; }],
    ['the server restarted', () => { run.generation = 'run-2'; }],
    ['the server no longer reports custom MCP', () => { run.customMcp = false; }],
  ])('stops before calling the login server once %s', async (_label, change) => {
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    change();

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(login.calls).toBe(0);
    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
  });

  it('stops and removes the keychain entries when the server says the connection is missing', async () => {
    server.putStatus = 404;
    server.putDetail = { error: 'custom_connection_missing' };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
    expect(await listConnectionIds(ROOT)).toEqual([]);
  });

  it('keeps the keychain entries and tries again on a bare 404', async () => {
    server.putStatus = 404;
    server.putDetail = 'Not Found';
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await listConnectionIds(ROOT)).toEqual([ID]);
    server.putStatus = 200;
    await vi.advanceTimersByTimeAsync(60_000);

    expect(login.calls).toBe(2);
    expect(server.puts).toHaveLength(1);
  });

  it('stops for good when the login server refuses the refresh', async () => {
    login.status = 400;
    login.body = { error: 'invalid_grant' };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(login.calls).toBe(1);
    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
    expect(await readPart(ROOT, ID, 'refresh')).toBe('RT-1');
    expect(sent).toEqual([{ channel: 'oauth:refresh-error', payload: { engine: 'Tracker', name: ID, accountEmail: '', permanent: true } }]);
  });

  it('stops for good when GitHub refuses the refresh with 200, keeping no token from that answer', async () => {
    login.status = 200;
    login.body = { error: 'bad_refresh_token', access_token: 'AT-NEW', refresh_token: 'RT-NEW', token_type: 'Bearer', expires_in: 3600 };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(login.calls).toBe(1);
    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
    expect(await readPart(ROOT, ID, 'refresh')).toBe('RT-1');
    expect(server.puts).toEqual([]);
    expect(sent).toEqual([{ channel: 'oauth:refresh-error', payload: { engine: 'Tracker', name: ID, accountEmail: '', permanent: true } }]);
  });

  it.each([
    ['a 503', 503, { error: 'temporarily_unavailable' }],
    ['a 429', 429, {}],
    ['a 500', 500, {}],
    ['a 400 that is not a refused grant', 400, { error: 'invalid_request' }],
  ])('keeps refreshing after %s from the login server, with no warning', async (_label, status, body) => {
    login.status = status;
    login.body = body;
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(1);
    login.status = 200;
    login.body = { access_token: 'AT-3', token_type: 'Bearer', expires_in: 3600 };

    await vi.advanceTimersByTimeAsync(60_000);

    expect(login.calls).toBe(2);
    expect(server.puts).toEqual([expect.objectContaining({ access_token: 'AT-3' })]);
    expect(sent).toEqual([]);
  });

  it('tries again after a minute when the login server cannot be reached', async () => {
    login.fail = true;
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(1);
    login.fail = false;

    await vi.advanceTimersByTimeAsync(60_000);

    expect(login.calls).toBe(2);
    expect(server.puts).toHaveLength(1);
  });

  it('sends nothing when the loop is stopped while its refresh is in flight', async () => {
    const inFlight: GuardedFetch = async (input, init) => {
      stopRefreshLoop(ROOT, ID);
      return fetchFn(input, init);
    };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, inFlight);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(login.calls).toBe(1);
    expect(server.puts).toEqual([]);
  });

  it('waits at most a day for a token that lives longer than a timer can wait', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + 30 * 24 * HOUR, fetchFn);

    await vi.advanceTimersByTimeAsync(23 * HOUR);
    expect(login.calls).toBe(0);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(login.calls).toBe(1);
  });

  it('lets a stop wait for the refresh in flight, so its rotated token is saved first', async () => {
    let release = () => {};
    const gated: GuardedFetch = async (input, init) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return fetchFn(input, init);
    };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, gated);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    stopRefreshLoop(ROOT, ID);
    let settled = false;
    const stopping = withConnectionLock(ROOT, ID, async () => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    release();
    await stopping;

    expect(await readPart(ROOT, ID, 'refresh')).toBe('RT-2');
    expect(server.puts).toEqual([]);
  });

  it('never lets a loop stopped mid-refresh end the loop that replaced it', async () => {
    let releasePut = () => {};
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      if (server.puts.length === 0 && init.method === 'PUT') await new Promise<void>((resolve) => { releasePut = resolve; });
      return serverFetch(input, init);
    }));
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    // As reconnect does: a new loop while the old one's hand-over is in flight.
    stopRefreshLoop(ROOT, ID);
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    releasePut();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(hasRefreshLoop(ROOT, ID)).toBe(true);
    expect(login.calls).toBe(3);
  });

  it('stops every loop as the app quits', async () => {
    const other = `cm-${'b'.repeat(32)}`;
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    startRefreshLoop('/home/user/.cowork|org', other, Date.now() + 10 * 60_000, fetchFn);

    stopAllCustomRefreshLoops();
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
    expect(hasRefreshLoop('/home/user/.cowork|org', other)).toBe(false);
    expect(login.calls).toBe(0);
  });

  it('ends the old loop when a new one starts for the same connection, as after a reconnect', async () => {
    let oldCalls = 0;
    const oldGrant: GuardedFetch = async (input, init) => {
      oldCalls += 1;
      return fetchFn(input, init);
    };
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, oldGrant);
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(6 * HOUR);

    expect(oldCalls).toBe(0);
    expect(login.calls).toBeGreaterThan(1);
  });

  it('runs no refresh after the loop is stopped', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    stopRefreshLoop(ROOT, ID);

    await vi.advanceTimersByTimeAsync(HOUR);

    expect(login.calls).toBe(0);
  });

  it('stops when the connection has no refresh token', async () => {
    keychain.entries.clear();
    await writePart(ROOT, ID, 'settings', JSON.stringify(SETTINGS));
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(login.calls).toBe(0);
    expect(hasRefreshLoop(ROOT, ID)).toBe(false);
  });
});

/** The computer sleeps: the wall clock moves on and no timer runs. */
function sleepFor(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** A refresh whose login request hangs until the test ends it with a network failure. */
function cutOffFirstRequest(): { fetch: GuardedFetch; fail: () => void } {
  let fail = () => {};
  let first = true;
  return {
    fetch: async (input, init) => {
      if (first) {
        first = false;
        login.calls += 1;
        await new Promise<void>((_resolve, reject) => { fail = () => reject(new TypeError('network down')); });
      }
      return fetchFn(input, init);
    },
    fail: () => fail(),
  };
}

describe('custom MCP refresh loops across a sleep', () => {
  it('refreshes a token with no lifetime every half hour, not at every tick', async () => {
    login.body = { access_token: 'AT-2', refresh_token: 'RT-2', token_type: 'Bearer' };
    startRefreshLoop(ROOT, ID, undefined, fetchFn);

    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(login.calls).toBe(4);
  });

  it('refreshes a token that lives a year once a day, not at every tick', async () => {
    login.body = { access_token: 'AT-2', refresh_token: 'RT-2', token_type: 'Bearer', expires_in: 365 * 24 * 3600 };
    startRefreshLoop(ROOT, ID, Date.now() + 365 * 24 * HOUR, fetchFn);

    await vi.advanceTimersByTimeAsync(3 * 24 * HOUR);

    expect(login.calls).toBe(3);
  });

  it('starts the wait after a failure from a minute again once a refresh has succeeded', async () => {
    login.fail = true;
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(login.calls).toBe(2);
    login.fail = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(3);
    login.fail = true;
    await vi.advanceTimersByTimeAsync(55 * 60_000);
    expect(login.calls).toBe(4);
    login.fail = false;

    await vi.advanceTimersByTimeAsync(60_000);

    expect(login.calls).toBe(5);
  });

  it('refreshes at wake a token that ran out during the sleep, and hands the new one over', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    sleepFor(2 * HOUR);
    expect(login.calls).toBe(0);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(0);

    expect(login.calls).toBe(1);
    expect(server.puts).toEqual([expect.objectContaining({ access_token: 'AT-2' })]);
  });

  it('refreshes a token with time left after the sleep when it falls due, not when its paused wait ends', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    sleepFor(30 * 60_000);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1_000);
    expect(login.calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(login.calls).toBe(1);
  });

  it('refreshes within one tick after a sleep the app was not told about', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    sleepFor(2 * HOUR);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(login.calls).toBe(1);
  });

  it('runs a refresh that waits on the lock at wake once, and keeps one refresh per lifetime after', async () => {
    let releaseLock = () => {};
    void withConnectionLock(ROOT, ID, () => new Promise<void>((resolve) => { releaseLock = resolve; }));
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    sleepFor(HOUR);

    checkCustomMcpRefreshesAfterResume();
    releaseLock();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(login.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(login.calls).toBe(3);
  });

  it.each([
    ['3 s', 3_000, 10_000],
    ['15 s', 15_000, 30_000],
  ])('tries a refresh cut off by the sleep again at the next check after wake when it fails %s after', async (_label, failAt, retryAt) => {
    const cut = cutOffFirstRequest();
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, cut.fetch);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(login.calls).toBe(1);
    sleepFor(8 * HOUR);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(failAt);
    cut.fail();
    await vi.advanceTimersByTimeAsync(retryAt - failAt - 1);
    expect(login.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(login.calls).toBe(2);
    expect(server.puts).toEqual([expect.objectContaining({ access_token: 'AT-2' })]);
  });

  it('waits the usual minute after a failure that ends once the checks after wake are over', async () => {
    const cut = cutOffFirstRequest();
    startRefreshLoop(ROOT, ID, Date.now() + 10 * 60_000, cut.fetch);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    sleepFor(8 * HOUR);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(40_000);
    cut.fail();
    await vi.advanceTimersByTimeAsync(60_000 - 1);
    expect(login.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(login.calls).toBe(2);
  });

  it('refreshes at wake a token with no lifetime once its usual half hour has passed in the sleep', async () => {
    startRefreshLoop(ROOT, ID, undefined, fetchFn);
    sleepFor(40 * 60_000);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(0);

    expect(login.calls).toBe(1);
  });

  it('calls no login server for a loop stopped while its wake refresh waits on the lock', async () => {
    let releaseLock = () => {};
    void withConnectionLock(ROOT, ID, () => new Promise<void>((resolve) => { releaseLock = resolve; }));
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    sleepFor(2 * HOUR);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(0);
    stopRefreshLoop(ROOT, ID);
    releaseLock();
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(login.calls).toBe(0);
  });

  it('refreshes at wake only the connection that is due, and the other when it falls due', async () => {
    const other = `cm-${'c'.repeat(32)}`;
    await writePart(ROOT, other, 'settings', JSON.stringify(SETTINGS));
    await writePart(ROOT, other, 'refresh', 'RT-9');
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    startRefreshLoop(ROOT, other, Date.now() + 100 * 60_000, fetchFn);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    sleepFor(70 * 60_000);

    checkCustomMcpRefreshesAfterResume();
    await vi.advanceTimersByTimeAsync(0);
    expect(login.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);

    expect(login.calls).toBe(2);
    expect(await readPart(ROOT, other, 'refresh')).toBe('RT-2');
  });

  it('leaves no timer running once the last loop stops', async () => {
    startRefreshLoop(ROOT, ID, Date.now() + HOUR, fetchFn);
    checkCustomMcpRefreshesAfterResume();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    stopAllCustomRefreshLoops();

    expect(vi.getTimerCount()).toBe(0);
  });
});
