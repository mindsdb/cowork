import { useSyncExternalStore } from 'react';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { askProjectionKey, hasOpeningSequence, type FactoryAsk } from './types';

/*
 * The answers that reached an ask which had closed meanwhile, for the whole
 * window: the agent withdrew it, asked again, or another view answered it
 * first. The ask's card leaves with the next snapshot, so the list it stood
 * in says so in its place (ReplacedAskNote), within the second the sidecar's
 * refusal takes. Window-wide, as the Stop here failures are
 * (stopHereFailures.ts), since the card that sent the answer is gone by then.
 * An account switch reloads the window, which empties the store.
 */

/** One answer that reached a closed ask: the ask as the window last held it,
 * and whether the sidecar said that it closed. Without that, the refusal
 * said only that the agent no longer waits on it (`hold_lost`), and the next
 * snapshot says whether the ask closed or waits on the agent's own page. */
export interface ReplacedAsk {
  readonly ask: FactoryAsk;
  readonly closed: boolean;
}

/** How long a note shows, unless the user answers that agent first. */
export const REPLACED_NOTE_MS = 60_000;

let records: readonly ReplacedAsk[] = [];
const listeners = new Set<() => void>();

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function replace(next: readonly ReplacedAsk[]): void {
  records = next;
  listeners.forEach(notify => notify());
}

/** Records an answer that found its ask gone, in place of an earlier one to
 * the same ask. */
export function recordReplacedAsk(record: ReplacedAsk): void {
  const { ask } = record;
  replace([...records.filter(other => other.ask.ask_id !== ask.ask_id), record]);
  setTimeout(() => { if (records.includes(record)) replace(records.filter(other => other !== record)); }, REPLACED_NOTE_MS);
}

/** Drops the notes of `ask`'s agent, as its next answer goes. */
export function dropReplacedAsks(ask: FactoryAsk): void {
  const kept = records.filter(other => other.ask.ask_id !== ask.ask_id && (ask.session_id === null || other.ask.session_id !== ask.session_id));
  if (kept.length !== records.length) replace(kept);
}

/** Every recorded answer, as each list reads them. */
export function useReplacedAsks(): readonly ReplacedAsk[] {
  return useSyncExternalStore(subscribe, () => records);
}

function openedAfter(ask: FactoryAsk, earlier: FactoryAsk): boolean {
  if (hasOpeningSequence(ask.opened_seq) && hasOpeningSequence(earlier.opened_seq)) return ask.opened_seq > earlier.opened_seq;
  return Date.parse(ask.opened_at) > Date.parse(earlier.opened_at);
}

/** The open ask that took the place of `ask`: its agent's first later one of
 * the same kind. */
export function replacementOf(ask: FactoryAsk, asks: readonly FactoryAsk[]): FactoryAsk | null {
  if (ask.session_id === null) return null;
  return asks.filter(other => other.state === 'open' && other.session_id === ask.session_id && other.project_id === ask.project_id
    && other.kind === ask.kind && askProjectionKey(other) !== askProjectionKey(ask) && !waitsInQueue(other) && openedAfter(other, ask))
    .reduce<FactoryAsk | null>((first, other) => (first && openedAfter(other, first) ? first : other), null);
}

/** Forgets every record, so each test starts with none. */
export function forgetReplacedAsks(): void {
  records = [];
}
