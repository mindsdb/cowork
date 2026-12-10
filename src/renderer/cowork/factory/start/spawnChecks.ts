import { useSyncExternalStore } from 'react';
import type { LaunchRefusal, LaunchResult } from '../../../../shared/factory-launch';

export type SpawnChecks = Extract<LaunchRefusal, { code: 'spawn_checks' }>;

/* The checks a Codex tab's spawn refused after an ask's go, by ask id. The
   sidecar reopens the ask for the spawn failure at a new opened_seq
   (reopen_launch_ask in cowork-server's cowork/factory/ask_broker.py), so
   each view mounts the reopened card anew, with none of the launch's state.
   The checks before the go never read what the spawn reads, the config of
   the folder Codex starts in, so each card of the reopened ask, and the
   Start box of its work item, shows these and holds Start until a Retry.
   Window-wide, so the Inbox's copy, the work item's copy and a card that
   mounts later all read them. */
const kept = new Map<string, SpawnChecks>();
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/* Keeps the checks a launch of the ask's go refused at its spawn, and drops
   the ask's for any other outcome. */
export function keepSpawnChecks(askId: string, result: LaunchResult): void {
  if (!result.ok && result.refusal.code === 'spawn_checks') kept.set(askId, result.refusal);
  else if (!kept.delete(askId)) return;
  changed();
}

/* Drops the ask's checks, as a Retry reads the checks again. */
export function dropSpawnChecks(askId: string): void {
  if (kept.delete(askId)) changed();
}

/* Forgets every ask's checks, so each test starts with none. */
export function forgetSpawnChecks(): void {
  kept.clear();
}

/* The checks that the last go of the ask named by `askId` refused at its
   spawn, or null. A caller names the ask only while it is open again after
   that go. */
export function useSpawnChecks(askId: string | null): SpawnChecks | null {
  return useSyncExternalStore(subscribe, () => (askId === null ? undefined : kept.get(askId))) ?? null;
}
