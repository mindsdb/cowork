// A member who can't add funds (a usage read that reached auth with
// isBillingOwner false) is asked to get an admin to add them, and no stopped-task
// card offers them a way to pay that they can't take. Someone who can pay, and
// anyone whose read failed, sees the cards as before.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMobileShell: false,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled', buildKind: null })),
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => ({ orgIsPersonal: false, orgId: 'org-2', sub: 'u-2' }) }));
vi.mock('../lib/analytics', async (orig) => ({
  ...(await orig()),
  trackUpgradeClicked: vi.fn(),
  trackBillingOpened: vi.fn(),
}));

import ChatView, {
  AllowanceExhaustedCard, BalanceEmptyCard, FreeServingPausedCard, ModelUnavailableCard, WindowAllowanceExhaustedCard,
} from './ChatView';
import { HubUsageContext } from '../lib/hubUsageContext';
import { host } from '../../platform/host';

const ASK_ADMIN = /Ask an admin of your organization to add funds/;
const FUNDING = ['Add funds', 'Set up auto top up', 'Top up balance', 'Update payment method'];

const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

const read = (over = {}) => ({
  reachable: true,
  isBillingOwner: false,
  walletCanConsume: false,
  freeTokens: { limit: 100, used: 100, remaining: 0, resetsAt: inHours(3) },
  balance: { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' },
  autoTopUp: { enabled: false, thresholdUsd: null, rechargeToUsd: null, status: 'ok' },
  ...over,
});
const MEMBER = read();
const OWNER = read({ isBillingOwner: true });
// A read that failed carries isBillingOwner false too; it says nothing about the viewer.
const FAILED = read({ reachable: false });
// Only the wallet read answered: cowork-server still sends reachable with
// isBillingOwner false, and no walletCanConsume, since that comes from entitlements.
const NO_ENTITLEMENTS = read({ walletCanConsume: undefined });
// A custom role that may only buy credits: cowork-server relays its permissions.
const TOP_UP_ONLY = read({ billingAccess: { topUp: true, managePaymentMethods: false, manageAutoTopUp: false } });

const withUsage = (usage, ui) => (
  <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>{ui}</HubUsageContext.Provider>
);

const noFundingButtons = () => {
  for (const name of FUNDING) expect(screen.queryByRole('button', { name })).toBeNull();
};

const CARDS = [
  ['the spent-allowance card', (u) => <AllowanceExhaustedCard usage={u} isBillingOwner={!!u.isBillingOwner} />],
  ['the drained-wallet card', (u) => <BalanceEmptyCard usage={u} isBillingOwner={!!u.isBillingOwner} />],
  ['the plan-window card', (u) => <WindowAllowanceExhaustedCard resetAt={inHours(2)} allowanceWindow="5h" isBillingOwner={!!u.isBillingOwner} />],
  ['the free-models-paused card', (u) => <FreeServingPausedCard resetAt={inHours(2)} isBillingOwner={!!u.isBillingOwner} />],
  ['the model-outside-the-plan card', (u) => <ModelUnavailableCard code="model_not_in_tier" failedModel="opus" isBillingOwner={!!u.isBillingOwner} />],
  ['the needs-credits card', (u) => <ModelUnavailableCard code="model_access_denied" failedModel="opus" isBillingOwner={!!u.isBillingOwner} />],
];

describe('stopped-task cards for a member who cannot add funds', () => {
  it.each(CARDS)('%s asks a member to get an admin to add funds, and offers no way to pay', (_name, card) => {
    render(withUsage(MEMBER, card(MEMBER)));
    expect(screen.getByText(ASK_ADMIN)).toBeInTheDocument();
    noFundingButtons();
  });

  it.each(CARDS)('%s keeps the owner its ways to pay and asks no admin', (_name, card) => {
    render(withUsage(OWNER, card(OWNER)));
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
    expect(screen.getAllByRole('button', { name: /Add funds|Top up balance/ }).length).toBeGreaterThan(0);
  });

  it.each(CARDS)('%s treats a failed read as someone who can pay', (_name, card) => {
    render(withUsage(FAILED, card(FAILED)));
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
    expect(screen.getAllByRole('button', { name: /Add funds|Top up balance/ }).length).toBeGreaterThan(0);
  });

  it.each(CARDS)('%s treats a read whose entitlements failed as someone who can pay', (_name, card) => {
    render(withUsage(NO_ENTITLEMENTS, card(NO_ENTITLEMENTS)));
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
    expect(screen.getAllByRole('button', { name: /Add funds|Top up balance/ }).length).toBeGreaterThan(0);
  });

  it.each(CARDS)('%s keeps Add funds for a role that may only top up, and asks no admin', (_name, card) => {
    render(withUsage(TOP_UP_ONLY, card(TOP_UP_ONLY)));
    expect(screen.queryByText(ASK_ADMIN)).toBeNull();
    expect(screen.getAllByRole('button', { name: /Add funds|Top up balance/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Set up auto top up' })).toBeNull();
  });

  it('keeps the ask with the Air explanation and switch when Air can still run', () => {
    const roomy = read({ freeTokens: { limit: 100, used: 20, remaining: 80, resetsAt: inHours(3) } });
    render(withUsage(roomy, <BalanceEmptyCard usage={roomy} isBillingOwner={false} onSwitchToAir={() => {}} />));
    expect(screen.getByText(/MindsHub Air can still run on your free allowance\. Ask an admin of your organization to add funds\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to MindsHub Air' })).toBeInTheDocument();
    noFundingButtons();
  });

  it('tells a role that may only top up about Add funds alone on a failed auto top up', () => {
    const task = {
      id: 'conv-a', title: 'Weekly digest', status: 'idle',
      messages: [{ role: 'user', id: 'u0', content: 'Pull last week into a digest.' }],
      usageNotices: [{ kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z' }],
    };
    render(withUsage(TOP_UP_ONLY, <ChatView task={task} />));
    expect(screen.getAllByText("We couldn't charge your card. Add funds to keep going.").length).toBeGreaterThan(0);
    expect(screen.queryByText(/update your payment method/i)).toBeNull();
  });

  it('offers a role that may only top up Add funds on a failed auto top up, but not the payment method', () => {
    const task = {
      id: 'conv-a',
      title: 'Weekly digest',
      status: 'idle',
      messages: [{ role: 'user', id: 'u0', content: 'Pull last week into a digest.' }],
      usageNotices: [{ kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z' }],
    };
    render(withUsage(TOP_UP_ONLY, <ChatView task={task} />));
    expect(screen.getAllByRole('button', { name: 'Add funds' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Update payment method' })).toBeNull();
  });

  it.each([
    ['the plan-window card', () => <WindowAllowanceExhaustedCard resetAt={inHours(2)} allowanceWindow="5h" balanceUse="off" />],
    ['the model-outside-the-plan card', () => <ModelUnavailableCard code="model_not_in_tier" failedModel="opus" balanceUse="off" />],
  ])('%s with balance use off and an empty wallet offers a member no Add funds, and an owner one', (_name, card) => {
    const { unmount } = render(withUsage(MEMBER, card()));
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    unmount();
    render(withUsage(OWNER, card()));
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeInTheDocument();
  });

  it.each([
    ['the plan-window card', () => <WindowAllowanceExhaustedCard resetAt={inHours(2)} allowanceWindow="5h" balanceUse="off" />],
    ['the model-outside-the-plan card', () => <ModelUnavailableCard code="model_not_in_tier" failedModel="opus" balanceUse="off" />],
  ])('%s with balance use off asks a member to get an owner to turn it on, with no button for it', (_name, card) => {
    const { unmount } = render(withUsage(MEMBER, card()));
    expect(screen.getByText(/Ask an owner of your organization to turn on balance use and add funds\./)).toBeInTheDocument();
    expect(screen.queryByText(/turn on balance use (and add funds )?in Billing/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn on balance use' })).toBeNull();
    unmount();
    render(withUsage(OWNER, card()));
    expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeInTheDocument();
    expect(screen.queryByText(/Ask an owner/)).toBeNull();
  });

  it('tells someone asked to get an admin to add funds that they may still set up auto top up, beside its button', () => {
    const AUTO_ONLY = read({ billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: true } });
    const { unmount } = render(withUsage(AUTO_ONLY, <AllowanceExhaustedCard usage={AUTO_ONLY} />));
    expect(screen.getByText(/You can also set up auto top up\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set up auto top up' })).toBeInTheDocument();
    unmount();
    render(withUsage(MEMBER, <AllowanceExhaustedCard usage={MEMBER} />));
    expect(screen.queryByText(/You can also set up auto top up/)).toBeNull();
  });

  it('says nothing about auto top up in the mobile app, where its button is not shown', () => {
    const AUTO_ONLY = read({ billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: true } });
    host.isMobileShell = true;
    try {
      render(withUsage(AUTO_ONLY, <AllowanceExhaustedCard usage={AUTO_ONLY} />));
      expect(screen.queryByText(/auto top up/)).toBeNull();
    } finally {
      host.isMobileShell = false;
    }
  });

  it('names the weekly limit and waits for more to be available, not a reset, when a member is stopped with no time', () => {
    render(withUsage(MEMBER, <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="7d" isBillingOwner={false} />));
    expect(document.body.textContent).toMatch(/You've used your weekly limit\. Paused until more is available\. Ask an admin of your organization to add funds\./);
    expect(document.body.textContent).not.toMatch(/allowance|resets/i);
  });

  it('with balance use off and no time, asks a member to get an owner to turn it on once more is available', () => {
    render(withUsage(TOP_UP_ONLY, <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="7d" balanceUse="off" />));
    expect(screen.getByText(/^Paused until more is available\. Ask an owner of your organization to turn on balance use\.$/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/allowance|resets/i);
  });

  it.each([
    ['the plan-window card', () => <WindowAllowanceExhaustedCard resetAt={inHours(2)} allowanceWindow="5h" balanceUse="off" />],
    ['the model-outside-the-plan card', () => <ModelUnavailableCard code="model_not_in_tier" failedModel="opus" balanceUse="off" />],
  ])('%s keeps Turn on balance use when the read cannot say who the viewer is', (_name, card) => {
    render(withUsage(NO_ENTITLEMENTS, card()));
    expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeInTheDocument();
    expect(screen.queryByText(/Ask an owner/)).toBeNull();
  });

  it.each([
    ['the plan-window card', () => <WindowAllowanceExhaustedCard resetAt={inHours(2)} allowanceWindow="5h" balanceUse="off" />],
    ['the model-outside-the-plan card', () => <ModelUnavailableCard code="model_not_in_tier" failedModel="opus" balanceUse="off" />],
  ])('%s asks a role that may add funds only to get an owner to turn on balance use, beside its own Add funds', (_name, card) => {
    render(withUsage(TOP_UP_ONLY, card()));
    expect(screen.getByText(/Ask an owner of your organization to turn on balance use\.$/)).toBeInTheDocument();
    expect(screen.queryByText(/turn on balance use and add funds/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeInTheDocument();
  });

  it("asks a member to get an admin to fix a failed auto top up, with neither of the owner's buttons", () => {
    const task = {
      id: 'conv-a',
      title: 'Weekly digest',
      status: 'idle',
      messages: [{ role: 'user', id: 'u0', content: 'Pull last week into a digest.' }],
      usageNotices: [{ kind: 'auto_top_up_failed', createdAt: '2099-08-28T10:00:00Z' }],
    };
    render(withUsage(MEMBER, <ChatView task={task} />));
    expect(screen.getByText(/Ask an admin of your organization to add funds or update the payment method/)).toBeInTheDocument();
    noFundingButtons();
  });
});
