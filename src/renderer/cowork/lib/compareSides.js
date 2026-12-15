// Decisions behind the Compare models screen, kept out of React so they can be
// tested directly. A "side" is one model's conversation; a "turn" is one user
// message and whatever the agent answered to it.

import { offeredModels } from './modelPickerOptions';
import { offersBilling } from './billingLinks';
import { budgetScopeOf } from './budgetScope';
import i18n from '../../lib/i18n';

/* User-facing copy, translated when it is read (never at import). */
const tr = (key, vars) => i18n.t(`messages.compare.${key}`, { ns: 'projects', ...vars });

export const SIDE_LABELS = ['a', 'b'];

/**
 * Whether this build offers Compare Models: always with the platform UI, and
 * elsewhere only under the operator's model picker with at least one model it
 * offers, as the composer shows its own picker. With the picker off every
 * question runs on the operator's models, so nothing may offer a model choice.
 */
export function compareAvailable({ platformUi, pickerMode, models = [], modelEnabled = {} }) {
  if (platformUi) return true;
  if (pickerMode === 'off') return false;
  return offeredModels(models, modelEnabled).length > 0;
}

const FAILED_ROLES = new Set(['error', 'provider_required']);

/** Failures that mean the account could not pay for the turn, not that the
 *  model did badly: the paid balance ran out, the free allowance did, a
 *  spending budget stopped paid models, or, on Plus or Pro with an empty
 *  wallet, a plan window ran out or the plan does not cover the model. */
export const CREDIT_FAILURE_CODES = new Set([
  'token_limit',
  'included_allowance_exhausted',
  'budget_exceeded',
  'window_allowance_exhausted',
  'model_not_in_tier',
]);

export function isCreditFailure(turn) {
  return turn?.reply === 'failed' && CREDIT_FAILURE_CODES.has(turn.failureCode);
}

/**
 * Split a side's messages into turns.
 *
 * `reply` is 'running' while the side is still answering, 'done' once an
 * answer landed, 'failed' when the turn ended in an error card, and 'none' for
 * a turn that ended with nothing (a cancelled send).
 */
export function turnsOf(messages = []) {
  const turns = [];
  for (const message of messages || []) {
    if (!message) continue;
    if (message.role === 'user') {
      turns.push({
        text: typeof message.content === 'string' ? message.content : '',
        userAt: message.created_at || null,
        reply: 'none',
        replyAt: null,
        failureCode: null,
        budgetScope: null,
        balanceUse: null,
      });
      continue;
    }
    const turn = turns[turns.length - 1];
    if (!turn) continue;
    if (message.role === '_streaming') {
      turn.reply = 'running';
    } else if (message.role === 'assistant') {
      turn.reply = 'done';
      turn.replyAt = message.created_at || turn.replyAt;
    } else if (FAILED_ROLES.has(message.role)) {
      turn.reply = 'failed';
      turn.replyAt = message.created_at || turn.replyAt;
      turn.failureCode = message.code || null;
      turn.budgetScope = message.budgetScope || null;
      // 'off' when a plan stop happened only because balance use is off (ENG-4707).
      turn.balanceUse = message.balanceUse === 'off' ? 'off' : null;
    }
  }
  return turns;
}

/**
 * The first turn at which the two sides stop having been asked the same thing,
 * or null while every turn so far went to both. A follow-up sent to one side
 * shows up here as a turn the other side lacks, or asked differently.
 */
export function divergedAt(aTurns = [], bTurns = []) {
  const shared = Math.min(aTurns.length, bTurns.length);
  for (let i = 0; i < shared; i += 1) {
    if (aTurns[i].text !== bTurns[i].text) return i;
  }
  return aTurns.length === bTurns.length ? null : shared;
}

const FINISHED = new Set(['done', 'failed']);

/**
 * The latest turn both sides were asked and both have finished, or null.
 * Stops at the point the sides diverged: after it, the two are no longer
 * answering the same question.
 */
export function latestSharedTurn(aTurns = [], bTurns = []) {
  const diverged = divergedAt(aTurns, bTurns);
  const limit = diverged === null ? Math.min(aTurns.length, bTurns.length) : diverged;
  for (let i = limit - 1; i >= 0; i -= 1) {
    if (FINISHED.has(aTurns[i].reply) && FINISHED.has(bTurns[i].reply)) return i;
  }
  return null;
}

/**
 * The turn a "which was better?" verdict applies to, or null. It is the latest
 * shared turn, unless a side ran out of credits on it: that side never got to
 * answer, so the turn says nothing about the model and is not offered. An
 * earlier turn is not offered in its place -- asking about turn 1 under a turn
 * 2 that failed would read as a question about the wrong turn.
 */
export function judgeableTurn(aTurns = [], bTurns = []) {
  const turn = latestSharedTurn(aTurns, bTurns);
  if (turn === null) return null;
  if (isCreditFailure(aTurns[turn]) || isCreditFailure(bTurns[turn])) return null;
  return turn;
}

/**
 * Why the latest shared turn cannot be judged, or null when it can (or there
 * is none). Names the side by its model.
 */
export function unjudgeableReason(aTurns = [], bTurns = [], names = { a: 'A', b: 'B' }) {
  const turn = latestSharedTurn(aTurns, bTurns);
  if (turn === null) return null;
  const sides = { a: aTurns[turn], b: bTurns[turn] };
  const out = ['a', 'b'].filter((l) => isCreditFailure(sides[l]));
  if (out.length === 0 || !offersBilling()) return null;
  // Credits do not lift a budget, so a budget stop is never called running out of credits.
  const budget = out.every((l) => sides[l].failureCode === 'budget_exceeded');
  // Both sides name one budget only when they agree on whose it is.
  const scopes = new Set(out.map((l) => budgetScopeOf(sides[l].budgetScope)));
  const scope = scopes.size === 1 ? [...scopes][0] : 'other';
  // A plan stop with balance use off isn't running out of credits either (ENG-4707).
  if (out.every((l) => sides[l].balanceUse === 'off')) {
    return out.length === 2 ? tr('unjudgeable.bothPlanLimit') : tr('unjudgeable.onePlanLimit', { name: names[out[0]] });
  }
  if (out.length === 2) return budget ? tr('unjudgeable.bothBudget', { scope }) : tr('unjudgeable.both');
  return budget ? tr('unjudgeable.oneBudget', { name: names[out[0]], scope }) : tr('unjudgeable.one', { name: names[out[0]] });
}

/** How long a finished turn took, in ms, or null when either end is unknown. */
export function turnDurationMs(turn) {
  if (!turn?.userAt || !turn?.replyAt) return null;
  const start = Date.parse(turn.userAt);
  const end = Date.parse(turn.replyAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

/** Sum of the durations that are known, and how many turns contributed. */
export function totalDurationMs(turns = []) {
  let total = 0;
  let counted = 0;
  for (const turn of turns) {
    const ms = turnDurationMs(turn);
    if (ms !== null) {
      total += ms;
      counted += 1;
    }
  }
  return { total, counted };
}

/**
 * A continued side keeps talking in its real project, but the comparison shows
 * only what was compared: the first `turnCount` turns and their replies.
 */
export function messagesUpToTurn(messages = [], turnCount) {
  if (turnCount === null || turnCount === undefined) return messages;
  let seen = 0;
  const out = [];
  for (const message of messages) {
    if (message?.role === 'user') {
      if (seen === turnCount) break;
      seen += 1;
    }
    out.push(message);
  }
  return out;
}

/**
 * Which sides a message goes to. `target` is 'both', 'a' or 'b'. A continued
 * side is no longer part of the comparison, and a side that is still answering
 * cannot take a message; both are left out, so the caller can tell the user
 * which side it skipped.
 */
export function sendTargets(target, sides = {}) {
  const wanted = target === 'a' || target === 'b' ? [target] : SIDE_LABELS;
  return wanted.filter((label) => {
    const side = sides[label];
    return side && !side.continued && !side.busy;
  });
}

/** The first line of a prompt, shortened, for the comparison's title. */
export function titleFromPrompt(text, max = 80) {
  const line = String(text || '').trim().split('\n')[0].trim();
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1).trimEnd()}…`;
}

/** "12s", "3m 04s", "1h 02m" -- a duration short enough for a pane header. */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/**
 * What each side is called wherever a person picks between them: its model's
 * name. Letters would make them translate back to models in their head. Two
 * sides on the same model are told apart by effort, and by letter only when
 * even that is the same.
 */
export function sideNames(a = {}, b = {}) {
  const nameA = a.name || 'A';
  const nameB = b.name || 'B';
  if (nameA !== nameB) return { a: nameA, b: nameB };
  if (a.effort && b.effort && a.effort !== b.effort) {
    return { a: `${nameA} · ${a.effort}`, b: `${nameB} · ${b.effort}` };
  }
  return { a: `${nameA} (A)`, b: `${nameB} (B)` };
}

export const VERDICT_ORDER = ['a', 'b', 'tie', 'neither'];

/** An option in "Which answer was better?": the model's name, or a non-answer. */
export function verdictLabel(winner, names = { a: 'A', b: 'B' }) {
  if (winner === 'a' || winner === 'b') return names[winner];
  if (winner === 'tie') return tr('verdict.tie');
  if (winner === 'neither') return tr('verdict.neither');
  return tr('verdict.none');
}

/**
 * What a side's header says about it, and the tone its status dot takes.
 * A continued side is no longer part of the comparison, whatever it is doing
 * in its project now.
 */
export function sideStatus(turns = [], { busy = false, continued = false } = {}) {
  if (continued) return { tone: 'muted', label: tr('status.continued') };
  if (busy) return { tone: 'working', label: tr('status.working') };
  const last = turns[turns.length - 1];
  if (!last) return { tone: 'muted', label: tr('status.waiting') };
  if (last.reply === 'running') return { tone: 'working', label: tr('status.working') };
  if (last.reply === 'done') return { tone: 'done', label: tr('status.done') };
  if (isCreditFailure(last)) {
    if (!offersBilling()) return { tone: 'failed', label: tr('status.stopped') };
    if (last.balanceUse === 'off') return { tone: 'failed', label: tr('status.planLimit') };
    return { tone: 'failed', label: last.failureCode === 'budget_exceeded' ? tr('status.budgetReached') : tr('status.outOfCredits') };
  }
  if (last.reply === 'failed' && last.failureCode === 'rate_limited') return { tone: 'failed', label: tr('status.rateLimited') };
  if (last.reply === 'failed') return { tone: 'failed', label: tr('status.failed') };
  return { tone: 'muted', label: tr('status.stopped') };
}

/**
 * Why the follow-up composer cannot send right now, or null when it can.
 * `canSwitch` is true when picking a different target would let the message
 * go out, so the caller keeps the target picker usable in that case.
 * `starting`: 'loading', 'loadFailed', 'checkFailed', 'sending' or 'firstFailed' while the
 * comparison is not yet past its first prompt; null once it is.
 */
export function composerBlock(target, sides = {}, names = { a: 'A', b: 'B' }, { outOfCredits = [], balanceOff = [], walletEmpty = false, starting = null, asksAdmin = false, asksOwner = false } = {}) {
  // A follow-up must come after the task both sides were given: until both
  // have loaded and the first prompt has gone out to both, nothing else goes.
  if (starting === 'loadFailed') {
    return { message: tr('block.loadFailed'), canSwitch: false };
  }
  if (starting === 'loading') return { message: tr('block.loading'), canSwitch: false };
  if (starting === 'checkFailed') {
    return { message: tr('block.checkFailed'), canSwitch: false, action: 'recheck' };
  }
  if (starting === 'sending') return { message: tr('block.sending'), canSwitch: false };
  if (starting === 'firstFailed') {
    return { message: tr('block.firstFailed'), canSwitch: false };
  }
  // Both sides spend from one wallet, so once one side has stopped for want of
  // credits any follow-up would stop too. Blocks until the account can pay.
  if (outOfCredits.length > 0) {
    if (!offersBilling()) return { message: tr('status.stopped'), canSwitch: false };
    // Every stopped side hit the plan with balance use off (ENG-4707): funds alone won't help.
    if (outOfCredits.every((l) => balanceOff.includes(l))) {
      // An empty wallet needs funds as well as the setting.
      // Someone asked to get an owner who may add funds themselves keeps Add funds, so the ask leaves funds out.
      const funds = walletEmpty && (!asksOwner || asksAdmin) ? 'Funds' : '';
      // Only the plan's owner can turn balance use on: anyone else is asked to
      // get them to, with no button (`askOwner` draws nothing but marks the block final).
      const owner = asksOwner ? 'Member' : '';
      return {
        message: outOfCredits.length === 2
          ? tr(`block.balanceOff${funds}Both${owner}`)
          : tr(`block.balanceOff${funds}One${owner}`, { name: names[outOfCredits[0]] }),
        canSwitch: false,
        action: asksOwner ? 'askOwner' : 'turnOnBalanceUse',
        // A member can't add funds, so they get no Add funds beside the setting.
        ...(walletEmpty && !asksAdmin ? { addFunds: true } : {}),
      };
    }
    // A member can't add funds, so the line asks an admin to and offers no
    // button: `askAdmin` draws nothing, but like any action it marks the block
    // final, so no spinner sits beside it while the other side still runs.
    const member = asksAdmin ? 'Member' : '';
    return {
      message: outOfCredits.length === 2
        ? tr(`block.outOfCreditsBoth${member}`)
        : tr(`block.outOfCreditsOne${member}`, { name: names[outOfCredits[0]] }),
      canSwitch: false,
      action: asksAdmin ? 'askAdmin' : 'addFunds',
    };
  }
  const available = SIDE_LABELS.filter((l) => sides[l] && !sides[l].continued && !sides[l].busy);
  const wanted = target === 'a' || target === 'b' ? [target] : SIDE_LABELS;
  const blocked = wanted.filter((l) => !available.includes(l));
  if (blocked.length === 0) return null;
  const canSwitch = available.length > 0;
  const nameOf = (l) => names[l];
  if (!canSwitch) {
    const working = SIDE_LABELS.filter((l) => sides[l]?.busy && !sides[l]?.continued);
    if (working.length === 2) return { message: tr('block.bothWorking'), canSwitch };
    if (working.length === 1) return { message: tr('block.oneWorking', { name: nameOf(working[0]) }), canSwitch };
    return { message: tr('block.bothContinued'), canSwitch };
  }
  const [side] = blocked;
  const other = nameOf(available[0]);
  if (sides[side]?.continued) {
    return { message: tr('block.sideContinued', { name: nameOf(side), other }), canSwitch };
  }
  return { message: tr('block.sideWorking', { name: nameOf(side), other }), canSwitch };
}

/** The text of the first user message, or '' when there is none yet. */
export function firstUserText(messages = []) {
  const first = (messages || []).find((m) => m?.role === 'user');
  return typeof first?.content === 'string' ? first.content : '';
}

/**
 * The messages with the first user message removed: the comparison's page
 * shows that prompt once, above both sides, instead of in each pane.
 */
export function withoutFirstPrompt(messages = []) {
  const index = (messages || []).findIndex((m) => m?.role === 'user');
  if (index === -1) return messages;
  return [...messages.slice(0, index), ...messages.slice(index + 1)];
}

/** A side still working but silent for this long gets a "no new activity" hint.
 *  The hint only informs: the server ends a turn that stays silent for ten
 *  minutes, and a slow model can still answer before then. */
export const STALL_HINT_MS = 2 * 60 * 1000;

/** How long a working side has been silent, when that is worth saying; else null. */
export function silentFor(lastEventAt, now, threshold = STALL_HINT_MS) {
  if (!Number.isFinite(lastEventAt) || !Number.isFinite(now)) return null;
  const gap = now - lastEventAt;
  return gap >= threshold ? gap : null;
}

const NOTICE_RANK = { danger: 3, warning: 2, info: 1 };

/**
 * Whether a side's credits notice (lib/usageWarnings) means its model cannot
 * run at all: the wallet is empty and nothing else pays for the model, or, on
 * Plus or Pro with an empty wallet, the plan window that covers the model is
 * used up. A window used up while the wallet can pay is `window_on_wallet`,
 * which does not stop the side. With balance use off, a pick outside the plan
 * stops it too, whatever the wallet holds (ENG-4707).
 */
export function noticeStopsSide(notice) {
  return notice?.kind === 'balance_empty' || notice?.kind === 'window_exhausted' || notice?.kind === 'not_in_tier_balance_off';
}

/**
 * One credits notice for a comparison, from the notice each side's model would
 * get on its own (lib/usageWarnings' deriveComposerWarning). The more severe
 * wins; a notice whose tone has no rank is left out. `blocks` is
 * true when either side could not run at all. A low balance carries the reason
 * a comparison feels it first: it runs two models.
 */
export function compareCreditNotice(notices = []) {
  const ranked = notices
    .filter((n) => n && NOTICE_RANK[n.tone])
    .sort((x, y) => NOTICE_RANK[y.tone] - NOTICE_RANK[x.tone]);
  const notice = ranked[0];
  if (!notice) return null;
  const blocks = notices.some(noticeStopsSide);
  const body = notice.kind === 'balance_low'
    ? `${notice.body} ${tr('twiceTheCredits')}`
    : notice.body;
  return { ...notice, body, blocks };
}

/**
 * The history's Turns cell. One number while both sides had the same number
 * of turns; "A / B" once a follow-up went to one side only, so the list shows
 * that the two stopped being the same conversation.
 */
export function turnsLabel(a = 0, b = 0, names = { a: 'A', b: 'B' }) {
  const turnsA = Number(a) || 0;
  const turnsB = Number(b) || 0;
  if (turnsA === turnsB) return { text: String(turnsA), title: undefined };
  return {
    text: `${turnsA} / ${turnsB}`,
    title: tr('turnsTitle', { nameA: names.a, countA: turnsA, nameB: names.b, countB: turnsB }),
  };
}

/**
 * A list-price estimate: "$1.24", "$0.042", "$0.0031". Below a dollar it keeps
 * two significant figures, because comparing two cheap models is the point and
 * "$0.00" next to "$0.00" says nothing. Null when there is no figure.
 */
export function formatEstimate(usd) {
  const n = Number(usd);
  if (usd === null || usd === undefined || !Number.isFinite(n) || n < 0) return null;
  if (n === 0) return '$0';
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${Number(n.toPrecision(2))}`;
}

/** "840", "12.4K", "1.2M". */
export function formatTokens(count) {
  const n = Number(count) || 0;
  if (n < 1000) return String(n);
  const [value, unit] = n < 1_000_000 ? [n / 1000, 'K'] : [n / 1_000_000, 'M'];
  return `${Number(value.toFixed(1))}${unit}`;
}

/** Every token a turn or side processed: full-rate and cached input, cache writes, output. */
export function usageTokens(usage) {
  if (!usage) return 0;
  return (usage.inputTokens || 0) + (usage.outputTokens || 0) + (usage.cachedInputTokens || 0) + (usage.cacheWriteTokens || 0);
}

/**
 * Whether a turn or side carries a list-price figure: a finite
 * `estimatedCostUsd`, which the server leaves null when no call was priced.
 * @param {import('./compareSides').UsageFigures | null | undefined} usage
 * @returns {boolean}
 */
function hasEstimate(usage) {
  return typeof usage?.estimatedCostUsd === 'number' && Number.isFinite(usage.estimatedCostUsd);
}

/**
 * Whether a plan window or the Free allowance covered every call of a turn or
 * side. The server's `GET /comparisons/{id}/usage` counts such calls in
 * `includedCalls` and adds none of them to the tokens, the estimate or
 * `unpricedCalls`. It leaves `estimatedCostUsd` null when no call was priced,
 * so included calls with no unpriced call and no estimate beside them are all
 * the calls there were. A truncated side is never all included: the usage
 * service stopped at its row cap, and a call past the cap may have been paid.
 * A server that predates `includedCalls` sends none, which reads as no
 * included calls.
 * @param {import('./compareSides').UsageFigures | null | undefined} usage
 * @returns {boolean}
 */
export function allCallsIncluded(usage) {
  if (!usage || !(usage.includedCalls > 0) || usage.unpricedCalls > 0 || usage.truncated) return false;
  return !hasEstimate(usage);
}

/**
 * A side's cost as shown: the estimate, plus the caveats that make it a floor.
 * Included calls never make it a floor. Null when the side has no priced call:
 * the usage service had nothing for it (a BYOK model, an older usage service),
 * or the plan covered every call (`allCallsIncluded`).
 * @param {import('./compareSides').SideUsage | null | undefined} usage
 * @returns {import('./compareSides').SideCost | null}
 */
export function sideCost(usage) {
  if (!usage?.available) return null;
  const text = formatEstimate(usage.estimatedCostUsd);
  if (text === null) return null;
  const notes = [];
  if (usage.truncated) notes.push(tr('cost.truncated'));
  if (usage.unpricedCalls) notes.push(tr('cost.unpriced'));
  const partial = notes.length > 0;
  return { text: partial ? `${text}+` : text, notes, partial };
}

/** Everything that went into a prompt: full-rate input, cache reads and cache writes. */
function inputTokens(usage) {
  return (usage?.inputTokens || 0) + (usage?.cachedInputTokens || 0) + (usage?.cacheWriteTokens || 0);
}

/**
 * One row per turn, then a total, for a side's usage table: time, input and
 * output tokens, cost. `inputDetail` splits the input for its tooltip. A turn
 * whose every call the plan covered carries only its label, its time and
 * `included`, so no token count or price is shown for it.
 * @param {import('./compareSides').SideUsage | null | undefined} usage
 * @param {ReadonlyArray<{ userAt: string | null, replyAt: string | null }>} [turns]
 * @returns {import('./compareSides').UsageRow[]}
 */
export function turnUsageRows(usage, turns = []) {
  if (!usage?.available) return [];
  const time = (ms) => (ms === null ? null : formatDuration(ms));
  const row = (label, u, ms) => ({
    label,
    time: time(ms),
    input: formatTokens(inputTokens(u)),
    inputDetail: tr('usage.inputDetail', {
      fresh: formatTokens(u?.inputTokens || 0),
      cached: formatTokens(u?.cachedInputTokens || 0),
      written: formatTokens(u?.cacheWriteTokens || 0),
    }),
    output: formatTokens(u?.outputTokens || 0),
    tokens: formatTokens(usageTokens(u)),
    cost: formatEstimate(u?.estimatedCostUsd) ?? tr('usage.notPriced'),
  });
  const rows = (usage.turns || []).map((t) => {
    const label = tr('usage.turn', { turn: t.turn });
    const ms = turnDurationMs(turns[t.turn - 1]);
    return allCallsIncluded(t) ? { label, time: time(ms), included: true } : row(label, t, ms);
  });
  const total = totalDurationMs(turns);
  return [...rows, { ...row(tr('usage.total'), usage, total.counted ? total.total : null), total: true, cost: sideCost(usage)?.text ?? tr('usage.notPriced') }];
}

/**
 * The history's Cost cell, from the usage each side had when last read.
 * `{ included: true }` when the plan covered every call of every side, which
 * the caller shows as such. Otherwise `{ text }` over the sides that have a
 * figure: both sides together, "+" when that leaves something out. Null when
 * no side has a figure, as `combinedCost` is for the open comparison. The
 * snapshot carries `includedCalls` beside the figure, so a side the plan
 * covered whole adds $0 and leaves nothing out. A snapshot without
 * `includedCalls` has none.
 * @param {ReadonlyArray<{ usage?: import('./compareSides').SideUsageSnapshot | null } | null | undefined>} [sides]
 * @returns {import('./compareSides').HistoryCost | null}
 */
export function historyCost(sides = []) {
  const usages = sides.map((s) => s?.usage);
  const priced = usages.filter((u) => hasEstimate(u));
  const covered = usages.filter((u) => !u?.partial && allCallsIncluded(u));
  if (priced.length === 0) return covered.length > 0 && covered.length === sides.length ? { included: true } : null;
  const total = priced.reduce((sum, u) => sum + u.estimatedCostUsd, 0);
  const partial = priced.length + covered.length < sides.length || priced.some((u) => u.partial);
  return { text: `${formatEstimate(total)}${partial ? '+' : ''}` };
}

/**
 * A comparison's cost so far, as analytics event properties: each side's
 * estimate and tokens, the total, whether any figure is a floor (cut by the
 * gateway's cap, or with calls it couldn't price), and which side was cheaper.
 *
 * `turnCounts` is how many turns each side has finished. A usage read that
 * covers fewer (one still in flight after a turn ends) describes an earlier
 * point, so its figures are left out and the event says `cost_stale`. A
 * cheaper side is named only when both figures are complete: a floor could
 * reverse the order. A side with calls the plan covered (`includedCalls`)
 * reports the cost of its priced calls alone, and $0 when the plan covered
 * every call (`allCallsIncluded`). That figure leaves the covered calls out,
 * so the event says `cost_partial` and names no cheaper side.
 * @param {import('./compareSides').ComparisonUsage | null | undefined} usage
 * @param {Partial<Record<import('./compareSides').SideLabel, number>>} [turnCounts]
 * @returns {import('./analytics').ComparisonCostProps}
 */
export function comparisonCostProps(usage, turnCounts = {}) {
  const stale = SIDE_LABELS.some((label) => {
    const side = usage?.sides?.[label];
    return side?.available && (side.turns?.length ?? 0) < (turnCounts[label] ?? 0);
  });
  if (stale) return { cost_partial: true, cost_stale: true };
  const props = { cost_partial: false };
  const costs = {};
  for (const label of SIDE_LABELS) {
    const side = usage?.sides?.[label];
    if (!side?.available) {
      props.cost_partial = true;
      continue;
    }
    props[`tokens_${label}`] = usageTokens(side);
    const covered = allCallsIncluded(side);
    if (covered || hasEstimate(side)) {
      costs[label] = covered ? 0 : Number(side.estimatedCostUsd);
      props[`cost_${label}_usd`] = costs[label];
    } else {
      props.cost_partial = true;
    }
    if (side.truncated || side.unpricedCalls || side.includedCalls > 0) props.cost_partial = true;
  }
  if ('a' in costs && 'b' in costs) {
    props.cost_total_usd = costs.a + costs.b;
    if (!props.cost_partial) props.cheaper_side = costs.a === costs.b ? 'same' : costs.a < costs.b ? 'a' : 'b';
  }
  return props;
}

/**
 * Both sides together, over the sides that have a figure. Null when neither
 * does. A side whose every call the plan covered adds nothing to the total and
 * leaves nothing out of it, so it never marks the total partial.
 * @param {import('./compareSides').ComparisonUsage | null | undefined} usage
 * @returns {import('./compareSides').CombinedCost | null}
 */
export function combinedCost(usage) {
  const sides = SIDE_LABELS.map((label) => usage?.sides?.[label]);
  const figures = sides.filter((side) => side?.available && hasEstimate(side));
  if (figures.length === 0) return null;
  const total = figures.reduce((sum, side) => sum + Number(side.estimatedCostUsd), 0);
  const covered = sides.filter((side) => side?.available && allCallsIncluded(side)).length;
  const partial = figures.length + covered < SIDE_LABELS.length || figures.some((side) => sideCost(side)?.partial);
  return { text: `${formatEstimate(total)}${partial ? '+' : ''}`, partial };
}
