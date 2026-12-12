/*
 * Stop now through desktop main's stop IPC, and what the control shows after
 * the click. A repeated agent's ask group and an Agents row share it. The
 * sidecar refuses a stop the agent's state doesn't allow, which reads as a
 * failed request.
 */
import { useState } from 'react';
import { factoryLaunch } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';

export type StopNowState = 'ready' | 'sending' | 'accepted' | 'failed';

export interface StopNowOptions {
  /* Force stop, after the sidecar offered it. */
  force?: boolean;
  /* Stop now on a stop that waits for the agent's tool to finish. */
  interruptPending?: boolean;
}

export function useStopNow(sessionId: string) {
  const [state, setState] = useState<StopNowState>('ready');
  async function stop({ force = false, interruptPending = false }: StopNowOptions = {}) {
    setState('sending');
    try {
      setState(await factoryLaunch.stopNow(sessionId, force, interruptPending) ? 'accepted' : 'failed');
    } catch {
      setState('failed');
    }
  }
  return { state, stop };
}

export function StopNowResult({ state, className }: { state: StopNowState; className?: string }) {
  const { t } = useTranslation('factory');
  if (state === 'accepted') return <span role="status" className={className}>{t('stop.requested')}</span>;
  if (state === 'failed') return <span role="alert" className={className}>{t('stop.requestFailed')}</span>;
  return null;
}
