/*
 * Hand-written types for compareSides.js, same pattern as sharingContract.d.ts.
 * Only the usage shapes and the helpers that read them are declared: extend
 * this as TypeScript callers need more of the module. The usage shapes are
 * the answers of `GET /comparisons/{id}/usage` and the history list, with
 * camelCase fields.
 */

import type { ComparisonCostProps } from './analytics';

export type SideLabel = 'a' | 'b';

/** One turn of a side, from `GET /comparisons/{id}/usage`. */
export interface TurnUsage {
  turn: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  /** List-price estimate over the turn's priced calls; null when none were priced. */
  estimatedCostUsd: number | null;
  unpricedCalls: number;
  /** Calls a plan window or the Free allowance covered whole. They add no
   *  tokens and no cost, and are not unpriced. A server that predates the
   *  field leaves it out. */
  includedCalls?: number;
}

/** One side of `GET /comparisons/{id}/usage`. */
export interface SideUsage {
  /** False when the usage service had nothing for the side: no MindsHub
   *  calls (a BYOK model), a server without the usage route, or a failed
   *  read. */
  available: boolean;
  turns: TurnUsage[];
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number | null;
  unpricedCalls: number;
  /** Calls a plan window or the Free allowance covered whole, over every
   *  turn. A server that predates the field leaves it out. */
  includedCalls?: number;
  /** The usage service stopped at its row cap, so the totals are a floor. */
  truncated: boolean;
}

/** `GET /comparisons/{id}/usage`: each side's usage by its label. */
export interface ComparisonUsage {
  sides: Partial<Record<SideLabel, SideUsage>>;
}

/** A side's cost as last read, which the history list carries on each side. */
export interface SideUsageSnapshot {
  estimatedCostUsd: number | null;
  tokens: number;
  /** The figure leaves something out (unpriced calls, the usage service's cap). */
  partial: boolean;
  /** Calls a plan window or the Free allowance covered whole. They are in
   *  neither the cost nor the tokens, and do not make the figure partial. A
   *  snapshot taken before the field leaves it out. */
  includedCalls?: number;
}

/** Any of the three shapes that carries a figure and its included calls. */
export type UsageFigures = TurnUsage | SideUsage | SideUsageSnapshot;

/** A side's cost as shown, and the caveats that make it a floor. */
export interface SideCost {
  text: string;
  notes: string[];
  partial: boolean;
}

/** A row of a side's usage table for a turn the plan covered whole: no
 *  token count and no price. */
export interface IncludedUsageRow {
  label: string;
  time: string | null;
  included: true;
  total?: undefined;
}

/** A row of a side's usage table with its token counts and cost: a turn, or
 *  the side's total. */
export interface TokenUsageRow {
  label: string;
  time: string | null;
  input: string;
  /** The input split into full-rate, cached and cache-write tokens, for the tooltip. */
  inputDetail: string;
  output: string;
  tokens: string;
  cost: string;
  included?: undefined;
  /** Set on the side's total, the last row. */
  total?: true;
}

export type UsageRow = IncludedUsageRow | TokenUsageRow;

/** The history's Cost cell: the plan covered everything, or a figure. */
export type HistoryCost = { included: true; text?: undefined } | { text: string; included?: undefined };

/** Both sides together, and whether that leaves something out. */
export interface CombinedCost {
  text: string;
  partial: boolean;
}

export function allCallsIncluded(usage: UsageFigures | null | undefined): boolean;
export function sideCost(usage: SideUsage | null | undefined): SideCost | null;
export function turnUsageRows(
  usage: SideUsage | null | undefined,
  turns?: ReadonlyArray<{ userAt: string | null; replyAt: string | null }>,
): UsageRow[];
export function historyCost(
  sides?: ReadonlyArray<{ usage?: SideUsageSnapshot | null } | null | undefined>,
): HistoryCost | null;
export function comparisonCostProps(
  usage: ComparisonUsage | null | undefined,
  turnCounts?: Partial<Record<SideLabel, number>>,
): ComparisonCostProps;
export function combinedCost(usage: ComparisonUsage | null | undefined): CombinedCost | null;

/** What each side is called wherever a person picks between them. */
export type SideNames = Record<SideLabel, string>;

export const SIDE_LABELS: SideLabel[];

/** Whether this build offers Compare Models. */
export function compareAvailable(opts: {
  platformUi?: boolean;
  /** The operator's model picker mode; `'off'` offers no model choice. */
  pickerMode?: string | null;
  models?: ReadonlyArray<unknown>;
  modelEnabled?: Record<string, boolean>;
}): boolean;

/** Failure codes that mean the account could not pay for the turn. */
export const CREDIT_FAILURE_CODES: Set<string>;

/** One user message of a side and whatever the agent answered to it. */
export interface CompareTurn {
  text: string;
  userAt: string | null;
  /** 'running' while answering, 'done' once answered, 'failed' on an error card, 'none' when nothing came. */
  reply: 'none' | 'running' | 'done' | 'failed';
  replyAt: string | null;
  failureCode: string | null;
  /** The failed message's budget scope, as the server sent it. */
  budgetScope: unknown;
  /** 'off' when a plan stop happened only because balance use is off. */
  balanceUse: 'off' | null;
}

export function isCreditFailure(
  turn: { reply?: string; failureCode?: string | null } | null | undefined,
): boolean;

/** What these helpers read off a side's message. */
export interface CompareMessage {
  role?: string;
  content?: unknown;
  created_at?: string | null;
  /** On a failed message: the failure's wire code. */
  code?: string | null;
  budgetScope?: unknown;
  balanceUse?: string | null;
}

/** Split a side's messages into turns. */
export function turnsOf(messages?: ReadonlyArray<CompareMessage | null | undefined> | null): CompareTurn[];

/**
 * The first turn at which the two sides stop having been asked the same
 * thing, or null while every turn so far went to both.
 */
export function divergedAt(
  aTurns?: ReadonlyArray<{ text: string }>,
  bTurns?: ReadonlyArray<{ text: string }>,
): number | null;

/** The latest turn both sides were asked and both have finished, or null. */
export function latestSharedTurn(
  aTurns?: ReadonlyArray<CompareTurn>,
  bTurns?: ReadonlyArray<CompareTurn>,
): number | null;

/** The turn a verdict applies to, or null: the latest shared turn unless a side ran out of credits on it. */
export function judgeableTurn(
  aTurns?: ReadonlyArray<CompareTurn>,
  bTurns?: ReadonlyArray<CompareTurn>,
): number | null;

/** Why the latest shared turn cannot be judged, or null when it can (or there is none). */
export function unjudgeableReason(
  aTurns?: ReadonlyArray<CompareTurn>,
  bTurns?: ReadonlyArray<CompareTurn>,
  names?: SideNames,
): string | null;

/** How long a finished turn took, in ms, or null when either end is unknown. */
export function turnDurationMs(
  turn: { userAt?: string | null; replyAt?: string | null } | null | undefined,
): number | null;

/** Sum of the durations that are known, and how many turns contributed. */
export function totalDurationMs(
  turns?: ReadonlyArray<{ userAt?: string | null; replyAt?: string | null } | null | undefined>,
): { total: number; counted: number };

/** The first `turnCount` turns and their replies; every message when `turnCount` is null. */
export function messagesUpToTurn<T>(messages?: T[], turnCount?: number | null): T[];

/** What sending reads off a side. */
export interface SideSendState {
  /** No longer part of the comparison. */
  continued?: boolean;
  /** Still answering. */
  busy?: boolean;
}

/**
 * Which sides a message goes to. `target` is 'both', 'a' or 'b'; a continued
 * or busy side is left out.
 */
export function sendTargets(
  target: string,
  sides?: Partial<Record<SideLabel, SideSendState | null>>,
): SideLabel[];

/** The first line of a prompt, shortened, for the comparison's title. */
export function titleFromPrompt(text: string | null | undefined, max?: number): string;

/** "12s", "3m 04s", "1h 02m"; "—" when there is no duration. */
export function formatDuration(ms: number | null | undefined): string;

/** Each side's model name, told apart by effort and then by letter when the names match. */
export function sideNames(
  a?: { name?: string | null; effort?: string | null },
  b?: { name?: string | null; effort?: string | null },
): SideNames;

export const VERDICT_ORDER: Array<SideLabel | 'tie' | 'neither'>;

/** An option in "Which answer was better?": the model's name, or a non-answer. */
export function verdictLabel(winner: string | null | undefined, names?: SideNames): string;

/** What a side's header says about it, and the tone its status dot takes. */
export function sideStatus(
  turns?: ReadonlyArray<CompareTurn>,
  state?: SideSendState,
): { tone: 'muted' | 'working' | 'done' | 'failed'; label: string };

export interface ComposerBlock {
  message: string;
  /** Picking a different target would let the message go out. */
  canSwitch: boolean;
  /** What lifts the block; `askOwner` and `askAdmin` draw no button. */
  action?: 'recheck' | 'askOwner' | 'turnOnBalanceUse' | 'askAdmin' | 'addFunds';
  /** Offer Add funds beside the balance-use action. */
  addFunds?: true;
}

/** Why the follow-up composer cannot send right now, or null when it can. */
export function composerBlock(
  target: string,
  sides?: Partial<Record<SideLabel, SideSendState | null>>,
  names?: SideNames,
  opts?: {
    /** The sides stopped for want of credits. */
    outOfCredits?: SideLabel[];
    /** Those of them stopped by the plan with balance use off. */
    balanceOff?: SideLabel[];
    walletEmpty?: boolean;
    /** Where the comparison is before its first prompt is out; null once past it. */
    starting?: 'loading' | 'loadFailed' | 'checkFailed' | 'sending' | 'firstFailed' | (string & {}) | null;
    asksAdmin?: boolean;
    asksOwner?: boolean;
  },
): ComposerBlock | null;

/** The text of the first user message, or '' when there is none yet. */
export function firstUserText(messages?: ReadonlyArray<CompareMessage | null | undefined> | null): string;

/** The messages with the first user message removed. */
export function withoutFirstPrompt<T>(messages?: T[]): T[];

/** A side still working but silent for this long gets a "no new activity" hint. */
export const STALL_HINT_MS: number;

/** How long a working side has been silent, when that is worth saying; else null. */
export function silentFor(
  lastEventAt: number | null | undefined,
  now: number | null | undefined,
  threshold?: number,
): number | null;

/** Whether a side's credits notice means its model cannot run at all. */
export function noticeStopsSide(notice: { kind?: string } | null | undefined): boolean;

/**
 * One credits notice for a comparison, from the notice each side's model
 * would get on its own: the more severe wins. `blocks` is true when either
 * side could not run at all.
 */
export function compareCreditNotice<T extends { kind?: string; tone?: string; body?: string }>(
  notices?: ReadonlyArray<T | null | undefined>,
): (T & { body: string; blocks: boolean }) | null;

/** The history's Turns cell: one number, or "A / B" with a title once the sides differ. */
export function turnsLabel(
  a?: number | string | null,
  b?: number | string | null,
  names?: SideNames,
): { text: string; title: string | undefined };

/** A list-price estimate: "$1.24", "$0.042". Null when there is no figure. */
export function formatEstimate(usd: number | string | null | undefined): string | null;

/** "840", "12.4K", "1.2M". */
export function formatTokens(count: number | string | null | undefined): string;

/** Every token a turn or side processed: full-rate and cached input, cache writes, output. */
export function usageTokens(
  usage:
    | Partial<Pick<TurnUsage, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteTokens'>>
    | null
    | undefined,
): number;
