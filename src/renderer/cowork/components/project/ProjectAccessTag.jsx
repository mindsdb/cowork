// Who can see a project, on its card, row and picker entry in MindsHub mode
// (ENG-4943): the caller's own project carries the tag an artifact does
// (Only you, Restricted, Everyone at ‹org›); someone else's names who shared
// it, with the same tag (ENG-5106). All render nothing without the project's
// `access`.

import Ico from '../Icons';
import { Badge, Tooltip } from '../ui';
import { AudienceHint, audienceChoiceLabel } from '../artifacts/ArtifactStatus';
import { ArtifactAuthorshipBadge } from '../artifacts/ArtifactAuthorshipBadge';
import {
  AUDIENCE_CHOICE, everyoneAtDesc, onlyMeDesc, projectAudienceChoice, readProjectAccess, SHARED_KIND,
} from '../../lib/orgSharing';
import { useTranslation } from '../../../lib/i18n';

const ICONS = {
  [AUDIENCE_CHOICE.PRIVATE]: Ico.user,
  [AUDIENCE_CHOICE.SPECIFIC]: Ico.people,
  [AUDIENCE_CHOICE.ORG]: Ico.building,
};

/** The access tag on the caller's own project. */
export function ProjectAccessTag({ project, orgName = null, teams = [] }) {
  const { t } = useTranslation('projects');
  const choice = projectAudienceChoice(project, { teams });
  if (!choice) return null;
  const hint = choice === AUDIENCE_CHOICE.ORG ? everyoneAtDesc()
    : choice === AUDIENCE_CHOICE.SPECIFIC ? specificHint(readProjectAccess(project), orgName, t)
      : onlyMeDesc(SHARED_KIND.PROJECT);
  return (
    <Tooltip content={hint}>
      <Badge variant="default" size="sm" icon={ICONS[choice](12)} data-testid="project-access-tag" data-access={choice}>
        {audienceChoiceLabel(choice, orgName)}
      </Badge>
    </Tooltip>
  );
}

/* "Shared with ‹names›" on hover, the way a restricted artifact's badge
   says it. Only the owner's access lists the teams and people; without
   them the hover says only that the project is restricted. */
function specificHint(access, orgName, t) {
  const teamIds = access?.allowedTeamIds || [];
  const userIds = access?.allowedUserIds || [];
  if (teamIds.length === 0 && userIds.length === 0) return t('projectSharing.restrictedHint');
  return <AudienceHint audience={{ teamIds, userIds }} orgName={orgName} />;
}

/** "Shared by ‹name›" on a project someone else shared with the caller. */
export function ProjectOwnerTag({ ownerName }) {
  const { t } = useTranslation('projects');
  if (!ownerName) return null;
  return (
    <span data-testid="project-owner-tag" className="inline-flex">
      <ArtifactAuthorshipBadge authorship={{ label: ownerName, description: t('projectSharing.sharedBy', { name: ownerName }) }} />
    </span>
  );
}

/** On a project someone else shared with the caller: who shared it, when
    known (the org's General has no owner), and who can see it. */
export function ProjectSharedTags({ project, ownerName = null, orgName = null, teams = [] }) {
  return (
    <span className="inline-flex items-center gap-[10px] flex-wrap">
      <ProjectOwnerTag ownerName={ownerName} />
      <ProjectAccessTag project={project} orgName={orgName} teams={teams} />
    </span>
  );
}
