import { useRef, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import { factoryLaunch } from '../../../platform/host';

/* Each relaunch's call on desktop main, and the diagnostic a thrown call logs. */
const FAILURE_CODES = { resumeAgent: 'resume_agent_failed', startAgain: 'start_again_failed' } as const;

export interface Relaunch {
  readonly pending: boolean;
  readonly failed: boolean;
  relaunch(): Promise<void>;
}

/*
 * Resume relaunches an agent whose process exited without Cowork asking, and
 * Start again relaunches a Codex tab's trust step with its start line, both
 * in the same Terminal. A click keeps its button off until desktop main's new
 * launch reaches the tab with its own launch sequence, so a second click
 * can't ask again; a refusal leaves a short line beside it. The agent's tab
 * holds both, so hiding its Terminal keeps a pending click. `rowLaunchSeq`
 * is the launch the agent's row names, which Start again sends when this run
 * holds no tab of the agent, as after a restart; desktop main relaunches
 * that launch, and the sidecar refuses it when it owes no start line.
 */
export function useRelaunch(sessionId: string, launchSeq: number | undefined, call: keyof typeof FAILURE_CODES,
  rowLaunchSeq?: number): Relaunch {
  const [attempt, setAttempt] = useState<{ launchSeq: number | undefined; state: 'pending' | 'failed' } | null>(null);
  const sending = useRef(false);
  const state = attempt && attempt.launchSeq === launchSeq ? attempt.state : null;
  async function relaunch() {
    if (sending.current || state === 'pending') return;
    sending.current = true;
    setAttempt({ launchSeq, state: 'pending' });
    let ok = false;
    try {
      const sent = rowLaunchSeq === undefined ? factoryLaunch[call]?.(sessionId) : factoryLaunch[call]?.(sessionId, rowLaunchSeq);
      ok = (await sent)?.ok === true;
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', FAILURE_CODES[call], error);
    }
    sending.current = false;
    setAttempt({ launchSeq, state: ok ? 'pending' : 'failed' });
  }
  return { pending: state === 'pending', failed: state === 'failed', relaunch };
}
