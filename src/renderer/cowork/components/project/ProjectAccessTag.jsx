// Who can see a project, on its header, card, row, picker entry and the
// Move to project list in MindsHub mode (ENG-4943, ENG-5823): "Only you"
// (a lock), "Everyone at ‹org›", or "Shared · N"; someone else's project also
// names who shared it (ENG-5106). All render nothing without the project's
// `access`.

import { AccessTag } from '../AccessTag';
import { Badge, Tooltip } from '../ui';
import { ArtifactAuthorshipBadge } from '../artifacts/ArtifactAuthorshipBadge';
import { projectAccessSummary, readProjectAccess, SHARED_KIND } from '../../lib/orgSharing';
import { useTranslation } from '../../../lib/i18n';

/** The access tag on a project (AccessTag). Only the owner's access lists
    the teams and people a shared one reaches. `onClick` makes it a button
    (the header's opens Share); `hint` replaces its hover; `compact` draws
    the icon alone (the composer's project chip). */
export function ProjectAccessTag({
  project, orgName = null, teams = [], onClick = null, hint = null, size = 'sm', testId = 'project-access-tag',
  hintOpen, onHintOpenChange, compact = false,
}) {
  const summary = projectAccessSummary(project, { teams, orgName });
  if (!summary) return null;
  const access = readProjectAccess(project);
  return (
    <AccessTag
      choice={summary.choice}
      label={summary.label}
      teamIds={access?.allowedTeamIds || []}
      userIds={access?.allowedUserIds || []}
      orgName={orgName}
      kind={SHARED_KIND.PROJECT}
      testId={testId}
      hint={hint}
      onClick={onClick}
      size={size}
      hintOpen={hintOpen}
      onHintOpenChange={onHintOpenChange}
      compact={compact}
    />
  );
}

/** Whether a project wears "Default": the caller's default, in MindsHub mode. */
export function showsDefaultBadge(project) {
  return Boolean(project?.is_default) && readProjectAccess(project) !== null;
}

/** "Default" on the caller's default project (ENG-5823): new tasks with no
    project start there. MindsHub mode only (the project carries `access`):
    desktop's one General is everyone's default and shows nothing, as before. */
export function DefaultProjectBadge({ project }) {
  const { t } = useTranslation('projects');
  if (!showsDefaultBadge(project)) return null;
  return (
    <Tooltip content={t('projectsView.defaultBadgeHint')}>
      <span className="relative z-10 inline-flex">
        <Badge variant="accent" size="sm" data-testid="project-default-badge">{t('projectsView.defaultBadge')}</Badge>
      </span>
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
