/*
 * The window's plan restarts. The sidecar decides which Claude Code agent
 * starts again for an approval of its plan that it holds, and says so on the
 * agent's row (InboxAgent.plan_restart). For each such row the window asks
 * desktop main to start that agent again, one request at a time for each
 * agent and launch, and once for each state of the agent, until an answer
 * ended the launch's process. Main ends the launch's process and resumes
 * the agent (src/main/factory/plan-restart.ts), with the row's picks, which
 * the agent's page names while it restarts. Nothing here decides whether to
 * restart: a row without plan_restart starts nothing.
 */
import { useEffect, useRef } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import { planRestartEnded, planRestartKey, type PlanRestartRequest } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { InboxAgent } from './inboxModel';

const LOGGER = 'renderer.factory.plan-restarts';

/* The restart the row asks for, or null for a row that holds no go or names
   no launch. */
export function planRestartRequest(agent: Pick<InboxAgent, 'session_id' | 'launch_seq' | 'plan_restart'>): PlanRestartRequest | null {
  const picks = agent.plan_restart;
  return picks && agent.launch_seq !== null
    ? { sessionId: agent.session_id, launchSeq: agent.launch_seq, effort: picks.effort, ultracode: picks.ultracode } : null;
}

/* Asks desktop main for one restart, and answers whether its answer ended
   the launch's process. A restart that ended the process and started
   nothing, a refused request, and a call that failed, are logged. Main logs
   a restart that ended nothing itself, a launch's not_found once
   (plan-restart.ts), so this window's asks again at each change of the
   agent's state log nothing more. A call that failed ended nothing: main's own outcome for
   the launch stops a later request from ending it twice. */
async function restart(request: PlanRestartRequest): Promise<boolean> {
  try {
    const outcome = await factoryLaunch.restartForPlan?.(request);
    if (outcome?.kind === 'refused' || (outcome?.kind === 'not_restarted' && outcome.ended)) {
      diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_not_done', { outcome: outcome.kind });
    }
    return outcome !== undefined && planRestartEnded(outcome);
  } catch (cause) {
    diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_call_failed', cause);
    return false;
  }
}

/* Mounted once for the window, beside the Auto sender. While the window's
   view of the store is live, asks desktop main to start again each agent
   whose row says `plan_restart`, one request at a time for each agent and
   launch. A launch whose answer ended its process is not asked for again;
   one whose answer ended nothing, as before its tab was ready, is asked for
   again once the agent's state changes, the one change of its row that says
   main may now hold its tab. A snapshot read that changes only other fields
   of the row, such as its last signal or its mail, asks nothing. */
export function usePlanRestarts(agents: readonly InboxAgent[], live: boolean): void {
  /* The launches whose answer ended their process, and those a request is out for. */
  const ended = useRef(new Set<string>());
  const asking = useRef(new Set<string>());
  /* The state each held launch was last asked at, while its row says `plan_restart`. */
  const askedFor = useRef(new Map<string, string>());
  useEffect(() => {
    if (!live) return;
    const held = new Set<string>();
    for (const agent of agents) {
      const request = planRestartRequest(agent);
      if (!request) continue;
      const key = planRestartKey(request);
      held.add(key);
      const state = agent.state ?? '';
      if (ended.current.has(key) || asking.current.has(key) || askedFor.current.get(key) === state) continue;
      askedFor.current.set(key, state);
      asking.current.add(key);
      void restart(request).then((done) => {
        asking.current.delete(key);
        if (done) ended.current.add(key);
      });
    }
    for (const key of askedFor.current.keys()) if (!held.has(key)) askedFor.current.delete(key);
  }, [agents, live]);
}
