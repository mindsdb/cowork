import type { ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import type { ResumeResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { ClaudeTrustQuestion } from './ClaudeTrustQuestion';
import { recordsClaudeTrust, useClaudeTrust } from './useClaudeTrust';

/* A shell without Start again starts nothing, and a later try can't change that. */
const NO_START_AGAIN: ResumeResult = { ok: false, reason: 'not_found' };

/* Whether an agent that waits to trust `folder` (trustWaitFolder) offers
   Answer: the Project's trust question answers the folder, and this window's
   answers reach Claude Code (recordsClaudeTrust). Open Terminal answers
   every other folder. */
export function answersTrustWait(folder: ClaudeTrustWaitFolder | null): folder is ClaudeTrustWaitFolder {
  return folder !== null && folder.answerable && recordsClaudeTrust();
}

/*
 * Answer's question, for a Claude Code agent that waits on Claude Code's
 * folder-trust prompt: the Project's trust question in its wait form, whose
 * Save records the answers and asks desktop main to start the agent again
 * in its Terminal, so Cowork writes the trust before Claude Code starts.
 * It lists only the folders the agent waits on that the question answers
 * (readClaudeTrustAnswers with the agent's session).
 * Desktop main reads the agent's row again at that call and starts nothing
 * once the agent got past the prompt. Nothing starts without the Save. The
 * dialog shows once the Project's folders are read, or with why they
 * couldn't be.
 */
export function ClaudeTrustWaitQuestion({ projectId, sessionId, agentName, onClose }: {
  projectId: string;
  sessionId: string;
  agentName: string;
  onClose: () => void;
}) {
  const trust = useClaudeTrust(projectId, { active: true, sessionId });
  const { load } = trust;
  if (load.kind !== 'ready' && load.kind !== 'failed') return null;
  return <ClaudeTrustQuestion
    wait={{ agent: agentName, startAgain: () => factoryLaunch.startAgain?.(sessionId) ?? Promise.resolve(NO_START_AGAIN) }}
    rows={load.kind === 'ready' ? load.rows : []} readFailure={load.kind === 'failed' ? load.failure : null}
    onSave={trust.save} onStale={trust.reread} onClose={onClose} />;
}
