import { diagnostic } from '../../shared/diagnostics';
import type { HeldPlanGo } from '../../shared/factory-contract';
import type { PlanRestartOutcome, PlanRestartRequest, ResumeResult } from '../../shared/factory-launch';

/*
 * The start again of a Claude Code writer whose own plan the window approved
 * with an effort or Ultracode its process doesn't run at. The sidecar takes
 * that approval with a deny that holds the agent in plan mode, saves the
 * picks for the agent's next start, and says `restart` on the answer's
 * receipt (cowork-server's cowork/factory/plan_picks.py). The window then
 * hands the approval here (`request`), and desktop main:
 *
 * 1. waits until the plan's ask is no longer open, which happens once the
 *    agent's turn stops on the deny. Ending the process while the ask is
 *    still open would withdraw it, and the go would be lost. After
 *    PLAN_RESTART_WAIT_MS it gives up and leaves the agent as it is;
 * 2. ends the agent's process with no ended card and resumes its
 *    conversation (the launcher's restartAgent, the kill-then-resume path
 *    the MindsHub resume takes). The relaunch answer then carries
 *    `held_plan_go`, whose mode the process starts in (resume-args.ts);
 * 3. once that launch's hooks report ready, types the go's line as the
 *    user's prompt, with the approval's note after a blank line, the way
 *    Continue types into an agent it resumed (agent-resume.ts's
 *    typeWhenReady), not through the window's send queue (`heldGoStarted`).
 *
 * The launcher calls `heldGoStarted` on every relaunch whose answer carries
 * `held_plan_go`, a restore after Cowork quit included, so the go's line
 * types whatever started the agent again. The sidecar sends the field only
 * on the first start after a held approval, and this module types each
 * launch's line once. A note lives only in the window that approved, so a
 * restore after a quit types the line alone.
 */

/* How long the window's restart waits for the plan's ask to close. */
export const PLAN_RESTART_WAIT_MS = 60_000;
/* How long the go's line waits for the new launch's hooks. A resume reopens
   the whole conversation, which can take longer than a Continue's wait. */
export const HELD_GO_HOOK_WAIT_MS = 60_000;

const LOGGER = 'main.factory.plan-restart';

/* Main's view of the open asks: the ask notifier's, which the Factory's
   event stream keeps current. */
export interface OpenAsksWatch {
  /* Whether the ask is open, or null while main holds no snapshot. */
  isOpen(askId: string, openedSeq: number): boolean | null;
  /* Calls `listener` after each change of the open asks; answers its unsubscribe. */
  onChange(listener: () => void): () => void;
}

/* A relaunch whose answer carries a held approval of the agent's plan. */
export interface HeldGoStart {
  readonly sessionId: string;
  readonly launchSeq: number;
  readonly go: HeldPlanGo;
}

export interface PlanRestartClock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

export interface PlanRestartDeps {
  readonly asks: () => OpenAsksWatch | null;
  /* Ends the agent's process with no ended card and resumes its conversation. */
  readonly restart: (sessionId: string) => Promise<ResumeResult>;
  /* Types `text` as the user's prompt once the launch's hooks report ready,
     within HELD_GO_HOOK_WAIT_MS; true once Enter landed (agent-resume.ts). */
  readonly typeWhenReady: (sessionId: string, launchSeq: number, text: string) => Promise<boolean>;
  readonly clock: PlanRestartClock;
}

export interface PlanRestart {
  request(request: PlanRestartRequest): Promise<PlanRestartOutcome>;
  heldGoStarted(start: HeldGoStart): Promise<void>;
}

/* The go's line, with the approval's note after a blank line when there is one. */
export function heldGoText(go: HeldPlanGo, note: string | null): string {
  return note ? go.line + '\n\n' + note : go.line;
}

export function createPlanRestart(deps: PlanRestartDeps): PlanRestart {
  /* The note each session's approval added, until its go's line types it. */
  const notes = new Map<string, string>();
  /* Each launch whose go's line this run typed, by session and launch. */
  const typed = new Set<string>();

  /* Whether the ask left the open asks before PLAN_RESTART_WAIT_MS passed. */
  function closed({ askId, openedSeq }: PlanRestartRequest): Promise<boolean> {
    const watch = deps.asks();
    if (watch?.isOpen(askId, openedSeq) === false) return Promise.resolve(true);
    return new Promise(resolve => {
      let stop = () => {};
      const timer = deps.clock.setTimeout(() => {
        stop();
        resolve(false);
      }, PLAN_RESTART_WAIT_MS);
      if (!watch) return;
      stop = watch.onChange(() => {
        if (watch.isOpen(askId, openedSeq) !== false) return;
        deps.clock.clearTimeout(timer);
        stop();
        resolve(true);
      });
    });
  }

  return {
    async request(request) {
      if (request.note) notes.set(request.sessionId, request.note);
      if (!await closed(request)) {
        notes.delete(request.sessionId);
        diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_ask_still_open', { session_id: request.sessionId });
        return { kind: 'still_open' };
      }
      const result = await deps.restart(request.sessionId);
      if (result.ok) return { kind: 'restarted' };
      notes.delete(request.sessionId);
      diagnostic(LOGGER, 'WARNING', 'factory_plan_restart_failed', { session_id: request.sessionId, relaunch_reason: result.reason });
      return { kind: 'not_restarted', reason: result.reason };
    },
    async heldGoStarted({ sessionId, launchSeq, go }) {
      const key = sessionId + ':' + launchSeq;
      if (typed.has(key)) return;
      typed.add(key);
      const note = notes.get(sessionId) ?? null;
      notes.delete(sessionId);
      const entered = await deps.typeWhenReady(sessionId, launchSeq, heldGoText(go, note)).catch(() => false);
      /* The agent then waits in its prompt with its plan approved, and the
         user can type the go there. */
      if (!entered) diagnostic(LOGGER, 'WARNING', 'factory_plan_go_not_typed', { session_id: sessionId });
    },
  };
}
