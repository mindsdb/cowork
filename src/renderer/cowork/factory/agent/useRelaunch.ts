import { useRef, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { RefusedSkill } from '../../../../shared/factory-contract';
import type { ResumeFailure, StartAgainRow } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';

/* Each relaunch's call on desktop main, and the diagnostic a thrown call logs. */
const FAILURE_CODES = { resumeAgent: 'resume_agent_failed', startAgain: 'start_again_failed' } as const;

export interface Relaunch {
  readonly pending: boolean;
  readonly failed: boolean;
  /* Why the last click launched nothing, as desktop main said, or null
     when it said nothing, as for a call that threw. */
  readonly reason: ResumeFailure | null;
  /* The Project's extra folder that stopped the last relaunch, when desktop
     main named one, or null. */
  readonly missingFolder: string | null;
  /* The skill the sidecar refused the last relaunch for, when desktop main
     named one, or null. */
  readonly refusedSkill: RefusedSkill | null;
  relaunch(): Promise<void>;
}

/*
 * Resume relaunches an agent whose process exited without Cowork asking, and
 * Start again relaunches a Codex tab's trust step with its start line, both
 * in the same Terminal. A click keeps its button off until desktop main's new
 * launch reaches the tab with its own launch sequence, so a second click
 * can't ask again; a refusal leaves a short line beside it. The agent's tab
 * holds both, so hiding its Terminal keeps a pending click. `row` is the
 * launch the agent's row names and the intent that row needs
 * (stoppedStartAgain() in ../inbox/inboxModel.ts), which Start again sends
 * when this run holds no tab of the agent, as after a restart; desktop main
 * relaunches that launch with that intent, and the sidecar refuses an
 * intent the launch doesn't take. A refusal for a missing extra folder
 * keeps the folder, and a refusal for a skill keeps the skill, so the line
 * names it.
 */
export function useRelaunch(sessionId: string, launchSeq: number | undefined, call: keyof typeof FAILURE_CODES,
  row: StartAgainRow | null = null): Relaunch {
  const [attempt, setAttempt] = useState<{
    launchSeq: number | undefined; state: 'pending' | 'failed'; reason: ResumeFailure | null; missingFolder: string | null;
    refusedSkill: RefusedSkill | null;
  } | null>(null);
  const sending = useRef(false);
  const current = attempt && attempt.launchSeq === launchSeq ? attempt : null;
  const state = current?.state ?? null;
  async function relaunch() {
    if (sending.current || state === 'pending') return;
    sending.current = true;
    setAttempt({ launchSeq, state: 'pending', reason: null, missingFolder: null, refusedSkill: null });
    let ok = false;
    let reason: ResumeFailure | null = null;
    let missingFolder: string | null = null;
    let refusedSkill: RefusedSkill | null = null;
    try {
      const sent = call === 'resumeAgent' ? factoryLaunch.resumeAgent?.(sessionId)
        : row ? factoryLaunch.startAgain?.(sessionId, row) : factoryLaunch.startAgain?.(sessionId);
      const result = await sent;
      ok = result?.ok === true;
      if (result && !result.ok) {
        reason = result.reason;
        if (result.reason === 'extra_folder_unavailable') missingFolder = result.folder;
        if (result.reason === 'skill_unavailable') refusedSkill = result.skill;
      }
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', FAILURE_CODES[call], error);
    }
    sending.current = false;
    setAttempt({ launchSeq, state: ok ? 'pending' : 'failed', reason, missingFolder, refusedSkill });
  }
  const failed = current?.state === 'failed' ? current : null;
  return {
    pending: state === 'pending', failed: state === 'failed', reason: failed?.reason ?? null, missingFolder: failed?.missingFolder ?? null,
    refusedSkill: failed?.refusedSkill ?? null, relaunch,
  };
}
