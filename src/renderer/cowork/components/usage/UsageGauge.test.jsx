import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({ host: { openExternal: vi.fn(), isMobileShell: false, onWindowVisibility: vi.fn(() => () => {}) }, getAccessToken: vi.fn(async () => null) }));
vi.mock('../../../platform/host', () => hostMock);
const analyticsMock = vi.hoisted(() => ({
  trackBillingOpened: vi.fn(),
  trackUpgradeClicked: vi.fn(),
  trackUsagePanelOpened: vi.fn(),
  trackUsagePanelAction: vi.fn(),
}));
vi.mock('../../lib/analytics', () => analyticsMock);
const account = vi.hoisted(() => ({ current: { orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' } }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => account.current }));
const apiMock = vi.hoisted(() => ({ fetchHubUsage: vi.fn() }));
vi.mock('../../api', () => apiMock);

import { UsageGaugeBar, UsageGaugeRail } from './UsageGauge';
import { HubUsageContext } from '../../lib/hubUsageContext';
import { MINDS_ADD_FUNDS_URL, MINDS_BILLING_URL } from '../../../lib/mindsUrls';
import { useHubUsage } from '../../hooks/useHubUsage';

const SOON = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
const plusRead = (fiveUsed, weekUsed, balanceUsd = 0) => ({
  reachable: true,
  freeTokens: null,
  balance: { usd: balanceUsd, canConsume: balanceUsd > 0, alert: balanceUsd > 0 ? '' : 'depleted' },
  autoTopUp: { enabled: false, status: 'ok' },
  plan: {
    tier: 'plus', status: 'active', renewsAt: null, cancelAtPeriodEnd: false,
    windows: [
      { window: '5h', percentUsed: fiveUsed, resetsAt: SOON },
      { window: '7d', percentUsed: weekUsed, resetsAt: SOON },
    ],
  },
});
const renderRail = (usage, ctx = {}, onManage = vi.fn()) => {
  render(
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', ...ctx }}>
      <UsageGaugeRail onManage={onManage} />
    </HubUsageContext.Provider>,
  );
  return onManage;
};

beforeEach(() => {
  account.current = { orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' };
  Object.values(analyticsMock).forEach((fn) => fn.mockClear());
  hostMock.host.openExternal.mockClear();
  hostMock.host.isMobileShell = false;
});

describe('UsageGaugeRail', () => {
  it('names the tighter limit and how much is left', () => {
    renderRail(plusRead(30, 85));
    expect(screen.getByRole('button', { name: /Usage: Weekly limit · 15% left\. More available at/ })).toBeInTheDocument();
  });

  it('says the balance is paying when the picked model is outside the plan', () => {
    renderRail(plusRead(10, 10, 18.6), { model: 'opus', coveredByTier: 'pro' });
    expect(screen.getByRole('button', { name: /Paying from your balance · \$18\.60 left\. opus isn't in your Plus plan/ })).toBeInTheDocument();
  });

  it('a router pick on a paid model shows the balance while it pays, and the limits once it cannot', () => {
    const router = { model: 'opus', coveredByTier: 'pro', viaRouter: true };
    renderRail(plusRead(10, 10, 18.6), router);
    expect(screen.getByRole('button', { name: /Paying from your balance · \$18\.60 left\. opus isn't in your Plus plan/ })).toBeInTheDocument();
    cleanup();
    renderRail(plusRead(10, 20, 0), router);
    expect(screen.getByRole('button', { name: 'Usage: Weekly limit · 80% left' })).toBeInTheDocument();
  });

  it('names the plan limit, not an allowance, while the balance pays past a used-up limit', () => {
    renderRail(plusRead(100, 40, 30));
    expect(screen.getByRole('button', { name: /Paying from your balance · \$30\.00 left\. Your plan limit: more available at / })).toBeInTheDocument();
  });

  it('keeps the free allowance\'s own name while the balance pays past it', () => {
    renderRail({
      reachable: true,
      plan: { tier: 'free', status: 'active', windows: [] },
      freeTokens: { limit: 100, remaining: 0, resetsAt: SOON },
      balance: { usd: 18.6, canConsume: true, alert: '' },
      autoTopUp: { enabled: false, status: 'ok' },
    });
    const button = screen.getByRole('button', { name: /^Usage: Paying from your balance/ });
    expect(button).toHaveAccessibleName(/Your allowance: more available at /);
    expect(button).not.toHaveAccessibleName(/plan limit/);
  });

  it('keeps the free allowance\'s name when auth sends Free its session and weekly windows', () => {
    const read = plusRead(100, 40, 18.6);
    renderRail({ ...read, plan: { ...read.plan, tier: 'free' } });
    const button = screen.getByRole('button', { name: /^Usage: Paying from your balance/ });
    expect(button).toHaveAccessibleName(/Your allowance: more available at /);
    expect(button).not.toHaveAccessibleName(/plan limit/);
  });

  it('draws nothing on an own model key', () => {
    renderRail(plusRead(10, 10), { providerType: 'openai' });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('still shows in Code, which always runs on MindsHub, when chat uses an own key', () => {
    renderRail(plusRead(30, 85), { providerType: 'openai', gaugeProviderType: 'minds-cloud' });
    expect(screen.getByRole('button', { name: /Usage: Weekly limit · 15% left/ })).toBeInTheDocument();
  });

  it('opens the panel with both limits and the balance, and Manage leads to Settings', async () => {
    const onManage = renderRail(plusRead(30, 85, 3.2));
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Your Plus plan')).toBeInTheDocument();
    expect(screen.getByText('Session limit')).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
    expect(screen.getByText(/counts your last 5 hours of use, the weekly limit your last 7 days/)).toBeInTheDocument();
    expect(screen.getByText('$3.20')).toBeInTheDocument();
    expect(analyticsMock.trackUsagePanelOpened).toHaveBeenCalledWith(expect.objectContaining({ tier: 'plus', from: 'rail', balancePays: false }));
    await userEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    expect(analyticsMock.trackUsagePanelAction).toHaveBeenCalledWith('manage_usage', 'plus');
  });

  it('explains no session or weekly limit when the read carries only the Free allowance', async () => {
    renderRail({
      reachable: true,
      plan: { tier: 'free', status: 'active', windows: [] },
      freeTokens: { limit: 1000, remaining: 600 },
      balance: { usd: 0, canConsume: false, alert: 'depleted' },
      autoTopUp: { enabled: false, status: 'ok' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Your Free allowance')).toBeInTheDocument();
    expect(screen.getByText('Free allowance')).toBeInTheDocument();
    expect(screen.queryByText(/counts your last 5 hours/)).toBeNull();
  });

  it('explains only the session limit when the read carries only that window', async () => {
    const read = plusRead(30, 0);
    read.plan.windows = read.plan.windows.filter((w) => w.window === '5h');
    renderRail(read);
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Session limit')).toBeInTheDocument();
    expect(screen.queryByText('Weekly limit')).toBeNull();
    expect(screen.getByText("The session limit counts your last 5 hours of use. It doesn't reset on a fixed day.")).toBeInTheDocument();
    expect(screen.queryByText(/weekly limit your last 7 days/)).toBeNull();
  });

  it('offers Pro to a Plus owner of a personal organization, and opens the plan confirm', async () => {
    renderRail(plusRead(30, 85));
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade' }));
    expect(analyticsMock.trackUpgradeClicked).toHaveBeenCalledWith('usage_panel', 'pro', 'plus');
    expect(new URL(hostMock.host.openExternal.mock.calls.at(-1)[0]).searchParams.get('upgrade')).toBe('pro');
  });

  it('offers no plan to a member of a shared organization, and asks an admin when a task would stop', async () => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail({ ...plusRead(100, 40), isBillingOwner: false, walletCanConsume: false });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull();
  });

  it("names the organization's balance in the tooltip for a member, as the panel does", async () => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail(plusRead(10, 10, 10), { model: 'opus', coveredByTier: 'pro' });
    const button = screen.getByRole('button', { name: /^Usage:/ });
    expect(button).toHaveAccessibleName(/^Usage: Paying from your organization's balance · \$10\.00 left/);
    await userEvent.click(button);
    expect(await screen.findByText("Your organization's balance")).toBeInTheDocument();
  });
});

describe('UsageGaugeRail: what it says when the figures are partial or missing', () => {
  const noWalletRead = (canConsume) => ({ ...plusRead(10, 10), balance: null, walletCanConsume: canConsume });

  it('names no amount for a member who may not read the wallet', () => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail(noWalletRead(true), { model: 'opus', coveredByTier: 'pro' });
    const button = screen.getByRole('button', { name: /^Usage:/ });
    expect(button).toHaveAccessibleName(/Paying from your organization's balance/);
    expect(button).not.toHaveAccessibleName(/\$0\.00/);
  });

  it('says the balance is empty, not that it is paying, when nothing can pay for the next task', () => {
    const empty = { reachable: true, plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 0, remaining: 0 }, balance: { usd: 0, canConsume: false, alert: 'depleted' }, autoTopUp: { enabled: false, status: 'ok' } };
    renderRail(empty);
    const button = screen.getByRole('button', { name: /^Usage:/ });
    expect(button).toHaveAccessibleName(/Balance empty\. This account has no free allowance/);
    expect(button).not.toHaveAccessibleName(/Paying from/);
  });

  it('shows a failed state with a retry when usage could not be read', async () => {
    const refresh = vi.fn();
    renderRail({ reachable: false }, { refresh });
    await userEvent.click(screen.getByRole('button', { name: /Couldn't load usage/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    // Fresh, or the sidecar answers with the failure it cached.
    expect(refresh.mock.calls).toEqual([[{ fresh: true }]]);
  });

  it('ignores a click while usage is loading, instead of opening on its own later', async () => {
    const { rerender } = render(
      <HubUsageContext.Provider value={{ usage: null, providerType: 'minds-cloud' }}>
        <UsageGaugeRail onManage={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('button', { name: /Loading usage/ }));
    rerender(
      <HubUsageContext.Provider value={{ usage: plusRead(10, 10), providerType: 'minds-cloud' }}>
        <UsageGaugeRail onManage={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    expect(screen.queryByText('Your Plus plan')).toBeNull();
    expect(analyticsMock.trackUsagePanelOpened).not.toHaveBeenCalled();
  });

  it('shows no dollars inside the mobile app', async () => {
    hostMock.host.isMobileShell = true;
    renderRail(plusRead(10, 10, 18.6), { model: 'opus', coveredByTier: 'pro' });
    const button = screen.getByRole('button', { name: /^Usage:/ });
    expect(button).not.toHaveAccessibleName(/\$/);
    // Their own balance, not an organization's, though no amount is shown.
    expect(button).toHaveAccessibleName(/^Usage: Paying from your balance\b/);
    await userEvent.click(button);
    await screen.findByText('Your balance');
    expect(screen.queryByText('$18.60')).toBeNull();
  });
});

describe('UsageGaugeRail: boot and team billing owners', () => {
  it('shows loading, not a failure, while the account resolves and the first read is on its way', async () => {
    apiMock.fetchHubUsage.mockReturnValue(new Promise(() => {}));
    function Harness({ user }) {
      const { usage, refresh } = useHubUsage(user, { pollMs: 0 });
      return (
        <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh }}>
          <UsageGaugeRail onManage={vi.fn()} />
        </HubUsageContext.Provider>
      );
    }
    const { rerender } = render(<Harness user={null} />);
    expect(await screen.findByRole('button', { name: /Loading usage/ })).toBeInTheDocument();
    rerender(<Harness user={{ sub: 'u-1' }} />);
    expect(screen.getByRole('button', { name: /Loading usage/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Couldn't load usage/ })).toBeNull();
  });

  it("asks a member of someone else's personal organization to have an admin add funds", async () => {
    renderRail({ ...plusRead(100, 40), isBillingOwner: false, walletCanConsume: false });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
  });

  it("does not ask a team organization's billing owner to have an admin add funds", async () => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail({ ...plusRead(100, 40), isBillingOwner: true });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    await screen.findByText('Your Plus plan');
    expect(screen.queryByText('Ask an admin of your organization to add funds.')).toBeNull();
  });

  it('counts opens of the failed state and its retries', async () => {
    const refresh = vi.fn();
    renderRail({ reachable: false }, { refresh });
    await userEvent.click(screen.getByRole('button', { name: /Couldn't load usage/ }));
    expect(analyticsMock.trackUsagePanelOpened).toHaveBeenCalledWith({ mode: 'error', from: 'rail' });
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(analyticsMock.trackUsagePanelAction).toHaveBeenCalledWith('retry', null);
  });
});

describe('UsageGaugeBar', () => {
  it('shows the same limit in words in the wide sidebar', () => {
    render(
      <HubUsageContext.Provider value={{ usage: plusRead(30, 85), providerType: 'minds-cloud' }}>
        <UsageGaugeBar onManage={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    expect(screen.getByText('Weekly limit · 15% left')).toBeInTheDocument();
  });

  const renderBar = (usage) => render(
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
      <UsageGaugeBar onManage={vi.fn()} />
    </HubUsageContext.Provider>,
  );

  it('draws a used-up limit red when nothing can carry the next task', () => {
    renderBar(plusRead(100, 40, 0));
    expect(screen.getByRole('progressbar')).toHaveClass('bg-danger');
  });

  it('keeps the track plain while the balance carries on past a used-up limit', () => {
    renderBar(plusRead(100, 40, 30));
    expect(screen.getByRole('progressbar')).not.toHaveClass('bg-danger');
  });
});

describe('UsagePanel: a limit waiting on a used-up one', () => {
  const openPanel = async (usage) => {
    renderRail(usage);
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    await screen.findByText('Weekly limit');
  };

  it('dims the 5-hour limit and says it waits on the weekly one, instead of showing what is left', async () => {
    await openPanel(plusRead(4, 100, 247.94));
    expect(screen.queryByText('96% left')).toBeNull();
    expect(screen.getByText('Paused')).toHaveClass('text-ink-3');
    expect(screen.getByText('Session limit')).toHaveClass('text-ink-3');
    expect(screen.getByText('Weekly limit')).toHaveClass('text-ink');
    expect(screen.getByText('Waiting on the weekly limit')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Session limit' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Waiting on the weekly limit');
    expect(bar.firstChild).toHaveClass('bg-ink-4');
  });

  it('pauses the weekly limit while the 5-hour one is used up and nothing can pay', async () => {
    await openPanel(plusRead(100, 40, 0));
    expect(screen.queryByText('60% left')).toBeNull();
    expect(screen.getByText('Waiting on the session limit')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Weekly limit' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Waiting on the session limit');
    expect(bar.firstChild).toHaveClass('bg-ink-4');
  });

  it('shows no limits at all for a model outside the plan, which does not draw on them', async () => {
    renderRail(plusRead(4, 100, 20), { model: 'opus', coveredByTier: 'pro' });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Your balance')).toBeInTheDocument();
    expect(screen.queryByText('Waiting on the weekly limit')).toBeNull();
    expect(screen.queryByText('Weekly limit')).toBeNull();
  });

  it('shows both limits as before while each has room', async () => {
    await openPanel(plusRead(30, 85, 3.2));
    expect(screen.getByText('70% left')).toBeInTheDocument();
    expect(screen.queryByText('Paused')).toBeNull();
  });
});

describe('UsagePanel: the balance figure', () => {
  const balanceFigure = async (usage) => {
    renderRail(usage);
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    return screen.findByText('$0.00');
  };

  it('is red when it is empty and the next task would stop', async () => {
    expect(await balanceFigure(plusRead(100, 40, 0))).toHaveClass('text-danger');
  });

  it('stays plain when it is empty but the plan still covers the next task', async () => {
    expect(await balanceFigure(plusRead(30, 10, 0))).not.toHaveClass('text-danger');
  });
});

describe('UsageGauge with balance use off (ENG-4707)', () => {
  const offRead = (fiveUsed, balanceUsd) => {
    const r = plusRead(fiveUsed, 40, balanceUsd);
    return { ...r, isBillingOwner: true, plan: { ...r.plan, useBalanceBeyondPlan: false } };
  };

  it('says the limit is used up, not that the balance pays, and leads with Use balance', async () => {
    renderRail(offRead(100, 9.8));
    const trigger = screen.getByRole('button', { name: /^Usage:/ });
    expect(trigger.getAttribute('aria-label')).not.toMatch(/Paying from your balance/);
    await userEvent.click(trigger);
    expect(await screen.findByText(/^Tasks pause until/)).toBeInTheDocument();
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.indexOf('Use balance')).toBeLessThan(buttons.indexOf('Upgrade'));
    await userEvent.click(screen.getByRole('button', { name: 'Use balance' }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
    expect(new URL(hostMock.host.openExternal.mock.calls.at(-1)[0]).searchParams.get('highlight')).toBe('balance-use');
  });

  it('names the setting, not an empty balance, on a model outside the plan', () => {
    renderRail(offRead(10, 9.8), { model: 'opus', coveredByTier: 'pro' });
    expect(screen.getByRole('button', { name: /Usage: Balance use is off\. opus isn't in your Plus plan/ })).toBeInTheDocument();
  });

  it.each([
    [9.8, 'Ask an owner of your organization to turn on balance use.'],
    [0, 'Ask an owner of your organization to turn on balance use and add funds.'],
  ])('asks an owner of a shared organization for the setting (balance %s)', async (usd, line) => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail({ ...offRead(100, usd), isBillingOwner: false, walletCanConsume: usd > 0 });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use balance' })).toBeNull();
  });

  it('asks a role that may add funds itself only for the setting, even with an empty balance', async () => {
    account.current = { orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' };
    renderRail({ ...offRead(100, 0), isBillingOwner: false, walletCanConsume: false,
      billingAccess: { topUp: true, managePaymentMethods: false, manageAutoTopUp: false } });
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    expect(await screen.findByText('Ask an owner of your organization to turn on balance use.')).toBeInTheDocument();
    expect(screen.queryByText(/and add funds/)).toBeNull();
  });

  it('offers no Use balance while the balance can pay', async () => {
    renderRail(plusRead(100, 40, 9.8));
    await userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
    await screen.findByRole('button', { name: 'Manage' });
    expect(screen.queryByRole('button', { name: 'Use balance' })).toBeNull();
  });
});

describe('A model outside the plan, Add funds, and comparisons', () => {
  const freeRead = ({ fiveUsed = 39, weekUsed = 91, usd = 264.05, topUp = true } = {}) => ({
    reachable: true,
    freeTokens: { limit: 100, remaining: 50, resetsAt: SOON },
    balance: { usd, canConsume: usd > 0, alert: usd > 0 ? '' : 'depleted' },
    autoTopUp: { enabled: false, status: 'ok' },
    billingAccess: { topUp, managePaymentMethods: false, manageAutoTopUp: false },
    plan: {
      tier: 'free', status: 'active', windows: [
        { window: '5h', percentUsed: fiveUsed, resetsAt: SOON },
        { window: '7d', percentUsed: weekUsed, resetsAt: SOON },
      ],
    },
  });
  const opus = { model: 'claude-opus-5-5', coveredByTier: 'plus', modelLabels: { 'claude-opus-5-5': 'Claude Opus 5.5' } };
  const compare = (a, b) => ({ models: [a, b], modelLabels: { 'claude-opus-5-5': 'Claude Opus 5.5', air: 'MindsHub Air' } });
  const AIR = { id: 'air', coveredByTier: 'free' };
  const OPUS = { id: 'claude-opus-5-5', coveredByTier: 'plus' };
  const open = async () => userEvent.click(screen.getByRole('button', { name: /^Usage:/ }));

  it('draws the balance coin, not the limit ring, when the balance pays for the picked model', () => {
    renderRail(freeRead(), opus);
    expect(document.querySelector('.usage-gauge__coin')).not.toBeNull();
    expect(document.querySelector('.usage-gauge__ring')).toBeNull();
  });

  it('names the model and shows no limits or times in the panel', async () => {
    renderRail(freeRead(), opus);
    await open();
    expect(await screen.findByText("Claude Opus 5.5 isn't in the free allowance")).toBeInTheDocument();
    expect(screen.queryByText('Session limit')).toBeNull();
    expect(screen.queryByText(/More available at/)).toBeNull();
    expect(screen.getByText('$264.05')).toBeInTheDocument();
  });

  it('shows no meter in the wide sidebar, and names the model there', () => {
    render(
      <HubUsageContext.Provider value={{ usage: freeRead(), providerType: 'minds-cloud', ...opus }}>
        <UsageGaugeBar onManage={vi.fn()} />
      </HubUsageContext.Provider>,
    );
    expect(screen.queryByRole('meter')).toBeNull();
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
    expect(screen.getByText("Claude Opus 5.5 isn't in the free allowance")).toBeInTheDocument();
  });

  it('brings the ring and limits back for a model the allowance covers', async () => {
    renderRail(freeRead(), { model: 'air', coveredByTier: 'free' });
    expect(document.querySelector('.usage-gauge__ring')).not.toBeNull();
    await open();
    expect(await screen.findByText('Session limit')).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
  });

  it('says the balance is empty, with no limits, when it cannot pay for the model', async () => {
    renderRail(freeRead({ usd: 0 }), opus);
    await open();
    expect(await screen.findByText('Balance empty')).toBeInTheDocument();
    expect(screen.queryByText('Session limit')).toBeNull();
    expect(screen.getByText("Claude Opus 5.5 isn't in the free allowance")).toBeInTheDocument();
  });

  it('offers Add funds to someone who may add them, and opens the console there', async () => {
    renderRail({ ...freeRead({ usd: 0 }), isBillingOwner: true }, opus);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Add funds' }));
    expect(hostMock.host.openExternal.mock.calls.at(-1)[0]).toContain(MINDS_ADD_FUNDS_URL);
    expect(analyticsMock.trackUsagePanelAction).toHaveBeenCalledWith('add_funds', 'free');
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('usage_panel');
  });

  it('asks a member who may not add funds to ask an admin, with no Add funds', async () => {
    renderRail(freeRead({ usd: 0, topUp: false }), opus);
    await open();
    expect(await screen.findByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('offers Add funds on any stop for an empty balance, a used-up limit on a covered model too', async () => {
    renderRail(freeRead({ weekUsed: 100, usd: 0 }), { model: 'air', coveredByTier: 'free' });
    await open();
    expect(await screen.findByRole('button', { name: 'Add funds' })).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
  });

  it('offers no Add funds while the balance can still pay', async () => {
    renderRail(freeRead(), opus);
    await open();
    await screen.findByText("Claude Opus 5.5 isn't in the free allowance");
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('keeps the limits, with the $ badge, when a comparison runs one model on each', async () => {
    renderRail(freeRead({ weekUsed: 60 }), compare(AIR, OPUS));
    expect(document.querySelector('.usage-gauge__ring')).not.toBeNull();
    expect(document.querySelector('.usage-gauge__badge')).not.toBeNull();
    await open();
    expect(await screen.findByText('Your Free allowance and balance')).toBeInTheDocument();
    expect(screen.getByText("Claude Opus 5.5 isn't in the free allowance, so the balance pays for it")).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
  });

  it('says which side cannot run, and offers Add funds, when the balance is empty in a mixed comparison', async () => {
    renderRail(freeRead({ weekUsed: 60, usd: 0 }), compare(AIR, OPUS));
    await open();
    expect(await screen.findByText("Claude Opus 5.5 can't run until funds are added. You can still use MindsHub Air separately.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeInTheDocument();
  });

  it('shows the coin and names both models when a comparison runs two models outside the plan', async () => {
    renderRail(freeRead(), compare(OPUS, { id: 'gpt-5.5', coveredByTier: 'pro' }));
    expect(document.querySelector('.usage-gauge__coin')).not.toBeNull();
    await open();
    expect(await screen.findByText("Claude Opus 5.5 and GPT-5.5 aren't in the free allowance")).toBeInTheDocument();
  });

  it('makes a mixed comparison a full stop when the limit is used up and the balance is empty', async () => {
    renderRail(freeRead({ weekUsed: 100, usd: 0 }), compare(AIR, OPUS));
    expect(screen.getByRole('button', { name: /^Usage:/ }).getAttribute('aria-label')).not.toMatch(/Claude Opus 5\.5/);
    await open();
    expect(await screen.findByText(/^Tasks pause until/)).toBeInTheDocument();
    expect(screen.queryByText(/You can still use/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeInTheDocument();
  });

  const unknownWallet = { reachable: true, isBillingOwner: true, freeTokens: null, plan: null, balance: null, autoTopUp: null, walletCanConsume: null, billingAccess: null };
  const panelTitle = () => screen.findByRole('heading');

  it('says the balance could not be checked, in a neutral colour, when the read says nothing about the wallet', async () => {
    renderRail(unknownWallet, opus);
    expect(screen.getByRole('button', { name: /^Usage:/ })).toHaveAccessibleName("Usage: Couldn't check the balance. Claude Opus 5.5 isn't in the free allowance");
    expect(document.querySelector('.usage-gauge__coin')).toHaveClass('is-quiet');
    await open();
    expect(await panelTitle()).toHaveTextContent("Couldn't check the balance");
    expect(screen.getAllByText("Claude Opus 5.5 isn't in the free allowance").length).toBeGreaterThan(0);
    expect(screen.queryByText('Balance empty')).toBeNull();
    expect(screen.queryByText('Your Free allowance')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('does not call an unknown balance empty on pay as you go', async () => {
    renderRail({ ...unknownWallet, freeTokens: { limit: 0, remaining: 0 } });
    expect(screen.getByRole('button', { name: /^Usage:/ })).toHaveAccessibleName("Usage: Couldn't check the balance. This account has no free allowance");
    expect(document.querySelector('.usage-gauge__coin')).toHaveClass('is-quiet');
    await open();
    expect(await panelTitle()).toHaveTextContent("Couldn't check the balance");
    expect(screen.queryByText('Balance empty')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('does not ask a member to get funds added while the balance is unknown', async () => {
    renderRail({ ...unknownWallet, isBillingOwner: false, billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: false } }, opus);
    await open();
    await panelTitle();
    expect(screen.queryByText(/Ask an admin/)).toBeNull();
  });

  it.each([
    ['outside the plan', {}, opus],
    ['on pay as you go', { freeTokens: { limit: 0, remaining: 0 }, plan: null }, {}],
  ])('reads a $0.00 balance as empty even when its flag says it can pay, %s', async (_, over, ctx) => {
    renderRail({ ...freeRead(), ...over, balance: { usd: 0, canConsume: true, alert: '' } }, ctx);
    expect(screen.getByRole('button', { name: /^Usage:/ })).toHaveAccessibleName(/Balance empty/);
    await open();
    expect(await screen.findByRole('button', { name: 'Add funds' })).toBeInTheDocument();
    expect(screen.queryByText("Couldn't check the balance")).toBeNull();
    expect(screen.getByText('$0.00')).toHaveClass('text-danger');
  });

  it('names the unpaid model and claims no payment in a mixed comparison while the balance is unknown', async () => {
    renderRail({ ...freeRead({ weekUsed: 60 }), balance: null, walletCanConsume: null }, compare(AIR, OPUS));
    await open();
    expect(await panelTitle()).toHaveTextContent('Your Free allowance and balance');
    expect(screen.getByText("Claude Opus 5.5 isn't in the free allowance")).toBeInTheDocument();
    expect(screen.queryByText(/the balance pays for it|can't run/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('keeps a used-up limit red, and the $ badge neutral, while the balance is unknown', () => {
    const usage = { ...freeRead({ weekUsed: 100 }), balance: null, walletCanConsume: null };
    renderRail(usage, compare(AIR, OPUS));
    expect(document.querySelector('.usage-gauge__ring circle')).toHaveAttribute('stroke', 'var(--danger)');
    expect(document.querySelector('.usage-gauge__badge')).toHaveClass('is-quiet');
  });

  it('names a model once when both sides of a comparison use it', async () => {
    renderRail(freeRead(), compare(OPUS, OPUS));
    await open();
    expect(await screen.findByText("Claude Opus 5.5 isn't in the free allowance")).toBeInTheDocument();
  });

  it('offers Use balance and no Add funds when balance use is off for a model outside the plan', async () => {
    const r = { ...freeRead({ usd: 0 }), isBillingOwner: true, plan: { tier: 'plus', status: 'active', useBalanceBeyondPlan: false, windows: freeRead().plan.windows } };
    renderRail(r, { ...opus, coveredByTier: 'pro' });
    await open();
    expect(await screen.findByText('Balance use is off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use balance' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('hides Add funds in the mobile app', async () => {
    hostMock.host.isMobileShell = true;
    renderRail(freeRead({ usd: 0 }), opus);
    await open();
    await screen.findByText(/isn't in the free allowance/);
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('sends someone who may add funds but is not the billing owner to the billing page', async () => {
    renderRail({ ...freeRead({ usd: 0 }), isBillingOwner: false }, opus);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Add funds' }));
    const url = hostMock.host.openExternal.mock.calls.at(-1)[0];
    expect(url).toContain(MINDS_BILLING_URL);
  });
});
