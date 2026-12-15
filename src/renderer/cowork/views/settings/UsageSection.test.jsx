import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({ host: { isElectron: true, isWeb: false, openExternal: vi.fn() } }));
vi.mock('../../../platform/host', () => hostMock);
vi.mock('../../lib/analytics', () => ({ trackBillingOpened: vi.fn(), trackUpgradeClicked: vi.fn() }));
const accountMock = vi.hoisted(() => ({ user: { orgId: 'org-1', sub: 'u1', name: 'Hazem' } }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => accountMock.user }));

import UsageSection from './UsageSection';
import { trackBillingOpened } from '../../lib/analytics';
import { HubUsageContext } from '../../lib/hubUsageContext';
import { MINDS_ADD_FUNDS_URL, MINDS_BALANCE_USE_URL, MINDS_BILLING_URL, consoleUrlFor } from '../../../lib/mindsUrls';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });

const RESET = '2099-09-11T12:00:00Z';
const usage = (over = {}) => ({
  reachable: true,
  isBillingOwner: true,
  freeTokens: { percentRemaining: 87.2, limit: 100, used: 12.8, remaining: 87.2, resetsAt: RESET },
  balance: { usd: 99.63, canConsume: true, hasToppedUp: false, alert: '' },
  autoTopUp: { enabled: false, thresholdUsd: null, rechargeToUsd: null, status: 'ok' },
  creditSpend: { usd: 0.37, periodStart: '2099-08-01T00:00:00Z', periodEnd: '2099-09-01T00:00:00Z' },
  ...over,
});

const refresh = vi.fn();
const renderWith = (u) => render(
  <HubUsageContext.Provider value={{ usage: u, providerType: 'minds-cloud', refresh }}>
    <UsageSection isSsoConnected />
  </HubUsageContext.Provider>,
);

beforeEach(() => {
  accountMock.user = { orgId: 'org-1', sub: 'u1', name: 'Hazem' };
  hostMock.host.openExternal.mockClear();
  refresh.mockClear();
});

describe('UsageSection', () => {
  it('inside the mobile app, shows the free allowance without account billing details', () => {
    hostMock.host.isMobileShell = true;
    try {
      renderWith(usage());
      expect(screen.getByText('87%')).toBeInTheDocument();
      expect(screen.getByText(/of your allowance left/)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/balance|credit spent|top up|\$/i);
      for (const name of ['View usage', 'Add funds', 'Set up auto top up']) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });

  it('shows the allowance proportion and the period spend', () => {
    renderWith(usage());
    expect(screen.getByText('87%')).toBeInTheDocument();
    expect(screen.getByText(/of your allowance left/)).toBeInTheDocument();
    // Plenty left, so the header names no time; the line below still does.
    expect(screen.queryByText(/^More available at/)).toBeNull();
    // Plenty left: no time yet. One allowance, no session or weekly limit to explain.
    expect(screen.getByText('After that, free models use your balance.')).toBeInTheDocument();
    expect(screen.queryByText(/^The session limit counts your last 5 hours of use/)).toBeNull();
    expect(screen.getByText('$99.63')).toBeInTheDocument();
    expect(screen.getByText('$0.37')).toBeInTheDocument();
    expect(screen.getByText(/credit spent Aug 1 to Sep 1/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Free allowance left' })).toHaveAttribute('aria-valuenow', '87');
  });

  it('derives the meter from what is left, not from a used count the server may not send', () => {
    /* `used` is deprecated compatibility data and a build talking to an older
       sidecar can get an absolute there. Deriving the meter from `remaining`
       is what keeps the fill, the two figures and the tint agreeing; a card
       that read `used` would fill wrongly here while the copy says 87% left. */
    renderWith(usage({
      freeTokens: { percentRemaining: 87.2, limit: 100, used: 4_380_000, remaining: 87.2, resetsAt: RESET },
    }));

    expect(screen.getByRole('progressbar', { name: 'Free allowance left' })).toHaveAttribute('aria-valuenow', '87');
    expect(screen.getByText('87%')).toBeInTheDocument();
  });

  it('never says the allowance is used up while a usable slice is left', () => {
    /* 0.4% left is a real turn for a caller who caches well. Rounding it down
       to "0%" reads as exhausted to anyone skimming. */
    renderWith(usage({
      freeTokens: { percentRemaining: 0.4, limit: 100, used: 99.6, remaining: 0.4, resetsAt: RESET },
    }));

    expect(screen.getByText('0.4%')).toBeInTheDocument();
    expect(screen.queryByText('0%')).toBeNull();
    expect(screen.queryByText(/^Used up/)).toBeNull();
    // Low, so the header says when more is available.
    expect(screen.getByText(/^More available at Sep 1[12], 12:00 PM$/)).toBeInTheDocument();
  });

  it('says when more of a spent allowance is available, at the time auth gave or with no time', () => {
    /* At the time auth gives (refresh_at in auth's plan_windows.py) only the
       oldest spend ages out, so the copy says more is available then and
       never that it refills or resets. */
    const { unmount } = renderWith(usage({
      freeTokens: { percentRemaining: 0, limit: 100, used: 100, remaining: 0, resetsAt: RESET },
    }));
    expect(screen.getByText(/^Used up\. Free models now use your balance until more is available at Sep 1[12], 12:00 PM\.$/)).toBeInTheDocument();
    unmount();

    renderWith(usage({ freeTokens: { percentRemaining: 0, limit: 100, used: 100, remaining: 0, resetsAt: null } }));
    expect(screen.getByText('Used up. Free models now use your balance until more is available.')).toBeInTheDocument();
  });

  it('is quiet while the first read is in flight, not an error', () => {
    renderWith(null);
    expect(screen.getByRole('status')).toHaveTextContent('Loading usage');
    expect(screen.queryByText(/Couldn't load usage/)).toBeNull();
  });

  it('offers a retry when MindsHub could not be asked', async () => {
    const user = userEvent.setup();
    renderWith({ reachable: false });
    expect(screen.getByText("Couldn't load usage")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/ }));
    expect(refresh).toHaveBeenCalled();
  });

  it('asks a signed-out person to sign in', () => {
    accountMock.user = null;
    renderWith(usage());
    expect(screen.getByText('Sign in to see your usage')).toBeInTheDocument();
  });

  it('says Unlimited for an uncapped grant and hides the card for an unusable limit', () => {
    const { unmount } = renderWith(usage({ freeTokens: { percentRemaining: null, limit: -1, used: 0, remaining: -1 } }));
    expect(screen.getByText('Unlimited on this account.')).toBeInTheDocument();
    unmount();
    renderWith(usage({ freeTokens: { percentRemaining: 0, limit: 0, used: 0, remaining: 0 } }));
    expect(screen.queryByText('Free allowance')).toBeNull();
  });

  it('describes auto top up per status', () => {
    const { unmount } = renderWith(usage({ autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'ok' } }));
    expect(screen.getByText('Tops up to $20.00 when your balance drops below $5.00.')).toBeInTheDocument();
    expect(screen.getByText('Auto top up on')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Manage auto top up/ })).toBeInTheDocument();
    unmount();
    renderWith(usage({ autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'payment_failed' } }));
    expect(screen.getByText(/we couldn't charge your card/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Update payment method/ })).toBeInTheDocument();
  });

  it('says a cap-paused auto top up is staying within the cap, not that the cap was hit', () => {
    renderWith(usage({ autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'cap_reached' } }));
    expect(
      screen.getByText("Tops up to $20.00 when your balance drops below $5.00. Paused to stay within this month's cap.")
    ).toBeInTheDocument();
  });

  it.each([
    [{ enabled: false, thresholdUsd: null, rechargeToUsd: null, status: 'ok' }, 'Running low. Add funds or turn on auto top up to keep tasks running.'],
    [{ enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'ok' }, 'Running low. Auto top up will refill it.'],
    [{ enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'pending_action' }, 'Running low. Auto top up is waiting on your bank.'],
    [{ enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'cap_reached' }, 'Running low. Add funds to keep tasks running.'],
    [{ enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'payment_failed' }, 'Running low. Add funds to keep tasks running.'],
  ])('only asks to turn on auto top up when it is off (%o)', (autoTopUp, line) => {
    renderWith(usage({ balance: { usd: 3, canConsume: true, hasToppedUp: true, alert: 'low' }, autoTopUp }));
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('tells a member who can add funds, and sends the owner to the add-credits dialog', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWith(usage({ isBillingOwner: false }));
    expect(screen.getByText(/Only your organization's billing owner/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Add funds/ }));
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
    unmount();
    renderWith(usage());
    await user.click(screen.getByRole('button', { name: /Add funds/ }));
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });
});


describe('a member who cannot add funds', () => {
  it.each([
    ['an empty balance', { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' }, 'Your balance is empty. Paid models are unavailable.'],
    ['a low balance', { usd: 3, canConsume: true, hasToppedUp: true, alert: 'low' }, 'Running low.'],
  ])('with %s is asked to get an admin to add funds, with no funding buttons', (_label, balance, line) => {
    renderWith(usage({ isBillingOwner: false, walletCanConsume: balance.canConsume, balance }));
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.getByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
    expect(screen.queryByText(/Only your organization's billing owner/)).toBeNull();
    expect(screen.queryByText(/Turn it on/)).toBeNull();
    for (const name of [/Add funds/, /auto top up/i, /Update payment method/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('tells a role that may only top up about Add funds alone, never auto top up or the card', () => {
    const access = { topUp: true, managePaymentMethods: false, manageAutoTopUp: false };
    const { unmount } = renderWith(usage({
      isBillingOwner: false, walletCanConsume: true, billingAccess: access,
      balance: { usd: 3, canConsume: true, hasToppedUp: true, alert: 'low' },
    }));
    expect(screen.getByText('Running low. Add funds to keep tasks running.')).toBeInTheDocument();
    expect(screen.getByText('Auto top up is off.')).toBeInTheDocument();
    expect(screen.queryByText(/Turn it on/)).toBeNull();
    unmount();
    renderWith(usage({
      isBillingOwner: false, walletCanConsume: true, billingAccess: access,
      autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'payment_failed' },
    }));
    expect(screen.getByText("Auto top up failed: we couldn't charge your card.")).toBeInTheDocument();
    expect(screen.queryByText(/Update your payment method/)).toBeNull();
  });

  it('keeps Add funds for a role that may only top up, with no auto top up or card controls', () => {
    renderWith(usage({
      isBillingOwner: false,
      walletCanConsume: true,
      billingAccess: { topUp: true, managePaymentMethods: false, manageAutoTopUp: false },
    }));
    expect(screen.getByRole('button', { name: /Add funds/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /auto top up/i })).toBeNull();
    expect(screen.queryByText(/Only your organization's billing owner/)).toBeNull();
    expect(screen.queryByText('Ask an admin of your organization to add funds.')).toBeNull();
  });

  it('is told a failed auto top up charge failed, not asked to update the payment method', () => {
    renderWith(usage({
      isBillingOwner: false,
      walletCanConsume: true,
      autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'payment_failed' },
    }));
    expect(screen.getByText("Auto top up failed: we couldn't charge your card.")).toBeInTheDocument();
    expect(screen.queryByText(/Update your payment method/)).toBeNull();
    expect(screen.getByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
  });
});


describe('mobile usage details', () => {
  it.each([
    ['auto top up off', {}],
    ['empty balance', { balance: { usd: 0, canConsume: false } }],
    ['low balance', { balance: { usd: 8.42, canConsume: true, alert: 'low' } }],
    ['failed payment', { autoTopUp: { enabled: true, status: 'payment_failed' } }],
    ['non-owner', { isBillingOwner: false }],
    ['unreachable', { reachable: false }],
  ])('%s contains no purchase instructions', (_name, overrides) => {
    hostMock.host.isMobileShell = true;
    try {
      const { container } = renderWith(usage(overrides));
      expect(container.textContent).not.toMatch(/add funds|turn it on|turn on|update your payment method|in the console|balance|credit spent|top up|\$|Mobile/i);
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });
});

// ── ENG-4186: plans ─────────────────────────────────────────────────────────
describe('UsageSection plan card', () => {
  const IN_2H = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const plan = (tier, over = {}) => ({
    tier,
    status: 'active',
    renewsAt: '2099-12-19T00:00:00Z',
    cancelAtPeriodEnd: false,
    windows: tier === 'free' ? [] : [
      { window: '5h', percentUsed: 42, resetsAt: IN_2H },
      { window: '7d', percentUsed: 10, resetsAt: null },
    ],
    ...over,
  });
  const personal = () => { accountMock.user = { sub: 'u1', name: 'Hazem', orgId: 'org-1', orgIsPersonal: true }; };

  it('shows no plan card and no Get Plus with no plan on the read', () => {
    personal();
    renderWith(usage());
    expect(screen.queryByText(/plan$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Get Plus/ })).toBeNull();
  });

  it('on Free, keeps the allowance as it was and adds Get Plus to it', async () => {
    personal();
    renderWith(usage({ plan: plan('free') }));
    expect(screen.getByText('Free allowance')).toBeInTheDocument();
    expect(screen.queryByText('Plus plan')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Get Plus/ }));
    const url = new URL(hostMock.host.openExternal.mock.calls.at(-1)[0]);
    expect(url.searchParams.get('upgrade')).toBe('plus');
    expect(url.searchParams.get('organization')).toBe('org-1');
  });

  it.each([
    [true, 'When you reach a limit, tasks continue from your balance at API rates, or pause until more is available.'],
    [false, 'When you reach a limit, tasks pause until more is available. Turn on balance use in Billing to keep them going at API rates.'],
  ])('says what happens past a limit with balance use %s (ENG-4707)', (on, line) => {
    personal();
    renderWith(usage({ plan: { ...plan('plus'), useBalanceBeyondPlan: on } }));
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('asks someone who cannot change the plan to get an owner to turn on balance use, with no button', () => {
    renderWith(usage({ isBillingOwner: false, walletCanConsume: true, plan: { ...plan('plus'), useBalanceBeyondPlan: false } }));
    expect(screen.getByText('When you reach a limit, tasks pause until more is available. Ask an owner of your organization to turn on balance use.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn on balance use/ })).toBeNull();
  });

  it('tells someone who may set up auto top up but not add funds that they can, beside its button', () => {
    renderWith(usage({
      isBillingOwner: false, walletCanConsume: true,
      billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: true },
    }));
    expect(screen.getByText('Ask an admin of your organization to add funds. You can also set up auto top up.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Set up auto top up/ })).toBeInTheDocument();
  });

  it.each([
    ['already on', { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'ok' }],
    ['failed', { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'payment_failed' }],
  ])('says nothing about setting up auto top up when it is %s', (_state, autoTopUp) => {
    renderWith(usage({
      isBillingOwner: false, walletCanConsume: true, autoTopUp,
      billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: true },
    }));
    expect(screen.getByText('Ask an admin of your organization to add funds.')).toBeInTheDocument();
    expect(screen.queryByText(/You can also set up auto top up/)).toBeNull();
  });

  it('offers Turn on balance use only while the setting is off (ENG-4707)', async () => {
    personal();
    const { unmount } = renderWith(usage({ plan: { ...plan('plus'), useBalanceBeyondPlan: false } }));
    await userEvent.click(screen.getByRole('button', { name: /Turn on balance use/ }));
    expect(hostMock.host.openExternal.mock.calls.at(-1)[0]).toBe(forOrg(MINDS_BALANCE_USE_URL));
    expect(trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
    unmount();
    for (const on of [true, null]) {
      const r = renderWith(usage({ plan: { ...plan('plus'), useBalanceBeyondPlan: on } }));
      expect(screen.queryByRole('button', { name: /Turn on balance use/ })).toBeNull();
      r.unmount();
    }
  });

  it('on Plus, shows the plan, its renewal, both windows as percentages, and Upgrade and Manage', async () => {
    personal();
    renderWith(usage({ plan: plan('plus') }));
    expect(screen.getByText('Plus plan')).toBeInTheDocument();
    expect(screen.getByText(/^Renews on /)).toBeInTheDocument();
    expect(screen.getByText('Session limit')).toBeInTheDocument();
    // Plenty left: the share left and no time.
    expect(screen.getByText('58% left')).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
    expect(screen.getByText('90% left')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Session limit left' })).toHaveAttribute('aria-valuenow', '58');
    expect(screen.getByText(/^The session limit counts your last 5 hours of use/)).toBeInTheDocument();
    expect(screen.getByText("When you reach a limit, tasks pause until more is available, unless you've turned on balance use in Billing, which keeps them going at API rates.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upgrade to Pro/ })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /Manage/ }));
    expect(new URL(hostMock.host.openExternal.mock.calls.at(-1)[0]).pathname).toBe('/settings/organization/billing');
  });

  it('names when more is available once a limit is low', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [
      { window: '5h', percentUsed: 85, resetsAt: IN_2H },
      { window: '7d', percentUsed: 10, resetsAt: null },
    ] }) }));
    expect(screen.getByText(/^15% left · More available at /)).toBeInTheDocument();
    expect(screen.getByText('90% left')).toBeInTheDocument();
  });

  it('says a used-up limit is used up, as the gauge does, never "0% left"', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [
      { window: '5h', percentUsed: 100, resetsAt: IN_2H },
      { window: '7d', percentUsed: 40, resetsAt: null },
    ] }) }));
    expect(screen.getByText(/^Used up · More available at /)).toBeInTheDocument();
    expect(screen.queryByText(/^0% left/)).toBeNull();
  });

  it('pauses a limit with room while the other is used up, as the gauge panel does', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [
      { window: '5h', percentUsed: 4, resetsAt: IN_2H },
      { window: '7d', percentUsed: 100, resetsAt: IN_2H },
    ] }) }));
    expect(screen.getByText('Paused · Waiting on the weekly limit')).toBeInTheDocument();
    expect(screen.queryByText('96% left')).toBeNull();
    expect(screen.getByText('Session limit')).toHaveClass('text-ink-3');
    const bar = screen.getByRole('progressbar', { name: 'Session limit' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Paused · Waiting on the weekly limit');
    expect(bar.firstChild).toHaveClass('bg-ink-4');
    expect(screen.getByText(/^Used up · More available at /)).toBeInTheDocument();
  });

  it('names no time of its own on a paused limit, even a low one', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [
      { window: '5h', percentUsed: 85, resetsAt: IN_2H },
      { window: '7d', percentUsed: 100, resetsAt: IN_2H },
    ] }) }));
    expect(screen.getByText('Paused · Waiting on the weekly limit')).toBeInTheDocument();
    // Only the used-up limit says when more is available.
    expect(screen.getAllByText(/More available at/)).toHaveLength(1);
    expect(screen.getByText(/^Used up · More available at /)).toBeInTheDocument();
  });

  it('pauses a Free limit the same way', () => {
    personal();
    renderWith(usage({ plan: plan('free', { windows: [
      { window: '5h', percentUsed: 100, resetsAt: IN_2H },
      { window: '7d', percentUsed: 30, resetsAt: IN_2H },
    ] }) }));
    expect(screen.getByText('Paused · Waiting on the session limit')).toBeInTheDocument();
    expect(screen.queryByText('70% left')).toBeNull();
    const bar = screen.getByRole('progressbar', { name: 'Weekly limit' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Paused · Waiting on the session limit');
    expect(bar.firstChild).toHaveClass('bg-ink-4');
    expect(screen.getByText(/^Used up/)).toBeInTheDocument();
  });

  it('on Free, shows its two limits when auth sends them', () => {
    personal();
    renderWith(usage({ plan: plan('free', { windows: [
      { window: '5h', percentUsed: 30, resetsAt: IN_2H },
      { window: '7d', percentUsed: 5, resetsAt: IN_2H },
    ] }) }));
    expect(screen.getByText('Free allowance')).toBeInTheDocument();
    expect(screen.getByText('Session limit')).toBeInTheDocument();
    expect(screen.getByText('70% left')).toBeInTheDocument();
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
    expect(screen.getByText('95% left')).toBeInTheDocument();
    expect(screen.queryByText(/of your allowance left/)).toBeNull();
    expect(screen.getByText(/^The session limit counts your last 5 hours of use/)).toBeInTheDocument();
  });

  it('explains only the weekly limit on a plan card that shows only that one', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [{ window: '7d', percentUsed: 40, resetsAt: IN_2H }] }) }));
    expect(screen.getByText('Weekly limit')).toBeInTheDocument();
    expect(screen.queryByText('Session limit')).toBeNull();
    expect(screen.getByText("The weekly limit counts your last 7 days of use. It doesn't reset on a fixed day.")).toBeInTheDocument();
    expect(screen.getByText(/^When you reach a limit, tasks pause until more is available/)).toBeInTheDocument();
  });

  it('explains no limits on a plan card that shows none', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { windows: [] }) }));
    expect(screen.getByText('Plus plan')).toBeInTheDocument();
    expect(screen.queryByText(/^The session limit counts your last 5 hours of use/)).toBeNull();
    expect(screen.queryByText(/^When you reach a limit/)).toBeNull();
  });

  it('on a failed renewal, flags the payment and says how to keep the plan', () => {
    personal();
    renderWith(usage({ plan: plan('plus', { status: 'past_due' }) }));
    expect(screen.getByText('Payment failed')).toBeInTheDocument();
    expect(screen.getByText("We couldn't renew your plan. Update your card under Manage to keep it.")).toBeInTheDocument();
  });

  it('on Pro set to cancel, says when it ends and offers no upgrade', () => {
    personal();
    renderWith(usage({ plan: plan('pro', { cancelAtPeriodEnd: true }) }));
    expect(screen.getByText('Pro plan')).toBeInTheDocument();
    expect(screen.getByText(/^Ends on /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull();
  });

  it('shows the meters but no buy or manage buttons outside a personal organization', () => {
    accountMock.user = { sub: 'u1', name: 'Hazem', orgId: 'org-2', orgIsPersonal: false };
    renderWith(usage({ plan: plan('plus') }));
    expect(screen.getByText('Session limit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade to Pro/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Manage/ })).toBeNull();
  });

  it.each(['plus', 'pro'])('on %s, drops the free allowance card, since the plan pays instead', (tier) => {
    personal();
    renderWith(usage({ plan: plan(tier), freeTokens: { limit: 100, used: 100, remaining: 0, resetsAt: RESET } }));
    expect(screen.getByText(tier === 'plus' ? 'Plus plan' : 'Pro plan')).toBeInTheDocument();
    expect(screen.queryByText('Free allowance')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Free models now use your balance/);
  });

  it('on a paid plan with no allowance and no balance, says nothing about having no usage', () => {
    personal();
    renderWith(usage({ plan: plan('plus'), freeTokens: null, balance: null }));
    expect(screen.getByText('Plus plan')).toBeInTheDocument();
    expect(screen.queryByText('No usage to show for this account yet.')).toBeNull();
  });

  it('inside the mobile app, shows the plan and its windows but nothing to buy or manage', () => {
    personal();
    hostMock.host.isMobileShell = true;
    try {
      const { unmount } = renderWith(usage({ plan: plan('plus') }));
      expect(screen.getByText('Plus plan')).toBeInTheDocument();
      expect(screen.getByText('Session limit')).toBeInTheDocument();
      expect(screen.queryByText('Free allowance')).toBeNull();
      for (const name of [/Upgrade/, /Manage/, /Get Plus/, /Add funds/]) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
      expect(document.body.textContent).not.toMatch(/\$|API rates|wallet|balance|allowance, tasks/i);
      unmount();

      // A failed renewal is a billing notice, so the mobile app leaves it out.
      const pastDue = renderWith(usage({ plan: plan('plus', { status: 'past_due' }) }));
      expect(screen.getByText('Plus plan')).toBeInTheDocument();
      expect(screen.queryByText('Payment failed')).toBeNull();
      expect(document.body.textContent).not.toMatch(/couldn't renew|balance/i);
      pastDue.unmount();

      renderWith(usage({ plan: plan('free') }));
      expect(screen.getByText('Free allowance')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Get Plus/ })).toBeNull();
    } finally {
      hostMock.host.isMobileShell = false;
    }
  });
});
