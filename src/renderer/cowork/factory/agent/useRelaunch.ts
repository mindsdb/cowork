import { useRef, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import { factoryLaunch } from '../../../platform/host';

/*
 * Resume relaunches an agent whose process exited without Cowork asking, and
 * Start again relaunches a Codex tab's trust step with its start line, both
 * in the same Terminal. A click keeps its button off until desktop main's new
 * launch reaches the tab with its own launch sequence, so a second click
 * can't ask again; a refusal leaves a short line beside it.
 */
export function useRelaunch(sessionId: string, launchSeq: number | undefined, call: 'resumeAgent' | 'startAgain') {
  const [attempt, setAttempt] = useState<{ launchSeq: number | undefined; state: 'pending' | 'failed' } | null>(null);
  const sending = useRef(false);
  const state = attempt && attempt.launchSeq === launchSeq ? attempt.state : null;
  async function relaunch() {
    if (sending.current || state === 'pending') return;
    sending.current = true;
    setAttempt({ launchSeq, state: 'pending' });
    let ok = false;
    try {
      ok = (await factoryLaunch[call]?.(sessionId))?.ok === true;
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', call === 'resumeAgent' ? 'resume_agent_failed' : 'start_again_failed', error);
    }
    sending.current = false;
    setAttempt({ launchSeq, state: ok ? 'pending' : 'failed' });
  }
  return { pending: state === 'pending', failed: state === 'failed', relaunch };
}
