import { useEffect, useState } from 'react';
import { codingApi, type CodingSession, type RecoveryOption, type RecoveryPlan } from './api';
import { taskNeverStarted } from './composerNotices';
import { useAppVisible } from './useAppVisible';

export type RecreationPlan = RecoveryPlan | 'loading' | 'error' | null;

type RecoveryDestinations = 'any' | 'local-restore' | 'recreate' | 'none';

export function recoveryDestinations(session: CodingSession): RecoveryDestinations {
  if (session.task_mode === 'plan') {
    return session.computer_is_local !== false && session.workspace_path ? 'local-restore' : 'none';
  }
  return taskNeverStarted(session) ? 'recreate' : 'any';
}

export function permitsRecovery(option: RecoveryOption, destinations: RecoveryDestinations): boolean {
  // Older servers can offer a missing local copy or a worker that runs Plan tasks in Build mode.
  if (destinations === 'local-restore') return option.mode === 'restore' && option.computer.is_local !== false;
  return destinations === 'any' || (destinations === 'recreate' && option.mode === 'recreate');
}

export async function readRecoveryPlan(sessionId: string, destinations: RecoveryDestinations): Promise<RecoveryPlan> {
  const plan = await codingApi.recoveryOptions(sessionId);
  return { ...plan, options: plan.options.filter(option => permitsRecovery(option, destinations)) };
}

/** A task without a local workspace can still have a fresh-copy destination. */
export function useRecreationPlan(sessionId: string | null): RecreationPlan {
  const visible = useAppVisible();
  const [result, setResult] = useState<{ id: string; plan: RecreationPlan } | null>(null);

  useEffect(() => {
    if (!sessionId || !visible) return;
    let cancelled = false;
    let timer: number;
    const refresh = async () => {
      let plan: RecreationPlan;
      try {
        const response = await readRecoveryPlan(sessionId, 'recreate');
        plan = response.options.length ? response : null;
      } catch {
        plan = 'error';
      }
      if (cancelled) return;
      setResult(current => plan === 'error' && current?.id === sessionId ? current : { id: sessionId, plan });
      // A worker can connect or free its slot while the interrupted task is open.
      timer = window.setTimeout(refresh, 15_000);
    };
    void refresh();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, visible]);

  if (!sessionId) return null;
  return result?.id === sessionId ? result.plan : 'loading';
}
