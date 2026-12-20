import type { ResumeResult } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { SkillRefusal } from '../launch/LaunchChecks';
import { ClaudeTrustQuestion } from './ClaudeTrustQuestion';
import { useClaudeTrust } from './useClaudeTrust';

/* A shell without Start again starts nothing, and a later try can't change
   that. Every shell that reads Claude Code's trust has it, so recordsClaudeTrust
   keeps Answer from any shell that would answer this. */
const NO_START_AGAIN: ResumeResult = { ok: false, reason: 'not_found' };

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
 * couldn't be, as when the sidecar's version couldn't be read: Close, then
 * Answer, reads it again.
 */
export function ClaudeTrustWaitQuestion({ projectId, sessionId, agentName, onClose }: {
  projectId: string;
  sessionId: string;
  agentName: string;
  onClose: () => void;
}) {
  const trust = useClaudeTrust(projectId, { active: true, sessionId });
  const { load } = trust;
  if (load.kind === 'loading') return null;
  return <ClaudeTrustQuestion
    wait={{
      agent: agentName, startAgain: () => factoryLaunch.startAgain?.(sessionId) ?? Promise.resolve(NO_START_AGAIN),
      skillRefusal: (dependency) => <SkillRefusal {...dependency} agent={agentName} />,
    }}
    rows={load.kind === 'ready' ? load.rows : []}
    readFailure={load.kind === 'failed' ? load.failure : load.kind === 'off' ? 'failed' : null}
    onSave={trust.save} onStale={trust.reread} onClose={onClose} />;
}
