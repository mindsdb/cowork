// The usage gauge in the left rail: what it shows for one usage read and the
// model the next task will send with.
//
// Pure. Input is the `/hub/usage/` view (hooks/useHubUsage) and the pick.
// Every allowance is a share left and a time, never tokens or dollars; only
// the balance is shown in dollars.
//
// The ring answers "what pays for my next task?". In `limits` mode it shows
// the limit closest to running out. When the balance pays instead (a model the
// allowance does not cover, a used-up limit the balance carries on past, or an
// account with no allowance at all) it says so with `balancePays`. Colour
// means "the next task is likely to stop", as the banners above the composer
// do: a limit running low is amber or red only when nothing would take over.

import { MINDSHUB_AIR_MODEL_ID, MODEL_ROUTER_ID } from './modelCatalog';
import { isPaidPlan, planOf, tierCovers } from './subscriptionPlan';
import { balanceCarriesNextTask, formatResetTime, isBalanceEmpty, walletCanPay } from './usageWarnings';

/* At or below this share left, the limit is getting low: amber, with a time. */
export const GAUGE_LOW_FRACTION = 0.2;
/* At or below this share left, red. */
export const GAUGE_CRITICAL_FRACTION = 0.1;

const ORDER = ['5h', '7d', 'allowance'];

function pickedModelId(model) {
  return typeof model === 'string' ? model : model?.id ?? null;
}

/* The limits the read carries, 5-hour first. A plan's windows when it sends
   them, Free's included; otherwise the one figure every read carries for the
   allowance in force (an auth that predates Free's windows, or a read with no
   plan block). */
function limitsOf(usage, plan) {
  if (plan?.windows?.length) {
    return plan.windows.map((w) => ({
      window: w.window,
      fractionLeft: Math.max(0, Math.min(1, (100 - w.percentUsed) / 100)),
      resetsAt: w.resetsAt,
    }));
  }
  const free = usage.freeTokens;
  if (!free || !(free.limit > 0)) return [];
  const remaining = Math.max(0, Number(free.remaining) || 0);
  return [{ window: 'allowance', fractionLeft: Math.min(1, remaining / free.limit), resetsAt: free.resetsAt || null }];
}

/* The limit that runs out first. A tie goes to the one that frees up later,
   since that one keeps the person waiting longer. */
function tightestOf(limits) {
  return limits.reduce((worst, limit) => {
    if (!worst || limit.fractionLeft < worst.fractionLeft) return limit;
    if (limit.fractionLeft === worst.fractionLeft && (limit.resetsAt || '') > (worst.resetsAt || '')) return limit;
    return worst;
  }, null);
}

/* Whether the allowance in force covers the pick. Air, the router and no pick
   always run on it first. On Plus and Pro an unknown coverage counts as
   covered, as everywhere else that reads `tierCovers`; on Free only a model
   whose cheapest tier is Free is covered. */
function allowanceCovers(model, coveredByTier, plan) {
  const id = pickedModelId(model);
  if (!id || id === MODEL_ROUTER_ID || id === MINDSHUB_AIR_MODEL_ID) return true;
  return isPaidPlan(plan) ? tierCovers(plan.tier, coveredByTier) : coveredByTier === 'free';
}

function limitToneOf(fractionLeft, { carried }) {
  if (carried) return 'ok';
  if (fractionLeft <= GAUGE_CRITICAL_FRACTION) return 'danger';
  if (fractionLeft <= GAUGE_LOW_FRACTION) return 'warn';
  return 'ok';
}

function balanceToneOf(usage) {
  if (isBalanceEmpty(usage.balance) || !walletCanPay(usage)) return 'danger';
  if (usage.balance && !balanceCarriesNextTask(usage.balance, usage.autoTopUp)) return 'warn';
  return 'ok';
}

/**
 * @param usage the `/hub/usage/` view: null before the first read, `{ reachable: false }` when there is none
 * @param opts.providerType the planning provider; anything but MindsHub spends no MindsHub usage
 * @param opts.model the pick the next task sends with (id or catalog option), or null for the default
 * @param opts.coveredByTier the cheapest plan that covers that pick, or null when unknown
 * @param opts.now the clock, for dropping a time that has passed
 * @returns null for no gauge, `{ state: 'loading' }`, or the gauge's state
 */
export function deriveUsageGauge(usage, { providerType = 'minds-cloud', model = null, coveredByTier = null, now = new Date() } = {}) {
  if (usage === null || usage === undefined) return { state: 'loading' };
  if (!usage.reachable) return null;
  if (providerType && providerType !== 'minds-cloud') return null;

  const plan = planOf(usage);
  const paid = isPaidPlan(plan);
  const noAllowance = !paid && usage.freeTokens?.limit === 0;
  const limits = noAllowance ? [] : limitsOf(usage, plan).sort((a, b) => ORDER.indexOf(a.window) - ORDER.indexOf(b.window));
  const tightest = tightestOf(limits);
  const canPay = walletCanPay(usage);
  const covered = !noAllowance && allowanceCovers(model, coveredByTier, plan);
  const spent = !!tightest && tightest.fractionLeft <= 0;

  let reason = null;
  if (noAllowance) reason = 'no_allowance';
  else if (!covered) reason = 'outside_plan';
  else if (spent) reason = 'limit_spent';

  const balancePays = reason !== null && canPay;
  const willStop = reason !== null && !canPay;
  // Running out only stops a task when the balance can't take over.
  const carried = covered && balanceCarriesNextTask(usage.balance, usage.autoTopUp);
  // A limit the next task does not draw on (a model outside the plan) is never
  // the warning, and nor is a used-up one the balance carries on past.
  const limitTone = !tightest ? 'ok'
    : reason === 'outside_plan' || (balancePays && spent) ? 'quiet'
      : limitToneOf(tightest.fractionLeft, { carried });
  const tone = reason !== null ? balanceToneOf(usage) : limitTone;
  const time = tightest && tightest.fractionLeft <= GAUGE_LOW_FRACTION ? formatResetTime(tightest.resetsAt, now) : null;

  return {
    state: 'ready',
    mode: noAllowance ? 'balance' : 'limits',
    tier: plan?.tier ?? 'free',
    // The balance is the source only while it actually pays; a task that will
    // stop is still on the allowance it ran out of.
    source: balancePays || noAllowance ? 'balance' : paid ? 'plan' : 'free',
    limits,
    tightest,
    reason,
    balancePays,
    willStop,
    tone,
    limitTone,
    showTime: !!time,
    time,
    balance: usage.balance ? { usd: Number(usage.balance.usd) || 0, empty: isBalanceEmpty(usage.balance) } : null,
  };
}

/**
 * The model the gauge reads: what the screen on show will send with.
 *
 * In Code, the open Code task's model, but only while that task is on screen:
 * the new-task and management screens keep the last task selected, and read
 * the default instead. In chat, the open task's model on a task, and the
 * composer's own pick everywhere else (Home, Projects).
 */
export function gaugeModelId({ code, codeTaskOnScreen, codeTaskModel, codeDefaultModel, route, taskModel, composerModel }) {
  const id = (m) => (typeof m === 'string' ? m : m?.id ?? null);
  if (code) return (codeTaskOnScreen && codeTaskModel) || codeDefaultModel || null;
  return id(route === 'task' ? taskModel : composerModel);
}
