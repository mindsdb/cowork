import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UpdateCoordinatorState } from '../../shared/update-coordinator';

// host.ts resolves `window.antontron` into module-level constants at IMPORT
// time (bridge/isElectron/isWeb), so every test must (1) set up or remove the
// bridge, (2) vi.resetModules(), (3) dynamically import a fresh copy.
/** The update state as a watcher sees it right now (null on web), read
 *  through the one public subscription. */
function stateNow(host: { watchUpdateState: (cb: (state: UpdateCoordinatorState) => void) => () => void }): UpdateCoordinatorState | null {
  let last: UpdateCoordinatorState | null = null;
  const off = host.watchUpdateState((state) => { last = state; });
  off();
  return last;
}

async function importHost() {
  vi.resetModules();
  return await import('./host');
}

// The web branches of logout()/getAccessToken() dynamically import
// ../lib/keycloak; mock it so tests never construct a real keycloak-js client
// (its module ctor touches window). getAccessToken returns null, matching real
// keycloak when unauthenticated — the state every test here runs under.
const keycloakMock = vi.hoisted(() => ({
  logout: vi.fn(async () => {}),
  getAccessToken: vi.fn(async () => null),
  listWebOrganizations: vi.fn(),
  switchWebOrganization: vi.fn(),
}));
vi.mock('../lib/keycloak', () => keycloakMock);

// Wraps the real diagnostic so tests can assert which events host.ts emitted.
const diagnosticSpy = vi.hoisted(() => vi.fn());
vi.mock('../../shared/diagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/diagnostics')>();
  return {
    ...actual,
    diagnostic: (...args: Parameters<typeof actual.diagnostic>) => {
      diagnosticSpy(...args);
      actual.diagnostic(...args);
    },
  };
});

// Define only userAgentData: spreading navigator would drop its prototype getters.
// `undefined` models a Chromium without the API.
const withUaPlatformVersion = (platformVersion: unknown) => {
  Object.defineProperty(window.navigator, 'userAgentData', {
    configurable: true,
    value: platformVersion === undefined
      ? undefined
      : { getHighEntropyValues: vi.fn(async () => ({ platformVersion })) },
  });
};

function setUrl(url: string) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);
}

beforeEach(() => {
  diagnosticSpy.mockClear();
  delete (window as unknown as Record<string, unknown>).antontron;
  keycloakMock.listWebOrganizations.mockReset();
  keycloakMock.switchWebOrganization.mockReset();
  keycloakMock.listWebOrganizations.mockResolvedValue({
    ok: true,
    orgs: [],
    activeOrgId: null,
  });
});

afterEach(() => {
  delete (window.navigator as unknown as Record<string, unknown>).userAgentData;
  vi.unstubAllGlobals();
  setUrl('http://localhost:3000/');
});

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('logout()', () => {
  beforeEach(() => keycloakMock.logout.mockClear());

  it('ends the Keycloak session on web (no bridge)', async () => {
    const host = await importHost();
    await host.logout();
    expect(keycloakMock.logout).toHaveBeenCalledTimes(1);
  });

  it('uses the bridge on Electron and never touches Keycloak', async () => {
    const bridgeLogout = vi.fn(async () => {});
    (window as unknown as Record<string, unknown>).antontron = { logout: bridgeLogout };
    const host = await importHost();
    await host.logout();
    expect(bridgeLogout).toHaveBeenCalledTimes(1);
    expect(keycloakMock.logout).not.toHaveBeenCalled();
  });
});

describe('onMindsHubCredentialChanged()', () => {
  it('subscribes through preload and returns its cleanup', async () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    (window as unknown as Record<string, unknown>).antontron = { onMindsHubCredentialChanged: subscribe };
    const host = await importHost();
    const listener = vi.fn();
    const cleanup = host.onMindsHubCredentialChanged(listener);
    expect(subscribe).toHaveBeenCalledWith(listener);
    cleanup();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it.each(['web', 'older desktop'])('is safe on %s without the event bridge', async (shell) => {
    if (shell === 'older desktop') (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();
    const listener = vi.fn();
    host.onMindsHubCredentialChanged(listener)();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("Factory's account state", () => {
  it('reads and follows the state main sends', async () => {
    const pushes: ((state: unknown) => void)[] = [];
    (window as unknown as Record<string, unknown>).antontron = {
      getFactoryAccountState: vi.fn(async () => 'signed_out'),
      onFactoryAccountChanged: vi.fn((cb: (state: unknown) => void) => { pushes.push(cb); return () => {}; }),
    };
    const host = await importHost();
    await expect(host.getFactoryAccountState()).resolves.toBe('signed_out');
    const listener = vi.fn();
    host.onFactoryAccountChanged(listener);
    pushes[0]('signed_in');
    expect(listener).toHaveBeenCalledWith('signed_in');
  });

  it('drops a state this build does not know, from a read or a push', async () => {
    const pushes: ((state: unknown) => void)[] = [];
    (window as unknown as Record<string, unknown>).antontron = {
      getFactoryAccountState: vi.fn(async () => 'expired'),
      onFactoryAccountChanged: vi.fn((cb: (state: unknown) => void) => { pushes.push(cb); return () => {}; }),
    };
    const host = await importHost();
    await expect(host.getFactoryAccountState()).resolves.toBeNull();
    const listener = vi.fn();
    host.onFactoryAccountChanged(listener);
    pushes[0]({ state: 'signed_in' });
    expect(listener).not.toHaveBeenCalled();
  });

  it.each(['web', 'older desktop'])('knows no state on %s without the bridge', async (shell) => {
    if (shell === 'older desktop') (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();
    await expect(host.getFactoryAccountState()).resolves.toBeNull();
    const listener = vi.fn();
    host.onFactoryAccountChanged(listener)();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('MindsHub organizations', () => {
  const ORGS = [
    { id: 'org-acme', name: 'acme', displayName: 'Acme', isPersonal: false },
    { id: 'org-personal', name: 'personal_user-1', displayName: "user@example.com's organization", isPersonal: true },
  ];

  it('lists organizations through the browser Keycloak session on web', async () => {
    keycloakMock.listWebOrganizations.mockResolvedValue({
      ok: true,
      orgs: ORGS,
      activeOrgId: 'org-acme',
    });
    const host = await importHost();

    await expect(host.mindshubListOrgs()).resolves.toEqual({
      orgs: ORGS,
      activeOrgId: 'org-acme',
      reachable: true,
    });
    expect(keycloakMock.listWebOrganizations).toHaveBeenCalledOnce();
  });

  it('marks an unsettled web listing as unreachable so the hook can retry it', async () => {
    keycloakMock.listWebOrganizations.mockResolvedValue({ ok: false, reason: 'network down' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = await importHost();

    await expect(host.mindshubListOrgs()).resolves.toEqual({
      orgs: [],
      activeOrgId: null,
      reachable: false,
    });
  });

  it('switches on web and requires a reload after the tenant commits', async () => {
    keycloakMock.switchWebOrganization.mockResolvedValue({
      ok: true,
      activeOrgId: 'org-personal',
      reloadRequired: true,
      clearTenantState: true,
    });
    const host = await importHost();

    await expect(host.mindshubSwitchOrg('org-personal')).resolves.toEqual({
      ok: true,
      activeOrgId: 'org-personal',
      orgs: [],
      reloadRequired: true,
      clearTenantState: true,
    });
    expect(keycloakMock.switchWebOrganization).toHaveBeenCalledWith('org-personal');
  });

  it('keeps a definitive web refusal in place but reloads an indeterminate result', async () => {
    keycloakMock.switchWebOrganization
      .mockResolvedValueOnce({
        ok: false,
        reason: 'Not a member.',
        reloadRequired: false,
        clearTenantState: false,
      })
      .mockResolvedValueOnce({
        ok: false,
        reason: 'Refresh failed.',
        reloadRequired: true,
        clearTenantState: true,
      });
    const host = await importHost();

    await expect(host.mindshubSwitchOrg('org-nope')).resolves.toMatchObject({
      ok: false,
      error: 'Not a member.',
      reloadRequired: false,
      clearTenantState: false,
    });
    await expect(host.mindshubSwitchOrg('org-personal')).resolves.toMatchObject({
      ok: false,
      error: 'Refresh failed.',
      reloadRequired: true,
      clearTenantState: true,
    });
  });

  it('uses the Electron bridge and never imports the web behavior', async () => {
    const mindshubListOrgs = vi.fn(async () => ({ orgs: ORGS, activeOrgId: 'org-acme' }));
    const mindshubSwitchOrg = vi.fn(async () => ({
      ok: true,
      orgs: ORGS,
      activeOrgId: 'org-personal',
    }));
    (window as unknown as Record<string, unknown>).antontron = {
      mindshubListOrgs,
      mindshubSwitchOrg,
    };
    const host = await importHost();

    await expect(host.mindshubListOrgs()).resolves.toEqual({ orgs: ORGS, activeOrgId: 'org-acme' });
    await expect(host.mindshubSwitchOrg('org-personal')).resolves.toMatchObject({
      ok: true,
      activeOrgId: 'org-personal',
    });
    expect(keycloakMock.listWebOrganizations).not.toHaveBeenCalled();
    expect(keycloakMock.switchWebOrganization).not.toHaveBeenCalled();
  });

  it('passes on a partial desktop read and marks a refused desktop call unreachable, so the hook retries both', async () => {
    const mindshubListOrgs = vi.fn()
      .mockResolvedValueOnce({ orgs: ORGS.slice(0, 1), activeOrgId: 'org-acme', complete: false })
      .mockRejectedValueOnce(new Error('no handler'));
    (window as unknown as Record<string, unknown>).antontron = { mindshubListOrgs };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = await importHost();

    await expect(host.mindshubListOrgs()).resolves.toEqual({ orgs: ORGS.slice(0, 1), activeOrgId: 'org-acme', complete: false });
    await expect(host.mindshubListOrgs()).resolves.toEqual({ orgs: [], activeOrgId: null, reachable: false });
  });

  it('fails closed on an older Electron bridge instead of falling through to web', async () => {
    (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();

    await expect(host.mindshubListOrgs()).resolves.toEqual({ orgs: [], activeOrgId: null });
    await expect(host.mindshubSwitchOrg('org-personal')).resolves.toMatchObject({
      ok: false,
      error: 'Changing organization needs a newer desktop app.',
    });
    expect(keycloakMock.listWebOrganizations).not.toHaveBeenCalled();
    expect(keycloakMock.switchWebOrganization).not.toHaveBeenCalled();
  });
});

describe('mindshubFinalize() across shell versions', () => {
  // Renderer bundles update over the air while `src/main/**` only arrives when
  // the shell relaunches into a new build, so a newer renderer against an older
  // shell is routine (ENG-1047 bounds how much older, see getShellSupport). An
  // older shell's `mindshubFinalize` takes only `organizationId` and silently
  // drops a second argument, which is how an explicit pick would reach main
  // without the flag that protects it (ENG-2199).

  it('routes an explicit pick through the method that proves the shell carries it', async () => {
    const finalize = vi.fn(async () => ({ ok: true }));
    const finalizeChosen = vi.fn(async () => ({ ok: true }));
    (window as unknown as Record<string, unknown>).antontron = {
      mindshubFinalize: finalize,
      mindshubFinalizeChosen: finalizeChosen,
    };
    const host = await importHost();

    await host.mindshubFinalize('org-beta', true);

    expect(finalizeChosen).toHaveBeenCalledWith('org-beta');
    expect(finalize).not.toHaveBeenCalled();
    expect(host.canPickOrganization()).toBe(true);
  });

  it('reports an older shell as unable to take a pick', async () => {
    // The old bridge: `mindshubFinalize` present, the newer method absent.
    const finalize = vi.fn(async () => ({ ok: true }));
    (window as unknown as Record<string, unknown>).antontron = { mindshubFinalize: finalize };
    const host = await importHost();

    expect(host.canPickOrganization()).toBe(false);
  });

  it('still sends a no-pick finalize through the original method', async () => {
    const finalize = vi.fn(async () => ({ ok: true }));
    const finalizeChosen = vi.fn(async () => ({ ok: true }));
    (window as unknown as Record<string, unknown>).antontron = {
      mindshubFinalize: finalize,
      mindshubFinalizeChosen: finalizeChosen,
    };
    const host = await importHost();

    await host.mindshubFinalize();

    expect(finalize).toHaveBeenCalledWith(undefined, undefined);
    expect(finalizeChosen).not.toHaveBeenCalled();
  });
});

describe('web mode (no bridge)', () => {
  it('reports isWeb, platform "web", ui version "web"', async () => {
    const host = await importHost();
    expect(host.isElectron).toBe(false);
    expect(host.isWeb).toBe(true);
    expect(host.getPlatform()).toBe('web');
    expect(host.isMac()).toBe(false);
    await expect(host.getUIVersion()).resolves.toBe('web');
  });

  it('codeModeAvailable is always false on web — no desktop capability bridge exists', async () => {
    const host = await importHost();
    expect(host.codeModeAvailable).toBe(false);
  });

  it('supportsDocumentPreview is true on web, where no bridge decides it', async () => {
    const host = await importHost();
    expect(host.supportsDocumentPreview).toBe(true);
    expect(host.host.supportsDocumentPreview).toBe(true);
  });

  it('getApiOrigin is the page origin; localhost counts as local', async () => {
    const host = await importHost();
    expect(host.getApiOrigin()).toBe('http://localhost:3000');
    expect(host.isLocalApiOrigin()).toBe(true);
  });

  it('a non-loopback web origin is NOT local (server paths must not be shell-opened)', async () => {
    setUrl('https://cowork.example.com/app');
    const host = await importHost();
    expect(host.getApiOrigin()).toBe('https://cowork.example.com');
    expect(host.isLocalApiOrigin()).toBe(false);
  });

  it('OAuth uses the server-side redirect URL, not the IPC flow', async () => {
    const host = await importHost();
    expect(host.getOAuthRedirectUri('gmail')).toBe(
      'http://localhost:3000/api/v1/oauth/callback/gmail',
    );
    await expect(host.oauthConnect({} as never)).resolves.toMatchObject({ ok: false });
  });

  it('OS-level affordances return the documented unsupported shape', async () => {
    const host = await importHost();
    await expect(host.serverStart()).resolves.toEqual({ running: false, error: 'unsupported' });
    await expect(host.serverStop()).resolves.toEqual({ running: false, error: 'unsupported' });
    await expect(host.openPath('/tmp/x')).resolves.toEqual({ ok: false, reason: 'unsupported' });
    await expect(host.showItemInFolder('/tmp/x')).resolves.toEqual({ ok: false, reason: 'unsupported' });
    expect(host.getPathForFile(new File([], 'x.txt'))).toBeNull();
  });

  it('serverInfo reports the live origin as running (web host IS the server)', async () => {
    const host = await importHost();
    await expect(host.serverInfo()).resolves.toEqual({
      running: true,
      starting: false,
      restarting: false,
      stopping: false,
      port: 3000,
      origin: 'http://localhost:3000',
    });
  });

  it('has no server state push on the web', async () => {
    const host = await importHost();
    expect(host.pushesServerState).toBe(false);
    const cb = vi.fn();
    const off = host.onServerState(cb);
    expect(typeof off).toBe('function');
    off();
    expect(cb).not.toHaveBeenCalled();
  });

  it('openExternal falls back to window.open with noopener', async () => {
    const host = await importHost();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await host.openExternal('https://example.com');
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer');
  });

  it('openExternal opens a mailto: link from chat', async () => {
    const host = await importHost();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    open.mockClear();
    await host.openExternal('mailto:team@example.com');
    expect(open).toHaveBeenCalledWith('mailto:team@example.com', '_blank', 'noopener,noreferrer');
  });

  it.each(['javascript:alert(document.domain)', 'file:///etc/passwd', 'data:text/html,<script>1</script>', 'not a url'])(
    'openExternal refuses a non-http(s)/mailto URL instead of opening it: %s',
    async (url) => {
      const host = await importHost();
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      // Spies are not restored between tests in this file, so drop earlier calls.
      open.mockClear();
      await host.openExternal(url);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('openPendingTab opens a blank tab with its opener already cut', async () => {
    const host = await importHost();
    const tab = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    open.mockClear();

    const pending = host.openPendingTab();

    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(pending).not.toBeNull();
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('openPendingTab returns null when the browser blocks the tab', async () => {
    const host = await importHost();
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(host.openPendingTab()).toBeNull();
  });

  it('a pending tab goes to an https address', async () => {
    const host = await importHost();
    const tab = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    expect(host.openPendingTab()?.navigate('https://draft.example/_t/x/index.html')).toBe(true);
    expect(tab.location.replace).toHaveBeenCalledWith('https://draft.example/_t/x/index.html');
  });

  it.each(['javascript:alert(document.domain)', 'file:///etc/passwd', 'not a url'])(
    'a pending tab refuses what openExternal refuses, and stays where it is: %s',
    async (url) => {
      const host = await importHost();
      const tab = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
      vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

      expect(host.openPendingTab()?.navigate(url)).toBe(false);
      expect(tab.location.replace).not.toHaveBeenCalled();
    },
  );

  it('a pending tab the user closed is left closed, and that is not a failure', async () => {
    const host = await importHost();
    const tab = { opener: {}, closed: true, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    expect(host.openPendingTab()?.navigate('https://draft.example/_t/x/index.html')).toBe(true);
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('closing a pending tab the user already closed throws nothing', async () => {
    const host = await importHost();
    const tab = { opener: {}, location: { replace: vi.fn() }, close: vi.fn(() => { throw new Error('gone'); }) };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    expect(() => host.openPendingTab()?.close()).not.toThrow();
    expect(tab.close).toHaveBeenCalled();
  });

  it('MindsHub PKCE bridges refuse with a reason (web uses Keycloak redirect)', async () => {
    const host = await importHost();
    await expect(host.mindshubLogin()).resolves.toMatchObject({ ok: false });
    await expect(host.mindshubSignup()).resolves.toMatchObject({ ok: false });
    await expect(host.mindshubRefresh()).resolves.toMatchObject({ ok: false });
    await expect(host.mindshubFinalize()).resolves.toMatchObject({ ok: false });
  });

  it('awaitBootReady is an immediate no-op without a bridge (ENG-749)', async () => {
    const host = await importHost();
    await expect(host.awaitBootReady()).resolves.toBeUndefined();
  });
});

describe('electron mode (bridge present)', () => {
  it('detects the bridge and reports its platform', async () => {
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin' };
    const host = await importHost();
    expect(host.isElectron).toBe(true);
    expect(host.isWeb).toBe(false);
    expect(host.getPlatform()).toBe('darwin');
    expect(host.isMac()).toBe(true);
  });

  it('codeModeAvailable mirrors the bridge value exactly — only literal true counts', async () => {
    (window as unknown as Record<string, unknown>).antontron = { codeModeAvailable: true };
    let host = await importHost();
    expect(host.codeModeAvailable).toBe(true);

    (window as unknown as Record<string, unknown>).antontron = { codeModeAvailable: false };
    host = await importHost();
    expect(host.codeModeAvailable).toBe(false);

    // Missing field (older/partial bridge) defaults to off, same as web.
    (window as unknown as Record<string, unknown>).antontron = {};
    host = await importHost();
    expect(host.codeModeAvailable).toBe(false);
  });

  it('voiceStepMode is on only when the shell says so (COWORK_VOICE_STEP_MODE); off on an older shell', async () => {
    (window as unknown as Record<string, unknown>).antontron = { voiceStepMode: true };
    expect((await importHost()).voiceStepMode).toBe(true);
    (window as unknown as Record<string, unknown>).antontron = { voiceStepMode: false };
    expect((await importHost()).voiceStepMode).toBe(false);
    (window as unknown as Record<string, unknown>).antontron = {};
    expect((await importHost()).voiceStepMode).toBe(false);
  });

  it('voiceLoop is on only when the shell says so (COWORK_VOICE_LOOP); off on an older shell', async () => {
    (window as unknown as Record<string, unknown>).antontron = { voiceLoop: true };
    expect((await importHost()).voiceLoop).toBe(true);
    (window as unknown as Record<string, unknown>).antontron = {};
    expect((await importHost()).voiceLoop).toBe(false);
  });

  it("voiceDecider is 'simple' only when the shell says so (COWORK_VOICE_DECIDER=simple); '' otherwise and on an older shell", async () => {
    (window as unknown as Record<string, unknown>).antontron = { voiceDecider: 'simple' };
    expect((await importHost()).voiceDecider).toBe('simple');
    (window as unknown as Record<string, unknown>).antontron = { voiceDecider: 'fancy' };
    expect((await importHost()).voiceDecider).toBe('');
    (window as unknown as Record<string, unknown>).antontron = {};
    expect((await importHost()).voiceDecider).toBe('');
  });

  it('voiceComputerApi is on only when the shell says so (COWORK_VOICE_COMPUTER_API); off on an older shell', async () => {
    (window as unknown as Record<string, unknown>).antontron = { voiceComputerApi: true };
    expect((await importHost()).voiceComputerApi).toBe(true);
    (window as unknown as Record<string, unknown>).antontron = {};
    expect((await importHost()).voiceComputerApi).toBe(false);
  });

  it('hears the in-app browser registration only on a shell that hosts the browser', async () => {
    const stop = vi.fn();
    const subscribe = vi.fn(() => stop);
    const cb = vi.fn();
    (window as unknown as Record<string, unknown>).antontron = { supportsInAppBrowser: true, browser: {}, onBrowserRegistered: subscribe };
    let host = await importHost();
    expect(host.host.onInAppBrowserRegistered(cb)).toBe(stop);
    expect(subscribe).toHaveBeenCalledWith(cb);

    subscribe.mockClear();
    for (const bridge of [{ supportsInAppBrowser: false, onBrowserRegistered: subscribe }, { supportsInAppBrowser: true, browser: {} }]) {
      (window as unknown as Record<string, unknown>).antontron = bridge;
      host = await importHost();
      expect(host.onInAppBrowserRegistered(cb)).toEqual(expect.any(Function));
    }
    delete (window as unknown as Record<string, unknown>).antontron;
    host = await importHost();
    expect(host.onInAppBrowserRegistered(cb)).toEqual(expect.any(Function));
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('answers that nothing exists or draws where no shell hosts the in-app browser', async () => {
    const bounds = { x: 0, y: 0, width: 800, height: 800 };
    for (const bridge of [undefined, { supportsInAppBrowser: false }]) {
      if (bridge) (window as unknown as Record<string, unknown>).antontron = bridge;
      else delete (window as unknown as Record<string, unknown>).antontron;
      const host = await importHost();
      await expect(host.inAppBrowser.show('t-a', bounds)).resolves.toEqual({ exists: false, drawn: false });
      await expect(host.inAppBrowser.setBounds(bounds)).resolves.toEqual({ drawn: false });
    }
  });

  it('supportsDocumentPreview is true only when the bridge reports literal true', async () => {
    (window as unknown as Record<string, unknown>).antontron = { supportsDocumentPreview: true };
    const host = await importHost();
    expect(host.supportsDocumentPreview).toBe(true);
    expect(host.host.supportsDocumentPreview).toBe(true);
  });

  it('supportsDocumentPreview is false on a shell whose bridge omits the flag', async () => {
    (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();
    expect(host.supportsDocumentPreview).toBe(false);
    expect(host.host.supportsDocumentPreview).toBe(false);
  });

  it.each([false, 'true', 1, {}])(
    'supportsDocumentPreview is false when the bridge reports %j',
    async (value) => {
      (window as unknown as Record<string, unknown>).antontron = { supportsDocumentPreview: value };
      const host = await importHost();
      expect(host.supportsDocumentPreview).toBe(false);
    },
  );

  it('getApiOrigin under file:// uses the preload-supplied port, falling back to 26866', async () => {
    (window as unknown as Record<string, unknown>).antontron = { serverPort: 12345 };
    setUrl('file:///Applications/app/index.html');
    let host = await importHost();
    expect(host.getApiOrigin()).toBe('http://127.0.0.1:12345');
    expect(host.getCodeControlPlaneOrigin()).toBe('http://127.0.0.1:12345');

    (window as unknown as Record<string, unknown>).antontron = {}; // bridge without serverPort
    host = await importHost();
    expect(host.getApiOrigin()).toBe('http://127.0.0.1:26866');
    expect(host.isLocalApiOrigin()).toBe(true); // loopback → shell-openable
  });

  it('uses a validated reachable control-plane origin for outbound Code runtimes', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      serverPort: 12345,
      codeControlPlaneOrigin: 'https://code.example.test',
    };
    setUrl('file:///Applications/app/index.html');
    const host = await importHost();
    expect(host.getCodeControlPlaneOrigin()).toBe('https://code.example.test');
  });

  it('rejects control-plane URLs with credentials or non-origin paths', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      serverPort: 12345,
      codeControlPlaneOrigin: 'https://user:secret@code.example.test/runtime',
    };
    setUrl('file:///Applications/app/index.html');
    const host = await importHost();
    expect(host.getCodeControlPlaneOrigin()).toBe('http://127.0.0.1:12345');
  });

  it('IPC flows are used: getOAuthRedirectUri is null, calls delegate to the bridge', async () => {
    const serverStart = vi.fn(async () => ({ running: true }));
    const oauthConnect = vi.fn(async () => ({ ok: true, access_token: 't' }));
    (window as unknown as Record<string, unknown>).antontron = { serverStart, oauthConnect };
    const host = await importHost();

    expect(host.getOAuthRedirectUri('gmail')).toBeNull();
    await expect(host.serverStart()).resolves.toEqual({ running: true });
    expect(serverStart).toHaveBeenCalledOnce();
    await host.serverStart({ byPerson: true });
    expect(serverStart).toHaveBeenLastCalledWith({ byPerson: true });
    await expect(host.oauthConnect({ authUrl: 'a' } as never)).resolves.toMatchObject({ ok: true });
    expect(oauthConnect).toHaveBeenCalledWith({ authUrl: 'a' });
  });

  it('pickCodeFolder delegates to the desktop bridge and partial shells fail closed', async () => {
    const pickCodeFolder = vi.fn(async () => ({ ok: true, path: 'C:\\work\\repo' }));
    (window as unknown as Record<string, unknown>).antontron = { pickCodeFolder };
    let host = await importHost();
    await expect(host.pickCodeFolder()).resolves.toEqual({ ok: true, path: 'C:\\work\\repo' });
    expect(pickCodeFolder).toHaveBeenCalledOnce();
    const options = { title: 'Choose where to clone repo', buttonLabel: 'Clone here', message: 'Cowork makes a repo folder.', parent: true };
    await host.pickCodeFolder(options);
    expect(pickCodeFolder).toHaveBeenLastCalledWith(options);

    (window as unknown as Record<string, unknown>).antontron = {};
    host = await importHost();
    await expect(host.pickCodeFolder()).resolves.toMatchObject({ ok: false });
  });

  /* The Library's draft survives a force-quit only when this call reaches
     desktop main, which writes the window's local storage to disk. */
  it('flushLibraryDrafts asks the desktop bridge to write the drafts to disk, and a failed write throws nothing', async () => {
    const flushLibraryDrafts = vi.fn(async () => {});
    (window as unknown as Record<string, unknown>).antontron = { flushLibraryDrafts };
    let host = await importHost();
    host.flushLibraryDrafts();
    expect(flushLibraryDrafts).toHaveBeenCalledOnce();

    flushLibraryDrafts.mockRejectedValueOnce(new Error('No window'));
    host.flushLibraryDrafts();
    await tick();
    expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);

    (window as unknown as Record<string, unknown>).antontron = {};
    host = await importHost();
    expect(() => host.flushLibraryDrafts()).not.toThrow();
  });

  it('a partial bridge (method missing) falls back to the web stub, never throws', async () => {
    // OTA-updated renderers can be newer than the installed main process —
    // a bridge method added in a new UI must degrade, not crash.
    (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();
    expect(host.getPlatform()).toBe('web');
    await expect(host.serverStart()).resolves.toEqual({ running: false, error: 'unsupported' });
    await expect(host.mindshubGetCachedToken()).resolves.toBeNull();
    // An older shell sends no server state, so the renderer keeps reading /health.
    expect(host.pushesServerState).toBe(false);
    expect(() => host.onServerState(() => {})()).not.toThrow();
  });

  it('serverInfo maps the restart and stop states, and onServerState subscribes through the bridge', async () => {
    const off = vi.fn();
    const onServerState = vi.fn(() => off);
    const serverInfo = vi.fn(async () => ({
      running: false, starting: false, restarting: true, stopping: false, port: 26866, origin: 'http://127.0.0.1:26866',
    }));
    (window as unknown as Record<string, unknown>).antontron = { serverInfo, onServerState };
    const host = await importHost();

    await expect(host.serverInfo()).resolves.toEqual({
      running: false, starting: false, restarting: true, stopping: false, port: 26866, origin: 'http://127.0.0.1:26866',
    });
    expect(host.pushesServerState).toBe(true);
    const cb = vi.fn();
    expect(host.onServerState(cb)).toBe(off);
    expect(onServerState).toHaveBeenCalledWith(cb);
  });

  it('awaitBootReady delegates to the bridge and resolves (ENG-749)', async () => {
    const awaitBootReady = vi.fn(async () => ({ ready: true }));
    (window as unknown as Record<string, unknown>).antontron = { awaitBootReady };
    const host = await importHost();
    await expect(host.awaitBootReady()).resolves.toBeUndefined();
    expect(awaitBootReady).toHaveBeenCalledOnce();
  });

  it('awaitBootReady stays gated while the bridge is pending — no renderer-side fail-open (ENG-749)', async () => {
    // The authoritative budget lives in main (boot-gate.ts). The renderer must
    // NOT race a shorter timeout, or a legitimately slow reinstall would release
    // the loading screen while the sidecar is still down. Advancing well past the
    // old 45s cap must not resolve the wait.
    vi.useFakeTimers();
    try {
      (window as unknown as Record<string, unknown>).antontron = {
        awaitBootReady: () => new Promise(() => {}),
      };
      const host = await importHost();
      let resolved = false;
      void host.awaitBootReady().then(() => { resolved = true; });
      // Well past the old 45s cap and the removed 780s main-side budget: the
      // renderer must stay gated for however long main's bounded poll takes.
      await vi.advanceTimersByTimeAsync(900_000);
      expect(resolved).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the one update state (ENG-2296)', () => {
    const shell = (phase: string, over: Record<string, unknown> = {}) => ({ phase, mode: 'auto', channel: 'prod', currentVersion: '1.0.0', ...over });
    type Fn = ReturnType<typeof vi.fn>;
    const setBridge = (bridge: Record<string, unknown>) => {
      (window as unknown as Record<string, unknown>).antontron = bridge;
      return bridge as Record<string, Fn>;
    };
    /** A shell with UPDATE_STATE; `push` delivers a state from main. */
    const newerShell = (over: Record<string, unknown> = {}) => {
      const ctl: { push: (s: unknown) => void; off: Fn } = { push: () => {}, off: vi.fn() };
      const bridge = setBridge({
        getUpdateState: vi.fn(async () => ({ action: null })),
        onUpdateState: vi.fn((cb: (s: unknown) => void) => { ctl.push = cb; return ctl.off; }),
        onUpdateStatus: vi.fn(),
        onShellAutoUpdate: vi.fn(),
        ...over,
      });
      return { ...ctl, bridge, push: (s: unknown) => ctl.push(s) };
    };
    /** A shell that predates UPDATE_STATE: the renderer composes the state from
     *  its OTA status and shell snapshot channels. */
    const olderShell = (over: Record<string, unknown> = {}) => {
      const cb: { ota: (s: unknown) => void; shell: (s: unknown) => void } = { ota: () => {}, shell: () => {} };
      const offs = { ota: vi.fn(), shell: vi.fn() };
      const bridge = setBridge({
        onUpdateStatus: vi.fn((fn: (s: unknown) => void) => { cb.ota = fn; return offs.ota; }),
        onShellAutoUpdate: vi.fn((fn: (s: unknown) => void) => { cb.shell = fn; return offs.shell; }),
        getShellAutoUpdate: vi.fn(async () => shell('idle')),
        getShellUpdate: vi.fn(async () => null),
        ...over,
      });
      return { bridge, offs, ota: (s: unknown) => cb.ota(s), shell: (s: unknown) => cb.shell(s) };
    };

    it('shares one bridge subscription across watchers on a newer shell, and tears it down with the last', async () => {
      const main = newerShell({ getUpdateState: vi.fn(async () => ({ action: 'relaunch' })), applyUpdates: vi.fn(async () => true) });
      const host = await importHost();
      const first = vi.fn();
      const second = vi.fn();
      const offFirst = host.watchUpdateState(first);
      const offSecond = host.watchUpdateState(second);
      await vi.waitFor(() => expect(first).toHaveBeenCalledWith({ action: 'relaunch' }));
      expect(second).toHaveBeenCalledWith({ action: 'relaunch' });
      expect(main.bridge.getUpdateState).toHaveBeenCalledTimes(1);
      expect(main.bridge.onUpdateState).toHaveBeenCalledTimes(1);
      expect(main.bridge.onUpdateStatus).not.toHaveBeenCalled();
      expect(main.bridge.onShellAutoUpdate).not.toHaveBeenCalled();
      offFirst();
      main.push({ action: 'reload' });
      expect(first).not.toHaveBeenLastCalledWith({ action: 'reload' });
      expect(second).toHaveBeenLastCalledWith({ action: 'reload' });
      offSecond();
      expect(main.off).toHaveBeenCalledOnce();
      host.watchUpdateState(vi.fn());
      expect(main.bridge.onUpdateState).toHaveBeenCalledTimes(2);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]>([
      ['revisions order them', { action: null, applying: 'downloading', revision: 5 }, { action: 'reload', applying: null, revision: 4 }, { action: null, applying: 'downloading', revision: 5 }],
      ['without revisions the push that landed first wins', { action: 'relaunch' }, { action: 'reload' }, { action: 'relaunch' }],
    ])('a mount-time pull that resolves after a push does not replace it: %s', async (_name, pushed, pulled, expected) => {
      let resolvePull!: (s: unknown) => void;
      const main = newerShell({ getUpdateState: vi.fn(() => new Promise((r) => { resolvePull = r; })) });
      const host = await importHost();
      const seen = vi.fn();
      host.watchUpdateState(seen);
      main.push(pushed);
      resolvePull(pulled);
      await new Promise((r) => setTimeout(r, 0));
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenLastCalledWith(expected);
      if (typeof pushed.revision === 'number') {
        main.push({ action: 'reload', revision: 3 });
        expect(seen).toHaveBeenCalledTimes(1);
        main.push({ action: 'reload', revision: 6 });
        expect(seen).toHaveBeenLastCalledWith({ action: 'reload', revision: 6 });
      }
    });

    it('sends the clicked action to main and passes a stale answer through', async () => {
      const main = newerShell({ applyUpdates: vi.fn(async () => 'stale') });
      const host = await importHost();
      expect(await host.applyUpdates({ action: 'download' })).toBe('stale');
      expect(main.bridge.applyUpdates).toHaveBeenCalledWith({ action: 'download' });
      expect(main.bridge.applyUpdates).toHaveBeenCalledTimes(1);
    });

    it('composes the same state on an older shell, registering its legacy listeners once and removing them with the last watcher', async () => {
      const old = olderShell({ applyUpdate: vi.fn(async () => true), installShellAutoUpdate: vi.fn(async () => true) });
      const host = await importHost();
      const seen = vi.fn();
      const offFirst = host.watchUpdateState(seen);
      const offSecond = host.watchUpdateState(vi.fn());
      // The shell reads wait on the macOS version check first.
      await tick();
      expect(old.bridge.onUpdateStatus).toHaveBeenCalledTimes(1);
      expect(old.bridge.onShellAutoUpdate).toHaveBeenCalledTimes(1);
      expect(old.bridge.getShellAutoUpdate).toHaveBeenCalledTimes(1);
      expect(old.bridge.getShellUpdate).toHaveBeenCalledTimes(1);
      expect(seen.mock.calls[0][0]).toMatchObject({ action: null, applying: null });
      old.ota({ phase: 'available', version: '2.26.10.7.1' });
      expect(seen.mock.lastCall![0]).toMatchObject({ action: 'reload', ui: { status: 'ready', version: '2.26.10.7.1' } });
      old.shell(shell('ready-to-install', { targetVersion: '2.26.10.9.1' }));
      await tick();
      expect(seen.mock.lastCall![0]).toMatchObject({ action: 'relaunch', ui: { status: 'ready' } });
      await host.applyUpdates();
      expect(old.bridge.installShellAutoUpdate).toHaveBeenCalledWith({});
      expect(old.bridge.applyUpdate).not.toHaveBeenCalled();
      old.ota({ phase: 'shell-available', version: '2.26.10.9.1', downloadUrl: 'https://x/y.pkg' });
      expect(stateNow(host)!.shell.manual).toBe(false);
      old.shell(shell('idle'));
      await tick();
      expect(stateNow(host)!).toMatchObject({ action: 'open-download-page', shell: { manual: true, manualDownloadUrl: 'https://x/y.pkg' } });
      offFirst();
      expect(old.offs.ota).not.toHaveBeenCalled();
      offSecond();
      expect(old.offs.ota).toHaveBeenCalledOnce();
      expect(old.offs.shell).toHaveBeenCalledOnce();
    });

    it('releases legacy boot progress when a failed server reinstall ends without navigation', async () => {
      let finishBoot!: () => void;
      const old = olderShell({ awaitBootReady: () => new Promise<void>(resolve => { finishBoot = resolve; }) });
      const host = await importHost();
      const off = host.watchUpdateState(vi.fn());
      const ready = host.awaitBootReady();
      old.ota({ phase: 'downloading' });
      expect(stateNow(host)?.applying).toBe('downloading');
      finishBoot();
      await ready;
      expect(stateNow(host)?.applying).toBeNull();
      old.ota({ phase: 'reloading' });
      expect(stateNow(host)?.applying).toBeNull();
      old.ota({ phase: 'available', version: 'ui-1' });
      expect(stateNow(host)?.action).toBe('reload');
      off();
    });

    it('ignores unsolicited progress without a legacy boot completion signal', async () => {
      const old = olderShell();
      const host = await importHost();
      const off = host.watchUpdateState(vi.fn());
      old.ota({ phase: 'downloading' });
      expect(stateNow(host)?.applying).toBeNull();
      old.ota({ phase: 'available', version: 'ui-1' });
      expect(stateNow(host)?.action).toBe('reload');
      off();
    });

    it('on an older shell a reload shows progress and reports a failure from the composed state', async () => {
      const old = olderShell({ applyUpdate: vi.fn(async () => false) });
      const host = await importHost();
      const seen = vi.fn();
      host.watchUpdateState(seen);
      old.ota({ phase: 'available', version: 'ui-1' });
      expect(await host.applyUpdates()).toBe(false);
      expect(old.bridge.applyUpdate).toHaveBeenCalledOnce();
      expect(seen.mock.calls.map((c) => (c[0] as { ui: { status: string } }).ui.status)).toContain('applying');
      expect(seen.mock.lastCall![0]).toMatchObject({ action: 'reload', ui: { status: 'failed' } });
    });

    it('on an older shell the reload behind an installer notice runs only when named', async () => {
      const old = olderShell({ getShellAutoUpdate: vi.fn(async () => shell('disabled')), applyUpdate: vi.fn(async () => true) });
      const host = await importHost();
      host.watchUpdateState(vi.fn());
      await tick();
      old.ota({ phase: 'available', version: 'ui-1' });
      old.ota({ phase: 'shell-available', version: 'sh-2', downloadUrl: 'https://x/y.pkg' });
      // A shell-available push also waits on the macOS version check.
      await tick();
      expect(await host.applyUpdates()).toBe(false);
      expect(old.bridge.applyUpdate).not.toHaveBeenCalled();
      expect(await host.applyUpdates({ action: 'reload' })).toBe(true);
      expect(old.bridge.applyUpdate).toHaveBeenCalledOnce();
    });

    it('on an older shell a Download click the state no longer offers runs nothing', async () => {
      const old = olderShell({ installShellAutoUpdate: vi.fn(async () => true), downloadShellAutoUpdate: vi.fn(async () => shell('downloading')) });
      const host = await importHost();
      host.watchUpdateState(vi.fn());
      old.shell(shell('available', { mode: 'manual', targetVersion: 'v' }));
      old.shell(shell('ready-to-install', { mode: 'manual', targetVersion: 'v' }));
      await tick();
      expect(await host.applyUpdates({ action: 'download' })).toBe('stale');
      expect(old.bridge.installShellAutoUpdate).not.toHaveBeenCalled();
      expect(old.bridge.downloadShellAutoUpdate).not.toHaveBeenCalled();
      expect(await host.applyUpdates({ action: 'relaunch' })).toBe(true);
      expect(old.bridge.installShellAutoUpdate).toHaveBeenCalledOnce();
    });

    it('on an older shell a manual check feeds the offer, but never turns an auto-updater download into a stale notice', async () => {
      const summary = (over: Record<string, unknown>) => ({ ok: true, offline: false, updateAvailable: true, uiUpdateAvailable: false, serverUpdateAvailable: false, shellUpdateAvailable: false, ...over });
      const old = olderShell({ checkForUpdate: vi.fn(async () => ({ updateAvailable: true, newVersion: '2.26.10.7.1' })) });
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
      const host = await importHost();
      host.watchUpdateState(vi.fn());
      // A shell old enough to answer with the UI-only reply.
      await host.checkForUpdates();
      expect(stateNow(host)!).toMatchObject({ action: 'reload', ui: { status: 'ready', version: '2.26.10.7.1' } });
      // The summary flags the shell update the auto-updater is downloading.
      old.bridge.checkForUpdate.mockResolvedValue(summary({ shellUpdateAvailable: true, shellVersion: '2.26.10.9.1' }));
      old.shell(shell('downloading', { targetVersion: '2.26.10.9.1' }));
      await host.checkForUpdates();
      expect(stateNow(host)!.shell.manual).toBe(false);
      old.shell(shell('failed', { recoverable: true, errorCode: 'check-stalled' }));
      expect(stateNow(host)!.shell.manual).toBe(false);
      // With the auto-updater out of the picture the summary is the notice, and a no clears it.
      old.shell(shell('disabled'));
      await host.checkForUpdates();
      expect(stateNow(host)!).toMatchObject({ shell: { manual: true } });
      old.bridge.checkForUpdate.mockResolvedValue(summary({ updateAvailable: false }));
      await host.checkForUpdates();
      expect(stateNow(host)!.shell.manual).toBe(false);
    });

    it('publishes nothing on web', async () => {
      const host = await importHost();
      const seen = vi.fn();
      host.watchUpdateState(seen)();
      expect(seen).not.toHaveBeenCalled();
      expect(stateNow(host)).toBeNull();
      expect(await host.applyUpdates()).toBe(false);
    });
  });

  it('getUIVersion unwraps both string and {ui, app} object shapes', async () => {
    (window as unknown as Record<string, unknown>).antontron = { getUIVersion: async () => '1.2.3' };
    let host = await importHost();
    await expect(host.getUIVersion()).resolves.toBe('1.2.3');

    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ ui: '2.0.0', app: '1.0.0' }),
    };
    host = await importHost();
    await expect(host.getUIVersion()).resolves.toBe('2.0.0');
  });

  it('pickDriveFiles delegates to the bridge and returns its result', async () => {
    const oauthPickDriveFiles = vi.fn(async () => ({ ok: true, files: [], newFiles: [] }));
    (window as unknown as Record<string, unknown>).antontron = { oauthPickDriveFiles };
    const host = await importHost();

    const result = await host.pickDriveFiles('google_drive', 'my-conn', 'me@example.com', ['id1'], 'proj-1');
    expect(oauthPickDriveFiles).toHaveBeenCalledWith({
      engine: 'google_drive',
      name: 'my-conn',
      accountEmail: 'me@example.com',
      fileIds: ['id1'],
      projectName: 'proj-1',
    });
    expect(result).toEqual({ ok: true, files: [], newFiles: [] });
  });

  it('cancelDrivePicker calls the bridge when present', async () => {
    const oauthCancelPicker = vi.fn(async () => {});
    (window as unknown as Record<string, unknown>).antontron = { oauthCancelPicker };
    const host = await importHost();

    await host.cancelDrivePicker();
    expect(oauthCancelPicker).toHaveBeenCalledOnce();
  });

  // ---- web Drive Picker (in-page overlay) --------------------------------
  //
  // The web flow renders Google's Picker inside the SPA's own already-
  // authenticated document. There is no second window anywhere in it, which
  // is what removed the whole class of popup-blocked / expired-click-
  // activation / header-less-navigation failures the previous design had.

  /** Installs a fake Google Picker SDK the way a real page load leaves it:
   *  the api.js <script> already in the document and `window.gapi` present,
   *  so host.ts takes its "already loaded" branch synchronously. Returns the
   *  hooks a test needs to drive the widget. */
  function installFakeGooglePicker() {
    const script = document.createElement('script');
    // Non-JS type so happy-dom's script loader ignores the src (it refuses
    // real network loads and would log a DOMException per test); host.ts
    // finds it by the src attribute either way.
    script.type = 'text/plain';
    script.setAttribute('src', 'https://apis.google.com/js/api.js');
    document.head.appendChild(script);

    const built: { callback?: (data: unknown) => void; visible: boolean[] } = { visible: [] };
    const builder: Record<string, unknown> = {};
    for (const method of ['setOAuthToken', 'setDeveloperKey', 'setAppId', 'setTitle', 'enableFeature', 'addView']) {
      builder[method] = vi.fn(() => builder);
    }
    builder.setCallback = vi.fn((cb: (data: unknown) => void) => { built.callback = cb; return builder; });
    builder.build = vi.fn(() => ({ setVisible: (v: boolean) => built.visible.push(v) }));

    class FakeDocsView {
      setFileIds() { return this; }
      setOwnedByMe() { return this; }
      setEnableDrives() { return this; }
    }

    (window as unknown as Record<string, unknown>).gapi = {
      load: (_name: string, opts: { callback: () => void }) => opts.callback(),
    };
    (window as unknown as Record<string, unknown>).google = {
      picker: {
        PickerBuilder: function PickerBuilder() { return builder; },
        DocsView: FakeDocsView,
        ViewId: { DOCS: 'docs' },
        Feature: { MULTISELECT_ENABLED: 'multi', SUPPORT_DRIVES: 'drives' },
        Action: { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error' },
      },
    };
    return { built, builder, cleanup: () => script.remove() };
  }

  /** fetch double: the token mint, then the picked-files PATCH. */
  function stubPickerFetch(patchImpl?: () => unknown) {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('/picker/token')) {
        return {
          ok: true,
          json: async () => ({
            access_token: 'live-token', api_key: 'picker-key',
            app_id: 'app-1', account_email: 'me@example.com',
          }),
        };
      }
      if (url.includes('/picked-files')) {
        if (patchImpl) return patchImpl();
        return { ok: true, json: async () => ({ ok: true, files: [{ id: 'f1', name: 'doc.pdf' }] }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));
    return calls;
  }

  it('pickDriveFiles on web renders the picker in-page and never opens a window', async () => {
    const { built, builder, cleanup } = installFakeGooglePicker();
    stubPickerFetch();
    const open = vi.spyOn(window, 'open');
    open.mockClear();
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com', undefined, 'proj-1');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));

    // The whole point of this design: no popup, ever.
    expect(open).not.toHaveBeenCalled();
    expect(built.visible).toEqual([true]);
    expect(builder.setOAuthToken).toHaveBeenCalledWith('live-token');
    expect(builder.setDeveloperKey).toHaveBeenCalledWith('picker-key');
    expect(builder.setAppId).toHaveBeenCalledWith('app-1');

    built.callback!({ action: 'picked', docs: [{ id: 'f1', name: 'doc.pdf', mimeType: 'application/pdf' }] });
    await expect(result).resolves.toMatchObject({
      ok: true,
      newFiles: [expect.objectContaining({ id: 'f1', name: 'doc.pdf' })],
    });
    cleanup();
  });

  it('a picked file is persisted to the connection before the pick reports success', async () => {
    const { built } = installFakeGooglePicker();
    const calls = stubPickerFetch();
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com', undefined, 'proj-1');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));
    built.callback!({ action: 'picked', docs: [{ id: 'f1', name: 'doc.pdf' }] });
    await result;

    // drive.file only covers files this app created, so the grant has to be
    // recorded server-side or the agent never learns the file exists.
    const patch = calls.find((c) => c.url.includes('/picked-files'));
    expect(patch?.init?.method).toBe('PATCH');
    expect(JSON.parse(patch!.init!.body as string)).toEqual({
      files: [expect.objectContaining({ id: 'f1', projects: ['proj-1'] })],
    });
  });

  it('a failed persist fails the whole pick — the UI must not show ungranted files as granted', async () => {
    const { built, cleanup } = installFakeGooglePicker();
    stubPickerFetch(() => ({ ok: false, status: 500, json: async () => ({ detail: 'nope' }) }));
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));
    built.callback!({ action: 'picked', docs: [{ id: 'f1', name: 'doc.pdf' }] });

    await expect(result).resolves.toMatchObject({ ok: false });
    cleanup();
  });

  it('a Cancel click resolves as a successful empty pick (matching Electron), and persists nothing', async () => {
    const { built, cleanup } = installFakeGooglePicker();
    const calls = stubPickerFetch();
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));
    built.callback!({ action: 'cancel' });

    await expect(result).resolves.toEqual({ ok: true, files: [], newFiles: [] });
    expect(calls.some((c) => c.url.includes('/picked-files'))).toBe(false);
    cleanup();
  });

  it('an in-widget ERROR resolves the pick instead of hanging it forever', async () => {
    // Without an Action.ERROR branch nothing settles the promise and the
    // caller waits forever. The common trigger is an active-account
    // mismatch: the widget renders under whichever Google account is
    // ambient in the browser, not the one the token is scoped to.
    const { built, cleanup } = installFakeGooglePicker();
    stubPickerFetch();
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));
    built.callback!({ action: 'error' });

    await expect(result).resolves.toMatchObject({ ok: false });
    expect((await result).reason).toMatch(/active Google account/);
    cleanup();
  });

  it('a picker that never reports anything is settled by the stuck backstop, not left hanging', async () => {
    // The failure the callback cannot see: a static Google 403 inside the
    // widget's iframe runs no picker JS, so PICKED/CANCEL/ERROR never fire.
    // The popup flow this replaced survived it because the user could close
    // the window; in-page there is nothing to close.
    vi.useFakeTimers();
    try {
      const { built, cleanup } = installFakeGooglePicker();
      stubPickerFetch();
      const host = await importHost();

      const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com');
      await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));
      // Nothing is ever reported by the widget.
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);

      await expect(result).resolves.toMatchObject({ ok: false });
      expect((await result).reason).toMatch(/active Google account/);
      // The stuck widget is dismissed rather than left on screen.
      expect(built.visible).toEqual([true, false]);
      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects malformed drive file ids before minting a token, matching Electron', async () => {
    const { cleanup } = installFakeGooglePicker();
    const calls = stubPickerFetch();
    const host = await importHost();

    await expect(
      host.pickDriveFiles('google_drive', 'conn', 'me@example.com', ['../etc/passwd']),
    ).resolves.toMatchObject({ ok: false });
    // Rejected before any network call — same gate drive-picker-service.ts runs.
    expect(calls).toHaveLength(0);
    cleanup();
  });

  it('a failed token mint reports the failure and never loads the picker', async () => {
    const { built, cleanup } = installFakeGooglePicker();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 503, json: async () => ({ detail: 'Picker is not configured.' }),
    })));
    const host = await importHost();

    await expect(host.pickDriveFiles('google_drive', 'conn', 'me@example.com'))
      .resolves.toMatchObject({ ok: false, reason: 'Picker is not configured.' });
    expect(built.callback).toBeUndefined();
    cleanup();
  });

  it('cancelDrivePicker resolves an open in-page pick as cancelled', async () => {
    const { built, cleanup } = installFakeGooglePicker();
    stubPickerFetch();
    const host = await importHost();

    const result = host.pickDriveFiles('google_drive', 'conn', 'me@example.com');
    await vi.waitFor(() => expect(built.callback).toBeTypeOf('function'));

    await host.cancelDrivePicker();
    await expect(result).resolves.toEqual({ ok: false, reason: 'cancelled' });
    cleanup();
  });

  it('getVersionInfo reports app/ui/source distinctly (OTA never masks the shell)', async () => {
    // OTA active: ui is the cached bundle, app is the installed shell — kept
    // separate so the App row can't drift to the OTA version (ENG-213 / G1).
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.6.1', ui: '2.26.7.13.1', source: 'ota' }),
    };
    let host = await importHost();
    await expect(host.getVersionInfo()).resolves.toEqual({
      app: '2.26.7.6.1', ui: '2.26.7.13.1', source: 'ota', buildKind: null,
    });

    // Bundled: no OTA cache → ui null, source 'bundled'.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.6.1', ui: null, source: 'bundled' }),
    };
    host = await importHost();
    await expect(host.getVersionInfo()).resolves.toEqual({
      app: '2.26.7.6.1', ui: null, source: 'bundled', buildKind: null,
    });
  });

  it('getShellUpdate maps the cached main status to the renderer shape when a reinstall is pending', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      getShellUpdate: async () => ({
        available: true, currentVersion: '2.26.7.13.1', latestVersion: '2.26.7.20.1', downloadUrl: 'https://x/y.pkg',
      }),
    };
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toEqual({
      version: '2.26.7.20.1', currentVersion: '2.26.7.13.1', downloadUrl: 'https://x/y.pkg',
    });
  });

  it('getShellUpdate returns null when a new shell reports nothing pending', async () => {
    (window as unknown as Record<string, unknown>).antontron = { getShellUpdate: async () => ({ available: false }) };
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toBeNull();
  });

  it('exposes getShellUpdate on the curated `host` object, not just as a named export', async () => {
    // App.jsx calls host.getShellUpdate() through the bundled `host` object; a
    // method present only as a named export would be a runtime TypeError there.
    (window as unknown as Record<string, unknown>).antontron = { getShellUpdate: async () => ({ available: false }) };
    const mod = await importHost();
    expect(typeof mod.host.getShellUpdate).toBe('function');
    await expect(mod.host.getShellUpdate()).resolves.toBeNull();
  });

  it('checkForUpdates normalizes the legacy UI-only reply from an older shell', async () => {
    // OTA renderers can be newer than main/preload. Older shells return the
    // original checkForUIUpdate shape, which has no `ok` discriminator.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.20.1', ui: null, source: 'bundled' }),
      checkForUpdate: async () => ({
        updateAvailable: true,
        applied: false,
        newVersion: '2.26.7.20.1',
      }),
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ shellVersion: '2.26.7.20.1' }),
    })));
    const host = await importHost();
    await expect(host.checkForUpdates()).resolves.toEqual({
      ok: true,
      offline: false,
      updateAvailable: true,
      uiUpdateAvailable: true,
      serverUpdateAvailable: false,
      shellUpdateAvailable: false,
      uiVersion: '2.26.7.20.1',
    });
  });

  it('falls back to a renderer-side manifest check on a shell too old for the bridge (ENG-1103)', async () => {
    // Old shell: a real bridge, but no getShellUpdate handler. This is the
    // cohort that would otherwise never be told a newer app version exists.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.10.1', ui: null, source: 'bundled' }),
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ version: '2.26.7.10.1', url: 'u', sha256: 's', shellVersion: '2.26.7.20.1' }),
    })));
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toEqual({ version: '2.26.7.20.1', currentVersion: '2.26.7.10.1' });
  });

  it('the renderer-side fallback fails closed: not-newer, missing shellVersion, or a bad fetch → null', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.20.1', ui: null, source: 'bundled' }),
    };
    // Published shell equals installed → not strictly newer.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ shellVersion: '2.26.7.20.1' }) })));
    let host = await importHost();
    await expect(host.getShellUpdate()).resolves.toBeNull();
    // Manifest carries no shellVersion (a UI-only publish).
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '2.26.7.30.1' }) })));
    host = await importHost();
    await expect(host.getShellUpdate()).resolves.toBeNull();
    // The fetch itself fails.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    host = await importHost();
    await expect(host.getShellUpdate()).resolves.toBeNull();
  });

  it('a new shell (bridge has getShellUpdate) never hits the network fallback', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ shellVersion: '9.26.9.9.9' }) }));
    vi.stubGlobal('fetch', fetchSpy);
    (window as unknown as Record<string, unknown>).antontron = { getShellUpdate: async () => ({ available: false }) };
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a manual legacy check keeps a renderer-detected shell update in the unified result', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.10.1', ui: null, source: 'bundled' }),
      checkForUpdate: async () => ({
        updateAvailable: false,
        applied: false,
      }),
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ shellVersion: '2.26.7.20.1' }),
    })));
    const host = await importHost();
    await expect(host.checkForUpdates()).resolves.toEqual({
      ok: true,
      offline: false,
      updateAvailable: true,
      uiUpdateAvailable: false,
      serverUpdateAvailable: false,
      shellUpdateAvailable: true,
      shellVersion: '2.26.7.20.1',
    });
  });

  it('bridges the authoritative shell auto-update snapshot and commands', async () => {
    const snapshot = {
      phase: 'ready-to-install' as const,
      mode: 'auto' as const,
      channel: 'prod' as const,
      currentVersion: '2.260713.1',
      targetVersion: '2.260720.1',
    };
    const installShellAutoUpdate = vi.fn(async () => true);
    (window as unknown as Record<string, unknown>).antontron = {
      getShellAutoUpdate: async () => snapshot,
      installShellAutoUpdate,
    };
    const mod = await importHost();
    await expect(mod.host.getShellAutoUpdate()).resolves.toEqual(snapshot);
    await expect(mod.host.installShellAutoUpdate()).resolves.toBe(true);
    expect(installShellAutoUpdate).toHaveBeenCalledTimes(1);
  });

  it('getVersionInfo degrades to web facts when the bridge lacks the method', async () => {
    (window as unknown as Record<string, unknown>).antontron = {}; // partial bridge
    const host = await importHost();
    await expect(host.getVersionInfo()).resolves.toEqual({ app: '', ui: null, source: 'web', buildKind: null });
  });

  it('getVersionInfo normalizes legacy shells that omit `source`', async () => {
    // Old bundled shape: `ui: 'bundled'` sentinel, no `source`. The sentinel is
    // not a version → ui null, source bundled (not the literal "bundled").
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.6.1', ui: 'bundled' }),
    };
    let host = await importHost();
    await expect(host.getVersionInfo()).resolves.toEqual({
      app: '2.26.7.6.1', ui: null, source: 'bundled', buildKind: null,
    });

    // Old OTA shape: a real `ui` version but no `source` → infer OTA.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.7.6.1', ui: '2.26.7.13.1' }),
    };
    host = await importHost();
    await expect(host.getVersionInfo()).resolves.toEqual({
      app: '2.26.7.6.1', ui: '2.26.7.13.1', source: 'ota', buildKind: null,
    });
  });

  it('getVersionInfo passes through a known buildKind and nulls an unrecognized one', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: 'x.y.z', ui: null, source: 'bundled', buildKind: 'stable' }),
    };
    let host = await importHost();
    await expect(host.getVersionInfo()).resolves.toMatchObject({ buildKind: 'stable' });

    // A kind this renderer doesn't know (newer shell) must not leak through
    // untyped — the UI treats unknown as absent.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: 'x.y.z', ui: null, source: 'bundled', buildKind: 'canary' }),
    };
    host = await importHost();
    await expect(host.getVersionInfo()).resolves.toMatchObject({ buildKind: null });
  });

  /* Desktop main tells the sidecar the language a launch names, so an Anton
     agent's first turn answers in the language the app shows. */
  it("names the app's language on each Factory launch", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    (window as unknown as Record<string, unknown>).antontron = { factoryLaunch: { launch } };
    const host = await importHost();
    const { changeLocale } = await import('../lib/i18n');
    await changeLocale('pt-BR');
    try {
      await host.factoryLaunch.launch('ask_1', undefined, { expectedOpenedSeq: 3 });
    } finally {
      await changeLocale('en');
    }
    expect(launch).toHaveBeenCalledWith('ask_1', undefined, { expectedOpenedSeq: 3, uiLocale: 'pt-BR' });
  });
});

describe('checkConfigured() on web reads the deployment flags from /health', () => {
  function stubHealth(body: Record<string, unknown>) {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  it('reports live apps only when /health says true', async () => {
    const fetch = stubHealth({ config_ready: true, provider: 'minds_cloud', org_mode: false, live_apps: true });
    const host = await importHost();

    await expect(host.checkConfigured()).resolves.toEqual({
      configured: true, provider: 'minds_cloud', orgMode: false, liveApps: true, draftLinks: false, artifactWebsites: false,
    });
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/v1\/health\/$/);
  });

  it.each([
    ['absent', {}],
    ['false', { live_apps: false }],
    ['a string', { live_apps: 'true' }],
  ])('reports no live apps when the flag is %s', async (_label, flag) => {
    stubHealth({ config_ready: true, ...flag });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ liveApps: false });
  });
});

describe('web settings access — loopback-gated /raw (ENG-817)', () => {
  // In the console-hosted web build the browser reaches cowork-server from the
  // docker bridge, not loopback, so /settings/raw 403s. The .env is legacy and
  // the DB is authoritative, so these reads/writes must degrade, not throw —
  // otherwise boot/onboarding aborts (ENG-817).
  function stubStatus(status: number, detail = 'err') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status, json: async () => ({ detail }) })),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('readSettings degrades to {} on the expected loopback 403', async () => {
    stubStatus(403, 'local requests only');
    const host = await importHost();
    await expect(host.readSettings()).resolves.toEqual({});
  });

  it('saveSettings returns false (does not throw) on the expected loopback 403', async () => {
    stubStatus(403, 'local requests only');
    const host = await importHost();
    await expect(host.saveSettings('ANTON_TERMS_CONSENT=true')).resolves.toBe(false);
  });

  // Org mode's tenancy gate returns 501 and runs before the loopback check, so
  // hosted /raw answers 501, never 403. Degrading only 403 stranded every hosted
  // user on the auth screen (resolveBootTarget → 'auth' if a boot probe rejects).
  it('readSettings degrades to {} on the org-mode tenancy 501', async () => {
    stubStatus(501, 'not available in org deployments');
    const host = await importHost();
    await expect(host.readSettings()).resolves.toEqual({});
  });

  it('saveSettings returns false (does not throw) on the org-mode tenancy 501', async () => {
    stubStatus(501, 'not available in org deployments');
    const host = await importHost();
    await expect(host.saveSettings('ANTON_TERMS_CONSENT=true')).resolves.toBe(false);
  });

  // Only 403/501 degrade; real failures must stay observable so onboarding can't
  // report success over a failed write / read stale-empty.
  it('readSettings REJECTS on a non-403 failure (e.g. 500) — not silently empty', async () => {
    stubStatus(500);
    const host = await importHost();
    await expect(host.readSettings()).rejects.toThrow();
  });

  it('saveSettings REJECTS on a non-403 failure (e.g. 500) — not silently false', async () => {
    stubStatus(500);
    const host = await importHost();
    await expect(host.saveSettings('ANTON_X=1')).rejects.toThrow();
  });

  it('saveSettings REJECTS on a network error (fetch throws) — not silently false', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    const host = await importHost();
    await expect(host.saveSettings('ANTON_X=1')).rejects.toThrow();
  });
});

describe('getShellSupport() — the supported desktop window (ENG-1047)', () => {
  // The UI bundle hot-updates while the shell waits for a relaunch, so this
  // check runs in the renderer and reads the installed shell over the bridge
  // and the newest published shell from the live manifest. It must show
  // nothing on web, on stable/preview, and whenever a version it needs cannot
  // be read — only a prod shell below the window gets a verdict of `too-old`.
  const manifest = (shellVersion: unknown) =>
    vi.fn(async () => ({ ok: true, json: async () => ({ shellVersion }) }));


  it('caps a macOS 12 prod shell that is not the newest', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    withUaPlatformVersion('12.7.4');
    (window as unknown as Record<string, unknown>).antontron = {
      getPlatform: () => 'darwin',
      getUIVersion: async () => ({ app: '2.26.10.1.1', ui: '2.26.10.4.1', source: 'ota', buildKind: 'prod' }),
    };
    const host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'os-capped', reason: 'behind', macosMajor: 12 });
  });

  it('reads the macOS major only on macOS, and null when it cannot', async () => {
    withUaPlatformVersion('6.8.0'); // Linux reports the kernel here
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'linux' };
    let host = await importHost();
    await expect(host.getMacosMajor()).resolves.toBeNull();

    withUaPlatformVersion('15.1.0');
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin' };
    host = await importHost();
    await expect(host.getMacosMajor()).resolves.toBe(15);

    withUaPlatformVersion('');
    host = await importHost();
    await expect(host.getMacosMajor()).resolves.toBeNull();

    withUaPlatformVersion(undefined);
    host = await importHost();
    await expect(host.getMacosMajor()).resolves.toBeNull();
  });

  it('judges a prod shell below the floor as too old', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.9.1.3', ui: '2.26.10.4.1', source: 'ota', buildKind: 'prod' }),
    };
    const host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({
      status: 'too-old', reason: 'below-floor', shellVersion: '2.26.9.1.3', latestShellVersion: '2.26.10.4.1',
    });
  });

  it('judges the floor shell and the newest shell as supported, whatever the UI version', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    (window as unknown as Record<string, unknown>).antontron = {
      // A legacy shell: no buildKind on the bridge reply.
      getUIVersion: async () => ({ app: '2.26.9.21.1', ui: '2.26.11.20.1', source: 'ota' }),
    };
    let host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'supported' });

    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.10.4.1', ui: null, source: 'bundled', buildKind: 'prod' }),
    };
    host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'supported', daysBehind: 0 });
  });

  it('never judges a stable or preview shell', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    for (const buildKind of ['stable', 'preview']) {
      (window as unknown as Record<string, unknown>).antontron = {
        getUIVersion: async () => ({ app: '2.26.8.1.1-597-g0f28d663', ui: null, source: 'bundled', buildKind }),
      };
      const host = await importHost();
      await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'not-applicable', reason: 'non-prod' });
    }
    // A stable shell too old to report its build kind still carries the
    // git-describe distance that a shipped prod shell never has.
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.8.1.1-597-g0f28d663', ui: null, source: 'bundled' }),
    };
    const host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'not-applicable', reason: 'untagged-shell' });
  });

  it('shows nothing when the installed version does not parse', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    (window as unknown as Record<string, unknown>).antontron = {
      // The package.json fallback a never-stamped build reports (ENG-2988).
      getUIVersion: async () => ({ app: '2.0.7', ui: null, source: 'bundled' }),
    };
    const host = await importHost();
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'not-applicable', reason: 'unparseable-shell' });
  });

  it('shows nothing when the manifest cannot be read or has no shellVersion', async () => {
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.9.1.3', ui: null, source: 'bundled', buildKind: 'prod' }),
    };
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    let host = await importHost();
    await expect(host.getShellSupport()).resolves.toBeNull();

    vi.stubGlobal('fetch', manifest(undefined));
    host = await importHost();
    await expect(host.getShellSupport()).resolves.toBeNull();
  });

  it('is null on web, where there is no shell', async () => {
    vi.stubGlobal('fetch', manifest('2.26.10.4.1'));
    const host = await importHost();
    await expect(host.getShellSupport()).resolves.toBeNull();
  });

  it('fetches the manifest once per renderer for both the reinstall notice and the window check', async () => {
    const fetchMock = manifest('2.26.10.4.1');
    vi.stubGlobal('fetch', fetchMock);
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.9.1.3', ui: null, source: 'bundled', buildKind: 'prod' }),
    };
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.4.1' });
    await expect(host.getShellSupport()).resolves.toMatchObject({ status: 'too-old' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('re-reads the manifest for an explicit check, so a shell published after launch is reported', async () => {
    // Legacy shells (no getShellUpdate bridge) reach the manifest through
    // Settings' Check for updates. The launch-time callers share one read, but
    // an explicit check must not be stuck on it.
    let shellVersion = '2.26.10.4.1';
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ shellVersion }) }));
    vi.stubGlobal('fetch', fetchMock);
    (window as unknown as Record<string, unknown>).antontron = {
      getUIVersion: async () => ({ app: '2.26.9.1.3', ui: null, source: 'bundled', buildKind: 'prod' }),
    };
    const host = await importHost();
    await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.4.1' });
    await expect(host.getShellSupport()).resolves.toMatchObject({ latestShellVersion: '2.26.10.4.1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    shellVersion = '2.26.10.7.1';
    await expect(host.checkForUpdates()).resolves.toMatchObject({
      shellUpdateAvailable: true, shellVersion: '2.26.10.7.1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The fresh read becomes the shared one; a later mount-time read reuses it.
    await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.7.1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is on the curated `host` object, which App.tsx and Settings call through', async () => {
    const mod = await importHost();
    expect(typeof mod.host.getShellSupport).toBe('function');
  });
});

describe('shell update offers on macOS below the shell minimum', () => {

  const shellReply = {
    ok: true,
    offline: false,
    updateAvailable: true,
    uiUpdateAvailable: false,
    serverUpdateAvailable: false,
    shellUpdateAvailable: true,
    shellVersion: '2.26.10.4.1',
    shellDownloadUrl: 'https://example.test/installer.pkg',
  };
  const autoFailed = {
    phase: 'failed' as const,
    mode: 'manual' as const,
    channel: 'prod' as const,
    currentVersion: '2.26.10.1.1',
    recoverable: false,
    errorCode: 'x',
  };
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const setup = async (platform: string, platformVersion: unknown, extra: Record<string, unknown> = {}) => {
    withUaPlatformVersion(platformVersion);
    const listeners: Record<string, (v: unknown) => void> = {};
    (window as unknown as Record<string, unknown>).antontron = {
      getPlatform: () => platform,
      getShellUpdate: vi.fn(async () => ({
        available: true,
        latestVersion: '2.26.10.4.1',
        currentVersion: '2.26.10.1.1',
        downloadUrl: 'https://example.test/installer.pkg',
      })),
      checkForUpdate: vi.fn(async () => shellReply),
      onUpdateStatus: vi.fn((cb: (v: unknown) => void) => {
        listeners.status = cb;
        return () => { delete listeners.status; };
      }),
      getShellAutoUpdate: vi.fn(async () => autoFailed),
      checkShellAutoUpdate: vi.fn(async () => autoFailed),
      downloadShellAutoUpdate: vi.fn(async () => autoFailed),
      onShellAutoUpdate: vi.fn((cb: (v: unknown) => void) => {
        listeners.auto = cb;
        return () => { delete listeners.auto; };
      }),
      ...extra,
    };
    return { host: await importHost(), listeners };
  };

  describe('macOS 12', () => {
    it('reports no shell update although the bridge has one', async () => {
      const { host } = await setup('darwin', '12.7.4');
      await expect(host.getShellUpdate()).resolves.toBeNull();
    });

    it('reports no shell update from the manifest fallback either', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ shellVersion: '2.26.10.4.1' }) })));
      const { host } = await setup('darwin', '12.7.4', {
        getShellUpdate: undefined,
        getUIVersion: async () => ({ app: '2.26.10.1.1', ui: '2.26.10.4.1', source: 'ota', buildKind: 'prod' }),
      });
      await expect(host.getShellUpdate()).resolves.toBeNull();
    });

    it('strips the shell offer from a check result', async () => {
      const { host } = await setup('darwin', '12.7.4');
      const result = await host.checkForUpdates();
      expect(result).toMatchObject({
        ok: true, updateAvailable: false, shellUpdateAvailable: false, uiUpdateAvailable: false,
      });
      expect(result).not.toHaveProperty('shellVersion');
      expect(result).not.toHaveProperty('shellDownloadUrl');
    });

    it('keeps a UI update that comes with a shell offer', async () => {
      const { host } = await setup('darwin', '12.7.4', {
        checkForUpdate: vi.fn(async () => ({ ...shellReply, uiUpdateAvailable: true })),
      });
      const result = await host.checkForUpdates();
      expect(result).toMatchObject({ updateAvailable: true, uiUpdateAvailable: true, shellUpdateAvailable: false });
      expect(result).not.toHaveProperty('shellVersion');
    });

    it('strips the shell offer from a legacy check reply plus manifest result', async () => {
      const { host } = await setup('darwin', '12.7.4', {
        checkForUpdate: vi.fn(async () => ({ updateAvailable: false })),
      });
      await expect(host.checkForUpdates()).resolves.toMatchObject({ updateAvailable: false, shellUpdateAvailable: false });
    });

    it('drops shell-available pushes and forwards other phases', async () => {
      const { host, listeners } = await setup('darwin', '12.7.4');
      const cb = vi.fn();
      host.onUpdateStatus(cb);
      listeners.status({ phase: 'available' });
      expect(cb).toHaveBeenCalledWith({ phase: 'available' });
      listeners.status({ phase: 'shell-available', version: '2.26.10.4.1' });
      await flush();
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('turns every auto-update snapshot into idle', async () => {
      const { host, listeners } = await setup('darwin', '12.7.4');
      for (const read of [host.getShellAutoUpdate, host.checkShellAutoUpdate, host.downloadShellAutoUpdate]) {
        await expect(read()).resolves.toMatchObject({ phase: 'idle', currentVersion: '2.26.10.1.1', errorCode: 'x' });
      }
      const cb = vi.fn();
      host.onShellAutoUpdate(cb);
      listeners.auto(autoFailed);
      await flush();
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ phase: 'idle', errorCode: 'x' }));
    });

    it('keeps snapshot order and stops forwarding after unsubscribe', async () => {
      const { host, listeners } = await setup('darwin', '12.7.4');
      const seen: string[] = [];
      const off = host.onShellAutoUpdate((s) => seen.push(`${s.targetVersion}`));
      listeners.auto({ ...autoFailed, targetVersion: 'a' });
      listeners.auto({ ...autoFailed, targetVersion: 'b' });
      await flush();
      expect(seen).toEqual(['a', 'b']);
      listeners.auto({ ...autoFailed, targetVersion: 'c' });
      off();
      await flush();
      expect(seen).toEqual(['a', 'b']);
    });

    it('keeps delivering auto-update snapshots after a callback throws', async () => {
      const { host, listeners } = await setup('darwin', '12.7.4');
      const seen: string[] = [];
      host.onShellAutoUpdate((s) => {
        seen.push(`${s.targetVersion}`);
        if (s.targetVersion === 'a') throw new Error('boom');
      });
      listeners.auto({ ...autoFailed, targetVersion: 'a' });
      listeners.auto({ ...autoFailed, targetVersion: 'b' });
      await flush();
      expect(seen).toEqual(['a', 'b']);
    });
  });

  describe('macOS 15', () => {
    it('passes every offer through', async () => {
      const { host, listeners } = await setup('darwin', '15.1.0');
      await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.4.1' });
      await expect(host.checkForUpdates()).resolves.toMatchObject({
        updateAvailable: true, shellUpdateAvailable: true, shellVersion: '2.26.10.4.1',
      });
      const cb = vi.fn();
      host.onUpdateStatus(cb);
      listeners.status({ phase: 'shell-available' });
      await flush();
      expect(cb).toHaveBeenCalledWith({ phase: 'shell-available' });
      await expect(host.getShellAutoUpdate()).resolves.toMatchObject({ phase: 'failed' });
      const auto = vi.fn();
      host.onShellAutoUpdate(auto);
      listeners.auto(autoFailed);
      await flush();
      expect(auto).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed' }));
    });

    it('passes the auto-update check and download snapshots through', async () => {
      const { host } = await setup('darwin', '15.1.0');
      await expect(host.checkShellAutoUpdate()).resolves.toMatchObject({ phase: 'failed' });
      await expect(host.downloadShellAutoUpdate()).resolves.toMatchObject({ phase: 'failed' });
    });

    it('survives a throwing status callback and still delivers the next push', async () => {
      const { host, listeners } = await setup('darwin', '15.1.0');
      const seen: string[] = [];
      host.onUpdateStatus((status) => {
        seen.push(status.version ?? '');
        if (status.version === 'a') throw new Error('boom');
      });
      listeners.status({ phase: 'shell-available', version: 'a' });
      listeners.status({ phase: 'shell-available', version: 'b' });
      await flush();
      expect(seen).toEqual(['a', 'b']);
      expect(diagnosticSpy).toHaveBeenCalledWith(
        'renderer.platform.host', 'WARNING', 'host_update_status_callback_failed',
        '[host] an update status callback threw', expect.any(Error),
      );
    });

    it('does not forward a pending shell-available push after unsubscribe', async () => {
      const { host, listeners } = await setup('darwin', '15.1.0');
      const cb = vi.fn();
      const off = host.onUpdateStatus(cb);
      listeners.status({ phase: 'shell-available' });
      off();
      await flush();
      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe('Linux', () => {
    it('passes every offer through whatever the UA data says', async () => {
      const { host, listeners } = await setup('linux', '6.8.0');
      await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.4.1' });
      await expect(host.checkForUpdates()).resolves.toMatchObject({ shellUpdateAvailable: true });
      const cb = vi.fn();
      host.onUpdateStatus(cb);
      listeners.status({ phase: 'shell-available' });
      await flush();
      expect(cb).toHaveBeenCalledWith({ phase: 'shell-available' });
      await expect(host.getShellAutoUpdate()).resolves.toMatchObject({ phase: 'failed' });
    });
  });

  describe('macOS with an unreadable version', () => {
    it('does not block offers, and says so once', async () => {
      const { host, listeners } = await setup('darwin', undefined);
      await host.getShellUpdate();
      await host.checkForUpdates();
      expect(diagnosticSpy.mock.calls.filter((c) => c[2] === 'host_macos_version_unreadable')).toHaveLength(1);
      expect(diagnosticSpy).toHaveBeenCalledWith(
        'renderer.platform.host', 'WARNING', 'host_macos_version_unreadable',
        '[host] could not read the macOS version; shell offers stay visible',
      );
      await expect(host.getShellUpdate()).resolves.toMatchObject({ version: '2.26.10.4.1' });
      await expect(host.checkForUpdates()).resolves.toMatchObject({ updateAvailable: true, shellUpdateAvailable: true });
      const cb = vi.fn();
      host.onUpdateStatus(cb);
      listeners.status({ phase: 'shell-available' });
      await flush();
      expect(cb).toHaveBeenCalledWith({ phase: 'shell-available' });
      await expect(host.getShellAutoUpdate()).resolves.toMatchObject({ phase: 'failed' });
    });
  });
});

// toMatchObject, not toEqual: other deployment flags read from /health sit
// next to this one in the same result.
describe('checkConfigured() on web reads draft_links from /health', () => {
  function stubHealth(body: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body })));
  }

  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports draft links only when /health says true', async () => {
    stubHealth({ config_ready: true, provider: 'minds_cloud', org_mode: true, draft_links: true });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ orgMode: true, draftLinks: true });
  });

  it.each([
    ['absent', {}],
    ['false', { draft_links: false }],
    ['a string', { draft_links: 'true' }],
  ])('reports no draft links when the flag is %s', async (_label, flag) => {
    stubHealth({ config_ready: true, ...flag });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ draftLinks: false });
  });
});

describe('checkConfigured() on web reads docs_enabled from /health', () => {
  function stubHealth(body: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body })));
  }

  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([true, false])('reports docs_enabled=%s as the server said it', async (value) => {
    stubHealth({ config_ready: true, provider: 'minds_cloud', org_mode: true, docs_enabled: value });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ orgMode: true, docsEnabled: value });
  });

  // An old server: boot resolves the missing value against the org mode.
  it.each([
    ['absent', {}],
    ['a string', { docs_enabled: 'true' }],
  ])('reports nothing when the flag is %s', async (_label, flag) => {
    stubHealth({ config_ready: true, org_mode: true, ...flag });
    const host = await importHost();
    expect(await host.checkConfigured()).not.toHaveProperty('docsEnabled');
  });
});

describe('setScheduleKeepAwake()', () => {
  it('passes the state to the bridge on Electron', async () => {
    const setScheduleKeepAwake = vi.fn(async () => {});
    (window as unknown as Record<string, unknown>).antontron = { setScheduleKeepAwake };
    const host = await importHost();
    host.setScheduleKeepAwake(true);
    host.setScheduleKeepAwake(false);
    expect(setScheduleKeepAwake.mock.calls).toEqual([[true], [false]]);
  });

  it('does nothing on web or on a shell without the channel', async () => {
    let host = await importHost();
    expect(() => host.setScheduleKeepAwake(true)).not.toThrow();
    (window as unknown as Record<string, unknown>).antontron = {};
    host = await importHost();
    expect(() => host.setScheduleKeepAwake(true)).not.toThrow();
  });
});

describe('checkConfigured() on web reads artifact_websites from /health', () => {
  function stubHealth(body: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body })));
  }

  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports public websites only when /health says true', async () => {
    stubHealth({ config_ready: true, provider: 'minds_cloud', org_mode: true, artifact_websites: true });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ orgMode: true, artifactWebsites: true });
  });

  it.each([
    ['absent', {}],
    ['false', { artifact_websites: false }],
    ['a string', { artifact_websites: 'true' }],
  ])('reports no public websites when the flag is %s', async (_label, flag) => {
    stubHealth({ config_ready: true, ...flag });
    const host = await importHost();
    await expect(host.checkConfigured()).resolves.toMatchObject({ artifactWebsites: false });
  });
});

describe('mindshubArtifactSharePermission', () => {
  it('answers null on web, where nothing asks', async () => {
    delete (window as unknown as Record<string, unknown>).antontron;
    const host = await importHost();
    await expect(host.mindshubArtifactSharePermission()).resolves.toBeNull();
  });

  it('answers null on an older desktop shell without the method', async () => {
    (window as unknown as Record<string, unknown>).antontron = {};
    const host = await importHost();
    await expect(host.mindshubArtifactSharePermission()).resolves.toBeNull();
  });

  it('passes the main answer through', async () => {
    const mindshubArtifactSharePermission = vi.fn(async () => ({ sessionCredential: true, known: true, canShareArtifactsOrg: true }));
    (window as unknown as Record<string, unknown>).antontron = { mindshubArtifactSharePermission };
    const host = await importHost();
    await expect(host.mindshubArtifactSharePermission()).resolves.toEqual({
      sessionCredential: true, known: true, canShareArtifactsOrg: true,
    });
  });

  it('reads a failed call as unknown, so the card shows locked', async () => {
    const mindshubArtifactSharePermission = vi.fn(async () => { throw new Error('ipc gone'); });
    (window as unknown as Record<string, unknown>).antontron = { mindshubArtifactSharePermission };
    const host = await importHost();
    await expect(host.mindshubArtifactSharePermission()).resolves.toEqual({
      sessionCredential: true, known: false, canShareArtifactsOrg: false,
    });
  });
});

describe('saved Claude Code tasks across shell versions', () => {
  const NOTHING = {
    worktree: null, branch: null, uncommitted: [], ignored: [],
    unheldCommits: [], unheldCommitCount: 0, unheldShas: [], head: null, branchTip: null,
  };
  const CONFIRMED = {
    ...NOTHING,
    worktree: '/repo/.claude-mindshub/tasks/task-1',
    branch: 'claude/task-1',
    uncommitted: ['notes.md'],
    head: 'a'.repeat(40),
    branchTip: 'a'.repeat(40),
  };

  /* An older shell's main still removes a worktree with no link check and
     relaunches on MindsHub, so none of its coding calls may run. */
  it('treats a desktop shell without inspectCodingTask as one to update, and never calls its removal or relaunch', async () => {
    const removeCodingTask = vi.fn(async () => {});
    const startCodingTerminal = vi.fn(async () => ({ ok: false, reason: 'No model selected' }));
    (window as unknown as Record<string, unknown>).antontron = { removeCodingTask, startCodingTerminal };
    const host = await importHost();

    await expect(host.inspectCodingTask('task-1', '/repo')).resolves.toEqual({ ok: false, reason: 'updateDesktop', code: 'updateDesktop' });
    await expect(host.removeCodingTask('task-1', '/repo', null)).resolves.toEqual({ ok: false, step: 'updateDesktop' });
    await expect(host.startCodingTerminal('task-1', { projectPath: '/repo' }, 80, 24)).resolves.toEqual({
      ok: false, reason: 'updateDesktop', code: 'updateDesktop',
    });
    expect(removeCodingTask).not.toHaveBeenCalled();
    expect(startCodingTerminal).not.toHaveBeenCalled();
  });

  it('passes a current shell its calls, the confirmed work included, and its answers back', async () => {
    const newWork = { ...NOTHING, uncommitted: ['later.md'] };
    const inspectCodingTask = vi.fn(async () => ({ ok: true, work: CONFIRMED }));
    const removeCodingTask = vi.fn(async () => ({ ok: false, step: 'newWork', newWork }));
    const startCodingTerminal = vi.fn(async () => ({ ok: true, notice: 'resumed' }));
    (window as unknown as Record<string, unknown>).antontron = { inspectCodingTask, removeCodingTask, startCodingTerminal };
    const host = await importHost();

    await expect(host.inspectCodingTask('task-1', '/repo')).resolves.toEqual({ ok: true, work: CONFIRMED });
    await expect(host.removeCodingTask('task-1', '/repo', CONFIRMED)).resolves.toEqual({ ok: false, step: 'newWork', newWork });
    expect(inspectCodingTask).toHaveBeenCalledWith('task-1', '/repo', []);
    expect(removeCodingTask).toHaveBeenCalledWith('task-1', '/repo', CONFIRMED, []);
    await expect(host.startCodingTerminal('task-1', { projectPath: '/repo' }, 80, 24)).resolves.toEqual({ ok: true, notice: 'resumed' });
  });

  it('refuses a hosted start on an own-sign-in-only shell', async () => {
    const startCodingTerminal = vi.fn();
    (window as unknown as Record<string, unknown>).antontron = { inspectCodingTask: vi.fn(), startCodingTerminal };
    const host = await importHost();
    await expect(host.startCodingTerminal('task-1', { projectPath: '/repo', mode: 'mindshub' }, 80, 24))
      .resolves.toMatchObject({ ok: false, code: 'updateDesktop' });
    expect(startCodingTerminal).not.toHaveBeenCalled();
  });

  /* A commit that only the branches of tasks deleted together hold goes with
     them, so main has to know the other tasks of the same delete, in the
     check and again in the removal. */
  it('passes the other tasks of the same delete to the check and the removal', async () => {
    const inspectCodingTask = vi.fn(async () => ({ ok: true, work: CONFIRMED }));
    const removeCodingTask = vi.fn(async () => ({ ok: true }));
    (window as unknown as Record<string, unknown>).antontron = { inspectCodingTask, removeCodingTask };
    const host = await importHost();

    await host.inspectCodingTask('task-1', '/repo', ['task-2', 'task-3']);
    await host.removeCodingTask('task-1', '/repo', CONFIRMED, ['task-2', 'task-3']);

    expect(inspectCodingTask).toHaveBeenCalledWith('task-1', '/repo', ['task-2', 'task-3']);
    expect(removeCodingTask).toHaveBeenCalledWith('task-1', '/repo', CONFIRMED, ['task-2', 'task-3']);
  });

  it('answers a removal that throws as a worktree step, without the IPC wrapper', async () => {
    const removeCodingTask = vi.fn(async () => {
      throw new Error("Error invoking remote method 'coding:remove-task': Error: Permission denied");
    });
    (window as unknown as Record<string, unknown>).antontron = { inspectCodingTask: vi.fn(), removeCodingTask };
    const host = await importHost();

    await expect(host.removeCodingTask('task-1', '/repo', null)).resolves.toEqual({ ok: false, step: 'worktree', reason: 'Permission denied' });
  });

  it('keeps the web on an empty check, a removal with nothing to remove and an unsupported start', async () => {
    const host = await importHost();

    await expect(host.inspectCodingTask('task-1', '/repo')).resolves.toEqual({ ok: true, work: NOTHING });
    await expect(host.removeCodingTask('task-1', '/repo', null)).resolves.toEqual({ ok: true });
    await expect(host.startCodingTerminal('task-1', { projectPath: '/repo' }, 80, 24)).resolves.toEqual({
      ok: false, reason: 'unsupported', code: 'unsupported',
    });
  });
});

describe('a data store the backend would not open', () => {
  /* What a shell that predates the `data-store` kind reports for that start:
     a plain exit, the server's line at the end of the error, and neither the
     code nor the path. */
  const reportedByOlderShell = {
    running: false,
    starting: false,
    port: 26866,
    lastError: 'The backend exited while starting up (code 3) after 0.4s. cowork-server: [data_store_unstamped] the store has no version record',
    lastErrorKind: 'exited',
    portHolderPid: null,
    lastExitCode: 3,
    lastStartAt: 1_800_000_000_000,
    recentLog: '',
    lastStopIntentional: false,
  };
  const withBridge = (bridge: Record<string, unknown>) => {
    (window as unknown as Record<string, unknown>).antontron = bridge;
  };

  describe('serverDiagnostics()', () => {
    it('classifies the failure from the error an older shell reports', async () => {
      withBridge({ serverDiagnostics: async () => reportedByOlderShell });
      const host = await importHost();

      await expect(host.serverDiagnostics()).resolves.toEqual({
        ...reportedByOlderShell,
        lastErrorKind: 'data-store',
        dataStoreRefusal: 'data_store_unstamped',
        dataStorePath: null,
      });
    });

    it('passes on the code and the path a current shell reports', async () => {
      withBridge({
        serverDiagnostics: async () => ({
          ...reportedByOlderShell,
          lastErrorKind: 'data-store',
          dataStoreRefusal: 'data_store_newer',
          dataStorePath: '/home/user/.cowork/cowork.db',
        }),
      });
      const host = await importHost();

      await expect(host.serverDiagnostics()).resolves.toMatchObject({
        lastErrorKind: 'data-store',
        dataStoreRefusal: 'data_store_newer',
        dataStorePath: '/home/user/.cowork/cowork.db',
      });
    });

    it('leaves every other failure as the shell reported it, with no code and no path', async () => {
      withBridge({
        serverDiagnostics: async () => ({
          ...reportedByOlderShell,
          lastErrorKind: 'timeout',
          dataStorePath: '/home/user/.cowork/cowork.db',
        }),
      });
      const host = await importHost();

      await expect(host.serverDiagnostics()).resolves.toMatchObject({
        lastErrorKind: 'timeout',
        dataStoreRefusal: null,
        dataStorePath: null,
      });
    });

    it('reports no data-store failure on web', async () => {
      const host = await importHost();

      await expect(host.serverDiagnostics()).resolves.toMatchObject({ dataStoreRefusal: null, dataStorePath: null });
    });
  });

  describe('the actions', () => {
    const actions = () => ({
      dataStoreStartFresh: vi.fn(async () => ({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' })),
      dataStoreUpgrade: vi.fn(async () => ({ running: true, port: 26866 })),
      quitApp: vi.fn(async () => {}),
    });

    it('go to the shell that has all three', async () => {
      const bridge = actions();
      withBridge(bridge);
      const host = await importHost();

      expect(host.canRecoverDataStore()).toBe(true);
      await expect(host.dataStoreStartFresh()).resolves.toEqual({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' });
      await expect(host.dataStoreUpgrade()).resolves.toEqual({ running: true, port: 26866 });
      await host.quitApp();
      expect(bridge.dataStoreStartFresh).toHaveBeenCalledOnce();
      expect(bridge.dataStoreUpgrade).toHaveBeenCalledOnce();
      expect(bridge.quitApp).toHaveBeenCalledOnce();
    });

    it.each(['dataStoreStartFresh', 'dataStoreUpgrade', 'quitApp'] as const)('are not offered by a shell without %s, and call nothing', async (missing) => {
      const bridge: Record<string, ReturnType<typeof vi.fn>> = actions();
      delete bridge[missing];
      withBridge(bridge);
      const host = await importHost();

      expect(host.canRecoverDataStore()).toBe(false);
      await expect(host.dataStoreStartFresh()).resolves.toEqual({ ok: false, reason: 'not-a-data-store-failure' });
      await expect(host.dataStoreUpgrade()).resolves.toEqual({ running: false, error: 'unsupported' });
      await expect(host.quitApp()).resolves.toBeUndefined();
      for (const call of Object.values(bridge)) expect(call).not.toHaveBeenCalled();
    });

    it('are not offered on web', async () => {
      const host = await importHost();

      expect(host.canRecoverDataStore()).toBe(false);
      await expect(host.dataStoreStartFresh()).resolves.toEqual({ ok: false, reason: 'not-a-data-store-failure' });
      await expect(host.dataStoreUpgrade()).resolves.toEqual({ running: false, error: 'unsupported' });
    });
  });
});

describe("the voice call's computer actions (ENG-5766)", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).antontron;
  });

  /* The computer bridge as a Mac shell with the helper exposes it, its switch on or off. */
  const computerBridge = (enabled: boolean) => {
    const listeners: Array<(status: { enabled: boolean }) => void> = [];
    return {
      bridge: { getStatus: vi.fn(async () => ({ enabled })), onStatus: vi.fn((cb: (status: { enabled: boolean }) => void) => { listeners.push(cb); return () => {}; }) },
      turn: (on: boolean) => listeners.forEach((cb) => cb({ enabled: on })),
    };
  };

  it('are offered by a desktop shell on a Mac with Computer control on (never operate_computer: the server decides it), and run in main', async () => {
    const computerAction = vi.fn(async () => 'Opened Zoom.');
    const computerNav = vi.fn(async () => ({ step: { candidates: [] } }));
    const { bridge: computer } = computerBridge(true);
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin', computerAction, computerNav, supportsComputerControl: true, computer };
    const host = await importHost();
    await vi.waitFor(() => expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork', 'call_contact', 'look_at_screen']));
    await expect(host.runComputerAction('open_app', { name: 'zoom' })).resolves.toBe('Opened Zoom.');
    expect(computerAction).toHaveBeenCalledWith('open_app', { name: 'zoom' });
    await host.runComputerAction('show_cowork', {});
    expect(computerAction).toHaveBeenLastCalledWith('show_cowork', {});
    await expect(host.computerNav('observe', { app: 'zoom.us' })).resolves.toEqual({ step: { candidates: [] } });
    expect(computerNav).toHaveBeenCalledWith('observe', { app: 'zoom.us' });
  });

  it('with Computer control off offer only open_app, and follow the switch', async () => {
    const computerNav = vi.fn();
    const { bridge: computer, turn } = computerBridge(false);
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin', computerAction: vi.fn(), computerNav, supportsComputerControl: true, computer };
    const host = await importHost();
    await Promise.resolve();
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork']);
    await expect(host.computerNav('observe', {})).resolves.toEqual({ error: expect.stringMatching(/^Computer control is off/) });
    // Nothing reaches main but the question whether it runs v2.
    expect(computerNav.mock.calls.every(([op]) => op === 'v2_state')).toBe(true);
    // Computer control's own switches are main's, read and saved whatever the switch says; nothing else goes that way.
    await host.computerSetting('set_ask_anton_screen', { on: true });
    expect(computerNav).toHaveBeenLastCalledWith('set_ask_anton_screen', { on: true });
    await expect(host.computerSetting('act_body' as never, {})).resolves.toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
    expect(computerNav).not.toHaveBeenCalledWith('act_body', expect.anything());
    // A computer host all the same: the voice call works on the screen here, whatever the switch says.
    expect(host.computerHostHere()).toBe(true);
    turn(true);
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork', 'call_contact', 'look_at_screen']);
    turn(false);
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork']);
  });

  // ENG-5836: main's runtime (v2) is read from main itself, whatever Computer control says, and read again on each
  // of its statuses until main answers: a window that loads before main takes calls still finds it (the mount race).
  it("finds main's voice runtime even when main isn't answering yet at load, and then offers the widget tools", async () => {
    let ready = false;
    const computerNav = vi.fn(async (op: string) => {
      if (!ready) throw new Error('No handler registered');
      return op === 'v2_state' ? { on: true } : { ok: true };
    });
    const { bridge: computer, turn } = computerBridge(false);
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin', computerAction: vi.fn(), computerNav, supportsComputerControl: true, computer };
    const host = await importHost();
    await vi.waitFor(() => expect(computerNav).toHaveBeenCalledWith('v2_state', {}));
    expect(host.voiceRuntimeHere()).toBe(false);
    const heard = vi.fn();
    const off = host.onVoiceRuntime(heard);
    // Main takes calls now; the next status (the switch, or its first read) asks again.
    ready = true;
    turn(false);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    // Known, but with Computer control off nothing of it is offered (host.computerNav refuses its ops), as on staging.
    expect(host.voiceRuntimeHere()).toBe(false);
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork']);
    off();
    // Known now: a later subscriber hears at once, and nothing asks main again.
    const later = vi.fn();
    host.onVoiceRuntime(later);
    expect(later).toHaveBeenCalledTimes(1);
    const asked = computerNav.mock.calls.length;
    turn(true);
    expect(computerNav.mock.calls.length).toBe(asked);
    expect(host.voiceRuntimeHere()).toBe(true);
    // The floating widgets' tools, a control set inside a widget among them (never a "Done" with nothing run).
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork', 'call_contact', 'look_at_screen', 'widget_show', 'widget_close', 'widget_move', 'widget_change', 'widget_set', 'widget_minimize', 'widget_restore']);
    turn(false);
    expect(host.voiceRuntimeHere()).toBe(false);
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork']);
  });

  it("an older main, with no v2, never says yes: no runtime and no widget tools", async () => {
    const computerNav = vi.fn(async () => ({ error: "That step wasn't one I can take." }));
    const { bridge: computer, turn } = computerBridge(true);
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin', computerAction: vi.fn(), computerNav, supportsComputerControl: true, computer };
    const host = await importHost();
    turn(true);
    await vi.waitFor(() => expect(computerNav).toHaveBeenCalledTimes(3));
    expect(host.voiceRuntimeHere()).toBe(false);
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork', 'call_contact', 'look_at_screen']);
  });

  it('are offered the same by a Windows shell that names its helper (ENG-5822): a capability, not the OS', async () => {
    const computerAction = vi.fn(async () => 'Opened Notepad.');
    const computerNav = vi.fn(async () => ({ ok: true }));
    const { bridge: computer } = computerBridge(true);
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'win32', computerOs: 'win32', computerAction, computerNav, supportsComputerControl: true, computer };
    const host = await importHost();
    expect(host.computerOs()).toBe('win32');
    await vi.waitFor(() => expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork', 'call_contact', 'look_at_screen']));
    await expect(host.runComputerAction('open_app', { name: 'notepad' })).resolves.toBe('Opened Notepad.');
    await expect(host.computerNav('observe', { app: 'Notepad' })).resolves.toEqual({ ok: true });
  });

  it('a Mac shell without the navigation bridge or the helper offers only open_app (ENG-5770)', async () => {
    (window as unknown as Record<string, unknown>).antontron = { getPlatform: () => 'darwin', computerAction: vi.fn() };
    const host = await importHost();
    expect(host.computerCapabilities()).toEqual(['open_app', 'show_cowork']);
    await expect(host.computerNav('observe', {})).resolves.toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
  });

  const shells: Array<[string, Record<string, unknown> | undefined]> = [
    ['web', undefined],
    ['a Windows shell from before "Talk to your PC" (it names no helper OS)', { getPlatform: (): string => 'win32', computerAction: vi.fn(), computerNav: vi.fn() }],
    ['a Linux shell', { getPlatform: (): string => 'linux', computerAction: vi.fn(), computerNav: vi.fn() }],
    ['an older Mac shell without the bridge call', { getPlatform: (): string => 'darwin' }],
  ];
  it.each(shells)('are not offered on %s', async (_label, bridge) => {
    if (bridge) (window as unknown as Record<string, unknown>).antontron = bridge;
    const host = await importHost();
    expect(host.computerCapabilities()).toEqual([]);
    expect(host.computerHostHere()).toBe(false);
    expect(host.voiceRuntimeHere()).toBe(false);
    await expect(host.computerSetting('ask_before', {})).resolves.toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
    await expect(host.runComputerAction('open_app', { name: 'zoom' })).resolves.toBe('That only works in the desktop app on a Mac or a PC.');
    // No accessibility read, act or frame is reached: the bridge isn't called.
    for (const op of ['observe', 'act_body'] as const) {
      await expect(host.computerNav(op, {})).resolves.toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
    }
    expect((bridge?.computerNav as ReturnType<typeof vi.fn> | undefined)?.mock?.calls ?? []).toEqual([]);
  });
});

describe('previewListenerAvailable()', () => {
  const answer = (body: unknown, ok = true) => vi.fn<(url: string) => Promise<unknown>>(async () => ({ ok, status: ok ? 200 : 500, json: async () => body }));

  async function listenerHost(fetchMock: ReturnType<typeof answer>) {
    (window as unknown as Record<string, unknown>).antontron = { supportsPreviewListener: true };
    vi.stubGlobal('fetch', fetchMock);
    return importHost();
  }

  it('asks /health once for parallel previews', async () => {
    const fetchMock = answer({ preview_port: 41000 });
    const host = await listenerHost(fetchMock);
    expect(host.host.supportsPreviewListener).toBe(true);
    await expect(Promise.all([host.previewListenerAvailable(), host.previewListenerAvailable()]))
      .resolves.toEqual([true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/v1/health/');
  });

  it.each([
    [{ preview_port: null }],
    [{}],
    [{ preview_port: '41000' }],
    [{ preview_port: 0 }],
    [{ preview_port: 1.5 }],
  ])('is false for %j', async (body) => {
    const host = await listenerHost(answer(body));
    await expect(host.previewListenerAvailable()).resolves.toBe(false);
  });

  it('rejects on a failed request and forgets it at once', async () => {
    const fetchMock = answer({}, false);
    const host = await listenerHost(fetchMock);
    await expect(host.previewListenerAvailable()).rejects.toThrow();
    await expect(host.previewListenerAvailable()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects when /health cannot be reached', async () => {
    const host = await listenerHost(vi.fn<(url: string) => Promise<unknown>>(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(host.previewListenerAvailable()).rejects.toThrow('Failed to fetch');
  });

  it('asks again after forgetPreviewListener() and after 30 seconds', async () => {
    const fetchMock = answer({ preview_port: 41000 });
    const host = await listenerHost(fetchMock);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await host.previewListenerAvailable();
      host.host.forgetPreviewListener();
      await host.previewListenerAvailable();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      now.mockReturnValue(1_029_999);
      await host.previewListenerAvailable();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      now.mockReturnValue(1_030_000);
      await host.previewListenerAvailable();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
    }
  });

  it('is false without a request on a shell without the listener rules', async () => {
    (window as unknown as Record<string, unknown>).antontron = {};
    const fetchMock = answer({ preview_port: 41000 });
    vi.stubGlobal('fetch', fetchMock);
    const host = await importHost();
    await expect(host.host.previewListenerAvailable()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
