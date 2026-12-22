import { useCallback, useMemo, useState } from 'react';
import { host } from '../../platform/host';
import { MINDS_BILLING_URL, consoleUrlFor, mindsUpgradeUrl } from '../../lib/mindsUrls';
import { offersBilling } from '../lib/billingLinks';
import { useHubUsageContext } from '../lib/hubUsageContext';
import { trackUpgradeClicked } from '../lib/analytics';
import {
  planOf, nextUpgradeTier, cleanRequiredTier, tierRank, isPaidPlan, type PaidPlanTier, type SubscriptionPlan,
} from '../lib/subscriptionPlan';
import { useAccountUser } from './useAccountUser';

export interface UpgradeOffer {
  /** The current plan, or null when the usage read carries none. */
  plan: SubscriptionPlan | null;
  /** This session may buy or manage a plan (personal organization, billing surface). */
  eligible: boolean;
  /** The next plan up worth offering, or null. */
  tier: PaidPlanTier | null;
  canOffer(tier: string | null | undefined): boolean;
  /** The console link that opens the plan confirm for `tier`. */
  urlFor(tier: string | null | undefined, placement?: string | null): string;
  /** Records the click and opens the plan confirm for `tier`, naming where it started. */
  open(tier: string | null | undefined, placement: string): void;
  /** The billing page for this organization. */
  manageUrl: string;
  account: { organizationId: string | null; subject: string | null };
}

type ActionLike = { key?: string; tier?: string | null } | null | undefined;

export interface UsageActions {
  /** Drops an upgrade this session may not buy. */
  visible<T extends ActionLike>(actions: T[] | null | undefined): T[];
  isUpgrade(action: ActionLike): boolean;
  /** Opens the plan confirm for the action's tier. */
  openUpgrade(action: { tier?: string | null }, placement: string): void;
  upgrade: UpgradeOffer;
}

/**
 * Whether this session may offer a plan upgrade, and how to open one
 * (ENG-4186).
 *
 * An upgrade is offered only when all of these hold:
 *  - the usage read carries a plan (the feature gate is on, and cowork-server
 *    is new enough to relay it). No plan, no offer: the UI reads as before.
 *  - the surface may sell (never inside the mobile app; see billingLinks).
 *  - the session runs in a personal organization (`orgIsPersonal`, false for
 *    anyone invited into another person's), and the usage read's
 *    `isBillingOwner` is not false (a read without it counts as yes). Together
 *    they match auth's subscribe rule, the owner of a personal organization;
 *    `isBillingOwner` alone also covers owners and admins of team orgs. Nobody
 *    is shown a button the console would refuse.
 *
 * `tier` is the next plan up from the current one (Free → Plus, Plus → Pro),
 * or null when there is nothing to offer. `canOffer(tier)` answers for a
 * specific tier, e.g. the one a `model_not_in_tier` stop names.
 * `open(tier, placement)` records the click and opens the plan confirm, whose
 * link names the placement as its start surface; `manageUrl` names none.
 */
export function useUpgradeOffer(): UpgradeOffer {
  const usage = useHubUsageContext()?.usage ?? null;
  const plan = useMemo(() => planOf(usage), [usage]);
  // The token is read only once there is a plan to speak of, so a surface
  // with no plan does no extra work and renders exactly as before.
  const user = useAccountUser(false, { active: !!plan });
  const eligible = !!plan && offersBilling() && !!user?.orgIsPersonal && usage?.isBillingOwner !== false;
  const organizationId = user?.orgId ?? null;
  const subject = user?.sub ?? null;

  const canOffer = useCallback(
    (tier: string | null | undefined) => eligible && !!cleanRequiredTier(tier) && tierRank(tier) > tierRank(plan?.tier),
    [eligible, plan?.tier],
  );
  const urlFor = useCallback(
    (tier: string | null | undefined, placement?: string | null) => mindsUpgradeUrl(tier, { organizationId, subject }, placement),
    [organizationId, subject],
  );
  /* The billing page for this organization, where "Manage" sends someone to
     change or cancel the plan in the console itself. */
  const manageUrl = useMemo(
    () => consoleUrlFor(MINDS_BILLING_URL, { organizationId, subject }),
    [organizationId, subject],
  );
  const open = useCallback((tier: string | null | undefined, placement: string) => {
    trackUpgradeClicked(placement, tier, plan?.tier ?? null);
    host.openExternal(urlFor(tier, placement));
  }, [plan?.tier, urlFor]);

  return useMemo(() => {
    const next = nextUpgradeTier(plan?.tier);
    return {
      plan,
      /** This session may buy or manage a plan (personal org, billing surface). */
      eligible,
      tier: eligible ? next : null,
      canOffer,
      urlFor,
      open,
      manageUrl,
      account: { organizationId, subject },
    };
  }, [plan, eligible, canOffer, urlFor, open, manageUrl, organizationId, subject]);
}

/**
 * Whether this organization moved from Free to a paid plan while the caller
 * has been on screen: the first plan the usage read showed was Free, and the
 * plan now is Plus or Pro. A stopped-task card uses it to say the person can
 * send the task again once they subscribed from it.
 *
 * Only a change seen while mounted counts. A card painted fresh on a paid plan
 * (a reload, another task) cannot tell a plan bought after its stop from one
 * the organization already had when it stopped for another reason, such as
 * debt, so it says nothing new.
 */
export function usePaidPlanSinceMount(plan: { tier?: string | null } | null | undefined): boolean {
  const [first, setFirst] = useState(plan?.tier || null);
  if (first === null && plan?.tier) setFirst(plan.tier);
  return first === 'free' && isPaidPlan(plan);
}

/**
 * For a surface that paints usage actions (`USAGE_ACTIONS`, `upgradeAction`):
 * `visible(actions)` drops an upgrade this session may not buy, and
 * `isUpgrade(action)` / `openUpgrade(action, placement)` route one that it
 * may through the plan confirm link, with its own analytics event. Every
 * other action is the caller's, exactly as before.
 */
export function useUsageActions(): UsageActions {
  const upgrade = useUpgradeOffer();
  const { canOffer, open } = upgrade;
  const visible = useCallback(
    <T extends ActionLike>(actions: T[] | null | undefined) =>
      (actions || []).filter((a) => a?.key !== 'upgrade' || canOffer(a.tier)),
    [canOffer],
  );
  const openUpgrade = useCallback(
    (action: { tier?: string | null }, placement: string) => open(action.tier, placement),
    [open],
  );
  return { visible, isUpgrade: (a: ActionLike) => a?.key === 'upgrade', openUpgrade, upgrade };
}
