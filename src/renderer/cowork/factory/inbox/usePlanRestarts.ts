/*
 * The window's plan restarts. The sidecar decides which Claude Code agent
 * starts again for an approval of its plan that it holds, and says so on the
 * agent's row (InboxAgent.plan_go_held). For each such row the window asks
 * desktop main once per agent and launch to start that agent again, and main
 * ends the launch's process and resumes the agent
 * (src/main/factory/plan-restart.ts). Nothing here decides whether to
 * restart: a row without the flag starts nothing.
 */
import { useEffect, useRef } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { PlanRestartRequest } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { InboxAgent } from './inboxModel';

const LOGGER = 'renderer.factory.plan-restarts';

/* The key the window asks once for: the agent and the launch its row names. */
export function planRestartKey(request: PlanRestartRequest): string {
  return `${request.sessionId}:${request.launchSeq}`;
}

/* The restart the row asks for, or null for a row that holds no go or names
   no launch. */
export function planRestartRequest(agent: Pick<InboxAgent, 'session_id' | 'launch_seq' | 'plan_go_held'>): PlanRestartRequest | null {
  return agent.plan_go_held && agent.launch_seq !== null ? { sessionId: agent.session_id, launchSeq: agent.launch_seq } : null;
}

/* Asks desktop main for one restart. A restart that started nothing, and a
   call that failed, are logged and not sent again. */
async function restart(request: PlanRestartRequest): Promise<void> {
  try {
    const outcome = await factoryLaunch.restartForPlan?.(request);
    if (outcome && outcome.kind !== 'restarted') diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_not_done', { outcome: outcome.kind });
  } catch (cause) {
    diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_call_failed', cause);
  }
}

/* Mounted once for the window, beside the Auto sender. While the window's
   view of the store is live, asks desktop main once per agent and launch to
   start again each agent whose row says `plan_go_held`. */
export function usePlanRestarts(agents: readonly InboxAgent[], live: boolean): void {
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!live) return;
    for (const agent of agents) {
      const request = planRestartRequest(agent);
      if (!request) continue;
      const key = planRestartKey(request);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      void restart(request);
    }
  }, [agents, live]);
}
