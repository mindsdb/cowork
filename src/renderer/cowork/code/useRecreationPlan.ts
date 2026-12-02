import { useEffect, useState } from 'react';
import { codingApi, type RecoveryPlan } from './api';
import { useAppVisible } from './useAppVisible';

export type RecreationPlan = RecoveryPlan | 'loading' | 'error' | null;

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
        const response = await codingApi.recoveryOptions(sessionId);
        // Older servers can also offer to restore the missing local copy.
        const options = response.options.filter(option => option.mode === 'recreate');
        plan = options.length ? { ...response, options } : null;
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
