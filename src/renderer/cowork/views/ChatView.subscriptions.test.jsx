// ENG-4186: the stopped-task cards for Free, Plus and Pro plans. With no plan
// on the usage read (the gate off, an older server) every card reads exactly
// as before; a plan adds the upgrade, and only where it can be bought.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { account, mobile } = vi.hoisted(() => ({
  account: { current: { orgIsPersonal: true, orgId: 'org-1', sub: 'user-1' } },
  mobile: { current: false },
}));

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    get isMobileShell() { return mobile.current; },
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled', buildKind: null })),
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => account.current }));
vi.mock('../lib/analytics', async (orig) => ({
  ...(await orig()),
  trackUpgradeClicked: vi.fn(),
  trackBillingOpened: vi.fn(),
}));

import ChatView, {
  BalanceEmptyCard, BudgetExceededCard, ModelUnavailableCard, WindowAllowanceExhaustedCard,
} from './ChatView';
import { HubUsageContext } from '../lib/hubUsageContext';
import { host } from '../../platform/host';
import { trackUpgradeClicked, trackBillingOpened } from '../lib/analytics';
import { formatResetTime } from '../lib/usageWarnings';
import { failedEventMeta } from '../lib/conversationHistory';

const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

const usageWith = (plan, over = {}) => ({
  reachable: true,
  isBillingOwner: true,
  freeTokens: { limit: 100, used: 100, remaining: 0, resetsAt: inHours(3) },
  balance: { usd: 0, canConsume: false, hasToppedUp: false, alert: 'depleted' },
  autoTopUp: { enabled: false, thresholdUsd: null, rechargeToUsd: null, status: 'ok' },
  plan,
  ...over,
});
const FREE = { tier: 'free', status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: [] };
const PLUS = {
  tier: 'plus',
  status: 'active',
  renewsAt: '2026-12-19T00:00:00Z',
  cancelAtPeriodEnd: false,
  windows: [
    { window: '5h', percentUsed: 100, resetsAt: inHours(2) },
    { window: '7d', percentUsed: 40, resetsAt: inHours(48) },
  ],
};
const PRO = { ...PLUS, tier: 'pro' };

const withUsage = (usage, ui) => (
  <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud', refresh: () => {} }}>
    {ui}
  </HubUsageContext.Provider>
);
const taskWith = (messages) => ({ id: 'conv-a', title: 'Alpha', status: 'active', messages });
const failedTurn = (code, extra = {}) => [
  { role: 'user', content: 'draw me a chart' },
  { role: 'error', content: 'server text', code, ...extra },
];
const card = (title) => within((screen.getByText(title).closest('.composer-lip, .chat-card-shell') ?? screen.getByText(title).closest('p')));

beforeEach(() => {
  account.current = { orgIsPersonal: true, orgId: 'org-1', sub: 'user-1' };
  mobile.current = false;
  vi.mocked(host.openExternal).mockClear();
  vi.mocked(trackUpgradeClicked).mockClear();
  vi.mocked(trackBillingOpened).mockClear();
});

describe('AllowanceExhaustedCard: Get Plus for a Free plan', () => {
  it('leads with Get Plus, opening the plan confirm for this organization', async () => {
    render(withUsage(usageWith(FREE), <ChatView task={taskWith(failedTurn('included_allowance_exhausted'))} />));
    const stop = card('Task stopped');
    const getPlus = stop.getByRole('button', { name: 'Get Plus' });
    await userEvent.click(getPlus);
    const url = new URL(vi.mocked(host.openExternal).mock.calls.at(-1)[0]);
    expect(url.pathname).toBe('/settings/organization/billing');
    expect(url.searchParams.get('upgrade')).toBe('plus');
    expect(url.searchParams.get('organization')).toBe('org-1');
    expect(url.searchParams.get('subject')).toBe('user-1');
    expect(trackUpgradeClicked).toHaveBeenCalledWith('allowance_card', 'plus', 'free');
    expect(stop.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it.each([
    ['no plan on the read', usageWith(null), true],
    ['a team organization', usageWith(FREE), false],
  ])('offers no Get Plus with %s', (_label, usage, personal) => {
    account.current = { ...account.current, orgIsPersonal: personal };
    render(withUsage(usage, <ChatView task={taskWith(failedTurn('included_allowance_exhausted'))} />));
    const stop = card('Task stopped');
    expect(stop.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(stop.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it('offers nothing to buy inside the mobile app', () => {
    mobile.current = true;
    render(withUsage(usageWith(FREE), <ChatView task={taskWith(failedTurn('included_allowance_exhausted'))} />));
    expect(screen.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });
});

describe('BalanceEmptyCard: the plan for a Free organization with a saved card', () => {
  // A saved card turns the spent allowance into a 402 instead of the 429.
  const CARD_ON_FILE = { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' };
  const saved = (plan, over = {}) => usageWith(plan, { balance: CARD_ON_FILE, ...over });

  it('leads with Get Plus on the stop, says a plan is an option, and records the card as its start', async () => {
    render(withUsage(saved(FREE), <ChatView task={taskWith(failedTurn('token_limit'))} />));
    const stop = card('Task stopped');
    expect(stop.getByText(/Or get Plus for a larger allowance instead of paying as you go\./)).toBeInTheDocument();
    // The plan is the primary way on; Add funds stays beside it.
    expect(stop.getByRole('button', { name: 'Get Plus' }).className).toMatch(/text-accent-2/);
    expect(stop.getByRole('button', { name: 'Add funds' }).className).not.toMatch(/text-accent-2/);
    await userEvent.click(stop.getByRole('button', { name: 'Get Plus' }));
    const url = new URL(vi.mocked(host.openExternal).mock.calls.at(-1)[0]);
    expect(url.searchParams.get('upgrade')).toBe('plus');
    expect(url.searchParams.get('start_surface')).toBe('cowork_balance_card');
    expect(trackUpgradeClicked).toHaveBeenCalledWith('balance_card', 'plus', 'free');
  });

  it('offers Pro for a model only Pro covers', async () => {
    const usage = saved(FREE);
    render(withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="pro" isBillingOwner />));
    expect(screen.getByText(/Or get Pro, which includes this model/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(trackUpgradeClicked).toHaveBeenCalledWith('balance_card', 'pro', 'free');
  });

  it.each([
    ['no plan on the read', saved(null), true],
    ['a team organization', saved(FREE), false],
    ['a wallet that can pay again', saved(FREE, { balance: { usd: 20, canConsume: true, hasToppedUp: true, alert: '' } }), true],
  ])('offers no plan with %s', (_label, usage, personal) => {
    account.current = { ...account.current, orgIsPersonal: personal };
    render(withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="plus" isBillingOwner />));
    expect(screen.queryByRole('button', { name: /Get Plus|Upgrade to Pro/ })).toBeNull();
    expect(screen.queryByText(/Or get/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it('offers no Plus on Plus, and nothing to buy inside the mobile app', () => {
    const plus = saved(PLUS);
    const { unmount } = render(withUsage(plus, <BalanceEmptyCard usage={plus} coveredByTier="plus" isBillingOwner />));
    expect(screen.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    unmount();
    mobile.current = true;
    const free = saved(FREE);
    render(withUsage(free, <BalanceEmptyCard usage={free} coveredByTier="plus" isBillingOwner />));
    expect(screen.queryByRole('button', { name: /Get Plus|Add funds/ })).toBeNull();
  });
});

describe('a member who cannot pay for the organization', () => {
  it('is offered no plan and no Add funds on the drained-wallet card, and is asked to get an admin to add funds', () => {
    const usage = usageWith(FREE, {
      isBillingOwner: false,
      walletCanConsume: false,
      balance: { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' },
    });
    render(withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="plus" isBillingOwner={false} />));
    expect(screen.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(screen.queryByText(/Or get Plus/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    expect(screen.getByText(/Ask an admin of your organization to add funds\./)).toBeInTheDocument();
  });
});

describe('a stop the person subscribed from', () => {
  const CARD_ON_FILE = { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' };

  it('says the plan is on and offers to send the task again, once Free turns into Plus on screen', async () => {
    const onTryAgain = vi.fn();
    const free = usageWith(FREE, { balance: CARD_ON_FILE });
    const ui = (usage) => withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="plus" onTryAgain={onTryAgain} isBillingOwner />);
    const { rerender } = render(ui(free));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
    rerender(ui(usageWith(PLUS, { balance: CARD_ON_FILE })));
    expect(screen.getByText("You're on Plus now. Send the task again to keep going.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });

  it('keeps the ways to pay when the plan bought does not cover the model', () => {
    const ui = (usage) => withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="pro" onTryAgain={() => {}} isBillingOwner />);
    const { rerender } = render(ui(usageWith(FREE, { balance: CARD_ON_FILE })));
    rerender(ui(usageWith(PLUS, { balance: CARD_ON_FILE })));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it('says nothing about the plan inside the mobile app', () => {
    mobile.current = true;
    const ui = (usage) => withUsage(usage, <BalanceEmptyCard usage={usage} coveredByTier="plus" onTryAgain={() => {}} isBillingOwner />);
    const { rerender } = render(ui(usageWith(FREE, { balance: CARD_ON_FILE })));
    rerender(ui(usageWith(PLUS, { balance: CARD_ON_FILE })));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
  });

  it('says nothing new on a card first painted on a paid plan', () => {
    const plus = usageWith(PLUS, { balance: CARD_ON_FILE });
    render(withUsage(plus, <BalanceEmptyCard usage={plus} coveredByTier="plus" onTryAgain={() => {}} isBillingOwner />));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('turns the spent-allowance card into Try again after subscribing from it', async () => {
    const onSend = vi.fn();
    const ui = (usage) => withUsage(usage, <ChatView task={taskWith(failedTurn('included_allowance_exhausted'))} onSend={onSend} />);
    const { rerender } = render(ui(usageWith(FREE)));
    expect(card('Task stopped').getByRole('button', { name: 'Get Plus' })).toBeEnabled();
    rerender(ui(usageWith(PLUS)));
    const stop = card('Task stopped');
    expect(stop.getByText("You're on Plus now. Send the task again to keep going.")).toBeInTheDocument();
    expect(stop.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(stop.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });
});

describe('a plan bought with more than one stop in the task', () => {
  it('turns only the latest stop into Try again, so an older one never resends an old message', () => {
    const messages = [
      { role: 'user', content: 'old question from last week' },
      { role: 'error', content: 'server text', code: 'included_allowance_exhausted' },
      { role: 'user', content: 'a newer question' },
      { role: 'assistant', content: 'an answer' },
      { role: 'user', content: 'draw me a chart' },
      { role: 'error', content: 'server text', code: 'included_allowance_exhausted' },
    ];
    const ui = (usage) => withUsage(usage, <ChatView task={taskWith(messages)} onSend={vi.fn()} />);
    const { rerender } = render(ui(usageWith(FREE)));
    rerender(ui(usageWith(PLUS)));
    expect(screen.getAllByText("You're on Plus now. Send the task again to keep going.")).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('holds Try again back while a turn is still running', () => {
    const messages = [...failedTurn('included_allowance_exhausted'), { role: '_streaming', content: '' }];
    const ui = (usage) => withUsage(usage, <ChatView task={taskWith(messages)} onSend={vi.fn()} />);
    const { rerender } = render(ui(usageWith(FREE)));
    rerender(ui(usageWith(PLUS)));
    expect(screen.getByText("You're on Plus now. Send the task again to keep going.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('the drained-wallet card (402) after a plan is bought in the task', () => {
  const CARD_ON_FILE = { usd: 0, canConsume: false, hasToppedUp: true, alert: 'depleted' };
  const free = usageWith(FREE, { balance: CARD_ON_FILE });
  const plus = usageWith(PLUS, { balance: CARD_ON_FILE });

  it('turns only the latest stop into Try again', () => {
    const messages = [
      { role: 'user', content: 'old question from last week' },
      { role: 'error', content: 'server text', code: 'token_limit' },
      { role: 'user', content: 'draw me a chart' },
      { role: 'error', content: 'server text', code: 'token_limit' },
    ];
    const ui = (usage) => withUsage(usage, <ChatView task={taskWith(messages)} onSend={vi.fn()} />);
    const { rerender } = render(ui(free));
    rerender(ui(plus));
    expect(screen.getAllByText("You're on Plus now. Send the task again to keep going.")).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('holds Try again back while the server still runs the task', () => {
    const ui = (usage) => withUsage(usage, (
      <ChatView task={taskWith(failedTurn('token_limit'))} onSend={vi.fn()} inFlightSet={new Set(['conv-a'])} />
    ));
    const { rerender } = render(ui(free));
    rerender(ui(plus));
    expect(screen.getByText("You're on Plus now. Send the task again to keep going.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers no plan, and no plan-bought swap, on an own-key provider out of quota', () => {
    const ui = (usage) => (
      <HubUsageContext.Provider value={{ usage, providerType: 'openai', refresh: () => {} }}>
        <BalanceEmptyCard usage={usage} coveredByTier="plus" onTryAgain={() => {}} isBillingOwner />
      </HubUsageContext.Provider>
    );
    const { rerender } = render(ui(free));
    expect(screen.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(screen.queryByText(/Or get Plus/)).toBeNull();
    rerender(ui(plus));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
  });
});

describe('the spent-allowance card (429) inside the mobile app', () => {
  it('stays as it was when the plan turns from Free into Plus', () => {
    mobile.current = true;
    const ui = (usage) => withUsage(usage, <ChatView task={taskWith(failedTurn('included_allowance_exhausted'))} onSend={vi.fn()} />);
    const { rerender } = render(ui(usageWith(FREE)));
    rerender(ui(usageWith(PLUS)));
    expect(screen.queryByText(/You're on Plus now/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('window_allowance_exhausted card', () => {
  it('says the task is paused until the window frees up, with funds and Pro on Plus', async () => {
    const resetAt = inHours(2);
    render(withUsage(usageWith(PLUS), (
      <ChatView task={taskWith(failedTurn('window_allowance_exhausted', { resetAt, allowanceWindow: '5h' }))} />
    )));
    const stop = card('Plan limit used up');
    expect(stop.getByText(new RegExp(`session limit and your balance is empty\\. Paused until ${formatResetTime(resetAt)}\\.`)))
      .toBeInTheDocument();
    expect(screen.queryByText(/\$/)).toBeNull();
    await userEvent.click(stop.getByRole('button', { name: 'Add funds' }));
    expect(trackBillingOpened).toHaveBeenCalledWith('window_allowance_exhausted');
    await userEvent.click(stop.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(new URL(vi.mocked(host.openExternal).mock.calls.at(-1)[0]).searchParams.get('upgrade')).toBe('pro');
    expect(trackUpgradeClicked).toHaveBeenCalledWith('window_card', 'pro', 'plus');
  });

  it('names the weekly window and offers no upgrade on Pro', () => {
    render(withUsage(usageWith(PRO), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="7d" isBillingOwner />
    )));
    expect(screen.getByText(/weekly limit and your balance is empty\. Paused until more is available\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it('inside the mobile app, names the session limit and when it is paused until', () => {
    mobile.current = true;
    const resetAt = new Date(Date.now() + 3600 * 1000).toISOString();
    render(withUsage(usageWith(PLUS), (
      <WindowAllowanceExhaustedCard resetAt={resetAt} allowanceWindow="5h" isBillingOwner />
    )));
    expect(screen.getByText(`You've used your session limit. Paused until ${formatResetTime(resetAt)}.`)).toBeInTheDocument();
  });

  it('inside the mobile app, reads as a usage stop with nothing to buy', () => {
    mobile.current = true;
    render(withUsage(usageWith(PLUS), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="5h" isBillingOwner />
    )));
    expect(screen.queryByText('Billing')).toBeNull();
    expect(screen.getByText("You've used your session limit. Paused until more is available.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/balance|wallet|funds|API rates|\$/i);
    expect(screen.queryByRole('button', { name: /Add funds|Upgrade/ })).toBeNull();
  });

  it('carries the window through a reloaded failure', () => {
    // The hydrate path reads the wire's snake_case, as it does reset_at.
    const meta = failedEventMeta([
      { type: 'response.failed', code: 'window_allowance_exhausted', error: 'x', reset_at: inHours(1), window: '7d' },
    ]);
    const error = { role: 'error', content: meta.message, ...meta };
    expect(error).toMatchObject({ code: 'window_allowance_exhausted', allowanceWindow: '7d', requiredTier: null });
    render(withUsage(usageWith(PLUS), <ChatView task={taskWith([{ role: 'user', content: 'q' }, error])} />));
    expect(screen.getByText(/weekly limit/)).toBeInTheDocument();
  });
});

describe('ModelUnavailableCard: model_not_in_tier', () => {
  it('names the tier that covers the model, with Upgrade first and Add funds', async () => {
    render(withUsage(usageWith(PLUS), (
      <ModelUnavailableCard code="model_not_in_tier" failedModel="claude-opus-5-5" requiredTier="pro" isBillingOwner />
    )));
    expect(screen.getByText(/isn't in your plan/)).toBeInTheDocument();
    expect(screen.getByText(/is included with Pro\. Upgrade, or add funds to use it at API rates\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    expect(trackUpgradeClicked).toHaveBeenCalledWith('model_card', 'pro', 'plus');
    await userEvent.click(screen.getByRole('button', { name: 'Add funds' }));
    expect(trackBillingOpened).toHaveBeenCalledWith('model_not_in_tier');
  });

  it('still offers funds, and no upgrade, where none can be bought', () => {
    account.current = { ...account.current, orgIsPersonal: false };
    render(withUsage(usageWith(FREE), (
      <ModelUnavailableCard code="model_not_in_tier" failedModel="glm-5.3" requiredTier="plus" />
    )));
    expect(screen.queryByRole('button', { name: 'Get Plus' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
  });

  it('inside the mobile app, says only that the model is unavailable, with nothing to buy', () => {
    mobile.current = true;
    render(withUsage(usageWith(PLUS), (
      <ModelUnavailableCard code="model_not_in_tier" failedModel="claude-opus-5-5" requiredTier="pro" isBillingOwner />
    )));
    expect(screen.getByText(/isn't available right now/)).toBeInTheDocument();
    expect(screen.getByText('Ask your operator to check the configured model and its access.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/in your plan|included with|balance|wallet|funds|API rates|\$/i);
    expect(screen.queryByRole('button', { name: /Add funds|Upgrade|Get Plus/ })).toBeNull();
  });

  it('is dispatched from the turn, the Air switch folded under More actions', () => {
    render(withUsage(usageWith(FREE), (
      <ChatView
        task={taskWith(failedTurn('model_not_in_tier', { failedModel: 'glm-5.3', requiredTier: 'plus' }))}
        onSwitchToAirAndResend={() => {}}
      />
    )));
    expect(screen.getByText(/is included with Plus/)).toBeInTheDocument();
    // The composer bar offers it as well, so look in the card.
    const stop = card(screen.getByText(/isn't in your plan/).textContent);
    expect(stop.getByRole('button', { name: 'Get Plus' })).toBeEnabled();
    // A third action goes in the card's overflow menu.
    expect(card(screen.getByText(/isn't in your plan/).textContent).getByRole('button', { name: 'More actions' })).toBeEnabled();
  });
});

describe('stopped-task cards on Plus or Pro', () => {
  /* On a paid plan, auth's /me serves the plan's own windows in the flat
     allowance fields that cowork-server relays as freeTokens. That figure is
     no free allowance, so each card renders exactly as it does for a read
     with no allowance figure at all. Render against render, so the check
     holds whatever the copy says. PLUS and PRO have the 5-hour window used
     up, so Air, which runs on the plan's windows there, has no room either. */
  const SPENT = { limit: 100, used: 100, remaining: 0, resetsAt: inHours(2) };
  const ROOM = { limit: 100, used: 20, remaining: 80, resetsAt: inHours(2) };
  const textOf = (ui) => {
    const { container, unmount } = render(ui);
    const text = container.textContent;
    unmount();
    return text;
  };
  const balanceCard = (usage) => textOf(withUsage(usage, (
    <BalanceEmptyCard usage={usage} onSwitchToAir={() => {}} isBillingOwner />
  )));
  const budgetCard = (usage) => textOf(withUsage(usage, (
    <BudgetExceededCard usage={usage} onSwitchToAir={() => {}} />
  )));

  it.each([
    ['on desktop', false],
    ['inside the mobile app', true],
  ])('the drained-wallet card reads a Plus or Pro figure as no figure, %s', (_label, isMobile) => {
    mobile.current = isMobile;
    for (const plan of [PLUS, PRO]) {
      const noFigure = balanceCard(usageWith(plan, { freeTokens: null }));
      // usageWith's own figure is spent at 0, with an empty wallet.
      expect(balanceCard(usageWith(plan))).toBe(noFigure);
      expect(balanceCard(usageWith(plan, { freeTokens: ROOM }))).toBe(noFigure);
    }
    // On a Free plan the figure is the free allowance, and the card speaks from it.
    const freeNoFigure = balanceCard(usageWith(FREE, { freeTokens: null }));
    expect(balanceCard(usageWith(FREE, { freeTokens: SPENT }))).not.toBe(freeNoFigure);
    expect(balanceCard(usageWith(FREE, { freeTokens: ROOM }))).not.toBe(freeNoFigure);
  });

  it.each([
    ['on desktop', false],
    ['inside the mobile app', true],
  ])('the budget card reads a Plus or Pro figure with room as no figure, %s', (_label, isMobile) => {
    mobile.current = isMobile;
    for (const plan of [PLUS, PRO]) {
      expect(budgetCard(usageWith(plan, { freeTokens: ROOM }))).toBe(budgetCard(usageWith(plan, { freeTokens: null })));
    }
    expect(budgetCard(usageWith(FREE, { freeTokens: ROOM }))).not.toBe(budgetCard(usageWith(FREE, { freeTokens: null })));
  });

  /* With no window used up, Air runs on the plan's windows, so both cards
     offer the switch, and the drained-wallet card names the plan's allowance
     rather than a free one. The spent allowance figure must not hide it. */
  const open = (plan) => ({
    ...plan,
    windows: [
      { window: '5h', percentUsed: 60, resetsAt: inHours(2) },
      { window: '7d', percentUsed: 40, resetsAt: inHours(48) },
    ],
  });

  it('the drained-wallet card offers Air on the plan while no window is used up', async () => {
    for (const plan of [PLUS, PRO]) {
      const onSwitchToAir = vi.fn();
      const usage = usageWith(open(plan), { freeTokens: SPENT });
      const { unmount } = render(withUsage(usage, (
        <BalanceEmptyCard usage={usage} onSwitchToAir={onSwitchToAir} isBillingOwner />
      )));
      expect(screen.getByText("Your balance is empty, so this model can't run. Your plan's allowance still covers MindsHub Air."))
        .toBeInTheDocument();
      expect(screen.queryByText(/free allowance/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: 'Switch to MindsHub Air' }));
      expect(onSwitchToAir).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('the budget card offers Air on the plan while no window is used up', async () => {
    for (const plan of [PLUS, PRO]) {
      const onSwitchToAir = vi.fn();
      const usage = usageWith(open(plan), { freeTokens: SPENT });
      const { unmount } = render(withUsage(usage, (
        <BudgetExceededCard usage={usage} onSwitchToAir={onSwitchToAir} />
      )));
      expect(screen.getByText(/MindsHub Air still works while your plan's allowance lasts\./)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Switch to MindsHub Air' }));
      expect(onSwitchToAir).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('both cards offer Air on the plan inside the mobile app too', () => {
    mobile.current = true;
    for (const plan of [PLUS, PRO]) {
      const usage = usageWith(open(plan), { freeTokens: SPENT });
      const { unmount } = render(withUsage(usage, (
        <>
          <BalanceEmptyCard usage={usage} onSwitchToAir={() => {}} isBillingOwner />
          <BudgetExceededCard usage={usage} onSwitchToAir={() => {}} />
        </>
      )));
      expect(screen.getAllByRole('button', { name: 'Switch to MindsHub Air' })).toHaveLength(2);
      unmount();
    }
  });
});

describe('plan stops with balance use beyond the plan off (ENG-4707)', () => {
  const FUNDED = { balance: { usd: 40, canConsume: true, hasToppedUp: true, alert: null } };
  const expectBalanceUseOpened = () => {
    expect(trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
    const url = new URL(vi.mocked(host.openExternal).mock.calls.at(-1)[0]);
    expect(url.pathname).toBe('/settings/organization/billing');
    expect(url.searchParams.get('highlight')).toBe('balance-use');
    expect(url.searchParams.get('organization')).toBe('org-1');
  };

  it('points a spent window at the Billing setting, not at funds', async () => {
    const resetAt = inHours(2);
    render(withUsage(usageWith(PRO, { balance: { usd: 40, canConsume: true, hasToppedUp: true, alert: null } }), (
      <ChatView task={taskWith(failedTurn('window_allowance_exhausted', { resetAt, allowanceWindow: '5h', balanceUse: 'off' }))} />
    )));
    const stop = card("You've used your session limit");
    expect(stop.getByText(`Paused until ${formatResetTime(resetAt)}. To keep going now, turn on balance use in Billing to pay at API rates.`))
      .toBeInTheDocument();
    expect(stop.queryByRole('button', { name: 'Add funds' })).toBeNull();
    await userEvent.click(stop.getByRole('button', { name: 'Turn on balance use' }));
    expectBalanceUseOpened();
  });

  it('says paused until more is available when the stop carries no time', () => {
    render(withUsage(usageWith(PRO, FUNDED), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="7d" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText("You've used your weekly limit")).toBeInTheDocument();
    expect(screen.getByText(/^Paused until more is available\. To keep going now, turn on balance use in Billing/)).toBeInTheDocument();
  });

  it('keeps the empty-balance card when the flag is absent', () => {
    render(withUsage(usageWith(PRO), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="5h" isBillingOwner />
    )));
    expect(screen.getByText('Plan limit used up')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add funds' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Turn on balance use' })).toBeNull();
  });

  it('inside the mobile app, reads as before with nothing to turn on', () => {
    mobile.current = true;
    render(withUsage(usageWith(PLUS), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="5h" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText("You've used your session limit. Paused until more is available.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/balance|Billing|API rates/i);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('makes balance use the filled action and the upgrade the quiet one on a model outside the plan', async () => {
    render(withUsage(usageWith(PLUS, FUNDED), (
      <ModelUnavailableCard code="model_not_in_tier" failedModel="claude-opus-5-5" requiredTier="pro" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText(/isn't in your plan/)).toBeInTheDocument();
    expect(screen.getByText(/is included with Pro\. Upgrade, or turn on balance use in Billing to use it at API rates\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
    // The action bar puts the quiet secondary left of the filled primary.
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Upgrade to Pro', 'Turn on balance use']);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on balance use' }));
    expectBalanceUseOpened();
  });

  it('with an empty wallet, asks for funds too and keeps Add funds', async () => {
    render(withUsage(usageWith(PRO), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="5h" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText('Paused until more is available. To keep going now, turn on balance use and add funds in Billing to pay at API rates.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Add funds' }));
    expect(trackBillingOpened).toHaveBeenCalledWith('window_allowance_exhausted');
  });

  it.each([
    ['auto top-up at $0', { balance: { usd: 0, canConsume: true, hasToppedUp: true, alert: null }, autoTopUp: { enabled: true, thresholdUsd: 5, rechargeToUsd: 20, status: 'ok' } }],
    ['walletCanConsume at $0', { walletCanConsume: true }],
  ])('a wallet that can still pay (%s) asks for the setting only', (_, over) => {
    render(withUsage(usageWith(PRO, over), (
      <WindowAllowanceExhaustedCard resetAt={null} allowanceWindow="5h" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText('Paused until more is available. To keep going now, turn on balance use in Billing to pay at API rates.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('with an empty wallet, a model outside the plan offers upgrade, balance use and funds', () => {
    render(withUsage(usageWith(PLUS), (
      <ModelUnavailableCard code="model_not_in_tier" failedModel="claude-opus-5-5" requiredTier="pro" balanceUse="off" isBillingOwner />
    )));
    expect(screen.getByText(/Upgrade, or turn on balance use and add funds in Billing to use it at API rates\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Turn on balance use' })).toBeEnabled();
  });

  it('is dispatched from a turn that carries the flag', () => {
    render(withUsage(usageWith(PLUS), (
      <ChatView task={taskWith(failedTurn('model_not_in_tier', { failedModel: 'glm-5.3', requiredTier: 'pro', balanceUse: 'off' }))} />
    )));
    const stop = card(screen.getByText(/isn't in your plan/).textContent);
    expect(stop.getByRole('button', { name: 'Turn on balance use' })).toBeEnabled();
  });
});
