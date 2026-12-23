/*
 * Stop and Stop now through desktop main's stop IPC, and what the control
 * shows after the click. Stop is the graceful stop: the agent writes a note
 * on where it is, then stops. A repeated agent's ask group shows Stop now, and
 * an Agents row shows both, with one result line for its latest request. The
 * sidecar refuses a stop the agent's state doesn't allow, which reads as a
 * failed request.
 */
import { useState } from 'react';
import type { SessionState } from '../../../shared/factory-contract';
import { factoryLaunch } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';
import { INACTIVE_SESSION_STATES } from './inbox/inboxModel';

export type StopNowState = 'ready' | 'sending' | 'accepted' | 'failed';

export interface StopNowOptions {
  /* Force stop, after the sidecar offered it. */
  force?: boolean;
  /* Stop now on a stop that waits for the agent's tool to finish. */
  interruptPending?: boolean;
}

/* Stop and Stop now for one agent, sharing the state of the latest request.
   Once the agent's own state (`agentState`) says it no longer runs, an
   accepted request is over, so its line goes and stays gone once the agent
   resumes. */
export function useStopRequests(sessionId: string, agentState: SessionState | null = null) {
  const [state, setState] = useState<StopNowState>('ready');
  if (state === 'accepted' && agentState !== null && INACTIVE_SESSION_STATES.has(agentState)) setState('ready');
  async function send(request: () => Promise<boolean>) {
    setState('sending');
    try {
      setState(await request() ? 'accepted' : 'failed');
    } catch {
      setState('failed');
    }
  }
  return {
    state,
    stop: () => send(() => factoryLaunch.stop(sessionId)),
    stopNow: ({ force = false, interruptPending = false }: StopNowOptions = {}) =>
      send(() => factoryLaunch.stopNow(sessionId, force, interruptPending)),
  };
}

export function useStopNow(sessionId: string) {
  const { state, stopNow } = useStopRequests(sessionId);
  return { state, stop: stopNow };
}

export interface StopNowResultProps {
  state: StopNowState;
  className?: string;
  /* The caller's box may cut the line, so its hover holds it whole. */
  hover?: boolean;
}

export function StopNowResult({ state, className, hover = false }: StopNowResultProps) {
  const { t } = useTranslation('factory');
  const title = (text: string) => hover ? text : undefined;
  if (state === 'accepted') return <span role="status" className={className} title={title(t('stop.requested'))}>{t('stop.requested')}</span>;
  if (state === 'failed') return <span role="alert" className={className} title={title(t('stop.requestFailed'))}>{t('stop.requestFailed')}</span>;
  return null;
}
