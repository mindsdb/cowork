/*
 * The Starts a list of ask cards keeps after their asks close. The answer
 * POST can close an ask while desktop still prepares its launch, so the list
 * keeps the ask's card until its agent starts or a newer opening of the ask
 * arrives, with the refusal or failure its launch ended on. A click's Start
 * (FactoryAskCards) and the window's Auto sender (useAutoAnswers) keep theirs
 * through these same steps.
 */
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';
import { askProjectionKey, type FactoryAsk } from './types';

export interface KeptStart {
  readonly ask: FactoryAsk;
  /* The refusal the Start's launch ended on. */
  readonly refusal?: LaunchRefusal;
  /* The Start threw before any launch answered. */
  readonly failed?: boolean;
}

/* The kept Starts, by their ask's projection key (askProjectionKey). */
export type KeptStarts = ReadonlyMap<string, KeptStart>;

export const NO_KEPT_STARTS: KeptStarts = new Map();

/* A Start went out for `ask`. */
export function startSent(current: KeptStarts, ask: FactoryAsk): KeptStarts {
  return new Map(current).set(askProjectionKey(ask), { ask });
}

/* The Start of `ask` threw. */
export function startFailed(current: KeptStarts, ask: FactoryAsk): KeptStarts {
  return new Map(current).set(askProjectionKey(ask), { ask, failed: true });
}

/* The agent of a kept Start started, so the Start leaves. */
export function startDone(current: KeptStarts, ask: FactoryAsk): KeptStarts {
  const key = askProjectionKey(ask);
  if (!current.has(key)) return current;
  const next = new Map(current);
  next.delete(key);
  return next;
}

/* The launch of a kept Start answered: a started agent's Start leaves, and a
   refused one holds its refusal. A Start the list doesn't keep stays out. */
export function startAnswered(current: KeptStarts, ask: FactoryAsk, result: LaunchResult): KeptStarts {
  if (result.ok) return startDone(current, ask);
  const key = askProjectionKey(ask);
  return current.has(key) ? new Map(current).set(key, { ask, refusal: result.refusal }) : current;
}

/* Whether a newer projection of a kept Start's ask is among `asks`, which
   the kept one gives way to. */
export function isSuperseded(key: string, kept: KeptStart, asks: readonly FactoryAsk[]): boolean {
  return asks.some(row => row.ask_id === kept.ask.ask_id && askProjectionKey(row) !== key);
}

/* The kept Starts without those a newer projection of their ask replaced. */
export function withoutSuperseded(current: KeptStarts, asks: readonly FactoryAsk[]): KeptStarts {
  const superseded = [...current].filter(([key, kept]) => isSuperseded(key, kept, asks));
  if (!superseded.length) return current;
  const next = new Map(current);
  for (const [key] of superseded) next.delete(key);
  return next;
}
