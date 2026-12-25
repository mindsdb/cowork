// The Share / Shared button of the artifact viewer and a doc, and the Share
// dialog it opens (ENG-5283).
//
// `ArtifactShareButton` is the owner's: it opens ArtifactShareDialog over
// the artifact's publish controller. `SharedArtifactButton` is everyone
// else's who may open a shared artifact (MindsHub mode): the same dialog,
// read-only, from `GET .../audience`.

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ShareTrigger } from './ShareTrigger';
import { ArtifactShareDialog } from './ArtifactShareDialog';
import { ShareDialog } from './ShareDialog';
import { useArtifactShareState } from '../artifact/publish/useArtifactShareState';
import { sharePanelFor } from '../artifact/publish/sharePanel';
import { reportShareOpened, reportSharePanelShown, reportLinkCopied, shareSnapshot } from '../../lib/artifactShareAnalytics';
import { loadArtifactAudience } from '../../lib/artifactWorkspaceApi';
import { artifactOwnerUserId } from '../../lib/artifactAuthorship';
import { SHARED_KIND, artifactShareState } from '../../lib/orgSharing';
import { LOAD_STATUS } from '../../lib/sharingContract';
import { GENERAL_ACCESS, shareStateFromArtifact } from '../../lib/shareState';
import { useMindsHubTeams, useSharingOrgName } from '../../hooks/useOrgSharing';
import { CopyLinkButton } from './CopyLinkButton';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);
const KNOWN_KINDS = new Set(['public', 'password', 'org', 'specific', 'website']);

// Requests already opened. A request opens the dialog once: StrictMode's
// second mount and a later remount of the button don't open or report it
// again.
const openedRequests = new WeakSet();

/**
 * The owner's Share button.
 *
 * `openRequest` is one Share clicked outside the viewer (a new object per
 * click): the dialog opens once for it, as the button mounts or while it is on
 * screen, and `onRequestClosed` runs when it closes.
 * `chooseSignal` is a count the viewer header raises to open it (Choose who
 * at its copy warning).
 */
export function ArtifactShareButton({
  controller: pub, title, disabled = false, disabledReason = '', followsEdits = false,
  openRequest = null, onRequestClosed, chooseSignal = 0, headerAction = null,
}) {
  const [fromRequest, setFromRequest] = useState(() => !!openRequest && !disabled && !openedRequests.has(openRequest));
  const [open, setOpen] = useState(fromRequest);
  const [requestSeen, setRequestSeen] = useState(openRequest);
  if (openRequest !== requestSeen) {
    setRequestSeen(openRequest);
    if (openRequest && !disabled && !open) {
      setFromRequest(true);
      setOpen(true);
    }
  }
  const { shareState, isSharedWithSomeone } = useArtifactShareState(pub);
  const entry = pub.entry || 'viewer';

  const reportOpened = () => reportShareOpened(pub.artifact, {
    entry,
    // Unknown until the artifact's access has been read.
    isShared: shareState.kind === 'unknown' || (!!pub.publishedUrl && !pub.accessLoaded) ? null : isSharedWithSomeone,
  });
  const openDialog = () => {
    if (disabled || open) return;
    reportOpened();
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    if (!fromRequest) return;
    setFromRequest(false);
    onRequestClosed?.();
  };

  // "Choose who" at the header's copy warning opens the dialog.
  const [chooseSeen, setChooseSeen] = useState(chooseSignal);
  const [chooseOpened, setChooseOpened] = useState(0);
  if (chooseSignal !== chooseSeen) {
    setChooseSeen(chooseSignal);
    if (!disabled && !open) {
      setOpen(true);
      setChooseOpened(chooseSignal);
    }
  }
  const reportChooseOpened = useEffectEvent(() => reportOpened());
  useEffect(() => {
    if (chooseOpened) reportChooseOpened();
  }, [chooseOpened]);
  // A dialog opened by a request reports its open once, as a click does.
  const reportRequestOpened = useEffectEvent(() => {
    if (!fromRequest || openedRequests.has(openRequest)) return;
    openedRequests.add(openRequest);
    reportOpened();
  });
  useEffect(() => { reportRequestOpened(); }, [openRequest]);

  // Which panel this open showed, once it is known.
  const panel = open ? sharePanelFor(pub) : null;
  const shownRef = useRef(false);
  useEffect(() => {
    if (!open) { shownRef.current = false; return; }
    if (shownRef.current || panel === null) return;
    shownRef.current = true;
    reportSharePanelShown(pub.artifact, { entry, panel });
  }, [open, panel, pub.artifact, entry]);

  return (
    <>
      <ShareTrigger
        shared={isSharedWithSomeone}
        kind={shareState.kind}
        hint={open ? null : shareState.hint}
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={openDialog}
      />
      {open && <ArtifactShareDialog pub={pub} title={title} followsEdits={followsEdits} headerAction={headerAction} onClose={close} />}
    </>
  );
}

/**
 * What the audience route said, as an artifact card reads it: lists and
 * roles only when the reader may see names, and never a password.
 */
export function audienceView(answer, publishedUrl) {
  const names = answer?.names === true;
  const list = (value) => (names && Array.isArray(value) ? value : NONE);
  return {
    publishedUrl: publishedUrl || '',
    accessMode: answer?.accessMode || 'public',
    ownerOnly: answer?.ownerOnly === true,
    orgAllowed: answer?.orgAllowed === true,
    allowedTeamIds: list(answer?.allowedTeamIds),
    allowedUserIds: list(answer?.allowedUserIds),
    accessEmails: list(answer?.accessEmails),
    roles: names && answer?.roles && typeof answer.roles === 'object' ? answer.roles : {},
    names,
  };
}

/** Reads the audience while `enabled`: `{ status, view, retry }`. */
export function useArtifactAudience(artifact, { enabled }) {
  const [state, setState] = useState({ status: LOAD_STATUS.IDLE, answer: null });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const projectId = artifact?.projectId;
  const id = artifact?.id;
  const load = useEffectEvent(() => loadArtifactAudience(artifact));
  useEffect(() => {
    if (!enabled) return undefined;
    const request = ++latest.current;
    load().then(
      (answer) => { if (request === latest.current) setState({ status: LOAD_STATUS.READY, answer }); },
      () => { if (request === latest.current) setState({ status: LOAD_STATUS.ERROR, answer: null }); },
    );
    return () => { latest.current += 1; };
  }, [enabled, projectId, id, attempt]);
  const retry = useCallback(() => {
    setState((current) => ({ status: LOAD_STATUS.LOADING, answer: current.answer }));
    setAttempt((n) => n + 1);
  }, []);
  const status = state.status === LOAD_STATUS.IDLE && enabled ? LOAD_STATUS.LOADING : state.status;
  const view = status === LOAD_STATUS.READY ? audienceView(state.answer, artifact?.publishedUrl) : null;
  return { status, view, retry };
}

/* The read-only dialog: how the artifact is shared, and, for a member of
   its organization, with whom and as what. */
function SharedArtifactDialog({ artifact, title, yourRole, headerAction, onClose }) {
  const { t } = useTranslation('artifacts');
  const { status, view, retry } = useArtifactAudience(artifact, { enabled: true });
  const orgName = useSharingOrgName(true);
  const teamsState = useMindsHubTeams((view?.allowedTeamIds.length ?? 0) > 0);
  const value = view ? shareStateFromArtifact(view, { orgMode: true, teams: teamsState.teams || NONE }) : null;
  const restricted = view?.accessMode === 'restricted';
  const capabilities = artifact?.capabilities || null;
  return (
    <ShareDialog
      onClose={onClose}
      title={title}
      kind={SHARED_KIND.ARTIFACT}
      status={status}
      onRetry={retry}
      value={value}
      headerAction={headerAction}
      copyLink={artifact?.publishedUrl && view && (
        <CopyLinkButton
          url={artifact.publishedUrl}
          onCopied={() => reportLinkCopied(artifact, { entry: 'viewer', access: shareSnapshot(view).audience, copiedFrom: 'panel' })}
        />
      )}
      fields={{
        readOnly: true,
        rolesOn: true,
        owner: { userId: artifactOwnerUserId(capabilities) },
        yourRole: yourRole || null,
        orgName,
        teamsState,
        allowExternal: true,
        generalOptions: [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG, GENERAL_ACCESS.LINK],
        listWithheld: !!view && restricted && !view.ownerOnly && !view.names,
      }}
      loadWhat={t('publish.load.currentAccess')}
    />
  );
}

/**
 * Someone else's shared artifact: "Shared", opening the read-only dialog.
 * `yourRole` is the caller's own role (the workspace's capabilities).
 */
export function SharedArtifactButton({ artifact, title, yourRole = null, headerAction = null }) {
  const { t } = useTranslation('artifacts');
  const [open, setOpen] = useState(false);
  const state = artifactShareState(artifact, { orgSharing: true, audienceKnown: false });
  const kind = KNOWN_KINDS.has(state.kind) ? state.kind : 'specific';
  return (
    <>
      <ShareTrigger
        shared
        kind={kind}
        hint={t('publish.sharedWith.hint')}
        aria-label={t('publish.sharedWith.triggerLabel')}
        data-testid="shared-with-trigger"
        onClick={() => setOpen(true)}
      />
      {open && <SharedArtifactDialog artifact={artifact} title={title} yourRole={yourRole} headerAction={headerAction} onClose={() => setOpen(false)} />}
    </>
  );
}

export default ArtifactShareButton;
