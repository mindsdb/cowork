import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** The store root the running server serves (one per Cowork account and organization). */
const store = vi.hoisted(() => ({ root: '/home/.cowork' as string | null }));
vi.mock('./server-process', () => ({ getServerPort: () => 4000, activeStoreRoot: () => store.root }));
vi.mock('./server-auth', () => ({ authHeader: () => ({ Authorization: 'Bearer bearer' }) }));

/** The OS keychain's access-mode entries per store root, keyed `${engine}:${name}`,
 *  and the roots whose migration marker is set. `modes` and `migrated` read
 *  the running store's. */
const keychain = vi.hoisted(() => {
  const byRoot = new Map<string, Map<string, string>>();
  const migratedRoots = new Set<string>();
  const of = (root: string) => {
    if (!byRoot.has(root)) byRoot.set(root, new Map());
    return byRoot.get(root)!;
  };
  return {
    byRoot,
    migratedRoots,
    of,
    failWrites: false,
    get modes() { return of(store.root!); },
    get migrated() { return migratedRoots.has(store.root!); },
    set migrated(value: boolean) { if (value) migratedRoots.add(store.root!); else migratedRoots.delete(store.root!); },
  };
});
vi.mock('./keychain-service', () => ({
  getMcpAccessMode: async (root: string, engine: string, name: string) => keychain.of(root).get(`${engine}:${name}`) ?? null,
  setMcpAccessMode: async (root: string, engine: string, name: string, mode: string) => {
    if (keychain.failWrites) throw new Error('keychain locked');
    keychain.of(root).set(`${engine}:${name}`, mode);
  },
  deleteMcpAccessMode: async (root: string, engine: string, name: string) => { keychain.of(root).delete(`${engine}:${name}`); },
  isMcpAccessModeUnread: async () => false,
  undoMcpAccessMode: async () => { throw new Error('only for a mode this run could not read'); },
  isMcpAccessModeMigrated: async (root: string) => keychain.migratedRoots.has(root),
  markMcpAccessModeMigrated: async (root: string) => { keychain.migratedRoots.add(root); },
}));

/** The refresh path: a loop exists and a forced refresh yields a new token. */
const refresh = vi.hoisted(() => ({
  token: { access_token: 'at-fresh', expires_at: '2030-01-01T00:00:00.000Z' } as { access_token: string; expires_at: string } | null,
  /** Runs while the refresh is in flight, between the sync's keychain read and its PUT. */
  during: null as (() => Promise<unknown>) | null,
}));
vi.mock('./token-refresh', () => ({
  hasRefreshLoop: () => true,
  startRefreshLoop: vi.fn(),
  refreshAccessTokenNow: async () => {
    if (refresh.during) await refresh.during();
    return refresh.token;
  },
}));

import {
  forgetAccessMode,
  handOverAfterConnect,
  setConnectionAccessMode,
  syncAppHeldMcpConnections,
} from './mcp-app-held';
import { APP_SECRET_HEADER, clearAppSecret, newAppSecret, setServerTrust } from './app-secret';

type Recorded = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
  /** The keychain as it stood when the request went out. */
  keychainAtSend: Record<string, string>;
};

/** A local server with the given saved connections. Records every request. */
function fakeServer(connections: Array<{ engine: string; name: string; method: string; fields?: Record<string, string> }>, opts: { accessModeStatus?: number; putFailures?: Record<string, number>; listFailures?: number } = {}) {
  const requests: Recorded[] = [];
  const putFailures = { ...opts.putFailures };
  let listFailures = opts.listFailures ?? 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    const p = pathname.replace('/api/v1/connectors', '');
    const method = init?.method ?? 'GET';
    requests.push({
      method,
      path: p,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(init.body as string) : null,
      keychainAtSend: Object.fromEntries(keychain.modes),
    });
    if (method === 'GET' && p === '/connections/') {
      if (listFailures > 0) {
        listFailures--;
        return new Response('{}', { status: 503 });
      }
      return new Response(JSON.stringify(connections.map(({ engine, name }) => ({ engine, name }))), { status: 200 });
    }
    const detail = connections.find((c) => p === `/connections/${c.engine}/${c.name}`);
    if (method === 'GET' && detail) {
      return new Response(JSON.stringify({ method: detail.method, fields: { account_email: 'me@example.com', ...detail.fields } }), { status: 200 });
    }
    if (method === 'PUT' && p.endsWith('/app-held')) {
      const key = p.replace('/connections/', '').replace('/app-held', '');
      if ((putFailures[key] ?? 0) > 0) {
        putFailures[key]--;
        return new Response('{}', { status: 503 });
      }
      return new Response('{"ok":true,"stripped":true}', { status: 200 });
    }
    if (method === 'PATCH' && p.endsWith('/access-mode')) {
      const status = opts.accessModeStatus ?? 200;
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { detail: 'app_secret_required' }), { status });
    }
    return new Response('{}', { status: 404 });
  }));
  return requests;
}

function protectedMode(): string {
  const secret = newAppSecret();
  setServerTrust('protected');
  return secret;
}

beforeEach(() => {
  store.root = '/home/.cowork';
  keychain.byRoot.clear();
  keychain.migratedRoots.clear();
  keychain.failWrites = false;
  refresh.token = { access_token: 'at-fresh', expires_at: '2030-01-01T00:00:00.000Z' };
  refresh.during = null;
});

afterEach(() => {
  clearAppSecret();
  vi.unstubAllGlobals();
});

describe('hand-over on server start', () => {
  it('takes the mode from the keychain over the vault file, with the secret and a fresh token', async () => {
    const secret = protectedMode();
    keychain.modes.set('hubspot:acme', 'write');
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'read' } }]);

    await syncAppHeldMcpConnections();

    const puts = requests.filter((r) => r.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].path).toBe('/connections/hubspot/acme/app-held');
    expect(puts[0].headers[APP_SECRET_HEADER]).toBe(secret);
    expect(puts[0].body).toEqual({ access_token: 'at-fresh', expires_at: '2030-01-01T00:00:00.000Z', access_mode: 'write' });
  });

  it('gives a custom MCP connection no generic token, mode or loop, even with an account email in its file', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'custom_mcp', name: `cm-${'0'.repeat(32)}`, method: 'mcp', fields: { account_email: 'me@example.com' } }]);

    await syncAppHeldMcpConnections();

    expect(requests.filter((r) => r.path.startsWith('/connections/custom_mcp'))).toEqual([]);
    expect(keychain.modes.size).toBe(0);
  });

  it('migrates the vault file\'s mode into the keychain before the PUT that strips it', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } }]);

    await syncAppHeldMcpConnections();

    const put = requests.find((r) => r.method === 'PUT')!;
    expect(put.body?.access_mode).toBe('write');
    expect(put.keychainAtSend).toEqual({ 'hubspot:acme': 'write' });
  });

  it('defaults to read, in the keychain too, when neither holds a mode', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'notion', name: 'ws', method: 'mcp', fields: { _access_mode: 'admin' } }]);

    await syncAppHeldMcpConnections();

    expect(requests.find((r) => r.method === 'PUT')!.body?.access_mode).toBe('read');
    expect(keychain.modes.get('notion:ws')).toBe('read');
  });

  it('withholds the mode when the keychain write fails, so the server keeps the file copy', async () => {
    protectedMode();
    keychain.failWrites = true;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } }]);

    await syncAppHeldMcpConnections();

    const put = requests.find((r) => r.method === 'PUT')!;
    expect(put.body).toEqual({ access_token: 'at-fresh', expires_at: '2030-01-01T00:00:00.000Z' });
  });

  it('still hands over the mode when no fresh token could be had', async () => {
    protectedMode();
    refresh.token = null;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await syncAppHeldMcpConnections();

    expect(requests.find((r) => r.method === 'PUT')!.body).toEqual({ access_mode: 'read' });
  });

  it('leaves non-MCP connections alone', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'google_drive', name: 'drive', method: 'browser_oauth_builtin' }]);

    await syncAppHeldMcpConnections();

    expect(requests.filter((r) => r.method !== 'GET')).toEqual([]);
    expect(keychain.modes.size).toBe(0);
  });

  it('makes no request at all to a server that did not prove the secret', async () => {
    newAppSecret();
    setServerTrust('untrusted');
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await syncAppHeldMcpConnections();
    await handOverAfterConnect('hubspot', 'acme', 'at-1', '2030-01-01T00:00:00.000Z');

    expect(requests).toEqual([]);
  });
});

describe('one-time migration of the vault file\'s mode', () => {
  it('sets the marker once every MCP connection\'s mode is in the keychain', async () => {
    protectedMode();
    fakeServer([
      { engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } },
      { engine: 'notion', name: 'ws', method: 'mcp' },
    ]);

    await syncAppHeldMcpConnections();

    expect(keychain.migrated).toBe(true);
    expect(Object.fromEntries(keychain.modes)).toEqual({ 'hubspot:acme': 'write', 'notion:ws': 'read' });
  });

  it('leaves the marker unset when a mode could not be written', async () => {
    protectedMode();
    keychain.failWrites = true;
    fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } }]);

    await syncAppHeldMcpConnections();

    expect(keychain.migrated).toBe(false);
  });

  it('never reads the file\'s mode after the marker is set', async () => {
    protectedMode();
    keychain.migrated = true;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } }]);

    await syncAppHeldMcpConnections();

    expect(requests.find((r) => r.method === 'PUT')!.body?.access_mode).toBe('read');
    expect(keychain.modes.get('hubspot:acme')).toBe('read');
  });
});

describe('access modes per store', () => {
  const ROOT_A = '/home/.cowork';
  const ROOT_B = '/home/.cowork/accounts/b';

  it('keeps separate modes for the same connection name in two stores', async () => {
    protectedMode();
    fakeServer([]);
    store.root = ROOT_A;
    await setConnectionAccessMode('notion', 'ws', 'write');
    store.root = ROOT_B;
    const requests = fakeServer([{ engine: 'notion', name: 'ws', method: 'mcp' }]);

    await handOverAfterConnect('notion', 'ws', 'at-1', '2030-01-01T00:00:00.000Z');

    expect(requests[0].body?.access_mode).toBe('read');
    expect(keychain.of(ROOT_A).get('notion:ws')).toBe('write');
    expect(keychain.of(ROOT_B).get('notion:ws')).toBe('read');
  });

  it('forgets only the running store\'s mode on disconnect', async () => {
    keychain.of(ROOT_A).set('notion:ws', 'write');
    keychain.of(ROOT_B).set('notion:ws', 'write');
    store.root = ROOT_B;

    await forgetAccessMode('notion', 'ws');

    expect(keychain.of(ROOT_B).has('notion:ws')).toBe(false);
    expect(keychain.of(ROOT_A).get('notion:ws')).toBe('write');
  });

  it('migrates a store\'s file mode even when another store\'s marker is set', async () => {
    protectedMode();
    keychain.migratedRoots.add(ROOT_A);
    store.root = ROOT_B;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp', fields: { _access_mode: 'write' } }]);

    await syncAppHeldMcpConnections();

    expect(requests.find((r) => r.method === 'PUT')!.body?.access_mode).toBe('write');
    expect(keychain.of(ROOT_B).get('hubspot:acme')).toBe('write');
    expect([...keychain.migratedRoots].sort()).toEqual([ROOT_A, ROOT_B].sort());
  });

  it('hands nothing over, and changes no mode, with no server running', async () => {
    protectedMode();
    store.root = null;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await syncAppHeldMcpConnections();
    const result = await setConnectionAccessMode('hubspot', 'acme', 'write');

    expect(result.ok).toBe(false);
    expect(requests).toEqual([]);
    expect(keychain.byRoot.size).toBe(0);
  });
});

describe('a mode change during the start-up hand-over', () => {
  it('leaves the server with the new mode, not the one the sync read first', async () => {
    protectedMode();
    keychain.modes.set('hubspot:acme', 'write');
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);
    refresh.during = () => setConnectionAccessMode('hubspot', 'acme', 'read');

    await syncAppHeldMcpConnections();

    const modesSent = requests
      .filter((r) => r.method === 'PUT' || r.method === 'PATCH')
      .filter((r) => r.body && 'access_mode' in r.body)
      .map((r) => r.body!.access_mode);
    expect(modesSent.at(-1)).toBe('read');
    // The token still reaches the server.
    expect(requests.find((r) => r.method === 'PUT')!.body?.access_token).toBe('at-fresh');
  });
});

describe('start-up hand-over retries', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const putsFor = (requests: Recorded[], key: string) =>
    requests.filter((r) => r.method === 'PUT' && r.path === `/connections/${key}/app-held`);

  it('retries a failed PUT with backoff without holding up other connections', async () => {
    protectedMode();
    const requests = fakeServer(
      [{ engine: 'hubspot', name: 'acme', method: 'mcp' }, { engine: 'notion', name: 'ws', method: 'mcp' }],
      { putFailures: { 'hubspot/acme': 3 } },
    );

    await syncAppHeldMcpConnections();
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(1);
    expect(putsFor(requests, 'notion/ws')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(4);
    // The fourth attempt succeeded: no more.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(4);
    expect(putsFor(requests, 'notion/ws')).toHaveLength(1);
  });

  it('retries a failed refresh, then hands the token over', async () => {
    protectedMode();
    refresh.token = null;
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await syncAppHeldMcpConnections();
    expect(putsFor(requests, 'hubspot/acme').map((r) => r.body)).toEqual([{ access_mode: 'read' }]);

    refresh.token = { access_token: 'at-late', expires_at: '2030-01-01T00:00:00.000Z' };
    await vi.advanceTimersByTimeAsync(5_000);

    expect(putsFor(requests, 'hubspot/acme').at(-1)!.body).toEqual({ access_token: 'at-late', expires_at: '2030-01-01T00:00:00.000Z', access_mode: 'read' });
  });

  it('keeps retrying every five minutes after the first three', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }], { putFailures: { 'hubspot/acme': 100 } });

    await syncAppHeldMcpConnections();
    await vi.advanceTimersByTimeAsync(80_000);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(5);
  });

  it('retries the connection list with backoff', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }], { listFailures: 2 });
    const lists = () => requests.filter((r) => r.path === '/connections/').length;

    await syncAppHeldMcpConnections();
    expect(lists()).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lists()).toBe(2);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(lists()).toBe(3);
    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(lists()).toBe(3);
  });

  it('stops retrying the connection list once the server run changes', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }], { listFailures: 100 });

    await syncAppHeldMcpConnections();
    newAppSecret();
    setServerTrust('protected');
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(requests.filter((r) => r.path === '/connections/')).toHaveLength(1);
  });

  it('stops retrying once the server run changes', async () => {
    protectedMode();
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }], { putFailures: { 'hubspot/acme': 100 } });

    await syncAppHeldMcpConnections();
    newAppSecret();
    setServerTrust('protected');
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(1);
  });

  it('stops retrying once the connection is gone', async () => {
    protectedMode();
    const connections = [{ engine: 'hubspot', name: 'acme', method: 'mcp' }];
    const requests = fakeServer(connections, { putFailures: { 'hubspot/acme': 100 } });

    await syncAppHeldMcpConnections();
    connections.length = 0;
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(putsFor(requests, 'hubspot/acme')).toHaveLength(1);
  });
});

describe('hand-over after connect', () => {
  it('sends the new token with the mode a reconnect already had', async () => {
    const secret = protectedMode();
    keychain.modes.set('hubspot:acme', 'write');
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await handOverAfterConnect('hubspot', 'acme', 'at-1', '2030-01-01T00:00:00.000Z');

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'PUT',
      path: '/connections/hubspot/acme/app-held',
      body: { access_token: 'at-1', expires_at: '2030-01-01T00:00:00.000Z', access_mode: 'write' },
    });
    expect(requests[0].headers[APP_SECRET_HEADER]).toBe(secret);
  });

  it('starts a connection at read once a disconnect has forgotten its old mode', async () => {
    protectedMode();
    keychain.modes.set('hubspot:acme', 'write');
    const requests = fakeServer([{ engine: 'hubspot', name: 'acme', method: 'mcp' }]);

    await forgetAccessMode('hubspot', 'acme');
    expect(keychain.modes.has('hubspot:acme')).toBe(false);
    await handOverAfterConnect('hubspot', 'acme', 'at-1', '2030-01-01T00:00:00.000Z');

    expect(requests[0].body?.access_mode).toBe('read');
  });
});

describe('access-mode change from the desktop UI', () => {
  it('writes the keychain, then PATCHes with the secret, and returns no secret', async () => {
    const secret = protectedMode();
    const requests = fakeServer([]);

    const result = await setConnectionAccessMode('hubspot', 'acme', 'write');

    expect(result).toEqual({ ok: true, access_mode: 'write' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'PATCH', path: '/connections/hubspot/acme/access-mode', body: { access_mode: 'write' } });
    expect(requests[0].headers[APP_SECRET_HEADER]).toBe(secret);
    expect(requests[0].keychainAtSend).toEqual({ 'hubspot:acme': 'write' });
  });

  it('refuses a custom MCP connection before writing the keychain or calling the server', async () => {
    protectedMode();
    const requests = fakeServer([]);

    const result = await setConnectionAccessMode('custom_mcp', `cm-${'0'.repeat(32)}`, 'write');

    expect(result).toMatchObject({ ok: false });
    expect(requests).toEqual([]);
    expect(keychain.modes.size).toBe(0);
  });

  it('puts the keychain back when the server refuses the change', async () => {
    const secret = protectedMode();
    keychain.modes.set('hubspot:acme', 'read');
    fakeServer([], { accessModeStatus: 403 });

    const result = await setConnectionAccessMode('hubspot', 'acme', 'write');

    expect(result).toEqual({ ok: false, status: 403, reason: 'app_secret_required' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(keychain.modes.get('hubspot:acme')).toBe('read');
  });

  it('sends no secret to a server that did not prove it, but still records the mode in the keychain', async () => {
    newAppSecret();
    setServerTrust('untrusted');
    const requests = fakeServer([]);

    expect((await setConnectionAccessMode('hubspot', 'acme', 'none')).ok).toBe(true);

    expect(Object.keys(requests[0].headers)).not.toContain(APP_SECRET_HEADER);
    expect(keychain.modes.get('hubspot:acme')).toBe('none');
  });
});

describe('the renderer never gets the app secret', () => {
  const REPO = path.resolve(__dirname, '../..');

  function filesUnder(dir: string): string[] {
    return readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
      const relative = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(relative);
      return /\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [relative] : [];
    });
  }

  it('is not reachable from the preload bridge, the renderer request hook, or renderer code', () => {
    const exposed = ['src/main/preload.ts', 'src/main/server-token-listener.ts', ...filesUnder('src/renderer')];
    const leaks = exposed.filter((file) => {
      const text = readFileSync(path.join(REPO, file), 'utf-8');
      return text.includes('app-secret') || text.includes(APP_SECRET_HEADER);
    });
    expect(leaks).toEqual([]);
  });
});
