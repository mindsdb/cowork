import { afterEach, describe, expect, it, vi } from 'vitest';

const hostMock = vi.hoisted(() => ({ host: { isMobileShell: false } }));
vi.mock('../../platform/host', () => hostMock);

import { asksAdminForFunds, billingAccessOf, billingActions, billingCopyKey, mayTakeBillingAction, offersBilling } from './billingLinks';

afterEach(() => { hostMock.host.isMobileShell = false; });

describe('billing links', () => {
  it('are offered in a browser and the desktop app', () => {
    expect(offersBilling()).toBe(true);
    expect(billingActions(['addFunds', 'viewUsage'])).toEqual(['addFunds', 'viewUsage']);
  });

  it('are never offered inside the mobile app', () => {
    hostMock.host.isMobileShell = true;
    expect(offersBilling()).toBe(false);
    expect(billingActions(['addFunds', 'viewUsage'])).toEqual([]);
  });

  it('treat a missing list as empty', () => {
    expect(billingActions(undefined)).toEqual([]);
    expect(billingActions(null)).toEqual([]);
  });

  it('return a copy, so a caller cannot change the list it was given', () => {
    const actions = ['addFunds'];
    const shown = billingActions(actions);
    shown.push('viewUsage');
    expect(actions).toEqual(['addFunds']);
  });
});

describe('the copy for someone who cannot add funds', () => {
  it('is a member only when the entitlements read answered, never on a failed or missing read', () => {
    expect(asksAdminForFunds({ reachable: true, isBillingOwner: false, walletCanConsume: false })).toBe(true);
    expect(asksAdminForFunds({ reachable: true, isBillingOwner: false, walletCanConsume: true })).toBe(true);
    expect(asksAdminForFunds({ reachable: true, isBillingOwner: true, walletCanConsume: false })).toBe(false);
    expect(asksAdminForFunds({ reachable: false, isBillingOwner: false, walletCanConsume: false })).toBe(false);
    expect(asksAdminForFunds({ reachable: true })).toBe(false);
    expect(asksAdminForFunds(null)).toBe(false);
  });

  it('is not a member when only the wallet or summary read answered: cowork-server then sends isBillingOwner false', () => {
    // parse_usage(None, wallet, None): reachable, isBillingOwner false, no walletCanConsume.
    expect(asksAdminForFunds({ reachable: true, isBillingOwner: false, walletCanConsume: null })).toBe(false);
    expect(asksAdminForFunds({ reachable: true, isBillingOwner: false })).toBe(false);
  });

  it("picks the member's key, and the mobile app's over it", () => {
    expect(billingCopyKey('balanceEmpty.body')).toBe('balanceEmpty.body');
    expect(billingCopyKey('balanceEmpty.body', { asksAdmin: true })).toBe('balanceEmpty.bodyMember');
    hostMock.host.isMobileShell = true;
    expect(billingCopyKey('balanceEmpty.body', { asksAdmin: true })).toBe('balanceEmpty.bodyMobile');
  });
});

describe('each wallet action needs its own permission', () => {
  it('keeps the balance-use setting for whoever can change the plan', () => {
    expect(mayTakeBillingAction({ reachable: true, isBillingOwner: false, walletCanConsume: true }, 'turnOnBalanceUse')).toBe(false);
    expect(mayTakeBillingAction({ reachable: true, isBillingOwner: true, walletCanConsume: true }, 'turnOnBalanceUse')).toBe(true);
    // A read that failed says nothing about the viewer.
    expect(mayTakeBillingAction({ reachable: false, isBillingOwner: false }, 'turnOnBalanceUse')).toBe(true);
  });

  const read = (billingAccess: Record<string, boolean> | null) => ({
    reachable: true, isBillingOwner: false, walletCanConsume: true, billingAccess,
  });

  it('lets a role that may only top up add funds, and nothing else', () => {
    const topUpOnly = read({ topUp: true, managePaymentMethods: false, manageAutoTopUp: false });
    expect(asksAdminForFunds(topUpOnly)).toBe(false);
    expect(mayTakeBillingAction(topUpOnly, 'addFunds')).toBe(true);
    expect(mayTakeBillingAction(topUpOnly, 'updatePaymentMethod')).toBe(false);
    expect(mayTakeBillingAction(topUpOnly, 'setUpAutoTopUp')).toBe(false);
    expect(mayTakeBillingAction(topUpOnly, 'manageAutoTopUp')).toBe(false);
    expect(mayTakeBillingAction(topUpOnly, 'viewUsage')).toBe(true);
  });

  it('asks a member with none of them to get an admin, and keeps an owner on every action', () => {
    const member = read({ topUp: false, managePaymentMethods: false, manageAutoTopUp: false });
    expect(asksAdminForFunds(member)).toBe(true);
    expect(['addFunds', 'updatePaymentMethod', 'setUpAutoTopUp'].map((k) => mayTakeBillingAction(member, k))).toEqual([false, false, false]);
    const owner = { ...read({ topUp: true, managePaymentMethods: true, manageAutoTopUp: true }), isBillingOwner: true };
    expect(asksAdminForFunds(owner)).toBe(false);
    expect(['addFunds', 'updatePaymentMethod', 'setUpAutoTopUp'].map((k) => mayTakeBillingAction(owner, k))).toEqual([true, true, true]);
  });

  it('goes by billingAccess over isBillingOwner when the server sends it', () => {
    expect(billingAccessOf(read({ topUp: true }))).toEqual({ topUp: true, managePaymentMethods: false, manageAutoTopUp: false });
  });

  it('falls back to isBillingOwner on an older server, and opens every action when the read cannot say', () => {
    expect(billingAccessOf(read(null))).toEqual({ topUp: false, managePaymentMethods: false, manageAutoTopUp: false });
    expect(billingAccessOf({ reachable: true, isBillingOwner: true, walletCanConsume: true })).toBeNull();
    expect(billingAccessOf({ reachable: false, billingAccess: { topUp: false } })).toBeNull();
    expect(mayTakeBillingAction({ reachable: true, isBillingOwner: false }, 'addFunds')).toBe(true);
  });
});
