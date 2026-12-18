import { useRef, useState } from 'react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { FactorySkillPreview, RefusedSkill } from '../../../../shared/factory-contract';
import type { LibraryFolderOverlap, ResumeFailure, ResumeResult, StartAgainRow } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';

/* Each relaunch's call on desktop main, and the diagnostic a thrown call logs. */
const FAILURE_CODES = { resumeAgent: 'resume_agent_failed', startAgain: 'start_again_failed' } as const;

/* Why a relaunch launched nothing, as desktop main said: the reason, or
   null when it said none, as for a call that threw, and what the refusal
   named. A refusal for a missing extra folder names the folder, one for a
   Library folder over the tab's config folders names both folders, and one
   for a skill names the skill. resumeFailedLine() words it. */
export interface ResumeRefusal {
  readonly reason: ResumeFailure | null;
  readonly missingFolder: string | null;
  readonly libraryOverlap: LibraryFolderOverlap | null;
  readonly refusedSkill: RefusedSkill | null;
  readonly dependency: FactorySkillPreview['refusal'];
}

/* A failed relaunch's answer as a ResumeRefusal. */
export function resumeRefusal(result: Exclude<ResumeResult, { readonly ok: true }>): ResumeRefusal {
  return {
    reason: result.reason,
    missingFolder: result.reason === 'extra_folder_unavailable' ? result.folder : null,
    libraryOverlap: result.reason === 'library_folder_overlaps_config' ? result.overlap : null,
    refusedSkill: result.reason === 'skill_unavailable' ? result.skill : null,
    dependency: result.reason === 'skill_missing' || result.reason === 'skill_cycle'
      ? { code: result.reason, name: result.slug ?? result.chain?.at(-1) ?? '', chain: result.chain ?? [] } : null,
  };
}

/* The last click's ResumeRefusal holds why it launched nothing, with every
   field null while no click failed. */
export interface Relaunch extends ResumeRefusal {
  readonly pending: boolean;
  readonly failed: boolean;
  relaunch(): Promise<void>;
}

export const NO_REFUSAL: ResumeRefusal = { reason: null, missingFolder: null, libraryOverlap: null, refusedSkill: null, dependency: null };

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
    launchSeq: number | undefined; state: 'pending' | 'failed'; refusal: ResumeRefusal;
  } | null>(null);
  const sending = useRef(false);
  const current = attempt && attempt.launchSeq === launchSeq ? attempt : null;
  const state = current?.state ?? null;
  async function relaunch() {
    if (sending.current || state === 'pending') return;
    sending.current = true;
    setAttempt({ launchSeq, state: 'pending', refusal: NO_REFUSAL });
    let ok = false;
    let refusal = NO_REFUSAL;
    try {
      const sent = call === 'resumeAgent' ? factoryLaunch.resumeAgent?.(sessionId)
        : row ? factoryLaunch.startAgain?.(sessionId, row) : factoryLaunch.startAgain?.(sessionId);
      const result = await sent;
      ok = result?.ok === true;
      if (result && !result.ok) refusal = resumeRefusal(result);
    } catch (error) {
      diagnostic('renderer.factory', 'WARNING', FAILURE_CODES[call], error);
    }
    sending.current = false;
    setAttempt({ launchSeq, state: ok ? 'pending' : 'failed', refusal });
  }
  const refusal = current?.state === 'failed' ? current.refusal : NO_REFUSAL;
  return { ...refusal, pending: state === 'pending', failed: state === 'failed', relaunch };
}
