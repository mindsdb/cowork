import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const hostMock = vi.hoisted(() => ({
  host: {
    isWeb: false,
    isElectron: true,
    isMac: () => false,
    logout: vi.fn(async () => { }),
  },
  openExternal: vi.fn(async () => { }),
}));
vi.mock('../../platform/host', () => hostMock);
const analyticsMock = vi.hoisted(() => ({
  resetDeviceIdentity: vi.fn(),
  trackBillingOpened: vi.fn(),
  trackMenuApiKeysClicked: vi.fn(),
  trackMenuApiDocsClicked: vi.fn(),
  trackOrganizationChanged: vi.fn(),
}));
vi.mock('../lib/analytics', () => analyticsMock);

/**
 * The menu reads a platform-neutral organization hook. Stubbing the hook keeps
 * every test below about the menu; Electron and web routing have their own
 * focused coverage.
 */
const orgsMock = vi.hoisted(() => ({
  state: { orgs: [], activeOrg: null, activeOrgId: null, switching: false },
  switchOrg: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../hooks/useMindsOrgs', () => ({
  useMindsOrgs: () => ({ ...orgsMock.state, switchOrg: orgsMock.switchOrg, refresh: vi.fn() }),
}));

import UserMenu from './UserMenu';
import { OrgBrandingNameContext } from '../hooks/useOrgBrandingName';
import { PERSONAL_ORG_LABEL as PERSONAL_LABEL } from '../../../shared/minds-orgs';
import ToastProvider from './ui/Toast';
import { AUTH_IMAGE_HOST } from '../../lib/orgBranding';
import { setOrgIcons } from '../lib/orgIcons';
import { LOGOUT_CONFIRM_COPY } from '../hooks/useLogout';
import { readLastOrgId } from '../lib/orgLanding';
import {
  MINDS_API_DOCS_URL,
  MINDS_API_KEY_URL,
  MINDS_BILLING_URL,
  MINDS_GENERAL_URL,
  MINDS_MEMBERS_URL,
  MINDS_SUPPORT_URL,
  consoleUrlFor,
} from '../../lib/mindsUrls';

// `useToastManager` throws outside a provider, and the real tree always has
// one (App wraps AppCore, and the sidebar is inside it). Wrapping here is the
// honest fix; making the component tolerate a missing provider would not be.
const renderMenu = (element) => render(<ToastProvider>{element}</ToastProvider>);

const ACME = { id: 'org-acme', name: 'acme.example', displayName: 'acme.example', isPersonal: false };
const PERSONAL = {
  id: 'org-personal',
  name: 'personal_user-1',
  displayName: "hazem@example.com's organization",
  isPersonal: true,
};

const user = {
  name: 'Hazem Ahmed',
  email: 'hazem@example.com',
  username: 'hazem',
  org: 'MindsDB',
  picture: null,
  sub: 'user-1',
};

const openMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: /Hazem Ahmed/ }));
};

beforeEach(() => {
  hostMock.openExternal.mockClear();
  hostMock.host.logout.mockClear();
  analyticsMock.trackBillingOpened.mockClear();
  analyticsMock.trackMenuApiKeysClicked.mockClear();
  analyticsMock.trackMenuApiDocsClicked.mockClear();
  hostMock.host.isElectron = true;
  hostMock.host.isWeb = false;
  orgsMock.state = { orgs: [], activeOrg: null, activeOrgId: null, switching: false };
  orgsMock.switchOrg.mockClear();
  orgsMock.switchOrg.mockResolvedValue({ ok: true });
});

describe('UserMenu — footer row (ENG-1408)', () => {
  it('renders name · org with an initials placeholder when there is no picture', () => {
    renderMenu(<UserMenu user={user} theme="light" />);
    const row = screen.getByRole('button', { name: /Hazem Ahmed/ });
    expect(row.textContent).toContain('Hazem Ahmed');
    expect(row.textContent).toContain('·');
    expect(row.textContent).toContain('MindsDB');
    expect(row.textContent).toContain('HA'); // initials placeholder
  });

  it('keeps just the name when the account has no organization', () => {
    renderMenu(<UserMenu user={{ ...user, org: null }} theme="light" />);
    const row = screen.getByRole('button', { name: /Hazem Ahmed/ });
    expect(row.textContent).not.toContain('·');
    expect(row.textContent).not.toContain('MindsDB');
  });

  it('renders the picture as the avatar when the account carries one', () => {
    const { container } = renderMenu(
      <UserMenu user={{ ...user, picture: 'https://cdn.example.com/a.png' }} theme="light" />
    );
    const img = container.querySelector('img');
    expect(img).toHaveAttribute('src', 'https://cdn.example.com/a.png');
  });
});

describe('UserMenu — dropdown (ENG-1545 curated items)', () => {
  it('owns its open state so the footer trigger works inside Electron drag-region shells', () => {
    renderMenu(<UserMenu user={user} />);
    const trigger = screen.getByRole('button', { name: /Hazem Ahmed/ });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: /Settings/ })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menuitem', { name: /Settings/ })).toBeNull();
  });

  it('heads the menu with the account and names the organization in its own section', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    // Same shape as the console: who you are on top, which organization below.
    expect(screen.getByText('hazem@example.com')).toBeInTheDocument();
    expect(screen.getByText('Organization')).toBeInTheDocument();
    expect(screen.getAllByText('MindsDB').length).toBeGreaterThan(0);
    for (const label of ['Settings', 'Billing & Usage', 'Members', 'API keys', 'API docs', 'Help & Feedback', 'Logout']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  it('drops the items curated away (Profile / General / Documentation / theme toggle)', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    for (const label of [/^Profile$/, /^General$/, /Documentation/, /Dark mode/, /Light mode/]) {
      expect(screen.queryByRole('menuitem', { name: label })).toBeNull();
    }
  });

  it('opens Settings in-app', () => {
    const onOpenSettings = vi.fn();
    renderMenu(<UserMenu user={user} onOpenSettings={onOpenSettings} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Settings/ }));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(hostMock.openExternal).not.toHaveBeenCalled();
  });

  /* Console links carry the account they were opened for (ENG-3274); with no
     organization listed yet, that is all they can carry. Support is not the
     console and stays bare. */
  it.each([
    ['Billing & Usage', consoleUrlFor(MINDS_BILLING_URL, { subject: 'user-1' })],
    ['Members', consoleUrlFor(MINDS_MEMBERS_URL, { subject: 'user-1' })],
    ['API keys', consoleUrlFor(MINDS_API_KEY_URL, { subject: 'user-1' })],
    ['API docs', MINDS_API_DOCS_URL],
    ['Help & Feedback', MINDS_SUPPORT_URL],
  ])('opens %s in the OS browser', (label, url) => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(label) }));
    expect(hostMock.openExternal).toHaveBeenCalledWith(url);
  });

  it('names the active organization on console links so the browser lands on it (ENG-3274)', () => {
    orgsMock.state = { orgs: [ACME, PERSONAL], activeOrg: ACME, activeOrgId: ACME.id, switching: false };
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Members/ }));
    const opened = new URL(hostMock.openExternal.mock.calls[0][0]);
    expect(`${opened.origin}${opened.pathname}`).toBe(MINDS_MEMBERS_URL);
    expect(opened.searchParams.get('organization')).toBe(ACME.id);
    expect(opened.searchParams.get('subject')).toBe('user-1');
  });

  // On web, host.logout() ends the Keycloak browser session, so Logout is a
  // real action and the item renders on both shells.
  it('shows Logout on the web shell and runs the logout flow', () => {
    hostMock.host.isElectron = false;
    hostMock.host.isWeb = true;
    renderMenu(<UserMenu user={user} />);
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Settings/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: /Logout/ }));
    expect(screen.getByText(LOGOUT_CONFIRM_COPY.title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: LOGOUT_CONFIRM_COPY.confirmLabel }));
    expect(hostMock.host.logout).toHaveBeenCalled();
  });

  it('asks for confirmation before logging out, then runs the logout flow', async () => {
    // A desktop sign-out arms a 2.5-second reload watchdog. On a real clock it
    // outlives this file and fires once `window` is gone, which fails the run
    // with an unhandled error. Hold it on a fake clock and drop it.
    vi.useFakeTimers();
    try {
      renderMenu(<UserMenu user={user} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: /Logout/ }));
      // Confirm modal — nothing signed out yet.
      expect(screen.getByText(LOGOUT_CONFIRM_COPY.title)).toBeInTheDocument();
      expect(hostMock.host.logout).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: LOGOUT_CONFIRM_COPY.confirmLabel }));
      expect(hostMock.host.logout).toHaveBeenCalled();
      // Let the sign-out settle, so the watchdog is armed while the fake clock holds it.
      await act(async () => { await Promise.resolve(); });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

// ENG-1533: the menu is a real route to the billing page, so it emits
// billing_opened — but as `nav`, which is not upgrade intent. Keeping it
// separable is what stops a token_cap_hit -> billing_opened funnel counting
// people who were only checking their usage.
describe('UserMenu — billing route is measured as navigation (ENG-1533)', () => {
  it('records trigger=nav on Billing & Usage', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Billing & Usage/ }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('nav');
    expect(hostMock.openExternal).toHaveBeenCalledWith(
      consoleUrlFor(MINDS_BILLING_URL, { subject: 'user-1' }),
    );
  });

  it('inside the mobile app, leaves Billing & Usage out and keeps the rest', () => {
    hostMock.host.isMobileShell = true;
    try {
      renderMenu(<UserMenu user={user} onOpenSettings={vi.fn()} />);
      openMenu();
      expect(screen.queryByRole('menuitem', { name: /Billing & Usage/ })).toBeNull();
      expect(screen.getByRole('menuitem', { name: /Members/ })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Settings/ })).toBeInTheDocument();
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });

  it.each([['Members'], ['Help & Feedback'], ['Settings']])(
    'records nothing for %s — it is not a billing route',
    (label) => {
      renderMenu(<UserMenu user={user} onOpenSettings={vi.fn()} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(label) }));
      expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
    },
  );
});

// ENG-4288: sign-in lands in Cowork, so the menu is where a developer finds
// API keys and docs. Each link has its own event, and neither borrows another's.
describe('UserMenu — API keys and API docs (ENG-4288)', () => {
  it('sits with the console links, after Members and before Help & Feedback', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    const at = (label) => labels.findIndex((text) => text.includes(label));
    expect(at('Members')).toBeLessThan(at('API keys'));
    expect(at('API keys')).toBeLessThan(at('API docs'));
    expect(at('API docs')).toBeLessThan(at('Help & Feedback'));
  });

  it('opens the console API keys page for this account and organization, and records the click', () => {
    orgsMock.state = { orgs: [ACME, PERSONAL], activeOrg: ACME, activeOrgId: ACME.id, switching: false };
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /API keys/ }));
    expect(hostMock.openExternal).toHaveBeenCalledWith(
      consoleUrlFor(MINDS_API_KEY_URL, { organizationId: ACME.id, subject: 'user-1' }),
    );
    expect(analyticsMock.trackMenuApiKeysClicked).toHaveBeenCalledOnce();
    expect(analyticsMock.trackMenuApiDocsClicked).not.toHaveBeenCalled();
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
  });

  /* Before the organization listing lands, the token's claim names the
     organization, so the API keys page still opens on it rather than on
     whichever organization the browser has active. */
  it('names the organization from the token when the listing has not landed', () => {
    renderMenu(<UserMenu user={{ ...user, orgId: 'org-from-token' }} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /API keys/ }));
    const opened = new URL(hostMock.openExternal.mock.calls[0][0]);
    expect(`${opened.origin}${opened.pathname}`).toBe(MINDS_API_KEY_URL);
    expect(opened.searchParams.get('organization')).toBe('org-from-token');
    expect(opened.searchParams.get('subject')).toBe('user-1');
  });

  it('opens the API docs and records the click', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /API docs/ }));
    expect(hostMock.openExternal).toHaveBeenCalledWith(MINDS_API_DOCS_URL);
    expect(analyticsMock.trackMenuApiDocsClicked).toHaveBeenCalledOnce();
    expect(analyticsMock.trackMenuApiKeysClicked).not.toHaveBeenCalled();
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
  });

  it.each([['Billing & Usage'], ['Members'], ['Help & Feedback'], ['Settings']])(
    'records neither developer event for %s',
    (label) => {
      renderMenu(<UserMenu user={user} onOpenSettings={vi.fn()} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(label) }));
      expect(analyticsMock.trackMenuApiKeysClicked).not.toHaveBeenCalled();
      expect(analyticsMock.trackMenuApiDocsClicked).not.toHaveBeenCalled();
    },
  );
});

/**
 * ── Which organization this install works in ──────────────────────
 *
 * The picker is here rather than in the rail because an organization is who
 * is paying, and the account menu is the identity surface. Switching also
 * changes the tenant subsequent requests address, which is why a refusal has
 * to say something rather than leaving a row that quietly did nothing.
 */
describe('UserMenu — organization picker', () => {
  const withOrgs = (orgs, active) => {
    orgsMock.state = {
      orgs,
      activeOrg: active,
      activeOrgId: active?.id ?? null,
      switching: false,
    };
  };

  it('attributes the reload after automatic landing to the landing switch', () => {
    localStorage.clear();
    sessionStorage.clear();
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />).unmount();
    analyticsMock.trackOrganizationChanged.mockClear();
    withOrgs([ACME, PERSONAL], PERSONAL);
    const source = renderMenu(<UserMenu user={user} />);
    expect(orgsMock.switchOrg).toHaveBeenCalledWith(ACME.id);
    source.unmount();
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    expect(analyticsMock.trackOrganizationChanged.mock.calls).toEqual([
      [{ fromKind: 'company', toKind: 'personal', cause: 'outside_app' }],
      [{ fromKind: 'personal', toKind: 'company', cause: 'landing' }],
    ]);
    localStorage.clear();
    sessionStorage.clear();
  });

  it('names the active organization from the listing, not from the token claim', () => {
    // A company organization is where the listing genuinely knows more than the
    // claim: the claim carries no display name, so without the listing there is
    // nothing to print. Kept on ACME rather than the personal organization,
    // which is the one case where the listing's own label is the wrong one.
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={{ ...user, org: null }} />);
    expect(screen.getByRole('button', { name: /Hazem Ahmed/ }).textContent)
      .toContain('acme.example');
  });

  /*
   * ENG-2109. This assertion used to read the other way — it expected
   * "hazem@example.com's organization", auth's generated label, because the
   * listing's `displayName` won unconditionally. That is what users saw: the
   * row painted `Personal` from the claim and then swapped to the long name
   * once the listing resolved.
   *
   * The pair below is the regression guard, and it has to be a pair. Either
   * render passes on its own with the bug fully present — the claim-only case
   * always said `Personal`, and asserting only the listing case would just
   * re-encode the defect. What was broken is that the two DISAGREED.
   */
  it('names a personal organization Personal before the listing lands', () => {
    withOrgs([], null);
    renderMenu(<UserMenu user={{ ...user, org: PERSONAL_LABEL }} />);
    expect(screen.getByRole('button', { name: /Hazem Ahmed/ }).textContent)
      .toContain(PERSONAL_LABEL);
  });

  it('still names it Personal after the listing lands, rather than swapping to auth\'s long label', () => {
    withOrgs([ACME, PERSONAL], PERSONAL);
    renderMenu(<UserMenu user={{ ...user, org: PERSONAL_LABEL }} />);
    const footer = screen.getByRole('button', { name: /Hazem Ahmed/ }).textContent;
    expect(footer).toContain(PERSONAL_LABEL);
    expect(footer).not.toContain("hazem@example.com's organization");
  });

  it('keeps the branded name in the footer and switcher when a partial membership listing arrives', () => {
    const owner = { ...user, org: 'Personal', orgId: PERSONAL.id, orgIsPersonal: true };
    const menu = () => (
      <ToastProvider>
        <OrgBrandingNameContext.Provider value="Northwind">
          <UserMenu user={owner} />
        </OrgBrandingNameContext.Provider>
      </ToastProvider>
    );
    const { rerender } = render(menu());
    const footer = () => screen.getByRole('button', { name: /Hazem Ahmed/ });
    expect(footer()).toHaveTextContent('Northwind');

    const partial = { ...PERSONAL, displayName: 'Personal' };
    withOrgs([ACME, partial], partial);
    rerender(menu());
    expect(footer()).toHaveTextContent('Northwind');
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Northwind/ })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: /acme.example/ })).toBeInTheDocument();
  });

  it("shows each organization's own icon, else its initial", () => {
    const icon = `https://${AUTH_IMAGE_HOST}/v1/organizations/org-acme/branding/icon?v=1`;
    const globex = { id: 'org-globex', name: 'globex.example', displayName: 'Globex', isPersonal: false, iconUrl: 'https://images.globex.com/icon.png' };
    withOrgs([{ ...ACME, iconUrl: icon }, globex], { ...ACME, iconUrl: icon });
    renderMenu(<UserMenu user={user} />);
    // The footer row shows the active org's icon beside its name.
    const footer = screen.getByRole('button', { name: /Hazem Ahmed/ });
    expect(footer.querySelector('img[data-testid="org-icon-image"]')).toHaveAttribute('src', icon);
    openMenu();
    const acmeRow = screen.getByRole('menuitem', { name: /acme\.example/ });
    expect(acmeRow.querySelector('img[data-testid="org-icon-image"]')).toHaveAttribute('src', icon);
    // An icon from any other host is ignored, and the initial tile shows instead.
    const globexRow = screen.getByRole('menuitem', { name: /Globex/ });
    expect(globexRow.querySelector('img')).toBeNull();
    expect(globexRow.querySelector('[data-testid="org-icon-initial"]')).toHaveTextContent('G');
  });

  it('takes each org\'s icon from /hub/org-icons first, then the Keycloak attribute, then the initial', () => {
    const fromEndpoint = `https://${AUTH_IMAGE_HOST}/v1/organizations/org-acme/branding/icon?v=2`;
    const fromAttribute = `https://${AUTH_IMAGE_HOST}/v1/organizations/org-beta/branding/icon?v=1`;
    const beta = { id: 'org-beta', name: 'beta.example', displayName: 'Beta', isPersonal: false, iconUrl: fromAttribute };
    const gamma = { id: 'org-gamma', name: 'gamma.example', displayName: 'Gamma', isPersonal: false };
    setOrgIcons({ 'org-acme': fromEndpoint, 'org-gamma': '/v1/organizations/org-gamma/branding/icon' });
    try {
      withOrgs([{ ...ACME, iconUrl: 'https://images.globex.com/old.png' }, beta, gamma], ACME);
      renderMenu(<UserMenu user={user} />);
      openMenu();
      expect(screen.getByRole('menuitem', { name: /acme\.example/ }).querySelector('img')).toHaveAttribute('src', fromEndpoint);
      expect(screen.getByRole('menuitem', { name: /Beta/ }).querySelector('img')).toHaveAttribute('src', fromAttribute);
      // A root-relative URL is never rendered.
      const gammaRow = screen.getByRole('menuitem', { name: /Gamma/ });
      expect(gammaRow.querySelector('img')).toBeNull();
      expect(gammaRow.querySelector('[data-testid="org-icon-initial"]')).toHaveTextContent('G');
    } finally {
      setOrgIcons({});
    }
  });

  it('falls back to the initial when the icon fails to load', () => {
    const icon = `https://${AUTH_IMAGE_HOST}/v1/organizations/org-acme/branding/icon?v=1`;
    withOrgs([{ ...ACME, iconUrl: icon }, PERSONAL], PERSONAL);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    const acmeRow = screen.getByRole('menuitem', { name: /acme\.example/ });
    fireEvent.error(acmeRow.querySelector('img'));
    expect(acmeRow.querySelector('img')).toBeNull();
    expect(acmeRow.querySelector('[data-testid="org-icon-initial"]')).toHaveTextContent('A');
  });

  it('lists every organization with a check on the active one', () => {
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    const active = screen.getByRole('menuitem', { name: /acme\.example/ });
    const other = screen.getByRole('menuitem', { name: /Personal/ });
    expect(active).toHaveAttribute('data-disabled');
    expect(other).not.toHaveAttribute('data-disabled');
  });

  it('switches to the organization that was clicked', () => {
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));
    expect(orgsMock.switchOrg).toHaveBeenCalledWith('org-personal');
  });

  // MindsHub UI lands a company member in the company organization, but
  // never over a pick from this menu, in this tab or a new one.
  it('keeps a personal pick from here in a new tab, where landing would otherwise move it', async () => {
    localStorage.clear();
    sessionStorage.clear();
    try {
      withOrgs([ACME, PERSONAL], ACME);
      const first = renderMenu(<UserMenu user={user} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));
      await waitFor(() => expect(readLastOrgId(user.sub)).toBe('org-personal'));
      first.unmount();

      // The new tab: same browser storage, a fresh session, in Personal.
      sessionStorage.clear();
      orgsMock.switchOrg.mockClear();
      withOrgs([ACME, PERSONAL], PERSONAL);
      renderMenu(<UserMenu user={user} />);

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(orgsMock.switchOrg).not.toHaveBeenCalled();
    } finally {
      localStorage.clear();
      sessionStorage.clear();
    }
  });

  it('acknowledges the click on the row that was clicked, before the switch lands', async () => {
    // A desktop switch takes a second or more — a Keycloak round trip, a token
    // exchange and a sidecar restart — and the menu used to close on the click,
    // so that second looked like nothing had happened and people clicked again.
    let settle;
    orgsMock.switchOrg.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));

    // The menu is still on screen to carry it, and the row says it is working.
    expect(await screen.findByRole('status', { name: 'Changing organization' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Personal/ })).toBeInTheDocument();

    settle({ ok: true, reloadRequired: true });
    await waitFor(() =>
      expect(screen.queryByRole('status', { name: 'Changing organization' })).toBeNull());
  });

  it('acknowledges progress without moving the check onto a row that can still be refused', async () => {
    // Nothing is applied optimistically: the host decides whether the switch
    // happened. Painting the answer here is how the app ends up disagreeing
    // with the organization its requests are scoped to.
    let settle;
    orgsMock.switchOrg.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));
    await screen.findByRole('status', { name: 'Changing organization' });

    // The one the app is actually working in is still the one named.
    expect(screen.getByRole('button', { name: /Hazem Ahmed/ }).textContent).toContain('acme.example');
    settle({ ok: false, error: 'Nothing changed.' });
    expect(await screen.findByText('Nothing changed.')).toBeInTheDocument();
  });

  it('still names the only organization, and leaves nothing to switch to', () => {
    /*
     * The console shows the section for one organization too. A checked row
     * answers "which organization am I in" outright, where an absent section
     * leaves the reader to infer it from nothing. There is still no switch
     * target, so the row is disabled.
     */
    withOrgs([PERSONAL], PERSONAL);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    expect(screen.getByText('Organization')).toBeInTheDocument();
    const only = screen.getByRole('menuitem', { name: /Personal/ });
    expect(only).toHaveAttribute('data-disabled');
  });

  it('falls back to the claim organization when the listing never arrives', () => {
    /*
     * Signed out, an older main process with no such channel, or a read still
     * in flight all land here. The section still names the organization the
     * token knows about, so only the switch targets are missing rather than
     * the whole answer.
     */
    withOrgs([], null);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    expect(screen.getByText('Organization')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /MindsDB/ })).toHaveAttribute('data-disabled');
    for (const label of ['Settings', 'Billing & Usage', 'Members', 'Help & Feedback', 'Logout']) {
      expect(screen.getByRole('menuitem', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  /* Someone else's personal organization: the claim names it by its
     Keycloak id, so the row takes the branding read's name (the console's),
     the one the sidebar title uses, and never prints the id. */
  it('names an organization the claim calls by an id from the branding read', () => {
    withOrgs([], null);
    const idName = 'personal_d9d4f981-d02a-453e-81e6-3a52e3f1d7eb';
    renderMenu(
      <OrgBrandingNameContext.Provider value="Acme">
        <UserMenu user={{ ...user, org: idName }} />
      </OrgBrandingNameContext.Provider>,
    );
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Acme/ })).toHaveAttribute('data-disabled');
    expect(screen.queryByText(idName)).toBeNull();
  });

  it('hides an id-named organization rather than print the id before branding lands', () => {
    withOrgs([], null);
    renderMenu(<UserMenu user={{ ...user, org: 'personal_d9d4f981-d02a-453e-81e6-3a52e3f1d7eb' }} />);
    openMenu();
    expect(screen.queryByText(/personal_/)).toBeNull();
  });

  it('drops the organization section only when nothing can name one', () => {
    withOrgs([], null);
    renderMenu(<UserMenu user={{ ...user, org: null }} />);
    openMenu();
    expect(screen.queryByText('Organization')).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Settings/ })).toBeInTheDocument();
  });

  it('says so when the switch is refused, and leaves the check where it was', async () => {
    orgsMock.switchOrg.mockResolvedValue({ ok: false, error: 'MindsHub would not switch. Nothing changed.' });
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));
    expect(await screen.findByText('MindsHub would not switch. Nothing changed.')).toBeInTheDocument();
    // Nothing is applied optimistically, so the trigger still names the one
    // the app is actually working in.
    expect(screen.getByRole('button', { name: /Hazem Ahmed/ }).textContent).toContain('acme.example');
  });

  // The pick is remembered only once the switch went through, or may have:
  // remembered before it, a refused switch would land the next session in the
  // organization the person was refused.
  it('keeps the last organization when the switch is refused', async () => {
    localStorage.clear();
    try {
      withOrgs([ACME, PERSONAL], ACME);
      orgsMock.switchOrg.mockResolvedValue({ ok: false, error: 'MindsHub would not switch. Nothing changed.' });
      const source = renderMenu(<UserMenu user={user} />);
      // Landing records the company organization in use.
      await waitFor(() => expect(readLastOrgId(user.sub)).toBe('org-acme'));

      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));

      expect(await screen.findByText('MindsHub would not switch. Nothing changed.')).toBeInTheDocument();
      expect(readLastOrgId(user.sub)).toBe('org-acme');

      source.unmount();
      analyticsMock.trackOrganizationChanged.mockClear();
      withOrgs([ACME, PERSONAL], PERSONAL);
      renderMenu(<UserMenu user={user} />);
      expect(analyticsMock.trackOrganizationChanged).toHaveBeenCalledExactlyOnceWith({
        fromKind: 'company', toKind: 'personal', cause: 'outside_app',
      });
    } finally {
      localStorage.clear();
    }
  });

  it('remembers a pick whose switch asks for a reload', async () => {
    localStorage.clear();
    try {
      withOrgs([ACME, PERSONAL], ACME);
      orgsMock.switchOrg.mockResolvedValue({ ok: false, reloadRequired: true });
      renderMenu(<UserMenu user={user} />);
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));

      await waitFor(() => expect(readLastOrgId(user.sub)).toBe('org-personal'));
    } finally {
      localStorage.clear();
    }
  });

  it('does not render a refusal while an indeterminate web switch reloads', async () => {
    orgsMock.switchOrg.mockResolvedValue({
      ok: false,
      reloadRequired: true,
      error: 'The tenant may already have changed.',
    });
    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Personal/ }));

    await waitFor(() => expect(orgsMock.switchOrg).toHaveBeenCalledWith('org-personal'));
    expect(screen.queryByText('The tenant may already have changed.')).toBeNull();
  });

  it('offers Manage organization only once there is an organization to manage', () => {
    withOrgs([], null);
    const { unmount } = renderMenu(<UserMenu user={{ ...user, org: null }} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: /Manage organization/ })).toBeNull();
    unmount();

    withOrgs([ACME, PERSONAL], ACME);
    renderMenu(<UserMenu user={user} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage organization/ }));
    expect(hostMock.openExternal).toHaveBeenCalledWith(
      consoleUrlFor(MINDS_GENERAL_URL, { organizationId: ACME.id, subject: 'user-1' }),
    );
  });
});

describe('UserMenu — Perplexity-style account menu (ENG-4923)', () => {
  it('heads the menu with the name and the email under it', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('Hazem Ahmed')).toBeInTheDocument();
    expect(within(menu).getByText('hazem@example.com')).toBeInTheDocument();
  });

  it('opens Display settings from Appearance, and only offers it when it can', () => {
    const onOpenAppearance = vi.fn();
    const { unmount } = renderMenu(<UserMenu user={user} onOpenAppearance={onOpenAppearance} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Appearance/ }));
    expect(onOpenAppearance).toHaveBeenCalledOnce();
    unmount();
    renderMenu(<UserMenu user={user} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: /Appearance/ })).toBeNull();
  });

  it('names the current language beside Language', () => {
    renderMenu(<UserMenu user={user} />);
    openMenu();
    expect(screen.getByRole('menuitem', { name: /Language/ })).toHaveTextContent(/Match system \(English\)/);
  });
});
