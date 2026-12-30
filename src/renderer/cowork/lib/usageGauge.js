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
import { balanceCarriesNextTask, balanceKnownEmpty, formatResetTime, isBalanceEmpty, walletCanPay } from './usageWarnings';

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
  return [{ window: 'allowance', fractionLeft: shownFraction(Math.min(1, remaining / free.limit)), resetsAt: free.resetsAt || null }];
}

/* The share as the label shows it (`formatPercentShort`: whole percents, with
   a tenth kept only below 1% and above 99%), so the colour and the time are
   decided on the same number the person reads: 20.4% left reads "20%" and is
   amber, never "20%" and calm. */
function shownFraction(fraction) {
  const pct = fraction * 100;
  if ((pct > 0 && pct < 1) || (pct > 99 && pct < 100)) return Math.round(pct * 10) / 1000;
  return Math.round(pct) / 100;
}

/* The limit that runs out first. A tie keeps auth's order (5-hour first), so
   the label doesn't change while both are untouched; only when both are used
   up does the one that frees up later win, since it keeps the person waiting. */
function tightestOf(limits) {
  return limits.reduce((worst, limit) => {
    if (!worst || limit.fractionLeft < worst.fractionLeft) return limit;
    if (limit.fractionLeft === worst.fractionLeft && limit.fractionLeft <= 0
      && (limit.resetsAt || '') > (worst.resetsAt || '')) return limit;
    return worst;
  }, null);
}

/* Whether the allowance in force covers the pick. Air always runs on it first,
   and so does a router pick whose model isn't known. On Plus and Pro an
   unknown coverage counts as covered, as everywhere else that reads
   `tierCovers`; on Free only a model whose cheapest tier is Free is covered. */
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

/* Empty by auth's flags, or by a figure of zero whose flags have not caught up. */
function readsEmpty(balance) {
  return isBalanceEmpty(balance) || (balance?.usd != null && Number(balance.usd) <= 0);
}

function balanceToneOf(usage) {
  if (readsEmpty(usage.balance) || !walletCanPay(usage)) return 'danger';
  if (usage.balance && !balanceCarriesNextTask(usage.balance, usage.autoTopUp)) return 'warn';
  return 'ok';
}

/**
 * @param usage the `/hub/usage/` view: null before the first read, `{ reachable: false }` when there is none
 * @param opts.providerType the planning provider; anything but MindsHub spends no MindsHub usage
 * @param opts.model the pick the next task sends with (id or catalog option), or null for the default
 * @param opts.coveredByTier the cheapest plan that covers that pick, or null when unknown
 * @param opts.viaRouter the pick is Model Router, and `model` is what it resolved to
 * @param opts.models in place of `model`, every model the next run sends with
 *   (both sides of a comparison), each `{ id, coveredByTier }`
 * @param opts.now the clock, for dropping a time that has passed
 * @returns null for no gauge, `{ state: 'loading' }`, or the gauge's state
 */
export function deriveUsageGauge(usage, { providerType = 'minds-cloud', model = null, coveredByTier = null, viaRouter = false, models = null, now = new Date() } = {}) {
  // An own model key spends no MindsHub usage: no gauge, not even a loading one.
  if (providerType && providerType !== 'minds-cloud') return null;
  if (usage === null || usage === undefined) return { state: 'loading' };
  if (!usage.reachable) return null;

  const plan = planOf(usage);
  const paid = isPaidPlan(plan);
  const noAllowance = !paid && usage.freeTokens?.limit === 0;
  const windows = noAllowance ? [] : limitsOf(usage, plan).sort((a, b) => ORDER.indexOf(a.window) - ORDER.indexOf(b.window));
  const tightest = tightestOf(windows);
  // Balance use off (ENG-4707): past the plan, the balance never pays.
  const balanceUseOff = paid && plan.useBalanceBeyondPlan === false;
  const canPay = !balanceUseOff && walletCanPay(usage);
  // A read that says nothing about the wallet is not an empty one.
  const cantPayKnown = balanceUseOff || balanceKnownEmpty(usage) || (!canPay && readsEmpty(usage.balance));
  // A comparison can run one model on both sides: it is still one model.
  const picks = models?.length ? models.filter((p, i) => models.findIndex((q) => q.id === p.id) === i) : [{ id: pickedModelId(model), coveredByTier }];
  // With a balance known not to pay, the router's next task falls back to a model
  // the allowance covers, so only an explicit pick is left stuck outside it. A
  // comparison's models are explicit picks, even with the composer on the router.
  const fallsBack = viaRouter && !models?.length && !canPay && cantPayKnown;
  const paidModels = noAllowance || fallsBack ? [] : picks.filter((p) => !allowanceCovers(p.id, p.coveredByTier, plan)).map((p) => p.id);
  // A comparison may run one model on the allowance and the other on the
  // balance: the limits still apply, and the balance pays for the other side.
  const covered = !noAllowance && paidModels.length < picks.length;
  const mixed = covered && paidModels.length > 0;
  const spent = !!tightest && tightest.fractionLeft <= 0;
  // A task needs room in every limit, so one with room waits on a used-up one.
  const limits = spent
    ? windows.map((limit) => (limit.fractionLeft > 0 ? { ...limit, waitingOn: tightest.window } : limit))
    : windows;

  let reason = null;
  if (noAllowance) reason = 'no_allowance';
  else if (!covered) reason = 'outside_plan';
  else if (spent) reason = 'limit_spent';

  const balancePays = reason !== null && canPay;
  const willStop = reason !== null && !canPay;
  // Running out only stops a task when the balance can't take over.
  // A member who may not read the wallet gets auth's yes or no without a
  // figure: a yes means the balance takes over, the same as a figure would.
  const carried = covered && !balanceUseOff && (balanceCarriesNextTask(usage.balance, usage.autoTopUp)
    || (!usage.balance && usage.walletCanConsume === true));
  // A limit the next task does not draw on (a model outside the plan) is never
  // the warning, and nor is a used-up one the balance carries on past.
  const limitTone = !tightest ? 'ok'
    : reason === 'outside_plan' || (balancePays && spent) ? 'quiet'
      : limitToneOf(tightest.fractionLeft, { carried });
  // Neither funded nor known empty, as after a failed account read: no alarm about the balance.
  const balanceUnknown = !canPay && !cantPayKnown;
  const balanceTone = balanceUseOff ? 'danger' : balanceUnknown ? 'quiet' : balanceToneOf(usage);
  // A used-up limit is known whatever the balance is, so it keeps its own colour then.
  const tone = reason === null || (reason === 'limit_spent' && balanceUnknown) ? limitTone : balanceTone;
  const time = tightest && tightest.fractionLeft <= GAUGE_LOW_FRACTION ? formatResetTime(tightest.resetsAt, now) : null;

  return {
    state: 'ready',
    mode: noAllowance ? 'balance' : 'limits',
    tier: plan?.tier ?? 'free',
    // The balance is the source only while it actually pays; a task that will
    // stop is still on the allowance it ran out of.
    source: balancePays || noAllowance ? 'balance' : mixed && reason === null ? 'mixed' : paid ? 'plan' : 'free',
    limits,
    tightest,
    reason,
    balancePays,
    willStop,
    balanceUseOff,
    // The models the balance pays for, or would if it could.
    paidModels,
    // In a mixed run, the models the allowance or plan covers.
    coveredModels: mixed ? picks.map((p) => p.id).filter((id) => !paidModels.includes(id)) : [],
    mixed,
    // Nothing pays, and the read says so: the wallet is known empty, or balance use is off.
    cantPayKnown,
    balanceUnknown,
    // One side of a mixed run can't start while the other still can. With a
    // used-up limit neither side runs: that is a full stop, not a mixed one.
    mixedBlocked: mixed && !spent && !canPay && cantPayKnown,
    // The "$" badge's colour: how the balance stands, whatever the limits say.
    badgeTone: balanceTone,
    tone,
    limitTone,
    showTime: !!time,
    time,
    balance: usage.balance ? { usd: Number(usage.balance.usd) || 0, empty: readsEmpty(usage.balance) } : null,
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
