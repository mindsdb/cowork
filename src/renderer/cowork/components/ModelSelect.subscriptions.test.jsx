// ENG-4186: rows outside the plan offer Upgrade beside Add credits, and on a
// paid plan an open row names the plan that covers it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostSpies = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, openExternal: hostSpies.openExternal } };
});
const analyticsSpies = vi.hoisted(() => ({ trackBillingOpened: vi.fn(), trackUpgradeClicked: vi.fn() }));
vi.mock('../lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), ...analyticsSpies }));
const account = vi.hoisted(() => ({ current: { orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' } }));
vi.mock('../hooks/useAccountUser', () => ({ useAccountUser: () => account.current }));

import { ModelSelect } from './ModelSelect';
import { HubUsageContext } from '../lib/hubUsageContext';
import { buildModelPickerOptions } from '../lib/modelPickerOptions';
import { formatResetTime } from '../lib/usageWarnings';

const MODELS = [
  { id: 'mindshub_air', name: 'MindsHub Air' },
  { id: 'glm-5.3', name: 'GLM 5.3' },
  { id: 'opus', name: 'Claude Opus 5.5' },
];
const META = {
  modelEnabled: { mindshub_air: true, 'glm-5.3': true, opus: false },
  modelDisabledReasons: { opus: 'model_not_in_tier' },
  modelCoveredByTier: { mindshub_air: 'free', 'glm-5.3': 'plus', opus: 'pro' },
};
const plan = (tier) => ({ tier, status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: [] });

const open = async (planValue, balance = undefined) => {
  const usage = { reachable: true, isBillingOwner: true, plan: planValue, balance };
  render(
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
      <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, META)} />
    </HubUsageContext.Provider>,
  );
  await userEvent.click(screen.getByRole('combobox'));
  return screen.findByRole('option', { name: /Claude Opus 5\.5/ });
};

beforeEach(() => {
  account.current = { orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' };
  hostSpies.openExternal.mockClear();
  analyticsSpies.trackUpgradeClicked.mockClear();
});

describe('ModelSelect on a plan', () => {
  it('a row outside the plan says which tier covers it, with Upgrade and Add credits', async () => {
    const row = await open(plan('plus'));
    expect(within(row).getByText('Needs Pro')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Upgrade' }));
    expect(new URL(hostSpies.openExternal.mock.calls.at(-1)[0]).searchParams.get('upgrade')).toBe('pro');
    expect(analyticsSpies.trackUpgradeClicked).toHaveBeenCalledWith('model_picker', 'pro', 'plus');
  });

  it('with balance use off, offers the setting instead of credits beside Upgrade (ENG-4707)', async () => {
    const row = await open({ ...plan('plus'), useBalanceBeyondPlan: false });
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
    const upgrade = within(row).getByRole('button', { name: 'Upgrade' });
    const useBalance = within(row).getByRole('button', { name: 'Use balance' });
    // The setting leads as the strong pill; Upgrade follows, quiet.
    expect(useBalance.compareDocumentPosition(upgrade) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(useBalance).getByText('Use balance')).toHaveClass('font-semibold');
    expect(within(upgrade).getByText('Upgrade')).not.toHaveClass('font-semibold');
    await userEvent.click(useBalance);
    expect(new URL(hostSpies.openExternal.mock.calls.at(-1)[0]).searchParams.get('highlight')).toBe('balance-use');
    expect(analyticsSpies.trackBillingOpened).toHaveBeenCalledWith('balance_use_off');
  });

  it('with balance use off and an empty wallet, the row outside the plan still offers Use balance', async () => {
    const row = await open({ ...plan('plus'), useBalanceBeyondPlan: false }, { usd: 0, canConsume: false, alert: 'depleted' });
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Use balance' })).toBeInTheDocument();
  });

  it('on Plus, an open covered row names its plan; a free-tier row stays bare', async () => {
    await open(plan('plus'));
    expect(within(screen.getByRole('option', { name: /GLM 5\.3/ })).getByText('Plus')).toBeInTheDocument();
    expect(within(screen.getByRole('option', { name: /MindsHub Air/ })).queryByText(/Plus|Pro|Free/)).toBeNull();
  });

  it('on Free, shows no plan tags; with no plan, no Upgrade either', async () => {
    const row = await open(null);
    expect(within(row).queryByRole('button', { name: 'Upgrade' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
    expect(within(screen.getByRole('option', { name: /GLM 5\.3/ })).queryByText('Plus')).toBeNull();
  });
});

describe('ModelSelect: a row a spent plan window closes (ENG-4707)', () => {
  const WINDOW_META = {
    modelEnabled: { mindshub_air: true, 'glm-5.3': false, opus: true },
    modelDisabledReasons: { 'glm-5.3': 'window_allowance_exhausted' },
    modelCoveredByTier: { mindshub_air: 'free', 'glm-5.3': 'plus', opus: 'pro' },
  };
  const resetsAt = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
  const openGlm = async (useBalanceBeyondPlan, balance = undefined) => {
    const planValue = { ...plan('plus'), windows: [{ window: '5h', percentUsed: 100, resetsAt }], useBalanceBeyondPlan };
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: true, plan: planValue, balance }, providerType: 'minds-cloud' }}>
        <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, WINDOW_META)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    return screen.findByRole('option', { name: /GLM 5\.3/ });
  };

  it('shows a member the paused window as it is, not Needs credits, since funds alone would not run it', async () => {
    const planValue = { ...plan('plus'), windows: [{ window: '5h', percentUsed: 100, resetsAt }], useBalanceBeyondPlan: false };
    render(
      <HubUsageContext.Provider value={{ usage: { reachable: true, isBillingOwner: false, walletCanConsume: false, plan: planValue }, providerType: 'minds-cloud' }}>
        <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, WINDOW_META)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    const row = await screen.findByRole('option', { name: /GLM 5\.3/ });
    expect(within(row).getByText(`Paused until ${formatResetTime(resetsAt)}`)).toBeInTheDocument();
    expect(within(row).queryByText('Needs credits')).toBeNull();
  });

  it('with balance use off, reads as paused until the window frees up and offers the setting', async () => {
    const row = await openGlm(false);
    expect(within(row).getByText(`Paused until ${formatResetTime(resetsAt)}`)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: 'Use balance' }));
    expect(new URL(hostSpies.openExternal.mock.calls.at(-1)[0]).searchParams.get('highlight')).toBe('balance-use');
  });

  it('with balance use off and an empty wallet, still offers Use balance, never Add credits', async () => {
    const row = await openGlm(false, { usd: 0, canConsume: false, alert: 'depleted' });
    expect(within(row).getByText(`Paused until ${formatResetTime(resetsAt)}`)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Add credits' })).toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: 'Use balance' }));
    expect(new URL(hostSpies.openExternal.mock.calls.at(-1)[0]).searchParams.get('highlight')).toBe('balance-use');
  });

  it.each([[null], [true]])('with the setting %s, keeps Needs credits and Add credits', async (on) => {
    const row = await openGlm(on);
    expect(within(row).getByText('Needs credits')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
  });
});

describe('ModelSelect for a member who cannot add funds', () => {
  it('reads Needs credits on a row outside the plan too, with no button, and says on hover to ask an admin', async () => {
    const usage = { reachable: true, isBillingOwner: false, walletCanConsume: false, plan: plan('plus') };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, META)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    const opus = await screen.findByRole('option', { name: /Claude Opus 5\.5/ });
    expect(within(opus).getByText('Needs credits')).toBeInTheDocument();
    expect(within(opus).queryByText(/Needs Pro/)).toBeNull();
    expect(within(opus).queryByRole('button')).toBeNull();
    expect(opus).toHaveAttribute('title', 'Ask an admin of your organization to add funds.');
  });
});

describe('ModelSelect with balance use off, for someone who cannot change the plan', () => {
  const open = async (usage, name) => {
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, META)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    return screen.findByRole('option', { name });
  };
  const offPlan = { ...plan('plus'), useBalanceBeyondPlan: false };

  it('reads a row outside the plan as not in the plan, not Needs credits, and says on hover to ask an owner', async () => {
    const balance = { usd: 12, canConsume: true, alert: null };
    const opus = await open({ reachable: true, isBillingOwner: false, walletCanConsume: true, plan: offPlan, balance }, /Claude Opus 5\.5/);
    expect(within(opus).getByText('Not in your plan')).toBeInTheDocument();
    expect(within(opus).queryByText('Needs credits')).toBeNull();
    expect(within(opus).queryByRole('button')).toBeNull();
    expect(opus).toHaveAttribute('title', 'Ask an owner of your organization to turn on balance use.');
  });

  it('with an empty balance, asks the owner for funds as well', async () => {
    const balance = { usd: 0, canConsume: false, alert: 'depleted' };
    const opus = await open({ reachable: true, isBillingOwner: false, walletCanConsume: false, plan: offPlan, balance }, /Claude Opus 5\.5/);
    expect(opus).toHaveAttribute('title', 'Ask an owner of your organization to turn on balance use and add funds.');
  });

  it('asks a role that may add funds itself only for the setting', async () => {
    const balance = { usd: 0, canConsume: false, alert: 'depleted' };
    const opus = await open({ reachable: true, isBillingOwner: false, walletCanConsume: false, billingAccess: { topUp: true, managePaymentMethods: false, manageAutoTopUp: false }, plan: offPlan, balance }, /Claude Opus 5\.5/);
    expect(opus).toHaveAttribute('title', 'Ask an owner of your organization to turn on balance use.');
  });

  it('keeps the owner\'s Use balance on the same row', async () => {
    const opus = await open({ reachable: true, isBillingOwner: true, plan: offPlan }, /Claude Opus 5\.5/);
    expect(within(opus).getByRole('button', { name: 'Use balance' })).toBeInTheDocument();
  });
});

describe('ModelSelect on Free: a row the wallet locks names the plan that includes it', () => {
  // A Free org with an empty wallet: auth locks priced models with no reason,
  // never model_not_in_tier.
  const FREE_META = {
    modelEnabled: { mindshub_air: true, 'glm-5.3': false, opus: false },
    modelDisabledReasons: {},
    modelCoveredByTier: { mindshub_air: 'free', 'glm-5.3': 'plus', opus: 'pro' },
  };
  const openFree = async (planValue = plan('free'), { isBillingOwner = true } = {}) => {
    const usage = { reachable: true, isBillingOwner, plan: planValue, ...(isBillingOwner ? {} : { walletCanConsume: false }) };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <ModelSelect value="mindshub_air" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, FREE_META)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    return {
      glm: await screen.findByRole('option', { name: /GLM 5\.3/ }),
      opus: screen.getByRole('option', { name: /Claude Opus 5\.5/ }),
    };
  };

  it('says Included in Plus, offers Plus beside Add credits, and records the picker as the start', async () => {
    const { glm } = await openFree();
    expect(within(glm).getByText('Included in Plus')).toBeInTheDocument();
    expect(within(glm).queryByText('Needs credits')).toBeNull();
    expect(within(glm).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
    await userEvent.click(within(glm).getByRole('button', { name: 'Upgrade' }));
    const url = new URL(hostSpies.openExternal.mock.calls.at(-1)[0]);
    expect(url.searchParams.get('upgrade')).toBe('plus');
    expect(url.searchParams.get('start_surface')).toBe('cowork_model_picker');
    expect(analyticsSpies.trackUpgradeClicked).toHaveBeenCalledWith('model_picker', 'plus', 'free');
  });

  it('names Pro for a model only Pro includes', async () => {
    const { opus } = await openFree();
    expect(within(opus).getByText('Included in Pro')).toBeInTheDocument();
    await userEvent.click(within(opus).getByRole('button', { name: 'Upgrade' }));
    expect(analyticsSpies.trackUpgradeClicked).toHaveBeenCalledWith('model_picker', 'pro', 'free');
  });

  it('on Plus, says nothing about a plan on a row the wallet alone locks', async () => {
    const { opus } = await openFree(plan('plus'));
    expect(within(opus).queryByText(/Included in/)).toBeNull();
    expect(within(opus).queryByRole('button', { name: 'Upgrade' })).toBeNull();
    expect(within(opus).getByText('Needs credits')).toBeInTheDocument();
  });

  it.each([
    ['a free model whose allowance is spent', 'mindshub_air', 'free', 'included_allowance_exhausted'],
    ['an admin-restricted model', 'glm-5.3', 'plus', 'model_restricted'],
    ['a model whose budget is spent', 'glm-5.3', 'plus', 'budget_exceeded'],
  ])('names no plan on %s', async (_label, id, tier, reason) => {
    const meta = {
      modelEnabled: { mindshub_air: true, 'glm-5.3': true, opus: false, [id]: false },
      modelDisabledReasons: { [id]: reason },
      modelCoveredByTier: { mindshub_air: 'free', 'glm-5.3': 'plus', opus: 'pro', [id]: tier },
    };
    const usage = { reachable: true, isBillingOwner: true, plan: plan('free') };
    render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <ModelSelect value="opus" onValueChange={vi.fn()} options={buildModelPickerOptions(MODELS, meta)} />
      </HubUsageContext.Provider>,
    );
    await userEvent.click(screen.getByRole('combobox'));
    const name = MODELS.find((m) => m.id === id).name.replace('.', '\\.');
    const row = await screen.findByRole('option', { name: new RegExp(name) });
    expect(within(row).queryByText(/Included in/)).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Upgrade' })).toBeNull();
  });

  it.each([
    ['no plan on the read', null, true],
    ['a team organization', plan('free'), false],
  ])('keeps Needs credits and offers no plan with %s', async (_label, planValue, personal) => {
    account.current = { ...account.current, orgIsPersonal: personal };
    const { glm } = await openFree(planValue);
    expect(within(glm).getByText('Needs credits')).toBeInTheDocument();
    expect(within(glm).queryByRole('button', { name: 'Upgrade' })).toBeNull();
    expect(within(glm).getByRole('button', { name: 'Add credits' })).toBeInTheDocument();
  });

  it('keeps Needs credits for a member who cannot add funds, with no button, and says on hover to ask an admin', async () => {
    const { glm, opus } = await openFree(plan('free'), { isBillingOwner: false });
    for (const row of [glm, opus]) {
      expect(within(row).getByText('Needs credits')).toBeInTheDocument();
      expect(within(row).queryByRole('button')).toBeNull();
      expect(row).toHaveAttribute('title', 'Ask an admin of your organization to add funds.');
    }
  });
});
