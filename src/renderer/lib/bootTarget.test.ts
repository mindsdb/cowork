import { describe, it, expect } from 'vitest';
import { resolveBootTarget, resolveRegistrationConsent, type BootHost } from './bootTarget';

const CONFIGURED = { configured: true, provider: 'minds_cloud' };
const INSTALLED = { antonInstalled: true, serverDepsReady: true };

function makeHost(over: Partial<BootHost> = {}): BootHost {
  return {
    readSettings: async () => ({}),
    checkConfigured: async () => CONFIGURED,
    checkInstall: async () => INSTALLED,
    awaitBootReady: async () => {},
    ...over,
  };
}

describe('resolveBootTarget', () => {
  // ENG-817 regression: in the hosted web build /settings/raw is loopback-gated
  // and 403s, so host.readSettings degrades to {} (see host.ts). A configured
  // instance with local consent must still boot into the app — the empty server
  // settings must NOT strand it on the auth screen (the original inline logic
  // treated a readSettings failure as fatal → auth).
  it('boots a configured instance to terminal when server settings are empty but local consent is set', async () => {
    const host = makeHost({ readSettings: async () => ({}) });
    expect((await resolveBootTarget(host, /* hasLocalConsent */ true)).target).toBe('terminal');
  });

  it('honors server-side consent when present (no local flag)', async () => {
    const host = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
    });
    expect((await resolveBootTarget(host, /* hasLocalConsent */ false)).target).toBe('terminal');
  });

  // ENG-2167: on hosted web, readSettings degrades to {} (ENG-817 above) and
  // cowork-server has no ANTON_TERMS_CONSENT of its own, so server-side consent
  // can never be present there. That left localStorage as the only surviving
  // source, which is per-browser: the same account on a second browser or a
  // cleared profile was asked to agree again. Registration already collected
  // consent to the same Terms and Privacy Policy, so it counts as a third
  // source here.
  it('honors registration consent when server settings are empty and there is no local flag', async () => {
    const host = makeHost({ readSettings: async () => ({}) });
    expect(
      (await resolveBootTarget(host, /* hasLocalConsent */ false, /* hasRegistrationConsent */ true)).target,
    ).toBe('terminal');
  });

  it('still requires config_ready — an unconfigured instance goes to auth despite consent', async () => {
    const host = makeHost({
      checkConfigured: async () => ({ configured: false, provider: '' }),
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
  });

  it('routes to auth when not consented (no server flag, no local flag)', async () => {
    const host = makeHost({ readSettings: async () => ({}) });
    expect((await resolveBootTarget(host, false)).target).toBe('auth');
  });

  it('routes to setup when consented + configured but deps are not ready', async () => {
    const host = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: false }),
    });
    expect((await resolveBootTarget(host, false)).target).toBe('setup');
  });

  // ENG-749: the terminal route must not resolve until the boot sequence gate
  // (awaitBootReady) has settled — otherwise the loading screen hands off to the
  // chat UI before a boot-time server update has finished restarting the sidecar.
  it('holds the terminal route until awaitBootReady resolves', async () => {
    let released = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const host = makeHost({
      awaitBootReady: async () => { await gate; released = true; },
    });
    let settled = false;
    const routing = resolveBootTarget(host, true).then((t) => { settled = true; return t; });
    // Let the configured/installed checks flush; routing must still be pending
    // because the gate hasn't been released.
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    expect((await routing).target).toBe('terminal');
    expect(released).toBe(true);
  });

  // The gate is only consulted on the terminal route: setup/auth must not pay it.
  it('does not await the boot gate on the setup route', async () => {
    let gateAwaited = false;
    const host = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: false }),
      awaitBootReady: async () => { gateAwaited = true; },
    });
    expect((await resolveBootTarget(host, false)).target).toBe('setup');
    expect(gateAwaited).toBe(false);
  });

  // A genuine failure (Electron IPC bridge error, or the server unreachable)
  // still routes to auth — only the web loopback-gated read is degraded, and
  // that happens in host.ts, not here.
  it('routes to auth when readSettings throws (e.g. Electron bridge failure)', async () => {
    const host = makeHost({
      readSettings: async () => {
        throw new Error('bridge failure');
      },
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
  });

  it('routes to auth when checkConfigured throws (server unreachable)', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('network');
      },
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
  });

  // ENG-1232: when BOTH concurrent checks reject (server fully unreachable on
  // boot) we still route to auth — the single-rejection cases above don't cover
  // both failing at once.
  it('routes to auth when both readSettings and checkConfigured reject', async () => {
    const host = makeHost({
      readSettings: async () => {
        throw new Error('network');
      },
      checkConfigured: async () => {
        throw new Error('network');
      },
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
  });

  // ENG-1232: pin the parallelization — readSettings() and checkConfigured()
  // must be in flight at the same time. Each resolves only once BOTH have
  // started (via the cross-awaited "started" barriers), so a regression back to
  // serial awaits — where checkConfigured() isn't called until readSettings()
  // resolves — would deadlock and fail this test via timeout rather than pass
  // silently.
  it('runs readSettings and checkConfigured concurrently, not serially', async () => {
    let markSettingsStarted!: () => void;
    let markConfiguredStarted!: () => void;
    const settingsStarted = new Promise<void>((r) => {
      markSettingsStarted = r;
    });
    const configuredStarted = new Promise<void>((r) => {
      markConfiguredStarted = r;
    });
    const host = makeHost({
      readSettings: async () => {
        markSettingsStarted();
        await configuredStarted;
        return { ANTON_TERMS_CONSENT: 'true' };
      },
      checkConfigured: async () => {
        markConfiguredStarted();
        await settingsStarted;
        return CONFIGURED;
      },
    });
    expect((await resolveBootTarget(host, false)).target).toBe('terminal');
  });

  // Desktop answers checkInstall over IPC from main, so the auth path (not
  // configured) must not ask it for an install status it won't use.
  it('does not call checkInstall on desktop when the instance is not configured', async () => {
    let installChecked = false;
    const host = makeHost({
      checkConfigured: async () => ({ configured: false, provider: '' }),
      checkInstall: async () => {
        installChecked = true;
        return INSTALLED;
      },
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
    expect(installChecked).toBe(false);
  });

  // On web each read is a round trip through the ingress, so the install read
  // must already be in flight before the other two answer. Like the test above,
  // a serial version deadlocks here instead of passing.
  it('starts checkInstall on web while readSettings and checkConfigured are in flight', async () => {
    let markInstallStarted!: () => void;
    const installStarted = new Promise<void>((r) => {
      markInstallStarted = r;
    });
    const host = makeHost({
      isWeb: true,
      readSettings: async () => {
        await installStarted;
        return { ANTON_TERMS_CONSENT: 'true' };
      },
      checkInstall: async () => {
        markInstallStarted();
        return INSTALLED;
      },
    });
    expect((await resolveBootTarget(host, false)).target).toBe('terminal');
  });

  it('routes to auth on web when the early checkInstall rejects', async () => {
    const host = makeHost({
      isWeb: true,
      checkInstall: async () => {
        throw new Error('install-status 500');
      },
    });
    expect((await resolveBootTarget(host, true)).target).toBe('auth');
  });

  it('leaves an unused web checkInstall rejection handled on the auth path', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const host = makeHost({
        isWeb: true,
        checkConfigured: async () => ({ configured: false, provider: '' }),
        checkInstall: async () => {
          throw new Error('install-status 500');
        },
      });
      expect((await resolveBootTarget(host, true)).target).toBe('auth');
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('resolveBootTarget orgMode', () => {
  it('reports orgMode from checkConfigured', async () => {
    const host = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkConfigured: async () => ({ ...CONFIGURED, orgMode: true }),
    });
    const res = await resolveBootTarget(host, true);
    expect(res.target).toBe('terminal');
    expect(res.orgMode).toBe(true);
  });

  it('reports orgMode false when the deployment is standalone', async () => {
    const host = makeHost({ checkConfigured: async () => ({ ...CONFIGURED, orgMode: false }) });
    expect((await resolveBootTarget(host, true)).orgMode).toBe(false);
  });

  // A thrown checkConfigured routes to auth; the mode is then UNKNOWN, and the
  // caller must not read that as "standalone" - in a web build that would render
  // desktop-only artifact actions in an org deployment whose /health blipped.
  it('reports orgMode null when the health read failed', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('offline');
      },
    });
    const res = await resolveBootTarget(host, true);
    expect(res.target).toBe('auth');
    expect(res.orgMode).toBe(null);
  });
});

describe('resolveBootTarget liveApps', () => {
  it('reports liveApps from checkConfigured on every route', async () => {
    const live = async () => ({ ...CONFIGURED, liveApps: true });
    const terminal = makeHost({ readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }), checkConfigured: live });
    const setup = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkConfigured: live,
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: true }),
    });
    const auth = makeHost({ readSettings: async () => ({}), checkConfigured: live });

    expect(await resolveBootTarget(terminal, true)).toMatchObject({ target: 'terminal', liveApps: true });
    expect(await resolveBootTarget(setup, true)).toMatchObject({ target: 'setup', liveApps: true });
    expect(await resolveBootTarget(auth, false)).toMatchObject({ target: 'auth', liveApps: true });
  });

  it('reports liveApps false when the server does not say true', async () => {
    const absent = makeHost({ checkConfigured: async () => CONFIGURED });
    const off = makeHost({ checkConfigured: async () => ({ ...CONFIGURED, liveApps: false }) });
    expect((await resolveBootTarget(absent, true)).liveApps).toBe(false);
    expect((await resolveBootTarget(off, true)).liveApps).toBe(false);
  });

  // Unlike orgMode there is no unsafe guess here: false hides the controls.
  it('reports liveApps false when the health read failed', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('offline');
      },
    });
    expect((await resolveBootTarget(host, true)).liveApps).toBe(false);
  });
});

describe('resolveBootTarget draftLinks', () => {
  it('reports draftLinks from checkConfigured on every route', async () => {
    const links = async () => ({ ...CONFIGURED, draftLinks: true });
    const terminal = makeHost({ readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }), checkConfigured: links });
    const setup = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkConfigured: links,
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: true }),
    });
    const auth = makeHost({ readSettings: async () => ({}), checkConfigured: links });

    expect(await resolveBootTarget(terminal, true)).toMatchObject({ target: 'terminal', draftLinks: true });
    expect(await resolveBootTarget(setup, true)).toMatchObject({ target: 'setup', draftLinks: true });
    expect(await resolveBootTarget(auth, false)).toMatchObject({ target: 'auth', draftLinks: true });
  });

  it('reports draftLinks false when the server does not say true', async () => {
    const absent = makeHost({ checkConfigured: async () => CONFIGURED });
    const off = makeHost({ checkConfigured: async () => ({ ...CONFIGURED, draftLinks: false }) });
    expect((await resolveBootTarget(absent, true)).draftLinks).toBe(false);
    expect((await resolveBootTarget(off, true)).draftLinks).toBe(false);
  });

  // Unlike orgMode there is no unsafe guess here: false keeps previews on srcdoc.
  it('reports draftLinks false when the health read failed', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('offline');
      },
    });
    expect((await resolveBootTarget(host, true)).draftLinks).toBe(false);
  });
});

describe('resolveBootTarget docsEnabled', () => {
  it.each([true, false])('passes docsEnabled=%s through on every route', async (value) => {
    const flag = async () => ({ ...CONFIGURED, orgMode: true, docsEnabled: value });
    const terminal = makeHost({ readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }), checkConfigured: flag });
    const setup = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkConfigured: flag,
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: true }),
    });
    const auth = makeHost({ readSettings: async () => ({}), checkConfigured: flag });

    expect(await resolveBootTarget(terminal, true)).toMatchObject({ target: 'terminal', docsEnabled: value });
    expect(await resolveBootTarget(setup, true)).toMatchObject({ target: 'setup', docsEnabled: value });
    expect(await resolveBootTarget(auth, false)).toMatchObject({ target: 'auth', docsEnabled: value });
  });

  // The caller resolves a missing value after its orgMode fail-safe.
  it('leaves docsEnabled unset when the server does not report it', async () => {
    const absent = makeHost({ checkConfigured: async () => ({ ...CONFIGURED, orgMode: true }) });
    expect((await resolveBootTarget(absent, true)).docsEnabled).toBeUndefined();
  });

  it('leaves docsEnabled unset when the health read failed', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('offline');
      },
    });
    expect((await resolveBootTarget(host, true)).docsEnabled).toBeUndefined();
  });
});

describe('resolveRegistrationConsent', () => {
  // The keycloak module is imported dynamically at every call site precisely so
  // keycloak-js never loads on Electron (see the auto-finalize effect in
  // OnboardingScreen). Returning early must therefore happen BEFORE the loader
  // is touched, not after — asserting the return value alone would not catch a
  // regression that awaited the import and then discarded it.
  it('returns false on Electron without invoking the keycloak loader', async () => {
    let loaded = false;
    const load = async () => { loaded = true; return { keycloak: { authenticated: true } }; };

    expect(await resolveRegistrationConsent(/* isWeb */ false, load)).toBe(false);
    expect(loaded).toBe(false);
  });

  it('returns true on web when the keycloak session is authenticated', async () => {
    const load = async () => ({ keycloak: { authenticated: true } });
    expect(await resolveRegistrationConsent(true, load)).toBe(true);
  });

  it('returns false on web when there is no authenticated keycloak session', async () => {
    const load = async () => ({ keycloak: { authenticated: false } });
    expect(await resolveRegistrationConsent(true, load)).toBe(false);
  });

  // Must not throw and escape init() — same discipline as hasLocalTermsConsent
  // (ENG-848 review note). A chunk-load failure degrades to "not consented",
  // which routes to auth rather than stranding the boot.
  it('returns false when the keycloak module fails to load', async () => {
    const load = async () => { throw new Error('chunk load failed'); };
    expect(await resolveRegistrationConsent(true, load)).toBe(false);
  });
});

describe('resolveBootTarget artifactWebsites', () => {
  it('reports artifactWebsites from checkConfigured on every route', async () => {
    const sites = async () => ({ ...CONFIGURED, artifactWebsites: true });
    const terminal = makeHost({ readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }), checkConfigured: sites });
    const setup = makeHost({
      readSettings: async () => ({ ANTON_TERMS_CONSENT: 'true' }),
      checkConfigured: sites,
      checkInstall: async () => ({ antonInstalled: false, serverDepsReady: true }),
    });
    const auth = makeHost({ readSettings: async () => ({}), checkConfigured: sites });

    expect(await resolveBootTarget(terminal, true)).toMatchObject({ target: 'terminal', artifactWebsites: true });
    expect(await resolveBootTarget(setup, true)).toMatchObject({ target: 'setup', artifactWebsites: true });
    expect(await resolveBootTarget(auth, false)).toMatchObject({ target: 'auth', artifactWebsites: true });
  });

  it('reports artifactWebsites false when the server does not say true', async () => {
    const absent = makeHost({ checkConfigured: async () => CONFIGURED });
    const off = makeHost({ checkConfigured: async () => ({ ...CONFIGURED, artifactWebsites: false }) });
    expect((await resolveBootTarget(absent, true)).artifactWebsites).toBe(false);
    expect((await resolveBootTarget(off, true)).artifactWebsites).toBe(false);
  });

  // False hides the card, which is the safe answer when /health can't be read.
  it('reports artifactWebsites false when the health read failed', async () => {
    const host = makeHost({
      checkConfigured: async () => {
        throw new Error('offline');
      },
    });
    expect((await resolveBootTarget(host, true)).artifactWebsites).toBe(false);
  });
});
