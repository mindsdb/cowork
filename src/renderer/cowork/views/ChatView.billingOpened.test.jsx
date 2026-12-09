// ENG-1533: every route from the desktop to the console billing page emits
// billing_opened carrying the condition that sent the user there. The trigger is
// the measurement — the causes have different fixes and probably different
// conversion rates — so each one is pinned to the card that actually renders it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({
  host: {
    isElectron: true,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    isLocalApiOrigin: () => false,
    openPath: vi.fn(),
    openExternal: vi.fn(),
    mindshubFinalize: vi.fn(async () => ({ ok: true })),
    mindshubLogin: vi.fn(async () => ({ ok: true })),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: true,
  isWeb: false,
}));
vi.mock('../../platform/host', () => hostMock);

const analyticsMock = vi.hoisted(() => ({
  trackBillingOpened: vi.fn(),
  trackKeyProvisioningRefused: vi.fn(),
}));
vi.mock('../lib/analytics', () => analyticsMock);

// Signed out by default; one test signs in to check View budgets names the org.
const accountUser = vi.hoisted(() => vi.fn(() => null));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => accountUser() }));

import ChatView, { ModelUnavailableCard } from './ChatView';
import { MINDS_BILLING_URL, MINDS_ADD_FUNDS_URL, MINDS_AUTO_TOP_UP_URL, MINDS_BUDGETS_URL, MINDS_BUDGETS_DENIAL_URL, consoleUrlFor } from '../../lib/mindsUrls';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
import { HubUsageContext } from '../lib/hubUsageContext';

const taskWith = (messages) => ({
  id: 'conv-a',
  title: 'Alpha task',
  status: 'active',
  messages,
});

const failedTurn = (code, content, extra = {}) => [
  { role: 'user', content: 'draw me a chart' },
  { role: 'error', content, code, ...extra },
];

beforeEach(() => {
  analyticsMock.trackBillingOpened.mockClear();
  analyticsMock.trackKeyProvisioningRefused.mockClear();
  hostMock.host.openExternal.mockClear();
  accountUser.mockReset().mockReturnValue({ orgId: 'org-1', sub: 'u1' });
  hostMock.host.mindshubFinalize.mockReset().mockResolvedValue({ ok: true });
  // Reset rather than clear: one test below overrides the resolved value, and
  // without this both that value and the call count leak into every test after
  // it, in file order.
  hostMock.host.mindshubLogin.mockReset().mockResolvedValue({ ok: true });
  hostMock.host.isMobileShell = false;
});

describe('billing_opened trigger per call site', () => {
  it('token_limit: the stopped-task card records the trigger and still opens billing', async () => {
    const user = userEvent.setup();
    render(<ChatView task={taskWith(failedTurn('token_limit', "You've run out of credits."))} />);

    await user.click(screen.getByRole('button', { name: 'Add funds' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('token_limit');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('included_allowance_exhausted: the free-allowance card records its own trigger (ENG-1537)', async () => {
    const user = userEvent.setup();
    // A spent monthly grant is a different cohort from a drained wallet — the
    // org has never paid — so its "Add credits" click cannot be filed under
    // token_limit. Without this the card was the one route to billing that
    // opened the page and counted nothing.
    render(<ChatView task={taskWith(failedTurn('included_allowance_exhausted', "You've used this month's free tokens.", { resetAt: '2099-01-01T00:00:00Z' }))} />);

    await user.click(screen.getByRole('button', { name: 'Add funds' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('included_allowance_exhausted');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('free_serving_paused: the paused-free-models card records its own trigger, not token_limit', async () => {
    const user = userEvent.setup();
    // A fleet-wide pause is not this user running out, so its clicks cannot be
    // filed under either of the cap cards.
    render(<ChatView task={taskWith(failedTurn('free_serving_paused', 'Free MindsHub Air is paused.'))} />);

    await user.click(screen.getByRole('button', { name: 'Add funds' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('free_serving_paused');
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledTimes(1);
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('budget_exceeded: View budgets records its own trigger and opens the Budgets tab', async () => {
    const user = userEvent.setup();
    render(<ChatView task={taskWith(failedTurn('budget_exceeded', "Your organization's spending budget is used up."))} />);

    await user.click(screen.getByRole('button', { name: 'View budgets' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('budget_exceeded');
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledTimes(1);
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BUDGETS_DENIAL_URL));
  });

  it("budget_exceeded: signed in, View budgets opens the task organization's Budgets tab", async () => {
    const user = userEvent.setup();
    accountUser.mockReturnValue({ orgId: 'org-123', sub: 'user-9' });
    render(<ChatView task={taskWith(failedTurn('budget_exceeded', "Your organization's spending budget is used up."))} />);

    await user.click(screen.getByRole('button', { name: 'View budgets' }));

    const opened = new URL(hostMock.host.openExternal.mock.calls[0][0]);
    expect(opened.searchParams.get('tab')).toBe('budgets');
    expect(opened.searchParams.get('organization')).toBe('org-123');
    expect(opened.searchParams.get('subject')).toBe('user-9');
    // A denial, so the console records the visit as coming from one.
    expect(opened.searchParams.get('from')).toBe('budget_denial');
  });

  it("included_allowance_exhausted: Set up auto top up opens the owner's own organization's auto top up form (ENG-4333)", async () => {
    const user = userEvent.setup();
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn('included_allowance_exhausted', "You've used this month's free tokens.", { resetAt: '2099-01-01T00:00:00Z' }))} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Set up auto top up' }));

    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_AUTO_TOP_UP_URL));
  });

  it('free_serving_paused: a billing owner lands on the add-funds form, like the other stopped-task cards', async () => {
    const user = userEvent.setup();
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn('free_serving_paused', 'Free MindsHub Air is paused.'))} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Add funds' }));

    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });

  it('token_limit with free allowance left: Add funds keeps its trigger and the Air switch records nothing', async () => {
    const user = userEvent.setup();
    const onSwitchToAirAndResend = vi.fn();
    const usage = {
      reachable: true,
      isBillingOwner: true,
      freeTokens: { limit: 100, used: 20, remaining: 80, resetsAt: null },
    };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView
          task={taskWith(failedTurn('token_limit', "You've run out of credits."))}
          model={{ id: 'claude-sonnet-4' }}
          onSwitchToAirAndResend={onSwitchToAirAndResend}
        />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Switch to MindsHub Air' }));
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
    expect(onSwitchToAirAndResend).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Add funds' }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('token_limit');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });

  it('model_access_denied: the credits-denial card records its own trigger', async () => {
    const user = userEvent.setup();
    render(<ModelUnavailableCard code="model_access_denied" failedModel="gpt-5.6-sol" />);

    await user.click(screen.getByRole('button', { name: 'Top up balance' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('model_access_denied');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it.each([
    ['window_allowance_exhausted', 'Your included allowance is used up.', { resetAt: '2099-01-01T00:00:00Z' }],
    ['model_not_in_tier', 'Not in your plan.', {}],
  ])("%s: Add funds opens this session's organization's add-credits dialog (ENG-4333)", async (code, content, extra) => {
    const user = userEvent.setup();
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn(code, content, extra))} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Add funds' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith(code);
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });

  it('model_access_denied: a billing owner lands on the add-credits dialog', async () => {
    const user = userEvent.setup();
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn('model_access_denied', 'Payment required.'))} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Top up balance' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('model_access_denied');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_ADD_FUNDS_URL));
  });

  it('model_access_denied: a member is asked to get an admin to add funds, with no Top up they cannot use', () => {
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: false, walletCanConsume: false }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn('model_access_denied', 'Payment required.'))} />
      </HubUsageContext.Provider>,
    );

    // The card's own sentence; the composer bar above the message box asks too.
    expect(screen.getByText("You don't have enough credits for this model. Ask an admin of your organization to add funds.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Top up balance' })).toBeNull();
  });

  it('model_disabled: even a billing owner gets the plain billing page, since credits cannot re-enable it', async () => {
    const user = userEvent.setup();
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
        <ChatView task={taskWith(failedTurn('model_disabled', 'Model disabled.'))} />
      </HubUsageContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Top up balance' }));

    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('model_disabled: the same card records the code that rendered, not a credit denial', async () => {
    const user = userEvent.setup();
    render(<ModelUnavailableCard code="model_disabled" failedModel="opus" />);

    await user.click(screen.getByRole('button', { name: 'Top up balance' }));

    // The admin-disabled row also offers a top-up, as a legacy escape hatch. It
    // must not be counted as a credit denial that never happened.
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('model_disabled');
  });

  it('connect_provider: the "Start for free" card records the route, with no impression event', async () => {
    const user = userEvent.setup();
    render(<ChatView task={taskWith([{ role: 'provider_required' }])} />);

    // Rendering the card alone must emit nothing — whether this surface earns an
    // impression event is an open ENG-1305 question, deliberately not settled here.
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Start for free' }));

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('connect_provider');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('fires on the click, not on the render — a repaint must not inflate the count', () => {
    const { rerender } = render(<ModelUnavailableCard code="model_access_denied" failedModel="opus" />);
    rerender(<ModelUnavailableCard code="model_access_denied" failedModel="opus" />);
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
  });
});

describe('key_provisioning_refused on the reconnect handler', () => {
  it('a refused key records the refusal AND the billing route it took', async () => {
    const user = userEvent.setup();
    hostMock.host.mindshubFinalize.mockResolvedValue({ ok: false, upgradeRequired: true });
    // `reconnectable` rides the message: it means "this key came from MindsHub",
    // which is what makes an in-place re-provision the fix.
    render(
      <ChatView
        task={taskWith(failedTurn('provider_auth', 'Your MindsHub session expired.', { reconnectable: true }))}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reconnect' }));

    expect(analyticsMock.trackKeyProvisioningRefused).toHaveBeenCalledWith('billing_opened');
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('key_provisioning_refused');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('a plain reconnect failure records nothing — a failure is not a refusal', async () => {
    const user = userEvent.setup();
    hostMock.host.mindshubFinalize.mockResolvedValue({ ok: false, reason: 'no session' });
    hostMock.host.mindshubLogin.mockResolvedValue({ ok: false, reason: 'cancelled' });
    // `reconnectable` rides the message: it means "this key came from MindsHub",
    // which is what makes an in-place re-provision the fix.
    render(
      <ChatView
        task={taskWith(failedTurn('provider_auth', 'Your MindsHub session expired.', { reconnectable: true }))}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Reconnect' }));

    expect(analyticsMock.trackKeyProvisioningRefused).not.toHaveBeenCalled();
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
  });
});

describe('inside the mobile app', () => {
  beforeEach(() => { hostMock.host.isMobileShell = true; });

  it.each([
    ['token_limit', "You've run out of credits.", {}, 'Task stopped'],
    ['included_allowance_exhausted', "You've used this month's free tokens.", { resetAt: '2099-01-01T00:00:00Z' }, 'Task stopped'],
    ['free_serving_paused', 'Free MindsHub Air is paused.', {}, 'Free models are paused'],
  ])('%s: the stopped-task card says what happened and offers no purchase', (code, content, extra, title) => {
    render(<ChatView task={taskWith(failedTurn(code, content, extra))} />);

    expect(screen.getAllByText(title, { exact: false }).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up auto top up' })).toBeNull();
  });

  it('budget_exceeded: no link to Budgets', () => {
    render(<ChatView task={taskWith(failedTurn('budget_exceeded', "Your organization's spending budget is used up."))} />);

    expect(document.body.textContent).not.toMatch(/add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'View budgets' })).toBeNull();
  });

  it('a model that needs credits keeps the way back to Air and loses Top up balance', () => {
    const usage = { reachable: true, isBillingOwner: true, freeTokens: { limit: 100, used: 20, remaining: 80, resetsAt: null } };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>
        <ModelUnavailableCard code="model_access_denied" failedModel="opus" onSwitchToAir={() => {}} />
      </HubUsageContext.Provider>,
    );

    expect(document.body.textContent).not.toMatch(/add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'Top up balance' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Switch to MindsHub Air' })).toBeInTheDocument();
  });

  it('a disabled model keeps Open Settings and loses Top up balance', () => {
    render(<ModelUnavailableCard code="model_disabled" failedModel="opus" />);

    expect(document.body.textContent).not.toMatch(/add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'Top up balance' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeInTheDocument();
  });

  it('connect_provider: Open Settings stays, Start for free goes', () => {
    render(<ChatView task={taskWith([{ role: 'provider_required' }])} />);

    expect(document.body.textContent).not.toMatch(/add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'Start for free' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeInTheDocument();
  });
});
