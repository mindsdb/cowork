import { describe, it, expect, vi } from 'vitest';

// minds-auth transitively imports server-process, which statically imports
// `electron`. In the node test env `electron` resolves to a path string, so
// stub it before importing the module under test.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test', isPackaged: false },
  shell: { openExternal: vi.fn() },
  BrowserWindow: class {},
}));

// Renewal flow tests drive the real minds-auth code over a routed fetch
// mock; these module mocks isolate it from disk/keychain/subprocess.
vi.mock('./token-store', () => ({
  saveTokens: vi.fn(),
  getRefreshToken: vi.fn(),
  clearTokens: vi.fn(),
  getTokenStoreVersion: vi.fn(() => 0),
  getAccessToken: vi.fn(),
  isAccessTokenExpired: vi.fn(() => false),
}));
vi.mock('./server-process', () => ({
  stopServer: vi.fn(),
  startServer: vi.fn(),
  isServerRunning: vi.fn(() => true),
  isServerStarting: vi.fn(() => false),
  getServerPort: vi.fn(() => 8765),
}));
vi.mock('./installer', () => ({
  checkInstallStatus: vi.fn(async () => ({ antonInstalled: false })),
}));
vi.mock('./installation-id', () => ({
  getInstallationId: vi.fn(() => 'deadbeef00000000'),
}));
// Partial mock: only the three path functions are pinned to the test dir.
// Everything else (buildKind, readEnvFile, …) comes from the real module —
// a full-replacement factory breaks at file load whenever cowork-home gains
// an export that a transitive import reads at module scope (minds-urls
// calls buildKind() at load time).
vi.mock('./cowork-home', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cowork-home')>()),
  coworkHome: () => '/tmp/minds-auth-lifecycle-test',
  coworkEnvPath: () => '/tmp/minds-auth-lifecycle-test/.env',
  coworkStatePath: () => '/tmp/minds-auth-lifecycle-test/state.json',
}));
// server-auth reads the owner token lazily from the cowork .env; pin a fixed
// header so tests can assert the localhost settings PUTs carry it themselves
// (main-process fetches never get the renderer's webRequest injection).
vi.mock('./server-auth', () => ({
  authHeader: () => ({ Authorization: 'Bearer owner-token' }),
}));


import * as fs from 'fs';
import { resolve } from 'path';
import { beforeEach, afterEach, type Mock } from 'vitest';
import { getAccessToken, getRefreshToken, isAccessTokenExpired } from './token-store';
import { isServerRunning, isServerStarting } from './server-process';

const TEST_HOME = '/tmp/minds-auth-lifecycle-test';
const TEST_ENV = `${TEST_HOME}/.env`;

// Minimal unsigned JWT — decodeJwtPayload only reads the payload segment.
const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const makeJwt = (payload: Record<string, unknown>) =>
  `${b64url({ alg: 'none' })}.${b64url(payload)}.sig`;

// Carries an active-org claim so ensureActiveOrg short-circuits without
// needing the org-switch endpoints.
const TOKEN_A = makeJwt({ sub: 'user-a', active_organization: { id: 'org-1', name: 'org1' } });
const TOKEN_B = makeJwt({ sub: 'user-b', active_organization: { id: 'org-2', name: 'org2' } });
// Same subject as TOKEN_A but a different org claim — simulates the store
// holding a post-org-switch token by the time a rollback needs to happen.
const TOKEN_A2 = makeJwt({ sub: 'user-a', active_organization: { id: 'org-2', name: 'org2' } });

const ENTITLED = {
  permissions: { agents: { use: true }, api_keys: { create: true } },
  allocations: { deploy_agents: 1 },
};

interface RoutedCall { method: string; url: string; body?: string; auth?: string }
type Route = {
  method: string;
  match: string;
  reply: (call: RoutedCall) => { status: number; body: unknown };
};

// URL-routed fetch stub. Unmatched requests get a 500 — the org-candidate
// listing helpers swallow failures, so the flow keeps to its happy path
// without stubbing every Keycloak endpoint.
function installRoutedFetch(routes: Route[]): RoutedCall[] {
  const calls: RoutedCall[] = [];
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const call: RoutedCall = {
      method: (init?.method || 'GET').toUpperCase(),
      url: String(input),
      body: typeof init?.body === 'string' ? init.body : undefined,
      // Every call site in minds-auth passes headers as a plain object,
      // not a Headers instance — safe to read the field directly.
      auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
    };
    calls.push(call);
    for (const r of routes) {
      if (r.method === call.method && call.url.includes(r.match)) {
        const { status, body } = r.reply(call);
        return { ok: status >= 200 && status < 300, status, json: async () => body };
      }
    }
    return { ok: false, status: 500, json: async () => ({}) };
  }) as unknown as typeof fetch;
  return calls;
}

const DEVICE_KEY_NAME = 'hub:anton:deadbeef00000000';
const REVOKE_PATH = '/protocol/openid-connect/revoke';
const LOGOUT_PATH = '/protocol/openid-connect/logout';

import {
  revokeDeviceKeyAndEndSession,
  endKeycloakSession,
  getRevokeToken,
  mindsAuthConnectOpts,
  KEYCLOAK_AUTH_URL,
  KEYCLOAK_REGISTRATION_URL,
  KEYCLOAK_TOKEN_URL,
  SIGNUP_CALLBACK_TIMEOUT_MS,
} from './minds-auth';
import { oauthConnect, cancelCurrentOAuth } from './oauth-service';
import { shell } from 'electron';

// ─── ENG-498: revoke this device's key on logout ─────────────────────
describe('revokeDeviceKeyAndEndSession', () => {
  beforeEach(() => {
    vi.stubEnv("LOG_LEVEL", "INFO");
    // Prove endKeycloakSession used the PASSED snapshot token rather than
    // a store read — these tests pass tokens explicitly and must not
    // depend on the token-store mocks at all.
    (getRefreshToken as Mock).mockReturnValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('deletes every exact-name duplicate, never legacy or other devices, then ends the session', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const calls = installRoutedFetch([
      {
        method: 'GET', match: '/api-keys/',
        reply: () => ({
          status: 200,
          body: [
            { name: DEVICE_KEY_NAME, prefix: 'pfx-1' },
            { name: DEVICE_KEY_NAME, prefix: 'pfx-2' },   // duplicate from a past renewal
            { name: 'hub:anton', prefix: 'pfx-legacy' },   // legacy fixed name — must survive
            { name: 'hub:anton:other', prefix: 'pfx-other' }, // another device — must survive
          ],
        }),
      },
      { method: 'DELETE', match: '/api-keys/', reply: () => ({ status: 204, body: {} }) },
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 204, body: {} }) },
    ]);

    await revokeDeviceKeyAndEndSession(TOKEN_A, 'rt-snapshot');

    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    expect(deletes).toHaveLength(2);
    expect(deletes[0]).toContain('pfx-1');
    expect(deletes[1]).toContain('pfx-2');
    expect(deletes.join()).not.toContain('pfx-legacy');
    expect(deletes.join()).not.toContain('pfx-other');

    // Ordering: the key revoke needs a live grant, so the token revoke comes last.
    const endSession = calls.findIndex((c) => c.url.includes(REVOKE_PATH));
    const lastDelete = calls.map((c) => c.method).lastIndexOf('DELETE');
    expect(endSession).toBeGreaterThan(lastDelete);
    // The snapshotted refresh token is used — clearTokens() has already
    // wiped the store by the time this detached chain runs.
    expect(new URLSearchParams(calls[endSession].body).get('token')).toBe('rt-snapshot');
    // ENG-4571: only this client's token — never the shared SSO session.
    expect(calls.some((c) => c.url.includes(LOGOUT_PATH))).toBe(false);
    // Visibility (ENG-498 review): a matched revoke logs how many keys it got.
    expect(JSON.parse(String(logSpy.mock.calls[0][0]))).toMatchObject({ event: 'logout_revoked_d_device_key_s', count: 2 });
  });

  it('skips soft-revoked rows so the bounded budget is spent on the live key', async () => {
    // Every sign-in's pre-mint cleanup soft-revokes a row, and revoked rows
    // list forever (oldest first). Without the filter, the 5s revoke budget
    // burns on re-deleting them and the live key — last in the list — is
    // the first casualty of the timeout.
    const calls = installRoutedFetch([
      {
        method: 'GET', match: '/api-keys/',
        reply: () => ({
          status: 200,
          body: [
            { name: DEVICE_KEY_NAME, prefix: 'pfx-stale-0', revoked: true },
            { name: DEVICE_KEY_NAME, prefix: 'pfx-stale-1', revoked: true },
            { name: DEVICE_KEY_NAME, prefix: 'pfx-live' },
          ],
        }),
      },
      { method: 'DELETE', match: '/api-keys/', reply: () => ({ status: 204, body: {} }) },
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 204, body: {} }) },
    ]);

    await revokeDeviceKeyAndEndSession(TOKEN_A, 'rt-snapshot');

    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('pfx-live');
  });

  it('still revokes the refresh token when the key list returns nothing', async () => {
    // Nothing in this chain actually throws — listExistingKeys/
    // deleteKeyByPrefix both swallow their own failures by design, so a
    // failed list just resolves to zero matches. The try/catch around the
    // revoke in the implementation is defensive insurance for a future
    // change, not something this path exercises.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = installRoutedFetch([
      // /api-keys/ list gets the default 500 → revoke matches zero keys.
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 204, body: {} }) },
    ]);
    await revokeDeviceKeyAndEndSession(TOKEN_A, 'rt-snapshot');
    expect(calls.some((c) => c.url.includes(REVOKE_PATH))).toBe(true);
    // Visibility (ENG-498 review): a zero-match revoke logs why it's
    // ambiguous (list failure vs. already-gone vs. wrong org) rather than
    // silently deleting nothing forever.
    expect(JSON.parse(String(warnSpy.mock.calls[0][0]))).toMatchObject({
      log_level: 'WARNING', device_key_id: DEVICE_KEY_NAME,
    });
  });

  it('skips the key revoke without an access token but still revokes the refresh token', async () => {
    const calls = installRoutedFetch([
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 204, body: {} }) },
    ]);
    await revokeDeviceKeyAndEndSession(null, 'rt-snapshot');
    expect(calls.filter((c) => c.url.includes('/api-keys/'))).toHaveLength(0);
    expect(calls.some((c) => c.url.includes(REVOKE_PATH))).toBe(true);
  });

  it('bounds the key revoke phase — the token revoke still fires when the key list hangs', async () => {
    // Black-holed auth-service: the /api-keys/ GET never resolves. Without
    // the LOGOUT_REVOKE_TIMEOUT_MS bound this would delay end-session
    // indefinitely, leaving the IdP SSO session alive long after the user
    // saw "signed out".
    vi.useFakeTimers();
    const calls: { method: string; url: string }[] = [];
    globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
      const call = { method: (init?.method || 'GET').toUpperCase(), url: String(input) };
      calls.push(call);
      if (call.url.includes(REVOKE_PATH)) {
        return Promise.resolve({ ok: true, status: 204, json: async () => ({}) });
      }
      return new Promise(() => {}); // /api-keys/ list — black-holed
    }) as unknown as typeof fetch;

    const pending = revokeDeviceKeyAndEndSession(TOKEN_A, 'rt-snapshot');
    await vi.advanceTimersByTimeAsync(5001);
    await pending;

    expect(calls.some((c) => c.url.includes(REVOKE_PATH))).toBe(true);
  });
});

// ─── ENG-4571: desktop sign-out leaves a concurrent console session intact ──
// RP-initiated /logout ends the whole Keycloak user session, which the web
// console shares when the same account is signed in to both. Desktop must
// revoke only its own refresh token.
describe('endKeycloakSession', () => {
  beforeEach(() => {
    vi.stubEnv("LOG_LEVEL", "INFO");
    (getRefreshToken as Mock).mockReturnValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('revokes only the refresh token (RFC 7009) and never calls RP-initiated logout', async () => {
    const calls = installRoutedFetch([
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 200, body: {} }) },
    ]);

    await endKeycloakSession('rt-desktop');

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.method).toBe('POST');
    expect(call.url).toMatch(/\/realms\/mindsdb\/protocol\/openid-connect\/revoke$/);
    const form = new URLSearchParams(call.body);
    expect(Object.fromEntries(form)).toEqual({
      token: 'rt-desktop',
      token_type_hint: 'refresh_token',
      client_id: 'anton-desktop',
    });
    expect(calls.some((c) => c.url.includes(LOGOUT_PATH))).toBe(false);
  });

  it('falls back to the stored refresh token when none is passed', async () => {
    (getRefreshToken as Mock).mockReturnValue('rt-stored');
    const calls = installRoutedFetch([
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 200, body: {} }) },
    ]);

    await endKeycloakSession();

    expect(new URLSearchParams(calls[0].body).get('token')).toBe('rt-stored');
  });

  it.each([null, ''])('makes no network call without a refresh token (%j)', async (token) => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    await expect(endKeycloakSession(token)).resolves.toBeUndefined();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves without throwing when the IdP rejects the revoke', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installRoutedFetch([
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 400, body: { error: 'invalid_client' } }) },
    ]);

    await expect(endKeycloakSession('rt-desktop')).resolves.toBeUndefined();

    expect(JSON.parse(String(warnSpy.mock.calls[0][0]))).toMatchObject({
      event: 'logout_keycloak_token_revoke_rejected', log_level: 'WARNING',
    });
  });

  it('resolves without throwing when the network fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    globalThis.fetch = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;

    await expect(endKeycloakSession('rt-desktop')).resolves.toBeUndefined();

    expect(JSON.parse(String(warnSpy.mock.calls[0][0]))).toMatchObject({
      event: 'logout_keycloak_token_revoke_failed_or_timed_out',
    });
  });

  it('gives up after 3s on a black-holed IdP instead of hanging sign-out', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let aborted = false;
    globalThis.fetch = vi.fn((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
    })) as unknown as typeof fetch;

    let settled = false;
    const pending = endKeycloakSession('rt-desktop').then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await pending;

    expect(aborted).toBe(true);
    expect(settled).toBe(true);
  });

  it('a failing token revoke does not reject the detached sign-out chain', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = installRoutedFetch([
      {
        method: 'GET', match: '/api-keys/',
        reply: () => ({ status: 200, body: [{ name: DEVICE_KEY_NAME, prefix: 'pfx-1' }] }),
      },
      { method: 'DELETE', match: '/api-keys/', reply: () => ({ status: 204, body: {} }) },
      { method: 'POST', match: REVOKE_PATH, reply: () => ({ status: 503, body: {} }) },
    ]);

    await expect(revokeDeviceKeyAndEndSession(TOKEN_A, 'rt-snapshot')).resolves.toBeUndefined();

    // This device's key was still revoked before the token revoke failed.
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([
      expect.stringContaining('pfx-1'),
    ]);
    expect(calls.some((c) => c.url.includes(LOGOUT_PATH))).toBe(false);
  });
});

describe('mindsAuthConnectOpts', () => {
  it.each([
    ['sign-in', KEYCLOAK_AUTH_URL, undefined],
    ['sign-up', KEYCLOAK_REGISTRATION_URL, SIGNUP_CALLBACK_TIMEOUT_MS],
  ])('asks Keycloak for credentials on %s instead of reusing the browser SSO session', (_label, authUrl, timeout) => {
    const opts = mindsAuthConnectOpts(authUrl, timeout);

    expect(opts).toEqual({
      clientId: 'anton-desktop',
      authUrl,
      tokenUrl: KEYCLOAK_TOKEN_URL,
      scopes: ['openid', 'profile', 'email', 'organization', 'offline_access'],
      extraAuthParams: { prompt: 'login' },
      callbackTimeoutMs: timeout,
    });
  });

  it('puts prompt=login on the authorize URL the browser opens', async () => {
    const openExternal = shell.openExternal as Mock;
    openExternal.mockReset();
    openExternal.mockResolvedValue(undefined);

    const flow = oauthConnect(mindsAuthConnectOpts(KEYCLOAK_AUTH_URL));
    for (let i = 0; i < 200 && openExternal.mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    cancelCurrentOAuth();
    await expect(flow).resolves.toMatchObject({ ok: false, reason: 'cancelled' });

    expect(openExternal).toHaveBeenCalledTimes(1);
    const url = new URL(String(openExternal.mock.calls[0][0]));
    expect(`${url.origin}${url.pathname}`).toBe(KEYCLOAK_AUTH_URL);
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('client_id')).toBe('anton-desktop');
  });

  it('hands each flow its own params object', () => {
    const a = mindsAuthConnectOpts(KEYCLOAK_AUTH_URL);
    a.extraAuthParams!.prompt = 'none';
    expect(mindsAuthConnectOpts(KEYCLOAK_AUTH_URL).extraAuthParams).toEqual({ prompt: 'login' });
  });

  /*
   * Read from source rather than run: app.ts registers the whole app at
   * import (same approach as mindshubFinalizeBridge.test.ts). Inline
   * oauthConnect options in runMindsAuthFlow still type-check but drop
   * prompt=login, so desktop sign-in silently reattaches to the console's
   * SSO session. A merge-conflict resolution against main reintroduced
   * exactly that shape once (ENG-4571).
   */
  it('is what app.ts runMindsAuthFlow hands to oauthConnect', () => {
    const source = fs.readFileSync(resolve(__dirname, 'app.ts'), 'utf-8');
    const start = source.indexOf('const runMindsAuthFlow = async');
    const end = start < 0 ? -1 : source.indexOf('\n  };\n', start);
    const flow = end > start ? source.slice(start, end) : '';

    expect(flow).not.toBe('');
    expect(flow).toContain('oauthConnect(mindsAuthConnectOpts(authUrl, callbackTimeoutMs))');
    expect(flow).not.toContain('KEYCLOAK_TOKEN_URL');
    expect(flow).not.toContain("clientId: 'anton-desktop'");
  });
});

describe('getRevokeToken', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns the cached token immediately when valid', async () => {
    (getAccessToken as Mock).mockReturnValue(TOKEN_A);
    (isAccessTokenExpired as Mock).mockReturnValue(false);
    await expect(getRevokeToken()).resolves.toBe(TOKEN_A);
  });

  // This test's fetch never resolves, so refreshTokensOnly's internal
  // single-flight promise (`_inflightRefresh`) is left permanently
  // pending — keep this the LAST test in the file, and never add a test
  // after it that calls refreshTokensOnly directly or indirectly.
  it('gives up after the timeout instead of hanging logout on a dead IdP', async () => {
    vi.useFakeTimers();
    (getAccessToken as Mock).mockReturnValue(null);
    (getRefreshToken as Mock).mockReturnValue('rt-1');
    (isAccessTokenExpired as Mock).mockReturnValue(true);
    // Refresh that never resolves (black-holed network).
    globalThis.fetch = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;

    const pending = getRevokeToken(5000);
    await vi.advanceTimersByTimeAsync(5001);
    await expect(pending).resolves.toBeNull();
  });
});
