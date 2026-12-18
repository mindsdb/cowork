// A project's Share button and dialog in MindsHub mode (ENG-4943, ENG-5283).
// A project is private to its owner until shared: with people and teams in
// the org (never outside emails), and with everyone at the org, each as a
// Viewer (reads it) or an Editor (also runs tasks in it and changes its
// files and instructions). The dialog reads `GET /projects/{id}/sharing`
// when it opens and saves each change with `PUT`; a change that adds people
// first asks whether to tell them.
//
// Only the owner changes who has access; anyone else it's shared with sees
// the same dialog read-only, where the lists are the owner's alone.
//
// `open` / `onOpenChange` let a host open it, as the shared notice's Change
// does.

import { useEffect, useState } from 'react';
import { Tooltip } from '../ui';
import { ShareTrigger, SHARE_TRIGGER_STYLE } from './ShareTrigger';
import { ShareDialog } from './ShareDialog';
import { fetchProjectSharing, setProjectSharing } from '../../api';
import { useMindsHubTeams } from '../../hooks/useOrgSharing';
import { SHARED_KIND, orgShareLockReason, projectShareState, readProjectAccess } from '../../lib/orgSharing';
import { LOAD_STATUS } from '../../lib/sharingContract';
import { GENERAL_ACCESS, projectSharingPayload, shareStateFromProject } from '../../lib/shareState';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);

/** Reads the project's sharing once, and keeps a save's answer:
    `{ status, access, canShare, retry, apply }`. */
export function useProjectSharing(projectId) {
  const [attempt, setAttempt] = useState(0);
  const key = projectId ? `${projectId}:${attempt}` : null;
  const [answer, setAnswer] = useState({ key: null, status: LOAD_STATUS.LOADING, body: null });
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    fetchProjectSharing(projectId).then(
      (body) => { if (live) setAnswer({ key, status: LOAD_STATUS.READY, body }); },
      () => { if (live) setAnswer({ key, status: LOAD_STATUS.ERROR, body: null }); },
    );
    return () => { live = false; };
  }, [key, projectId]);
  // An answer for an earlier key reads as still loading.
  const current = answer.key === key ? answer : { status: LOAD_STATUS.LOADING, body: null };
  return {
    status: current.status,
    access: current.body ? readProjectAccess(current.body) : null,
    canShare: current.body?.capabilities?.canShare !== false,
    retry: () => setAttempt((n) => n + 1),
    // A save answers as the read does.
    apply: (body) => setAnswer({ key, status: LOAD_STATUS.READY, body }),
  };
}

function ProjectShareDialog({ project, capabilities, orgName, onSaved, onClose }) {
  const { t } = useTranslation('projects');
  const sharing = useProjectSharing(project?.id);
  const teamsState = useMindsHubTeams(true);
  const listed = readProjectAccess(project);
  const access = sharing.access;
  const isOwner = (access ?? listed)?.isOwner === true;
  const readOnly = !isOwner || !sharing.canShare;
  const value = shareStateFromProject(access, { teams: teamsState.teams || NONE });
  const [error, setError] = useState('');
  const save = async (next, { notify = null } = {}) => {
    setError('');
    try {
      const answer = await setProjectSharing(
        project.id,
        projectSharingPayload(next, { rolesOn: true, notify: notify ? true : null }),
      );
      sharing.apply(answer);
      onSaved?.(answer);
      return true;
    } catch (err) {
      setError(err?.message || t('projectSharing.changeFailed'));
      return false;
    }
  };
  return (
    <ShareDialog
      onClose={onClose}
      title={project?.display_label || project?.name || ''}
      kind={SHARED_KIND.PROJECT}
      status={sharing.status}
      onRetry={sharing.retry}
      value={value}
      onSave={save}
      error={error}
      notifyOffered
      fields={{
        readOnly,
        rolesOn: true,
        owner: { userId: (access ?? listed)?.ownerUserId || null, you: isOwner },
        yourRole: isOwner ? null : (access ?? listed)?.role || null,
        orgName,
        teamsState,
        generalOptions: [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG],
        orgLockReason: orgShareLockReason(capabilities, SHARED_KIND.PROJECT),
        // Someone else is never sent the project's lists.
        listWithheld: readOnly && !isOwner,
      }}
    />
  );
}

/**
 * The project header's Share / Shared button.
 *
 * @param {{
 *   project: object,
 *   capabilities: import('../../lib/sharingContract').SharingCapabilities,
 *   orgName?: string | null,
 *   onSaved?: (answer: object) => void,
 *   open?: boolean,
 *   onOpenChange?: (open: boolean) => void,
 * }} props
 */
export function ProjectShareButton({ project, capabilities, orgName = null, onSaved, open: openProp, onOpenChange }) {
  const { t } = useTranslation('artifacts');
  const [openState, setOpenState] = useState(false);
  const open = openProp !== undefined ? openProp : openState;
  const setOpen = (next) => {
    if (openProp === undefined) setOpenState(next);
    onOpenChange?.(next);
  };
  const teamsState = useMindsHubTeams(true);
  const access = readProjectAccess(project);
  const state = projectShareState(project, { teams: teamsState.teams || NONE, orgName });
  const shared = access?.isOwner ? state.shared : true;
  return (
    <>
      <ShareTrigger
        shared={shared}
        kind={state.kind}
        hint={access?.isOwner ? state.hint : t('publish.sharedWith.hint')}
        data-testid={access?.isOwner ? 'project-share-trigger' : 'project-shared-with-trigger'}
        onClick={() => setOpen(true)}
      />
      {open && (
        <ProjectShareDialog
          project={project}
          capabilities={capabilities}
          orgName={orgName}
          onSaved={onSaved}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * In place of Share on the caller's own General, which is theirs alone and
 * can't be shared (the server refuses it too). Looks like the Share button,
 * does nothing, and says why on hover. aria-disabled rather than disabled,
 * so the hover still reaches the tooltip.
 */
export function ProjectNotShareable() {
  const { t } = useTranslation('projects');
  return (
    <Tooltip content={t('projectSharing.notShareable.hint')}>
      <button
        type="button"
        aria-disabled="true"
        data-testid="project-not-shareable"
        style={{ ...SHARE_TRIGGER_STYLE, cursor: 'default', opacity: 0.6 }}
        onClick={(e) => e.preventDefault()}
      >
        {t('projectSharing.notShareable.label')}
      </button>
    </Tooltip>
  );
}

export default ProjectShareButton;
