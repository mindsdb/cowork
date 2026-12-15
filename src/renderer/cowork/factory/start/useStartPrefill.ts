import { useEffect, useMemo, useState } from 'react';
import { isServiceHarness, type StartHarness, type WorkKind } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from './firstStart';
import { readStartPrefill } from './startRequest';

/* The picks a Start reads for its project, kind and harness. A null project
   reads nothing; a null kind reads the picks without a kind. A serviceOnly
   read with no harness asks again for Codex when the saved pick is not a
   service harness. */
export function useStartPrefill(projectId: string | null, kind: WorkKind | null, harness: StartHarness | undefined, serviceOnly = false) {
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ projectId, kind, harness, attempt, serviceOnly }), [projectId, kind, harness, attempt, serviceOnly]);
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
  return {
    opening: current?.opening ?? null,
    failed: current?.opening === null,
    retry: () => setAttempt(value => value + 1),
  };
}
