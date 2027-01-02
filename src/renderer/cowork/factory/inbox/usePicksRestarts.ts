/*
 * The window's restarts for saved picks. A model, effort or Ultracode the
 * user picked on a running Claude Code agent reaches it only as its process
 * starts. The sidecar says on the agent's row when nothing the end of that
 * process would cut is left (InboxAgent.picks_restart_due), and the window
 * then asks desktop main to start the agent again
 * (src/main/factory/picks-restart.ts). Main holds the restart while the
 * agent's Terminal shows text nobody sent or a turn, so the window asks again
 * while the row says due. Restart now asks main itself (useRunningPicks).
 */
import { useEffect, useRef } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { PicksRestartRequest } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { InboxAgent } from './inboxModel';

const LOGGER = 'renderer.factory.picks-restarts';

/* How long the window waits before it asks again for a restart main held. */
export const PICKS_RESTART_RETRY_MS = 2_000;

/* Asks desktop main once, and answers whether to ask for the launch again:
   only a held restart is. */
async function askAgain(request: PicksRestartRequest): Promise<boolean> {
  try {
    const outcome = await factoryLaunch.restartForPicks?.(request);
    if (outcome?.kind === 'held') return true;
    if (outcome && outcome.kind !== 'restarted') {
      diagnostic(LOGGER, 'WARNING', 'factory_picks_restart_not_done', { outcome: outcome.kind });
    }
    /* Main may not hold the agent's tab yet, as while Cowork restores it. */
    return outcome?.kind === 'not_restarted' && !outcome.ended;
  } catch (cause) {
    diagnostic(LOGGER, 'WARNING', 'factory_picks_restart_call_failed', cause);
    return true;
  }
}

/* Mounted once for the window, beside usePlanRestarts. */
export function usePicksRestarts(agents: readonly InboxAgent[], live: boolean): void {
  /* The launches to restart now, by session. */
  const due = useRef(new Map<string, number>());
  /* The launches a request or a wait for the next one is out for, and those not to ask for again. */
  const asking = useRef(new Set<string>());
  const settled = useRef(new Set<string>());
  useEffect(() => {
    due.current = new Map(live ? agents.flatMap(agent => agent.picks_restart_due && agent.launch_seq !== null
      ? [[agent.session_id, agent.launch_seq] as const] : []) : []);
    const ask = (sessionId: string, launchSeq: number) => {
      const key = `${sessionId}:${launchSeq}`;
      if (asking.current.has(key) || settled.current.has(key)) return;
      asking.current.add(key);
      void askAgain({ sessionId, launchSeq, now: false }).then((again) => {
        if (!again) settled.current.add(key);
        setTimeout(() => {
          asking.current.delete(key);
          if (due.current.get(sessionId) === launchSeq) ask(sessionId, launchSeq);
        }, again ? PICKS_RESTART_RETRY_MS : 0);
      });
    };
    for (const [sessionId, launchSeq] of due.current) ask(sessionId, launchSeq);
  }, [agents, live]);
  useEffect(() => () => { due.current = new Map(); }, []);
}
