/*
 * Stop here after a sign-off that opens a next agent signs the agent off,
 * then waits for the close the sidecar offers at that hand-off: the work
 * item's `close_handoff` for the signed-off session and the next agent
 * (close_after_sign_off in cowork-server's cowork/factory/handoffs.py).
 * The Sign off closes its ask, and the ask's card leaves with it, so the
 * wait lives here, with the list of asks that showed the card, which reads
 * the snapshot and closes the work item (useStopHereWaits in
 * SignOffControls). A wait ends once, through endStopHereWait: when the
 * work item closes, when STOP_HERE_CLOSE_WAIT_MS pass first, which leaves
 * the timeout's line in the list until the user dismisses it, or when its
 * list leaves.
 */
import { createContext, useSyncExternalStore } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';

/** The longest Stop here waits for the sidecar to offer the close. */
export const STOP_HERE_CLOSE_WAIT_MS = 10_000;

/** One Stop here's wait, by the sign-off ask it signed off. */
export interface StopHereWait {
  readonly ask_id: string;
  /** The list of asks that waits, as StopHereScope names it. */
  readonly scope: string;
  readonly work_item_id: string;
  /** The signed-off agent's session, which the offered close names. */
  readonly session_id: string;
  /** The signed-off agent, which the timeout's line names. */
  readonly flow_agent: FlowAgent;
  /** The agent the Sign off opened, which the offered close names. */
  readonly next_agent: FlowAgent;
  /** `timed_out` once the close didn't come in time: the list shows the
   * timeout's line until the user dismisses it. */
  readonly state: 'waiting' | 'timed_out';
}

/** How a wait ends: the work item closed, the close didn't come in time, or
 * the user dismissed the timeout's line or the list left. */
export type StopHereEnd = 'closed' | 'timed_out' | 'dismissed';

/** The list of asks a card shows in, so a wait belongs to the list that
 * showed its card. Null outside a list. */
export const StopHereScope = createContext<string | null>(null);

const waits = new Map<string, { wait: StopHereWait; timer: ReturnType<typeof setTimeout> | null }>();
let shown: ReadonlyMap<string, StopHereWait> = new Map();
const listeners = new Set<() => void>();

function changed() {
  shown = new Map([...waits].map(([askId, { wait }]) => [askId, wait]));
  listeners.forEach(listener => listener());
}

/** Starts the wait for the close after a Stop here's Sign off. */
export function startStopHereWait(wait: Omit<StopHereWait, 'state'>): void {
  endStopHereWait(wait.ask_id, 'dismissed');
  const timer = setTimeout(() => endStopHereWait(wait.ask_id, 'timed_out'), STOP_HERE_CLOSE_WAIT_MS);
  waits.set(wait.ask_id, { wait: { ...wait, state: 'waiting' }, timer });
  changed();
}

/** Ends the wait for `askId`, once: a later end of a wait that already
 * ended changes nothing. A timeout keeps the wait for its line, and the
 * user's dismissal then drops it. Answers whether this call ended it, so
 * only one caller closes the work item. */
export function endStopHereWait(askId: string, end: StopHereEnd): boolean {
  const entry = waits.get(askId);
  if (!entry || (entry.wait.state === 'timed_out' && end !== 'dismissed')) return false;
  if (entry.timer !== null) clearTimeout(entry.timer);
  if (end === 'timed_out') waits.set(askId, { wait: { ...entry.wait, state: 'timed_out' }, timer: null });
  else waits.delete(askId);
  changed();
  return entry.wait.state === 'waiting';
}

/** Ends every wait of the list `scope` as the list leaves. */
export function endStopHereWaitsOf(scope: string): void {
  for (const { wait } of [...waits.values()]) if (wait.scope === scope) endStopHereWait(wait.ask_id, 'dismissed');
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every Stop here wait, by its sign-off ask. */
export function useStopHereWaitList(): ReadonlyMap<string, StopHereWait> {
  return useSyncExternalStore(subscribe, () => shown);
}

/** Drops every wait and its timer, for tests. */
export function forgetStopHereWaits(): void {
  for (const { timer } of waits.values()) if (timer !== null) clearTimeout(timer);
  waits.clear();
  changed();
}
