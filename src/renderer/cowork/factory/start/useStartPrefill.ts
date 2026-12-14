import { useEffect, useMemo, useState } from 'react';
import type { StartHarness, WorkKind } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from './firstStart';
import { readStartPrefill } from './startRequest';

/* The picks a Start reads for its project, kind and harness. A null project
   reads nothing; a null kind reads the picks without a kind. */
export function useStartPrefill(projectId: string | null, kind: WorkKind | null, harness: StartHarness | undefined) {
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ projectId, kind, harness, attempt }), [projectId, kind, harness, attempt]);
  const [result, setResult] = useState<{
    query: typeof query; opening: ResolvedStartPrefill | null;
  } | null>(null);

  useEffect(() => {
    if (!query.projectId) return;
    const controller = new AbortController();
    const save = (opening: ResolvedStartPrefill | null) => {
      if (!controller.signal.aborted) setResult({ query, opening });
    };
    void readStartPrefill(query.projectId, query.kind, controller.signal, query.harness).then(save, () => save(null));
    return () => controller.abort();
  }, [query]);

  const current = result?.query === query ? result : null;
  return {
    opening: current?.opening ?? null,
    failed: current?.opening === null,
    retry: () => setAttempt(value => value + 1),
  };
}
