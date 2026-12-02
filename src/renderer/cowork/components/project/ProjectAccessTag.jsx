// Who can see a project, on its card, row and picker entry in MindsHub mode
// (ENG-4943): the caller's own project carries the tag an artifact does
// (Only you, Restricted, Everyone at ‹org›); someone else's names who shared
// it. Both render nothing without the project's `access`.

import Ico from '../Icons';
import { Badge, Tooltip } from '../ui';
import { audienceChoiceLabel } from '../artifacts/ArtifactStatus';
import { ArtifactAuthorshipBadge } from '../artifacts/ArtifactAuthorshipBadge';
import { AUDIENCE_CHOICE, everyoneAtDesc, onlyMeDesc, projectAudienceChoice, SHARED_KIND } from '../../lib/orgSharing';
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
    : choice === AUDIENCE_CHOICE.SPECIFIC ? t('projectSharing.restrictedHint')
      : onlyMeDesc(SHARED_KIND.PROJECT);
  return (
    <Tooltip content={hint}>
      <Badge variant="default" size="sm" icon={ICONS[choice](12)} data-testid="project-access-tag" data-access={choice}>
        {audienceChoiceLabel(choice, orgName)}
      </Badge>
    </Tooltip>
  );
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
