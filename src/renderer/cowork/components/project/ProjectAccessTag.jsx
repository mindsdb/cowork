// Who can see a project, on its card, row and picker entry in MindsHub mode
// (ENG-4943): the caller's own project carries the tag an artifact does
// (Only you, Restricted, Everyone at ‹org›); someone else's names who shared
// it, with the same tag (ENG-5106). All render nothing without the project's
// `access`.

import { AccessTag } from '../AccessTag';
import { ArtifactAuthorshipBadge } from '../artifacts/ArtifactAuthorshipBadge';
import { projectAudienceChoice, readProjectAccess, SHARED_KIND } from '../../lib/orgSharing';
import { useTranslation } from '../../../lib/i18n';

/** The access tag on a project (AccessTag). Only the owner's access lists
    the teams and people a restricted one reaches. */
export function ProjectAccessTag({ project, orgName = null, teams = [] }) {
  const choice = projectAudienceChoice(project, { teams });
  const access = readProjectAccess(project);
  return (
    <AccessTag
      choice={choice}
      teamIds={access?.allowedTeamIds || []}
      userIds={access?.allowedUserIds || []}
      orgName={orgName}
      kind={SHARED_KIND.PROJECT}
      testId="project-access-tag"
    />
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
