import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { isServiceHarness, type StartHarness, type WorkKind } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from './firstStart';
import { subscribeStoredModelMenu } from './modelMenuSync';
import { readStartPrefill } from './startRequest';
import { useFactoryAccessReturns } from '../account/useFactoryAccount';

/* How many times the mode a project's next work item starts in may have
   changed in this window. `modePicks` counts per project: a Start that sent
   a Mode pick, or one the sidecar refused because the mode changed since its
   Start box read it. `modeSettingSaves` counts for every project: a save of
   "Mode for new work items" in Settings. That work item starts in Auto while
   the setting is Auto, else in the project's last pick, else in its kind's
   mode, else in Manual (starting_mode in cowork-server's
   cowork/factory/kind_of_work.py), and the project keeps a pick only while
   the setting is Manual (start_work_item in its cowork/factory/start_box.py).
   A Start box stays mounted while its panel is hidden, so every Start box a
   change reaches reads its opening again. */
const modePicks = new Map<string, number>();
let modeSettingSaves = 0;
const modePickListeners = new Set<() => void>();

/* Called when a Start that sent a Mode pick ends, refused or not: a reply
   lost after the sidecar kept the pick leaves it kept, and another read costs
   nothing. Called too when the sidecar refuses a Start because the project's
   mode changed. */
export function noteModePick(projectId: string) {
  modePicks.set(projectId, (modePicks.get(projectId) ?? 0) + 1);
  for (const listener of modePickListeners) listener();
}

/* Called when a save of the work settings ends (saveWorkSettings), refused or
   not: a save that failed may have stored its settings, and another read
   costs nothing. The setting counts for every project. */
export function noteModeSetting() {
  modeSettingSaves += 1;
  for (const listener of modePickListeners) listener();
}

function subscribeModePicks(listener: () => void) {
  modePickListeners.add(listener);
  return () => { modePickListeners.delete(listener); };
}

function subscribeNothing() {
  return () => {};
}

export interface StartPrefillOptions {
  /** A read with no harness asks again for Codex when the saved pick is not
   *  a service harness. */
  readonly serviceOnly?: boolean;
  /** The read runs again after each noteModePick for the project and after
   *  each noteModeSetting. A Start box's Mode pill and the coordinator's
   *  start card show the mode their read answers, so those reads follow them;
   *  a read for the picks alone doesn't, so its card keeps its picks. */
  readonly followsModePicks?: boolean;
}

/* The picks a Start reads for its project, kind and harness. A null project
   reads nothing; a null kind reads the picks without a kind. */
export function useStartPrefill(projectId: string | null, kind: WorkKind | null, harness: StartHarness | undefined,
  { serviceOnly = false, followsModePicks = false }: StartPrefillOptions = {}) {
  const [attempt, setAttempt] = useState(0);
  /* Both counts only grow, so their sum changes when either does. */
  const picks = useSyncExternalStore(followsModePicks ? subscribeModePicks : subscribeNothing,
    useCallback(() => (followsModePicks && projectId ? (modePicks.get(projectId) ?? 0) + modeSettingSaves : 0), [followsModePicks, projectId]));
  const query = useMemo(() => ({ projectId, kind, harness, attempt, serviceOnly, picks }), [projectId, kind, harness, attempt, serviceOnly, picks]);
  const [result, setResult] = useState<{
    query: typeof query; opening: ResolvedStartPrefill | null;
  } | null>(null);

  const current = result?.query === query ? result : null;
  const activeHarness = harness ?? current?.opening?.prefill.harness;
  /* Keep the current opening during a menu refresh. A new project, kind
     or harness still waits for its own answer. */
  const [menuRevision, setMenuRevision] = useState(0);
  useEffect(() => {
    if (!projectId || serviceOnly || (activeHarness && activeHarness !== 'claude_code')) return;
    return subscribeStoredModelMenu(() => setMenuRevision(count => count + 1));
  }, [projectId, activeHarness, serviceOnly]);

  useEffect(() => {
    if (!query.projectId) return;
    const controller = new AbortController();
    const save = (opening: ResolvedStartPrefill | null) => {
      if (!controller.signal.aborted) {
        setResult(held => !opening && held?.query === query && held.opening ? held : { query, opening });
      }
    };
    const { projectId, kind, harness } = query;
    void readStartPrefill(projectId, kind, controller.signal, harness).then(opening => {
      if (query.serviceOnly && !harness && opening && !isServiceHarness(opening.prefill.harness) && !controller.signal.aborted) {
        return readStartPrefill(projectId, kind, controller.signal, 'codex_engine');
      }
      return opening;
    }).then(save, () => save(null));
    return () => controller.abort();
  }, [query, menuRevision]);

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
