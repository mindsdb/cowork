import type { ResumeFailure } from '../../../../shared/factory-launch';
import { host } from '../../../platform/host';
import { displayFolder } from '../../terminal/userTerminalLabels';
import type { Translate } from '../inbox/inboxLabels';
import { libraryFolderOverlapText } from '../launch/LaunchChecks';
import type { ResumeRefusal } from './useRelaunch';

/* The Resume refusals that have their own line, by desktop main's reason.
   Any other says only that the agent didn't resume. An answer from a
   sidecar older than this desktop says what a launch's go check says for
   it. A missing extra folder and a Library folder over the tab's agent
   config folders name their folders (resumeFailedLine). */
const RESUME_REFUSALS: Partial<Record<ResumeFailure, string>> = {
  relaunch_unanswered_version_mismatch: 'launch.refusals.sidecar_outdated',
};

/* Why the last Resume launched nothing, for the line beside it: the extra
   folder, the Library folder over one of the tab's agent config folders, or
   the skill that stopped it, or the team skill sources the sidecar couldn't
   read, each with where to fix it. A sidecar too old for this build says so
   (RESUME_REFUSALS). Any other reason shows the general line, and the
   relaunch's log names it. The agent's page, its row in the Agents list and
   the MindsHub notice's relaunch all show it. `t` reads the factory
   namespace. */
export function resumeFailedLine(refusal: ResumeRefusal, t: Translate): string {
  if (refusal.missingFolder !== null) return t('agent.resumeExtraFolder', { folder: displayFolder(refusal.missingFolder, host.homeDir) });
  if (refusal.libraryOverlap !== null) return libraryFolderOverlapText(refusal.libraryOverlap, t);
  if (refusal.reason === 'skill_files_unsupported' || refusal.reason === 'skill_paging_required') {
    return t(`launch.refusals.${refusal.reason}`);
  }
  if (refusal.reason === 'team_sources_unreadable') return t('agent.resumeTeamSourcesUnreadable');
  if (refusal.reason !== 'skill_unavailable') return t((refusal.reason && RESUME_REFUSALS[refusal.reason]) ?? 'agent.resumeFailed');
  const skill = refusal.refusedSkill;
  if (skill === null) return t('agent.resumeSkillUnavailable');
  if (skill.layer === 'team') return t('agent.resumeSkillUnavailableTeam', { skill: skill.name, source: skill.source });
  return t(skill.layer === 'yours' ? 'agent.resumeSkillUnavailableYours' : 'agent.resumeSkillUnavailableManaged', { skill: skill.name });
}

/* Start again's refusal lines, by desktop main's reason: the hook trust a
   Codex trust step waits for, or a sidecar too old for this build. */
const START_AGAIN_REFUSALS: Partial<Record<ResumeFailure, string>> = {
  hooks_untrusted: 'agent.startAgainUntrusted',
  hooks_not_listed: 'agent.startAgainNotListed',
  hooks_unread: 'agent.startAgainUnread',
  relaunch_unanswered_version_mismatch: 'launch.refusals.sidecar_outdated',
};

/* Why the last Start again launched nothing, after a Codex trust step's
   Start or Resume, or after the Save of the trust question a Claude Code
   agent waiting on its folder-trust prompt opens. A Library folder over the
   tab's agent config folders names both folders (libraryFolderOverlapText);
   any reason without its own line says only that the agent didn't start.
   `t` reads the factory namespace. */
export function startAgainFailedLine(refusal: ResumeRefusal, t: Translate): string {
  if (refusal.libraryOverlap !== null) return libraryFolderOverlapText(refusal.libraryOverlap, t);
  return t((refusal.reason && START_AGAIN_REFUSALS[refusal.reason]) ?? 'agent.startAgainFailed');
}
