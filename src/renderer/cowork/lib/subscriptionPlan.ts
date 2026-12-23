// MindsHub subscription plans (ENG-4186): Free, Plus and Pro.
//
// Pure. The input is the `plan` block of cowork-server's `/hub/usage/` view:
//
//   { tier: 'free'|'plus'|'pro', status: 'active'|'past_due'|'canceled',
//     renewsAt, cancelAtPeriodEnd,
//     windows: [{ window: '5h'|'7d', percentUsed: 0-100, resetsAt }],
//     useBalanceBeyondPlan: true|false|null }
//
// or null, which is what every read carries while the feature gate is off and
// what an older cowork-server sends. Null means "say nothing new": every
// surface then renders exactly as it did before plans existed. A Free plan
// differs from null in one way only, the "Get Plus" offer.
//
// The allowance is tracked in dollars, but no surface ever shows dollars or
// tokens for it: only the percentage of each window and when it frees up.

export type PlanTier = 'free' | 'plus' | 'pro';
export type PaidPlanTier = 'plus' | 'pro';
export type AllowanceWindow = '5h' | '7d';

export const PLAN_TIERS: readonly PlanTier[] = Object.freeze(['free', 'plus', 'pro']);
export const PAID_PLAN_TIERS: readonly PaidPlanTier[] = Object.freeze(['plus', 'pro']);
export const ALLOWANCE_WINDOWS: readonly AllowanceWindow[] = Object.freeze(['5h', '7d']);

/** One allowance window of a plan, cleaned. */
export interface PlanWindow {
  window: AllowanceWindow;
  /** 0 to 100. */
  percentUsed: number;
  resetsAt: string | null;
}

/** The plan from a usage read, as `planOf` cleans it. */
export interface SubscriptionPlan {
  tier: PlanTier;
  status: string;
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** 5h first, then 7d. */
  windows: PlanWindow[];
  /** Whether the balance may pay past the plan; null when unknown. */
  useBalanceBeyondPlan: boolean | null;
}

/** Whether `value` is one of `list`; reads a server value of unknown type. */
const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => !!value && typeof value === 'object';

/** Which of the plan's limits a surface shows, so its explanation names only
 *  those: '5h', '7d', 'both', or null when it shows neither. */
export function shownWindows(windows: readonly { window: string }[] | null | undefined): '5h' | '7d' | 'both' | null {
  const keys = new Set((windows || []).map((w) => w.window));
  const five = keys.has('5h');
  const week = keys.has('7d');
  if (five && week) return 'both';
  if (five) return '5h';
  if (week) return '7d';
  return null;
}

/* At this share of a window used, the bar and a running task say so. The
   console warns at the same mark. */
export const WINDOW_WARN_PERCENT = 80;
/* Steps a dismissal is keyed to, so closing the warning at 80% lets it ask
   again at 90% and at 95%, as the free allowance's bar does. */
const WINDOW_WARN_STEPS = [WINDOW_WARN_PERCENT, 90, 95];

/** The used-up window the others wait on, or null when none or all are used up. */
export function spentWindowOf(windows: readonly PlanWindow[] = []): PlanWindow | null {
  const spent = windows.filter((w) => w.percentUsed >= 100);
  return spent.length && spent.length < windows.length ? spent[0] : null;
}

/** Where `tier` sits in PLAN_TIERS: free 0, plus 1, pro 2, anything else -1. */
export const tierRank = (tier: unknown): number => (isOneOf(PLAN_TIERS, tier) ? PLAN_TIERS.indexOf(tier) : -1);

function cleanWindow(raw: unknown): PlanWindow | null {
  if (!isRecord(raw)) return null;
  if (!isOneOf(ALLOWANCE_WINDOWS, raw.window)) return null;
  const pct = Number(raw.percentUsed);
  if (!Number.isFinite(pct)) return null;
  return {
    window: raw.window,
    percentUsed: Math.max(0, Math.min(100, pct)),
    resetsAt: typeof raw.resetsAt === 'string' && raw.resetsAt ? raw.resetsAt : null,
  };
}

/**
 * The plan from a usage read, cleaned, or null when the read carries none (or
 * one this build cannot read: an unknown tier fails closed to null, so a new
 * tier never paints as something it is not).
 */
export function planOf(usage: Record<string, unknown> | null | undefined): SubscriptionPlan | null {
  if (!usage?.reachable) return null;
  const raw = usage.plan;
  if (!isRecord(raw)) return null;
  if (!isOneOf(PLAN_TIERS, raw.tier)) return null;
  const windows = Array.isArray(raw.windows)
    ? raw.windows.map(cleanWindow).filter((w): w is PlanWindow => w !== null)
    : [];
  // 5h first, then 7d, whatever order the server listed them in.
  windows.sort((a, b) => ALLOWANCE_WINDOWS.indexOf(a.window) - ALLOWANCE_WINDOWS.indexOf(b.window));
  return {
    tier: raw.tier,
    status: typeof raw.status === 'string' ? raw.status : 'active',
    renewsAt: typeof raw.renewsAt === 'string' && raw.renewsAt ? raw.renewsAt : null,
    cancelAtPeriodEnd: raw.cancelAtPeriodEnd === true,
    windows,
    // Whether the balance may pay past the plan (ENG-4707); null when unknown (older server).
    useBalanceBeyondPlan: typeof raw.useBalanceBeyondPlan === 'boolean' ? raw.useBalanceBeyondPlan : null,
  };
}

/** True for Plus and Pro. */
export function isPaidPlan(plan: { tier?: unknown } | null | undefined): plan is SubscriptionPlan {
  return !!plan && isOneOf(PAID_PLAN_TIERS, plan.tier);
}

/** The tier above `tier` worth offering: Free → Plus, Plus → Pro, Pro → none. */
export function nextUpgradeTier(tier: unknown): PaidPlanTier | null {
  if (tier === 'free') return 'plus';
  if (tier === 'plus') return 'pro';
  return null;
}

/** Whether `tier`'s allowance covers a model whose cheapest covering tier is
 *  `coveredByTier`. An unknown coverage (null, an older server) counts as
 *  covered, so nothing is said that the server did not say. */
export function tierCovers(tier: unknown, coveredByTier: unknown): boolean {
  if (!coveredByTier || tierRank(coveredByTier) < 0) return true;
  return tierRank(tier) >= tierRank(coveredByTier);
}

/** The plan to offer a Free organization that is out of a way to run a model
 *  whose cheapest covering tier is `coveredByTier`: Pro for a model only Pro
 *  covers, otherwise Plus. A model the Free tier covers gets Plus too, whose
 *  windows outlast the free allowance, and so does an unknown coverage (the
 *  router, an older server), as the spent-allowance card offers. Null on any
 *  plan but Free, and with no plan. */
export function freePlanOfferTier(planTier: unknown, coveredByTier: unknown): PaidPlanTier | null {
  if (planTier !== 'free') return null;
  return coveredByTier === 'pro' ? 'pro' : 'plus';
}

/** The tier a `model_not_in_tier` stop names, cleaned: 'plus', 'pro' or null. */
export function cleanRequiredTier(value: unknown): PaidPlanTier | null {
  return isOneOf(PAID_PLAN_TIERS, value) ? value : null;
}

/** The window a `window_allowance_exhausted` stop names, cleaned. */
export function cleanAllowanceWindow(value: unknown): AllowanceWindow | null {
  return isOneOf(ALLOWANCE_WINDOWS, value) ? value : null;
}

/** A plan stop's `balance_use` (ENG-4707): 'off' when the subscriber has not
 *  turned on balance use beyond the plan, else null (absent means today's copy). */
export function cleanBalanceUse(value: unknown): 'off' | null {
  return value === 'off' ? 'off' : null;
}

/**
 * The plan fields a turn failure carries, from the wire event (snake_case, as
 * `reset_at` is) or an already-camelCased one. Used by every path that turns a
 * `response.failed` into an error message, so a reloaded failure renders the
 * same card as the live one.
 */
export function planFailureFields(ev: Raw | null | undefined) {
  return {
    allowanceWindow: cleanAllowanceWindow(ev?.window ?? ev?.allowance_window ?? ev?.allowanceWindow),
    requiredTier: cleanRequiredTier(ev?.required_tier ?? ev?.requiredTier),
    balanceUse: cleanBalanceUse(ev?.balance_use ?? ev?.balanceUse),
  };
}

/** Which step of the warning band a window sits in: under 80% is 0. */
export function windowWarnStep(percentUsed: unknown): number {
  const n = Number(percentUsed) || 0;
  return WINDOW_WARN_STEPS.filter((mark) => n >= mark).length;
}

/**
 * Where a paid plan's windows stand, for the bar and the running-task notice.
 *
 * - `exhausted`: the window that stops plan-covered work, or null. When both
 *   are used up, the one that frees up last, since that is when work resumes.
 * - `warning`: the fullest window at or past WINDOW_WARN_PERCENT that is not
 *   used up, or null.
 */
export function windowState(plan: SubscriptionPlan | null | undefined): { exhausted: PlanWindow | null; warning: PlanWindow | null } {
  if (!isPaidPlan(plan)) return { exhausted: null, warning: null };
  const full = plan.windows.filter((w) => w.percentUsed >= 100);
  const exhausted = full.length
    ? full.reduce((a, b) => ((Date.parse(b.resetsAt ?? '') || 0) > (Date.parse(a.resetsAt ?? '') || 0) ? b : a))
    : null;
  const warm = plan.windows.filter((w) => w.percentUsed >= WINDOW_WARN_PERCENT && w.percentUsed < 100);
  const warning = warm.length
    ? warm.reduce((a, b) => (b.percentUsed > a.percentUsed ? b : a))
    : null;
  return { exhausted, warning };
}
