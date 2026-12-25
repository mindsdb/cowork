import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mutable host mock so tests can flip isWeb (`revealSettingKey` gates on it).
// In this happy-dom env the real host already reports isWeb=true, so the
// default matches what the other suites in this file always ran under; only
// `host` is replaced, every other export passes through.
const hostMock = vi.hoisted(() => ({
  isWeb: true,
  isElectron: false,
  getApiOrigin: () => 'http://127.0.0.1:26866',
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: hostMock,
}));

const setAntonInstallId = vi.hoisted(() => vi.fn());
vi.mock('./lib/analytics', () => ({ setAntonInstallId }));

// The boundary reloads the document for real; this suite is about what authFetch
// hands back to its caller, not about the navigation that follows.
const transitionMock = vi.hoisted(() => ({ prepareForOrganizationReload: vi.fn() }));
vi.mock('./lib/organizationTransition', () => transitionMock);

import { fetchProjects, fetchProjectsStrict, authFetch, fetchRecommendedModels, fetchSettings, testProviders, updateSettings, revealSettingKey, revealInferenceKey, streamNewSession, streamMessage, fetchHealth, fetchInFlightList, cancelResponse, cancelScratchpad, fetchHubUsage, fetchHubWorkspaces, getDeletionRequest, requestAccountDeletion, fetchArtifactStatus, listProjectFiles, fetchMemory, fetchMemoryCapabilities, resetMemory, fetchSession, validateAndSaveConnector, deleteArtifact, publishArtifact, updateArtifact, unpublishArtifact, deleteProject, writeProjectFile, uploadProjectFiles, uploadAttachments, uploadSkillFile, deleteProjectFile, deleteConversationTurn, deleteConversation, deleteAttachment, mountProjectFilePreview, listSharedProjectFiles, SHORT_REQUEST_TIMEOUT_MS, CONNECTIONS_VAULT_KEEP, SHAREPOINT_UNAVAILABLE_MESSAGE, createSharePointConnection, editSharePointConnection, listSharePointLibraries, listSharePointChildren, importSharePointFiles, listConversationFolders, addConversationFolder, removeConversationFolder, listConversationFolderFiles, voiceOperate, voiceConsult, voiceConsultOutcome, voiceExtract, voiceAntonEpoch, extractBody, EXTRACT_LIMITS, operatorRound, decide, toolCallsOf, readBrowserApproveSteps, voiceNext } from './api';
import { onZdrRefusal } from './lib/voice/zdrVoice';
import { MODEL_ROUTER_ID } from './lib/modelCatalog';
import { setOrgMode } from '../lib/orgMode';
import { changeLocale } from '../lib/i18n';
import { __resetOrganizationRequestBoundaryForTests } from './lib/organizationRequestBoundary';

const jsonRes = (body, ok = true, status = 200) => ({
  ok,
  status,
  headers: { get: () => 'application/json' },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const ORGANIZATION_A = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

function accessToken(organizationId) {
  const payload = btoa(JSON.stringify({
    sub: 'user-1',
    activate_organization: { id: organizationId },
  })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `header.${payload}.signature`;
}

describe('authFetch organization boundary', () => {
  beforeEach(() => {
    __resetOrganizationRequestBoundaryForTests();
    hostMock.isWeb = true;
    hostMock.getAccessToken.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the document organization beside the browser bearer', async () => {
    hostMock.getAccessToken.mockResolvedValue(accessToken(ORGANIZATION_A));
    const fetch = vi.fn(async () => jsonRes({ ok: true }));
    vi.stubGlobal('fetch', fetch);

    await authFetch('/api/v1/projects');

    expect(fetch).toHaveBeenCalledWith('/api/v1/projects', {
      headers: {
        'X-Cowork-UI-Locale': 'en',
        Authorization: expect.stringMatching(/^Bearer /),
        'X-Cowork-Expected-Organization-Id': ORGANIZATION_A,
      },
    });
  });

  /*
   * The throw is what stops a caller reading a body scoped to an organization
   * this document did not start in. Returning the response would let every
   * existing `!res.ok` branch render the rejection as ordinary data.
   */
  it('refuses to return a response the server marked for reload', async () => {
    hostMock.getAccessToken.mockResolvedValue(accessToken(ORGANIZATION_A));
    const rejected = {
      ...jsonRes({ code: 'organization_reload_required' }, false, 409),
      headers: new Headers({ 'X-Cowork-Organization-Reload': 'required' }),
    };
    vi.stubGlobal('fetch', vi.fn(async () => rejected));

    await expect(authFetch('/api/v1/projects'))
      .rejects.toThrow('The active organization changed; reload required');
  });
});

describe('conversation working folders', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('calls the four folder routes with the ids encoded', async () => {
    const fetchMock = vi.fn(async () => jsonRes({ folders: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await listConversationFolders('chat 1');
    await addConversationFolder('chat 1', '/Users/x/docs');
    await removeConversationFolder('chat 1', 'f/1');
    await listConversationFolderFiles('chat 1', 'f/1');

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      String(url).replace('http://127.0.0.1:26866/api/v1', ''),
      init?.method || 'GET',
      init?.body,
    ]);
    expect(calls).toEqual([
      ['/conversations/chat%201/folders', 'GET', undefined],
      ['/conversations/chat%201/folders', 'POST', JSON.stringify({ path: '/Users/x/docs' })],
      ['/conversations/chat%201/folders/f%2F1', 'DELETE', undefined],
      ['/conversations/chat%201/folders/f%2F1/files', 'GET', undefined],
    ]);
  });

  it('throws the server refusal text so the card can show it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(
      { detail: "Choose a folder that does not hold Cowork's own data" }, false, 400,
    )));

    await expect(addConversationFolder('chat-1', '/Users/x/.cowork')).rejects.toMatchObject({
      message: "Choose a folder that does not hold Cowork's own data",
      status: 400,
    });
  });
});

describe('memory reset', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads whether the server offers a reset', async () => {
    const fetchMock = vi.fn(async () => jsonRes({ canReset: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMemoryCapabilities()).resolves.toEqual({ canReset: true });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/v1/memory/capabilities');
  });

  it('takes a server without the route as offering no reset', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404)));

    await expect(fetchMemoryCapabilities()).resolves.toEqual({ canReset: false });
  });

  it('lets any other failure reach the caller', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ detail: 'boom' }, false, 500)));

    await expect(fetchMemoryCapabilities()).rejects.toMatchObject({ status: 500 });
  });

  it('removes the whole memory with one DELETE', async () => {
    const fetchMock = vi.fn(async () => jsonRes({ removed: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(resetMemory()).resolves.toEqual({ removed: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/v1/memory/all');
    expect(init.method).toBe('DELETE');
  });
});

describe('listProjectFiles mutation refresh', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('supersedes a coalesced pre-mutation request with a fresh generation', async () => {
    let resolveStaleFetch;
    let resolveFreshFetch;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveStaleFetch = resolve;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFreshFetch = resolve;
      }));
    vi.stubGlobal('fetch', fetchMock);

    const stale = listProjectFiles('billing-force-fresh-test');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const fresh = listProjectFiles('billing-force-fresh-test', { forceFresh: true });
    const joinedFresh = listProjectFiles('billing-force-fresh-test');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Settling the superseded request must neither satisfy new callers nor
    // remove the fresh generation from the single-flight map.
    resolveStaleFetch(jsonRes({ files: [{ path: '.anton/anton.md', synthetic: false }] }));
    await stale;
    const joinedAfterStaleSettles = listProjectFiles('billing-force-fresh-test');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const freshBody = { files: [{ path: '.anton/anton.md', synthetic: true }] };
    resolveFreshFetch(jsonRes(freshBody));
    await expect(Promise.all([fresh, joinedFresh, joinedAfterStaleSettles]))
      .resolves.toEqual([freshBody, freshBody, freshBody]);
  });

  it('uses the same fresh generation boundary for memory reads', async () => {
    let resolveStaleMemory;
    let resolveFreshMemory;
    let memoryCalls = 0;
    const project = { id: 'memory-race-project', name: 'billing' };
    const fetchMock = vi.fn((url) => {
      const href = String(url);
      if (href.includes('/memory/')) {
        memoryCalls += 1;
        return new Promise((resolve) => {
          if (memoryCalls === 1) resolveStaleMemory = resolve;
          else resolveFreshMemory = resolve;
        });
      }
      if (href.includes('/projects/')) return Promise.resolve(jsonRes([project]));
      throw new Error(`Unexpected request: ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const stale = fetchMemory(project);
    await vi.waitFor(() => expect(memoryCalls).toBe(1));
    const fresh = fetchMemory(project, { forceFresh: true });
    const joinedFresh = fetchMemory(project);
    await vi.waitFor(() => expect(memoryCalls).toBe(2));

    resolveStaleMemory(jsonRes([{
      scope: 'project', project_id: project.id, category: 'rules', content: 'old',
    }]));
    await stale;
    const joinedAfterStaleSettles = fetchMemory(project);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(memoryCalls).toBe(2);

    resolveFreshMemory(jsonRes([{
      scope: 'project', project_id: project.id, category: 'rules', content: 'new',
    }]));
    const results = await Promise.all([fresh, joinedFresh, joinedAfterStaleSettles]);
    expect(results.map((result) => result.sections[0].files[0].content))
      .toEqual(['new', 'new', 'new']);
  });
});

// The `refresh` flag is the whole mechanism behind "a top-up unlocks paid
// models without restarting the app" (ENG-1001): it's what makes the server
// bypass its 5-minute MindsHub cache. A typo in the query string would leave
// the feature silently inert — every call would still return 200, just with
// the cached `enabled` map — so the URL is worth pinning.

describe('fetchRecommendedModels', () => {
  let calls;

  beforeEach(() => {
    calls = [];
    // tests/setup-env.ts denies network by making fetch throw, so each test
    // installs its own.
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ recommendedModels: { 'minds-cloud': ['sonnet'] } }),
      };
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('omits the query string by default, staying cache-eligible', async () => {
    await fetchRecommendedModels();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/settings/recommended-models');
    expect(calls[0]).not.toContain('refresh');
  });

  it('asks the server to bypass its cache when refresh is set', async () => {
    await fetchRecommendedModels({ refresh: true });
    expect(calls[0]).toContain('/settings/recommended-models?refresh=true');
  });

  it('forces only the MindsHub leg for the availability triggers', async () => {
    await fetchRecommendedModels({ refresh: true, scope: 'minds' });
    expect(calls[0]).toContain('/settings/recommended-models?refresh=true&refresh_scope=minds');
  });

  it('forces every leg for a picker open', async () => {
    await fetchRecommendedModels({ refresh: true, scope: 'all' });
    expect(calls[0]).not.toContain('refresh_scope');
  });

  it('remembers whether the server honors the narrow scope, from the response', async () => {
    const { serverHonorsRefreshScope } = await import('./lib/modelRefresh');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ refreshScopes: ['all', 'minds'] }) })));
    await fetchRecommendedModels({ refresh: true });
    expect(serverHonorsRefreshScope('minds')).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ recommendedModels: {} }) })));
    await fetchRecommendedModels({ refresh: true });
    expect(serverHonorsRefreshScope('minds')).toBe(false);
  });

  it('returns the parsed body', async () => {
    const data = await fetchRecommendedModels({ refresh: true });
    expect(data.recommendedModels['minds-cloud']).toEqual(['sonnet']);
  });

  it('returns null on failure so callers keep the lists they have', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await fetchRecommendedModels({ refresh: true })).toBeNull();
  });
});

/* App keeps retrying a MindsHub list the server marked as stored, so the
   settings load has to carry the marker, and a save must never send it. */
describe('fetchSettings carries where the MindsHub list came from', () => {
  afterEach(() => vi.unstubAllGlobals());

  const stub = (recommended) => {
    const puts = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      const u = String(url);
      if (u.includes('/settings/recommended-models')) return jsonRes(recommended);
      if (method === 'PUT' && u.endsWith('/settings/')) {
        puts.push(JSON.parse(options.body).values);
        return jsonRes({ updated: [] });
      }
      if (method === 'GET' && u.endsWith('/settings/')) return jsonRes([{ key: 'nav_title', value: 'Cowork' }]);
      return jsonRes({});
    }));
    return puts;
  };

  it('marks a stored list "stored" and a live one "live"', async () => {
    stub({ recommendedModels: { 'minds-cloud': ['sonnet'] }, mindsCatalog: 'stored' });
    expect((await fetchSettings()).mindsCatalog).toBe('stored');
    stub({ recommendedModels: { 'minds-cloud': ['sonnet'] }, mindsCatalog: 'live' });
    expect((await fetchSettings()).mindsCatalog).toBe('live');
  });

  it('never writes the marker back to the server', async () => {
    const puts = stub({ recommendedModels: { 'minds-cloud': ['sonnet'] }, mindsCatalog: 'stored' });
    const settings = await fetchSettings();
    await updateSettings({ ...settings, mindsCatalog: 'live', navTitle: 'Renamed' });
    expect(puts).toHaveLength(1);
    expect(Object.keys(puts[0])).toEqual(['nav_title']);
  });
});

describe('testProviders', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes the probe refusal reasons through as the sidecar sent them', async () => {
    const body = {
      providerStatus: { 'minds-cloud': 'fail' },
      providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
      providerStatusReasons: { 'minds-cloud': { code: 'rate_limited', resetAt: null } },
    };
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes(body)));
    expect(await testProviders([{ type: 'minds-cloud' }])).toEqual(body);
  });

  it('answers a failed request with every result map empty, the reasons included', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const result = await testProviders([{ type: 'minds-cloud' }]);
    expect(result).toMatchObject({ providerStatus: {}, providerStatusDetails: {}, providerStatusReasons: {} });
    expect(result.error).toBeTruthy();
  });
});

/* The server's `relUrl` is relative to `/api/v1`; dropping `/v1` 404s the iframe. */
describe('mountProjectFilePreview', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('points the iframe url at the preview-asset route under /api/v1', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({
      token: 'tok', entry: 'report.html', relUrl: '/projects/preview-asset/tok/report.html',
    })));
    const res = await mountProjectFilePreview('acme', 'report.html');
    expect(res.url).toBe('http://127.0.0.1:26866/api/v1/projects/preview-asset/tok/report.html');
  });
});

// ENG-1126: a settings save is one atomic bulk write, not a per-key PUT loop —
// so a partial failure can't leave the DB half-saved.
describe('updateSettings', () => {
  let calls;

  beforeEach(() => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      calls.push({ url: String(url), method, body: options.body });
      const u = String(url);
      if (method === 'PUT' && u.endsWith('/settings/')) return jsonRes({ updated: ['greeting', 'tone'] });
      if (method === 'GET' && u.endsWith('/settings/')) return jsonRes([]);
      if (u.includes('/settings/validate')) return jsonRes({ configReady: true, configError: null });
      return jsonRes({});
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('sends every changed key in a single bulk PUT, not one PUT per key', async () => {
    await updateSettings({ greeting: 'a brand new greeting', tone: 'formal' });

    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].url.endsWith('/api/v1/settings/')).toBe(true);

    const body = JSON.parse(puts[0].body);
    expect(body.values.greeting).toBe('a brand new greeting');
    expect(body.values.tone).toBe('formal');

    // No per-key PUT (e.g. /settings/greeting) — that path is what could half-write.
    expect(puts.some((c) => /\/settings\/\w/.test(c.url))).toBe(false);
  });

  it('throws a single failure when the bulk write is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      if ((options.method || 'GET') === 'PUT') return jsonRes({ detail: 'bad value' }, false, 400);
      return jsonRes({});
    }));
    await expect(updateSettings({ greeting: 'x' })).rejects.toThrow(/Failed to save settings/);
  });
});

// App merges every settings read into its state. A read that settled after a
// later write would put the pre-write value back once the editor's draft clears.
describe('settings reads and writes settle in the order they started', () => {
  // A request left held after a failure would block the shared settings lock
  // for every later test in this file.
  let releaseFirstRead;
  let releaseWrite;
  afterEach(() => {
    releaseFirstRead?.();
    releaseWrite?.();
    releaseFirstRead = undefined;
    releaseWrite = undefined;
    vi.unstubAllGlobals();
  });

  it('settles a read started before a write first, with the pre-write value', async () => {
    let stored = 'Hello';
    const methods = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      const u = String(url);
      methods.push(method);
      if (method === 'PUT' && u.endsWith('/settings/')) {
        stored = JSON.parse(options.body).values.nav_title;
        return jsonRes({ updated: ['nav_title'] });
      }
      if (method === 'GET' && u.endsWith('/settings/')) {
        if (!releaseFirstRead) await new Promise((resolve) => { releaseFirstRead = resolve; });
        return jsonRes([{ key: 'nav_title', value: stored }]);
      }
      return jsonRes({});
    }));

    const settled = [];
    const read = fetchSettings().then((s) => { settled.push('read'); return s; });
    const write = updateSettings({ navTitle: 'Hello World' }).then((r) => { settled.push('write'); return r; });
    await vi.waitFor(() => expect(releaseFirstRead).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(methods).not.toContain('PUT');

    releaseFirstRead();
    const [readResult, writeResult] = await Promise.all([read, write]);
    expect(settled).toEqual(['read', 'write']);
    expect(readResult.navTitle).toBe('Hello');
    expect(writeResult.settings.navTitle).toBe('Hello World');
    expect(stored).toBe('Hello World');
  });

  it('settles a write started before a read first, so the read sees the written value', async () => {
    let stored = 'Hello';
    const methods = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      const u = String(url);
      methods.push(method);
      if (method === 'PUT' && u.endsWith('/settings/')) {
        if (!releaseWrite) await new Promise((resolve) => { releaseWrite = resolve; });
        stored = JSON.parse(options.body).values.nav_title;
        return jsonRes({ updated: ['nav_title'] });
      }
      if (method === 'GET' && u.endsWith('/settings/')) return jsonRes([{ key: 'nav_title', value: stored }]);
      return jsonRes({});
    }));
    await fetchSettings();
    methods.length = 0;

    const settled = [];
    const write = updateSettings({ navTitle: 'Hello World' }).then((r) => { settled.push('write'); return r; });
    const read = fetchSettings().then((s) => { settled.push('read'); return s; });
    await vi.waitFor(() => expect(releaseWrite).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(methods).toEqual(['PUT']);

    releaseWrite();
    const [, readResult] = await Promise.all([write, read]);
    expect(settled).toEqual(['write', 'read']);
    expect(readResult.navTitle).toBe('Hello World');
  });
});

/* The app reads Approve browser steps fresh before it approves a held step,
   with the server's stamp of when approvals last went off. A card's Skip
   approvals then writes the switch whatever this tab last read, so the
   server stamps that time past the card. */
describe('readBrowserApproveSteps, and the switch it reads', () => {
  let stored;
  let puts;
  beforeEach(() => {
    stored = { browser_approve_steps: 'false', browser_approve_steps_off_at: '1700000000123' };
    puts = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      const u = String(url);
      if (method === 'PUT' && u.endsWith('/settings/')) {
        const { values } = JSON.parse(options.body);
        puts.push(values);
        Object.assign(stored, values);
        return jsonRes({ updated: Object.keys(values) });
      }
      if (method === 'GET' && u.endsWith('/settings/')) {
        return jsonRes(Object.entries(stored).map(([key, value]) => ({ key, value })));
      }
      return jsonRes({});
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads whether approvals are on and when they last went off, by the server', async () => {
    expect(await readBrowserApproveSteps()).toEqual({ asks: false, offAtMs: 1_700_000_000_123 });
    stored.browser_approve_steps = 'true';
    expect(await readBrowserApproveSteps()).toEqual({ asks: true, offAtMs: 1_700_000_000_123 });
    // A server that doesn't stamp it.
    delete stored.browser_approve_steps_off_at;
    expect(await readBrowserApproveSteps()).toEqual({ asks: true, offAtMs: null });
  });

  it('is null when the settings cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await readBrowserApproveSteps()).toBeNull();
  });

  /* This tab read approvals off; the person turned them off again from a
     card after another device turned them on and off. The write still goes,
     so the server stamps the new time; the stamp itself is never written. */
  it('writes approvals off even when this tab already reads them off, and never the stamp', async () => {
    await fetchSettings();
    await updateSettings({ browserApproveSteps: false, browserApproveStepsOffAt: 5 });
    expect(puts).toEqual([{ browser_approve_steps: 'false' }]);
    expect(stored.browser_approve_steps_off_at).toBe('1700000000123');
  });

  it('reads after a save started before it', async () => {
    await fetchSettings();
    const save = updateSettings({ browserApproveSteps: true });
    const read = readBrowserApproveSteps();
    expect(await read).toEqual({ asks: true, offAtMs: 1_700_000_000_123 });
    await save;
  });
});

// A MindsHub key the user typed must not be stored by the sidecar at all. The
// Settings form writes it twice from one keystroke — the `minds_api_key` row
// and the raw value inside the provider card — so both halves have to be
// diverted. `providers_json` is a plain column nothing encrypts, which makes
// the second half the one that actually leaves a readable key on disk.
describe('updateSettings — a user-supplied MindsHub key never reaches the server', () => {
  let calls;

  const withElectronHost = (impl) => {
    hostMock.isElectron = true;
    hostMock.isWeb = false;
    hostMock.mindshubSetUserKey = vi.fn(impl);
  };

  beforeEach(() => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      calls.push({ url: String(url), method, body: options.body });
      const u = String(url);
      if (method === 'PUT' && u.endsWith('/settings/')) return jsonRes({ updated: [] });
      if (method === 'GET' && u.endsWith('/settings/')) return jsonRes([]);
      if (u.includes('/settings/validate')) return jsonRes({ configReady: true, configError: null });
      return jsonRes({});
    }));
  });

  afterEach(() => {
    hostMock.isElectron = false;
    hostMock.isWeb = true;
    delete hostMock.mindshubSetUserKey;
    vi.unstubAllGlobals();
  });

  const patch = {
    mindsApiKey: 'mdb_typed_by_hand',
    providers: [{ type: 'minds-cloud', apiKey: 'mdb_typed_by_hand', isDefault: true }],
  };

  it('hands the key to main and strips both copies from the write', async () => {
    withElectronHost(async () => ({ ok: true, supported: true }));

    await updateSettings(patch);

    expect(hostMock.mindshubSetUserKey).toHaveBeenCalledWith('mdb_typed_by_hand');
    const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/settings/'));
    const body = JSON.parse(put.body);
    expect(body.values.minds_api_key).toBeUndefined();
    // The card survives, masked — the same shape the server returns on read.
    expect(JSON.parse(body.values.providers_json)[0].apiKey).toBe('***');
    // The clinching assertion: the raw value is nowhere in what we sent.
    expect(put.body).not.toContain('mdb_typed_by_hand');
  });

  it('leaves the other provider cards untouched', async () => {
    withElectronHost(async () => ({ ok: true, supported: true }));

    await updateSettings({
      mindsApiKey: 'mdb_typed_by_hand',
      providers: [
        { type: 'minds-cloud', apiKey: 'mdb_typed_by_hand' },
        { type: 'anthropic', apiKey: 'sk-ant-users-own' },
      ],
    });

    const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/settings/'));
    const cards = JSON.parse(JSON.parse(put.body).values.providers_json);
    expect(cards.find((c) => c.type === 'anthropic').apiKey).toBe('sk-ant-users-own');
  });

  it('fails the save rather than writing the key when main cannot store it', async () => {
    // Falling through to the settings write here would put the key on disk,
    // which is the exact outcome this path exists to prevent.
    withElectronHost(async () => ({ ok: false, supported: true, reason: 'keychain locked' }));

    await expect(updateSettings(patch)).rejects.toThrow(/keychain locked/);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('web keeps writing the key as a setting — there is no main process to route it to', async () => {
    hostMock.isElectron = false;
    hostMock.isWeb = true;
    // What the real host returns with no bridge behind it.
    hostMock.mindshubSetUserKey = vi.fn(async () => ({ ok: false, supported: false }));

    await updateSettings(patch);

    const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/settings/'));
    expect(JSON.parse(put.body).values.minds_api_key).toBe('mdb_typed_by_hand');
  });
});

// ENG-1632 tombstones: a `null` in the patch clears the stored row (DELETE)
// so the server's enabled-aware resolution governs the key again. The DELETEs
// must run BEFORE the bulk PUT — the PUT repoints providers, and a repointed
// provider whose old model row survives a failed DELETE misroutes every turn
// with no retry path (the next save's repoint guard sees a matching provider
// and never re-attempts the DELETE).
describe('updateSettings — tombstones (ENG-1632)', () => {
  let calls;

  // Seed _lastFetchedSettings (the tombstone gate requires the key to have
  // been served) by running a real fetchSettings against stubbed rows.
  const seed = async (deleteImpl) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET';
      const u = String(url);
      calls.push({ url: u, method, body: options.body });
      if (method === 'DELETE') return deleteImpl(u);
      if (method === 'PUT' && u.endsWith('/settings/')) return jsonRes({ updated: [] });
      if (method === 'GET' && u.endsWith('/settings/')) {
        return jsonRes([
          { key: 'planning_model', value: 'claude-opus-4-8', is_sensitive: false, is_set: true },
          { key: 'planning_provider', value: 'anthropic', is_sensitive: false, is_set: true },
        ]);
      }
      return jsonRes({});
    }));
    await fetchSettings();
    calls = [];
  };

  afterEach(() => vi.unstubAllGlobals());

  it('runs the DELETE before the bulk PUT and never PUTs a null', async () => {
    await seed(() => jsonRes({ ok: true }));
    await updateSettings({ planningModel: null, planningProvider: 'minds-cloud' });

    const del = calls.findIndex((c) => c.method === 'DELETE' && c.url.includes('/settings/planning_model'));
    const put = calls.findIndex((c) => c.method === 'PUT' && c.url.endsWith('/settings/'));
    expect(del).toBeGreaterThanOrEqual(0);
    expect(put).toBeGreaterThanOrEqual(0);
    expect(del).toBeLessThan(put);
    expect(JSON.parse(calls[put].body).values).not.toHaveProperty('planning_model');
  });

  it('skips 404 (no row) and 400 (old server) and still saves', async () => {
    await seed(() => jsonRes({ detail: 'not found' }, false, 404));
    const res = await updateSettings({ planningModel: null, planningProvider: 'minds-cloud' });
    expect(res.status).toBe('ok');
    expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/settings/'))).toBe(true);
  });

  it('a 500 on the DELETE aborts the save before anything is repointed', async () => {
    await seed(() => jsonRes({ detail: 'boom' }, false, 500));
    await expect(
      updateSettings({ planningModel: null, planningProvider: 'minds-cloud' }),
    ).rejects.toThrow(/Failed to save settings/);
    // The load-bearing assertion: no PUT was issued, so the provider was NOT
    // repointed — the stored state stays consistent and the retry re-runs the
    // whole save (guard still true).
    expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/settings/'))).toBe(false);
  });
});

// ENG-932: `/settings/reveal-key` returns UNMASKED secrets and is
// loopback-only server-side, so from a hosted browser it can only 403. The
// gate lives here in the network helper — not just at the ApiKeyInput call
// site — so a future caller can't reintroduce the doomed request.
describe('revealSettingKey — web gate (ENG-932)', () => {
  let calls;

  beforeEach(() => {
    hostMock.isWeb = false;
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(String(url));
      return jsonRes({ value: 'sk-real-secret' });
    }));
  });

  afterEach(() => {
    hostMock.isWeb = true;
    vi.unstubAllGlobals();
  });

  it('fetches and returns the stored key on desktop', async () => {
    expect(await revealSettingKey('anthropic')).toBe('sk-real-secret');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/settings/reveal-key/anthropic');
  });

  it('on web returns empty without ever touching the network', async () => {
    hostMock.isWeb = true;
    expect(await revealSettingKey('anthropic')).toBe('');
    expect(calls).toHaveLength(0);
  });

  it('soft-fails to empty when the desktop fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await revealSettingKey('anthropic')).toBe('');
  });
});

describe('revealInferenceKey — Code mode reads the pinned turn key', () => {
  let calls;
  const stub = (...responses) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(String(url));
      return responses.shift();
    }));
  };

  beforeEach(() => { hostMock.isWeb = false; });
  afterEach(() => {
    hostMock.isWeb = true;
    vi.unstubAllGlobals();
  });

  it('returns the turn key, never reading the login token', async () => {
    stub(jsonRes({ value: 'mdb_turn' }));
    expect(await revealInferenceKey()).toBe('mdb_turn');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/runtime-credential/minds/inference-key');
  });

  it('throws the server reason when signed in with no turn key yet', async () => {
    stub(jsonRes({ detail: { code: 'turn_key_unavailable', message: 'The MindsHub credential for this organization is not available.' } }, false, 409));
    await expect(revealInferenceKey()).rejects.toMatchObject({ status: 409, code: 'turn_key_unavailable' });
    expect(calls).toHaveLength(1);
  });

  it('reads reveal-key only from an older server without the route', async () => {
    stub(jsonRes({ detail: 'Not Found' }, false, 404), jsonRes({ value: 'jwt-old-server' }));
    expect(await revealInferenceKey()).toBe('jwt-old-server');
    expect(calls[1]).toContain('/settings/reveal-key/minds');
  });
});

// ─── ENG-1304: history hydration maps config/auth failures to the
// connect-a-provider card, matching the live-stream path (lib/antonErrors).
// Before this, reopening a conversation downgraded the card to a raw error.
describe('fetchSession error hydration (ENG-1304)', () => {
  const conversationMeta = { id: 'c1', title: 'T', project: null };
  const failedTurn = (code, error) => ([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '', events: [
      { type: 'response.created' },
      { type: 'response.failed', code, error },
    ] },
  ]);

  const stubEndpoints = (items) => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url);
      // Not endsWith: fetchSession now appends a query string (?limit=…).
      const body = u.includes('/items') ? items : conversationMeta;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => body,
      };
    }));
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps a config_required failure to a provider_required row, not an error row', async () => {
    stubEndpoints(failedTurn('config_required', 'Could not resolve authentication method.'));
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const roles = task.messages.map((m) => m.role);
    expect(roles).toContain('provider_required');
    expect(roles).not.toContain('error');
  });

  it('maps a config-shaped error MESSAGE (no code) the same way', async () => {
    stubEndpoints(failedTurn(null, 'Could not resolve authentication method'));
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    expect(task.messages.map((m) => m.role)).toContain('provider_required');
  });

  it('keeps billing failures as error rows with their code intact', async () => {
    stubEndpoints(failedTurn('token_limit', 'no tokens left'));
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const err = task.messages.find((m) => m.role === 'error');
    expect(err).toBeTruthy();
    expect(err.code).toBe('token_limit');
    expect(task.messages.map((m) => m.role)).not.toContain('provider_required');
  });

  it.each(['model_timeout', 'stalled'])('keeps a %s failure as an error row with its code', async (code) => {
    stubEndpoints(failedTurn(code, 'The turn ended.'));
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const err = task.messages.find((m) => m.role === 'error');
    expect(err).toBeTruthy();
    expect(err.code).toBe(code);
  });

  it('carries the request id onto a generic error row', async () => {
    stubEndpoints([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', events: [
        { type: 'response.created' },
        { type: 'response.failed', code: 'anton_error', error: 'An unexpected error occurred.', request_id: 'corr-abc' },
      ] },
    ]);
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const err = task.messages.find((m) => m.role === 'error');
    expect(err.requestId).toBe('corr-abc');
  });

  it('carries the incomplete reason onto an answer that stopped early', async () => {
    stubEndpoints([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Stopped at a limit.', events: [
        { type: 'response.created' },
        { type: 'response.completed', response: { status: 'incomplete', incomplete_details: { reason: 'round_cap' } } },
      ] },
      { role: 'user', content: 'again' },
      { role: 'assistant', content: 'Done.', events: [
        { type: 'response.created' },
        { type: 'response.completed', response: { status: 'completed', incomplete_details: null } },
      ] },
    ]);
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const answers = task.messages.filter((m) => m.role === 'assistant');
    expect(answers[0].incompleteReason).toBe('round_cap');
    expect(answers[1]).not.toHaveProperty('incompleteReason');
  });

  it("carries a hosted billing stop's reset instant onto its error row", async () => {
    stubEndpoints([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', events: [
        { type: 'response.created' },
        {
          type: 'response.failed',
          code: 'free_serving_paused',
          error: 'Free MindsHub Air is paused.',
          request_id: 'corr-hosted',
          reset_at: '2099-01-02T00:00:00Z',
        },
      ] },
    ]);
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    const err = task.messages.find((m) => m.role === 'error');
    expect(err).toMatchObject({ code: 'free_serving_paused', resetAt: '2099-01-02T00:00:00Z', requestId: 'corr-hosted' });
  });

  it("carries a budget stop's scope onto its error row", async () => {
    stubEndpoints([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', events: [
        { type: 'response.created' },
        { type: 'response.failed', code: 'budget_exceeded', error: 'Budget used up.', budget_scope: 'workspace', budget_period: 'day', budget_model: 'haiku-4-5' },
      ] },
    ]);
    const { fetchSession } = await import('./api');
    const task = await fetchSession('c1');
    expect(task.messages.find((m) => m.role === 'error')).toMatchObject({
      code: 'budget_exceeded', budgetScope: 'workspace', budgetPeriod: 'day', budgetModel: 'haiku-4-5',
    });
  });
});

/* A turn's figure sources come back with its saved events, so a reloaded
   answer marks its figures the way the live one did. */
describe('fetchSession figure sources hydration', () => {
  const FIGURES = {
    project_id: 'proj-1',
    steps: [{ tool_use_id: 'toolu_01', kind: 'file', label: 'stock.csv', path: 'stock.csv', attachment_id: null, url: null, queries: [], requests: [] }],
    figures: [
      { start: 9, end: 12, text: '250', origin: 'step', sources: [{ tool_use_id: 'toolu_01', page: null }] },
      { start: 30, end: 33, text: '$30', origin: 'none', sources: [] },
    ],
  };
  const stubItems = (items) => {
    vi.stubGlobal('fetch', vi.fn(async (url) => jsonRes(
      String(url).includes('/items') ? items : { id: 'c1', title: 'T', project: null },
    )));
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the figure sources on the hydrated assistant turn', async () => {
    stubItems([
      { role: 'user', content: 'How many mugs?' },
      { role: 'assistant', id: 'a1', content: 'You have 250 units; last year $30.', events: [
        { type: 'response.created' },
        { type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'toolu_01' },
        { type: 'response.figure_sources', item_id: 'msg-1', ...FIGURES },
        { type: 'response.completed' },
      ] },
    ]);
    const task = await fetchSession('c1');
    const answer = task.messages.find((m) => m.role === 'assistant');
    expect(answer.figureSources).toEqual(FIGURES);
    expect(answer.steps[0]._toolUseId).toBe('toolu_01');
  });

  it('adds no figure sources to a turn that sent none', async () => {
    stubItems([
      { role: 'assistant', id: 'a1', content: 'hi', events: [{ type: 'response.created' }, { type: 'response.completed' }] },
    ]);
    const task = await fetchSession('c1');
    expect(task.messages[0]).not.toHaveProperty('figureSources');
  });
});

// ─── ENG-1656 follow-up: "Model Router" pick never reaches the server ──
//
// MODEL_ROUTER_ID is a renderer-only sentinel (the composer's default,
// meaning "use this account's Settings"). The server contract is a null/
// absent `model` field, so it must be translated at the request boundary
// rather than sent verbatim as the literal string "model-router".
describe('streamNewSession — Model Router translation', () => {
  const closedStreamResponse = () => ({
    ok: true,
    status: 200,
    body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }) }) },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends model: null when the picked model is the Model Router sentinel', async () => {
    const fetchMock = vi.fn(async () => closedStreamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await new Promise((resolve) => {
      streamNewSession('hi', { model: MODEL_ROUTER_ID, onDone: resolve, onError: resolve });
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBeNull();
  });

  it('sends a real model id through unchanged', async () => {
    const fetchMock = vi.fn(async () => closedStreamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await new Promise((resolve) => {
      streamNewSession('hi', { model: 'sonnet', onDone: resolve, onError: resolve });
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe('sonnet');
  });
});

// ─── ENG-1656 follow-up: the composer's harness pick reaches the server ──
describe('streamNewSession — harness pick', () => {
  const closedStreamResponse = () => ({
    ok: true,
    status: 200,
    body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }) }) },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the picked harness', async () => {
    const fetchMock = vi.fn(async () => closedStreamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await new Promise((resolve) => {
      streamNewSession('hi', { harness: 'anton', onDone: resolve, onError: resolve });
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.harness).toBe('anton');
  });

  it('names anton when the caller passes no harness, so an older server never falls back to a stale default', async () => {
    const fetchMock = vi.fn(async () => closedStreamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await new Promise((resolve) => {
      streamMessage('11111111-1111-4111-8111-111111111111', 'hi', { onDone: resolve, onError: resolve });
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.harness).toBe('anton');
  });

});

// ENG-5766: a request a voice call hands to Anton is marked, so the server
// keeps the mark on the message and the chat leaves it out.
describe('the responses body - voice origin', () => {
  const closedStreamResponse = () => ({
    ok: true,
    status: 200,
    body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }) }) },
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ['a new task', (opts) => streamNewSession('Book a hotel.', opts)],
    ['a reply', (opts) => streamMessage('11111111-1111-4111-8111-111111111111', 'Book a hotel.', opts)],
  ])('sends origin "voice" next to input for %s, and nothing for a typed one', async (_label, send) => {
    const fetchMock = vi.fn(async () => closedStreamResponse());
    vi.stubGlobal('fetch', fetchMock);
    await new Promise((resolve) => { send({ origin: 'voice', onDone: resolve, onError: resolve }); });
    await new Promise((resolve) => { send({ onDone: resolve, onError: resolve }); });
    await new Promise((resolve) => { send({ origin: 'typed', onDone: resolve, onError: resolve }); });
    const [voice, typed, other] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(voice.origin).toBe('voice');
    expect(voice).toHaveProperty('input');
    expect(typed).not.toHaveProperty('origin');
    expect(other).not.toHaveProperty('origin');
  });
});

// A dropped connection mid-stream must carry a code distinct from a stalled
// tail or a reconnect failure, so chat_turn_failed can tell them apart
// instead of bucketing every client-side drop as unknown.
describe('streamNewSession — network failure reporting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a code when the reader fails mid-stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read: async () => { throw new Error('network drop'); } }) },
    })));

    const result = await new Promise((resolve) => {
      streamNewSession('hi', { onDone: () => resolve(null), onError: (message, event) => resolve(event) });
    });

    expect(result?.code).toBe('stream_error');
  });
});

/* A question refused before the stream starts: cowork-server answers 503 when
   no database connection frees in time, and 409 when the conversation already
   has a running turn. The failure has to keep the status, the body's code and
   Retry-After, so the chat can show the busy card's countdown, and the body's
   sentence in whatever shape it arrives. Real Response objects, because the
   body can only be read once. */
describe('streamNewSession: a refusal before the stream', () => {
  const BUSY = 'Cowork is busy. Try again in about 5 seconds.';
  const SECOND = 'Another question is still being answered in this conversation. Wait for it to finish, then send yours again.';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const refuse = (status, body, headers = {}) => vi.fn(async () => new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    {
      status,
      headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers },
    },
  ));

  const failure = () => new Promise((resolve) => {
    streamNewSession('hi', {
      onDone: () => resolve(null),
      onError: (message, event) => resolve({ message, event }),
    });
  });

  it('asks for less content when a text-only chat hits the request size limit', async () => {
    vi.stubGlobal('fetch', refuse(413, '<html>413</html>'));

    const { message, event } = await failure();

    expect(message).toBe('This request is over the size limit. Try sending less content.');
    expect(event.http_status).toBe(413);
  });

  it("keeps a busy refusal's status, code and delay-seconds Retry-After", async () => {
    vi.stubGlobal('fetch', refuse(503, { detail: BUSY, code: 'server_busy' }, { 'Retry-After': '5' }));

    const before = Date.now();
    const { message, event } = await failure();
    const after = Date.now();

    expect(message).toBe(BUSY);
    expect(event).toMatchObject({ code: 'server_busy', http_status: 503, retry_after: 5 });
    const retryAt = Date.parse(event.retry_at);
    expect(retryAt).toBeGreaterThanOrEqual(before + 5000);
    expect(retryAt).toBeLessThanOrEqual(after + 5000);
  });

  it('reads an HTTP-date Retry-After as the instant itself', async () => {
    // An HTTP-date has whole seconds only.
    const at = new Date(Math.ceil(Date.now() / 1000) * 1000 + 30_000);
    vi.stubGlobal('fetch', refuse(503, { detail: BUSY, code: 'server_busy' }, { 'Retry-After': at.toUTCString() }));

    const before = Date.now();
    const { event } = await failure();
    const after = Date.now();

    expect(event.retry_at).toBe(at.toISOString());
    expect(event.retry_after).toBeGreaterThanOrEqual(Math.ceil((at.getTime() - after) / 1000));
    expect(event.retry_after).toBeLessThanOrEqual(Math.ceil((at.getTime() - before) / 1000));
  });

  it('tells the app once about a turn refused for ZDR, and not about other refusals (ENG-5272)', async () => {
    const heard = vi.fn();
    const stop = onZdrRefusal(heard);
    vi.stubGlobal('fetch', refuse(403, { detail: { code: 'zdr_restricted', message: 'Not under zero data retention.' } }));
    const { event } = await failure();
    vi.stubGlobal('fetch', refuse(409, { detail: SECOND, code: 'turn_in_progress' }));
    await failure();
    stop();
    expect(event.code).toBe('zdr_restricted');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ code: 'zdr_restricted' }));
  });

  it("keeps a second question's 409 and its sentence, with no wait to count down", async () => {
    vi.stubGlobal('fetch', refuse(409, { detail: SECOND, code: 'turn_in_progress' }));

    const { message, event } = await failure();

    expect(message).toBe(SECOND);
    expect(event).toEqual({ code: 'turn_in_progress', http_status: 409, retry_after: null, retry_at: null });
  });

  it("shows an object detail's message, not [object Object]", async () => {
    vi.stubGlobal('fetch', refuse(403, {
      detail: { code: 'permission_denied', message: 'Your current role does not allow this action.' },
    }));

    const { message, event } = await failure();

    expect(message).toBe('Your current role does not allow this action.');
    expect(event).toMatchObject({ code: 'permission_denied', http_status: 403 });
  });

  it('shows a plain-text error body instead of the status-line fallback', async () => {
    vi.stubGlobal('fetch', refuse(500, 'Internal Server Error'));

    const { message, event } = await failure();

    expect(message).toBe('Internal Server Error');
    expect(event).toMatchObject({ code: 'stream_error', http_status: 500 });
  });
});

/* cowork-server answers a permission refusal with detail {code, message}. Every
   request that throws on a refusal shows that message, never [object Object],
   and keeps the status for callers that branch on it. */
describe('a refused request with an object detail', () => {
  const DENIED = 'Your current role does not allow this action.';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const refuse = (status, body) => vi.fn(async () => new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' } },
  ));
  const denied = () => refuse(403, { detail: { code: 'permission_denied', message: DENIED } });

  it("deleteArtifact shows the 403's message, not [object Object]", async () => {
    vi.stubGlobal('fetch', denied());

    const err = await deleteArtifact({ slug: 'sales-dash', projectId: 'proj-1' }).catch((e) => e);

    expect(err.message).toBe(DENIED);
    expect(err.status).toBe(403);
    expect(err.code).toBe('permission_denied');
  });

  it.each([
    ['unpublishArtifact', () => unpublishArtifact('/tmp/general/dash')],
    ['deleteProject', () => deleteProject({ id: 'proj-1', name: 'general' })],
    ['writeProjectFile', () => writeProjectFile('general', 'notes.md', 'hi')],
    ['uploadProjectFiles', () => uploadProjectFiles('general', [new File(['x'], 'a.txt')])],
    ['deleteProjectFile', () => deleteProjectFile('general', 'notes.md')],
    ['deleteConversationTurn', () => deleteConversationTurn('conv-1', 0)],
    ['deleteConversation', () => deleteConversation('conv-1')],
    ['req (deleteAttachment)', () => deleteAttachment('att-1', { projectName: 'general', sessionId: 'conv-1' })],
  ])("%s shows the 403's message and keeps its status", async (_name, call) => {
    vi.stubGlobal('fetch', denied());

    const err = await call().catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(DENIED);
    expect(err.status).toBe(403);
  });

  it('deleteProject asks the server to delete other people\'s work only when told to (ENG-4943)', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await deleteProject({ id: 'proj-1', name: 'shared' });
    await deleteProject({ id: 'proj-1', name: 'shared' }, { othersWork: 'return' });
    await deleteProject({ id: 'proj-1', name: 'shared' }, { othersWork: 'delete' });

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toMatch(/\/projects\/proj-1$/);
    expect(urls[1]).toMatch(/\/projects\/proj-1$/);
    expect(urls[2]).toMatch(/\/projects\/proj-1\?others_work=delete$/);
  });

  it('req shows a plain-text error body, which a JSON read used to consume', async () => {
    vi.stubGlobal('fetch', refuse(500, 'Internal Server Error'));

    const err = await deleteAttachment('att-1', { projectName: 'general', sessionId: 'conv-1' }).catch((e) => e);

    expect(err.message).toBe('Internal Server Error');
    expect(err.status).toBe(500);
  });

  it("req joins a validation list's messages", async () => {
    vi.stubGlobal('fetch', refuse(422, { detail: [{ msg: 'field required' }, { msg: 'not a number' }] }));

    const err = await deleteAttachment('att-1').catch((e) => e);

    expect(err.message).toBe('field required, not a number');
    expect(err.status).toBe(422);
  });

  it('falls back to the status line when the body says nothing', async () => {
    vi.stubGlobal('fetch', refuse(502, ''));

    const err = await deleteArtifact({ slug: 'sales-dash', projectId: 'proj-1' }).catch((e) => e);

    expect(err.message).toBe('Delete failed (502)');
  });

  /* A share with everyone the caller may not make: a string detail beside a
     top-level code (cowork.services.publish.ShareOrgRequired.refusal). */
  it.each([
    ['publishArtifact', () => publishArtifact('/tmp/general/dash', { mode: 'restricted', emails: [], org_allowed: false, owner_only: true })],
    ['updateArtifact', () => updateArtifact('/tmp/general/dash')],
  ])("%s puts a refused share's reason and code on the error", async (_name, call) => {
    const reason = 'Sharing an artifact with everyone in the organization needs the artifacts.share_org permission.';
    vi.stubGlobal('fetch', refuse(403, { detail: reason, code: 'share_org_required' }));

    const err = await call().catch((e) => e);

    expect(err.message).toBe(reason);
    expect(err.status).toBe(403);
    expect(err.code).toBe('share_org_required');
  });
});

/* A proxy in front of the server refuses a body over its own limit with an
   HTML page, as Cloudflare does past 100 MB on hosted Cowork. */
describe('an upload a proxy refuses as too large', () => {
  const TOO_LARGE = 'This upload is over the size limit. Pick a smaller file, or fewer files at once.';
  const EDGE_413 = '<html>\r\n<head><title>413 Payload Too Large</title></head>\r\n<body>\r\n'
    + '<center><h1>413 Payload Too Large</h1></center>\r\n<hr><center>cloudflare</center>\r\n</body>\r\n</html>\r\n';
  const EDGE_502 = '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n'
    + '<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>cloudflare</center>\r\n</body>\r\n</html>\r\n';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const refuse = (status, body, type) => vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': type } }));
  const picked = () => new File(['x'], 'quarterly.csv');
  const uploads = [
    ['uploadProjectFiles', () => uploadProjectFiles('general', [picked(), picked()]), 'Upload failed (502)'],
    ['uploadAttachments', () => uploadAttachments([picked()], { projectName: 'general', sessionId: 'conv-1' }), 'Attachment upload failed (502)'],
    ['uploadSkillFile', () => uploadSkillFile(picked()), 'Upload failed (502)'],
  ];

  it('uses the active language for the upload guidance and preserves a server detail verbatim', async () => {
    try {
      await changeLocale('es');
      vi.stubGlobal('fetch', refuse(413, EDGE_413, 'text/html'));
      await expect(uploadProjectFiles('general', [picked()])).rejects.toThrow(
        'Esta subida supera el límite de tamaño. Elige un archivo más pequeño o sube menos archivos a la vez.',
      );
      const detail = 'This upload exceeds the server limit.';
      vi.stubGlobal('fetch', refuse(413, JSON.stringify({ detail }), 'application/json'));
      await expect(uploadProjectFiles('general', [picked()])).rejects.toThrow(detail);
    } finally {
      await changeLocale('en');
    }
  });

  it.each(uploads)("%s says the upload is over the size limit when the 413 is an HTML page", async (_name, call) => {
    vi.stubGlobal('fetch', refuse(413, EDGE_413, 'text/html'));

    const err = await call().catch((e) => e);

    expect(err.message).toBe(TOO_LARGE);
    expect(err.status).toBe(413);
  });

  it.each(uploads)("%s shows the server's own 413 sentence as written", async (_name, call) => {
    const sentence = 'This upload is larger than the 500 MB limit.';
    vi.stubGlobal('fetch', refuse(413, JSON.stringify({ detail: sentence }), 'application/json'));

    const err = await call().catch((e) => e);

    expect(err.message).toBe(sentence);
    expect(err.status).toBe(413);
  });

  it.each(uploads)("%s keeps its own fallback for another status's HTML page", async (_name, call, fallback) => {
    vi.stubGlobal('fetch', refuse(502, EDGE_502, 'text/html'));

    const err = await call().catch((e) => e);

    expect(err.message).toBe(fallback);
    expect(err.status).toBe(502);
  });
});

// The connection can close cleanly (no thrown error) with no
// response.completed/failed — that used to fire onDone, rendering a
// partial answer as finished.
describe('streamNewSession — stream closes without a terminal event', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports an interrupted error instead of onDone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }) }) },
    })));

    const result = await new Promise((resolve) => {
      streamNewSession('hi', { onDone: () => resolve({ done: true }), onError: (message, event) => resolve({ message, event }) });
    });

    expect(result.done).toBeUndefined();
    expect(result.event?.code).toBe('interrupted');
  });

  it('ends with onDone, not interrupted, when the server reports a cancel', async () => {
    // A Stop whose clean close lands while handleStopStream is still awaiting
    // cancelResponse: no local abort yet, so only the cancelled frame counts.
    const enc = new TextEncoder();
    const frames = [
      enc.encode('data: {"type":"response.output_text.delta","delta":"part"}\n\n'),
      enc.encode('event: response.cancelled\ndata: {"type":"response.cancelled"}\n\n'),
    ];
    let i = 0;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => (i < frames.length
            ? { done: false, value: frames[i++] }
            : { done: true, value: undefined }),
        }),
      },
    })));

    const result = await new Promise((resolve) => {
      streamNewSession('hi', { onDone: () => resolve({ done: true }), onError: (message, event) => resolve({ event }) });
    });

    expect(result.event?.code).toBeUndefined();
    expect(result.done).toBe(true);
  });

  it('ends with onDone when the answer stopped early (status incomplete)', async () => {
    const enc = new TextEncoder();
    const completed = {
      type: 'response.completed',
      response: { status: 'incomplete', incomplete_details: { reason: 'spend_ceiling' } },
    };
    const frames = [
      enc.encode('data: {"type":"response.output_text.delta","delta":"part"}\n\n'),
      enc.encode(`event: response.completed\ndata: ${JSON.stringify(completed)}\n\n`),
    ];
    let i = 0;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => (i < frames.length
            ? { done: false, value: frames[i++] }
            : { done: true, value: undefined }),
        }),
      },
    })));

    const result = await new Promise((resolve) => {
      streamNewSession('hi', { onDone: () => resolve({ done: true }), onError: (message, event) => resolve({ event }) });
    });

    expect(result.done).toBe(true);
  });
});

// The funnel seam for ENG-1689's join key. It is fed from fetchHealth rather
// than from its five call sites precisely so a sixth added later cannot
// silently stop reporting it — and that only holds while fetchHealth performs
// the hand-off, which the analytics-side tests cannot see.
describe('fetchHealth hands the anton install id to analytics (ENG-1689)', () => {
  beforeEach(() => {
    setAntonInstallId.mockClear();
  });

  it('passes the id from the health payload', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ status: 'ok', aid: 'a1b2c3d4e5f60718' }));

    const health = await fetchHealth();

    expect(health.aid).toBe('a1b2c3d4e5f60718');
    expect(setAntonInstallId).toHaveBeenCalledWith('a1b2c3d4e5f60718');
  });

  it('passes undefined when an older server omits the field', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ status: 'ok' }));

    await fetchHealth();

    expect(setAntonInstallId).toHaveBeenCalledWith(undefined);
  });

  it('does NOT clear the id when the server is unreachable', async () => {
    // Deliberately unlike a version: a machine fingerprint cannot go stale, so
    // clearing it during a health blip would strand events that could have
    // carried the join key.
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });

    const health = await fetchHealth();

    expect(health.status).toBe('offline');
    expect(setAntonInstallId).not.toHaveBeenCalled();
  });
});

/* The server routes health at `/api/v1/health/`. Without the slash every
   check, startup's included, costs a redirect round trip first. */
describe('fetchHealth asks the path the server serves', () => {
  it('requests /api/v1/health/ with its trailing slash', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ status: 'ok' }));

    await fetchHealth();

    expect(new URL(globalThis.fetch.mock.calls[0][0], 'http://x').pathname).toBe('/api/v1/health/');
  });
});

/* Every send waits on this check first. With no bound, a server that holds
   the request open leaves Send busy with no message, for every tester at once. */
describe('fetchHealth gives up on a server that does not answer', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('reports offline after SHORT_REQUEST_TIMEOUT_MS instead of waiting forever', async () => {
    vi.useFakeTimers();
    const fetchMock = _abortAwareFetch(10 * 60_000, { status: 'ok' });
    vi.stubGlobal('fetch', fetchMock);

    let settled = null;
    fetchHealth().then((health) => { settled = health; });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);

    expect(settled).toEqual({ status: 'offline', anton_available: false });
    expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
  });

  /* An expired token waits for its refresh, and a stalled Keycloak never
     finishes it, so the deadline has to cover the token wait too. */
  it('reports offline at SHORT_REQUEST_TIMEOUT_MS while the access token never arrives', async () => {
    vi.useFakeTimers();
    hostMock.getAccessToken.mockImplementationOnce(() => new Promise(() => {}));
    const fetchMock = _abortAwareFetch(0, { status: 'ok' });
    vi.stubGlobal('fetch', fetchMock);

    let settled = null;
    fetchHealth().then((health) => { settled = health; });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toEqual({ status: 'offline', anton_available: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers normally when a valid token arrives inside the deadline', async () => {
    vi.useFakeTimers();
    __resetOrganizationRequestBoundaryForTests();
    const token = accessToken(ORGANIZATION_A);
    hostMock.getAccessToken.mockImplementationOnce(
      () => new Promise((resolve) => { setTimeout(() => resolve(token), SHORT_REQUEST_TIMEOUT_MS - 1_000); }),
    );
    const fetchMock = _abortAwareFetch(0, { status: 'ok' });
    vi.stubGlobal('fetch', fetchMock);

    let settled = null;
    fetchHealth().then((health) => { settled = health; });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);

    expect(settled).toEqual({ status: 'ok' });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`);
  });
});

describe('fetchHealth is not affected by an analytics failure (ENG-1689)', () => {
  it('still reports a healthy server when the analytics setter throws', async () => {
    // The setter runs inside fetchHealth's try, so without isolation an
    // exception would fall through to the catch and return status 'offline' —
    // an analytics fault masquerading as a down server, on the call that gates
    // boot. Readiness must not depend on a join key.
    setAntonInstallId.mockImplementationOnce(() => {
      throw new Error('analytics exploded');
    });
    globalThis.fetch = vi.fn(async () => jsonRes({ status: 'ok', aid: 'a1b2c3d4e5f60718' }));

    const health = await fetchHealth();

    expect(health.status).toBe('ok');
    expect(health.aid).toBe('a1b2c3d4e5f60718');
  });
});

describe('fetchInFlightList', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('returns the in_flight array on a successful poll', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ in_flight: ['conv-a', 'conv-b'] }),
    })));
    expect(await fetchInFlightList()).toEqual(['conv-a', 'conv-b']);
  });

  it('returns [] when the server answers with no running turns', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ in_flight: [] }),
    })));
    expect(await fetchInFlightList()).toEqual([]);
  });

  // The distinction the stranded-slot self-heal depends on (ENG-1717): a failed
  // poll must be null, NOT [], so two network blips can't read as two real
  // "server no longer lists this turn" misses and abort a healthy stream.
  it('returns null when the poll itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    expect(await fetchInFlightList()).toBeNull();
  });

  it('returns [] (not null) on a malformed but successful response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({}),
    })));
    expect(await fetchInFlightList()).toEqual([]);
  });
});

describe('fetchConversationStatus — whether a preview can open its chat', () => {
  const stubMeta = (spec) => vi.stubGlobal('fetch', vi.fn(async () => {
    if (spec === 'throw') throw new Error('offline');
    return jsonRes({ id: 'c1' }, spec.ok ?? true, spec.status ?? 200);
  }));

  afterEach(() => vi.unstubAllGlobals());

  it('reads the metadata only, and says ok when it is there', async () => {
    stubMeta({});
    const { fetchConversationStatus } = await import('./api');
    expect(await fetchConversationStatus('c1')).toBe('ok');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/conversations\/c1$/);
  });

  it.each([
    [{ ok: false, status: 404 }, 'not_found'],
    [{ ok: false, status: 403 }, 'forbidden'],
    [{ ok: false, status: 503 }, 'unavailable'],
    ['throw', 'unavailable'],
  ])('maps %j to %s', async (spec, status) => {
    stubMeta(spec);
    const { fetchConversationStatus } = await import('./api');
    expect(await fetchConversationStatus('c1')).toBe(status);
  });
});

describe('fetchSessionResult — loader failure classification (ENG-1233 Major 2)', () => {
  const meta = { id: 'c1', title: 'T', project: null };

  // Drives the two requests independently. A spec is `{ ok?, status?, body? }`,
  // or the string 'throw' to simulate a network failure (no HTTP status).
  const stub = (metaSpec, itemsSpec) => {
    const mk = (spec) => (spec === 'throw'
      ? () => { throw new Error('offline'); }
      : async () => ({
          ok: spec.ok ?? true,
          status: spec.status ?? 200,
          headers: { get: () => 'application/json' },
          json: async () => spec.body ?? {},
          text: async () => JSON.stringify(spec.body ?? {}),
        }));
    const metaFn = mk(metaSpec);
    const itemsFn = mk(itemsSpec);
    // Not endsWith: fetchSessionResult now appends a query string (?limit=…).
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).includes('/items') ? itemsFn() : metaFn())));
  };

  afterEach(() => vi.unstubAllGlobals());

  it('returns ok with hydrated messages when both requests succeed', async () => {
    stub({ body: meta }, { body: [{ role: 'user', content: 'hi' }] });
    const { fetchSessionResult } = await import('./api');
    const res = await fetchSessionResult('c1');
    expect(res.status).toBe('ok');
    expect(res.task.messages.length).toBeGreaterThan(0);
  });

  it('maps a 404 on metadata to not_found (dead link → redirect)', async () => {
    stub({ ok: false, status: 404 }, { body: [] });
    const { fetchSessionResult } = await import('./api');
    expect(await fetchSessionResult('c1')).toEqual({ status: 'not_found' });
  });

  it('maps a 5xx on metadata to unavailable with the code', async () => {
    stub({ ok: false, status: 503 }, { body: [] });
    const { fetchSessionResult } = await import('./api');
    expect(await fetchSessionResult('c1')).toEqual({ status: 'unavailable', code: 503 });
  });

  it('maps a non-404 items failure to unavailable — never a blank ok', async () => {
    // Metadata exists but the transcript 500s: an ok+[] would silently blank a
    // real conversation, so the route must offer the retry instead.
    stub({ body: meta }, { ok: false, status: 500 });
    const { fetchSessionResult } = await import('./api');
    expect(await fetchSessionResult('c1')).toEqual({ status: 'unavailable', code: 500 });
  });

  it('maps an items network failure to unavailable (code 0)', async () => {
    stub({ body: meta }, 'throw');
    const { fetchSessionResult } = await import('./api');
    expect(await fetchSessionResult('c1')).toEqual({ status: 'unavailable', code: 0 });
  });

  it('treats a 404 on items as an existing-but-empty conversation (the one benign exception)', async () => {
    stub({ body: meta }, { ok: false, status: 404 });
    const { fetchSessionResult } = await import('./api');
    const res = await fetchSessionResult('c1');
    expect(res.status).toBe('ok');
    expect(res.task.messages).toEqual([]);
  });

  it('leaves disabledConnections undefined when the server sends none', async () => {
    // The server does not store a chat's mutes; an empty list here would
    // overwrite the ones the chat's last send recorded locally.
    stub({ body: meta }, { body: [] });
    const { fetchSessionResult } = await import('./api');
    const res = await fetchSessionResult('c1');
    expect(res.task.disabledConnections).toBeUndefined();
  });

  it('normalizes disabled_connections when the server sends them', async () => {
    stub({ body: { ...meta, disabled_connections: [{ engine: ' gmail ', name: 'mail ' }, { engine: 1 }] } }, { body: [] });
    const { fetchSessionResult } = await import('./api');
    const res = await fetchSessionResult('c1');
    expect(res.task.disabledConnections).toEqual([{ engine: 'gmail', name: 'mail' }]);
  });

  it('reads a timed-out request as unavailable', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', _abortAwareFetch(2 * SHORT_REQUEST_TIMEOUT_MS, {}));
      const { fetchSessionResult } = await import('./api');
      const resultPromise = fetchSessionResult('c1', { timeoutMs: SHORT_REQUEST_TIMEOUT_MS });
      await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);
      expect(await resultPromise).toEqual({ status: 'unavailable', code: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});

// ENG-1919: Stop must never silently report success when the cancel request
// did not actually reach the server — otherwise the UI shows a stopped task
// that is still running (and still spending tokens) on the remote worker.
describe('cancelResponse', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('gives up instead of hanging forever on a connection that never settles', async () => {
    // The Stop button awaits this before any local cleanup — a hung fetch
    // (a proxy holding the socket open with the backend dead) used to make
    // Stop do nothing at all, forever.
    vi.useFakeTimers();
    let signal;
    vi.stubGlobal('fetch', vi.fn((_url, options) => {
      signal = options?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }));

    const resultPromise = cancelResponse('conv-a');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await resultPromise).toEqual({ status: 'error', conversation_id: 'conv-a' });
  });

  it('reports ok when the server accepts the cancel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonRes({ cancelled: true, conversation_id: 'conv-a' })));
    expect(await cancelResponse('conv-a')).toEqual({
      status: 'ok', cancelled: true, conversation_id: 'conv-a',
    });
  });

  it('treats a 404 as already-gone (nothing left to stop)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonRes({ status: 'not_found' }, false, 404)));
    expect(await cancelResponse('conv-a')).toEqual({
      status: 'gone', conversation_id: 'conv-a',
    });
  });

  it('reports error (not success) when the request never lands', async () => {
    // A network failure: fetch rejects, so the cancel flag was never written
    // and the turn may still be running. The old code returned a fake
    // {cancelled:false} here, which is the bug.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await cancelResponse('conv-a')).toEqual({
      status: 'error', conversation_id: 'conv-a',
    });
  });

  it('reports error on a 5xx (the server was reached but the cancel failed)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      jsonRes({ detail: 'boom' }, false, 500)));
    expect(await cancelResponse('conv-a')).toEqual({
      status: 'error', conversation_id: 'conv-a',
    });
  });

  it('never throws on a missing conversation id', async () => {
    expect(await cancelResponse('')).toEqual({ status: 'gone', conversation_id: '' });
  });

  /* Stop sends no reason, so the server keeps saving it as a Stop. A caller
   * that passes a reason gets it in the body; the idle stall sends no cancel. */
  const cancelBody = async (...args) => {
    const fetchMock = vi.fn(async () => jsonRes({ cancelled: true, conversation_id: 'conv-a' }));
    vi.stubGlobal('fetch', fetchMock);
    await cancelResponse(...args);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/responses\/cancel$/);
    expect(options.method).toBe('POST');
    return JSON.parse(options.body);
  };

  it('sends only the conversation id when no reason is given, as Stop does', async () => {
    expect(await cancelBody('conv-a')).toEqual({ conversation_id: 'conv-a' });
    expect(await cancelBody('conv-a', {})).toEqual({ conversation_id: 'conv-a' });
  });

  it('adds the reason to the body when one is given', async () => {
    expect(await cancelBody('conv-a', { reason: 'stalled' })).toEqual({
      conversation_id: 'conv-a', reason: 'stalled',
    });
  });
});

describe('cancelScratchpad', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('gives up instead of hanging forever on a connection that never settles', async () => {
    // Stop awaits this before it drops the stopped turn's queue and live row,
    // so a hung request left that conversation marked as stopping for good.
    vi.useFakeTimers();
    vi.stubGlobal('fetch', _abortAwareFetch(60_000, { ok: true }));

    const resultPromise = cancelScratchpad('pad-a');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await resultPromise).toEqual({ status: 'gone', name: 'pad-a' });
  });
});

// The 10s bound is opt-in, not a blanket default — some endpoints have their
// own longer server-side budget (e.g. connector validation allows 15s), and a
// global client timeout would abort a call the server was about to fulfill.
// Honors an abort signal like a real fetch would — resolves at delayMs, or
// rejects earlier if the caller's signal fires first. Without this, a mock
// that ignores `signal` can't tell a real no-timeout pass from a mutant that
// silently reintroduced the global default (both just "resolve after delayMs").
function _abortAwareFetch(delayMs, body) {
  return vi.fn((_url, options) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(jsonRes(body)), delayMs);
    options?.signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  }));
}

describe('req() timeout scoping', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('gives up on a memory listing that never answers', async () => {
    vi.useFakeTimers();
    const slow = _abortAwareFetch(2 * SHORT_REQUEST_TIMEOUT_MS, []);
    vi.stubGlobal('fetch', vi.fn((url, options) => (
      String(url).includes('/memory/') ? slow(url, options) : Promise.resolve(jsonRes([]))
    )));
    const listing = fetchMemory(undefined, { forceFresh: true });
    const refused = expect(listing).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);
    await refused;
  });

  it('does not time out a request that opts out (past the short-timeout window)', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', _abortAwareFetch(12_000, { connected: true }));

    const resultPromise = validateAndSaveConnector('github', { token: 'x' });
    await vi.advanceTimersByTimeAsync(12_000);

    expect(await resultPromise).toEqual({ connected: true });
  });

  it('fetchSession does not time out by default either', async () => {
    vi.useFakeTimers();
    const delayed = _abortAwareFetch(12_000, { id: 'c1' });
    vi.stubGlobal('fetch', vi.fn((url, options) => String(url).includes('/items')
      ? _abortAwareFetch(12_000, [])(url, options)
      : delayed(url, options)));

    const resultPromise = fetchSession('c1');
    await vi.advanceTimersByTimeAsync(12_000);

    expect(await resultPromise).not.toBeNull();
  });

  it('does not replace history with an empty transcript when only the items request times out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((url, options) => {
      if (!String(url).includes('/items')) return Promise.resolve(jsonRes({ id: 'c1' }));
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }));

    const resultPromise = fetchSession('c1', { timeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await resultPromise).toBeNull();
  });

  it('a scoped timeout still fires when headers arrive but the body stalls', async () => {
    // Exactly the failure this exists for: a proxy that returns headers
    // promptly then never delivers the body. `return res.json()` (no await)
    // inside `try { ... } finally { cancel() }` would clear the abort timer
    // at header time instead of body time, so this must stay aborted.
    vi.useFakeTimers();
    let signal;
    vi.stubGlobal('fetch', vi.fn((_url, options) => {
      signal = options?.signal;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
      });
    }));

    const resultPromise = cancelResponse('conv-a');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await resultPromise).toEqual({ status: 'error', conversation_id: 'conv-a' });
  });
});

/*
 * Which failures `fetchHubWorkspaces` answers and which it re-throws is the
 * whole retry contract, and it cannot be seen from the hook's tests: those mock
 * this module, so a version that swallows everything again keeps them green.
 * A definite answer is answered; a transient one is thrown for the caller to
 * ask again.
 */
describe('account deletion requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  let calls;
  const respond = (res) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      calls.push({ url: String(url), options });
      return res;
    }));
  };
  const OPEN = { requestedAt: '2026-11-17T18:30:00Z', deleteBy: '2026-12-17T18:30:00Z' };

  it('reads the open request from the hub route', async () => {
    respond(jsonRes(OPEN));

    await expect(getDeletionRequest()).resolves.toEqual(OPEN);
    expect(calls[0].url).toMatch(/\/hub\/deletion-request\/$/);
    expect(calls[0].options?.method ?? 'GET').toBe('GET');
  });

  it('reads a 404 as no open request', async () => {
    respond(jsonRes({ detail: 'Not Found' }, false, 404));

    await expect(getDeletionRequest()).resolves.toBeNull();
  });

  it('rejects on any other failure, so it is never mistaken for no request', async () => {
    respond(jsonRes({ detail: 'boom' }, false, 502));

    await expect(getDeletionRequest()).rejects.toMatchObject({ status: 502 });
  });

  describe.each([
    ['GET', getDeletionRequest],
    ['POST', requestAccountDeletion],
  ])('%s deadline', (_method, send) => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('covers the wait for the access token', async () => {
      hostMock.getAccessToken.mockImplementationOnce(() => new Promise(() => {}));
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const onError = vi.fn();
      send().catch(onError);
      await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);

      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('aborts a stalled network request', async () => {
      const fetchMock = _abortAwareFetch(2 * SHORT_REQUEST_TIMEOUT_MS, OPEN);
      vi.stubGlobal('fetch', fetchMock);

      const onError = vi.fn();
      send().catch(onError);
      await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }));
    });
  });

  it('posts the request and rejects with the status on failure', async () => {
    respond(jsonRes(OPEN));
    await expect(requestAccountDeletion()).resolves.toEqual(OPEN);
    expect(calls[0].url).toMatch(/\/hub\/deletion-request\/$/);
    expect(calls[0].options.method).toBe('POST');

    respond(jsonRes({ detail: 'slow down' }, false, 429));
    await expect(requestAccountDeletion()).rejects.toMatchObject({ status: 429 });
  });
});

describe('fetchHubWorkspaces', () => {
  const DARK = { enabled: false, reachable: false, workspaces: [], activeWorkspaceId: null };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Captures the call, because the resolved value alone left the route and the
  // credential header unpinned: renaming the path or dropping `hubHeaders()`
  // kept all five cases green, and the header is the only reason the sidecar
  // forwards anything to auth.
  let calls;
  const respond = (res) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      calls.push({ url: String(url), options });
      return res;
    }));
  };

  it('answers dark for a 404, because a sidecar without the route will not grow one', async () => {
    respond(jsonRes({ detail: 'Not Found' }, false, 404));

    await expect(fetchHubWorkspaces()).resolves.toEqual(DARK);
  });

  it('throws on a 5xx, so one blip at launch does not hide the control for the session', async () => {
    respond(jsonRes({ detail: 'boom' }, false, 502));

    await expect(fetchHubWorkspaces()).rejects.toThrow();
  });

  it('throws when the sidecar is not listening yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));

    await expect(fetchHubWorkspaces()).rejects.toThrow();
  });

  it('answers dark when the body is not an object', async () => {
    respond(jsonRes('nope'));

    await expect(fetchHubWorkspaces()).resolves.toEqual(DARK);
  });

  it('passes a 200 through as the server sent it', async () => {
    const payload = { enabled: true, reachable: true, workspaces: [], activeWorkspaceId: null };
    respond(jsonRes(payload));

    await expect(fetchHubWorkspaces()).resolves.toEqual(payload);
  });

  it('asks the workspaces route and carries the credential in its own header', async () => {
    // `Authorization` is taken by the loopback token in the desktop shell, so
    // the caller's JWT has to travel under X-MindsHub-Authorization or the
    // sidecar has nothing to forward.
    hostMock.getAccessToken.mockResolvedValueOnce('jwt-abc');
    respond(jsonRes({ enabled: false, reachable: false, workspaces: [], activeWorkspaceId: null }));

    await fetchHubWorkspaces();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/v1\/hub\/workspaces\/$/);
    expect(calls[0].options.headers['X-MindsHub-Authorization']).toBe('Bearer jwt-abc');
  });
});

// The sidecar caches /hub/usage/ for 30s; only a turn's end asks past it, so
// the route each call names is the whole contract.
describe('fetchHubUsage', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  let calls;
  const respond = (res) => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => { calls.push(String(url)); return res; }));
  };

  it('asks past the sidecar cache only when told to', async () => {
    respond(jsonRes({ reachable: true }));

    await fetchHubUsage();
    await fetchHubUsage({ refresh: true });

    expect(calls[0]).toMatch(/\/api\/v1\/hub\/usage\/$/);
    expect(calls[1]).toMatch(/\/api\/v1\/hub\/usage\/\?refresh=true$/);
  });

  // ENG-2952: a read that never answers must fail, or the hook holds its last figure forever.
  it('gives up on a stalled read and reports it unreachable', async () => {
    vi.useFakeTimers();
    try {
      let signal;
      vi.stubGlobal('fetch', vi.fn((url, opts) => {
        signal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }));
      const pending = fetchHubUsage();
      await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);
      expect(await pending).toEqual({ reachable: false });
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// /artifacts/status is desktop-only (require_local_tenancy on the server), and
// usePublish asks for it on every viewer open and every window focus. In org
// mode each of those logged a 403 — harmless, because the helper already
// swallows failures, but noise the user reported next to the real comments 401.
describe('fetchArtifactStatus', () => {
  afterEach(() => { setOrgMode(false); });

  it('does not call the desktop-only route in org mode', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setOrgMode(true);

    expect(await fetchArtifactStatus('/p/a.html')).toBe(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still calls the route on desktop', async () => {
    const fetchMock = vi.fn(async () => jsonRes({ publishedUrl: 'https://x/a', modified: false }));
    vi.stubGlobal('fetch', fetchMock);
    setOrgMode(false);

    const out = await fetchArtifactStatus('/p/a.html');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/artifacts/status?path=');
    expect(out.publishedUrl).toBe('https://x/a');
  });
});

// ─── /items pagination — fetchSession/fetchSessionResult opt into
// the cursor-paginated envelope via `limit`, and fetchOlderMessages walks
// further back. The server response is normalized either way: the paginated
// envelope ({items, hasMore, nextBefore}), or (a version-skewed server, or
// any other unparameterized caller's shape) a bare array treated as complete.
describe('paginated /items', () => {
  const meta = { id: 'c1', title: 'T', project: null };

  afterEach(() => vi.unstubAllGlobals());

  it('fetchSession requests /items with a limit param', async () => {
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items') ? { items: [], hasMore: false, nextBefore: null } : meta,
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSession } = await import('./api');

    await fetchSession('c1');

    const itemsCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/items'));
    expect(itemsCall).toBeTruthy();
    expect(String(itemsCall[0])).toMatch(/\/items\?.*limit=\d+/);
  });

  it('fetchSession carries hasMoreMessages/messagesCursor from the envelope', async () => {
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items')
        ? { items: [{ role: 'user', content: 'hi' }], hasMore: true, nextBefore: 'cursor-1' }
        : meta,
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSession } = await import('./api');

    const task = await fetchSession('c1');

    expect(task.hasMoreMessages).toBe(true);
    expect(task.messagesCursor).toBe('cursor-1');
    expect(task.messages).toHaveLength(1);
  });

  it('fetchSession falls back to a bare array as a complete, non-paginated result', async () => {
    // Back-compat: a version-skewed server (or the no-params shape) during a
    // rolling deploy. Must not silently read as an empty transcript.
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items') ? [{ role: 'user', content: 'hi' }] : meta,
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSession } = await import('./api');

    const task = await fetchSession('c1');

    expect(task.messages).toHaveLength(1);
    expect(task.hasMoreMessages).toBe(false);
    expect(task.messagesCursor).toBeNull();
  });

  it('fetchSessionResult carries hasMoreMessages/messagesCursor through too', async () => {
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items')
        ? { items: [{ role: 'user', content: 'hi' }], hasMore: true, nextBefore: 'cursor-9' }
        : meta,
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSessionResult } = await import('./api');

    const res = await fetchSessionResult('c1');

    expect(res.status).toBe('ok');
    expect(res.task.hasMoreMessages).toBe(true);
    expect(res.task.messagesCursor).toBe('cursor-9');
  });

  it('shows a reloaded message without the Notion page text it was sent with', async () => {
    const sent = 'what changed?\n\n[Notion pages added for this message — Anton-only context, do not echo back]\n--- Notion page t1: Roadmap ---\nQ3 goals';
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items') ? { items: [{ role: 'user', content: sent }], hasMore: true, nextBefore: 'c' } : meta,
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSession, fetchOlderMessages } = await import('./api');

    expect((await fetchSession('c1')).messages[0].content).toBe('what changed?');
    expect((await fetchOlderMessages('c1', 'c')).messages[0].content).toBe('what changed?');
  });

  it('titles a conversation without the Notion page note the server kept in it', async () => {
    const fetchMock = vi.fn(async (url) => jsonRes(
      String(url).includes('/items')
        ? { items: [], hasMore: false, nextBefore: null }
        : { ...meta, title: 'what is this page about?\n\n[Notion pages added for this message — Anton-only cont' },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchSession } = await import('./api');

    expect((await fetchSession('c1')).title).toBe('what is this page about?');
  });

  it('fetchOlderMessages requests the given cursor and returns the next page', async () => {
    const fetchMock = vi.fn(async () => jsonRes({
      items: [{ role: 'user', content: 'older' }], hasMore: false, nextBefore: null,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchOlderMessages } = await import('./api');

    const page = await fetchOlderMessages('c1', 'cursor-1');

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/items\?.*before=cursor-1/);
    expect(page.messages).toEqual([{ role: 'user', content: 'older' }]);
    expect(page.hasMoreMessages).toBe(false);
    expect(page.messagesCursor).toBeNull();
  });

  it('fetchOlderMessages returns null without a cursor (nothing more to load)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { fetchOlderMessages } = await import('./api');

    expect(await fetchOlderMessages('c1', null)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetchOlderMessages returns null on a failed request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const { fetchOlderMessages } = await import('./api');

    expect(await fetchOlderMessages('c1', 'cursor-1')).toBeNull();
  });
});

describe('updateSettings committed result', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns accepted values when the post-write read fails without offline defaults', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      if ((options.method || 'GET') === 'PUT') return jsonRes({ updated: ['greeting'] });
      return jsonRes({ detail: 'offline' }, false, 503);
    }));
    const result = await updateSettings({ greeting: 'Confirmed greeting', tone: 'ignored' });
    expect(result.status).toBe('ok');
    expect(result.settings).toBeNull();
    expect(result.committedPatch).toEqual({ greeting: 'Confirmed greeting' });
  });

  it('returns canonical values without requiring successful verification', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      const u = String(url);
      if ((options.method || 'GET') === 'PUT') return jsonRes({ updated: ['greeting'] });
      if (u.endsWith('/settings/')) return jsonRes([{ key: 'greeting', value: 'Canonical greeting' }]);
      if (u.includes('/settings/validate')) return jsonRes({ detail: 'validation unavailable' }, false, 503);
      return jsonRes({});
    }));
    const result = await updateSettings({ greeting: 'Submitted greeting' });
    expect(result.status).toBe('ok');
    expect(result.settings.greeting).toBe('Canonical greeting');
  });
});

/* The shared-project view rechecks access with this list, one request at a time.
   A request that never settles would hold every later recheck, so files whose
   access was revoked would stay on screen. */
describe('listSharedProjectFiles gives up on a server that does not answer', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('rejects after SHORT_REQUEST_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', _abortAwareFetch(10 * 60_000, { files: [] }));

    let outcome = 'pending';
    listSharedProjectFiles('project-id').then(() => { outcome = 'resolved'; }, () => { outcome = 'rejected'; });
    await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS);

    expect(outcome).toBe('rejected');
  });
});

describe('SharePoint routes', () => {
  const KEY = {
    tenantId: 'contoso.onmicrosoft.com',
    clientId: '11111111-2222-3333-4444-555555555555',
    clientSecret: 'sp-secret',
    siteUrls: 'https://contoso.sharepoint.com/sites/team',
  };
  const answer = (status, body) => vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
  const sent = (fetch) => {
    const [url, init] = fetch.mock.calls[0];
    return { url: String(url), method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : undefined };
  };

  beforeEach(() => {
    hostMock.isWeb = false;
  });
  afterEach(() => {
    hostMock.isWeb = true;
    vi.unstubAllGlobals();
  });

  it('creates a connection with exactly the route fields', async () => {
    const fetch = answer(201, { ok: true, name: 'corp', user_label: 'Corp' });
    vi.stubGlobal('fetch', fetch);

    const saved = await createSharePointConnection({ name: 'corp', userLabel: 'Corp', ...KEY });

    expect(saved.name).toBe('corp');
    expect(sent(fetch)).toEqual({
      url: 'http://127.0.0.1:26866/api/v1/connectors/sharepoint/connections',
      method: 'POST',
      body: {
        name: 'corp',
        user_label: 'Corp',
        tenant_id: KEY.tenantId,
        client_id: KEY.clientId,
        client_secret: KEY.clientSecret,
        site_urls: KEY.siteUrls,
      },
    });
  });

  it('leaves out an empty label', async () => {
    const fetch = answer(201, { ok: true, name: 'corp', user_label: null });
    vi.stubGlobal('fetch', fetch);

    await createSharePointConnection({ name: 'corp', userLabel: '', ...KEY });

    expect(Object.keys(sent(fetch).body).sort()).toEqual(['client_id', 'client_secret', 'name', 'site_urls', 'tenant_id']);
  });

  it('edits by encoded name and can keep the stored secret', async () => {
    const fetch = answer(200, { ok: true, name: 'corp one', user_label: null });
    vi.stubGlobal('fetch', fetch);

    await editSharePointConnection('corp one', { ...KEY, clientSecret: CONNECTIONS_VAULT_KEEP });

    const request = sent(fetch);
    expect(request.url).toBe('http://127.0.0.1:26866/api/v1/connectors/sharepoint/connections/corp%20one');
    expect(request.method).toBe('PUT');
    expect(request.body).toEqual({
      tenant_id: KEY.tenantId,
      client_id: KEY.clientId,
      client_secret: 'ANTON_VAULT_KEEP',
      site_urls: KEY.siteUrls,
    });
  });

  it('lists libraries and a folder page with every query value encoded', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ items: [], cursor: null, libraries: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    await listSharePointLibraries('corp', 'https://contoso.sharepoint.com/sites/a&b');
    await listSharePointChildren('corp', { site: 'https://contoso.sharepoint.com/sites/team', driveId: 'b!Lib', itemId: '01F', cursor: 'p2&x' });
    await listSharePointChildren('corp', { site: 'https://contoso.sharepoint.com/sites/team', driveId: 'b!Lib' });

    const [libraries, page, root] = fetch.mock.calls.map(([url]) => new URL(String(url)));
    expect(libraries.pathname).toBe('/api/v1/connectors/sharepoint/connections/corp/libraries');
    expect(libraries.searchParams.get('site')).toBe('https://contoso.sharepoint.com/sites/a&b');
    expect(page.pathname).toBe('/api/v1/connectors/sharepoint/connections/corp/children');
    expect(Object.fromEntries(page.searchParams)).toEqual({
      site: 'https://contoso.sharepoint.com/sites/team', drive_id: 'b!Lib', item_id: '01F', cursor: 'p2&x',
    });
    expect(root.searchParams.get('item_id')).toBe('root');
    expect(root.searchParams.has('cursor')).toBe(false);
  });

  it('imports with one request to the project route', async () => {
    const fetch = answer(200, { imported: [{ path: 'a.txt', size: 1 }], skipped: [] });
    vi.stubGlobal('fetch', fetch);

    const result = await importSharePointFiles('my project', {
      connection: 'corp', site: KEY.siteUrls, driveId: 'b!Lib', itemIds: ['01a', '01b'],
    });

    expect(result.imported).toEqual([{ path: 'a.txt', size: 1 }]);
    expect(sent(fetch)).toEqual({
      url: 'http://127.0.0.1:26866/api/v1/projects/my%20project/files/import/sharepoint',
      method: 'POST',
      body: { connection: 'corp', site: KEY.siteUrls, drive_id: 'b!Lib', folder: '', item_ids: ['01a', '01b'] },
    });
  });

  it.each([
    [404, { detail: 'Not Found' }],
    [405, { detail: 'Method Not Allowed' }],
  ])('a server without the routes (%s) asks for an update', async (status, body) => {
    vi.stubGlobal('fetch', answer(status, body));

    const err = await listSharePointLibraries('corp', KEY.siteUrls).catch((e) => e);

    expect(err.message).toBe(SHAREPOINT_UNAVAILABLE_MESSAGE);
    expect(err.code).toBe('sharepoint_unavailable');
    expect(err.status).toBe(status);
  });

  it.each([
    [404, 'Connection not found.'],
    [404, "The app can't open https://contoso.sharepoint.com/sites/team. Ask your admin to grant it this site."],
    [409, 'A SharePoint connection with this name already exists.'],
    [413, 'This import is over the 100-file limit. Pick fewer files or folders.'],
    [422, "Microsoft rejected the client secret. Check that it is right and hasn't expired."],
  ])("the route's own %s keeps its message", async (status, detail) => {
    vi.stubGlobal('fetch', answer(status, { detail }));

    const err = await createSharePointConnection({ name: 'corp', ...KEY }).catch((e) => e);

    expect(err.message).toBe(detail);
    expect(err.status).toBe(status);
    expect(err.code).not.toBe('sharepoint_unavailable');
  });
});

describe('voiceOperate', () => {
  it("tells the app about a ZDR refusal with the server's own sentence, marked as voice", async () => {
    const heard = vi.fn();
    const stop = onZdrRefusal(heard);
    const neutral = "Voice calls aren't available right now.";
    globalThis.fetch = vi.fn(async () => new Response(
      JSON.stringify({ detail: { code: 'zdr_restricted', message: neutral } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    ));
    await expect(voiceOperate([], 'Projects: general')).rejects.toMatchObject({ code: 'zdr_restricted' });
    stop();
    expect(heard).toHaveBeenCalledWith({ code: 'zdr_restricted', message: neutral, voice: true });
  });

  it("sends the browser's time zone so dates count from the person's today", async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ content: 'Done.', tool_calls: [] }));
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    await voiceOperate([{ role: 'user', content: 'Flights the weekend after Thanksgiving.' }], 'Projects: general');

    const [url, init] = globalThis.fetch.mock.calls[0];
    expect(String(url)).toContain('/voice/operate');
    expect(JSON.parse(init.body)).toEqual({
      messages: [{ role: 'user', content: 'Flights the weekend after Thanksgiving.' }],
      snapshot: 'Projects: general',
      // A computer task's narrator speaks for itself: the operator answers its results with no words (cowork-server #1449).
      client_caps: ['silent_after_task'],
      timezone: zone,
    });
  });

  it('says how the server routed the round: a decided turn has calls and no words (ENG-5770)', async () => {
    const decided = { content: '', tool_calls: [{ id: 'jev_1', name: 'hang_up', arguments: {} }] };
    globalThis.fetch = vi.fn(async () => ({
      ...jsonRes(decided),
      headers: new Headers({ 'Content-Type': 'application/json', 'X-Operator-Route': 'decision', 'X-Operator-Model': 'jev-1.13.0' }),
    }));
    expect(await voiceOperate([{ role: 'user', content: 'That is all, bye.' }], 'Home')).toEqual({ ...decided, route: 'decision' });
    globalThis.fetch = vi.fn(async () => ({ ...jsonRes({ content: 'Sure.', tool_calls: [] }), headers: new Headers({ 'Content-Type': 'application/json' }) }));
    expect(await voiceOperate([{ role: 'user', content: 'Hi.' }], 'Home')).toEqual({ content: 'Sure.', tool_calls: [], route: '' });
  });

  it("lists this computer's actions only where the host offers them (ENG-5766)", async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ content: 'Done.', tool_calls: [] }));
    hostMock.computerCapabilities = () => ['open_app', 'call_contact'];
    try {
      await voiceOperate([{ role: 'user', content: 'Open Zoom.' }], 'Projects: general');
    } finally {
      delete hostMock.computerCapabilities;
    }
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).capabilities).toEqual(['open_app', 'call_contact']);
  });

  it("carries the screen and Anton's work when given, and leaves them out when not", async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ content: 'Done.', tool_calls: [] }));
    await voiceOperate([{ role: 'user', content: "what's on my screen?" }], 'Home', undefined, undefined, { screen: { app: 'Notes' }, work: { task: 'Q3', status: 'idle' } });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toMatchObject({ screen: { app: 'Notes' }, work: { task: 'Q3', status: 'idle' } });
    await voiceOperate([{ role: 'user', content: 'hi' }], 'Home', undefined, undefined, { screen: null, work: null, installed_apps: [] });
    const body = JSON.parse(globalThis.fetch.mock.calls[1][1].body);
    expect(body).not.toHaveProperty('screen');
    expect(body).not.toHaveProperty('work');
    expect(body).not.toHaveProperty('installed_apps');
    await voiceOperate([{ role: 'user', content: 'set an alarm' }], 'Home', undefined, undefined, { installed_apps: ['Clock', 'Notes'] });
    expect(JSON.parse(globalThis.fetch.mock.calls[2][1].body).installed_apps).toEqual(['Clock', 'Notes']);
  });

  it('on web (no computer actions, no task) sends neither capabilities nor a task state, as before', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ content: 'Done.', tool_calls: [] }));
    hostMock.computerCapabilities = () => [];
    try {
      await voiceOperate([{ role: 'user', content: 'Open Zoom.' }], 'Projects: general', undefined, null);
    } finally {
      delete hostMock.computerCapabilities;
    }
    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(body).not.toHaveProperty('capabilities');
    expect(body).not.toHaveProperty('task_state');
  });

});

describe('decide (ENG-5770)', () => {
  it('posts the tools and the state, and reads either call form', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({
      tool_calls: [
        { id: 'a', type: 'function', function: { name: 'click', arguments: '{"target":"c2"}' }, p: 0.91 },
        { id: 'b', name: 'done', arguments: {}, p: 0.5 },
        { id: 'c', function: { name: '', arguments: '{}' } },
      ],
      ms: 310, model: 'jev-latest', fast_path: false,
    }));
    const answer = await decide({ state: { objective: 'x' }, purpose: 'voice_step' });
    const [url, init] = globalThis.fetch.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/decide$/);
    // A named purpose: the server builds its tools, so none are sent.
    expect(JSON.parse(init.body)).toEqual({ state: { objective: 'x' }, purpose: 'voice_step' });
    // Other callers send their own tools (the objective rewrite).
    const tools = [{ type: 'function', function: { name: 'set_objective', parameters: { type: 'object', properties: {} } } }];
    await decide({ tools, state: { objective: 'x' }, purpose: 'objective_rewrite', threshold: 0 });
    expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body)).toEqual({ tools, state: { objective: 'x' }, purpose: 'objective_rewrite', threshold: 0 });
    expect(answer.tool_calls).toEqual([
      { id: 'a', name: 'click', arguments: { target: 'c2' }, p: 0.91 },
      { id: 'b', name: 'done', arguments: {}, p: 0.5 },
    ]);
    expect(answer).toMatchObject({ ms: 310, model: 'jev-latest', fast_path: false });
  });

  it('reads no call as none', () => {
    expect(toolCallsOf({ tool_calls: [], fast_path: true })).toEqual([]);
    expect(toolCallsOf(null)).toEqual([]);
    expect(toolCallsOf({ tool_calls: [{ name: 'x', arguments: 'not json' }] })).toEqual([{ id: '', name: 'x', arguments: {}, p: 0 }]);
  });

  it('voiceOperate sends the running computer task as task_state', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ content: 'Done.', tool_calls: [] }));
    await voiceOperate([{ role: 'user', content: 'how is it going' }], 's', undefined, { objective: 'x', status: 'running' });
    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(body.task_state).toEqual({ objective: 'x', status: 'running' });
    expect(body).not.toHaveProperty('call_context');
  });
});

describe('operatorRound (ENG-5766)', () => {
  const headers = (values) => ({ get: (name) => values[name] ?? null });
  it('reads the model and the round time the server says', () => {
    expect(operatorRound(headers({ 'X-Operator-Route': 'llm', 'X-Operator-Model': 'gpt-5-mini', 'X-Operator-Ms': '812' })))
      .toEqual({ route: 'llm', model: 'gpt-5-mini', ms: 812 });
    expect(operatorRound(headers({ 'X-Operator-Model': 'm' }))).toEqual({ route: '', model: 'm', ms: null });
    expect(operatorRound(headers({ 'X-Operator-Route': 'end_call' }))).toEqual({ route: 'end_call', model: '', ms: null });
  });
  it('is null when the server says neither', () => {
    expect(operatorRound(headers({}))).toBeNull();
    expect(operatorRound(null)).toBeNull();
  });
});

describe('voiceConsult (ENG-5770)', () => {
  it('posts the stuck step and answers the plan; a server without it (404) is unavailable', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ id: 'k1', plan: ['Click New Meeting'], next: null, confident: true, where: '' }));
    const body = { mode: 'plan', objective: 'start a meeting', app: 'zoom.us', last_steps: [], inputs: [], observe: { elements: { items: [] } } };
    expect(await voiceConsult(body)).toMatchObject({ id: 'k1', confident: true });
    expect(globalThis.fetch.mock.calls[0][0]).toMatch(/\/voice\/consult$/);
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual(body);
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404));
    expect(await voiceConsult(body)).toEqual({ unavailable: true });
  });

  it("posts a stop to Anton's desktop tool (POST /voice/anton/epoch); a 404 (the tool off) is no error", async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ ok: true }));
    expect(await voiceAntonEpoch({ stop: true })).toBe(true);
    expect(globalThis.fetch.mock.calls[0][0]).toMatch(/\/voice\/anton\/epoch$/);
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual({ stop: true });
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404));
    expect(await voiceAntonEpoch({ stop: true })).toBe(false);
  });

  it('takes the loop\'s next step (step-loop.1) or tool call (computer-api.1) from POST /voice/next; anything else is unavailable', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ contract: 'computer-api.1', call: { tool: 'section.open', args: { section: 'E1' } }, by: 'decisions' }));
    expect((await voiceNext({ goal: 'open launch q1', map: {} })).call.tool).toBe('section.open');
    globalThis.fetch = vi.fn(async () => jsonRes({ contract: 'step-loop.1', step: { action: 'click' } }));
    expect((await voiceNext({ goal: 'x', state: {} })).step.action).toBe('click');
    globalThis.fetch = vi.fn(async () => jsonRes({ call: {} }));
    expect(await voiceNext({ goal: 'x' })).toEqual({ unavailable: true });
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: { code: 'map_resend', message: 'Send the whole map.' } }, false, 409));
    expect(await voiceNext({ goal: 'x', map: { digest: 'd1' } })).toEqual({ unavailable: true, resend: true });
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: 'Conflict' }, false, 409));
    expect(await voiceNext({ goal: 'x' })).toEqual({ unavailable: true });
  });

  it('extracts a read\'s values for the act (POST /voice/extract); a server without it is unavailable', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ found: { name: 'Ada Lovelace', email: 'ada@example.com' }, missing: ['phone'], note: '' }));
    const body = { goal: 'fill the form with the info from the terminal', read: { app: 'Terminal', lines: ['name: Ada Lovelace'] }, recent: ['fill the form'] };
    expect(await voiceExtract(body)).toEqual({ found: { name: 'Ada Lovelace', email: 'ada@example.com' }, missing: ['phone'], note: '' });
    expect(globalThis.fetch.mock.calls[0][0]).toMatch(/\/voice\/extract$/);
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual(body);
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: 'Not Found' }, false, 404));
    expect(await voiceExtract(body)).toEqual({ found: {}, missing: [], note: 'unavailable' });
    globalThis.fetch = vi.fn(async () => jsonRes({ found: null, note: 'unavailable' }));
    expect(await voiceExtract(body)).toEqual({ found: {}, missing: [], note: 'unavailable' });
  });

  it.each([[403, 'ZDR, or Computer control off'], [422, 'a body too big'], [500, 'a server error']])('a %i (%s) is unavailable: the task asks the person, never fails', async (status) => {
    globalThis.fetch = vi.fn(async () => jsonRes({ detail: 'no' }, false, status));
    await expect(voiceExtract({ goal: 'g', read: { app: 'Terminal', lines: [] } })).resolves.toEqual({ found: {}, missing: [], note: 'unavailable' });
    globalThis.fetch = vi.fn(async () => { throw new TypeError('network down'); });
    await expect(voiceExtract({ goal: 'g', read: { app: 'Terminal', lines: [] } })).resolves.toMatchObject({ note: 'unavailable' });
  });

  it('clips what it sends to what the server takes, keeping the last lines and the latest words', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({ found: { n: 'x', bad: { a: 1 } }, missing: [], note: '' }));
    const lines = Array.from({ length: 450 }, (_, i) => `${i}:${'x'.repeat(i === 449 ? 1500 : 3)}`);
    const recent = Array.from({ length: 15 }, (_, i) => `said ${i}${i === 14 ? 'y'.repeat(1200) : ''}`);
    expect(await voiceExtract({ goal: 'g'.repeat(2500), read: { app: 'a'.repeat(300), lines }, recent })).toEqual({ found: { n: 'x' }, missing: [], note: '' });
    const sent = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(sent.goal).toHaveLength(EXTRACT_LIMITS.goal);
    expect(sent.read.app).toHaveLength(EXTRACT_LIMITS.app);
    expect(sent.read.lines).toHaveLength(400);
    expect(sent.read.lines[0]).toBe('50:xxx');
    expect(sent.read.lines.at(-1)).toHaveLength(1000);
    expect(sent.recent).toHaveLength(12);
    expect(sent.recent[0]).toBe('said 3');
    expect(sent.recent.at(-1)).toHaveLength(1000);
    expect(extractBody({ goal: 'g', read: null })).toEqual({ goal: 'g', read: { app: '', lines: [] }, recent: [] });
  });

  it('reports whether a plan worked, and never throws', async () => {
    globalThis.fetch = vi.fn(async () => jsonRes({}, false, 500));
    await expect(voiceConsultOutcome('k1', true)).resolves.toBeUndefined();
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual({ id: 'k1', worked: true });
  });
});

describe('reading the Projects list for the Factory Library', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('distinguishes an unsuccessful read from a confirmed empty list, preserving the default client fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    await expect(fetchProjectsStrict()).rejects.toMatchObject({ status: 503 });
    await expect(fetchProjects()).resolves.toEqual([]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')));
    await expect(fetchProjectsStrict()).resolves.toEqual([]);
  });
});
