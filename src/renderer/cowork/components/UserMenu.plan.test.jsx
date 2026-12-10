// The sidebar names the plan of the personal organization its owner is in,
// with a small button for the next plan, above the usage bar (it sat under the
// account row before); the collapsed rail's menu shows the same in its header.
// Members and Pro owners get no button.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
}));
vi.mock('../lib/analytics', () => analyticsMock);
vi.mock('../hooks/useMindsOrgs', () => ({
  useMindsOrgs: () => ({ orgs: [], activeOrg: null, activeOrgId: null, switching: false, switchOrg: vi.fn(), refresh: vi.fn() }),
}));
const account = vi.hoisted(() => ({ user: null }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => account.user }));

import UserMenu, { SidebarPlanStatus } from './UserMenu';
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
function renderPlan(usage) {
  return render(
    <ToastProvider>
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <SidebarPlanStatus />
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

describe('the sidebar plan line, above the usage bar', () => {
  it('shows a Free owner their plan and a Get Plus button, still tagged as the account row', async () => {
    renderPlan(usageOn('free'));

    expect(await screen.findByText('Free plan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get Plus' }));

    expect(analyticsMock.trackUpgradeClicked).toHaveBeenCalledWith('account_row', 'plus', 'free');
    expect(lastOpened().searchParams.get('start_surface')).toBe('cowork_account_row');
    expect(lastOpened().searchParams.get('upgrade')).toBe('plus');
  });

  it('offers a Plus owner Pro', async () => {
    renderPlan(usageOn('plus'));
    expect(await screen.findByText('Plus plan')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeTruthy();
  });

  it('names a Pro owner’s plan with no button', async () => {
    renderPlan(usageOn('pro'));
    expect(await screen.findByText('Pro plan')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Get Plus|Upgrade/ })).toBeNull();
  });

  it.each([
    ['a member of a team organization', () => usageOn('free'), { orgIsPersonal: false, orgId: 'org-team', sub: 'user-1' }],
    ['someone who is not the billing owner', () => usageOn('free', { isBillingOwner: false }), OWNER],
  ])('shows nothing for %s', async (_label, usage, who) => {
    account.user = who;
    renderPlan(usage());

    await waitFor(() => expect(screen.queryByText(/plan$/)).toBeNull());
    expect(screen.queryByRole('button', { name: /Get Plus|Upgrade/ })).toBeNull();
  });

  it('leaves the account row to the account: no plan under it, and none in its menu header', async () => {
    renderMenu(usageOn('free'));
    const row = await screen.findByRole('button', { name: /Hazem Ahmed/ });
    expect(screen.queryByText('Free plan')).toBeNull();

    fireEvent.click(row);

    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByText('Free plan')).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Get Plus' })).toBeNull();
  });
});

describe('UserMenu — plan in the collapsed rail’s menu header', () => {
  it('shows the plan and the next one in the header, tagged as the user menu', async () => {
    renderMenu(usageOn('plus'), { compact: true });

    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Plus plan')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Upgrade to Pro' }));

    expect(analyticsMock.trackUpgradeClicked).toHaveBeenCalledWith('user_menu', 'pro', 'plus');
    expect(lastOpened().searchParams.get('start_surface')).toBe('cowork_user_menu');
  });

  it('names a Pro owner’s plan in the header with nothing to buy', async () => {
    renderMenu(usageOn('pro'), { compact: true });

    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Pro plan')).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: /Get Plus|Upgrade/ })).toBeNull();
  });

  it('adds nothing under the avatar in the rail', async () => {
    renderMenu(usageOn('free'), { compact: true });
    await screen.findByRole('button', { name: 'Account' });
    expect(screen.queryByText('Free plan')).toBeNull();
  });
});
