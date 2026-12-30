import { useEffect, useEffectEvent, useState } from 'react';
import { watchRun, type BranchProgress, type RunWatch } from './branchProgress';
import { readBranchRun } from './branchRun';

/* How long a read of the branch run rests before the next one. */
export const BRANCH_RUN_POLL_MS = 500;

/* The start whose lines a page shows. */
export interface FollowedStart {
  /* Names the start apart from the ask's other ones. */
  readonly id: string;
  readonly ask_id: string | null;
  /* Whether the start asked the sidecar, which then runs the branch step. */
  readonly asked: boolean;
}

/**
 * How far the branch step of `start` has got in each repository, or null
 * before a read finds its run. It reads the run about twice a second while
 * `start` is set and the window shows, and stops at an unmount. A read that
 * failed keeps the last lines, and the next one tries again. Pass null for an
 * agent that makes no branch.
 */
export function useBranchProgress(workItemId: string, start: FollowedStart | null): BranchProgress | null {
  const [watch, setWatch] = useState<RunWatch | null>(null);
  const startId = start?.id ?? null;
  const took = useEffectEvent((run: Awaited<ReturnType<typeof readBranchRun>>) => {
    if (start) setWatch(current => watchRun(current, run, { start_id: start.id, ask_id: start.ask_id, early: !start.asked }));
  });
  useEffect(() => {
    if (startId === null) return;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async ({ signal }: AbortController) => {
      try {
        const run = await readBranchRun(workItemId, signal);
        if (!signal.aborted) took(run);
      } catch {
        /* The lines stay as the last read drew them. */
      }
      if (!signal.aborted && controller) timer = setTimeout(read, BRANCH_RUN_POLL_MS, controller);
    };
    const stop = () => {
      controller?.abort();
      controller = null;
      clearTimeout(timer);
    };
    const follow = () => {
      if (document.hidden) stop();
      else if (!controller) {
        controller = new AbortController();
        void read(controller);
      }
    };
    follow();
    document.addEventListener('visibilitychange', follow);
    return () => {
      document.removeEventListener('visibilitychange', follow);
      stop();
    };
  }, [workItemId, startId]);
  return watch !== null && watch.start_id === startId ? watch.progress : null;
}
