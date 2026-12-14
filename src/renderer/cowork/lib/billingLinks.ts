import { host } from '../../platform/host';

/* The app stores forbid an app from selling a digital service outside their
   own in-app purchase, or from linking out to buy one (App Store guideline
   3.1.1, Google Play's payments policy). The mobile app has no in-app
   purchase, so inside it nothing offers to add funds, set up auto top up,
   change a budget or open the billing console. It can still say that a limit
   was reached. Everywhere else, billing links show as before. */

/** Whether this surface may offer a purchase or link to billing. */
export function offersBilling(): boolean {
  return !host.isMobileShell;
}

/** The billing actions a surface may show: all of them, or none inside the
 *  mobile app. Spread it into a list that also holds other actions. */
export function billingActions<T>(actions: readonly T[] | null | undefined): T[] {
  return offersBilling() && actions ? [...actions] : [];
}

type BillingAccess = { topUp: boolean; managePaymentMethods: boolean; manageAutoTopUp: boolean };

type UsageRead = {
  reachable?: boolean;
  isBillingOwner?: boolean;
  walletCanConsume?: boolean | null;
  billingAccess?: Partial<BillingAccess> | null;
} | null | undefined;

const NO_BILLING_ACCESS: BillingAccess = { topUp: false, managePaymentMethods: false, manageAutoTopUp: false };

/** What this viewer may do with the organization's wallet, or null when the
 *  usage read can't say, which every surface treats as someone who can pay.
 *
 *  auth gates each wallet write on its own permission, and a custom role can
 *  hold one without the others (top up alone, say). cowork-server relays them
 *  as `billingAccess`, which is null when entitlements/me did not answer.
 *  An older cowork-server sends none; `isBillingOwner` (owner or admin) is
 *  then the only answer, trusted only when `walletCanConsume` shows the
 *  entitlements read answered, since a read where only the wallet answered
 *  also carries `isBillingOwner: false`. */
export function billingAccessOf(usage: UsageRead): BillingAccess | null {
  if (!usage?.reachable) return null;
  const access = usage.billingAccess;
  if (access && typeof access === 'object') {
    return {
      topUp: access.topUp === true,
      managePaymentMethods: access.managePaymentMethods === true,
      manageAutoTopUp: access.manageAutoTopUp === true,
    };
  }
  if (usage.isBillingOwner === false && typeof usage.walletCanConsume === 'boolean') return NO_BILLING_ACCESS;
  return null;
}

/** Whether this viewer can't change the plan's settings, such as balance use
 *  beyond the plan, so the copy asks an owner to. Plans exist only on personal
 *  organizations, and only their owner may change one (auth's plan endpoints),
 *  so anyone the entitlements read says is not an owner or admin is asked to. */
export function asksOwnerForPlan(usage: UsageRead): boolean {
  return !!usage?.reachable && usage.isBillingOwner === false && typeof usage.walletCanConsume === 'boolean';
}

/** Whether this viewer can't add funds, so the copy asks an admin to. */
export function asksAdminForFunds(usage: UsageRead): boolean {
  const access = billingAccessOf(usage);
  return !!access && !access.topUp;
}

/** Whether this viewer may take a usage action (`USAGE_ACTIONS` key): each
 *  wallet action needs its own permission, and anything else is open. */
export function mayTakeBillingAction(usage: UsageRead, key: string | undefined): boolean {
  if (key === 'turnOnBalanceUse') return !asksOwnerForPlan(usage);
  const access = billingAccessOf(usage);
  if (!access) return true;
  if (key === 'addFunds') return access.topUp;
  if (key === 'updatePaymentMethod') return access.managePaymentMethods;
  if (key === 'setUpAutoTopUp' || key === 'manageAutoTopUp') return access.manageAutoTopUp;
  return true;
}

/** The copy key for a billing sentence: the mobile app's informational copy,
 *  a member's copy that asks an admin to add funds (`asksAdmin`), or the
 *  wording for someone who can pay. */
export function billingCopyKey(key: string, { asksAdmin = false }: { asksAdmin?: boolean } = {}): string {
  if (!offersBilling()) return `${key}Mobile`;
  return asksAdmin ? `${key}Member` : key;
}
