import { useSyncExternalStore } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';

/*
 * The agent each work item's saved Start is launching. A saved Start's go was
 * recorded before, so its launch answers no ask, and no ask can say that an
 * agent is on its way (useStartingAgent).
 */
const launching = new Map<string, FlowAgent>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSavedStartLaunch(workItemId: string): FlowAgent | null {
  return useSyncExternalStore(subscribe, () => launching.get(workItemId) ?? null);
}

/** Runs `launch`, a saved Start's launch, and names its agent until it ends. */
export async function launchSavedStart<Result>(workItemId: string | null | undefined, agent: FlowAgent, launch: () => Promise<Result>): Promise<Result> {
  if (!workItemId) return launch();
  launching.set(workItemId, agent);
  changed();
  try {
    return await launch();
  } finally {
    launching.delete(workItemId);
    changed();
  }
}
