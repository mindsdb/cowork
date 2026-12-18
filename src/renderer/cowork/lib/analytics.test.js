import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { START_SURFACE_PATTERN, UPGRADE_PLACEMENTS, coworkStartSurface } from '../../lib/startSurface';

// analytics.js reads import.meta.env (POSTHOG_KEY), the __APP_VERSION__ global
// (APP_VERSION) and host.isElectron (SURFACE) into module-level constants at
// IMPORT time, so each test stubs env/globals, resetModules(), then imports a
// fresh copy — mirroring mindsUrls.test.ts.

// vi.mock is hoisted above the file, so the mock's getAccessToken must come
// from vi.hoisted (a bare const would not exist yet when the factory runs).
// hostState.isElectron is a hoisted mutable so a test can flip the surface to
// web before importAnalytics() (SURFACE/LIB are read at import time); getters
// keep the mock reading the current value on each fresh import.
const { getAccessToken, checkInstall, getVersionInfo, drainUpdateJournal, ackUpdateJournal, fetchHealth, hostState } = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  checkInstall: vi.fn(),
  getVersionInfo: vi.fn(),
  drainUpdateJournal: vi.fn(async () => []),
  ackUpdateJournal: vi.fn(async () => {}),
  fetchHealth: vi.fn(async () => null),
  hostState: { isElectron: true, credentialListeners: [] },
}));
vi.mock('../../platform/host', () => ({
  host: {
    get isElectron() {
      return hostState.isElectron;
    },
    getAccessToken,
    checkInstall,
    getVersionInfo,
    drainUpdateJournal,
    ackUpdateJournal,
    getApiOrigin: () => 'http://127.0.0.1:26866',
  },
  onMindsHubCredentialChanged: (cb) => {
    hostState.credentialListeners.push(cb);
    return () => {};
  },
  get isElectron() {
    return hostState.isElectron;
  },
  get isWeb() {
    return !hostState.isElectron;
  },
}));

// trackBootScreenResolved reads the sidecar version through api.js, which
// imports this module; the lazy import is mocked so no health request is made.
vi.mock('../api', () => ({ fetchHealth }));

async function importAnalytics() {
  vi.resetModules();
  return import('./analytics');
}

// Opt in to the network-deny setup (tests/setup-env.ts) with a fetch spy.
function mockFetch() {
  const fn = vi.fn().mockResolvedValue({ ok: true, status: 200 });
  globalThis.fetch = fn;
  return fn;
}

// Fire-and-forget helpers (like trackDataSourceConnected) return nothing, so
// wait for the POST rather than awaiting the call.
const sentEvent = async (fetchMock, name) => {
  await vi.waitFor(() =>
    expect(
      fetchMock.mock.calls.filter((c) => c[1]?.body).map((c) => JSON.parse(c[1].body)).some((b) => b.event === name)
    ).toBe(true)
  );
  return fetchMock.mock.calls.filter((c) => c[1]?.body).map((c) => JSON.parse(c[1].body)).find((b) => b.event === name);
};

// Minimal unsigned JWT — decodeJwtPayload only base64url-decodes the middle
// segment, so header/signature are irrelevant.
function fakeJwt(payload) {
  const b64url = Buffer.from(JSON.stringify(payload))
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `h.${b64url}.s`;
}

beforeEach(() => {
  vi.stubEnv('VITE_POSTHOG_MINDSHUB_MAIN_PROJECT_TOKEN', 'phc_test');
  // Most tests exercise the send path, so default to a production build; the
  // dev-server-guard tests override MODE. Default to the desktop surface; the
  // $lib/web tests flip hostState.isElectron before importing.
  vi.stubEnv('MODE', 'production');
  hostState.isElectron = true;
  getAccessToken.mockReset().mockResolvedValue(null); // unauthenticated by default
  checkInstall.mockReset().mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
  getVersionInfo.mockReset().mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: null });
  try {
    window.localStorage.clear();
  } catch {
    /* localStorage always present under happy-dom */
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('app_version on captured events', () => {
  it('attaches __APP_VERSION__ as app_version on every event', async () => {
    vi.stubGlobal('__APP_VERSION__', '9.9.9-test');
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled(); // one-shot: awaits the capture() POST

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('app_installed');
    expect(body.properties.app_version).toBe('9.9.9-test');
    expect(body.properties.surface).toBe('desktop');
  });

  it('omits app_version when __APP_VERSION__ is not defined (build-time guard)', async () => {
    const fetchMock = mockFetch(); // no stubGlobal → typeof __APP_VERSION__ === 'undefined'
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // undefined values are dropped by JSON.stringify, so the key is absent
    // rather than present-and-null.
    expect(body.properties).not.toHaveProperty('app_version');
  });

  it('carries last_seen_app_version into the person $set for authenticated events', async () => {
    vi.stubGlobal('__APP_VERSION__', '9.9.9-test');
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    // An identified session also fires a $identify merge; pick the real event.
    const event = fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'app_installed');
    expect(event.distinct_id).toBe('user-123');
    expect(event.properties.$set.last_seen_app_version).toBe('9.9.9-test');
  });
});

describe('which PostHog project a desktop build reports to', () => {
  const NON_PROD_KEY = 'phc_zBzpZzh8kCPVpKeVyRRLNSfyTisRfLCq8SPhtiTHZway';
  const bodies = (fetchMock) => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));

  it.each(['stable', 'preview', 'dev'])('sends a %s build to the non-production project, labelled', async (kind) => {
    getVersionInfo.mockResolvedValue({ app: '2.26.11.9.1-819-gcdb170c9', ui: null, source: 'bundled', buildKind: kind });
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const [body] = bodies(fetchMock);
    expect(body.api_key).toBe(NON_PROD_KEY);
    expect(body.properties.build_kind).toBe(kind);
  });

  it('keeps a prod build on the baked production token, labelled', async () => {
    getVersionInfo.mockResolvedValue({ app: '2.26.11.9.1', ui: null, source: 'bundled', buildKind: 'prod' });
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const [body] = bodies(fetchMock);
    expect(body.api_key).toBe('phc_test');
    expect(body.properties.build_kind).toBe('prod');
  });

  it('keeps the production token and omits the label when the shell reports no kind', async () => {
    const fetchMock = mockFetch(); // beforeEach: buildKind null, a shell older than the field
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const [body] = bodies(fetchMock);
    expect(body.api_key).toBe('phc_test');
    expect(body.properties).not.toHaveProperty('build_kind');
  });

  it('leaves web on the baked token without asking the shell', async () => {
    hostState.isElectron = false;
    const fetchMock = mockFetch();
    const { trackDataSourceConnected } = await importAnalytics();

    trackDataSourceConnected('postgres');
    const body = await sentEvent(fetchMock, 'data_source_connected');

    expect(body.api_key).toBe('phc_test');
    expect(body.properties).not.toHaveProperty('build_kind');
    expect(getVersionInfo).not.toHaveBeenCalled();
  });

  it('holds an event through a failed read and sends it where the shell then says', async () => {
    getVersionInfo
      .mockRejectedValueOnce(new Error('bridge not ready'))
      .mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const sent = bodies(fetchMock);
    expect(sent.map((b) => b.event)).toEqual(['app_installed']);
    expect(sent[0].api_key).toBe(NON_PROD_KEY);
  });

  it('merges in the non-production project when the first read fails', async () => {
    getVersionInfo
      .mockRejectedValueOnce(new Error('bridge not ready'))
      .mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();
    await sentEvent(fetchMock, '$identify');

    const merges = bodies(fetchMock).filter((b) => b.event === '$identify');
    expect(merges.map((b) => b.api_key)).toEqual([NON_PROD_KEY]);
  });

  it('merges once when two events resolve the account at the same time', async () => {
    getVersionInfo.mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    // Sends stay pending, so neither merge has written its marker yet.
    const pending = [];
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const { trackDataSourceConnected, trackArtifactBuilt } = await importAnalytics();

    trackDataSourceConnected('postgres');
    trackArtifactBuilt('report', 'a1');
    await sentEvent(fetchMock, 'artifact_built');
    await new Promise((r) => setTimeout(r, 0));

    expect(bodies(fetchMock).filter((b) => b.event === '$identify')).toHaveLength(1);
    pending.forEach((resolve) => resolve({ ok: true, status: 200 }));
  });

  describe('when the shell never answers', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] }));
    afterEach(() => vi.useRealTimers());

    const settle = async (promise) => {
      await vi.advanceTimersByTimeAsync(10_000);
      return promise;
    };

    it('still delivers the event, to production, so a production install loses nothing', async () => {
      getVersionInfo.mockRejectedValue(new Error('bridge gone'));
      const fetchMock = mockFetch();
      const { trackAppInstalled } = await importAnalytics();

      await settle(trackAppInstalled());

      const [body] = bodies(fetchMock);
      expect(body.event).toBe('app_installed');
      expect(body.api_key).toBe('phc_test');
      expect(body.properties).not.toHaveProperty('build_kind');
    });

    it('merges again in the non-production project once the shell answers stable', async () => {
      getVersionInfo
        .mockRejectedValueOnce(new Error('bridge gone'))
        .mockRejectedValueOnce(new Error('bridge gone'))
        .mockRejectedValueOnce(new Error('bridge gone'))
        .mockRejectedValueOnce(new Error('bridge gone'))
        .mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
      getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
      const fetchMock = mockFetch();
      const { trackAppInstalled, trackFirstQuery } = await importAnalytics();

      await settle(trackAppInstalled());
      // Identity is cached for five minutes; the merge runs again when it
      // re-resolves, and by then the shell answers.
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
      await settle(trackFirstQuery());
      await vi.advanceTimersByTimeAsync(0);

      const merges = bodies(fetchMock).filter((b) => b.event === '$identify');
      expect(merges.map((b) => b.api_key)).toEqual(['phc_test', NON_PROD_KEY]);
    });
  });

  it('merges a staging install into the account in the non-production project', async () => {
    getVersionInfo.mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();
    const merge = await sentEvent(fetchMock, '$identify');

    expect(merge.api_key).toBe(NON_PROD_KEY);
  });

  it('merges once in the non-production project even after merging in production', async () => {
    window.localStorage.setItem('cowork_identity_merged_sub', 'user-123'); // merged before the routing
    getVersionInfo.mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'stable' });
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();
    const merge = await sentEvent(fetchMock, '$identify');

    expect(merge.api_key).toBe(NON_PROD_KEY);
    expect(window.localStorage.getItem('cowork_identity_merged_sub')).toBe('user-123');
  });

  it('does not merge a production install again', async () => {
    window.localStorage.setItem('cowork_identity_merged_sub', 'user-123');
    getVersionInfo.mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'prod' });
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-123', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();
    await new Promise((r) => setTimeout(r, 0));

    expect(bodies(fetchMock).map((b) => b.event)).not.toContain('$identify');
  });

  it('asks a shell that reports no kind only once', async () => {
    const fetchMock = mockFetch(); // beforeEach: buildKind null
    const { trackDataSourceConnected, trackArtifactBuilt } = await importAnalytics();

    trackDataSourceConnected('postgres');
    await sentEvent(fetchMock, 'data_source_connected');
    trackArtifactBuilt('report', 'a1');
    await sentEvent(fetchMock, 'artifact_built');

    expect(getVersionInfo).toHaveBeenCalledTimes(1);
  });

  it('keeps the build kind an update outcome journaled over the running one', async () => {
    getVersionInfo.mockResolvedValue({ app: '', ui: null, source: 'bundled', buildKind: 'prod' });
    const fetchMock = mockFetch();
    const { trackUpdatePhase } = await importAnalytics();

    await trackUpdatePhase({ id: 'j1', channel: 'server', phase: 'applied', buildKind: 'stable' });

    const [body] = bodies(fetchMock);
    expect(body.properties.build_kind).toBe('stable');
  });
});

describe('trackFirstQuery delivery gating (ENG-501)', () => {
  const FIRST_QUERY_KEY = 'mdb_first_query_sent';

  it('marks the localStorage flag only after a successful send', async () => {
    const fetchMock = mockFetch(); // resolves ok:true
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).event).toBe('first_query');
    expect(window.localStorage.getItem(FIRST_QUERY_KEY)).toBe('1');
  });

  it('deduplicates concurrent calls while delivery is in flight', async () => {
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await Promise.all([trackFirstQuery(), trackFirstQuery()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(FIRST_QUERY_KEY)).toBe('1');
  });

  it('does NOT mark the flag when the send fails, so a later query can retry', async () => {
    // Regression: previously the flag was set before the POST, so an offline
    // first query set the flag, failed to send, and was lost forever.
    const failing = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    globalThis.fetch = failing;
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();
    expect(window.localStorage.getItem(FIRST_QUERY_KEY)).toBeNull();

    // Network recovers; the next query still fires and now succeeds.
    const ok = mockFetch();
    await trackFirstQuery();
    expect(ok).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(FIRST_QUERY_KEY)).toBe('1');
  });

  it('is a no-op once the flag is already set', async () => {
    window.localStorage.setItem(FIRST_QUERY_KEY, '1');
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('trackFirstResponse activation gate (ENG-736)', () => {
  const FIRST_RESPONSE_KEY = 'mdb_first_response_tracked';

  it('emits first_response with outcome=success and no reason on a completed answer', async () => {
    const fetchMock = mockFetch();
    const { trackFirstResponse } = await importAnalytics();

    await trackFirstResponse('success');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('first_response');
    expect(body.properties.outcome).toBe('success');
    // undefined reason is dropped by JSON.stringify — key absent, not null.
    expect(body.properties).not.toHaveProperty('reason');
    expect(window.localStorage.getItem(FIRST_RESPONSE_KEY)).toBe('1');
  });

  it('deduplicates concurrent calls while delivery is in flight', async () => {
    const fetchMock = mockFetch();
    const { trackFirstResponse } = await importAnalytics();

    await Promise.all([trackFirstResponse('success'), trackFirstResponse('error', 'model_access_denied')]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(FIRST_RESPONSE_KEY)).toBe('1');
  });

  it('carries the failure reason on outcome=error so failures break down by reason', async () => {
    const fetchMock = mockFetch();
    const { trackFirstResponse } = await importAnalytics();

    await trackFirstResponse('error', 'model_access_denied');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.outcome).toBe('error');
    expect(body.properties.reason).toBe('model_access_denied');
  });

  it('falls back to reason=unknown when an error carries no code', async () => {
    const fetchMock = mockFetch();
    const { trackFirstResponse } = await importAnalytics();

    await trackFirstResponse('error');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).properties.reason).toBe('unknown');
  });

  it('records only the first outcome per user (a first error is not overwritten by a later success)', async () => {
    const fetchMock = mockFetch();
    const { trackFirstResponse } = await importAnalytics();

    await trackFirstResponse('error', 'model_access_denied');
    await trackFirstResponse('success'); // e.g. a later retry succeeds

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).properties.outcome).toBe('error');
  });

  it('does NOT mark the flag when the send fails, so a later outcome can retry', async () => {
    const failing = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    globalThis.fetch = failing;
    const { trackFirstResponse } = await importAnalytics();

    await trackFirstResponse('success');
    expect(window.localStorage.getItem(FIRST_RESPONSE_KEY)).toBeNull();

    const ok = mockFetch();
    await trackFirstResponse('success');
    expect(ok).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(FIRST_RESPONSE_KEY)).toBe('1');
  });
});

describe('classifyFirstResponse outcome mapping (ENG-736)', () => {
  it('maps a completed turn to success (no reason)', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    expect(classifyFirstResponse({ completed: true })).toEqual({ outcome: 'success', reason: undefined });
  });

  it('counts a completed turn with an empty body as success (e.g. an artifact-only turn)', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    // completed is true but no body content — still a real answer, so activation.
    expect(classifyFirstResponse({ completed: true })).toEqual({ outcome: 'success', reason: undefined });
  });

  it('counts a completed turn as success even when its text looks like a config error', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    expect(classifyFirstResponse({ completed: true, isConfigError: true }))
      .toEqual({ outcome: 'success', reason: undefined });
  });

  it('records nothing (null) when no completion was observed — e.g. a reconnect whose buffer was evicted', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    // Neither failed nor completed: the outcome is unknown, so do not guess.
    expect(classifyFirstResponse({ completed: false })).toBeNull();
    expect(classifyFirstResponse({})).toBeNull();
  });

  it('maps a failed turn to error with its wire code', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    expect(classifyFirstResponse({ failed: true, code: 'model_access_denied' }))
      .toEqual({ outcome: 'error', reason: 'model_access_denied' });
  });

  it('maps a failed config error without a code to error/config_required', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    expect(classifyFirstResponse({ failed: true, isConfigError: true }))
      .toEqual({ outcome: 'error', reason: 'config_required' });
  });

  it('falls back to reason=unknown for a codeless, non-config failure (e.g. a network drop)', async () => {
    const { classifyFirstResponse } = await importAnalytics();
    expect(classifyFirstResponse({ failed: true })).toEqual({ outcome: 'error', reason: 'unknown' });
  });
});

describe('trackBootScreenResolved boot event (ENG-921)', () => {
  it('captures the chosen screen and ground-truth install state on desktop', async () => {
    checkInstall.mockResolvedValue({ antonInstalled: false, serverDepsReady: false });
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('auth');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('boot_screen_resolved');
    expect(body.properties.target).toBe('auth');
    // The ENG-918 signature: a server-missing boot still shows its true install
    // state even when routed to 'auth', independent of the chosen screen.
    expect(body.properties.anton_installed).toBe(false);
    expect(body.properties.server_deps_ready).toBe(false);
  });

  it('reports a healthy install as installed/ready', async () => {
    checkInstall.mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('terminal');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.target).toBe('terminal');
    expect(body.properties.anton_installed).toBe(true);
    expect(body.properties.server_deps_ready).toBe(true);
  });

  it('still fires with install state false when the install check throws', async () => {
    checkInstall.mockRejectedValue(new Error('bridge unavailable'));
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('setup');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.target).toBe('setup');
    expect(body.properties.anton_installed).toBe(false);
    expect(body.properties.server_deps_ready).toBe(false);
  });

  it('stamps the shell version and ring, which OTA does not move with app_version', async () => {
    checkInstall.mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
    getVersionInfo.mockResolvedValue({ app: '2.26.9.28.1', ui: '2.26.9.30.1', source: 'ota', buildKind: 'prod' });
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('terminal');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.build_kind).toBe('prod');
    expect(body.properties.shell_version).toBe('2.26.9.28.1');
  });

  it('still fires without shell facts when the version bridge throws', async () => {
    checkInstall.mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
    getVersionInfo.mockRejectedValue(new Error('old shell'));
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('terminal');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.build_kind).toBeNull();
    expect(body.properties.shell_version).toBeNull();
  });

  it('is a no-op off Electron (the web SPA has no local server to install)', async () => {
    hostState.isElectron = false; // web SPA
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('auth');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkInstall).not.toHaveBeenCalled();
  });
});

describe('trackShellUpdatePhase', () => {
  const snapshot = (over = {}) => ({ phase: 'idle', mode: 'auto', channel: 'prod', currentVersion: '2.260928.1', ...over });
  const sent = (fetchMock) => fetchMock.mock.calls
    .map((c) => JSON.parse(c[1].body))
    .filter((b) => b.event === 'shell_update_phase')
    .map((b) => b.properties);

  beforeEach(() => window.sessionStorage.clear());

  it('sends each milestone once, even when a reload re-reads the same snapshot', async () => {
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();

    trackShellUpdatePhase(snapshot({ phase: 'checking', trigger: 'periodic' }));
    trackShellUpdatePhase(snapshot({ phase: 'ready-to-install', targetVersion: '2.260930.1', trigger: 'boot' }));
    trackShellUpdatePhase(snapshot({ phase: 'ready-to-install', targetVersion: '2.260930.1', trigger: 'boot' }));

    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(sent(fetchMock)[0]).toMatchObject({
      phase: 'ready-to-install', channel: 'prod', mode: 'auto', trigger: 'boot',
      current_version: '2.260928.1', target_version: '2.260930.1', recoverable: null,
    });
  });

  it('counts an auto-mode download as discovery, once, even when manual mode shows available first', async () => {
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();

    trackShellUpdatePhase(snapshot({ phase: 'available', mode: 'manual', targetVersion: '2.260930.1', trigger: 'periodic' }));
    trackShellUpdatePhase(snapshot({ phase: 'downloading', mode: 'manual', targetVersion: '2.260930.1', trigger: 'periodic' }));
    trackShellUpdatePhase(snapshot({ phase: 'downloading', targetVersion: '2.261001.1', trigger: 'boot' }));

    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(2));
    expect(sent(fetchMock).map((p) => [p.phase, p.target_version, p.trigger])).toEqual([
      ['available', '2.260930.1', 'periodic'],
      ['available', '2.261001.1', 'boot'],
    ]);
  });

  it('reports a failure with its code and whether it can be retried', async () => {
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();

    trackShellUpdatePhase(snapshot({ phase: 'failed', targetVersion: '2.260930.1', errorCode: 'artifact-verification-failed', recoverable: false }));

    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(sent(fetchMock)[0]).toMatchObject({ phase: 'failed', error_code: 'artifact-verification-failed', recoverable: false });
  });

  it('reports the relaunch verdict once, and not again as a failed phase', async () => {
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();
    const lastInstall = { applied: false, version: '2.260928.1', expected: '2.260930.1', source: 'boot' };

    trackShellUpdatePhase(snapshot({ phase: 'failed', errorCode: 'install-not-applied', recoverable: true, targetVersion: '2.260930.1', lastInstall }));
    trackShellUpdatePhase(snapshot({ phase: 'idle', lastInstall }));

    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(sent(fetchMock)[0]).toMatchObject({
      phase: 'relaunched', current_version: '2.260928.1', target_version: '2.260930.1', error_code: 'install-not-applied', install_source: 'boot',
    });
  });

  it('tells a boot install apart from a Restart click', async () => {
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();

    trackShellUpdatePhase(snapshot({ phase: 'installing', targetVersion: '2.260930.1', installSource: 'boot' }));

    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(sent(fetchMock)[0]).toMatchObject({ phase: 'installing', install_source: 'boot' });
  });

  it('is a no-op off Electron', async () => {
    hostState.isElectron = false;
    const fetchMock = mockFetch();
    const { trackShellUpdatePhase } = await importAnalytics();

    trackShellUpdatePhase(snapshot({ phase: 'available', targetVersion: '2.260930.1' }));

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('boot_screen_resolved per-layer versions', () => {
  it('names the running UI and server versions beside the shell', async () => {
    vi.stubGlobal('__APP_VERSION__', '2.26.10.7.1');
    checkInstall.mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
    getVersionInfo.mockResolvedValue({ app: '2.26.10.1.1', ui: '2.26.10.7.1', source: 'ota', buildKind: 'prod' });
    fetchHealth.mockResolvedValueOnce({ server_version: '0.26.10.7.1' });
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('terminal');

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties).toMatchObject({
      shell_version: '2.26.10.1.1',
      ui_version: '2.26.10.7.1',
      app_version: '2.26.10.7.1',
      server_version: '0.26.10.7.1',
      build_kind: 'prod',
    });
  });

  it('reports a server that has not answered as null, not as a dropped event', async () => {
    checkInstall.mockResolvedValue({ antonInstalled: true, serverDepsReady: true });
    fetchHealth.mockRejectedValueOnce(new Error('offline'));
    const fetchMock = mockFetch();
    const { trackBootScreenResolved } = await importAnalytics();

    await trackBootScreenResolved('auth');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).properties.server_version).toBeNull();
  });
});

describe('update_phase journal drain', () => {
  const entry = (id, over = {}) => ({
    id, at: '2026-10-07T01:02:03.000Z', channel: 'ui', phase: 'applied', trigger: 'boot',
    from: '2.26.10.1.1', to: '2.26.10.7.1', buildKind: 'prod', durationMs: 420, ...over,
  });
  const sent = (fetchMock) => fetchMock.mock.calls
    .map((c) => JSON.parse(c[1].body))
    .filter((b) => b.event === 'update_phase')
    .map((b) => b.properties);

  beforeEach(() => {
    drainUpdateJournal.mockReset().mockResolvedValue([]);
    ackUpdateJournal.mockReset().mockResolvedValue(undefined);
  });

  it('sends one event per entry with the documented shape, then acks them', async () => {
    drainUpdateJournal.mockResolvedValue([
      entry('a'),
      entry('b', { channel: 'server', phase: 'rolled-back', trigger: 'manual', errorCode: 'health-check', from: '0.3.1', to: '0.3.2' }),
    ]);
    const fetchMock = mockFetch();
    const { drainUpdateJournal: drain } = await importAnalytics();

    await drain();

    expect(sent(fetchMock)).toEqual([
      expect.objectContaining({ channel: 'ui', phase: 'applied', from: '2.26.10.1.1', to: '2.26.10.7.1', error_code: null, trigger: 'boot', duration_ms: 420, build_kind: 'prod', journal_id: 'a', journaled_at: '2026-10-07T01:02:03.000Z' }),
      expect.objectContaining({ channel: 'server', phase: 'rolled-back', error_code: 'health-check', trigger: 'manual', journal_id: 'b' }),
    ]);
    expect(ackUpdateJournal).toHaveBeenCalledWith(['a', 'b']);
  });

  it('sends the journal id as the event uuid and the outcome time as the event time', async () => {
    const id = '0f9a1d2e-3b4c-4d5e-8f60-718293a4b5c6';
    drainUpdateJournal.mockResolvedValue([entry(id, { at: '2026-10-05T09:00:00.000Z' })]);
    const fetchMock = mockFetch();
    const { drainUpdateJournal: drain } = await importAnalytics();

    await drain();

    const body = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body)).find((b) => b.event === 'update_phase');
    // PostHog dedupes on uuid, so a resend after a lost ack is one event, and
    // buckets by timestamp, so it counts on the day of the outcome.
    expect(body.uuid).toBe(id);
    expect(body.timestamp).toBe('2026-10-05T09:00:00.000Z');
  });

  it('falls back to send time and no uuid for a malformed journal entry', async () => {
    drainUpdateJournal.mockResolvedValue([entry('not-a-uuid', { at: 'not a date' })]);
    const fetchMock = mockFetch();
    const { drainUpdateJournal: drain } = await importAnalytics();

    await drain();

    const body = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body)).find((b) => b.event === 'update_phase');
    expect(body).not.toHaveProperty('uuid');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(body.properties.journal_id).toBe('not-a-uuid');
  });

  it('drains once per renderer, so a second call sends nothing', async () => {
    drainUpdateJournal.mockResolvedValue([entry('a')]);
    const fetchMock = mockFetch();
    const { drainUpdateJournal: drain } = await importAnalytics();

    await drain();
    await drain();

    expect(drainUpdateJournal).toHaveBeenCalledTimes(1);
    expect(sent(fetchMock)).toHaveLength(1);
  });

  it('acks only what PostHog took, so a failed send stays for the next launch', async () => {
    drainUpdateJournal.mockResolvedValue([entry('a'), entry('b'), entry('c')]);
    const fetchMock = mockFetch();
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockRejectedValueOnce(new Error('network'));
    const { drainUpdateJournal: drain } = await importAnalytics();

    await drain();

    expect(sent(fetchMock).map((p) => p.journal_id)).toEqual(['a', 'b', 'c']);
    expect(ackUpdateJournal).toHaveBeenCalledWith(['a']);
  });

  it('acks nothing when nothing was delivered, and never throws', async () => {
    drainUpdateJournal.mockRejectedValue(new Error('old shell'));
    mockFetch();
    const { drainUpdateJournal: drain } = await importAnalytics();
    await expect(drain()).resolves.toBeUndefined();
    expect(ackUpdateJournal).not.toHaveBeenCalled();
  });

  it('is a no-op on web', async () => {
    hostState.isElectron = false;
    try {
      drainUpdateJournal.mockResolvedValue([entry('a')]);
      const { drainUpdateJournal: drain } = await importAnalytics();
      await drain();
      expect(drainUpdateJournal).not.toHaveBeenCalled();
    } finally {
      hostState.isElectron = true;
    }
  });
});

describe('surface-derived $lib (ENG-1163)', () => {
  it('labels desktop events cowork-desktop', async () => {
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.surface).toBe('desktop');
    expect(body.properties.$lib).toBe('cowork-desktop');
  });

  it('labels web events cowork-web (regression: was hardcoded cowork-desktop)', async () => {
    hostState.isElectron = false; // web SPA: no Electron bridge
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.properties.surface).toBe('web');
    expect(body.properties.$lib).toBe('cowork-web');
  });
});

describe('dev-server emission guard (ENG-1163)', () => {
  it('sends from a production build', async () => {
    vi.stubEnv('MODE', 'production'); // also the beforeEach default
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT send from a non-production build (npm run dev / dev:web)', async () => {
    vi.stubEnv('MODE', 'development');
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends from a non-production build when analytics debug is opted in', async () => {
    vi.stubEnv('MODE', 'development');
    vi.stubEnv('VITE_ANALYTICS_DEBUG', 'true');
    const fetchMock = mockFetch();
    const { trackFirstQuery } = await importAnalytics();

    await trackFirstQuery();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('resolveIsInternal (ENG-672)', () => {
  it('flags a mindsdb.com email as internal', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal('someone@mindsdb.com', undefined)).toBe(true);
  });

  it('flags the Keycloak staff role as internal, even on a non-mindsdb email', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal('someone@gmail.com', ['free', 'staff'])).toBe(true);
  });

  it('matches the staff role case-insensitively', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal('x@example.com', ['STAFF'])).toBe(true);
  });

  it('matches the mindsdb domain case-insensitively (self-contained, no caller pre-lowercasing)', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal('User@MindsDB.com', undefined)).toBe(true);
  });

  it('is not internal without a mindsdb email or staff role', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal('user@example.com', ['free', 'pro'])).toBe(false);
  });

  it('tolerates missing/malformed inputs', async () => {
    const { resolveIsInternal } = await importAnalytics();
    expect(resolveIsInternal(undefined, undefined)).toBe(false);
    expect(resolveIsInternal('', null)).toBe(false);
    expect(resolveIsInternal(null, 'staff')).toBe(false); // roles must be an array
  });
});

describe('non-ASCII person properties (ENG-2138)', () => {
  // `name` rides `$set` on every authenticated event, so the Latin-1 JWT
  // decode did not just mis-render the account menu — it wrote the mangled
  // name into the PostHog person record, over and over. `fakeJwt` encodes via
  // Buffer's utf-8 default, so the fixture is a faithful token.
  it('sends the accented name to PostHog intact', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: 'u-accent', email: 'g@example.com', name: 'Genesis Solórzano' })
    );
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const event = fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'app_installed');
    expect(event.properties.$set.name).toBe('Genesis Solórzano');
  });

  it('sends an accented organization name intact', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: 'u-org',
        email: 'g@example.com',
        activate_organization: { id: 'org-1', name: 'Açaí Ltda' },
      })
    );
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const event = fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'app_installed');
    expect(event.properties.$set.organization_name).toBe('Açaí Ltda');
  });
});

describe('is_internal on captured events (ENG-672)', () => {
  it('stamps is_internal true (event + person $set) for a staff-role user on a non-mindsdb email', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: 'staff-1', email: 'ext@gmail.com', realm_access: { roles: ['staff'] } })
    );
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const event = fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'app_installed');
    expect(event.properties.is_internal).toBe(true);
    expect(event.properties.$set.is_internal).toBe(true);
  });

  it('stamps is_internal false for a genuinely external authenticated user', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: 'ext-1', email: 'user@example.com', realm_access: { roles: ['free'] } })
    );
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const event = fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'app_installed');
    expect(event.properties.is_internal).toBe(false);
    expect(event.properties.$set.is_internal).toBe(false);
  });

  it('omits is_internal entirely on pre-login events (identity unresolved)', async () => {
    // getAccessToken resolves null by default → event rides the device id.
    const fetchMock = mockFetch();
    const { trackAppInstalled } = await importAnalytics();

    await trackAppInstalled();

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('app_installed');
    // Absent, not present-and-false — the person-level value governs after login.
    expect(body.properties).not.toHaveProperty('is_internal');
    expect(body.properties).not.toHaveProperty('$set');
  });

  it('drops the flag back to unknown when the session later becomes invalid (no explicit sign-out)', async () => {
    // A revoked/expired refresh token makes getAccessToken resolve null without
    // routing through resetDeviceIdentity; the flag must not replay the prior
    // (internal) session's value onto a now-anonymous event.
    vi.useFakeTimers();
    try {
      getAccessToken.mockResolvedValue(
        fakeJwt({ sub: 'staff-1', email: 'ext@gmail.com', realm_access: { roles: ['staff'] } })
      );
      const fetchMock = mockFetch();
      const { trackAppInstalled } = await importAnalytics();

      await trackAppInstalled();
      const first = fetchMock.mock.calls
        .map((c) => JSON.parse(c[1].body))
        .find((b) => b.event === 'app_installed');
      expect(first.properties.is_internal).toBe(true);

      // Session goes invalid; let the 5-minute identity cache expire so the next
      // capture re-hits getAccessToken (now null) instead of the cached sub.
      getAccessToken.mockResolvedValue(null);
      vi.advanceTimersByTime(6 * 60 * 1000);
      window.localStorage.removeItem('cowork_app_installed_tracked');
      fetchMock.mockClear();

      await trackAppInstalled();
      const later = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(later.event).toBe('app_installed');
      // Unresolved again → omitted, not the stale `true`.
      expect(later.properties).not.toHaveProperty('is_internal');
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the flag to unknown when a later token decodes but has no sub', async () => {
    vi.useFakeTimers();
    try {
      getAccessToken.mockResolvedValueOnce(
        fakeJwt({ sub: 'staff-1', email: 'ext@gmail.com', realm_access: { roles: ['staff'] } })
      );
      const fetchMock = mockFetch();
      const { trackAppInstalled } = await importAnalytics();

      await trackAppInstalled();
      expect(
        fetchMock.mock.calls.map((c) => JSON.parse(c[1].body)).find((b) => b.event === 'app_installed')
          .properties.is_internal
      ).toBe(true);

      // A malformed/short-lived token that decodes but carries no `sub`.
      getAccessToken.mockResolvedValue(fakeJwt({ email: 'ext@gmail.com' }));
      vi.advanceTimersByTime(6 * 60 * 1000);
      window.localStorage.removeItem('cowork_app_installed_tracked');
      fetchMock.mockClear();

      await trackAppInstalled();
      const later = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(later.properties).not.toHaveProperty('is_internal');
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the flag to unknown when a later getAccessToken throws', async () => {
    vi.useFakeTimers();
    try {
      getAccessToken.mockResolvedValueOnce(
        fakeJwt({ sub: 'staff-1', email: 'ext@gmail.com', realm_access: { roles: ['staff'] } })
      );
      const fetchMock = mockFetch();
      const { trackAppInstalled } = await importAnalytics();

      await trackAppInstalled();
      expect(
        fetchMock.mock.calls.map((c) => JSON.parse(c[1].body)).find((b) => b.event === 'app_installed')
          .properties.is_internal
      ).toBe(true);

      getAccessToken.mockRejectedValue(new Error('token refresh failed'));
      vi.advanceTimersByTime(6 * 60 * 1000);
      window.localStorage.removeItem('cowork_app_installed_tracked');
      fetchMock.mockClear();

      await trackAppInstalled();
      const later = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(later.properties).not.toHaveProperty('is_internal');
    } finally {
      vi.useRealTimers();
    }
  });
});

// ENG-1533: the money path between the paywall and the payment. The property
// values are the whole point of these two events, so they are pinned on the
// wire, not just at the call site.
describe('billing + provisioning events (ENG-1533)', () => {
  it('billing_opened carries the trigger that sent the user', async () => {
    const fetchMock = mockFetch();
    const { trackBillingOpened } = await importAnalytics();

    trackBillingOpened('token_limit');

    const event = await sentEvent(fetchMock, 'billing_opened');
    expect(event.properties.trigger).toBe('token_limit');
  });

  it('billing_opened arms the post-payment availability follow-up (ENG-4147)', async () => {
    mockFetch();
    const { trackBillingOpened } = await importAnalytics();
    const { creditsFlowState } = await import('./creditsFlow');
    expect(creditsFlowState().armedAt).toBeNull();
    trackBillingOpened('locked_model_row');
    expect(creditsFlowState().armedAt).not.toBeNull();
  });

  it('billing_opened: every trigger a renderer call site sends is named in the EVENTS vocabulary', () => {
    /* The comment on EVENTS.BILLING_OPENED is the list a funnel query is
       written from. A trigger that is sent but not listed there is a cohort
       nobody knows to filter on, or to exclude. Reads the source, because the
       vocabulary is a comment and the call sites pass string literals. */
    const here = path.dirname(fileURLToPath(import.meta.url));
    const rendererRoot = path.resolve(here, '../..');
    const vocabularyLine = fs.readFileSync(path.join(here, 'analytics.js'), 'utf8')
      .split('\n')
      .find((line) => line.includes('BILLING_OPENED:'));
    const vocabulary = new Set([...vocabularyLine.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));

    const sent = new Set();
    for (const rel of fs.readdirSync(rendererRoot, { recursive: true })) {
      if (!/\.(jsx?|tsx?)$/.test(rel) || /\.test\./.test(rel)) continue;
      const src = fs.readFileSync(path.join(rendererRoot, rel), 'utf8');
      // The trigger is the first argument; the second is workspace_mode.
      for (const call of src.matchAll(/trackBillingOpened\(([^,)]*)/g)) {
        for (const literal of call[1].matchAll(/'([a-z_]+)'/g)) sent.add(literal[1]);
      }
      // Code Mode's recovery cards name their trigger in a table, not a call.
      for (const entry of src.matchAll(/billingTrigger: '([a-z_]+)'/g)) sent.add(entry[1]);
    }

    // Guards the sweep itself: a path or regex that matched nothing would pass.
    expect(sent.has('token_limit')).toBe(true);
    expect(sent.has('included_allowance_exhausted')).toBe(true);
    expect([...sent].filter((trigger) => !vocabulary.has(trigger))).toEqual([]);
  });

  it('billing_opened marks a Code Mode route with workspace_mode and leaves chat routes unmarked', async () => {
    const fetchMock = mockFetch();
    const { trackBillingOpened } = await importAnalytics();

    trackBillingOpened('included_allowance_exhausted', 'code');
    trackBillingOpened('nav');

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [code, chat] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties);
    expect(code.trigger).toBe('included_allowance_exhausted');
    expect(code.workspace_mode).toBe('code');
    expect(chat).not.toHaveProperty('workspace_mode');
  });

  it('billing_opened records an unnamed trigger as unknown, never as a real one', async () => {
    const fetchMock = mockFetch();
    const { trackBillingOpened } = await importAnalytics();

    trackBillingOpened();

    const event = await sentEvent(fetchMock, 'billing_opened');
    expect(event.properties.trigger).toBe('unknown');
  });

  it('key_provisioning_refused carries the outcome, so the BYOK/billing/nothing fork is countable', async () => {
    const fetchMock = mockFetch();
    const { trackKeyProvisioningRefused } = await importAnalytics();

    trackKeyProvisioningRefused('byok_offered');

    const event = await sentEvent(fetchMock, 'key_provisioning_refused');
    expect(event.properties.outcome).toBe('byok_offered');
  });

  it('key_provisioning_refused records an unnamed outcome as unknown, never as a real one', async () => {
    const fetchMock = mockFetch();
    const { trackKeyProvisioningRefused } = await importAnalytics();

    trackKeyProvisioningRefused();

    const event = await sentEvent(fetchMock, 'key_provisioning_refused');
    expect(event.properties.outcome).toBe('unknown');
  });

  it('organization_changed carries both kinds and the cause', async () => {
    const fetchMock = mockFetch();
    const { trackOrganizationChanged } = await importAnalytics();

    trackOrganizationChanged({ fromKind: 'company', toKind: 'personal', cause: 'outside_app' });

    const event = await sentEvent(fetchMock, 'organization_changed');
    expect(event.properties).toMatchObject({
      from_kind: 'company',
      to_kind: 'personal',
      cause: 'outside_app',
    });
  });

  it('token_cap_hit carries the reason so the three credit blocks are distinguishable', async () => {
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    trackTokenCapHit('model_access_denied');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.reason).toBe('model_access_denied');
  });

  it('token_cap_hit carries the spent-free-allowance reason (ENG-1537)', async () => {
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    trackTokenCapHit('included_allowance_exhausted');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.reason).toBe('included_allowance_exhausted');
  });

  it('token_cap_hit defaults to token_limit, matching the events logged before the reason property existed', async () => {
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    trackTokenCapHit();

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.reason).toBe('token_limit');
  });
});

describe('home_gallery_shown', () => {
  it('says whether the opening came on a first visit and from a website link', async () => {
    const fetchMock = mockFetch();
    const { trackGalleryShown } = await importAnalytics();

    trackGalleryShown('mode', { firstVisit: true, fromLink: true });

    const { properties } = await sentEvent(fetchMock, 'home_gallery_shown');
    expect(properties.how).toBe('mode');
    expect(properties.first_visit).toBe(true);
    expect(properties.from_link).toBe(true);
  });

  it('sends both as false when neither is said', async () => {
    const fetchMock = mockFetch();
    const { trackGalleryShown } = await importAnalytics();

    trackGalleryShown('button');

    const { properties } = await sentEvent(fetchMock, 'home_gallery_shown');
    expect(properties.how).toBe('button');
    expect(properties.first_visit).toBe(false);
    expect(properties.from_link).toBe(false);
  });
});

describe('upgrade_clicked', () => {
  /* capture() stamps `surface` with the client type after the caller's
     properties, so a card sent as `surface` never reached PostHog. These run
     the real capture() and read the body it posts. */
  it('names the placement and its start surface, and keeps surface for the desktop client', async () => {
    const fetchMock = mockFetch();
    const { trackUpgradeClicked } = await importAnalytics();

    trackUpgradeClicked('allowance_card', 'plus', 'free');

    const { properties } = await sentEvent(fetchMock, 'upgrade_clicked');
    expect(properties.placement).toBe('allowance_card');
    expect(properties.start_surface).toBe('cowork_allowance_card');
    expect(properties.surface).toBe('desktop');
    expect(properties.tier).toBe('plus');
    expect(properties.from_tier).toBe('free');
  });

  it('keeps the placement on the web client, whose surface is web', async () => {
    hostState.isElectron = false;
    const fetchMock = mockFetch();
    const { trackUpgradeClicked } = await importAnalytics();

    trackUpgradeClicked('allowance_card', 'plus', 'free');

    const { properties } = await sentEvent(fetchMock, 'upgrade_clicked');
    expect(properties.placement).toBe('allowance_card');
    expect(properties.start_surface).toBe('cowork_allowance_card');
    expect(properties.surface).toBe('web');
  });

  it('records a click with no placement as unknown and names no start surface', async () => {
    const fetchMock = mockFetch();
    const { trackUpgradeClicked } = await importAnalytics();

    trackUpgradeClicked(undefined, 'pro', 'plus');

    const { properties } = await sentEvent(fetchMock, 'upgrade_clicked');
    expect(properties.placement).toBe('unknown');
    expect(properties).not.toHaveProperty('start_surface');
    expect(properties.surface).toBe('desktop');
  });

  it('keeps a placement outside UPGRADE_PLACEMENTS but names no start surface for it', async () => {
    // 'plan-banner' fails START_SURFACE_PATTERN; 'plan_banner' matches it but is not listed.
    for (const placement of ['plan-banner', 'plan_banner']) {
      const fetchMock = mockFetch();
      const { trackUpgradeClicked } = await importAnalytics();

      trackUpgradeClicked(placement, 'pro', 'plus');

      const { properties } = await sentEvent(fetchMock, 'upgrade_clicked');
      expect(properties.placement).toBe(placement);
      expect(properties).not.toHaveProperty('start_surface');
      expect(properties.tier).toBe('pro');
    }
  });

  it('gives each of UPGRADE_PLACEMENTS a cowork_ start surface the subscription service keeps', () => {
    expect(Object.isFrozen(UPGRADE_PLACEMENTS)).toBe(true);
    for (const placement of UPGRADE_PLACEMENTS) {
      expect(coworkStartSurface(placement)).toBe(`cowork_${placement}`);
      expect(coworkStartSurface(placement)).toMatch(START_SURFACE_PATTERN);
    }
  });

  it('every placement a call site sends is in UPGRADE_PLACEMENTS, which the EVENTS vocabulary lists beside unknown', () => {
    /* The comment on EVENTS.UPGRADE_CLICKED is the list a conversion query
       is written from, so it names every one of UPGRADE_PLACEMENTS and the
       'unknown' a click with no placement sends. A call site whose placement
       is outside UPGRADE_PLACEMENTS ships a link with no start surface, so the
       click never joins its subscription. Reads the source, because the call
       sites pass string literals: `upgrade.open(tier, '<placement>')` or
       `openUpgrade(action, '<placement>')`. */
    const here = path.dirname(fileURLToPath(import.meta.url));
    const rendererRoot = path.resolve(here, '../..');
    const vocabularyLine = fs.readFileSync(path.join(here, 'analytics.js'), 'utf8')
      .split('\n')
      .find((line) => line.includes('UPGRADE_CLICKED:'));
    const placementList = vocabularyLine.match(/placement: ((?:'[a-z_]+'\|?)+)/)[1];
    const vocabulary = new Set([...placementList.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    expect([...vocabulary].sort()).toEqual([...UPGRADE_PLACEMENTS, 'unknown'].sort());

    const sent = new Set();
    for (const rel of fs.readdirSync(rendererRoot, { recursive: true })) {
      if (!/\.(jsx?|tsx?)$/.test(rel) || /\.test\./.test(rel)) continue;
      const src = fs.readFileSync(path.join(rendererRoot, rel), 'utf8');
      for (const call of src.matchAll(/(?:\bupgrade\.open|\bopenUpgrade)\([^,()]*,\s*['"]([^'"\n]+)['"]/g)) sent.add(call[1]);
      for (const call of src.matchAll(/\btrackUpgradeClicked\(\s*['"]([^'"\n]+)['"]/g)) sent.add(call[1]);
    }

    // Guards the sweep itself: a path or regex that matched nothing would pass.
    expect(sent.has('allowance_card')).toBe(true);
    expect(sent.has('usage_bar')).toBe(true);
    for (const placement of sent) expect(UPGRADE_PLACEMENTS).toContain(placement);
  });
});

// Every failed turn, not just the first one a user ever sends — there was
// previously no way to measure how often a turn dies, or correlate it with a
// code/model/conversation.
describe('chat_turn_failed', () => {
  it('carries the wire code so failures are groupable by reason', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-1', { code: 'provider_auth' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.code).toBe('provider_auth');
  });

  it('carries the conversation id so one report can be pinned to its server logs', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-42', { code: 'anton_error' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.conversation_id).toBe('conv-42');
  });

  it('defaults code to unknown when the failure event carries none, rather than dropping the property', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-1', {});

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.code).toBe('unknown');
  });

  it('carries the rejected model when the failure event names one', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-1', { code: 'model_not_found', model: 'deepseek-v4-flash' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.model).toBe('deepseek-v4-flash');
  });

  it('carries the provider label when the failure event names one', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-1', { code: 'provider_auth', provider_label: 'Anthropic' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.provider_label).toBe('Anthropic');
  });

  it('carries the request id, so a PostHog row can be joined to a server log', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('conv-1', { code: 'anton_error', request_id: 'corr-abc' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.request_id).toBe('corr-abc');
  });

  it('drops the conversation id rather than sending a pre-adoption placeholder', async () => {
    const fetchMock = mockFetch();
    const { trackTurnFailed } = await importAnalytics();

    trackTurnFailed('tmp-1755999999999', { code: 'anton_error' });

    const event = await sentEvent(fetchMock, 'chat_turn_failed');
    expect(event.properties.conversation_id).toBeUndefined();
  });
});

// ─── aid: the join key between anton's cost events and an identified user ────
//
// Desktop events carry the installation ID as a property, so a query can
// associate agent events with a signed-in account. Multiple accounts can share
// an installation. The ID must never become a person alias or appear on web.
describe('anton install id (aid) stamping', () => {
  beforeEach(() => {
    hostState.isElectron = true;
    getAccessToken.mockResolvedValue(null);
  });

  async function captureWith(id, { identified = false } = {}) {
    if (identified) {
      getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-1', email: 'ana@example.com' }));
    }
    const fetchMock = mockFetch();
    const mod = await importAnalytics();
    if (id !== undefined) mod.setAntonInstallId(id);
    mod.trackDataSourceConnected('postgres');
    await new Promise((resolve) => setTimeout(resolve, 0));
    return fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body))
      .find((b) => b.event === 'data_source_connected');
  }

  it('stamps the id once health has served it', async () => {
    const event = await captureWith('a1b2c3d4e5f60718');
    expect(event).toBeDefined();
    expect(event.properties.aid).toBe('a1b2c3d4e5f60718');
  });

  it('omits it before health resolves', async () => {
    const event = await captureWith(undefined);
    expect(event).toBeDefined();
    expect(event.properties).not.toHaveProperty('aid');
  });

  it('omits it when the server withholds it (org mode returns "")', async () => {
    const event = await captureWith('');
    expect(event).toBeDefined();
    expect(event.properties).not.toHaveProperty('aid');
  });

  it('treats a whitespace-only or non-string id as absent', async () => {
    // The `if (antonInstallId)` guard alone already drops "", so the trim and
    // the type check are only load-bearing for these two — without them a
    // whitespace id stamps as "   " and a number stamps as a number, either of
    // which joins to nothing while looking like a present key.
    const blank = await captureWith('   ');
    expect(blank.properties).not.toHaveProperty('aid');
    const numeric = await captureWith(42);
    expect(numeric.properties).not.toHaveProperty('aid');
  });

  it('rejects the "unknown" sentinel, which would MERGE distinct machines', async () => {
    // anton returns the literal "unknown" when it cannot fingerprint the
    // machine, and stamps the same string on its own events — so this value
    // would join across every unfingerprintable machine and fuse them into one
    // identity. ENG-713's outcome without an alias, and worse than an absent
    // key because it looks valid.
    const event = await captureWith('unknown');
    expect(event.properties).not.toHaveProperty('aid');
  });

  it('rejects anything that is not lowercase hex', async () => {
    // A shape check rather than a sentinel blocklist, so a future sentinel is
    // caught without knowing its name.
    for (const bad of ['ABCDEF0123456789', 'a1b2c3', 'not-an-id', 'a1b2c3d4e5f60718x', 'unknown']) {
      const event = await captureWith(bad);
      expect(event.properties, `should have rejected ${bad}`).not.toHaveProperty('aid');
    }
  });

  it('accepts a DIFFERENT width, because the width is anton\'s business', async () => {
    // Deliberately not pinned to 16 (#707 review). Both sides of the join come
    // from the same `get_installation_id`, so if anton ever changed the width
    // the join stays self-consistent — whereas a hard 16 here would drop 100%
    // of ids and make every join return zero rows, silently.
    for (const wider of ['a1b2c3d4', 'a1b2c3d4e5f6071', 'a1b2c3d4e5f60718a1b2c3d4e5f60718']) {
      const event = await captureWith(wider);
      expect(event.properties.aid, `should have accepted ${wider}`).toBe(wider);
    }
  });

  it('stamps it on an IDENTIFIED event — the whole point of the join', async () => {
    // The account ID and installation ID on one desktop event let queries
    // associate Anton's installation-keyed cost rows with the account.
    const event = await captureWith('a1b2c3d4e5f60718', { identified: true });
    expect(event).toBeDefined();
    expect(event.properties.aid).toBe('a1b2c3d4e5f60718');
    expect(event.distinct_id).toBe('user-1');
  });

  it('is a PROPERTY only — never an alias, never the distinct_id (ENG-713)', async () => {
    // `aid` is machine-grain: a shared machine is several people. Aliasing on
    // it would merge them into one PostHog person irreversibly, which is the
    // ENG-713 failure. It must never appear as identity, only as data.
    const fetchMock = mockFetch();
    const mod = await importAnalytics();
    mod.setAntonInstallId('a1b2c3d4e5f60718');
    mod.trackDataSourceConnected('postgres');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    for (const b of bodies) {
      expect(b.event).not.toBe('$create_alias');
      expect(b.distinct_id).not.toBe('a1b2c3d4e5f60718');
      expect(b.properties?.alias).toBeUndefined();
      expect(b.properties?.$anon_distinct_id).not.toBe('a1b2c3d4e5f60718');
    }
  });

  it('NEVER stamps it on web', async () => {
    // The server already withholds it in org mode; this is the client-side half
    // of the same rule, so a future server change cannot start leaking a host
    // fingerprint onto web events.
    hostState.isElectron = false;
    const event = await captureWith('a1b2c3d4e5f60718');
    expect(event).toBeDefined();
    expect(event.properties.surface).toBe('web');
    expect(event.properties).not.toHaveProperty('aid');
  });
});

describe('the bound subject on the event, not only the person (ENG-2206)', () => {
  // A limit rejection has to answer "which limit, and to whom" from a query.
  // `reason` answers the first and has since ENG-1537. The second was the gap:
  // every limit this product enforces binds to an ORGANISATION — the wallet, the
  // included allowance, the model-access policy — and `organization_id` lived
  // only in the person `$set`. A person property is the current value, so it
  // cannot answer "how many organisations hit this limit in August": it
  // re-attributes every historical event to whichever org the person is in now,
  // and a person who switched org silently moves their own past rejections.
  //
  // Promoted to the event, mirroring `is_internal`, which is on the event for
  // exactly this reason (ENG-672) and whose comment already says the `$set`
  // carries it "for the account". Additive, so no existing query changes meaning.

  it('stamps organization_id on a limit rejection', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: 'user-cap',
        email: 'a@example.com',
        activate_organization: { id: 'org-abc', name: 'Acme' },
      })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    await trackTokenCapHit('included_allowance_exhausted');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.reason).toBe('included_allowance_exhausted');
    expect(event.properties.sso_organization_id).toBe('org-abc');
  });

  it('stamps plan_tier on a limit rejection, because which limit applies depends on it', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: 'user-cap',
        email: 'a@example.com',
        activate_organization: { id: 'org-abc', name: 'Acme' },
        realm_access: { roles: ['free'] },
      })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    await trackTokenCapHit('token_limit');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.sso_plan_tier).toBe('free');
  });

  it('stamps the plan the usage read names over the realm roles', async () => {
    // Realm roles know no Plus, and a legacy `pro-hub` role outlives the
    // subscription it came with, so the usage read's plan is the tier.
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: 'user-plan',
        email: 'a@example.com',
        activate_organization: { id: 'org-abc', name: 'Acme' },
        realm_access: { roles: ['free', 'pro-hub'] },
      })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();
    const { setUsagePlanTier } = await import('./usagePlanTier');

    setUsagePlanTier('plus');
    await trackTokenCapHit('window_allowance_exhausted');
    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties.sso_plan_tier).toBe('plus');
    expect(event.properties.$set.plan_tier).toBe('plus');
    expect(event.properties.$set.is_free_tier).toBe(false);

    // No plan on the read (gate off, older server): the roles decide, as before.
    setUsagePlanTier(null);
    fetchMock.mockClear();
    await trackTokenCapHit('token_limit');
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_plan_tier).toBe('pro');
  });

  it('keeps staff and team over the usage read\'s plan', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: 'user-staff', email: 'a@example.com', realm_access: { roles: ['staff'] } })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();
    const { setUsagePlanTier } = await import('./usagePlanTier');

    setUsagePlanTier('free');
    await trackTokenCapHit('token_limit');
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_plan_tier).toBe('staff');
  });

  it('does not widen the session segments onto unrelated events', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: 'user-cap',
        email: 'a@example.com',
        activate_organization: { id: 'org-abc', name: 'Acme' },
        realm_access: { roles: ['free'] },
      })
    );
    const fetchMock = mockFetch();
    const { trackDataSourceConnected } = await importAnalytics();

    trackDataSourceConnected('postgres');

    const event = await sentEvent(fetchMock, 'data_source_connected');
    expect(event.properties).not.toHaveProperty('sso_organization_id');
    expect(event.properties).not.toHaveProperty('sso_plan_tier');
  });

  it('omits organization_id rather than sending null when the claim is absent', async () => {
    // Present-and-null is worse than absent: a query filtering on the property
    // counts the row, and PostHog shows a populated column that means nothing.
    // Same rule `app_version` and `is_internal` already follow.
    getAccessToken.mockResolvedValue(fakeJwt({ sub: 'user-no-org', email: 'a@example.com' }));
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    await trackTokenCapHit('token_limit');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties).not.toHaveProperty('sso_organization_id');
  });

  it('sends nothing org-shaped before sign-in, rather than guessing', async () => {
    // Anonymous rejections are real — the free tier is reachable pre-sign-in —
    // and they must stay attributable to the device without inventing an org.
    getAccessToken.mockResolvedValue(null);
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    await trackTokenCapHit('token_limit');

    const event = await sentEvent(fetchMock, 'token_cap_hit');
    expect(event.properties).not.toHaveProperty('sso_organization_id');
    expect(event.properties.device_id).toBeTruthy();
  });
});

describe('identity transitions must not leak a prior session\'s org (ENG-2206, Codex finding 2)', () => {
  // Promoting organization_id onto the event gave `personProps` the exact defect
  // ENG-672 fixed for `is_internal`: the three paths in getDistinctId that drop a
  // now-invalid identity cleared `isInternal` and nothing else. The comment on
  // those lines already said why — "so a later anonymous-keyed event omits it
  // rather than replaying a prior session's value". That argument applies
  // verbatim to org and tier, and I missed it.
  //
  // These are the transition cases the first four tests could not catch: each
  // starts from a fresh module and never goes identified -> anonymous.

  const V = () => 'u-1';

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('omits organization_id after the session becomes invalid', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({
        sub: V(),
        email: 'a@example.com',
        activate_organization: { id: 'org-A', name: 'A' },
        realm_access: { roles: ['free'] },
      })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();

    await trackTokenCapHit('token_limit');
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_organization_id).toBe('org-A');

    // Session dies. The identity cache holds for five minutes, so step past it:
    // within the window getDistinctId returns early and never re-resolves, which
    // is a SEPARATE known gap recorded on the PR. This pins the reset path.
    getAccessToken.mockResolvedValue(null);
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    fetchMock.mockClear();
    await trackTokenCapHit('token_limit');

    const later = await sentEvent(fetchMock, 'token_cap_hit');
    expect(later.properties).not.toHaveProperty('sso_organization_id');
    expect(later.properties).not.toHaveProperty('sso_plan_tier');
  });

  it('omits organization_id when a later token decodes but carries no sub', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: V(), email: 'a@example.com', activate_organization: { id: 'org-A', name: 'A' } })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();
    await trackTokenCapHit('token_limit');
    // trackTokenCapHit does not return capture()'s promise, so the await above
    // does not wait for delivery. Wait for the event before changing the mock.
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_organization_id).toBe('org-A');

    getAccessToken.mockResolvedValue(fakeJwt({ email: 'a@example.com' })); // no sub
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    fetchMock.mockClear();
    await trackTokenCapHit('token_limit');

    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties).not.toHaveProperty(
      'sso_organization_id'
    );
  });

  it('omits organization_id when resolving identity throws', async () => {
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: V(), email: 'a@example.com', activate_organization: { id: 'org-A', name: 'A' } })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit } = await importAnalytics();
    await trackTokenCapHit('token_limit');
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_organization_id).toBe('org-A');

    getAccessToken.mockRejectedValue(new Error('token endpoint down'));
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    fetchMock.mockClear();
    await trackTokenCapHit('token_limit');

    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties).not.toHaveProperty(
      'sso_organization_id'
    );
  });

  it('clears the org on resetDeviceIdentity, and a test proves it', async () => {
    // The mutation Codex found surviving: deleting `identity.personProps = {}`
    // from resetDeviceIdentity failed none of the original four tests.
    getAccessToken.mockResolvedValue(
      fakeJwt({ sub: V(), email: 'a@example.com', activate_organization: { id: 'org-A', name: 'A' } })
    );
    const fetchMock = mockFetch();
    const { trackTokenCapHit, resetDeviceIdentity } = await importAnalytics();
    await trackTokenCapHit('token_limit');
    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties.sso_organization_id).toBe('org-A');

    resetDeviceIdentity();
    getAccessToken.mockResolvedValue(null);
    fetchMock.mockClear();
    await trackTokenCapHit('token_limit');

    expect((await sentEvent(fetchMock, 'token_cap_hit')).properties).not.toHaveProperty(
      'sso_organization_id'
    );
  });
});

describe('Code Mode events', () => {
  const created = {
    id: 'task-1',
    engine_id: 'codex',
    model: 'gpt',
    reasoning_effort: 'high',
    permission_mode: 'workspace_write',
    task_mode: 'plan',
    workspace_kind: 'git_worktree',
    project_id: 'project-1',
    computer_is_local: true,
    source_contexts: [{ kind: 'github_issue' }],
    source_path: '/Users/someone/private-repo',
    title: 'Fix the customer bug',
  };

  it('code_view_opened fires with the standard stamps', async () => {
    const fetchMock = mockFetch();
    const { trackCodeViewOpened } = await importAnalytics();

    trackCodeViewOpened();

    const event = await sentEvent(fetchMock, 'code_view_opened');
    expect(event.properties.surface).toBe('desktop');
  });

  it('code_view_opened fires once per launch, however often Code is reopened', async () => {
    const fetchMock = mockFetch();
    const { trackCodeViewOpened, trackCodeTaskStarted, resetDeviceIdentity } = await importAnalytics();
    const opened = () => fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body).event)
      .filter((event) => event === 'code_view_opened').length;

    trackCodeViewOpened();
    trackCodeViewOpened();
    trackCodeViewOpened();
    // A later event proves the repeats had their chance to send and did not.
    trackCodeTaskStarted(created);
    await sentEvent(fetchMock, 'code_task_started');
    expect(opened()).toBe(1);

    // A sign-out hands the launch to the next account, whose first visit counts.
    resetDeviceIdentity();
    trackCodeViewOpened();
    await vi.waitFor(() => expect(opened()).toBe(2));
  });

  it('code_task_started describes the created task without its path or title', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStarted } = await importAnalytics();

    trackCodeTaskStarted(created, { origin: 'new', attachmentCount: 2 });

    const { properties } = await sentEvent(fetchMock, 'code_task_started');
    expect(properties).toMatchObject({
      task_id: 'task-1',
      origin: 'new',
      engine_id: 'codex',
      model: 'gpt',
      reasoning_effort: 'high',
      permission_mode: 'workspace_write',
      task_mode: 'plan',
      workspace_kind: 'git_worktree',
      workspace_mode: 'worktree',
      in_project: true,
      computer_is_local: true,
      attachment_count: 2,
      source_context_count: 1,
    });
    // A path or task title names a customer's code; neither may leave the app.
    expect(JSON.stringify(properties)).not.toContain('private-repo');
    expect(JSON.stringify(properties)).not.toContain('customer bug');
  });

  it('code_task_started reads a standalone build task as such', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStarted } = await importAnalytics();

    trackCodeTaskStarted({ ...created, project_id: null, task_mode: undefined, workspace_kind: 'direct_folder' }, { origin: 'fork' });

    const { properties } = await sentEvent(fetchMock, 'code_task_started');
    expect(properties).toMatchObject({ origin: 'fork', in_project: false, task_mode: 'build', workspace_kind: 'direct_folder' });
    expect(properties).not.toHaveProperty('attachment_count');
  });

  it('code_task_started records a task working in the original folder', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStarted } = await importAnalytics();

    trackCodeTaskStarted({ ...created, project_id: null, workspace_kind: 'direct_folder', workspace_mode: 'in_place' });

    const { properties } = await sentEvent(fetchMock, 'code_task_started');
    expect(properties).toMatchObject({ workspace_kind: 'direct_folder', workspace_mode: 'in_place' });
  });

  it('code_task_started sends nothing for a session without an id', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStarted } = await importAnalytics();

    trackCodeTaskStarted(null);
    trackCodeTaskStarted({});

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('code_task_start_failed carries the server error code and status', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStartFailed } = await importAnalytics();
    const reason = Object.assign(new Error('refused'), { status: 409, code: 'git_identity_missing' });

    trackCodeTaskStartFailed('new', { engineId: 'codex', model: 'gpt', projectId: null }, reason);

    const { properties } = await sentEvent(fetchMock, 'code_task_start_failed');
    expect(properties).toMatchObject({
      origin: 'new', engine_id: 'codex', model: 'gpt', in_project: false, code: 'git_identity_missing', status: 409,
    });
  });

  it('code_task_start_failed records a codeless failure as unknown', async () => {
    const fetchMock = mockFetch();
    const { trackCodeTaskStartFailed } = await importAnalytics();

    trackCodeTaskStartFailed('fork', null, new Error('timed out'));

    const { properties } = await sentEvent(fetchMock, 'code_task_start_failed');
    expect(properties.code).toBe('unknown');
    expect(properties).not.toHaveProperty('status');
    expect(properties).not.toHaveProperty('in_project');
  });
});

describe('console handoff attribution', () => {
  it('stamps the handoff on the next agent_session_started only, then clears it', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackAgentSessionStarted } = await importAnalytics();

    setEntryAttribution('console', 'classic-snake-game');
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [first, second] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(first.event).toBe('agent_session_started');
    expect(first.properties).toMatchObject({ entry_source: 'console', example_id: 'classic-snake-game' });
    expect(second.properties).not.toHaveProperty('entry_source');
    expect(second.properties).not.toHaveProperty('example_id');
  });

  it('drops the handoff from a task started more than 30 minutes later', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackAgentSessionStarted } = await importAnalytics();
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      setEntryAttribution('console', 'classic-snake-game');
      now.mockReturnValue(1_000_000 + 31 * 60 * 1000);
      trackAgentSessionStarted();
    } finally {
      now.mockRestore();
    }

    const body = await sentEvent(fetchMock, 'agent_session_started');
    expect(body.properties).not.toHaveProperty('entry_source');
    expect(body.properties).not.toHaveProperty('example_id');
  });

  it('composer_ready carries only the source, the example id and whether it was prefilled', async () => {
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();

    trackComposerReady('console', 'classic-snake-game', true);
    const body = await sentEvent(fetchMock, 'composer_ready');

    expect(body.properties).toMatchObject({
      entry_source: 'console', example_id: 'classic-snake-game', prefilled: true, composer_blocked: false,
    });
    expect(body.properties).not.toHaveProperty('entry_placement');
    // No prompt text rides on the event under any key.
    expect(JSON.stringify(body)).not.toMatch(/koi|snake moves/i);
  });

  it('credits a Gallery handoff to the Gallery on every event the handoff leads to', async () => {
    // A console handoff only ever arrives on the web build.
    hostState.isElectron = false;
    const fetchMock = mockFetch();
    const {
      setEntryAttribution, trackComposerReady, trackNewTaskMessageSent, trackAgentSessionStarted,
    } = await importAnalytics();

    trackComposerReady('console', 'celestial-merge-2048', true, 'gallery');
    setEntryAttribution('console', 'celestial-merge-2048', 'gallery');
    trackNewTaskMessageSent({ text: 'x', start: { start_kind: 'example', example_id: 'celestial-merge-2048' } });
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    const byEvent = (name) => bodies.find((b) => b.event === name);
    const [ready, sent, session] = [
      byEvent('composer_ready'), byEvent('new_task_message_sent'), byEvent('agent_session_started'),
    ];
    expect(ready.properties.entry_placement).toBe('gallery');
    expect(sent.event).toBe('new_task_message_sent');
    expect(sent.properties).toMatchObject({ via: 'console_link', entry_placement: 'gallery' });
    expect(session.properties).toMatchObject({
      entry_source: 'console', example_id: 'celestial-merge-2048', entry_placement: 'gallery',
    });
  });

  it('records no placement for a handoff that named none', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackNewTaskMessageSent, trackAgentSessionStarted } = await importAnalytics();

    setEntryAttribution('console', 'classic-snake-game');
    trackNewTaskMessageSent({ text: 'x', start: { start_kind: 'example', example_id: 'classic-snake-game' } });
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    for (const call of fetchMock.mock.calls) {
      expect(JSON.parse(call[1].body).properties).not.toHaveProperty('entry_placement');
    }
  });
});

describe('website handoff attribution', () => {
  const ARRIVAL = { useCase: 'slides', start: 'make', landing: 'slides-maker', campaign: 'pres-q4', content: 'ad-7' };
  const PROPS = {
    entry_use_case: 'slides', entry_start: 'make', entry_landing: 'slides-maker', entry_campaign: 'pres-q4', entry_content: 'ad-7',
  };

  it('records where the visitor came from on the arrival, the first message and the task', async () => {
    hostState.isElectron = false;
    const fetchMock = mockFetch();
    const {
      setEntryAttribution, trackComposerReady, trackNewTaskMessageSent, trackAgentSessionStarted,
    } = await importAnalytics();

    trackComposerReady('site', null, false, null, { arrival: ARRIVAL });
    setEntryAttribution('site', null, null, ARRIVAL);
    trackNewTaskMessageSent({ text: 'A deck about our Q4 plan', start: { start_kind: 'free_text' } });
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    const byEvent = (name) => bodies.find((b) => b.event === name);
    expect(byEvent('composer_ready').properties).toMatchObject({
      entry_source: 'site', example_id: null, prefilled: false, composer_blocked: false, ...PROPS,
    });
    expect(byEvent('new_task_message_sent').properties).toMatchObject({ via: 'site_link', ...PROPS });
    expect(byEvent('agent_session_started').properties).toMatchObject({ entry_source: 'site', ...PROPS });
    for (const body of bodies) {
      expect(body.properties).not.toHaveProperty('entry_placement');
      // Never the link itself.
      expect(JSON.stringify(body)).not.toMatch(/usecase=|from=site|https?:\/\/[^"]*slides-maker/);
    }
  });

  it('says whether the link or the account brought the use case', async () => {
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();

    trackComposerReady('site', null, false, null, { arrival: { useCase: 'slides', start: 'make', via: 'account' } });
    const { properties } = await sentEvent(fetchMock, 'composer_ready');
    expect(properties).toMatchObject({ entry_use_case: 'slides', entry_start: 'make', entry_via: 'account' });
  });

  it('records only the values the link carried', async () => {
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();

    trackComposerReady('site', null, false, null, { arrival: { useCase: 'slides', start: null, landing: null } });
    const { properties } = await sentEvent(fetchMock, 'composer_ready');
    expect(properties.entry_use_case).toBe('slides');
    for (const key of ['entry_start', 'entry_landing', 'entry_campaign', 'entry_content']) {
      expect(properties).not.toHaveProperty(key);
    }
  });

  it('attributes one task only, like a console link', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackNewTaskMessageSent, trackAgentSessionStarted } = await importAnalytics();

    setEntryAttribution('site', null, null, ARRIVAL);
    trackNewTaskMessageSent({ text: 'x' });
    trackAgentSessionStarted();
    trackNewTaskMessageSent({ text: 'y' });
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

    const [, , sent, session] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(sent.properties.via).toBe('composer');
    expect(sent.properties).not.toHaveProperty('entry_use_case');
    expect(session.properties).not.toHaveProperty('entry_source');
    expect(session.properties).not.toHaveProperty('entry_campaign');
  });

  it('lets a gallery start keep its own via, still crediting the website', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackNewTaskMessageSent } = await importAnalytics();

    setEntryAttribution('site', null, null, ARRIVAL);
    trackNewTaskMessageSent({ text: 'x', startVia: 'gallery' });
    const { properties } = await sentEvent(fetchMock, 'new_task_message_sent');
    expect(properties).toMatchObject({ via: 'gallery', ...PROPS });
  });

  it('adds none of these to a console handoff', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackNewTaskMessageSent, trackComposerReady } = await importAnalytics();

    trackComposerReady('console', 'classic-snake-game', true);
    setEntryAttribution('console', 'classic-snake-game');
    trackNewTaskMessageSent({ text: 'x' });
    const ready = await sentEvent(fetchMock, 'composer_ready');
    const sent = await sentEvent(fetchMock, 'new_task_message_sent');
    expect(sent.properties.via).toBe('console_link');
    for (const { properties } of [ready, sent]) {
      for (const key of Object.keys(PROPS)) expect(properties).not.toHaveProperty(key);
    }
  });
});

describe('artifact_stats_opened', () => {
  it('carries the artifact, its access mode and whether it has views', async () => {
    const fetchMock = mockFetch();
    const { trackArtifactStatsOpened } = await importAnalytics();

    trackArtifactStatsOpened({ artifactId: 'a1', accessMode: 'restricted', hasViews: true });

    const event = await sentEvent(fetchMock, 'artifact_stats_opened');
    expect(event.properties).toMatchObject({
      artifact_id: 'a1',
      access_mode: 'restricted',
      has_views: true,
    });
  });

  it('sends a null access mode while the real one is still loading', async () => {
    const fetchMock = mockFetch();
    const { trackArtifactStatsOpened } = await importAnalytics();

    trackArtifactStatsOpened({ artifactId: 'a1', accessMode: null, hasViews: false });

    const event = await sentEvent(fetchMock, 'artifact_stats_opened');
    expect(event.properties.access_mode).toBeNull();
    expect(event.properties.has_views).toBe(false);
  });
});

describe('artifact sharing events', () => {
  const signedIn = () => getAccessToken.mockResolvedValue(fakeJwt({
    sub: 'user-share',
    email: 'owner@example.com',
    activate_organization: { id: 'org-share', name: 'Acme' },
  }));

  it('artifact_built names the artifact, and builds without an id still send', async () => {
    const fetchMock = mockFetch();
    const { trackArtifactBuilt } = await importAnalytics();

    trackArtifactBuilt('html', 'a1b2');
    const event = await sentEvent(fetchMock, 'artifact_built');
    expect(event.properties).toMatchObject({ artifact_type: 'html', artifact_id: 'a1b2' });
  });

  it('artifact_access_changed carries the before and after as categories and counts, and the session org', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const { trackArtifactAccessChanged } = await importAnalytics();

    trackArtifactAccessChanged({
      artifactId: 'a1', artifactType: 'html', entry: 'viewer', reportId: 'r1',
      before: { shared: false, audience: 'only_me' },
      after: { shared: true, audience: 'specific', orgWide: false, teamCount: 1, peopleCount: 2 },
      notified: true,
    });

    const event = await sentEvent(fetchMock, 'artifact_access_changed');
    expect(event.properties).toMatchObject({
      artifact_id: 'a1',
      artifact_type: 'html',
      entry: 'viewer',
      report_id: 'r1',
      was_shared: false,
      is_shared: true,
      was_audience: 'only_me',
      audience: 'specific',
      org_wide: false,
      team_count: 1,
      people_count: 2,
      notified: true,
      sso_organization_id: 'org-share',
    });
  });

  it('sends null, not false, when the audience before the save was unknown', async () => {
    const fetchMock = mockFetch();
    const { trackArtifactAccessChanged } = await importAnalytics();

    trackArtifactAccessChanged({
      artifactId: 'a1', entry: 'viewer',
      before: { shared: null, audience: 'unknown' },
      after: { shared: false, audience: 'only_me', orgWide: false, teamCount: 0, peopleCount: 0 },
    });

    const event = await sentEvent(fetchMock, 'artifact_access_changed');
    expect(event.properties.was_shared).toBeNull();
    expect(event.properties.is_shared).toBe(false);
  });

  it('the other sharing events carry the artifact, where it happened and the session org', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const {
      trackArtifactShareOpened, trackArtifactAccessChangeFailed, trackArtifactLinkCopied, trackArtifactDownloaded,
    } = await importAnalytics();
    const ref = { artifactId: 'a1', artifactType: 'html', entry: 'list', reportId: 'rep-9' };

    trackArtifactShareOpened({ ...ref, isShared: null });
    trackArtifactAccessChangeFailed({ ...ref, reason: 'share_org_not_allowed' });
    trackArtifactLinkCopied(ref);
    trackArtifactDownloaded({ ...ref, kind: 'export', format: 'pdf' });

    const common = { artifact_id: 'a1', artifact_type: 'html', entry: 'list', report_id: 'rep-9', sso_organization_id: 'org-share' };
    expect((await sentEvent(fetchMock, 'artifact_share_opened')).properties).toMatchObject({ ...common, is_shared: null });
    expect((await sentEvent(fetchMock, 'artifact_access_change_failed')).properties)
      .toMatchObject({ ...common, reason: 'share_org_not_allowed', http_status: null });
    expect((await sentEvent(fetchMock, 'artifact_link_copied')).properties).toMatchObject(common);
    expect((await sentEvent(fetchMock, 'artifact_downloaded')).properties)
      .toMatchObject({ ...common, kind: 'export', format: 'pdf' });
  });

  it('a deck export says which way in it came from and whether it made or used a copy', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const { trackArtifactDownloaded } = await importAnalytics();

    trackArtifactDownloaded({ artifactId: 'a1', entry: 'viewer', kind: 'deck_export', format: 'pptx', exportFrom: 'open_menu', copyAction: 'download' });
    expect((await sentEvent(fetchMock, 'artifact_downloaded')).properties)
      .toMatchObject({ kind: 'deck_export', format: 'pptx', export_from: 'open_menu', copy_action: 'download' });
  });

  it('a deck\'s HTML page downloaded from its menu carries the way in', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const { trackArtifactDownloaded } = await importAnalytics();

    trackArtifactDownloaded({ artifactId: 'a1', entry: 'viewer', kind: 'file', exportFrom: 'download_menu' });
    const props = (await sentEvent(fetchMock, 'artifact_downloaded')).properties;
    expect(props).toMatchObject({ kind: 'file', export_from: 'download_menu' });
    expect(props).not.toHaveProperty('copy_action');
  });

  it('a plain download carries no way in', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const { trackArtifactDownloaded } = await importAnalytics();

    trackArtifactDownloaded({ artifactId: 'a2', entry: 'viewer', kind: 'file' });
    expect((await sentEvent(fetchMock, 'artifact_downloaded')).properties).not.toHaveProperty('export_from');
  });

  it('a failed save carries its HTTP status, and nothing it was not given', async () => {
    signedIn();
    const fetchMock = mockFetch();
    const { trackArtifactAccessChangeFailed } = await importAnalytics();

    trackArtifactAccessChangeFailed({ artifactId: 'a1', entry: 'viewer', reason: 'server_error', status: 503, message: 'planted-message-9f3' });

    const props = (await sentEvent(fetchMock, 'artifact_access_change_failed')).properties;
    expect(props).toMatchObject({ reason: 'server_error', http_status: 503 });
    expect(props).not.toHaveProperty('status');
    expect(JSON.stringify(props)).not.toMatch(/planted-message-9f3/);
  });

  describe('the organization the action ran under', () => {
    const ORG_PATH = '/api/v1/runtime-credential/minds/organization';
    // PostHog's POST answers ok; the sidecar's organization read answers `org`.
    function mockFetchWithSidecar(answer) {
      const fn = vi.fn(async (url) => {
        if (String(url).endsWith(ORG_PATH)) return answer();
        return { ok: true, status: 200 };
      });
      globalThis.fetch = fn;
      return fn;
    }
    const orgAnswer = (organizationId) => ({ ok: true, status: 200, json: async () => ({ organizationId }) });
    const askedSidecar = (fetchMock) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(ORG_PATH)).length;

    afterEach(() => { hostState.isElectron = true; hostState.credentialListeners = []; });

    it('on Desktop is the held key\'s organization, not the signed-in one', async () => {
      signedIn();
      const fetchMock = mockFetchWithSidecar(() => orgAnswer('org-of-the-key'));
      const { trackArtifactLinkCopied } = await importAnalytics();

      trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });

      const event = await sentEvent(fetchMock, 'artifact_link_copied');
      expect(event.properties.acting_organization_id).toBe('org-of-the-key');
      expect(event.properties.sso_organization_id).toBe('org-share');
    });

    it('on Desktop is left out when the sidecar cannot say, and the session org still rides', async () => {
      signedIn();
      for (const answer of [() => ({ ok: false, status: 404 }), () => orgAnswer(null), () => { throw new Error('down'); }]) {
        const fetchMock = mockFetchWithSidecar(answer);
        const { trackArtifactDownloaded } = await importAnalytics();

        trackArtifactDownloaded({ artifactId: 'a1', entry: 'viewer', kind: 'file' });

        const event = await sentEvent(fetchMock, 'artifact_downloaded');
        expect(event.properties).not.toHaveProperty('acting_organization_id');
        expect(event.properties.sso_organization_id).toBe('org-share');
      }
    });

    it('on Web is the session\'s organization, and the sidecar is not asked', async () => {
      hostState.isElectron = false;
      signedIn();
      const fetchMock = mockFetchWithSidecar(() => orgAnswer('never'));
      const { trackArtifactShareOpened } = await importAnalytics();

      trackArtifactShareOpened({ artifactId: 'a1', entry: 'viewer', isShared: false });

      const event = await sentEvent(fetchMock, 'artifact_share_opened');
      expect(event.properties.acting_organization_id).toBe('org-share');
      expect(askedSidecar(fetchMock)).toBe(0);
    });

    it('asks again after the credential changes, and not before', async () => {
      signedIn();
      let org = 'org-A';
      const fetchMock = mockFetchWithSidecar(() => orgAnswer(org));
      const { trackArtifactLinkCopied } = await importAnalytics();
      const acting = () => fetchMock.mock.calls
        .filter((c) => c[1]?.body)
        .map((c) => JSON.parse(c[1].body))
        .filter((b) => b.event === 'artifact_link_copied')
        .map((b) => b.properties.acting_organization_id);

      trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });
      await vi.waitFor(() => expect(acting()).toEqual(['org-A']));
      org = 'org-B';
      trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });
      await vi.waitFor(() => expect(acting()).toHaveLength(2));
      expect(acting()).toEqual(['org-A', 'org-A']);
      expect(askedSidecar(fetchMock)).toBe(1);

      for (const listener of hostState.credentialListeners) listener();
      trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });
      await vi.waitFor(() => expect(acting()).toHaveLength(3));
      expect(acting()).toEqual(['org-A', 'org-A', 'org-B']);
    });

    it('is not asked for an event that does not carry it', async () => {
      signedIn();
      const fetchMock = mockFetchWithSidecar(() => orgAnswer('org-of-the-key'));
      const { trackArtifactBuilt } = await importAnalytics();

      trackArtifactBuilt('html', 'a1');

      expect((await sentEvent(fetchMock, 'artifact_built')).properties).not.toHaveProperty('acting_organization_id');
      expect(askedSidecar(fetchMock)).toBe(0);
    });
  });

  it('names the organization switched to in place, not the cached one', async () => {
    const tokenFor = (id) => fakeJwt({ sub: 'user-share', email: 'owner@example.com', activate_organization: { id, name: id } });
    getAccessToken.mockResolvedValue(tokenFor('org-A'));
    const fetchMock = mockFetch();
    const { trackArtifactLinkCopied } = await importAnalytics();
    const { notifyOrganizationChanged } = await import('./organizationChanges');
    const copiedOrgs = () => fetchMock.mock.calls
      .filter((c) => c[1]?.body)
      .map((c) => JSON.parse(c[1].body))
      .filter((b) => b.event === 'artifact_link_copied')
      .map((b) => b.properties.sso_organization_id);

    trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });
    await vi.waitFor(() => expect(copiedOrgs()).toEqual(['org-A']));

    getAccessToken.mockResolvedValue(tokenFor('org-B'));
    notifyOrganizationChanged('user-share');
    trackArtifactLinkCopied({ artifactId: 'a1', entry: 'viewer' });

    await vi.waitFor(() => expect(copiedOrgs()).toHaveLength(2));
    expect(copiedOrgs()).toEqual(['org-A', 'org-B']);
  });

  it('a file download sends no format', async () => {
    const fetchMock = mockFetch();
    const { trackArtifactDownloaded } = await importAnalytics();

    trackArtifactDownloaded({ artifactId: 'a1', entry: 'list', kind: 'file', format: 'pdf' });

    const event = await sentEvent(fetchMock, 'artifact_downloaded');
    expect(event.properties.kind).toBe('file');
    expect(event.properties).not.toHaveProperty('format');
  });
});

describe('onboarding and start events', () => {
  it('onboarding_row_clicked and onboarding_step_completed carry only the step and where it happened', async () => {
    const fetchMock = mockFetch();
    const { trackOnboardingRowClicked, trackOnboardingStepCompleted } = await importAnalytics();

    trackOnboardingRowClicked('bring-your-work');
    trackOnboardingStepCompleted('bring-your-work', 'checklist');

    expect((await sentEvent(fetchMock, 'onboarding_row_clicked')).properties).toMatchObject({ step_id: 'bring-your-work' });
    expect((await sentEvent(fetchMock, 'onboarding_step_completed')).properties)
      .toMatchObject({ step_id: 'bring-your-work', via: 'checklist' });
  });

  it('example_picked names the example and the list it was picked from', async () => {
    const fetchMock = mockFetch();
    const { trackExamplePicked } = await importAnalytics();

    trackExamplePicked('classic-snake-game', 'examples');

    expect((await sentEvent(fetchMock, 'example_picked')).properties)
      .toMatchObject({ example_id: 'classic-snake-game', list: 'examples' });
  });

  it('new_task_message_sent describes the message without quoting it', async () => {
    const fetchMock = mockFetch();
    const { trackNewTaskMessageSent, setStartVia } = await importAnalytics();

    const text = 'Summarize https://example.com/quarterly-report for the zebra committee';
    setStartVia('checklist');
    trackNewTaskMessageSent({
      text,
      attachments: 2,
      start: { start_kind: 'example', example_id: 'summarize-a-document-and-draft-my-reply', added_chars: 41 },
    });
    const body = await sentEvent(fetchMock, 'new_task_message_sent');

    expect(body.properties).toMatchObject({
      start_kind: 'example',
      example_id: 'summarize-a-document-and-draft-my-reply',
      via: 'checklist',
      attachments: 2,
      has_link: true,
      chars: text.length,
      added_chars: 41,
    });
    // No text, and no part of the link, rides on the event under any key.
    expect(JSON.stringify(body)).not.toMatch(/zebra|quarterly|example\.com/);
  });

  it('says a plain message has no link, and defaults the start to free text from the composer', async () => {
    const fetchMock = mockFetch();
    const { trackNewTaskMessageSent } = await importAnalytics();

    trackNewTaskMessageSent({ text: 'hello there', start: undefined });
    const body = await sentEvent(fetchMock, 'new_task_message_sent');

    expect(body.properties).toMatchObject({ start_kind: 'free_text', via: 'composer', attachments: 0, has_link: false, chars: 11 });
    expect(body.properties).not.toHaveProperty('example_id');
    expect(body.properties).not.toHaveProperty('added_chars');
  });

  it('reads a console handoff as the way in, without clearing it for the session event that follows', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackNewTaskMessageSent, trackAgentSessionStarted } = await importAnalytics();

    setEntryAttribution('console', 'own-work');
    trackNewTaskMessageSent({ text: 'x', start: { start_kind: 'own_work' } });
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [sent, session] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(sent.properties.via).toBe('console_link');
    expect(session.event).toBe('agent_session_started');
    expect(session.properties).toMatchObject({ entry_source: 'console', example_id: 'own-work' });
  });

  it('a checklist start set long ago is not carried onto a later message', async () => {
    const fetchMock = mockFetch();
    const { setStartVia, trackNewTaskMessageSent } = await importAnalytics();
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(5_000_000);
      setStartVia('checklist');
      now.mockReturnValue(5_000_000 + 61 * 1000);
      trackNewTaskMessageSent({ text: 'x', start: { start_kind: 'free_text' } });
    } finally {
      now.mockRestore();
    }

    expect((await sentEvent(fetchMock, 'new_task_message_sent')).properties.via).toBe('composer');
  });

  it('reads a link with a www. host and not a number or a file name', async () => {
    const fetchMock = mockFetch();
    const { trackNewTaskMessageSent } = await importAnalytics();
    const texts = ['see www.acme.com/report', 'about 1.5/2 of it', 'in report.v2/final'];
    texts.forEach((text) => trackNewTaskMessageSent({ text, start: undefined }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const links = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties.has_link);
    expect(links).toEqual([true, false, false]);
  });

  it('says which task mode the message went under and what became of its instruction', async () => {
    const fetchMock = mockFetch();
    const { trackNewTaskMessageSent } = await importAnalytics();

    trackNewTaskMessageSent({
      text: 'plan a birthday party',
      start: { start_kind: 'free_text' },
      taskMode: { task_mode: 'visualization', mode_line: 'replaced_example', example_placed: true },
    });
    trackNewTaskMessageSent({ text: 'next task', start: { start_kind: 'free_text' } });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [first, second] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties);
    expect(first).toMatchObject({ task_mode: 'visualization', mode_line: 'replaced_example', example_placed: true });
    expect(second).not.toHaveProperty('task_mode');
    expect(second).not.toHaveProperty('mode_line');
  });

  it('labels a send that goes out, and says so for one the app starts itself', async () => {
    const fetchMock = mockFetch();
    const { sendWithStartVia, trackNewTaskMessageSent } = await importAnalytics();

    await sendWithStartVia('app', async () => {
      trackNewTaskMessageSent({ text: 'Connect Gmail', start: undefined });
      return true;
    });

    expect((await sentEvent(fetchMock, 'new_task_message_sent')).properties.via).toBe('app');
  });

  it('does not leave its label for the next message when a send is refused or throws', async () => {
    const fetchMock = mockFetch();
    const { sendWithStartVia, trackNewTaskMessageSent } = await importAnalytics();

    await expect(sendWithStartVia('checklist', async () => false)).resolves.toBe(false);
    trackNewTaskMessageSent({ text: 'after a refusal', start: undefined });
    await expect(sendWithStartVia('app', async () => { throw new Error('owner only'); })).rejects.toThrow('owner only');
    trackNewTaskMessageSent({ text: 'after a throw', start: undefined });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const vias = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties.via);
    expect(vias).toEqual(['composer', 'composer']);
  });

  it('credits a console handoff\'s session to the example id its send carries', async () => {
    const fetchMock = mockFetch();
    const { setEntryAttribution, trackAgentSessionStarted } = await importAnalytics();

    setEntryAttribution('console', null, null);
    trackAgentSessionStarted({ exampleId: 'own-work' });
    setEntryAttribution('console', null, null);
    trackAgentSessionStarted();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const props = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties);
    expect(props[0]).toMatchObject({ entry_source: 'console', example_id: 'own-work' });
    expect(props[1]).toMatchObject({ entry_source: 'console', example_id: null });
  });

  it('keeps a start label that rides with the send, even after a refused second send cleared the pending one', async () => {
    const fetchMock = mockFetch();
    const { sendWithStartVia, setStartVia, trackNewTaskMessageSent } = await importAnalytics();

    // A second Enter mid-send is refused, which clears the pending label.
    await sendWithStartVia('checklist', async () => false);
    trackNewTaskMessageSent({ text: 'own work', start: { start_kind: 'own_work' }, startVia: 'checklist' });
    setStartVia('app');
    trackNewTaskMessageSent({ text: 'from the row', start: undefined, startVia: 'checklist' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const vias = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties.via);
    expect(vias).toEqual(['checklist', 'checklist']);
  });

  it('uses a checklist start once, so the next message is from the composer', async () => {
    const fetchMock = mockFetch();
    const { setStartVia, trackNewTaskMessageSent } = await importAnalytics();

    setStartVia('checklist');
    trackNewTaskMessageSent({ text: 'first', start: { start_kind: 'own_work' } });
    trackNewTaskMessageSent({ text: 'second', start: { start_kind: 'free_text' } });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const vias = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).properties.via);
    expect(vias).toEqual(['checklist', 'composer']);
  });
});

describe('Compare Models events', () => {
  const cost = { cost_a_usd: 0.02, cost_b_usd: 0.5, cost_total_usd: 0.52, cost_partial: false, tokens_a: 110, tokens_b: 900, cheaper_side: 'a' };

  it('compare_view_opened fires once per launch', async () => {
    const fetchMock = mockFetch();
    const { trackCompareViewOpened, trackComparisonFollowUpSent } = await importAnalytics();
    trackCompareViewOpened();
    trackCompareViewOpened();
    trackComparisonFollowUpSent('cmp-1', 'both', 1);
    await sentEvent(fetchMock, 'comparison_follow_up_sent');
    const opened = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).event).filter((e) => e === 'compare_view_opened');
    expect(opened).toHaveLength(1);
  });

  it('comparison_started names the models and the start, never the prompt or title', async () => {
    const fetchMock = mockFetch();
    const { trackComparisonStarted } = await importAnalytics();
    trackComparisonStarted(
      { id: 'cmp-1', title: 'A secret prompt', sourceProjectId: 'p-1', sides: [{ model: 'kimi', reasoningEffort: null }, { model: 'qwen', reasoningEffort: 'xhigh' }] },
      { fileCount: 2 },
    );
    const { properties } = await sentEvent(fetchMock, 'comparison_started');
    expect(properties).toMatchObject({
      comparison_id: 'cmp-1', model_a: 'kimi', model_b: 'qwen', effort_b: 'xhigh', from_project: true, file_count: 2,
    });
    expect(properties.effort_a).toBeUndefined();
    expect(JSON.stringify(properties)).not.toContain('secret');
  });

  it.each([
    ['the cheaper side wins', 'a', true],
    ['the dearer side wins', 'b', false],
    ['a tie', 'tie', undefined],
  ])('comparison_verdict_recorded carries both costs, and whether the cheaper side won, for %s', async (_case, winner, cheaperWon) => {
    const fetchMock = mockFetch();
    const { trackComparisonVerdictRecorded } = await importAnalytics();
    trackComparisonVerdictRecorded('cmp-1', { turnIndex: 0, winner, models: { a: 'kimi', b: 'qwen' }, changed: true, cost });
    const { properties } = await sentEvent(fetchMock, 'comparison_verdict_recorded');
    expect(properties).toMatchObject({ comparison_id: 'cmp-1', turn_index: 0, winner, changed: true, ...cost });
    expect(properties.cheaper_won).toBe(cheaperWon);
    expect(properties.winner_model).toBe(winner === 'a' ? 'kimi' : winner === 'b' ? 'qwen' : undefined);
  });

  it('comparison_continued says which side, whether it was the winner and the cheaper one', async () => {
    const fetchMock = mockFetch();
    const { trackComparisonContinued } = await importAnalytics();
    trackComparisonContinued('cmp-1', { side: 'a', models: { a: 'kimi', b: 'qwen' }, turns: 3, carriedAll: true, verdict: 'b', cost });
    const { properties } = await sentEvent(fetchMock, 'comparison_continued');
    expect(properties).toMatchObject({
      comparison_id: 'cmp-1', side: 'a', model: 'kimi', other_model: 'qwen', turns: 3, carried_all: true,
      chose_winner: false, chose_cheaper: true, ...cost,
    });
  });
});

describe('mid-task message events (ENG-4194)', () => {
  it('addon_added says who decided and from where, never the text', async () => {
    const fetchMock = mockFetch();
    const { trackAddonAdded } = await importAnalytics();
    trackAddonAdded('jev', 'send');
    const { properties } = await sentEvent(fetchMock, 'addon_added');
    expect(properties).toMatchObject({ decided_by: 'jev', via: 'send' });
  });

  it('addon_queued carries the reason', async () => {
    const fetchMock = mockFetch();
    const { trackAddonQueued } = await importAnalytics();
    trackAddonQueued('timeout');
    const { properties } = await sentEvent(fetchMock, 'addon_queued');
    expect(properties).toMatchObject({ reason: 'timeout' });
  });

  it('addon_overridden carries the direction, the outcome and who had decided', async () => {
    const fetchMock = mockFetch();
    const { trackAddonOverridden } = await importAnalytics();
    trackAddonOverridden('to_queue', 'withdrawn', 'jev');
    const { properties } = await sentEvent(fetchMock, 'addon_overridden');
    expect(properties).toMatchObject({ direction: 'to_queue', outcome: 'withdrawn', decided_by: 'jev' });
  });

  it('reports a reason it does not know as unknown, never the raw string', async () => {
    const fetchMock = mockFetch();
    const { trackAddonQueued, trackAddonOverridden } = await importAnalytics();
    trackAddonQueued('too_many');
    expect((await sentEvent(fetchMock, 'addon_queued')).properties.reason).toBe('too_many');
    fetchMock.mockClear();
    trackAddonQueued('something the server made up');
    expect((await sentEvent(fetchMock, 'addon_queued')).properties.reason).toBe('unknown');
    fetchMock.mockClear();
    trackAddonOverridden('to_task', 'free text', 'robot');
    expect((await sentEvent(fetchMock, 'addon_overridden')).properties).toMatchObject({ outcome: 'unknown', decided_by: 'jev' });
  });
});

describe('user menu developer links (ENG-4288)', () => {
  it.each([
    ['trackMenuApiKeysClicked', 'menu_api_keys_clicked'],
    ['trackMenuApiDocsClicked', 'menu_api_docs_clicked'],
  ])('%s sends %s on every click', async (fn, eventName) => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    const sent = () => fetchMock.mock.calls
      .map((c) => JSON.parse(c[1].body).event)
      .filter((event) => event === eventName).length;

    analytics[fn]();
    const event = await sentEvent(fetchMock, eventName);
    expect(event.properties.surface).toBe('desktop');
    analytics[fn]();
    await vi.waitFor(() => expect(sent()).toBe(2));
  });
});

describe('signup_landed (ENG-4288)', () => {
  it.each([
    ['desktop', 'desktop'],
    ['web', 'web'],
    // Anything unexpected reads as the web, never as free text.
    ['someone@example.com', 'web'],
  ])('sends from=%s as %s and nothing else about the person', async (from, expected) => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();

    analytics.trackSignupLanded(from);
    const event = await sentEvent(fetchMock, 'signup_landed');
    expect(event.properties.from).toBe(expected);
    expect(JSON.stringify(event.properties)).not.toContain('example.com');
  });
});

// The console's sign-in landing is graded from Cowork's arrival, so
// the arrival has to say which organization it was in, whether the account has
// been here before, and whether it found a composer at all.
describe('the console arrival and the sign-up landing carry what grading needs', () => {
  const ORG = { id: 'org-landing', name: 'Landing Co' };
  const signedInWeb = (sub = 'user-landing') => {
    hostState.isElectron = false;
    getAccessToken.mockResolvedValue(fakeJwt({ sub, email: 'p@example.com', activate_organization: ORG }));
  };
  // A first visit is kept in the tab (sessionStorage) for a reload; each case is a new tab.
  beforeEach(() => { window.sessionStorage.clear(); });
  afterEach(() => { hostState.isElectron = true; });

  it('composer_ready carries the session organization as both the SSO and the acting organization', async () => {
    signedInWeb();
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();

    trackComposerReady('console', null, false, 'sign-in');
    const event = await sentEvent(fetchMock, 'composer_ready');
    expect(event.properties).toMatchObject({
      entry_placement: 'sign-in',
      sso_organization_id: 'org-landing',
      acting_organization_id: 'org-landing',
    });
  });

  it('composer_ready says when the provider panel stood in for the composer', async () => {
    signedInWeb();
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();

    trackComposerReady('console', null, false, 'sign-in', { blocked: true });
    const event = await sentEvent(fetchMock, 'composer_ready');
    expect(event.properties.composer_blocked).toBe(true);
  });

  it.each([
    ['nothing of the account is in the browser', () => {}, true],
    ['the account used Cowork web here before', () => {
      window.localStorage.setItem('anton.settingsCache:subject:user-landing:organization:org-landing', '{}');
    }, false],
  ])('composer_ready says first_visit when %s', async (_label, arrange, expected) => {
    signedInWeb();
    arrange();
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();
    const { noteAccountVisit } = await import('./accountVisit');
    noteAccountVisit(fakeJwt({ sub: 'user-landing', activate_organization: ORG }));

    trackComposerReady('console', null, false, 'sign-in');
    const event = await sentEvent(fetchMock, 'composer_ready');
    expect(event.properties.first_visit).toBe(expected);
  });

  it('composer_ready says first_visit once: a later arrival in the same tab is not a first again', async () => {
    signedInWeb();
    let fetchMock = mockFetch();
    let analytics = await importAnalytics();
    let visit = await import('./accountVisit');
    visit.noteAccountVisit(fakeJwt({ sub: 'user-landing', activate_organization: ORG }));
    analytics.trackComposerReady('console', null, false, 'sign-in');
    expect((await sentEvent(fetchMock, 'composer_ready')).properties.first_visit).toBe(true);

    // The next console link opens a new page in the same tab.
    fetchMock = mockFetch();
    analytics = await importAnalytics();
    visit = await import('./accountVisit');
    visit.noteAccountVisit(fakeJwt({ sub: 'user-landing', activate_organization: ORG }));
    analytics.trackComposerReady('console', 'celestial-merge-2048', true, 'gallery');
    expect((await sentEvent(fetchMock, 'composer_ready')).properties.first_visit).toBe(false);
  });

  it('composer_ready leaves first_visit off when it was never decided for the account', async () => {
    signedInWeb();
    const fetchMock = mockFetch();
    const { trackComposerReady } = await importAnalytics();
    const { noteAccountVisit } = await import('./accountVisit');
    noteAccountVisit(fakeJwt({ sub: 'someone-else', activate_organization: ORG }));

    trackComposerReady('console', null, false, 'sign-in');
    const event = await sentEvent(fetchMock, 'composer_ready');
    expect(event.properties).not.toHaveProperty('first_visit');
  });

  it('signup_landed carries the organization and no first_visit', async () => {
    signedInWeb();
    const fetchMock = mockFetch();
    const { trackSignupLanded } = await importAnalytics();
    const { noteAccountVisit } = await import('./accountVisit');
    noteAccountVisit(fakeJwt({ sub: 'user-landing', activate_organization: ORG }));

    trackSignupLanded('web');
    const event = await sentEvent(fetchMock, 'signup_landed');
    expect(event.properties).toMatchObject({
      from: 'web', sso_organization_id: 'org-landing', acting_organization_id: 'org-landing',
    });
    expect(event.properties).not.toHaveProperty('first_visit');
  });
});

describe('next steps under an answer', () => {
  const count = (fetchMock, eventName) => fetchMock.mock.calls
    .filter((c) => c[1]?.body)
    .map((c) => JSON.parse(c[1].body).event)
    .filter((event) => event === eventName).length;

  it('next_steps_shown names the result kind and the steps, once per answer', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackNextStepsShown('t1:m:a1', { resultKind: 'research', steps: ['make_page', 'schedule'] });
    const event = await sentEvent(fetchMock, 'next_steps_shown');
    expect(event.properties).toMatchObject({ result_kind: 'research', steps: ['make_page', 'schedule'] });

    analytics.trackNextStepsShown('t1:m:a1', { resultKind: 'research', steps: ['make_page', 'schedule'] });
    analytics.trackNextStepsShown('t1:m:a2', { resultKind: 'file', steps: ['another_file'] });
    await vi.waitFor(() => expect(count(fetchMock, 'next_steps_shown')).toBe(2));
  });

  it('sends nothing for an answer with no steps', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackNextStepsShown('t1:m:empty', { resultKind: 'other', steps: [] });
    analytics.trackNextStepClicked({ step: 'make_page', resultKind: 'table', position: 0 });
    await sentEvent(fetchMock, 'next_step_clicked');
    expect(count(fetchMock, 'next_steps_shown')).toBe(0);
  });

  it('next_step_clicked carries the step, the result kind and its place in the row', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackNextStepClicked({ step: 'schedule', resultKind: 'research', position: 1 });
    const event = await sentEvent(fetchMock, 'next_step_clicked');
    expect(event.properties).toMatchObject({ step: 'schedule', result_kind: 'research', position: 1 });
  });
});

describe('finished tasks on Home', () => {
  it('names its task on every event, so a turn sent after a click joins it', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackContinueShown('conv-9', { state: 'answer', ageDays: 1 });
    analytics.trackContinueClicked('conv-9', { action: 'open', state: 'answer' });
    expect((await sentEvent(fetchMock, 'home_continue_shown')).properties).toMatchObject({ conversation_id: 'conv-9', state: 'answer', age_days: 1 });
    expect((await sentEvent(fetchMock, 'home_continue_clicked')).properties).toMatchObject({ conversation_id: 'conv-9', action: 'open', state: 'answer' });
  });

  it('leaves out a client placeholder id, which matches nothing on the server', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackContinueClicked('tmp-123', { state: 'answer' });
    const event = await sentEvent(fetchMock, 'home_continue_clicked');
    expect(event.properties.conversation_id).toBeUndefined();
  });
});

describe('offers of the desktop app on the web', () => {
  it('desktop_offer_shown names the feature, the entry and what the main button does', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackDesktopOfferShown({ feature: 'local_folder', entry: 'chat_context' });
    const event = await sentEvent(fetchMock, 'desktop_offer_shown');
    expect(event.properties).toMatchObject({ feature: 'local_folder', entry: 'chat_context', offer: 'download' });
    expect(event.properties).not.toHaveProperty('connector_id');
  });

  it('desktop_offer_download_clicked carries the connector and the download link tag', async () => {
    const fetchMock = mockFetch();
    const analytics = await importAnalytics();
    analytics.trackDesktopOfferDownloadClicked({ feature: 'connector', entry: 'connector_directory', connectorId: 'jira' });
    const event = await sentEvent(fetchMock, 'desktop_offer_download_clicked');
    expect(event.properties).toMatchObject({
      feature: 'connector', entry: 'connector_directory', connector_id: 'jira', from: 'cowork-web-connector',
    });
  });
});

describe("Cowork's own screens", () => {
  const sentNames = (fetchMock) => fetchMock.mock.calls.filter((c) => c[1]?.body).map((c) => JSON.parse(c[1].body).event);

  it('sends each screen opening once per launch, and nothing for other routes', async () => {
    const fetchMock = mockFetch();
    const { trackViewOpened, trackTaskOpened } = await importAnalytics();
    for (const route of ['projects', 'projects', 'scheduled', 'artifacts', 'artifacts', 'home', 'task', 'channels']) trackViewOpened(route);
    trackTaskOpened('sidebar');
    await sentEvent(fetchMock, 'task_opened');
    await sentEvent(fetchMock, 'artifacts_view_opened');
    const names = sentNames(fetchMock);
    expect(names.filter((e) => e === 'projects_view_opened')).toHaveLength(1);
    expect(names.filter((e) => e === 'scheduled_view_opened')).toHaveLength(1);
    expect(names.filter((e) => e === 'artifacts_view_opened')).toHaveLength(1);
    expect(names.filter((e) => e.endsWith('_view_opened'))).toHaveLength(3);
  });

  it("counts one scheduled task's page as Scheduled, once with the list", async () => {
    const fetchMock = mockFetch();
    const { trackViewOpened } = await importAnalytics();
    trackViewOpened('schedule-detail');
    await sentEvent(fetchMock, 'scheduled_view_opened');
    for (const route of ['scheduled', 'schedule-detail', 'projects']) trackViewOpened(route);
    await sentEvent(fetchMock, 'projects_view_opened');
    expect(sentNames(fetchMock).filter((e) => e === 'scheduled_view_opened')).toHaveLength(1);
  });

  it('counts a screen again for the next account after an account switch', async () => {
    const fetchMock = mockFetch();
    const { trackViewOpened, resetDeviceIdentity } = await importAnalytics();
    trackViewOpened('projects');
    await sentEvent(fetchMock, 'projects_view_opened');
    resetDeviceIdentity();
    trackViewOpened('projects');
    await vi.waitFor(() => expect(sentNames(fetchMock).filter((e) => e === 'projects_view_opened')).toHaveLength(2));
  });

  it('project_created carries where it started and counts, never the name', async () => {
    const fetchMock = mockFetch();
    const { trackProjectCreated } = await importAnalytics();
    trackProjectCreated({ from: 'projects_page', fileCount: 3, hasInstructions: true, ownFolder: false, name: 'Secret plan' });
    const { properties } = await sentEvent(fetchMock, 'project_created');
    expect(properties).toMatchObject({ from: 'projects_page', file_count: 3, has_instructions: true, own_folder: false });
    expect(JSON.stringify(properties)).not.toContain('Secret plan');
  });

  it('project_created and schedule_created file an unknown start or cadence as other', async () => {
    const fetchMock = mockFetch();
    const { trackProjectCreated, trackScheduleCreated } = await importAnalytics();
    trackProjectCreated({ from: 'somewhere' });
    trackScheduleCreated({ from: 'chat_agent', cadence: 'every full moon' });
    expect((await sentEvent(fetchMock, 'project_created')).properties).toMatchObject({ from: 'other', file_count: 0, has_instructions: false });
    expect((await sentEvent(fetchMock, 'schedule_created')).properties).toMatchObject({ from: 'other', cadence: 'other' });
  });

  it('schedule_created names the start and the cadence', async () => {
    const fetchMock = mockFetch();
    const { trackScheduleCreated } = await importAnalytics();
    trackScheduleCreated({ from: 'answer', cadence: 'weekdays' });
    expect((await sentEvent(fetchMock, 'schedule_created')).properties).toMatchObject({ from: 'answer', cadence: 'weekdays' });
  });

  it('settings events carry the section, where Settings was opened from, and a setting name only', async () => {
    const fetchMock = mockFetch();
    const { trackSettingsOpened, trackSettingsSectionViewed, trackSettingsChanged } = await importAnalytics();
    trackSettingsOpened({ section: 'agent', from: 'nav' });
    trackSettingsOpened({ section: null, from: 'mystery' });
    trackSettingsSectionViewed('usage');
    trackSettingsSectionViewed(null);
    trackSettingsChanged('agent', ['planningModel', 'planningModel', 'decisionModelApiKey', '']);
    await vi.waitFor(() => expect(sentNames(fetchMock).filter((e) => e === 'setting_changed')).toHaveLength(2));
    const bodies = fetchMock.mock.calls.filter((c) => c[1]?.body).map((c) => JSON.parse(c[1].body));
    expect(bodies.filter((b) => b.event === 'settings_opened').map((b) => b.properties)).toEqual([
      expect.objectContaining({ section: 'agent', from: 'nav' }),
      expect.objectContaining({ section: 'list', from: 'other' }),
    ]);
    expect(bodies.filter((b) => b.event === 'settings_section_viewed').map((b) => b.properties.section)).toEqual(['usage']);
    expect(bodies.filter((b) => b.event === 'setting_changed').map((b) => b.properties.setting)).toEqual(['planningModel', 'decisionModelApiKey']);
  });

  it('task_opened names where the chat was opened from', async () => {
    const fetchMock = mockFetch();
    const { trackTaskOpened } = await importAnalytics();
    trackTaskOpened('artifact');
    expect((await sentEvent(fetchMock, 'task_opened')).properties).toMatchObject({ from: 'artifact' });
  });
});
