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

/** "$8.42", "$0.00", "-$0.25". Always two decimals so amounts line up. */
export function formatUsd(value: number): string;

/** A reset on the viewer's clock: "2:15 PM", or "Sep 15, 2:15 PM" on another
 *  local day. Null for an instant already past or one that doesn't parse. */
export function formatResetTime(iso: string | null | undefined, now?: Date): string | null;
