import { beforeEach, describe, expect, it, vi } from 'vitest';

const billing = vi.hoisted(() => ({ offers: true }));
vi.mock('../lib/billingLinks', () => ({
  offersBilling: () => billing.offers,
  asksAdminForFunds: () => false,
  asksOwnerForPlan: () => false,
}));
vi.mock('../../platform/host');

import { MINDS_ADD_FUNDS_URL, MINDS_BALANCE_USE_URL, MINDS_BILLING_URL } from '../../lib/mindsUrls';
import { allModelsLockedReadiness, readinessBillingTarget } from './useNewTaskDraft';

// Echoes the key and its values, so a case can assert the parts composed.
const readiness = (key: string, values?: Record<string, string>) => (values ? `${key}(${Object.values(values).join('|')})` : key);
const locked = { locked: true };
const budget = { budgetReached: true };
const restricted = {};
const windowLocked = { locked: true, windowLocked: true };
const tierLocked = { locked: true, tierLocked: true };
const base = { asksAdmin: false, asksOwner: false, balanceOff: false, walletEmpty: false, pausedUntil: null };
const msg = (reason: string, fix: string) => `balanceOff.message(${reason}|balanceOff.${fix})`;

// ENG-5872: every coding model listed but none usable is never "connect MindsHub".
describe('allModelsLockedReadiness', () => {
  beforeEach(() => { billing.offers = true; });

  it.each([
    { name: 'credits-locked, owner', options: [locked, locked], expected: 'allLocked', action: 'addFunds' },
    { name: 'credits-locked, member', options: [locked], ctx: { asksAdmin: true }, expected: 'allLockedMember', action: null },
    { name: 'credits win over a spent budget', options: [budget, locked], expected: 'allLocked', action: 'addFunds' },
    { name: 'every budget spent', options: [budget, budget], expected: 'allBudgetReached', action: null },
    { name: 'restricted or ZDR only', options: [restricted], expected: 'noModels', action: null },
    { name: 'spent window, balance use on', options: [windowLocked], expected: 'allLocked', action: 'addFunds' },
    { name: 'balance use off, one model credits can unlock', options: [windowLocked, locked], ctx: { balanceOff: true }, expected: 'allLocked', action: 'addFunds' },
    {
      name: 'balance use off, spent window with a reset time',
      options: [windowLocked, tierLocked], ctx: { balanceOff: true, pausedUntil: '3:15 PM' },
      expected: msg('balanceOff.windowUntil(3:15 PM)', 'turnOn'), action: 'turnOnBalanceUse',
    },
    {
      name: 'balance use off, spent window, no reset time, empty wallet',
      options: [windowLocked], ctx: { balanceOff: true, walletEmpty: true },
      expected: msg('balanceOff.window', 'turnOnFunds'), action: 'turnOnBalanceUse',
    },
    {
      name: 'balance use off, plan lacks the models, member',
      options: [tierLocked], ctx: { balanceOff: true, asksOwner: true },
      expected: msg('balanceOff.tier', 'askOwner'), action: null,
    },
    {
      name: 'balance use off, member who cannot add funds, empty wallet',
      options: [windowLocked], ctx: { balanceOff: true, asksOwner: true, asksAdmin: true, walletEmpty: true },
      expected: msg('balanceOff.window', 'askOwnerFunds'), action: null,
    },
    {
      name: 'balance use off, member who can add funds, empty wallet',
      options: [windowLocked], ctx: { balanceOff: true, asksOwner: true, walletEmpty: true },
      expected: msg('balanceOff.window', 'askOwner'), action: null,
    },
  ])('$name', ({ options, ctx = {}, expected, action }) => {
    expect(allModelsLockedReadiness(options, { ...base, ...ctx }, readiness)).toEqual({ message: expected, action });
  });

  it('never points at billing where billing is not offered', () => {
    billing.offers = false;
    expect(allModelsLockedReadiness([locked], base, readiness)).toEqual({ message: 'noModels', action: null });
    expect(allModelsLockedReadiness([locked, budget], base, readiness)).toEqual({ message: 'allBudgetReached', action: null });
    expect(allModelsLockedReadiness([windowLocked], { ...base, balanceOff: true }, readiness)).toEqual({ message: 'noModels', action: null });
  });
});

describe('readinessBillingTarget', () => {
  it.each([
    { action: 'addFunds' as const, owner: true, url: MINDS_ADD_FUNDS_URL, trigger: 'locked_model_hint' },
    // Only an owner is deep-linked into the add-funds dialog.
    { action: 'addFunds' as const, owner: false, url: MINDS_BILLING_URL, trigger: 'locked_model_hint' },
    { action: 'turnOnBalanceUse' as const, owner: true, url: MINDS_BALANCE_USE_URL, trigger: 'balance_use_off' },
  ])('$action, owner $owner', ({ action, owner, url, trigger }) => {
    expect(readinessBillingTarget(action, owner)).toEqual({ url, trigger });
  });
});
