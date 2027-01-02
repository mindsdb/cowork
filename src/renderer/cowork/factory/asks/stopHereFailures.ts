import { useSyncExternalStore } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';

/*
 * The Stop here clicks whose work item didn't close, for the whole window,
 * by the sign-off's ask id. Stop here's answer signs the agent off, and the
 * card then asks for the work item's close at once (FactoryAskCard), so a
 * close that didn't begin leaves the agent signed off and the work item
 * open. The sign-off's card has closed by then, so the lists of asks on that
 * work item's page and that agent's page show the error row in its place
 * (FactoryAskCards), until the person dismisses it. Window-wide, so leaving
 * the page can't hide a failure that happened. An account switch reloads
 * the window (shouldReloadForAccountChange in lib/accountLocalState.ts),
 * which empties the store.
 */

/** Why the work item didn't close: `close`, the sidecar took Stop here and
 * the close didn't begin, as while another Close dialog is open or the
 * Inbox's stream reconnects. `answer`, Stop here's answer failed on its way,
 * so the sidecar may or may not have taken it: while a list still holds the
 * sign-off open, its card shows the failure and its Retry. Either row shows
 * only while the work item still offers the close Stop here leaves, at this
 * sign-off with no next agent's ask (useStopHereFailureRows), so a sign-off
 * another window answered otherwise, or a work item closed meanwhile, shows
 * none. */
export type StopHereFailureCause = 'close' | 'answer';

/** One Stop here whose work item didn't close: the sign-off it answered and
 * that sign-off's opening, its work item and agent, and why. */
export interface StopHereFailure {
  readonly ask_id: string;
  readonly sign_off_seq: number;
  readonly work_item_id: string;
  readonly session_id: string;
  readonly flow_agent: FlowAgent;
  readonly cause: StopHereFailureCause;
}

/** The failures a list of asks shows: a work item's page shows those of its
 * work item, and an agent's page those of its agent. */
export type StopHereFailureScope = { readonly work_item_id: string } | { readonly session_id: string };

let failures: ReadonlyMap<string, StopHereFailure> = new Map();
const listeners = new Set<() => void>();

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

function replace(next: ReadonlyMap<string, StopHereFailure>): void {
  failures = next;
  listeners.forEach(notify => notify());
}

/* Records that the Stop here on the sign-off `failure.ask_id` left its work
   item open, in place of any earlier try's record. */
export function recordStopHereFailure(failure: StopHereFailure): void {
  replace(new Map([...failures, [failure.ask_id, failure]]));
}

/* Drops the record of the sign-off `askId`: a card does at each new answer
   to it, and the row's Dismiss. */
export function dropStopHereFailure(askId: string): void {
  if (!failures.has(askId)) return;
  replace(new Map([...failures].filter(([id]) => id !== askId)));
}

/* Whether `failure` belongs to the list `scope` shows. */
export function inStopHereScope(failure: StopHereFailure, scope: StopHereFailureScope): boolean {
  return 'work_item_id' in scope ? failure.work_item_id === scope.work_item_id : failure.session_id === scope.session_id;
}

/* Every recorded failure, as each list reads them. */
export function useStopHereFailures(): ReadonlyMap<string, StopHereFailure> {
  return useSyncExternalStore(subscribe, () => failures);
}

/* Forgets every record, so each test starts with none. */
export function forgetStopHereFailures(): void {
  failures = new Map();
}
