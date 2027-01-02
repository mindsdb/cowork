import { useEffect, useState } from 'react';
import type { HeldSetup } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { readFirstStart, type LaunchOpening } from './firstStart';

export function useFirstStart(workItemId: string | null, revision: string | number) {
  return useOpening(workItemId, revision, readFirstStart);
}

export function useOpening<T extends LaunchOpening>(workItemId: string | null, revision: string | number,
  reader: (id: string, signal: AbortSignal) => Promise<T | null>) {
  const [read, setRead] = useState<{
    workItemId: string; revision: string | number; record: T | null; held: HeldSetup | null; failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!workItemId) return;
    const id = workItemId;
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout> | undefined;
    async function readCurrent() {
      const record = await reader(id, controller.signal);
      // Main can still be in preflight when the server reports the approval.
      // Its scoped lookup waits for that launch to finish preparing the worktree.
      const answer = record && record.state !== 'open' ? await factoryLaunch.heldSetup(record.ask_id) : null;
      // A first agent makes no branch, so only a held setup applies here.
      const held = answer?.code === 'setup_failed' ? answer : null;
      if (controller.signal.aborted) return;
      setRead({ workItemId: id, revision, record, held, failed: false });
      // Confirming a hosted spawn changes the launch record even when the list of open asks stays empty.
      if (record?.state === 'approved' && record.session_id && !held) poll = setTimeout(refresh, 2_000);
    }
    function refresh() {
      void readCurrent().catch(() => {
        if (!controller.signal.aborted) setRead({ workItemId: id, revision, record: null, held: null, failed: true });
      });
    }
    refresh();
    return () => { controller.abort(); clearTimeout(poll); };
  }, [workItemId, revision, reader]);
  return read?.workItemId === workItemId ? { ...read, refreshing: read.revision !== revision } : null;
}
