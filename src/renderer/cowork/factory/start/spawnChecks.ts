import { useMemo, useSyncExternalStore } from 'react';
import { isAntonReopenReason } from '../../../../shared/factory-contract';
import { isAntonRefusal, type AntonRefusal, type LaunchRefusal, type LaunchResult } from '../../../../shared/factory-launch';

export type SpawnChecks = Extract<LaunchRefusal, { code: 'spawn_checks' }>;

/* The refusal of an ask's last go that the sidecar reopened the ask for, by
   ask id: the checks a Codex tab's spawn refused after the go, or Anton's
   refusal of the go (AntonRefusal). The sidecar reopens the ask at a new
   opened_seq (reopen_launch_ask in cowork-server's
   cowork/factory/ask_broker.py), so each view mounts the reopened card anew,
   with none of the launch's state. The checks before the go never read what
   the spawn reads, the config of the folder Codex starts in, so each card of
   the reopened ask, and the Start box of its work item, shows these and
   holds Start until a Retry. Anton's refusal shows there until a pick off
   Anton or the next go. Window-wide, so the Inbox's copy, the work item's
   copy and a card that mounts later all read them. */
const kept = new Map<string, SpawnChecks | AntonRefusal>();
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/* Keeps the checks a launch of the ask's go refused at its spawn, or Anton's
   refusal of the go, and drops the ask's for any other outcome. */
export function keepSpawnChecks(askId: string, result: LaunchResult): void {
  if (!result.ok && (result.refusal.code === 'spawn_checks' || isAntonRefusal(result.refusal))) kept.set(askId, result.refusal);
  else if (!kept.delete(askId)) return;
  changed();
}

/* Drops the ask's checks, as a Retry reads the checks again. */
export function dropSpawnChecks(askId: string): void {
  if (kept.delete(askId)) changed();
}

/* Forgets every ask's refusal, so each test starts with none. */
export function forgetSpawnChecks(): void {
  kept.clear();
}

function useKept(askId: string | null): SpawnChecks | AntonRefusal | null {
  return useSyncExternalStore(subscribe, () => (askId === null ? undefined : kept.get(askId))) ?? null;
}

/* The checks that the last go of the ask named by `askId` refused at its
   spawn, or null. A caller names the ask only while it is open again after
   that go. */
export function useSpawnChecks(askId: string | null): SpawnChecks | null {
  const refusal = useKept(askId);
  return refusal?.code === 'spawn_checks' ? refusal : null;
}

/* Anton's refusal of the last go of the ask named by `askId`, when the
   sidecar reopened the ask for `reason`, one of ANTON_REOPEN_REASONS, or
   null. A caller names the ask only while it is open. The refusal the window
   kept names the port or Anton's versions. A reload empties the store, and
   then the reason alone names the refusal, so the reopened ask still says
   why. */
export function useAntonRefusal(askId: string | null, reason: string | null | undefined): AntonRefusal | null {
  const reopened = askId !== null && isAntonReopenReason(reason) ? reason : null;
  const kept = useKept(reopened === null ? null : askId);
  const named = useMemo(() => (reopened === null ? null : { code: 'go_refused', go: reopened } as const), [reopened]);
  return kept && kept.code !== 'spawn_checks' ? kept : named;
}
