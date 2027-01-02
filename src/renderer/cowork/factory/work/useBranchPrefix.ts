import { useEffect, useState } from 'react';
import { readBranchPrefix } from './branchPrefix';

/* loading: the first read runs. absent: the sidecar predates the route, so
   the page hides. failed: the read failed, and `retry` reads again. */
export type BranchPrefixState =
  | { readonly status: 'loading' }
  | { readonly status: 'absent' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly prefix: string | null };

export function useBranchPrefix(): { state: BranchPrefixState; retry: () => void } {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{ revision: number; state: BranchPrefixState } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readBranchPrefix(controller.signal)
      .then(answer => {
        if (!controller.signal.aborted) {
          setRead({ revision, state: answer.kind === 'absent' ? { status: 'absent' } : { status: 'ready', prefix: answer.prefix } });
        }
      })
      .catch(() => { if (!controller.signal.aborted) setRead({ revision, state: { status: 'failed' } }); });
    return () => controller.abort();
  }, [revision]);
  return {
    state: read?.revision === revision ? read.state : { status: 'loading' },
    retry: () => setRevision(value => value + 1),
  };
}
