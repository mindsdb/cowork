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
import AudiencePanel, { everyoneOption, onlyMeOption, specificOption } from '../AudiencePanel';
import { shareStateIcon } from '../ShareStateLabel';
import { UpToDateTag } from '../UpToDateTag';
import { LoadStatus } from '../LoadStatus';
import { NotifyConfirm, PanelHeader, SectionLabel } from '../artifact/publish/PublishMenu';
import { fetchProjectSharing, setProjectSharing } from '../../api';
import { useKnownPeople, useMindsHubTeams } from '../../hooks/useOrgSharing';
import {
  AUDIENCE_CHOICE,
  SHARED_KIND,
  everyoneAtDesc,
  everyoneAtLabel,
  namesDefaultTeam,
  orgShareLockReason,
  projectShareState,
  readProjectAccess,
  sameSkillAudience,
  specificTitle,
  withoutDefaultTeam,
} from '../../lib/orgSharing';
import { LOAD_STATUS, projectAccessRequest } from '../../lib/sharingContract';
import { otherActorLabel } from '../../lib/sharedResourceAccess';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);

const TRIGGER_STYLE = {
  cursor: 'pointer',
  fontFamily: "'Inter', system-ui, sans-serif", fontWeight: 600, fontSize: 13, lineHeight: 1,
  display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 8,
  background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)',
  padding: '7px 8px 7px 10px',
};

const POPUP_STYLE = {
  width: 'min(380px, 92vw)',
  background: 'var(--surface)', borderRadius: 14,
  boxShadow: 'var(--sh-popup)', overflow: 'hidden',
  fontFamily: "'Inter', system-ui, sans-serif", outline: 'none',
  maxHeight: 'var(--available-height, 80vh)',
  display: 'flex', flexDirection: 'column',
};

/** Which card an audience reads as. The org's default team is everyone. */
export function projectAudienceMode(audience, teams = NONE) {
  if (audience.orgAllowed || namesDefaultTeam(audience.teamIds, teams)) return AUDIENCE_CHOICE.ORG;
  if (audience.teamIds.length > 0 || audience.userIds.length > 0) return AUDIENCE_CHOICE.SPECIFIC;
  return AUDIENCE_CHOICE.PRIVATE;
}

/** The audience a card stands for, with the lists picked under Specific. */
export function projectAudienceFor(mode, lists) {
  if (mode === AUDIENCE_CHOICE.ORG) return { orgAllowed: true, teamIds: [], userIds: [] };
  if (mode === AUDIENCE_CHOICE.SPECIFIC) {
    return { orgAllowed: false, teamIds: [...lists.teamIds], userIds: [...lists.userIds] };
  }
  return { orgAllowed: false, teamIds: [], userIds: [] };
}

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
function useProjectSharing(projectId, open) {
  const [state, setState] = useState({ status: LOAD_STATUS.IDLE, access: null, canShare: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || !projectId) return undefined;
    let live = true;
    setState({ status: LOAD_STATUS.LOADING, access: null, canShare: false });
    fetchProjectSharing(projectId).then(
      (answer) => {
        if (!live) return;
        setState({
          status: LOAD_STATUS.READY,
          access: readProjectAccess(answer),
          canShare: answer?.capabilities?.canShare !== false,
        });
      },
      () => { if (live) setState({ status: LOAD_STATUS.ERROR, access: null, canShare: false }); },
    );
    return () => { live = false; };
  }, [projectId, open, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

function ProjectAudienceFields({ saved, teamsState, capabilities, orgName, onChange }) {
  const { t } = useTranslation('projects');
  const teams = teamsState.teams || NONE;
  const [mode, setMode] = useState(() => projectAudienceMode(saved, teams));
  const [lists, setLists] = useState(() => ({ teamIds: withoutDefaultTeam(saved.teamIds, teams), userIds: [...saved.userIds] }));
  return (
    <AudiencePanel
      ariaLabel={t('projectSharing.whoCanOpen')}
      value={mode}
      onValueChange={(next) => {
        setMode(next);
        onChange(next, lists);
      }}
      options={[
        onlyMeOption(SHARED_KIND.PROJECT),
        everyoneOption({ orgName, lockReason: orgShareLockReason(capabilities, SHARED_KIND.PROJECT) }),
        specificOption(SHARED_KIND.PROJECT),
      ]}
      specificValue={AUDIENCE_CHOICE.SPECIFIC}
      recipients={{
        value: { teamIds: lists.teamIds, userIds: lists.userIds, emails: [] },
        onChange: (next) => {
          const nextLists = { teamIds: next.teamIds, userIds: next.userIds };
          setLists(nextLists);
          onChange(AUDIENCE_CHOICE.SPECIFIC, nextLists);
        },
        orgName,
        teamsState,
      }}
    />
  );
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
  // Bumped each time the fields seed, so they re-seed from a fresh read.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!open) return;
    setDraft(null);
    setBusy(false);
    setError('');
    setNotifyPrompt(null);
  }, [open]);
  useEffect(() => {
    if (sharing.status !== LOAD_STATUS.READY) return;
    setDraft(null);
    setGeneration((g) => g + 1);
  }, [sharing.status, teamsState.status]);

  const next = draft || saved;
  const pending = !!draft && projectAudienceMode(draft, teams) === AUDIENCE_CHOICE.PRIVATE
    && draft.pickedSpecific === true;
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
  const ready = sharing.status === LOAD_STATUS.READY && teamsState.status !== LOAD_STATUS.LOADING;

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
        style={TRIGGER_STYLE}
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
          <Popover.Popup aria-label={t('projectSharing.whoCanOpen')} style={POPUP_STYLE}>
            <PanelHeader title={ta('publish.share')} />
            <div className="min-h-0 flex-1 overflow-y-auto py-3 px-4" data-testid="project-share-body">
              <SectionLabel>{t('projectSharing.whoCanOpen')}</SectionLabel>
              {ready ? (
                <ProjectAudienceFields
                  key={generation}
                  saved={saved}
                  teamsState={teamsState}
                  capabilities={capabilities}
                  orgName={orgName}
                  onChange={(mode, lists) => {
                    const audience = projectAudienceFor(mode, lists);
                    setNotifyPrompt(null);
                    setDraft({ ...audience, pickedSpecific: mode === AUDIENCE_CHOICE.SPECIFIC });
                  }}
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

/**
 * The owner's name for "Shared by …": MindsHub's name for their user id,
 * else "Another member" while it is unknown.
 */
export function ownerDisplayName(person) {
  return (person && !person.pending && !person.failed && (person.name || person.email)) || otherActorLabel();
}

/** The same control as someone the project is shared with sees it: read only. */
export function ProjectSharedWithMenu({ project, orgName = null }) {
  const { t } = useTranslation('projects');
  const { t: ta } = useTranslation('artifacts');
  const [open, setOpen] = useState(false);
  const access = readProjectAccess(project);
  const { people } = useKnownPeople(open && access?.ownerUserId ? [access.ownerUserId] : NONE);
  const org = access?.mode === AUDIENCE_CHOICE.ORG || access?.orgAllowed;
  const kind = org ? 'org' : 'specific';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={ta('publish.sharedWith.triggerLabel')}
        data-testid="project-shared-with-trigger"
        style={TRIGGER_STYLE}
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
          <Popover.Popup data-testid="project-shared-with-panel" style={POPUP_STYLE}>
            <PanelHeader title={ta('publish.sharedWith.title')} />
            <div className="min-h-0 overflow-y-auto py-3 px-4 flex flex-col gap-2">
              <SectionLabel>{t('projectSharing.whoCanOpen')}</SectionLabel>
              <div className="flex items-center gap-3 rounded-card border border-solid border-line bg-surface-2 py-[10px] px-3">
                <span className="shrink-0 inline-flex text-ink-3">{org ? Ico.building(16) : Ico.people(16)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-body font-semibold text-[13px] text-ink">
                    {org ? everyoneAtLabel(orgName) : specificTitle()}
                  </span>
                  <span className="block font-body text-[11.5px] text-ink-3 mt-px">
                    {org ? everyoneAtDesc() : ta('publish.sharedWith.listWithheld')}
                  </span>
                </span>
              </div>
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
