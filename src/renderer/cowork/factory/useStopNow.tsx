/*
 * Pause and Stop through desktop main's stop IPC, and what the control shows
 * after the click. Pause has the agent write a note on where it is, then
 * rest. Stop ends it at once, with no note. A stop the agent's state doesn't
 * allow changes nothing and reads as accepted, so a control follows the
 * agent's own row (agentControl.ts), and only a request that never reached
 * the sidecar reads as failed.
 */
import { useRef, useState } from 'react';
import type { SessionState } from '../../../shared/factory-contract';
import { factoryLaunch } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';
import { INACTIVE_SESSION_STATES } from './inbox/inboxModel';

export type StopNowState = 'ready' | 'sending' | 'accepted' | 'failed';

export interface StopNowOptions {
  /* Stop with Ctrl+C, after Esc didn't end the turn. */
  force?: boolean;
  /* Also interrupts a Stop that waits for the agent's tool to finish. */
  interruptPending?: boolean;
}

/* What a control asked for last, which its failure names. */
export type StopVerb = 'pause' | 'stop';

/* Pause and Stop for one agent, sharing the state of the latest request. A
   Pause's request can still run when the user presses Stop, and its answer
   then changes nothing.
   Once the agent's own state (`agentState`) says it no longer runs, the
   latest request is over, so its line goes and stays gone once the agent
   resumes. */
export function useStopRequests(sessionId: string, agentState: SessionState | null = null) {
  const [state, setState] = useState<StopNowState>('ready');
  const [verb, setVerb] = useState<StopVerb>('stop');
  const latest = useRef(0);
  if ((state === 'accepted' || state === 'failed') && agentState !== null && INACTIVE_SESSION_STATES.has(agentState)) setState('ready');
  async function send(asked: StopVerb, request: () => Promise<boolean>) {
    const own = ++latest.current;
    setVerb(asked);
    setState('sending');
    const ended = await request().then(accepted => (accepted ? 'accepted' : 'failed'), () => 'failed' as const);
    if (own === latest.current) setState(ended);
  }
  return {
    state,
    verb,
    pause: () => send('pause', () => factoryLaunch.stop(sessionId)),
    stop: ({ force = false, interruptPending = !force }: StopNowOptions = {}) =>
      send('stop', () => factoryLaunch.stopNow(sessionId, force, interruptPending)),
  };
}

export type StopRequests = ReturnType<typeof useStopRequests>;

export interface StopNowResultProps {
  state: StopNowState;
  verb: StopVerb;
  className?: string;
  /* Says a request that went through to a screen reader alone, where the
     agent's own chip and line show what it did. */
  quiet?: boolean;
  /* The caller's box may cut the line, so its hover holds it whole. */
  hover?: boolean;
}

export function StopNowResult({ state, verb, className, quiet = false, hover = false }: StopNowResultProps) {
  const { t } = useTranslation('factory');
  if (state === 'accepted') {
    const text = t(verb === 'pause' ? 'stop.pauseRequested' : 'stop.requested');
    return <span role="status" className={quiet ? 'sr-only' : className} title={hover && !quiet ? text : undefined}>{text}</span>;
  }
  if (state === 'failed') {
    const text = t(verb === 'pause' ? 'stop.pauseFailed' : 'stop.requestFailed');
    return <span role="alert" className={className} title={hover ? text : undefined}>{text}</span>;
  }
  return null;
}
