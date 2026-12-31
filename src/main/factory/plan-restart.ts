import { diagnostic } from '../../shared/diagnostics';
import type { HeldPlanGo } from '../../shared/factory-contract';
import { planRestartEnded, planRestartKey, type PlanRestartOutcome, type PlanRestartRequest, type ResumeResult } from '../../shared/factory-launch';

/*
 * The start again of a Claude Code writer whose own plan was approved with
 * an effort or Ultracode its process doesn't run at. The sidecar allows that
 * plan, stops the agent at the plan's PostToolUse hook before it does any
 * work (the hook relay prints that answer for Claude Code, cowork-hook.ts),
 * saves the picks for the agent's next start, and keeps the approval's note.
 * Once the plan's ask closed as answered with that held approval, the
 * agent's row says `plan_restart`, the picks it starts again on
 * (cowork-server's cowork/factory/plan_picks.py). The sidecar alone decides
 * which agent starts again: the window reads the row and asks here for each
 * agent and launch (`request`), and desktop main:
 *
 * 1. ends that launch's process with no ended card and resumes the agent's
 *    conversation (the launcher's restartAgent, the kill-then-resume path
 *    the MindsHub resume takes), with the request's picks on the agent's
 *    page as the restart line until the go typed or didn't
 *    (HostedAgentInfo.planRestart). The relaunch answer then carries
 *    `held_plan_go`, whose mode the process starts in (resume-args.ts);
 * 2. once that launch's hooks report ready, types the go's line as the
 *    user's prompt, with the approval's note after a blank line, the way
 *    Continue types into an agent it resumed (agent-resume.ts's
 *    typeWhenReady), not through the window's send queue (`heldGoStarted`).
 *
 * The launcher calls `heldGoStarted` on every relaunch whose answer carries
 * `held_plan_go`: this start again, a Resume after a start again that
 * failed, and a restore after Cowork quit. The sidecar sends the field on
 * every relaunch of the plan's conversation until a prompt starts a turn in a
 * later launch, and this module types each launch's line once. When the line doesn't type, the agent's page shows it
 * for the user to paste (`untyped`), and nothing types it again.
 */

/* How long the go's line waits for the new launch's hooks. A resume reopens
   the whole conversation, which can take longer than a Continue's wait. */
export const HELD_GO_HOOK_WAIT_MS = 60_000;

const LOGGER = 'main.factory.plan-restart';

/* What the launcher's restart of an agent's launch did. `ended`: it ended
   the launch's process before the relaunch, so no later restart of that
   launch ends it again. False when it found no running process of that
   launch, or Cowork was stopping its agents, and ended nothing. */
export interface AgentRestart {
  readonly ended: boolean;
  readonly result: ResumeResult;
}

/* A relaunch whose answer carries a held approval of the agent's plan. */
export interface HeldGoStart {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly go: HeldPlanGo;
}

export interface PlanRestartDeps {
  /* Ends the process of the agent's launch `launchSeq` with no ended card
     and resumes its conversation, with the request's picks on the agent's
     page meanwhile. It ends nothing and answers not_found when this store
     runs no process of that launch. It throws only once it began to end the
     process. */
  readonly restart: (request: PlanRestartRequest) => Promise<AgentRestart>;
  /* Types `text` as the user's prompt once the launch's hooks report ready,
     within HELD_GO_HOOK_WAIT_MS; true once Enter landed (agent-resume.ts). */
  readonly typeWhenReady: (sessionId: string, launchSeq: number, text: string) => Promise<boolean>;
  /* The go typed with no note of the user's is a fixed line of Cowork's
     (launcher.ts's typesFixedLine). */
  readonly typesFixedLine: (sessionId: string, text: string) => void;
  /* Takes the restart line off the agent's page once this launch's go typed. */
  readonly typed: (sessionId: string, launchSeq: number) => void;
  /* Shows `text` on the agent's page as the go this launch never got, in
     place of the restart line. */
  readonly untyped: (sessionId: string, launchSeq: number, text: string) => void;
}

export interface PlanRestartService {
  request(request: PlanRestartRequest): Promise<PlanRestartOutcome>;
  heldGoStarted(start: HeldGoStart): Promise<void>;
}

/* The go's line, with the approval's note after a blank line when there is one. */
export function heldGoText(go: HeldPlanGo, note: string | null): string {
  return note ? go.line + '\n\n' + note : go.line;
}

export function createPlanRestart(deps: PlanRestartDeps): PlanRestartService {
  /* Each start again this run began, by agent and launch, with its outcome:
     while it runs, and after it once it ended the launch's process. */
  const restarts = new Map<string, Promise<PlanRestartOutcome>>();
  /* Each launch whose go's line this run typed, by agent and launch. */
  const typed = new Set<string>();
  /* Each launch this run logged as not_found, by agent and launch. Every
     window asks again for such a launch at each change of the agent's
     state, and each answer ends nothing, so the launch logs once. */
  const loggedNotFound = new Set<string>();

  /* A restart that threw answers `unavailable`, so the outcome a second
     request reads is never a rejection. The launcher throws only once it
     began to end the process, so that outcome ended it. */
  async function restart(request: PlanRestartRequest): Promise<PlanRestartOutcome> {
    const { sessionId, launchSeq } = request;
    let restarted: AgentRestart;
    try {
      restarted = await deps.restart(request);
    } catch (error) {
      diagnostic(LOGGER, 'ERROR', 'factory_plan_restart_threw', { session_id: sessionId }, error);
      return { kind: 'not_restarted', reason: 'unavailable', ended: true };
    }
    const { ended, result } = restarted;
    if (result.ok) return { kind: 'restarted' };
    const key = planRestartKey({ sessionId, launchSeq });
    if (result.reason !== 'not_found' || !loggedNotFound.has(key)) {
      if (result.reason === 'not_found') loggedNotFound.add(key);
      diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_failed', { session_id: sessionId, relaunch_reason: result.reason, ended });
    }
    return { kind: 'not_restarted', reason: result.reason, ended };
  }

  return {
    /* Every view of the store asks for the same agent and launch, so a
       request while one runs, or after one that ended the process, answers
       that one's outcome and ends nothing. A restart that ended nothing, as
       before the launch's tab was ready, leaves no outcome, so a later
       request tries again. */
    request(request) {
      const key = planRestartKey(request);
      const begun = restarts.get(key);
      if (begun) return begun;
      const outcome = restart(request);
      restarts.set(key, outcome);
      void outcome.then((answer) => {
        if (!planRestartEnded(answer) && restarts.get(key) === outcome) restarts.delete(key);
      });
      return outcome;
    },
    async heldGoStarted({ sessionId, launchSeq, go }) {
      const key = planRestartKey({ sessionId, launchSeq });
      if (typed.has(key)) return;
      typed.add(key);
      const text = heldGoText(go, go.note);
      const entered = await deps.typeWhenReady(sessionId, launchSeq, text).catch(() => false);
      if (entered) {
        /* A note is the user's own words. */
        if (!go.note) deps.typesFixedLine(sessionId, text);
        deps.typed(sessionId, launchSeq);
        return;
      }
      /* The agent then waits in its prompt with its plan approved, and the
         user pastes the go from the agent's page. */
      diagnostic(LOGGER, 'WARNING', 'factory_plan_go_not_typed', { session_id: sessionId });
      deps.untyped(sessionId, launchSeq, text);
    },
  };
}
