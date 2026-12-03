// `<ProjectShareMenu>`: an open project's Share / Shared button in MindsHub
// mode (ENG-4943). A project is private to its owner until shared, like an
// artifact, and its dropdown offers the same cards: Only me, Everyone at
// ‹org›, or Specific teams and people (people in the org only, as a skill).
// It reads the project's sharing (`GET /projects/{id}/sharing`) when it
// opens and saves with `PUT` on Update. A save that adds people one by one
// first asks whether to email them, as the artifact panel does.
//
// Only the owner changes who can open a project. Anyone else it's shared
// with gets `<ProjectSharedWithMenu>`: "Shared", and a read-only panel
// saying how it is shared and by whom.
//
// `open` / `onOpenChange` let a host open it, as the shared-notice's Change
// does; uncontrolled otherwise.
//
//   <ProjectShareMenu project={project} capabilities={caps} orgName={name} onSaved={refresh} />

import { useEffect, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import Ico from '../Icons';
import { Alert, Button, Spinner, Tooltip } from '../ui';
import SkillAudienceFields from '../SkillAudienceFields';
import { shareStateIcon } from '../ShareStateLabel';
import { UpToDateTag } from '../UpToDateTag';
import { LoadStatus } from '../LoadStatus';
import { AccessSummaryCard, NotifyConfirm, PanelHeader, SectionLabel } from '../artifact/publish/PublishMenu';
import { SHARED_POPUP_STYLE, SHARED_TRIGGER_STYLE } from '../artifact/publish/SharedWithMenu';
import { fetchProjectSharing, setProjectSharing } from '../../api';
import { useKnownPeople, useMindsHubTeams } from '../../hooks/useOrgSharing';
import {
  AUDIENCE_CHOICE,
  SHARED_KIND,
  projectShareState,
  readProjectAccess,
  sameSkillAudience,
} from '../../lib/orgSharing';
import { LOAD_STATUS, projectAccessRequest } from '../../lib/sharingContract';
import { ownerDisplayName } from '../../lib/sharedResourceAccess';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);

/** The people a save adds one by one over what was saved: whom to ask about emailing. */
export function addedProjectPeople(next, saved) {
  const before = new Set(saved.userIds);
  return [...new Set(next.userIds)].filter((id) => !before.has(id));
}

function savedAudience(access) {
  return {
    orgAllowed: access?.orgAllowed === true,
    teamIds: access?.allowedTeamIds || [],
    userIds: access?.allowedUserIds || [],
  };
}

/* Reads the project's sharing each time `open` turns on. */
const SHARING_LOADING = { status: LOAD_STATUS.LOADING, access: null, canShare: false };

function useProjectSharing(projectId, open) {
  const [attempt, setAttempt] = useState(0);
  // One read per opening (and per retry): a closed menu has no key, so the
  // next opening is a new one. Each answer carries the key it is for, and
  // one for an earlier key reads as still loading.
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpening((n) => n + 1);
  }
  const key = open && projectId ? `${projectId}:${opening}:${attempt}` : null;
  const [answer, setAnswer] = useState({ key: null, state: SHARING_LOADING });
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    fetchProjectSharing(projectId).then(
      (body) => {
        if (!live) return;
        setAnswer({
          key,
          state: {
            status: LOAD_STATUS.READY,
            access: readProjectAccess(body),
            canShare: body?.capabilities?.canShare !== false,
          },
        });
      },
      () => { if (live) setAnswer({ key, state: { status: LOAD_STATUS.ERROR, access: null, canShare: false } }); },
    );
    return () => { live = false; };
  }, [key, projectId]);
  const state = !key ? { status: LOAD_STATUS.IDLE, access: null, canShare: false }
    : answer.key === key ? answer.state : SHARING_LOADING;
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

/**
 * @param {{
 *   project: object,
 *   capabilities: import('../../lib/sharingContract').SharingCapabilities,
 *   orgName?: string | null,
 *   onSaved?: (answer: object) => void,
 *   open?: boolean,
 *   onOpenChange?: (open: boolean) => void,
 *   align?: 'start' | 'center' | 'end',
 * }} props
 */
export function ProjectShareMenu({ project, capabilities, orgName = null, onSaved, open: openProp, onOpenChange, align = 'end' }) {
  const { t } = useTranslation('projects');
  const { t: ta } = useTranslation('artifacts');
  const [openState, setOpenState] = useState(false);
  const open = openProp !== undefined ? openProp : openState;
  const setOpen = (next) => {
    if (openProp === undefined) setOpenState(next);
    onOpenChange?.(next);
  };
  const sharing = useProjectSharing(project?.id, open);
  const teamsState = useMindsHubTeams(open);
  const teams = teamsState.teams || NONE;
  // What the panel shows until the person picks: what was read.
  const saved = savedAudience(sharing.access);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notifyPrompt, setNotifyPrompt] = useState(null);
  const [notifyChoice, setNotifyChoice] = useState(null);
  // "Specific" with nobody picked yet: Update waits.
  const [pending, setPending] = useState(false);
  // Bumped on each fresh read, so the fields re-seed from it.
  const [generation, setGeneration] = useState(0);

  // Opening starts over, and each fresh read re-seeds the fields: both
  // adjusted while rendering, on the change, rather than in an effect.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(null);
      setBusy(false);
      setError('');
      setNotifyPrompt(null);
    }
  }
  const [seenStatus, setSeenStatus] = useState(sharing.status);
  if (sharing.status !== seenStatus) {
    setSeenStatus(sharing.status);
    if (sharing.status === LOAD_STATUS.READY) {
      setDraft(null);
      setGeneration((g) => g + 1);
    }
  }

  const next = draft || saved;
  const changed = !!draft && !sameSkillAudience(projectAccessRequest(draft), projectAccessRequest(saved));

  const commit = async (notify) => {
    setBusy(true);
    setError('');
    try {
      const answer = await setProjectSharing(project.id, projectAccessRequest(next, { notify }));
      setNotifyPrompt(null);
      onSaved?.(answer);
      setOpen(false);
    } catch (err) {
      setNotifyPrompt(null);
      setError(err?.message || t('projectSharing.changeFailed'));
    } finally {
      setBusy(false);
    }
  };
  const update = () => {
    if (busy || pending || !changed) return;
    const added = addedProjectPeople(next, saved);
    if (added.length > 0) {
      setNotifyChoice(null);
      setNotifyPrompt({ userIds: added, emails: [] });
      return;
    }
    commit(null);
  };
  const decideNotify = (notify) => {
    if (busy) return;
    setNotifyChoice(notify);
    commit(notify);
  };

  const state = projectShareState(project, { teams, orgName });
  const ready = sharing.status === LOAD_STATUS.READY;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(value, details) => {
        if (busy) return;
        if (!value && notifyPrompt && details?.reason === 'escape-key') {
          setNotifyPrompt(null);
          return;
        }
        setOpen(value);
      }}
    >
      <Popover.Trigger
        style={SHARED_TRIGGER_STYLE}
        data-testid="project-share-trigger"
        data-share-state={state.kind}
        render={(props) => (
          <Tooltip content={state.shared && !open ? state.hint : null}>
            <button type="button" {...props} />
          </Tooltip>
        )}
      >
        {state.shared ? (
          <>
            <span aria-hidden="true" className="inline-flex text-ink-3">{shareStateIcon(state.kind, 14)}</span>
            {ta('publish.shared')}
            <span aria-hidden="true" className="inline-flex text-ink-3">{Ico.chevDown(14)}</span>
          </>
        ) : ta('publish.share')}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align={align} sideOffset={8} style={{ zIndex: 90 }}>
          <Popover.Popup aria-label={t('projectSharing.whoCanOpen')} style={SHARED_POPUP_STYLE}>
            <PanelHeader title={ta('publish.share')} />
            <div className="min-h-0 flex-1 overflow-y-auto py-3 px-4" data-testid="project-share-body">
              <SectionLabel>{t('projectSharing.whoCanOpen')}</SectionLabel>
              {ready ? (
                <SkillAudienceFields
                  key={generation}
                  kind={SHARED_KIND.PROJECT}
                  ariaLabel={t('projectSharing.whoCanOpen')}
                  alwaysOnRow={false}
                  value={{ orgAllowed: saved.orgAllowed, allowedTeamIds: saved.teamIds, allowedUserIds: saved.userIds, alwaysOn: false }}
                  onChange={(audience) => {
                    setNotifyPrompt(null);
                    setDraft({ orgAllowed: audience.orgAllowed, teamIds: audience.allowedTeamIds, userIds: audience.allowedUserIds });
                  }}
                  capabilities={capabilities}
                  orgName={orgName}
                  canEdit
                  onPendingChange={setPending}
                />
              ) : (
                <LoadStatus
                  status={sharing.status === LOAD_STATUS.ERROR ? LOAD_STATUS.ERROR : LOAD_STATUS.LOADING}
                  what={ta('publish.load.currentAccess')}
                  onRetry={sharing.retry}
                />
              )}
            </div>
            {error && <Alert variant="danger" className="mx-4 mb-3">{error}</Alert>}
            <div className="flex items-center justify-end gap-2 py-3 px-4 border-t border-b-0 border-x-0 border-solid border-line">
              {notifyPrompt ? (
                <NotifyConfirm
                  added={notifyPrompt}
                  sharing={{ teams: teamsState }}
                  orgName={orgName}
                  busy={busy}
                  choice={notifyChoice}
                  onDecide={decideNotify}
                />
              ) : changed ? (
                <Button variant="primary" onClick={update} disabled={busy || pending || !sharing.canShare}>
                  {busy && <Spinner style={{ color: 'currentColor' }} />}
                  {busy ? ta('publish.saving') : ta('publish.update')}
                </Button>
              ) : <UpToDateTag />}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A project's audience as the artifact summary card reads one. Someone
    else is never sent the project's lists, so a list reads as withheld. */
export function projectAudienceView(access) {
  return {
    accessMode: 'restricted',
    ownerOnly: false,
    orgAllowed: !!(access?.orgAllowed || access?.mode === AUDIENCE_CHOICE.ORG),
    allowedTeamIds: NONE,
    allowedUserIds: NONE,
    accessEmails: NONE,
    names: false,
  };
}

/** The same control as someone the project is shared with sees it: read only. */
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
        style={{ ...SHARED_TRIGGER_STYLE, cursor: 'default', opacity: 0.6 }}
        onClick={(e) => e.preventDefault()}
      >
        {t('projectSharing.notShareable.label')}
      </button>
    </Tooltip>
  );
}

export function ProjectSharedWithMenu({ project, orgName = null }) {
  const { t } = useTranslation('projects');
  const { t: ta } = useTranslation('artifacts');
  const [open, setOpen] = useState(false);
  const access = readProjectAccess(project);
  const { people } = useKnownPeople(open && access?.ownerUserId ? [access.ownerUserId] : NONE);
  const kind = access?.orgAllowed || access?.mode === AUDIENCE_CHOICE.ORG ? 'org' : 'specific';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={ta('publish.sharedWith.triggerLabel')}
        data-testid="project-shared-with-trigger"
        style={SHARED_TRIGGER_STYLE}
        render={(props) => (
          <Tooltip content={open ? null : ta('publish.sharedWith.hint')}>
            <button type="button" {...props} />
          </Tooltip>
        )}
      >
        <span aria-hidden="true" className="inline-flex text-ink-3">{shareStateIcon(kind, 14)}</span>
        {ta('publish.shared')}
        <span aria-hidden="true" className="inline-flex text-ink-3">{Ico.chevDown(14)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={8} style={{ zIndex: 90 }}>
          <Popover.Popup data-testid="project-shared-with-panel" style={SHARED_POPUP_STYLE}>
            <PanelHeader title={ta('publish.sharedWith.title')} />
            <div className="min-h-0 overflow-y-auto py-3 px-4 flex flex-col gap-2">
              <SectionLabel>{ta('publish.sharedWith.whoCanOpen')}</SectionLabel>
              <AccessSummaryCard pub={projectAudienceView(access)} sharing={{ teams: null }} orgName={orgName} readOnly />
              {access?.ownerUserId && (
                <p className="m-0 font-body text-[12px] text-ink-3" data-testid="project-shared-by">
                  {t('projectSharing.sharedBy', { name: ownerDisplayName(people[0]) })}
                </p>
              )}
              <p className="m-0 font-body text-[12px] text-ink-3" role="note">{t('projectSharing.ownerOnly')}</p>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default ProjectShareMenu;
