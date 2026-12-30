// ENG-1533: Settings holds two routes to the billing page, and they are not the
// same event to a reader. The no-credits notice follows a failed provider test
// (the wallet is empty right now); the locked-model hint follows picking a model
// the wallet cannot pay for (nothing is broken yet). Separate triggers, so the
// two are not read as one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const spies = vi.hoisted(() => ({ testProviders: vi.fn(async () => ({})) }));
vi.mock('../../api', () => ({
  fetchHealth: vi.fn(async () => ({})),
  validateSettings: vi.fn(async () => ({ ok: true })),
  revealSettingKey: vi.fn(async () => ''),
  fetchRecommendedModels: vi.fn(async () => ({})),
  testProviders: spies.testProviders,
}));

const hostMock = vi.hoisted(() => ({
  host: { isElectron: true, isWeb: false, isMac: () => false, openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'electron' })),
  isElectron: true,
  getAccessToken: vi.fn(async () => ''),
}));
vi.mock('../../../platform/host', () => hostMock);
const accountMock = vi.hoisted(() => ({ user: { orgId: 'org-1', sub: 'u1' } }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => accountMock.user }));

const analyticsMock = vi.hoisted(() => ({
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  resetDeviceIdentity: vi.fn(),
  trackBillingOpened: vi.fn(),
}));
vi.mock('../../lib/analytics', () => analyticsMock);
vi.mock('../ChannelsView', () => ({ default: () => <div data-testid="channels-stub" /> }));

import SettingsView, { UnavailableModelHint } from './SettingsView';
import { MINDS_BILLING_URL, MINDS_ADD_FUNDS_URL, MINDS_BALANCE_USE_URL, consoleUrlFor } from '../../../lib/mindsUrls';

// Console links name the session's organization and account (ENG-4333).
const forOrg = (url) => consoleUrlFor(url, { organizationId: 'org-1', subject: 'u1' });
import { HubUsageContext } from '../../lib/hubUsageContext';

const asBillingOwner = (ui) => (
  <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true }, providerType: 'minds-cloud', refresh: () => {} }}>
    {ui}
  </HubUsageContext.Provider>
);

function Harness({ initialSettings }) {
  const [settings, setSettings] = useState(initialSettings);
  const setSetting = (key, value) => setSettings((s) => ({ ...s, [key]: value }));
  return (
    <SettingsView
      settings={settings}
      setSetting={setSetting}
      onSave={vi.fn(async () => {})}
      theme="dark"
      onThemeChange={vi.fn()}
      skin="default"
      onSkinChange={vi.fn()}
      customTheme={{}}
      onCustomThemeChange={vi.fn()}
      agentLabel="Anton"
      serverOnline
      section="agent"
      onSectionChange={vi.fn()}
    />
  );
}

const baseSettings = () => ({
  modelMode: 'default',
  providers: [{ type: 'minds-cloud', apiKey: '***', mindsUrl: 'https://mdb.ai' }],
  providerTypeLabels: { 'minds-cloud': 'MindsHub' },
  recommendedModels: { 'minds-cloud': ['gpt-5.6-sol', 'air'] },
  planningProvider: 'minds-cloud',
  planningModel: 'gpt-5.6-sol',
});

beforeEach(() => {
  analyticsMock.trackBillingOpened.mockClear();
  hostMock.host.openExternal.mockClear();
  spies.testProviders.mockReset().mockResolvedValue({});
});

describe('SettingsView — no-credits notice route (ENG-1533)', () => {
  const noCredits = () => ({
    ...baseSettings(),
    // A 429 in the provider-test detail is what flips isNoCredits on, rather
    // than the generic "failed its last test" warning.
    providerStatus: { 'minds-cloud': 'fail' },
    providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
  });

  it('records trigger=no_credits_notice and opens billing', async () => {
    const user = userEvent.setup();
    spies.testProviders.mockResolvedValue({
      providerStatus: { 'minds-cloud': 'fail' },
      providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
    });
    render(<Harness initialSettings={noCredits()} />);

    await waitFor(() => expect(screen.getAllByText(/No credits available/i).length).toBeGreaterThan(0));
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled(); // render is not a click

    await user.click(screen.getAllByRole('button', { name: /Top up balance/ })[0]);

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('no_credits_notice');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('opens the add-credits dialog for a billing owner', async () => {
    const user = userEvent.setup();
    spies.testProviders.mockResolvedValue({
      providerStatus: { 'minds-cloud': 'fail' },
      providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
    });
    render(asBillingOwner(<Harness initialSettings={noCredits()} />));

    await waitFor(() => expect(screen.getAllByText(/No credits available/i).length).toBeGreaterThan(0));
    // Every instance, so a second notice wired the old way cannot hide behind the first.
    const buttons = screen.getAllByRole('button', { name: /Top up balance/ });
    for (const button of buttons) await user.click(button);

    expect(hostMock.host.openExternal).toHaveBeenCalledTimes(buttons.length);
    expect(hostMock.host.openExternal.mock.calls.every(([url]) => url === forOrg(MINDS_ADD_FUNDS_URL))).toBe(true);
  });
});

describe('SettingsView — locked-model hint route (ENG-1533)', () => {
  const lockedModel = () => ({
    ...baseSettings(),
    providerStatus: { 'minds-cloud': 'ok' },
    providerStatusDetails: {},
    // The selected model is listed by MindsHub as unpayable. Its row is closed
    // off, and because it is the CURRENT model the top-up hint renders under the
    // picker — the stranded-pin case, which is the only one that hint covers.
    modelEnabled: { 'gpt-5.6-sol': false },
  });

  it('records trigger=locked_model_hint, distinct from the no-credits notice', async () => {
    const user = userEvent.setup();
    render(<Harness initialSettings={lockedModel()} />);

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Top up your balance' }).length).toBeGreaterThan(0),
    );
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole('button', { name: 'Top up your balance' })[0]);

    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('locked_model_hint');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BILLING_URL));
  });

  it('opens the add-credits dialog for a billing owner', async () => {
    const user = userEvent.setup();
    render(asBillingOwner(<Harness initialSettings={lockedModel()} />));

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Top up your balance' }).length).toBeGreaterThan(0),
    );
    // Every instance: one hint renders per role picker whose current model is locked.
    const buttons = screen.getAllByRole('button', { name: 'Top up your balance' });
    for (const button of buttons) await user.click(button);

    expect(hostMock.host.openExternal).toHaveBeenCalledTimes(buttons.length);
    expect(hostMock.host.openExternal.mock.calls.every(([url]) => url === forOrg(MINDS_ADD_FUNDS_URL))).toBe(true);
  });

  it('shows no hint, and records nothing, when the model is payable', async () => {
    render(<Harness initialSettings={{ ...lockedModel(), modelEnabled: { 'gpt-5.6-sol': true } }} />);

    await waitFor(() => expect(spies.testProviders).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Top up your balance' })).toBeNull();
    expect(analyticsMock.trackBillingOpened).not.toHaveBeenCalled();
  });
});

describe('SettingsView inside the mobile app', () => {
  beforeEach(() => { hostMock.host.isMobileShell = true; });
  afterEach(() => { hostMock.host.isMobileShell = false; });

  it('shows provider availability without exposing billing status', async () => {
    spies.testProviders.mockResolvedValue({
      providerStatus: { 'minds-cloud': 'fail' },
      providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
    });
    render(<Harness initialSettings={{
      ...baseSettings(),
      providerStatus: { 'minds-cloud': 'fail' },
      providerStatusDetails: { 'minds-cloud': 'HTTP 429' },
    }} />);

    await waitFor(() => expect(screen.getAllByText(/configured provider is unavailable/i).length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toMatch(/needs credits|no credits|add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: /Top up balance/ })).toBeNull();
  });

  it('names a locked model as unavailable', async () => {
    render(<Harness initialSettings={{
      ...baseSettings(),
      providerStatus: { 'minds-cloud': 'ok' },
      providerStatusDetails: {},
      modelEnabled: { 'gpt-5.6-sol': false },
    }} />);

    await waitFor(() => expect(screen.getAllByText(/is unavailable. Choose another model/).length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toMatch(/needs credits|no credits|add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button', { name: 'Top up your balance' })).toBeNull();
  });

  it('names a budget-stopped model without linking to Budgets', () => {
    render(<UnavailableModelHint label="Opus" budgetReached />);

    expect(screen.getByText(/Opus/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/needs credits|no credits|add funds|top up (?:your|balance)|pay as you go|start (?:for )?free|update your payment method/i);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('UnavailableModelHint with balance use off (ENG-4707)', () => {
  const RESET = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const withPlan = (ui, { on = false, usd = 9.8, resetsAt = RESET, owner = true } = {}) => (
    <HubUsageContext.Provider value={{
      usage: {
        reachable: true,
        isBillingOwner: owner,
        walletCanConsume: usd > 0,
        balance: { usd, canConsume: usd > 0 },
        plan: { tier: 'plus', status: 'active', useBalanceBeyondPlan: on, windows: [{ window: '5h', percentUsed: 100, resetsAt }] },
      },
      providerType: 'minds-cloud',
      refresh: () => {},
    }}>{ui}</HubUsageContext.Provider>
  );

  it('says a window-paused model is paused and links to the setting, not to funds', async () => {
    const user = userEvent.setup();
    render(withPlan(<UnavailableModelHint label="MindsHub Air" windowLocked isBillingOwner />));

    expect(screen.getByText(/MindsHub Air is paused until/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/needs credits|top up/i);
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Turn on balance use' }));
    expect(analyticsMock.trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
    expect(hostMock.host.openExternal).toHaveBeenCalledWith(forOrg(MINDS_BALANCE_USE_URL));
  });

  it('with no time to quote, waits on the plan limit rather than a reset', () => {
    render(withPlan(<UnavailableModelHint label="MindsHub Air" windowLocked isBillingOwner />, { resetsAt: null }));

    expect(document.body.textContent).toMatch(/MindsHub Air is paused until more of your plan limit is available\. Turn on balance use to keep using it\./);
    expect(document.body.textContent).not.toMatch(/allowance|resets/i);
  });

  it('with no time, asks someone who cannot change the plan to get an owner, once more of the plan limit is available', () => {
    render(withPlan(<UnavailableModelHint label="MindsHub Air" windowLocked isBillingOwner={false} />, { resetsAt: null, owner: false }));

    expect(document.body.textContent).toMatch(/MindsHub Air is paused until more of your plan limit is available\. Ask an owner of your organization to turn on balance use\./);
    expect(document.body.textContent).not.toMatch(/allowance|resets/i);
  });

  it('with no time and an empty wallet, asks for funds in the same sentence', () => {
    render(withPlan(<UnavailableModelHint label="MindsHub Air" windowLocked isBillingOwner />, { resetsAt: null, usd: 0 }));

    expect(document.body.textContent).toMatch(/MindsHub Air is paused until more of your plan limit is available, and your balance is empty\. Turn on balance use and add funds to keep using it\./);
  });

  it('says a model outside the plan is not in it, and asks for funds in the same sentence when the wallet is empty', () => {
    render(withPlan(<UnavailableModelHint label="Claude Opus" tierLocked isBillingOwner />, { usd: 0 }));

    expect(document.body.textContent).toMatch(/Claude Opus isn't in your plan, and your balance is empty\. Turn on balance use and add funds to use it from your balance\./);
    expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'add funds' })).toBeInTheDocument();
  });

  it('keeps the top-up hint when balance use is on', () => {
    render(withPlan(<UnavailableModelHint label="MindsHub Air" windowLocked isBillingOwner />, { on: true }));

    expect(screen.getByRole('button', { name: 'Top up your balance' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on balance use' })).toBeNull();
  });
});
