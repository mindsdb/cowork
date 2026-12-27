// The account menu heads with the plan and its usage, the next plan, and an
// update; the account row's one slot names whichever matters most.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

const hostMock = vi.hoisted(() => ({
  host: {
    isWeb: false,
    isElectron: true,
    isMac: () => false,
    logout: vi.fn(async () => { }),
    openExternal: vi.fn(),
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
  trackUpgradeClicked: vi.fn(),
  trackUsagePanelAction: vi.fn(),
}));
vi.mock('../lib/analytics', () => analyticsMock);
vi.mock('../hooks/useMindsOrgs', () => ({
  useMindsOrgs: () => ({ orgs: [], activeOrg: null, activeOrgId: null, switching: false, switchOrg: vi.fn(), refresh: vi.fn() }),
}));
const account = vi.hoisted(() => ({ user: null }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => account.user }));

import UserMenu from './UserMenu';
import ToastProvider from './ui/Toast';
import { HubUsageContext } from '../lib/hubUsageContext';

const OWNER = { orgIsPersonal: true, orgId: 'org-1', sub: 'user-1' };
const user = { name: 'Hazem Ahmed', email: 'hazem@example.com', org: 'Personal', picture: null, sub: 'user-1' };
const usageOn = (tier, over = {}) => ({
  reachable: true,
  isBillingOwner: true,
  autoTopUp: { enabled: false, status: 'ok' },
  plan: { tier, status: 'active', windows: [] },
  balance: null,
  ...over,
});

function renderMenu(usage, props = {}) {
  return render(
    <ToastProvider>
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <UserMenu user={user} {...props} />
      </HubUsageContext.Provider>
    </ToastProvider>,
  );
}
const lastOpened = () => new URL(hostMock.host.openExternal.mock.calls.at(-1)[0]);

beforeEach(() => {
  hostMock.host.openExternal.mockClear();
  analyticsMock.trackUpgradeClicked.mockClear();
  account.user = OWNER;
});

const SOON = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
const withLimit = (tier, percentUsed, over = {}) => usageOn(tier, {
  plan: { tier, status: 'active', windows: [{ window: '5h', percentUsed, resetsAt: SOON }] },
  balance: { usd: 0, canConsume: false, alert: 'depleted' },
  ...over,
});
const READY = { kind: 'ota-ready', tone: 'ready', title: 'Update ready', actionLabel: 'Restart now', action: 'reload', disabled: false, dismissible: false };
const row = () => screen.getByRole('button', { name: /Hazem Ahmed/ });
const openMenu = async () => {
  fireEvent.click(row());
  return within(await screen.findByRole('menu'));
};

describe('the account menu’s plan', () => {
  it('names the plan and offers a Free owner Plus, tagged as the user menu', async () => {
    renderMenu(withLimit('free', 36));
    const menu = await openMenu();
    expect(menu.getByText('Free plan')).toBeInTheDocument();
    fireEvent.click(menu.getByRole('menuitem', { name: 'Get Plus' }));
    expect(analyticsMock.trackUpgradeClicked).toHaveBeenCalledWith('user_menu', 'plus', 'free');
    expect(lastOpened().searchParams.get('start_surface')).toBe('cowork_user_menu');
    expect(lastOpened().searchParams.get('upgrade')).toBe('plus');
  });

  it('offers a Plus owner Pro, and a Pro owner nothing', async () => {
    const { unmount } = renderMenu(withLimit('plus', 36));
    expect((await openMenu()).getByRole('menuitem', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    unmount();
    renderMenu(withLimit('pro', 36));
    expect((await openMenu()).queryByRole('menuitem', { name: /Get Plus|Upgrade/ })).toBeNull();
  });

  it.each([
    ['a member of a team organization', withLimit('free', 36), { orgIsPersonal: false, orgId: 'org-team', sub: 'user-1' }],
    ['someone who is not the billing owner', withLimit('free', 36, { isBillingOwner: false }), OWNER],
  ])('sells nothing to %s', async (_label, usage, who) => {
    account.user = who;
    renderMenu(usage);
    expect((await openMenu()).queryByRole('menuitem', { name: /Get Plus|Upgrade/ })).toBeNull();
  });

  it('opens Usage in Settings from the usage row', async () => {
    const onOpenUsage = vi.fn();
    renderMenu(withLimit('free', 36), { onOpenUsage });
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: /Session limit · 64% left/ }));
    expect(onOpenUsage).toHaveBeenCalledOnce();
    expect(analyticsMock.trackUsagePanelAction).toHaveBeenCalledWith('manage_usage', 'free');
  });

  it('reads the usage again when it could not be read, without closing', async () => {
    const refresh = vi.fn();
    render(
      <ToastProvider>
        <HubUsageContext.Provider value={{ usage: { reachable: false }, providerType: 'minds-cloud', refresh }}>
          <UserMenu user={user} />
        </HubUsageContext.Provider>
      </ToastProvider>,
    );
    const menu = await openMenu();
    fireEvent.click(menu.getByRole('menuitem', { name: /Couldn't load usage/ }));
    expect(refresh.mock.calls).toEqual([[{ fresh: true }]]);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});

describe('the account row’s slot', () => {
  it('shows what is left, then an update, then usage again once it runs low', () => {
    const { unmount } = renderMenu(withLimit('free', 36));
    expect(row()).toHaveTextContent(/64% left$/);
    unmount();
    const second = renderMenu(withLimit('free', 36), { updateBanner: READY });
    expect(row()).toHaveTextContent(/Update$/);
    second.unmount();
    renderMenu(withLimit('free', 92), { updateBanner: READY });
    expect(row()).toHaveTextContent(/8% left$/);
  });

  it('shows the balance while it pays', () => {
    renderMenu(withLimit('plus', 100, { balance: { usd: 18.6, canConsume: true, alert: '' } }));
    expect(row()).toHaveTextContent(/\$18\.60$/);
  });

  it('keeps the update in the menu while low usage has the slot', async () => {
    const onUpdateAction = vi.fn();
    renderMenu(withLimit('free', 92), { updateBanner: READY, onUpdateAction });
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: /Update ready/ }));
    expect(onUpdateAction).toHaveBeenCalledWith('reload');
  });

  it('is a dot and a spoken word on the rail, and nothing while all is well', () => {
    const { container, unmount } = renderMenu(withLimit('free', 36), { compact: true });
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
    expect(container.querySelector('.sidebar-rail__update-dot')).toBeNull();
    unmount();
    const low = renderMenu(withLimit('free', 92), { compact: true });
    expect(screen.getByRole('button', { name: 'Account, 8% left' })).toBeInTheDocument();
    expect(low.container.querySelector('.sidebar-rail__update-dot')).not.toBeNull();
  });
});
