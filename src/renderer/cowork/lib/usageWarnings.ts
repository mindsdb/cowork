// Usage warnings (ENG-1782): which notice, if any, sits above the composer,
// and which alert lands in a running task when the usage state changes.
//
// Pure. Input is the `/hub/usage/` view (see hooks/useHubUsage) plus what the
// composer knows about the current pick. Output is copy + action keys; the
// renderer decides how to paint them and where the actions open.
//
// Two resources, always named apart: the FREE allowance, which refills on its
// own and carries MindsHub Air, the router and any pick the Free tier covers,
// and the PAID balance. "Out of tokens" on its own is never one of the outputs.

import { MINDSHUB_AIR_MODEL_ID, MODEL_ROUTER_ID } from './modelCatalog';
import { MINDS_BILLING_URL, MINDS_ADD_FUNDS_URL, MINDS_AUTO_TOP_UP_URL, MINDS_BALANCE_USE_URL, mindsUpgradeUrl } from '../../lib/mindsUrls';
import { planOf, isPaidPlan, nextUpgradeTier, tierCovers, windowState, windowWarnStep, freePlanOfferTier } from './subscriptionPlan';
import { asksAdminForFunds, asksOwnerForPlan, billingAccessOf, billingCopyKey, mayTakeBillingAction, offersBilling } from './billingLinks';
import { budgetScopeOf } from './budgetScope';
import i18n, { currentLocale } from '../../lib/i18n';
import type { SubscriptionPlan } from './subscriptionPlan';

export interface UsageAction {
  key: string;
  label: string;
  /** Only on an upgrade: the plan it buys ('plus' | 'pro'). */
  tier?: string | null;
}

/** A hub usage `balance`, as far as these helpers read it. */
export interface UsageBalance {
  usd?: number | string | null;
  alert?: string | null;
  canConsume?: boolean | null;
}

/** A hub usage `autoTopUp`, as far as these helpers read it. */
interface AutoTopUp {
  enabled?: boolean;
  status?: string | null;
}

/** A hub usage `freeTokens`: `limit` -1 is uncapped, 0 is no grant. */
interface FreeTokens {
  limit: number;
  remaining: number;
  resetsAt?: string | null;
}

/** A `/hub/usage/` read (see hooks/useHubUsage), as far as these helpers read
 *  it. Any other field passes through to the helpers it is handed to. */
export type UsageRead = {
  reachable?: boolean;
  noAccount?: boolean;
  isBillingOwner?: boolean;
  /** auth's `wallet.can_consume`, which a member gets without a balance. */
  walletCanConsume?: boolean | null;
  balance?: UsageBalance | null;
  autoTopUp?: AutoTopUp | null;
  freeTokens?: FreeTokens | null;
  [field: string]: unknown;
};

/** The composer's pick: an id, a catalog option ({ id }), or none. */
type PickedModel = string | { id?: string } | null | undefined;

/** What the composer knows about the current pick. */
export interface UsageWarningOptions {
  /** The planning provider ('minds-cloud' | BYOK types). */
  providerType?: string | null;
  model?: PickedModel;
  /** The cheapest plan covering that model, or null when unknown. */
  coveredByTier?: string | null;
}

/** The composer's usage warning: copy, tone and actions. */
export interface ComposerWarning {
  kind: string;
  tone: 'info' | 'warning' | 'danger';
  title: string;
  body: string;
  dismissKey?: string;
  actions: UsageAction[];
}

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

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/* User-facing copy, translated when it is read (never at import). */
const tr: Translate = (key, vars) => i18n.t(`messages.usage.${key}`, { ns: 'projects', ...vars });

/* The viewer's locale for dates and times; English (and the pseudo-locale)
   format as en-US, as they always have. */
function dateLocale(): string {
  const locale = currentLocale();
  return locale === 'en' || locale === 'en-XA' ? 'en-US' : locale;
}

// Free tokens read as "running low" once this fraction or less remains. The
// console alerts at 80% used; this is the same line from the other side.
export const FREE_TOKENS_LOW_FRACTION = 0.2;

/* Fractions left that the allowance steps down through: the band's own edge,
   then 90% used (where the console escalates too), then 95%.
   Two jobs, one scale. A dismissal is keyed to the step the allowance was in
   when the bar was closed, so closing it at 900K of 5M lets it ask again at
   500K and at 250K rather than staying shut until the tokens are gone. And a
   running task reports each step it crosses, for which the edge has to be a
   mark like the others: entering the band is the first thing worth saying. */
const FREE_DISMISS_STEPS_FRACTION = [FREE_TOKENS_LOW_FRACTION, 0.1, 0.05];

/* The bar above the composer speaks only when the next task is likely to stop
   (ENG-4719): every source that can pay for the picked model is nearly gone.
   "Nearly gone" for an allowance is this fraction left or less, for a plan
   window the matching share used. Above it the user has room and nothing to
   do, so the bar stays empty; the figures live in Settings → Usage, which
   keeps its own 20% / 80% colouring. */
export const ALLOWANCE_NEARLY_GONE_FRACTION = 0.1;
export const PLAN_WINDOW_NEARLY_GONE_PERCENT = 90;

export const USAGE_ACTIONS = Object.freeze({
  viewUsage: { key: 'viewUsage', get label() { return tr('actions.viewUsage'); } },
  addFunds: { key: 'addFunds', get label() { return tr('actions.addFunds'); } },
  setUpAutoTopUp: { key: 'setUpAutoTopUp', get label() { return tr('actions.setUpAutoTopUp'); } },
  manageAutoTopUp: { key: 'manageAutoTopUp', get label() { return tr('actions.manageAutoTopUp'); } },
  updatePaymentMethod: { key: 'updatePaymentMethod', get label() { return tr('actions.updatePaymentMethod'); } },
  // Billing's "Use my balance beyond my plan" setting (ENG-4707).
  turnOnBalanceUse: { key: 'turnOnBalanceUse', get label() { return tr('actions.turnOnBalanceUse'); } },
  // A plan upgrade (ENG-4186). Generic: `upgradeAction(tier)` names the tier.
  upgrade: { key: 'upgrade', tier: null, get label() { return tr('actions.upgrade', { tier: 'other' }); } },
});

/** The upgrade action for `tier` ('plus' | 'pro'): "Get Plus", "Upgrade to Pro". */
export function upgradeAction(tier: string | null | undefined): UsageAction {
  return { key: 'upgrade', tier, get label() { return tr('actions.upgrade', { tier: tier || 'other' }); } };
}

/** Where an action opens in the console. Every wallet control the console
 *  offers is owner-only, so only an owner is deep-linked into a dialog; anyone
 *  else goes to the billing page itself and sees what they are allowed to.
 *
 *  An upgrade always opens the plan's confirm dialog for the organization this
 *  session runs in (`organizationId`, `subject`): the console checks who may
 *  buy before it subscribes, and callers only offer an upgrade where one can
 *  be bought (see hooks/useUpgradeOffer). */
export function usageActionUrl(
  action: UsageAction | null | undefined,
  { isBillingOwner = false, organizationId = null, subject = null }: { isBillingOwner?: boolean; organizationId?: string | null; subject?: string | null } = {},
): string {
  if (action?.key === 'upgrade') return mindsUpgradeUrl(action.tier, { organizationId, subject });
  // Anyone may be scrolled to the setting; the console decides who can change it.
  if (action?.key === 'turnOnBalanceUse') return MINDS_BALANCE_USE_URL;
  if (!isBillingOwner) return MINDS_BILLING_URL;
  if (action?.key === 'addFunds') return MINDS_ADD_FUNDS_URL;
  if (action?.key === 'setUpAutoTopUp' || action?.key === 'manageAutoTopUp') return MINDS_AUTO_TOP_UP_URL;
  return MINDS_BILLING_URL;
}

/* Dollar marks inside the "low" band. A dismissal is keyed to the step the
   balance was in when the bar was closed, so closing it at $18 lets it ask
   again at $9 rather than staying closed until the balance empties. The steps
   tighten as zero approaches, which is when a top-up is worth interrupting
   for; four crossings is the most anyone sees before the balance is empty. */
const BALANCE_DISMISS_STEPS_USD = [10, 5, 2.5, 1];

/** How many of `marks` a value has fallen below. Reads a missing or
 *  unparseable value as 0, which is the deepest step: a number we cannot
 *  read is the one worth asking about, not the one worth hiding. */
function dismissStep(value: unknown, marks: readonly number[]): number {
  const n = Number(value) || 0;
  return marks.filter((mark) => n < mark).length;
}

/** Which step of the low band a balance sits in: $18 is 0, $9 is 1, $0.50 is 4. */
export function balanceDismissStep(usd: number | string | null | undefined): number {
  return dismissStep(usd, BALANCE_DISMISS_STEPS_USD);
}

/* Below this balance the wallet is worth a word, and only then (ENG-4188,
   ENG-4719). Above it the next task is paid for: the allowance running out,
   or a paid pick billing the wallet, changes nothing the user needs to act on,
   and saying so trains them to ignore the bar. Auth's own $20 "low" line still
   drives its emails and the console; the composer waits for this one. */
export const BALANCE_WARN_USD = 5;

/** Whether the wallet comfortably pays for the next task: BALANCE_WARN_USD
 *  or more, or an auto top up that is working and will refill it. Nothing to
 *  tell such an account (ENG-4188, ENG-4719). */
export function balanceCarriesNextTask(balance: UsageBalance | null | undefined, autoTopUp?: AutoTopUp | null): boolean {
  if (!balance || isBalanceEmpty(balance)) return false;
  if (autoTopUp?.enabled && autoTopUp.status === 'ok') return true;
  return Number(balance.usd) >= BALANCE_WARN_USD;
}

/* A member without billing access gets no balance, but `/me` still says
   whether the wallet can pay (`walletCanConsume`), and that answer stands in
   for the balance. A read with a balance goes by the balance alone. */
function walletHiddenIn(usage: UsageRead | null | undefined): usage is UsageRead & { walletCanConsume: boolean } {
  return !usage?.balance && typeof usage?.walletCanConsume === 'boolean';
}

/** Whether a usage read says its wallet carries the next task. */
function walletCarriesNextTask(usage: UsageRead | null | undefined): boolean {
  if (walletHiddenIn(usage)) return usage.walletCanConsume;
  return balanceCarriesNextTask(usage?.balance, usage?.autoTopUp);
}

/** How far down the allowance has stepped, from the fraction still left: 40%
 *  is 0 (not low at all), 18% is 1, 9% is 2, 4% is 3. Step 0 is reachable from
 *  inside the band: `low` takes the edge (`<=`) while a step is strictly below
 *  each mark (`<`), so a read landing on exactly 0.2 shows the bar and keys its
 *  dismissal to step 0. The key is opaque, so nothing downstream cares. */
export function freeDismissStep(fractionLeft: number | null | undefined): number {
  return dismissStep(fractionLeft, FREE_DISMISS_STEPS_FRACTION);
}

/** 0.124 → "12%", 0.004 → "0.4%", 0.996 → "99.6%", 1 → "100%".
 *
 *  Keeps one decimal at both ends of the range, and for the same reason: 0.4%
 *  of the allowance is still a usable turn for a caller who caches well, so
 *  rounding it to "0%" reads as used up, and rounding the 99.6% used alongside
 *  it to "100%" puts "100% used" and "0.4% left" on the same row of Settings.
 *  Only a genuinely empty or genuinely untouched allowance reads 0% or 100%.
 */
export function formatPercentShort(fraction: number | string | null | undefined): string {
  const pct = Math.max(0, Math.min(100, (Number(fraction) || 0) * 100));
  if (pct > 0 && pct < 1) return `${Math.round(pct * 10) / 10}%`;
  if (pct > 99 && pct < 100) return `${Math.round(pct * 10) / 10}%`;
  return `${Math.round(pct)}%`;
}

/** "$8.42", "$0.00", "-$0.25". Always two decimals so amounts line up. */
export function formatUsd(value: number | string | null | undefined): string {
  const n = Number(value) || 0;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}

/** "Sep 11" in the viewer's timezone, or null when the date is unusable. For
 *  spans that really are calendar dates; the allowance uses `formatResetTime`. */
export function formatResetDate(iso: string | number | Date | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(dateLocale(), { month: 'short', day: 'numeric' });
}

/** When the allowance next refills, on the viewer's clock: "2:15 PM", or
 *  "Sep 15, 2:15 PM" on another local day. Null when nothing is quotable.
 *
 *  It refills every few hours, so a date names a day the reader is already in.
 *  An instant already past returns null and the caller drops the clause, since
 *  a stale time reads as imminent. Mirrors the console's formatter
 *  (mindshub_frontend creditAlert.js).
 */
export function formatResetTime(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() <= now.getTime()) return null;
  const time = d.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' });
  const sameLocalDay = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  if (sameLocalDay) return time;
  // The order is translated: where messages put the hour's article or "at" right
  // before the value ("hasta las {time}", "às {time}"), the time comes first. A
  // date that then ends the phrase spells the month out, since an abbreviation's
  // period ("dez.") would run into the sentence's own.
  const dateLast = tr('resetDateTime', { date: '\u0001', time: '' }).endsWith('\u0001');
  const date = d.toLocaleDateString(dateLocale(), { month: dateLast ? 'long' : 'short', day: 'numeric' });
  return tr('resetDateTime', { date, time });
}

// `available`: a free pick can run on the free tokens right now. -1 is auth's
// uncapped sentinel; 0 or a missing limit means there is no grant to draw from.
// `fractionLeft` is a number only for a capped grant, so it doubles as the test
// for "there is a figure worth showing": an uncapped grant has nothing to count
// down and a missing one has nothing to count.
function freeState(free: FreeTokens | null | undefined) {
  if (!free) return { out: false, low: false, available: false, fractionLeft: null };
  if (free.limit === -1) return { out: false, low: false, available: true, fractionLeft: null };
  if (!(free.limit > 0)) return { out: false, low: false, available: false, fractionLeft: null };
  const remaining = Math.max(0, Number(free.remaining) || 0);
  const fractionLeft = remaining / free.limit;
  return {
    out: remaining <= 0,
    low: remaining > 0 && fractionLeft <= FREE_TOKENS_LOW_FRACTION,
    available: remaining > 0,
    remaining,
    fractionLeft,
  };
}

/* What an account with no free grant is told, in English. It names no cause,
   no size, and no model, since the free allowance can cover more than one. */
export const NO_FREE_GRANT_SENTENCE =
  'This account does not include free tokens. Every model uses your balance.';

/** NO_FREE_GRANT_SENTENCE in the viewer's language. */
export function noFreeGrantSentence(): string {
  return tr('noFreeGrant');
}

export type FreeAllowanceStatus = 'has_room' | 'spent' | 'no_grant' | 'no_figure';
export interface FreeAllowanceState {
  status: FreeAllowanceStatus;
  /** The refill instant auth reported; never set for `no_grant`. */
  resetsAt: string | null;
}

/** Where the free allowance stands, for a surface outside the composer bar
 *  that has to say so (ChatView's stopped-task cards, the Settings probe
 *  notice).
 *
 *  `has_room` and `spent` only ever describe a capped grant from a reachable
 *  read without a paid plan. `no_grant` is the sidecar's explicit no-grant
 *  value, a limit of 0, which cowork-server sends only when auth reports
 *  `free_grant_eligible: false`. It carries no `resetsAt`: nothing refills, so
 *  no card may name a refill time, even if an older sidecar still relays one.
 *  Everything else is `no_figure`: signed out or unreachable, a missing figure,
 *  auth's uncapped sentinel, or a Plus or Pro plan, none of which gives a card
 *  a free allowance to speak from. On Plus and Pro, auth's `/me` serves the
 *  plan's own windows in the flat allowance fields that cowork-server relays
 *  as `freeTokens`, so that figure is the plan's, and a subscriber has no free
 *  allowance to name. A card that offers the switch to Air reads `airRoom`,
 *  which answers from the plan's windows there. A missing read is unknown,
 *  never `no_grant`. `resetsAt` is the refill instant auth reported, carried
 *  whenever the read is reachable and a grant exists, because a caller that
 *  already knows the allowance is spent (the gate said so) still needs the
 *  time. */
export function freeAllowanceState(usage: UsageRead | null | undefined): FreeAllowanceState {
  if (!usage?.reachable) return { status: 'no_figure', resetsAt: null };
  if (isPaidPlan(planOf(usage))) return { status: 'no_figure', resetsAt: null };
  if (usage.freeTokens?.limit === 0) return { status: 'no_grant', resetsAt: null };
  const resetsAt = usage.freeTokens?.resetsAt || null;
  const f = freeState(usage.freeTokens);
  if (f.fractionLeft === null) return { status: 'no_figure', resetsAt };
  return { status: f.available ? 'has_room' : 'spent', resetsAt };
}

/** Which allowance can run MindsHub Air right now, for a stopped-task card
 *  that offers the switch to it: `'free'` while the free allowance has room
 *  (`freeAllowanceState`), `'plan'` on Plus or Pro while no plan window is
 *  used up, since Air runs on the plan's windows there, and null when neither
 *  is known to have room. */
export function airRoom(usage: UsageRead | null | undefined): 'free' | 'plan' | null {
  const plan = planOf(usage);
  if (isPaidPlan(plan)) return windowState(plan).exhausted ? null : 'plan';
  return freeAllowanceState(usage).status === 'has_room' ? 'free' : null;
}

/** Whether a hub usage `balance` says the wallet cannot pay: auth flagged it
 *  depleted, or said it cannot be drawn on. The one place that rule is
 *  written, for the composer bar, the drained-wallet card and Settings > Usage
 *  alike. A missing balance is not an empty one, because a read without it
 *  says nothing about the wallet. */
export function isBalanceEmpty(balance: UsageBalance | null | undefined): boolean {
  return !!balance && (balance.alert === 'depleted' || balance.canConsume === false);
}

/** Whether a hub usage `balance` is a wallet the next task can fall through
 *  to: present, not empty, and holding money. A wallet the auth service has
 *  not flagged but that holds nothing does not count. */
export function isBalanceUsable(balance: UsageBalance | null | undefined): boolean {
  return !!balance && !isBalanceEmpty(balance) && Number(balance.usd) > 0;
}

/** Whether a reachable usage read says the wallet can't pay (ENG-4707), by the
 *  `isWalletEmpty` rule; a read that says nothing about the wallet is not empty. */
export function balanceKnownEmpty(usage: UsageRead | null | undefined): boolean {
  return !!usage?.reachable && isWalletEmpty(usage);
}

/** Whether a usage read says the wallet cannot pay. Prefers `walletCanConsume`,
 *  auth's `wallet.can_consume` from `/me`, which a member gets even when the
 *  wallet read itself is refused and the read carries no balance. Without it,
 *  the balance answers through `isBalanceEmpty`. A read with neither says
 *  nothing about the wallet, so it is not an empty one. */
function isWalletEmpty(usage: UsageRead | null | undefined): boolean {
  return typeof usage?.walletCanConsume === 'boolean' ? !usage.walletCanConsume : isBalanceEmpty(usage?.balance);
}

/** Whether a usage read says the paid wallet can cover a paid-only model
 *  such as live voice (ENG-4923): money in it, or auth's own yes when the
 *  read carries no balance. An unread or unreachable usage is a no, so a
 *  surface that offers voice up front waits until it knows. */
export function walletCanPay(usage: UsageRead | null | undefined): boolean {
  if (!usage?.reachable || isWalletEmpty(usage)) return false;
  return isBalanceUsable(usage.balance) || (!usage.balance && usage.walletCanConsume === true);
}

/** What in a usage read decides model locks, as a comparable string (null if unknown). Reads
 *  the wallet through `isWalletEmpty`, so `walletCanConsume` (set for members too; never shown
 *  in UI) wins over the balance (ENG-4147). */
export function modelAccessSignature(usage: UsageRead | null | undefined): string | null {
  if (!usage?.reachable) return null;
  const base = `${isWalletEmpty(usage)}|${freeAllowanceState(usage).status}`;
  // A plan change moves model locks too (ENG-4186): an upgrade unlocks rows,
  // and a window filling or freeing up locks or unlocks the ones it covers.
  // Only with a plan, so the signature without one reads as before.
  const plan = planOf(usage);
  if (!plan) return base;
  const { exhausted } = windowState(plan);
  return `${base}|${plan.tier}|${exhausted ? exhausted.window : ''}`;
}

/** What a stop on `included_allowance_exhausted` says, for the stopped-task
 *  card and the Settings probe notice alike. The drained-wallet card's
 *  spent-allowance branch describes the same state, so it uses this too.
 *
 *  An org with no free grant is told that, and never a reset time. Otherwise
 *  the reset time is the gate's (`resetAt`), falling back to the hub usage
 *  read's. When neither is a usable future instant, the sentence offers funds
 *  alone: nothing then says the allowance resets at all, and the org may have
 *  no grant to reset. */
export function allowanceStopCopy(
  { resetAt = null, usage = null }: { resetAt?: string | null; usage?: UsageRead | null } = {},
): string {
  const free = freeAllowanceState(usage);
  if (!offersBilling()) {
    if (free.status === 'no_grant') return i18n.t('providers.unavailable', { ns: 'settings' });
    const time = formatResetTime(resetAt || free.resetsAt);
    return time ? tr('balanceEmpty.freeUsedTooWithTimeMobile', { time }) : tr('freeUsed.title');
  }
  // A member can't add funds, so the sentence asks an admin to.
  const asksAdmin = asksAdminForFunds(usage);
  const say: Translate = (key, vars) => tr(billingCopyKey(key, { asksAdmin }), vars);
  if (free.status === 'no_grant') {
    return say('allowanceStop.noGrant', { noGrant: noFreeGrantSentence() });
  }
  const time = formatResetTime(resetAt || free.resetsAt);
  return time ? say('allowanceStop.withTime', { time }) : say('allowanceStop.noTime');
}

/** What a stop on auth's daily free spend fuse says (`free_serving_paused`
 *  on a turn, `free_air_daily_spend_fuse_exceeded` on the Settings probe). The
 *  fuse lifts at the next UTC midnight, which the gate sends as its reset
 *  instant, on a desktop or a hosted turn. Without a usable one (a hosted turn
 *  from a cowork-server that predates it, say) the sentence names the event
 *  instead. */
export function freeServingPausedCopy(resetAt: string | null | undefined, usage: UsageRead | null = null): string {
  const until = formatResetTime(resetAt);
  const asksAdmin = asksAdminForFunds(usage);
  return until
    ? tr(billingCopyKey('freeServingPaused.until', { asksAdmin }), { until })
    : tr(billingCopyKey('freeServingPaused.dailyReset', { asksAdmin }));
}

/** What a stop on a spent budget says (`budget_exceeded`), after a
 *  lead naming the budget, for the stopped-task card and the Settings notice.
 *  Credits do not lift it, so it never asks for funds. Air is named only while
 *  the hub read shows an allowance that can run it (`airRoom`), and the
 *  sentence names that allowance: the free one, or the plan's on Plus or Pro.
 *  `budgetScope` picks who can raise it; without one the copy names no role. */
export function budgetExceededCopy({ usage = null, budgetScope = null, budgetModelLabel = null }: {
  usage?: UsageRead | null;
  /** Whose budget it is; picks who can raise it. */
  budgetScope?: unknown;
  /** Set for a per-model budget. */
  budgetModelLabel?: string | null;
} = {}): string {
  const scope = budgetScopeOf(budgetScope);
  // A per-model budget names its model and says the others still work.
  const model = { hasModel: budgetModelLabel ? 'true' : 'other', model: budgetModelLabel || '' };
  const room = airRoom(usage);
  if (room === 'free') return tr('budgetExceeded.airHasRoom', { scope, ...model });
  if (room === 'plan') return tr('budgetExceeded.airOnPlan', { scope, ...model });
  return tr('budgetExceeded.raise', { scope, ...model });
}

/** The picked model id: an id string, a catalog option ({ id }), or null. */
function pickedModelId(modelIn: PickedModel): string | null {
  return typeof modelIn === 'string' ? modelIn : modelIn?.id ?? null;
}

/** An explicit pick that only ever bills the balance. Air and the router never
 *  are. Without a paid plan, a model whose cheapest covering tier is Free is
 *  not one either: it runs on the free allowance while that has room, as Air
 *  does. On Plus or Pro such a pick counts as paid, since the plan's windows,
 *  not the free allowance, carry it. Unknown coverage counts as paid. */
export function isExplicitPaidModel(
  model: string | null | undefined,
  coveredByTier?: string | null,
  plan?: { tier?: string | null } | null,
): boolean {
  if (!model || model === MINDSHUB_AIR_MODEL_ID || model === MODEL_ROUTER_ID) return false;
  return isPaidPlan(plan) || coveredByTier !== 'free';
}

/* `${key}WithTime` with the reset time, or `${key}` when none is quotable. */
function withResetTime(free: FreeTokens | null | undefined, key: string, vars?: Record<string, unknown>, translate: Translate = tr): string {
  const time = formatResetTime(free?.resetsAt);
  return time ? translate(`${key}WithTime`, { ...vars, time }) : translate(key, vars);
}

/* Whether a capped allowance is nearly gone: used up, or at or under
   ALLOWANCE_NEARLY_GONE_FRACTION left. An uncapped grant never is. */
function allowanceNearlyGone(f: { out: boolean; fractionLeft: number | null }): boolean {
  if (f.out) return true;
  return f.fractionLeft !== null && f.fractionLeft <= ALLOWANCE_NEARLY_GONE_FRACTION;
}

/** The one usage warning a composer shows for this read and pick, by the "likely to stop" rule. */
export function deriveComposerWarning(usage: UsageRead | null | undefined, options: UsageWarningOptions = {}): ComposerWarning | null {
  if (offersBilling()) return deriveUsageWarning(usage, options);
  const { providerType = 'minds-cloud', model, coveredByTier = null } = options;
  if (!usage?.reachable || (providerType && providerType !== 'minds-cloud')) return null;
  // On Plus or Pro the plan's windows, not the free allowance, carry a pick
  // the tier covers, so they speak for it. A pick outside the tier bills the
  // wallet, which the mobile app does not talk about.
  const plan = planOf(usage);
  if (isPaidPlan(plan)) {
    if (!tierCovers(plan.tier, coveredByTier)) return null;
    return planWindowWarning(plan, {
      balanceUsable: isBalanceUsable(usage.balance),
      balanceCarries: balanceCarriesNextTask(usage.balance, usage.autoTopUp),
    });
  }
  if (isExplicitPaidModel(pickedModelId(model), coveredByTier, plan)) return null;
  const free = usage.freeTokens;
  const f = freeState(free);
  // Nothing at rest (ENG-4719): an allowance with room says nothing.
  if (f.fractionLeft === null || !allowanceNearlyGone(f)) return null;
  // A fraction exists only for a capped grant, so `free` is set here.
  const time = formatResetTime(free!.resetsAt);
  return {
    kind: f.out ? 'free_used' : 'free_low',
    title: f.out ? tr('freeUsed.title') : tr('percentLeft', { percent: formatPercentShort(f.fractionLeft) }),
    body: time ? tr('resetsAt', { time }) : '',
    tone: f.out ? 'info' : 'warning',
    dismissKey: f.out ? 'free_used' : `free_low:${freeDismissStep(f.fractionLeft)}`,
    actions: [],
  };
}

/**
 * The notice above the composer, or null.
 *
 * @param usage    the `/hub/usage/` view (null when signed out / unreachable)
 * @param opts.providerType  the planning provider ('minds-cloud' | BYOK types)
 * @param opts.model         the model the composer will send with: an id, or
 *                           a catalog option ({ id }) as HomeView/ChatView pass it
 * @param opts.coveredByTier the cheapest plan covering that model, or null
 *                           when unknown
 */
export function deriveUsageWarning(usage: UsageRead | null | undefined, options: UsageWarningOptions = {}): ComposerWarning | null {
  const warning = usageWarningFor(usage, options);
  if (!warning) return warning;
  // Each wallet action needs its own permission: a member is offered none of
  // them, and a role that may only top up keeps Add funds alone. A notice that
  // loses its wallet actions keeps View usage.
  const actions = warning.actions.filter((a) => mayTakeBillingAction(usage, a?.key));
  // Someone asked to get an admin to add funds who may still set up auto top
  // up is told so, since that button stays.
  const autoTopUpToo = offersBilling() && asksAdminForFunds(usage) && actions.some((a) => a?.key === 'setUpAutoTopUp');
  const body = autoTopUpToo && warning.body ? `${warning.body} ${tr('autoTopUpYouCan')}` : warning.body;
  if (actions.length === warning.actions.length) return body === warning.body ? warning : { ...warning, body };
  if (!actions.some((a) => a?.key === 'viewUsage')) actions.push(USAGE_ACTIONS.viewUsage);
  return { ...warning, body, actions };
}

function usageWarningFor(usage: UsageRead | null | undefined, {
  providerType = 'minds-cloud', model: modelIn = null, coveredByTier = null,
}: UsageWarningOptions = {}): ComposerWarning | null {
  if (!usage || !usage.reachable) return null;
  const asksAdmin = asksAdminForFunds(usage);
  // Someone who may buy credits but not change auto top up or the card is
  // told only about Add funds, the one thing they can do.
  const access = billingAccessOf(usage);
  const fundsOnly = (permission: 'managePaymentMethods' | 'manageAutoTopUp') => offersBilling() && !!access?.topUp && !access[permission];
  // A member's sentences ask an admin to add funds.
  const trBilling: Translate = (key, vars) => tr(billingCopyKey(key, { asksAdmin }), vars);
  if (providerType && providerType !== 'minds-cloud') return null;
  const model = pickedModelId(modelIn);

  const free = usage.freeTokens || null;
  const balance = usage.balance || null;
  const auto = usage.autoTopUp || null;
  const plan = planOf(usage);

  /* Which resource the next turn spends. An explicit Air pick, or without a
     paid plan a pick the Free tier covers, runs on the free tokens until they
     are gone; an explicit paid model only ever bills the balance; the router
     (and no pick, which resolves to the router on MindsHub) can land on
     either, so both resources matter for it. */
  const isPaidModel = isExplicitPaidModel(model, coveredByTier, plan);
  const f = freeState(free);
  const balanceEmpty = walletHiddenIn(usage) ? !usage.walletCanConsume : isBalanceEmpty(balance);
  // A wallet the next task falls through to once the allowance is gone.
  const balanceUsable = isBalanceUsable(balance);
  // The bar speaks only when the next task is likely to stop (ENG-4719): the
  // wallet can't carry it (under BALANCE_WARN_USD, no working auto top
  // up) AND no allowance can either. An explicit paid pick has only the wallet.
  const balanceCarries = walletCarriesNextTask(usage);
  const balanceShort = !!balance && !balanceEmpty && !balanceCarries;
  const freeInUse = !isPaidModel;
  // An empty balance only stops the next task when nothing else can pay for
  // it. The router (and no pick) resolves to the account's configured model,
  // and cowork-server swaps a wallet-locked model for Air while the free
  // tokens last, so it keeps running; only an explicit paid pick is stuck.
  const balanceEmptyStopsNextTask = balanceEmpty && (isPaidModel || !f.available);
  const usd = balance ? formatUsd(balance.usd) : null;
  // A Free organization out of allowance or funds is offered the plan that
  // covers the pick. The bar drops it where none can be bought
  // (useUsageActions), so a team member or the mobile app sees no change.
  const offerTier = freePlanOfferTier(plan?.tier, coveredByTier);
  const planOffer = offerTier ? [upgradeAction(offerTier)] : [];

  if (auto?.status === 'payment_failed') {
    return {
      kind: 'auto_top_up_failed',
      tone: 'danger',
      title: tr('autoTopUpFailed.title'),
      body: fundsOnly('managePaymentMethods') ? tr('autoTopUpFailed.bodyFundsOnly') : trBilling('autoTopUpFailed.body'),
      actions: [USAGE_ACTIONS.addFunds, USAGE_ACTIONS.updatePaymentMethod],
    };
  }

  // Plus and Pro (ENG-4186): the plan's two windows decide what the next task
  // spends, so they speak first. A pick the tier does not cover runs on the
  // wallet like any paid model, and the wallet branches below say what there
  // is to say about it. A null or Free plan never enters here, so every
  // surface reads exactly as before plans existed.
  if (isPaidPlan(plan) && tierCovers(plan.tier, coveredByTier)) {
    return planWindowWarning(plan, { balanceUsable, balanceCarries, walletEmpty: balanceKnownEmpty(usage), asksAdmin, asksOwner: asksOwnerForPlan(usage) });
  }
  // A pick a higher tier covers, with balance use off (ENG-4707): the wallet can't pay for it, whatever it holds.
  if (isPaidPlan(plan) && coveredByTier && plan.useBalanceBeyondPlan === false && offersBilling()) {
    const walletEmpty = balanceKnownEmpty(usage);
    const asksOwner = asksOwnerForPlan(usage);
    // Someone asked to get an owner who may add funds themselves keeps Add funds, so the ask leaves funds out.
    const fundsInAsk = walletEmpty && (!asksOwner || asksAdminForFunds(usage));
    return {
      kind: 'not_in_tier_balance_off',
      tone: 'danger',
      title: tr('notInPlan.title'),
      // Only the plan's owner can turn balance use on; anyone else is asked to get them to.
      body: tr(`${fundsInAsk ? 'notInPlan.balanceOffFunds' : 'notInPlan.balanceOff'}${asksOwner ? 'Member' : ''}`),
      actions: [USAGE_ACTIONS.turnOnBalanceUse, ...(walletEmpty ? [USAGE_ACTIONS.addFunds] : []), upgradeAction(coveredByTier)],
    };
  }

  if (balanceEmptyStopsNextTask) {
    const body = freeInUse && f.out
      ? withResetTime(free, 'balanceEmpty.freeUsedToo', {}, trBilling)
      : trBilling('balanceEmpty.body');
    return {
      kind: 'balance_empty',
      tone: 'danger',
      title: tr('balanceEmpty.title'),
      body,
      actions: auto?.enabled
        ? [...planOffer, USAGE_ACTIONS.addFunds]
        : [...planOffer, USAGE_ACTIONS.addFunds, USAGE_ACTIONS.setUpAutoTopUp],
    };
  }

  // A short wallet is news only when it is the one thing paying for the next
  // task: an explicit paid pick, or no allowance left to draw on (ENG-4719).
  // While some allowance remains, the router and Air run on it and cowork-server
  // swaps a wallet-locked pick for Air, so a nearly-gone allowance is said by
  // `free_low` below, which names the short wallet too. A working auto top up
  // counts as carrying, so it never reaches here.
  if (balanceShort && (isPaidModel || !f.available)) {
    const title = tr('balanceLow.title');
    // Closing the bar hides this step only; the next step down asks again.
    const dismissKey = `balance_low:${balanceDismissStep(balance.usd)}`;
    if (auto?.enabled && auto.status === 'pending_action') {
      return {
        kind: 'balance_low',
        dismissKey,
        tone: 'warning',
        title,
        body: tr('balanceLow.autoPending', { usd }),
        actions: [],
      };
    }
    if (auto?.enabled && auto.status === 'cap_reached') {
      return {
        kind: 'balance_low',
        dismissKey,
        tone: 'warning',
        title,
        body: trBilling('balanceLow.autoCapReached', { usd }),
        actions: [USAGE_ACTIONS.addFunds, USAGE_ACTIONS.manageAutoTopUp],
      };
    }
    return {
      kind: 'balance_low',
      dismissKey,
      tone: 'warning',
      title,
      body: fundsOnly('manageAutoTopUp') ? tr('balanceLow.bodyFundsOnly', { usd }) : trBilling('balanceLow.body', { usd }),
      actions: [USAGE_ACTIONS.addFunds, USAGE_ACTIONS.setUpAutoTopUp],
    };
  }

  // A healthy wallet just carries Air until the refill: no bar (ENG-4188).
  if (freeInUse && f.out && balanceCarries) return null;

  // Only a read that says nothing about the wallet gets here (no balance and no
  // `walletCanConsume`), so the note names no wallet figure: an empty wallet
  // stopped above, a short one said so, and one that carries the next task
  // says nothing.
  if (freeInUse && f.out) {
    return {
      kind: 'free_used',
      tone: 'info',
      title: tr('freeUsed.title'),
      body: withResetTime(free, 'freeUsed.body'),
      actions: [...planOffer, USAGE_ACTIONS.viewUsage],
    };
  }

  // The allowance running low is news only once it is nearly gone and the
  // wallet can't carry Air past it (ENG-4208, ENG-4719).
  if (freeInUse && !f.out && allowanceNearlyGone(f) && !balanceCarries) {
    let body = withResetTime(free, 'freeLow.body');
    const actions = [...planOffer, USAGE_ACTIONS.viewUsage];
    // A member, who gets no Add funds, is asked to get an admin to add them.
    const member = asksAdmin ? 'Member' : '';
    if (balanceEmpty) {
      body += ` ${tr(`balanceEmptySentence${member}`)}`;
      actions.push(USAGE_ACTIONS.addFunds);
    } else if (balanceUsable) {
      // Past the return above, a usable balance is under the line: say how
      // much cash is left, since that is what runs out next.
      body += ` ${tr(`freeLow.balanceLowToo${member}`, { usd })}`;
      actions.push(USAGE_ACTIONS.addFunds);
    }
    return {
      kind: 'free_low',
      tone: 'warning',
      // Stepped like the balance: closing this at 10% left asks again at 5%.
      dismissKey: `free_low:${freeDismissStep(f.fractionLeft)}`,
      title: tr('percentLeft', { percent: formatPercentShort(f.fractionLeft) }),
      body,
      actions,
    };
  }

  // Nothing is wrong, so the bar says nothing (ENG-4719). The standing
  // allowance figure is gone for everyone, including a free user with an
  // empty wallet: with room left they keep working, and Settings → Usage
  // still shows where the allowance stands.
  return null;
}

/* Which window the copy names: the session limit ("5h") or the weekly one ("7d"). */
const windowName = (w: string) => (w === '7d' ? '7d' : '5h');

/* The bar for a paid plan: a used-up window first (work on the plan has
   stopped), then a window at PLAN_WINDOW_NEARLY_GONE_PERCENT or more. Silent
   whenever the wallet carries the next task (ENG-4719): the plan running out
   then changes nothing the subscriber must act on. Nothing at rest: the
   meters live in Settings → Usage. No dollar or token figure, ever: only the
   share of the window and when it frees up. Inside the mobile app the bar still says
   how full a window is and when it resets, but it names no wallet and offers
   no action (see billingLinks). */
function planWindowWarning(plan: SubscriptionPlan, { balanceUsable: walletUsable, balanceCarries: walletCarries = false, walletEmpty = false, asksAdmin = false, asksOwner = false }: { balanceUsable: boolean; balanceCarries?: boolean; walletEmpty?: boolean; asksAdmin?: boolean; asksOwner?: boolean }): ComposerWarning | null {
  // Someone asked to get an owner who may add funds themselves keeps Add funds, so the ask leaves funds out.
  const fundsInAsk = walletEmpty && (!asksOwner || asksAdmin);
  const trBilling: Translate = (key, vars) => tr(billingCopyKey(key, { asksAdmin }), vars);
  // Balance use off (ENG-4707): the wallet never pays past the plan, whatever it holds.
  const balanceOff = plan.useBalanceBeyondPlan === false;
  // Known on: the wallet copy states it; unknown: it says it depends on the setting.
  const walletKey = (key: string) => (plan.useBalanceBeyondPlan === true ? key : `${key}IfOn`);
  const balanceUsable = walletUsable && !balanceOff;
  if (walletCarries && !balanceOff) return null;
  const { exhausted, warning: warm } = windowState(plan);
  const warning = warm && warm.percentUsed >= PLAN_WINDOW_NEARLY_GONE_PERCENT ? warm : null;
  const sells = offersBilling();
  const upgradeTier = nextUpgradeTier(plan.tier);
  const upgrade = upgradeTier ? [upgradeAction(upgradeTier)] : [];
  const offer = (actions: UsageAction[]) => (sells ? actions : []);
  const resets = (time: string | null) => (time ? tr('resetsAt', { time }) : '');
  // Limits roll rather than reset on a day, which is why the time above varies.
  const withRolling = (body: string, vars: Record<string, unknown>) => [body, tr('window.rolling', vars)].filter(Boolean).join(' ');
  if (exhausted) {
    const time = formatResetTime(exhausted.resetsAt);
    const vars = { window: windowName(exhausted.window), time: time || '' };
    if (balanceUsable) {
      return {
        kind: 'window_on_wallet',
        tone: 'warning',
        dismissKey: `window_on_wallet:${exhausted.window}`,
        title: tr('window.usedUpTitle', vars),
        body: withRolling(sells
          ? (time ? tr(walletKey('window.onWalletWithTime'), vars) : tr(walletKey('window.onWallet'), vars))
          : resets(time), vars),
        actions: offer([USAGE_ACTIONS.viewUsage, ...upgrade]),
      };
    }
    if (balanceOff && sells) {
      return {
        kind: 'window_exhausted',
        tone: 'danger',
        title: tr('window.usedUpTitle', vars),
        // An empty wallet needs funds as well as the setting.
        body: withRolling(time
          ? tr(`${fundsInAsk ? 'window.pausedBalanceOffFundsWithTime' : 'window.pausedBalanceOffWithTime'}${asksOwner ? 'Member' : ''}`, vars)
          : tr(`${fundsInAsk ? 'window.pausedBalanceOffFunds' : 'window.pausedBalanceOff'}${asksOwner ? 'Member' : ''}`, vars), vars),
        actions: [USAGE_ACTIONS.turnOnBalanceUse, ...(walletEmpty ? [USAGE_ACTIONS.addFunds] : []), ...upgrade],
      };
    }
    return {
      kind: 'window_exhausted',
      tone: 'danger',
      title: tr('window.usedUpTitle', vars),
      body: withRolling(time ? trBilling('window.pausedWithTime', vars) : trBilling('window.paused', vars), vars),
      actions: offer([USAGE_ACTIONS.addFunds, ...upgrade]),
    };
  }
  if (warning) {
    const time = formatResetTime(warning.resetsAt);
    // The share left, as every usage surface says it; auth's percent_used is whole and rounded down.
    const vars = { window: windowName(warning.window), percent: `${Math.max(0, 100 - Math.round(warning.percentUsed))}%`, time: time || '' };
    let body: string;
    if (!balanceUsable) body = time ? tr('window.lowThenPauseWithTime', vars) : tr('window.lowThenPause', vars);
    else if (sells) body = time ? tr(walletKey('window.lowThenWalletWithTime'), vars) : tr(walletKey('window.lowThenWallet'), vars);
    else body = resets(time);
    return {
      kind: 'window_low',
      tone: 'warning',
      // Stepped like the free allowance: closing it at 80% asks again at 90%.
      dismissKey: `window_low:${warning.window}:${windowWarnStep(warning.percentUsed)}`,
      title: tr('window.lowTitle', vars),
      body: withRolling(body, vars),
      actions: offer([USAGE_ACTIONS.viewUsage, ...upgrade]),
    };
  }
  return null;
}

/** The read the next `usageTransitions` call compares against. A failed read keeps the
 *  last known one; no read yet (account or org switch) or signing out clears it. */
export function usageBaseline<H, R extends { reachable?: boolean; noAccount?: boolean }>(held: H, read: R | null | undefined): H | R | null {
  return !read || read.reachable || read.noAccount ? read ?? null : held;
}

/**
 * What changed between two usage reads that a running task should hear about.
 * Returns alert descriptors for ChatView's `usage_notice` messages.
 *
 * @param opts.model  the running task's pick (id, catalog option, or null for
 *                    the router). A task on an explicit paid model was on the
 *                    balance all along, so the free tokens running out is not
 *                    its news.
 * @param opts.providerType  the planning provider. The poll keeps running on a
 *                    BYOK provider because it is keyed on the MindsHub sign-in,
 *                    but a task billing someone else's key never spends these
 *                    tokens, so an account-wide change is not its news either.
 *                    Same gate `deriveComposerWarning` applies to the bar.
 * @param opts.coveredByTier  the cheapest plan covering the task's model, or
 *                    null when unknown. A task on a model its Plus or Pro plan
 *                    does not cover bills the wallet from the start, so the
 *                    plan's windows are not its news. Without a paid plan, a
 *                    task on a model the Free tier covers spends the free
 *                    tokens as an Air task does. Same gates the bar uses.
 *
 * On Plus or Pro no task spends a free allowance, whatever its pick: auth's
 * `/me` serves the plan's own windows in the flat allowance fields that
 * cowork-server relays as `freeTokens`, so that figure moving is the plan's
 * windows moving, and the window kinds below already say so.
 */
export function usageTransitions(prev: UsageRead | null | undefined, next: UsageRead | null | undefined, {
  model: modelIn = null, providerType = 'minds-cloud', coveredByTier = null,
}: UsageWarningOptions = {}): UsageTransition[] {
  if (!prev?.reachable || !next?.reachable) return [];
  if (providerType && providerType !== 'minds-cloud') return [];
  const out: UsageTransition[] = [];
  const before = freeState(prev.freeTokens);
  const after = freeState(next.freeTokens);
  const planBefore = planOf(prev);
  const planAfter = planOf(next);
  const spendsFree = !isPaidPlan(planAfter)
    && !isExplicitPaidModel(pickedModelId(modelIn), coveredByTier, planAfter);
  // A task on a healthy wallet keeps going on it; that is not news (ENG-4188).
  // "Now using your balance" is true only of a wallet that may pay. The read
  // says a wallet cannot pay through `isWalletEmpty`, which prefers
  // `walletCanConsume`, or through a balance that holds nothing. cowork-server's
  // `MindsHubUsageView` (`cowork/schemas/mindshub_usage.py`, built by
  // `parse_usage` in `cowork/services/mindshub_usage.py`) sends no balance when
  // the wallet read fails or the caller may not see the wallet, as for a member
  // without billing access, and still carries `walletCanConsume` from `/me`
  // then: a wallet that can pay carries the task, like a healthy balance, and
  // says nothing. Only a read with neither leaves the wallet unknown, and the
  // notice stands. A wallet that cannot pay gets the stop card instead, once
  // the next call is refused.
  const walletMayPay = !isWalletEmpty(next) && (!next.balance || isBalanceUsable(next.balance));
  if (!before.out && after.out && spendsFree && !walletCarriesNextTask(next) && walletMayPay) {
    out.push({ kind: 'free_used', resetsAt: next.freeTokens?.resetsAt || null });
  }
  // A long task can drain the allowance without the composer bar ever being
  // looked at, so the bar's rule is this task's rule too (ENG-4719): speak once
  // the allowance is nearly gone and the wallet can't carry Air past it, then
  // again at each deeper step. Both reads have to be a capped grant, or a grant
  // arriving mid-task would read as one draining, and `free_used` above owns
  // the last step so reaching zero says the allowance is gone, not low.
  const nearlyGoneNow = !after.out && after.fractionLeft !== null && allowanceNearlyGone(after);
  // A read with no fraction (no grant, uncapped) neither crosses in nor steps
  // down: `freeDismissStep` reads it as the deepest step already.
  const crossedIn = before.fractionLeft !== null && !allowanceNearlyGone(before);
  const steppedDown = freeDismissStep(after.fractionLeft) > freeDismissStep(before.fractionLeft);
  if (nearlyGoneNow && (crossedIn || steppedDown)
      && spendsFree && !walletCarriesNextTask(next)) {
    out.push({
      kind: 'free_low',
      fractionLeft: after.fractionLeft,
      resetsAt: next.freeTokens?.resetsAt || null,
    });
  }
  // Plus and Pro (ENG-4186): a window nearly gone, or filling up, during this
  // task. Both reads must carry the paid plan, or a plan arriving mid-task
  // would read as a window filling. The plan must cover the task's model, or
  // the task was on the wallet all along. Like the bar, silent while the wallet
  // carries the next task (ENG-4719).
  const balanceOff = planAfter?.useBalanceBeyondPlan === false;
  if (isPaidPlan(planBefore) && isPaidPlan(planAfter) && tierCovers(planAfter.tier, coveredByTier)
      && (balanceOff || !walletCarriesNextTask(next))) {
    const prior = new Map(planBefore.windows.map((w) => [w.window, w]));
    for (const w of planAfter.windows) {
      const was = prior.get(w.window);
      if (!was) continue;
      if (was.percentUsed < 100 && w.percentUsed >= 100) {
        out.push({
          kind: 'window_exhausted',
          window: w.window,
          resetsAt: w.resetsAt,
          onWallet: !balanceOff && isBalanceUsable(next.balance),
          // Unknown setting: the line says the wallet pays only if balance use is on.
          walletIfOn: planAfter.useBalanceBeyondPlan == null,
        });
      } else if (w.percentUsed < 100 && w.percentUsed >= PLAN_WINDOW_NEARLY_GONE_PERCENT
          && (was.percentUsed < PLAN_WINDOW_NEARLY_GONE_PERCENT || windowWarnStep(w.percentUsed) > windowWarnStep(was.percentUsed))) {
        out.push({ kind: 'window_low', window: w.window, percentUsed: w.percentUsed, resetsAt: w.resetsAt });
      }
    }
  }
  if (prev.autoTopUp?.status !== 'payment_failed' && next.autoTopUp?.status === 'payment_failed') {
    out.push({ kind: 'auto_top_up_failed' });
  }
  return out;
}
