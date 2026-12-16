import { useRef, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { FactorySkillPreview, RefusedSkill } from '../../../../shared/factory-contract';
import type { LibraryFolderOverlap, ResumeFailure, ResumeResult, StartAgainRow } from '../../../../shared/factory-launch';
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
  /* The Library folder and the agent config folder that stopped the last
     relaunch, when one of the tab's config folders is, holds or sits inside
     a Project's Library folder, or null. */
  readonly libraryOverlap: LibraryFolderOverlap | null;
  /* The skill the sidecar refused the last relaunch for, when desktop main
     named one, or null. */
  readonly refusedSkill: RefusedSkill | null;
  readonly dependency: FactorySkillPreview['refusal'];
  relaunch(): Promise<void>;
}

/*
 * Resume relaunches an agent whose process exited without Cowork asking, and
 * the trust step's Start or Resume relaunches a Codex tab's trust step, with
 * its start line or as a resume, both in the same Terminal. A click keeps its
 * button off until desktop main's new launch reaches the tab with its own
 * launch sequence, so a second click can't ask again; a refusal leaves a
 * short line beside it. The agent's tab holds both, so hiding its Terminal
 * keeps a pending click. `row` is the launch the agent's row names and the
 * intent that row needs (stoppedStartAgain() in ../inbox/inboxModel.ts),
 * which the trust step's Start or Resume sends when this run holds no tab of
 * the agent, as after a restart; desktop main relaunches that launch with
 * that intent, and the sidecar refuses an intent the launch doesn't take. A
 * refusal for a missing extra folder keeps the folder, one for a Library
 * folder over the tab's config folders keeps both folders, and one for a
 * skill keeps the skill, so the line names them.
 */
export function useRelaunch(sessionId: string, launchSeq: number | undefined, call: keyof typeof FAILURE_CODES,
  row: StartAgainRow | null = null): Relaunch {
  const [attempt, setAttempt] = useState<{
    launchSeq: number | undefined; state: 'pending' | 'failed'; refusal: Extract<ResumeResult, { ok: false }> | null;
  } | null>(null);
  const sending = useRef(false);
  const current = attempt && attempt.launchSeq === launchSeq ? attempt : null;
  const state = current?.state ?? null;
  async function relaunch() {
    if (sending.current || state === 'pending') return;
    sending.current = true;
    setAttempt({ launchSeq, state: 'pending', refusal: null });
    let result: ResumeResult | undefined;
    try {
      const sent = call === 'resumeAgent' ? factoryLaunch.resumeAgent?.(sessionId)
        : row ? factoryLaunch.startAgain?.(sessionId, row) : factoryLaunch.startAgain?.(sessionId);
      result = await sent;
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', FAILURE_CODES[call], error);
    }
    sending.current = false;
    setAttempt({ launchSeq, state: result?.ok ? 'pending' : 'failed', refusal: result && !result.ok ? result : null });
  }
  const refusal = current?.refusal;
  return {
    pending: state === 'pending', failed: state === 'failed', reason: refusal?.reason ?? null,
    missingFolder: refusal?.reason === 'extra_folder_unavailable' ? refusal.folder : null,
    libraryOverlap: refusal?.reason === 'library_folder_overlaps_config' ? refusal.overlap : null,
    refusedSkill: refusal?.reason === 'skill_unavailable' ? refusal.skill : null,
    dependency: refusal?.reason === 'skill_missing' || refusal?.reason === 'skill_cycle'
      ? { code: refusal.reason, name: refusal.slug ?? refusal.chain?.at(-1) ?? '', chain: refusal.chain ?? [] } : null,
    relaunch,
  };
}
