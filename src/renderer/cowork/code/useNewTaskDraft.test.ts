import { beforeEach, describe, expect, it, vi } from 'vitest';

const billing = vi.hoisted(() => ({ offers: true }));
vi.mock('../lib/billingLinks', () => ({
  offersBilling: () => billing.offers,
  asksAdminForFunds: () => false,
}));
vi.mock('../../platform/host');

import { allModelsLockedReadiness } from './useNewTaskDraft';

const readiness = (key: string) => key;
const locked = { locked: true };
const budget = { budgetReached: true };
const restricted = {};
const windowLocked = { locked: true, windowLocked: true };
const tierLocked = { locked: true, tierLocked: true };

// ENG-5872: every coding model listed but none usable is never "connect MindsHub".
describe('allModelsLockedReadiness', () => {
  beforeEach(() => { billing.offers = true; });

  it.each([
    { name: 'credits-locked, owner', options: [locked, locked], asksAdmin: false, expected: 'allLocked' },
    { name: 'credits-locked, member', options: [locked], asksAdmin: true, expected: 'allLockedMember' },
    { name: 'credits win over a spent budget', options: [budget, locked], asksAdmin: false, expected: 'allLocked' },
    { name: 'every budget spent', options: [budget, budget], asksAdmin: false, expected: 'allBudgetReached' },
    { name: 'restricted or ZDR only', options: [restricted], asksAdmin: false, expected: 'noModels' },
    { name: 'spent window, balance use on', options: [windowLocked], asksAdmin: false, expected: 'allLocked' },
    { name: 'spent window, balance use off', options: [windowLocked, tierLocked], asksAdmin: false, balanceOff: true, expected: 'noModels' },
    { name: 'balance use off, one model credits can unlock', options: [windowLocked, locked], asksAdmin: false, balanceOff: true, expected: 'allLocked' },
  ])('$name → $expected', ({ options, asksAdmin, balanceOff = false, expected }) => {
    expect(allModelsLockedReadiness(options, { asksAdmin, balanceOff }, readiness)).toBe(expected);
  });

  it('never asks for credits where billing is not offered', () => {
    billing.offers = false;
    const who = { asksAdmin: false, balanceOff: false };
    expect(allModelsLockedReadiness([locked], who, readiness)).toBe('noModels');
    expect(allModelsLockedReadiness([locked, budget], who, readiness)).toBe('allBudgetReached');
  });
});
