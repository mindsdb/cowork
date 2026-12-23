// Home offers the next plan beside the gallery, to the owner of a personal
// organization on Free or Plus only, and the click is recorded as Home's.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, openExternal: hostMock.openExternal } };
});
const { trackUpgradeClicked } = vi.hoisted(() => ({ trackUpgradeClicked: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackUpgradeClicked }));
const account = vi.hoisted(() => ({ user: null }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => account.user }));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), fetchSkills: vi.fn(async () => []) }));

import HomeView from './HomeView';
import { HubUsageContext } from '../lib/hubUsageContext';

const OWNER = { orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' };
const usageOn = (tier, over = {}) => ({
  reachable: true,
  isBillingOwner: true,
  autoTopUp: { enabled: false, status: 'ok' },
  plan: { tier, status: 'active', windows: [] },
  balance: null,
  ...over,
});

function renderHome(usage) {
  return render(
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
      <HomeView
        onSend={vi.fn()}
        activeTasks={[]}
        onSelectTask={vi.fn()}
        onClearActive={vi.fn()}
        project={{ name: 'general' }}
        projects={[{ name: 'general' }]}
        models={[]}
        onProjectChange={vi.fn()}
        onModelChange={vi.fn()}
        configReady
        serverOnline
        skipIntro
        onOpenGallery={vi.fn()}
      />
    </HubUsageContext.Provider>,
  );
}

beforeEach(() => {
  hostMock.openExternal.mockClear();
  trackUpgradeClicked.mockClear();
  account.user = OWNER;
});

describe('Home upgrade button', () => {
  it('offers Plus to a Free owner and opens the plan confirm tagged as Home', async () => {
    renderHome(usageOn('free'));

    await userEvent.click(await screen.findByRole('button', { name: 'Get Plus' }));

    expect(trackUpgradeClicked).toHaveBeenCalledWith('home', 'plus', 'free');
    const url = new URL(hostMock.openExternal.mock.calls.at(-1)[0]);
    expect(url.searchParams.get('upgrade')).toBe('plus');
    expect(url.searchParams.get('start_surface')).toBe('cowork_home');
  });

  it('offers Pro to a Plus owner', async () => {
    renderHome(usageOn('plus'));
    expect(await screen.findByRole('button', { name: 'Upgrade to Pro' })).toBeTruthy();
  });

  it.each([
    ['a Pro owner', () => usageOn('pro'), OWNER],
    ['a member of a team organization', () => usageOn('free'), { orgIsPersonal: false, orgId: 'org-team', sub: 'u-2' }],
    ['someone who is not the billing owner', () => usageOn('free', { isBillingOwner: false }), OWNER],
    ['a session with no plan to read', () => usageOn(null, { plan: null }), OWNER],
  ])('offers nothing to %s', async (_label, usage, user) => {
    account.user = user;
    renderHome(usage());

    await screen.findByRole('button', { name: /Use Case Gallery/ });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Get Plus|Upgrade/ })).toBeNull());
  });
});
