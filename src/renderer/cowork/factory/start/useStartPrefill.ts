import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { isServiceHarness, type StartHarness, type WorkKind } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from './firstStart';
import { readStartPrefill } from './startRequest';
import { useFactoryAccessReturns } from '../account/useFactoryAccount';

/* How many Starts sent a Mode pick in each project, in this window. Each one
   can change the mode the project's next work item starts in (cowork-server's
   project_modes), and a Start box stays mounted while its panel is hidden, as
   the Welcome panel's and Start work's both do, so every Start box of the
   project reads its opening again. */
const modePicks = new Map<string, number>();
const modePickListeners = new Set<() => void>();

/* Called when a Start that sent a Mode pick ends, refused or not: a reply
   lost after the sidecar kept the pick leaves it kept, and another read costs
   nothing. */
export function noteModePick(projectId: string) {
  modePicks.set(projectId, (modePicks.get(projectId) ?? 0) + 1);
  for (const listener of modePickListeners) listener();
}

function subscribeModePicks(listener: () => void) {
  modePickListeners.add(listener);
  return () => { modePickListeners.delete(listener); };
}

/* The picks a Start reads for its project, kind and harness. A null project
   reads nothing; a null kind reads the picks without a kind. A serviceOnly
   read with no harness asks again for Codex when the saved pick is not a
   service harness. A Mode pick sent from any Start box in the project reads
   again (noteModePick). */
export function useStartPrefill(projectId: string | null, kind: WorkKind | null, harness: StartHarness | undefined, serviceOnly = false) {
  const [attempt, setAttempt] = useState(0);
  const picks = useSyncExternalStore(subscribeModePicks, useCallback(() => (projectId ? modePicks.get(projectId) ?? 0 : 0), [projectId]));
  const query = useMemo(() => ({ projectId, kind, harness, attempt, serviceOnly, picks }), [projectId, kind, harness, attempt, serviceOnly, picks]);
  const [result, setResult] = useState<{
    query: typeof query; opening: ResolvedStartPrefill | null;
  } | null>(null);

  useEffect(() => {
    if (!query.projectId) return;
    const controller = new AbortController();
    const save = (opening: ResolvedStartPrefill | null) => {
      if (!controller.signal.aborted) setResult({ query, opening });
    };
    const { projectId, kind, harness } = query;
    void readStartPrefill(projectId, kind, controller.signal, harness).then(opening => {
      if (query.serviceOnly && !harness && opening && !isServiceHarness(opening.prefill.harness) && !controller.signal.aborted) {
        return readStartPrefill(projectId, kind, controller.signal, 'codex_engine');
      }
      return opening;
    }).then(save, () => save(null));
    return () => controller.abort();
  }, [query]);

  const current = result?.query === query ? result : null;
  const failed = current?.opening === null;
  /* A read that failed while Factory's access was gone, as during a
     sign-in's restart of Cowork's service, reads again once it comes back.
     An answer it holds stays. */
  const accessReturns = useFactoryAccessReturns();
  const [returnsSeen, setReturnsSeen] = useState(accessReturns);
  if (returnsSeen !== accessReturns) {
    setReturnsSeen(accessReturns);
    if (failed) setAttempt(value => value + 1);
  }
  return {
    opening: current?.opening ?? null,
    failed,
    retry: () => setAttempt(value => value + 1),
  };
}
