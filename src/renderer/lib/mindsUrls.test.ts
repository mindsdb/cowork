import { describe, it, expect, vi, afterEach } from 'vitest';

// mindsUrls.ts resolves import.meta.env into module-level constants at IMPORT
// time, so each test stubs env, resetModules(), then dynamically imports a
// fresh copy.
async function importUrls() {
  vi.resetModules();
  return await import('./mindsUrls');
}

function setUrl(url: string) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);
}

afterEach(() => {
  vi.unstubAllEnvs();
  setUrl('http://localhost:3000/');
});
describe('MINDS_KEYCLOAK_URL / mindsRegisterUrl', () => {
  // Regression: the packaged desktop app loads the renderer over file://, so a
  // protocol-based "isWeb" fallback misfired and pointed the sign-up link at
  // auth.dev.mindshub.ai even though the API host resolved to prod. Auth must
  // always track the *resolved* API base.
  it('defaults to prod auth host when no env is set (built prod renderer, DEV=false)', async () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    const { MINDS_API_BASE, MINDS_KEYCLOAK_URL, mindsRegisterUrl } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.mindshub.ai');
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.mindshub.ai/auth');
    expect(mindsRegisterUrl('desktop')).toContain('https://auth.mindshub.ai/auth/realms/mindsdb');
    expect(mindsRegisterUrl('desktop')).not.toContain('auth.dev.mindshub.ai');
  });

  it('defaults to the dev environment in `vite dev` (DEV=true) when no env is set', async () => {
    // A bare `npm run dev` must not authenticate against production.
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    const { MINDS_API_BASE, MINDS_KEYCLOAK_URL } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.staging.mindshub.ai');
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.staging.mindshub.ai/auth');
  });

  it('tracks the API host when VITE_MINDS_API_URL points at dev', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { MINDS_KEYCLOAK_URL } = await importUrls();
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.staging.mindshub.ai/auth');
  });

  it('honours an explicit VITE_KEYCLOAK_URL override', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', 'https://auth.custom.example/auth');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { MINDS_KEYCLOAK_URL } = await importUrls();
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.custom.example/auth');
  });
});

describe('same-origin API base derivation (VITE_MINDS_API_URL unset)', () => {
  it('derives api.<env> from a remote cowork.<env> web host (staging)', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('https://cowork.staging.mindshub.ai/');
    const { MINDS_API_BASE, MINDS_KEYCLOAK_URL, MINDS_CONSOLE_URL } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.staging.mindshub.ai');
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.staging.mindshub.ai/auth');
    expect(MINDS_CONSOLE_URL).toBe('https://console.staging.mindshub.ai');
  });

  it('derives api.mindshub.ai from the prod cowork.mindshub.ai web host', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('https://cowork.mindshub.ai/');
    const { MINDS_API_BASE, MINDS_KEYCLOAK_URL } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.mindshub.ai');
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth.mindshub.ai/auth');
  });

  it('derives api-<pr> from a PR web host (cowork-<pr>.dev -> api-<pr>.dev)', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('https://cowork-pr123.dev.mindshub.ai/');
    const { MINDS_API_BASE, MINDS_KEYCLOAK_URL, MINDS_CONSOLE_URL } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api-pr123.dev.mindshub.ai');
    expect(MINDS_KEYCLOAK_URL).toBe('https://auth-pr123.dev.mindshub.ai/auth');
    // CORRECTED: this asserted `console-pr123.dev.mindshub.ai`, which is a host
    // that does not resolve. A per-PR env serves the console with no service
    // prefix. Measured against a live env on 2026-08-27:
    // `console-pr-cowork-744.dev.mindshub.ai` answers 404 and
    // `pr-cowork-744.dev.mindshub.ai` answers 200. The old expectation encoded
    // the bug, so every console deep link 404d in a PR env.
    expect(MINDS_CONSOLE_URL).toBe('https://pr123.dev.mindshub.ai');
  });

  it('falls back to prod on an unrecognised (non-cowork) remote host', async () => {
    // A built/deployed renderer (DEV=false) on a host we cannot map: prod.
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('https://app.example.com/');
    const { MINDS_API_BASE } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.mindshub.ai');
  });

  it('targets staging on localhost `vite dev` (no sibling api host, DEV=true)', async () => {
    // vite dev (DEV=true) with no baked URL and no cowork sibling host to
    // derive from falls through to the staging default, never prod.
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('http://localhost:5173/');
    const { MINDS_API_BASE } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.staging.mindshub.ai');
  });

  it('falls back to prod under Electron file:// (no meaningful origin)', async () => {
    // Packaged desktop app is a prod build (DEV=false); no origin to derive.
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('file:///Applications/Cowork.app/Contents/Resources/index-web.html');
    const { MINDS_API_BASE } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.mindshub.ai');
  });

  it('an explicit VITE_MINDS_API_URL still wins over origin derivation', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.dev.mindshub.ai');
    setUrl('https://cowork.staging.mindshub.ai/');
    const { MINDS_API_BASE } = await importUrls();
    expect(MINDS_API_BASE).toBe('https://api.dev.mindshub.ai');
  });
});

describe('console host derivation (the one role that differs by host shape)', () => {
  // Regression: every console deep link 404d in a PR environment. A per-PR env
  // serves the console with no service prefix, so swapping `api-` for
  // `console-` produced a host that does not resolve. Measured against
  // pr-cowork-744: `console-pr-cowork-744.dev.mindshub.ai` answered 404,
  // `pr-cowork-744.dev.mindshub.ai` answered 200.
  it('drops the service prefix entirely on a PR host', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api-pr-cowork-744.dev.mindshub.ai');
    const { MINDS_CONSOLE_URL, MINDS_WORKSPACES_URL } = await importUrls();

    expect(MINDS_CONSOLE_URL).toBe('https://pr-cowork-744.dev.mindshub.ai');
    expect(MINDS_WORKSPACES_URL).toBe(
      'https://pr-cowork-744.dev.mindshub.ai/settings/workspaces',
    );
  });

  it('keeps the console. label on a permanent env, where the host does carry one', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { MINDS_CONSOLE_URL } = await importUrls();

    expect(MINDS_CONSOLE_URL).toBe('https://console.staging.mindshub.ai');
  });

  // The console sends a sign-in that lands on its bare root to Cowork
  // (ENG-4288), so a link from Cowork that means "the console" has to name a
  // page or it bounces straight back.
  it('points the console home link at /home, not the bare root', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { MINDS_CONSOLE_HOME_URL } = await importUrls();

    expect(MINDS_CONSOLE_HOME_URL).toBe('https://console.staging.mindshub.ai/home');
  });

  it('points the API keys link at the console /apiKeys page', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { MINDS_API_KEY_URL } = await importUrls();

    expect(MINDS_API_KEY_URL).toBe('https://console.staging.mindshub.ai/apiKeys');
  });

  it('keeps the console. label on prod', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.mindshub.ai');
    const { MINDS_CONSOLE_URL } = await importUrls();

    expect(MINDS_CONSOLE_URL).toBe('https://console.mindshub.ai');
  });

  it('leaves auth alone on a PR host: auth DOES keep its prefix there', async () => {
    // The asymmetry is the whole point. Auth is `auth-<env>.dev…`, the console
    // is `<env>.dev…`, so one role can use the token swap and the other cannot.
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api-pr-cowork-744.dev.mindshub.ai');
    const { MINDS_KEYCLOAK_URL } = await importUrls();

    expect(MINDS_KEYCLOAK_URL).toBe(
      'https://auth-pr-cowork-744.dev.mindshub.ai/auth',
    );
  });
});

describe('sign-up lands in Cowork web (ENG-4288)', () => {
  it.each([
    ['https://api.mindshub.ai', 'https://cowork.mindshub.ai'],
    ['https://api.staging.mindshub.ai', 'https://cowork.staging.mindshub.ai'],
    ['https://api.dev.mindshub.ai', 'https://cowork.dev.mindshub.ai'],
    // A PR env's Cowork web keeps its prefix: cowork-<env>.dev…, which is the
    // host argocd-envs registers on public-client.
    ['https://api-pr-cowork-744.dev.mindshub.ai', 'https://cowork-pr-cowork-744.dev.mindshub.ai'],
  ])('derives Cowork web from %s', async (api, cowork) => {
    vi.stubEnv('VITE_MINDS_API_URL', api);
    const { MINDS_COWORK_WEB_URL } = await importUrls();

    expect(MINDS_COWORK_WEB_URL).toBe(cowork);
  });

  it('knows Cowork web from the desktop app too, where the renderer is file://', async () => {
    setUrl('file:///Applications/Cowork.app/index.html');
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_MINDS_API_URL', '');
    const { MINDS_COWORK_WEB_URL } = await importUrls();

    expect(MINDS_COWORK_WEB_URL).toBe('https://cowork.mindshub.ai');
  });

  it('sends a desktop sign-up to Cowork web, marked as from the desktop', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { mindsRegisterUrl } = await importUrls();
    const url = new URL(mindsRegisterUrl('desktop'));

    expect(`${url.origin}${url.pathname}`).toBe(
      'https://auth.staging.mindshub.ai/auth/realms/mindsdb/protocol/openid-connect/registrations',
    );
    expect(url.searchParams.get('client_id')).toBe('public-client');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://cowork.staging.mindshub.ai/?welcome=1&from=desktop',
    );
  });

  it('sends a web sign-up to Cowork web with the welcome mark alone', async () => {
    vi.stubEnv('VITE_KEYCLOAK_URL', '');
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.staging.mindshub.ai');
    const { mindsRegisterUrl } = await importUrls();
    const url = new URL(mindsRegisterUrl('web'));

    expect(url.searchParams.get('client_id')).toBe('public-client');
    expect(url.searchParams.get('redirect_uri')).toBe('https://cowork.staging.mindshub.ai/?welcome=1');
  });

  it('never sends a sign-up to the console', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', 'https://api.mindshub.ai');
    const { mindsRegisterUrl } = await importUrls();

    for (const source of ['desktop', 'web'] as const) {
      expect(new URL(mindsRegisterUrl(source)).searchParams.get('redirect_uri')).not.toContain('console.');
    }
  });
});

describe('view host derivation', () => {
  it.each([
    ['https://api.mindshub.ai', 'https://view.mindshub.ai'],
    ['https://api.staging.mindshub.ai', 'https://view.staging.mindshub.ai'],
    ['https://api-pr-cowork-744.dev.mindshub.ai', 'https://view-pr-cowork-744.dev.mindshub.ai'],
  ])('derives the view host from %s', async (api, view) => {
    vi.stubEnv('VITE_MINDS_API_URL', api);
    const { MINDS_VIEW_URL } = await importUrls();

    expect(MINDS_VIEW_URL).toBe(view);
  });

  it('derives the view host from Cowork web itself', async () => {
    vi.stubEnv('VITE_MINDS_API_URL', '');
    setUrl('https://cowork.staging.mindshub.ai/');
    const { MINDS_VIEW_URL } = await importUrls();

    expect(MINDS_VIEW_URL).toBe('https://view.staging.mindshub.ai');
  });
});

describe('consoleUrlFor (ENG-3274)', () => {
  it('names the organization and account a console link is opened for', async () => {
    const { MINDS_MEMBERS_URL, consoleUrlFor } = await importUrls();
    const url = new URL(consoleUrlFor(MINDS_MEMBERS_URL, { organizationId: 'org-1', subject: 'user-1' }));
    expect(`${url.origin}${url.pathname}`).toBe(MINDS_MEMBERS_URL);
    expect(url.searchParams.get('organization')).toBe('org-1');
    expect(url.searchParams.get('subject')).toBe('user-1');
  });

  it('keeps existing parameters and sends only what is known', async () => {
    const { MINDS_ADD_FUNDS_URL, consoleUrlFor } = await importUrls();
    const url = new URL(consoleUrlFor(MINDS_ADD_FUNDS_URL, { organizationId: null, subject: 'user-1' }));
    expect(url.searchParams.get('exhausted')).toBe('1');
    expect(url.searchParams.has('organization')).toBe(false);
    expect(url.searchParams.get('subject')).toBe('user-1');
    expect(consoleUrlFor(MINDS_ADD_FUNDS_URL, {})).toBe(MINDS_ADD_FUNDS_URL);
  });
});

describe('MINDS_BALANCE_USE_URL (ENG-4707)', () => {
  it('opens billing at the balance-use row, keeping the highlight once the organization is named', async () => {
    const { MINDS_BALANCE_USE_URL, MINDS_BILLING_URL, consoleUrlFor } = await importUrls();
    expect(MINDS_BALANCE_USE_URL).toBe(`${MINDS_BILLING_URL}?highlight=balance-use`);
    const url = new URL(consoleUrlFor(MINDS_BALANCE_USE_URL, { organizationId: 'org-1', subject: 'user-1' }));
    expect(url.searchParams.get('highlight')).toBe('balance-use');
    expect(url.searchParams.get('organization')).toBe('org-1');
  });
});

describe('mindsUpgradeUrl (ENG-4186)', () => {
  it('opens the plan confirm for the named plan and organization', async () => {
    const { MINDS_BILLING_URL, MINDS_UPGRADE_URL, mindsUpgradeUrl } = await importUrls();
    expect(MINDS_UPGRADE_URL.plus).toBe(`${MINDS_BILLING_URL}?upgrade=plus`);
    const url = new URL(mindsUpgradeUrl('pro', { organizationId: 'org-1', subject: 'user-1' }));
    expect(`${url.origin}${url.pathname}`).toBe(MINDS_BILLING_URL);
    expect(url.searchParams.get('upgrade')).toBe('pro');
    expect(url.searchParams.get('organization')).toBe('org-1');
    expect(url.searchParams.get('subject')).toBe('user-1');
  });

  it('offers Plus for anything that is not Pro', async () => {
    const { MINDS_UPGRADE_URL, mindsUpgradeUrl } = await importUrls();
    expect(mindsUpgradeUrl('plus')).toBe(MINDS_UPGRADE_URL.plus);
    expect(mindsUpgradeUrl(null)).toBe(MINDS_UPGRADE_URL.plus);
  });

  it('carries the placement as a cowork start surface, beside the plan and organization', async () => {
    const { mindsUpgradeUrl } = await importUrls();
    const url = new URL(mindsUpgradeUrl('pro', { organizationId: 'org-1', subject: 'user-1' }, 'window_card'));
    expect(url.searchParams.get('start_surface')).toBe('cowork_window_card');
    expect(url.searchParams.get('upgrade')).toBe('pro');
    expect(url.searchParams.get('organization')).toBe('org-1');
    expect(url.searchParams.get('subject')).toBe('user-1');
  });

  it('names no start surface when no placement is given', async () => {
    const { mindsUpgradeUrl } = await importUrls();
    for (const placement of [undefined, null, '']) {
      const url = new URL(mindsUpgradeUrl('plus', { organizationId: 'org-1' }, placement));
      expect(url.searchParams.has('start_surface')).toBe(false);
      expect(url.searchParams.get('upgrade')).toBe('plus');
    }
  });

  it('names no start surface for a placement outside UPGRADE_PLACEMENTS', async () => {
    const { mindsUpgradeUrl } = await importUrls();
    // 'plan-banner' fails START_SURFACE_PATTERN; 'plan_banner' matches it but is not listed.
    for (const placement of ['plan-banner', 'plan_banner']) {
      const url = new URL(mindsUpgradeUrl('pro', { organizationId: 'org-1' }, placement));
      expect(url.searchParams.has('start_surface')).toBe(false);
      expect(url.searchParams.get('upgrade')).toBe('pro');
      expect(url.searchParams.get('organization')).toBe('org-1');
    }
  });
});
