// Hand-written types for useUpgradeOffer.js.

/** One allowance window of a plan, cleaned (see subscriptionPlan.js). */
export interface PlanWindow {
  window: string;
  /** 0 to 100. */
  percentUsed: number;
  resetsAt: string | null;
}

/** The plan from a usage read, as `planOf` cleans it. */
export interface SubscriptionPlan {
  tier: string;
  status: string;
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** 5h first, then 7d. */
  windows: PlanWindow[];
  /** Whether the balance may pay past the plan; null when unknown. */
  useBalanceBeyondPlan: boolean | null;
}

export interface UpgradeOffer {
  /** The current plan, or null when the usage read carries none. */
  plan: SubscriptionPlan | null;
  /** This session may buy or manage a plan (personal organization, billing surface). */
  eligible: boolean;
  /** The next plan up worth offering, or null. */
  tier: 'plus' | 'pro' | null;
  canOffer(tier: string | null | undefined): boolean;
  /** The console link that opens the plan confirm for `tier`. */
  urlFor(tier: string | null | undefined, placement?: string | null): string;
  /** Records the click and opens the plan confirm for `tier`, naming where it started. */
  open(tier: string, placement: string): void;
  /** The billing page for this organization. */
  manageUrl: string;
  account: { organizationId: string | null; subject: string | null };
}

export function useUpgradeOffer(): UpgradeOffer;

/**
 * Whether this organization moved from Free to a paid plan while the caller
 * has been on screen. Only a change seen while mounted counts.
 */
export function usePaidPlanSinceMount(plan: { tier?: string | null } | null | undefined): boolean;

type ActionLike = { key?: string; tier?: string | null } | null | undefined;

export interface UsageActions {
  /** Drops an upgrade this session may not buy. */
  visible<T extends ActionLike>(actions: T[] | null | undefined): T[];
  isUpgrade(action: ActionLike): boolean;
  /** Opens the plan confirm for the action's tier. */
  openUpgrade(action: { tier?: string | null }, placement: string): void;
  upgrade: UpgradeOffer;
}

/** For a surface that paints usage actions: which to show and how to open an upgrade. */
export function useUsageActions(): UsageActions;
