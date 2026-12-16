// Hand-written types for usageWarnings.js, same pattern as analytics.d.ts.
// Only the members imported from TypeScript are declared — extend as TS
// callers need more of the surface.

export interface UsageAction {
  key: string;
  label: string;
  /** Only on an upgrade: the plan it buys ('plus' | 'pro'). */
  tier?: string | null;
}

export const USAGE_ACTIONS: Readonly<{
  viewUsage: UsageAction;
  addFunds: UsageAction;
  setUpAutoTopUp: UsageAction;
  manageAutoTopUp: UsageAction;
  updatePaymentMethod: UsageAction;
  turnOnBalanceUse: UsageAction;
  upgrade: UsageAction;
}>;

/** Whether a reachable usage read says the wallet can't pay; false when it says nothing. */
export function balanceKnownEmpty(usage: unknown): boolean;

/** A reset instant on the viewer's clock ("2:15 PM", or with a date on another day); null when past or unusable. */
export function formatResetTime(iso: string | null | undefined, now?: Date): string | null;

/** The upgrade action for a tier: "Get Plus", "Upgrade to Pro". */
export function upgradeAction(tier: 'plus' | 'pro' | string | null | undefined): UsageAction;

/** The console URL an action opens; only a billing owner is deep-linked into a
 *  wallet dialog, and an upgrade opens the plan's confirm dialog for the named organization. */
export function usageActionUrl(
  action: UsageAction | null | undefined,
  options?: { isBillingOwner?: boolean; organizationId?: string | null; subject?: string | null },
): string;

/** The composer's usage warning: copy, tone and actions, or null when nothing is worth saying. */
export interface ComposerWarning {
  kind: string;
  tone: 'info' | 'warning' | 'danger';
  title: string;
  body: string;
  dismissKey?: string;
  actions: UsageAction[];
}

/** The one usage warning a composer shows for this read and pick, by the "likely to stop" rule. */
export function deriveComposerWarning(
  usage: unknown,
  options?: { providerType?: string | null; model?: string | { id?: string } | null; coveredByTier?: string | null },
): ComposerWarning | null;

/** Free tokens read as "running low" once this fraction or less remains. */
export const FREE_TOKENS_LOW_FRACTION: number;
/** An allowance is "nearly gone" at this fraction left or less. */
export const ALLOWANCE_NEARLY_GONE_FRACTION: number;
/** A plan window is "nearly gone" at this percent used or more. */
export const PLAN_WINDOW_NEARLY_GONE_PERCENT: number;

/** Which step of the low band a balance sits in: $18 is 0, $9 is 1, $0.50 is 4. */
export function balanceDismissStep(usd: number | string | null | undefined): number;

/** Below this balance the wallet is worth a word. */
export const BALANCE_WARN_USD: number;

/** A hub usage `balance`, as far as these helpers read it. */
export interface UsageBalance {
  usd?: number | string | null;
  alert?: string | null;
  canConsume?: boolean | null;
}

/**
 * Whether the wallet comfortably pays for the next task: `BALANCE_WARN_USD`
 * or more, or an auto top up that is working.
 */
export function balanceCarriesNextTask(
  balance: UsageBalance | null | undefined,
  autoTopUp?: { enabled?: boolean; status?: string | null } | null,
): boolean;

/** How far down the allowance has stepped, from the fraction still left: 40% is 0, 18% is 1, 9% is 2, 4% is 3. */
export function freeDismissStep(fractionLeft: number | null | undefined): number;

/** 0.124 → "12%", 0.004 → "0.4%", 0.996 → "99.6%", 1 → "100%". */
export function formatPercentShort(fraction: number | string | null | undefined): string;

/** "$8.42", "$0.00", "-$0.25". Always two decimals. */
export function formatUsd(value: number | string | null | undefined): string;

/** "Sep 11" in the viewer's timezone, or null when the date is unusable. */
export function formatResetDate(iso: string | number | Date | null | undefined): string | null;

/** What an account with no free grant is told, in English. */
export const NO_FREE_GRANT_SENTENCE: string;
/** `NO_FREE_GRANT_SENTENCE` in the viewer's language. */
export function noFreeGrantSentence(): string;

export type FreeAllowanceStatus = 'has_room' | 'spent' | 'no_grant' | 'no_figure';
export interface FreeAllowanceState {
  status: FreeAllowanceStatus;
  /** The refill instant auth reported; never set for `no_grant`. */
  resetsAt: string | null;
}

/** Where the free allowance stands, for a surface outside the composer bar. */
export function freeAllowanceState(usage: unknown): FreeAllowanceState;

/**
 * Which allowance can run MindsHub Air right now: the free one, the plan's on
 * Plus or Pro, or null when neither is known to have room.
 */
export function airRoom(usage: unknown): 'free' | 'plan' | null;

/** Whether a hub usage `balance` says the wallet cannot pay. A missing balance is not an empty one. */
export function isBalanceEmpty(balance: UsageBalance | null | undefined): boolean;

/** Whether a hub usage `balance` is present, not empty, and holding money. */
export function isBalanceUsable(balance: UsageBalance | null | undefined): boolean;

/** Whether a usage read says the paid wallet can cover a paid-only model. An unread usage is a no. */
export function walletCanPay(usage: unknown): boolean;

/** What in a usage read decides model locks, as a comparable string; null if unknown. */
export function modelAccessSignature(usage: unknown): string | null;

/** What a stop on `included_allowance_exhausted` says. `resetAt` is the gate's reset instant. */
export function allowanceStopCopy(opts?: { resetAt?: string | null; usage?: unknown }): string;

/** What a stop on auth's daily free spend fuse says. */
export function freeServingPausedCopy(resetAt: string | null | undefined, usage?: unknown): string;

/** What a stop on a spent budget says, after a lead naming the budget. */
export function budgetExceededCopy(opts?: {
  usage?: unknown;
  /** Whose budget it is; picks who can raise it. */
  budgetScope?: unknown;
  /** Set for a per-model budget. */
  budgetModelLabel?: string | null;
}): string;

/**
 * An explicit pick that only ever bills the balance. Air and the router never
 * are; unknown coverage counts as paid.
 */
export function isExplicitPaidModel(
  model: string | null | undefined,
  coveredByTier?: string | null,
  plan?: { tier?: string | null } | null,
): boolean;

/** The notice above the composer where billing is offered, or null. */
export function deriveUsageWarning(
  usage: unknown,
  options?: { providerType?: string | null; model?: string | { id?: string } | null; coveredByTier?: string | null },
): ComposerWarning | null;

/**
 * The read the next `usageTransitions` call compares against. A failed read
 * keeps the last known one; no read yet or signing out clears it.
 */
export function usageBaseline<H, R extends { reachable?: boolean; noAccount?: boolean }>(
  held: H,
  read: R | null | undefined,
): H | R | null;

/** A change between two usage reads that a running task should hear about. */
export interface UsageTransition {
  kind: 'free_used' | 'free_low' | 'window_exhausted' | 'window_low' | 'auto_top_up_failed';
  resetsAt?: string | null;
  /** `free_low` only. */
  fractionLeft?: number;
  /** The window kinds only: which plan window. */
  window?: string;
  /** `window_low` only. */
  percentUsed?: number;
  /** `window_exhausted` only: the wallet pays from here. */
  onWallet?: boolean;
  /** `window_exhausted` only: the balance-use setting is unknown. */
  walletIfOn?: boolean;
}

/** What changed between two usage reads that a running task should hear about. */
export function usageTransitions(
  prev: unknown,
  next: unknown,
  opts?: { model?: string | { id?: string } | null; providerType?: string | null; coveredByTier?: string | null },
): UsageTransition[];
