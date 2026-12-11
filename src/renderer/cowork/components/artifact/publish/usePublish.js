// usePublish — the publish/unpublish/update/change-access state machine
// for a single artifact, in one place.
//
// Owns the owner-side publish state (URL, access mode, password, emails,
// org, stale-since-publish flag) plus a single `phase` so the UI can show
// "Publishing…" / "Updating…" without juggling several booleans. Every
// action mirrors its result up via `onChange` so the parent list/grid
// stays in sync without a refetch.
//
// The key behaviour: `publish(access)` covers BOTH the first publish AND
// an in-place access / password change. The server reuses the stored
// `report_id`, so the URL is stable and we never unpublish→publish just
// to flip access — that's the UX win this hook exists for.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  publishArtifact,
  unpublishArtifact,
  updateArtifact,
  publishTargetPath,
  fetchArtifactStatus,
  listArtifactVersions,
  activateArtifactVersion,
  fetchPendingDatasources,
} from '../../../api';
import { trackArtifactPublished } from '../../../lib/analytics';
import { useOrgMode } from '../../../../lib/orgMode';
import {
  canUseArtifactWorkspace,
  loadArtifactAccess,
  republishArtifact,
  setArtifactAccess,
} from '../../../lib/artifactWorkspaceApi';
import {
  isDatasourceApprovalError,
  pendingDatasourcesFromError,
  isMissingKeyError,
  publishFailure,
  publishRefusalMessage,
  unapprovedDatasourcesNotice,
} from './publishErrors';
import {
  UNKNOWN_SHARE_SNAPSHOT,
  publishedPageId,
  reportAccessChangeFailed,
  reportAccessChanged,
  reportWithdrawal,
  shareSnapshot,
} from '../../../lib/artifactShareAnalytics';
import i18n from '../../../../lib/i18n';

const tr = (key, vars) => i18n.t(`publish.errors.${key}`, { ns: 'artifacts', ...vars });
import { republishNotice, stopSharingNotice } from './linkLeftLive';
import { useMindsHubTeams, useSharingCapabilities, useSharingOrgName } from '../../../hooks/useOrgSharing';
import { useDesktopOrgAudience } from '../../../hooks/useDesktopOrgAudience';
import { isOrgSharingOn, isOwnerOnlyAccess } from '../../../lib/orgSharing';
import { readArtifactAudience, readAudienceAnswer, readAudienceRequest } from '../../../lib/sharingContract';
import { useCloud } from '../../../lib/cloudAvailability';
import { isCloudItem } from '../../../lib/cloudItems';
import { moveDialogSkipped, moveErrorKey, moveToCloud, publishMovesToCloud, setMoveDialogSkipped } from '../../../lib/moveToCloud';

// Map the publish failures a user can act on (a missing Minds API key, an
// artifact another account published, a share with everyone refused) to a
// clear message; everything else surfaces verbatim.
function friendlyPublishError(e) {
  const refusal = publishRefusalMessage(e);
  if (refusal) return refusal;
  const msg = e?.message || String(e);
  if (isMissingKeyError(e)) return tr('mindsApiKey');
  return tr('sharingFailed', { message: msg });
}

function modeFromArtifact(a) {
  return a?.accessMode || (a?.accessProtected ? 'password' : 'public');
}

// Does this artifact object carry the server's authoritative access state
// (i.e. it came from a listing / status), or is it a synthesized stub — e.g. a
// chat-bubble preview built from stream steps — whose empty access list we must
// NOT trust? A real listing always carries `accessMode`; legacy password
// records may carry only the `accessProtected` flag. Used to seed/reset
// `accessLoaded` from the prop's own knowledge (ENG-931). Kept in one place so
// the seed and the open-effect reset can't drift apart.
/* The live page's id an access or status answer names, for the sharing
   analytics. A card built from a chat message has none until this read; an
   older server sends no field, and then the card keeps what it had. */
function answeredReportId(answer, artifact) {
  if (typeof answer?.reportId === 'string') return answer.reportId;
  return artifact?.reportId || '';
}

function hasServerAccess(a) {
  return a?.accessMode != null || a?.accessProtected != null;
}

/* The audience the state starts from: what the artifact says, or null in
   every field when it doesn't know who the artifact reaches (a MindsHub mode
   card of a restricted artifact, readArtifactAudience's null). The state then
   holds those nulls, which every reader of it takes as unknown, never as an
   empty audience or "Only me". */
const UNKNOWN_AUDIENCE = Object.freeze({ emails: null, orgAllowed: null, ownerOnly: null, teamIds: null, userIds: null });

function seededAudience(a) {
  const audience = readArtifactAudience(a);
  if (!audience) return UNKNOWN_AUDIENCE;
  return { ...audience, ownerOnly: audience.ownerOnly === true };
}

/* Whether a save's answer says the people it was asked to email were emailed:
   null when it asked nobody, or the answer doesn't say. */
export function notifiedFromAnswer(r, access) {
  const notify = access?.notify;
  const asked = !!notify && ((notify.user_ids?.length || 0) + (notify.emails?.length || 0)) > 0;
  if (!asked) return null;
  return typeof r?.notified === 'boolean' ? r.notified : null;
}

// What a save's answer warns about: a link left live, connections published
// without credentials.
function savedNotice(r) {
  return [republishNotice(r), unapprovedDatasourcesNotice(r)].filter(Boolean).join(' ');
}

// `entry` is where the person opened sharing from, for the sharing events.
export function usePublish(artifact, { onChange, enabled = false, entry = 'viewer' } = {}) {
  // A cloud artifact on the desktop (ENG-4938) is addressed the way an org
  // one is: by id, through the workspace routes, which then reach the cloud.
  const orgMode = useOrgMode() || isCloudItem(artifact);
  const cloud = useCloud();
  // The move dialog's request: the publish it holds back until the person
  // agrees to move the artifact to their cloud first. Null while not asking.
  const [moveRequest, setMoveRequest] = useState(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState(null);
  const [publishedUrl, setPublishedUrl] = useState(artifact?.publishedUrl || '');
  const [accessMode, setAccessMode] = useState(modeFromArtifact(artifact));
  const [accessPassword, setAccessPassword] = useState(artifact?.accessPassword || '');
  /* Who a restricted artifact reaches, each null while it isn't known
     (seededAudience). */
  const [seed] = useState(() => seededAudience(artifact));
  const [accessEmails, setAccessEmails] = useState(seed.emails);
  const [orgAllowed, setOrgAllowed] = useState(seed.orgAllowed);
  const [ownerOnly, setOwnerOnly] = useState(seed.ownerOnly);
  // Teams and people in the org the restricted access names; MindsHub mode
  // only.
  const [teamIds, setTeamIds] = useState(seed.teamIds);
  const [userIds, setUserIds] = useState(seed.userIds);
  // Have we synced the *real* access list from the server (or a publish
  // response) for this artifact yet? Seeded from the prop's own knowledge:
  // grid/rail objects carry `accessMode` from the listing (so the list they
  // hold is authoritative → usable immediately), but a synthesized chat-bubble
  // object has no `accessMode`, so we must not trust its empty list until a
  // fetch lands. An org card never counts: it carries `accessMode` but no
  // audience, so only the access route's answer does. Guards the "Update"
  // button against overwriting the server's list with a never-loaded empty
  // one. Reset per-artifact by the open effect below (keyed on the
  // artifact's identity), NOT by the broad re-sync effect.
  const [accessLoaded, setAccessLoaded] = useState(!orgMode && hasServerAccess(artifact));
  // The same, for a callback that must not take `accessLoaded` as a dependency.
  const accessLoadedRef = useRef(accessLoaded);
  accessLoadedRef.current = accessLoaded;
  // Whether the access route's last read failed (MindsHub mode). Until an answer
  // has landed, the panel then offers Retry instead of the card's unknown
  // audience.
  const [accessLoadFailed, setAccessLoadFailed] = useState(false);
  const [artifactKey, setArtifactKey] = useState(artifact?.artifactKey || '');
  const [modified, setModified] = useState(!!artifact?.modified);
  const [phase, setPhase] = useState('idle'); // idle | publishing | updating | unpublishing | activating
  const [error, setError] = useState('');
  /* Whether the last save's email to the people it added went out: true or
     false when the server says, null when nobody was to be emailed or the
     server doesn't say (an older cowork-server). */
  const [lastNotified, setLastNotified] = useState(null);
  // What the last action left live that the person should know about, such as
  // an old link Cowork couldn't take down (linkLeftLive.js). '' for nothing.
  const [notice, setNotice] = useState('');
  // false when the artifact's live link has no owner on record, so Cowork can't
  // update it or take it down; null until the status says, or when it can't.
  const [linkOwnerRecorded, setLinkOwnerRecorded] = useState(artifact?.linkOwnerRecorded ?? null);
  // Publish history for the version-rollback UI. Empty until loadVersions()
  // runs (lazily, when the publish panel opens) — and on any failure (404 /
  // older server / not published), so the UI degrades to "no history".
  const [versions, setVersions] = useState([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const targetPath = publishTargetPath(artifact);

  // Connections whose credentials the next desktop full-stack publish would
  // send for the first time. Shown in the dialog; its buttons approve them.
  const [pendingDatasources, setPendingDatasources] = useState([]);
  const pendingRequestRef = useRef(0);
  // Names the artifact on screen: its path on desktop, project and id in org
  // mode. The ref is written during render so a switch is seen before any
  // refresh() response from the previous artifact lands.
  const identityKey = orgMode
    ? `${artifact?.projectId || ''}/${artifact?.id || ''}`
    : targetPath;
  const identityKeyRef = useRef(identityKey);
  identityKeyRef.current = identityKey;

  // Applied only while it is the latest request for the artifact on screen, so
  // a slow answer for the previous artifact never fills this one's list.
  const loadPendingDatasources = useCallback(async () => {
    const request = ++pendingRequestRef.current;
    const identity = identityKeyRef.current;
    const isCurrent = () => request === pendingRequestRef.current
      && identity === identityKeyRef.current;
    if (orgMode || !targetPath) { setPendingDatasources([]); return; }
    let list;
    try {
      list = await fetchPendingDatasources(targetPath);
    } catch {
      // The server still refuses an unapproved publish with the list (409).
      list = [];
    }
    if (isCurrent()) setPendingDatasources(list);
  }, [orgMode, targetPath]);

  const seededIdentityRef = useRef(identityKey);
  // Re-sync when the artifact identity changes (opening a different one
  // without unmounting) or the server pushed fresh state via the parent.
  useEffect(() => {
    const sameArtifact = seededIdentityRef.current === identityKey;
    seededIdentityRef.current = identityKey;
    setPublishedUrl(artifact?.publishedUrl || '');
    setAccessMode(modeFromArtifact(artifact));
    // An org card carries no audience and no password, and the parent hands
    // over a fresh card on every list reload. So in MindsHub mode the audience
    // loaded for this artifact stays; a different artifact starts from its
    // card while the open effect below waits for the access route again.
    if (!orgMode || !sameArtifact) {
      const audience = seededAudience(artifact);
      setAccessPassword(artifact?.accessPassword || '');
      setAccessEmails(audience.emails);
      setOrgAllowed(audience.orgAllowed);
      setOwnerOnly(audience.ownerOnly);
      setTeamIds(audience.teamIds);
      setUserIds(audience.userIds);
    } else if (!publishedUrl && artifact?.publishedUrl) {
      // Published from outside this hook (autopublish): the audience read while
      // it was a draft is the route's default, not who it reaches now.
      setAccessLoaded(false);
      if (enabled) {
        openReadPendingRef.current = true;
        setReadAgain((n) => n + 1);
      }
    }
    // A refresh learns the key from the server, but its report back to the
    // parent doesn't carry it, so an access change in that report would reset
    // it to the prop's empty one. Keep it until the artifact itself changes.
    setArtifactKey((cur) => artifact?.artifactKey || (sameArtifact ? cur : ''));
    setModified(!!artifact?.modified);
    setError('');
    setVersions([]);  // stale history must never carry across artifacts
    // Nor what the last action left live. Only on a switch: unpublish's own
    // report back to the parent re-runs this effect with the same artifact.
    if (!sameArtifact) {
      setNotice('');
      setLinkOwnerRecorded(artifact?.linkOwnerRecorded ?? null);
      setPendingDatasources([]);
    }
  }, [identityKey, artifact?.path, artifact?.publishedUrl, artifact?.accessMode, artifact?.accessProtected, artifact?.modified]);

  // Desktop addresses an artifact by absolute path; org mode by
  // project + artifact id, because there is no path the client can name. Every
  // guard below asks `canAct` rather than `targetPath` so the org path isn't
  // refused by a check that only desktop can satisfy.
  const canAct = orgMode ? canUseArtifactWorkspace(artifact) : !!targetPath;
  // Update / stop-sharing / version history all live on `/publish`, which is
  // local-only server-side. In MindsHub mode (`orgMode`, which the menu is
  // handed) they would answer 4xx, so update, unpublish, loadVersions and
  // activate do nothing there and the menu hides them. Content stays in sync
  // there anyway: autopublish re-publishes on the turn that changes the
  // artifact.
  // Sharing in MindsHub mode: teams and "Everyone at ‹org›" in the
  // restricted choice. `orgSharing` is useSharingCapabilities' answer as it
  // comes (`status`, `capabilities`, `retry`) plus the caller's `teams` and
  // the organization's name (`orgName`, useSharingOrgName). It is asked only
  // in MindsHub mode with the panel open; anywhere else it reads as off,
  // `status` idle. In MindsHub mode the panel saves nothing until `status` is
  // ready.
  const sharing = useSharingCapabilities(orgMode && enabled);
  const sharingOn = orgMode && enabled && isOrgSharingOn(sharing.capabilities);
  const teams = useMindsHubTeams(sharingOn);
  const orgName = useSharingOrgName(sharingOn);
  const orgSharing = { ...sharing, teams, orgName };
  // Desktop: "Everyone at ‹org›" alone, read while a viewer or doc share is
  // open (the Share button names it too). MindsHub mode uses `orgSharing`.
  const orgAudience = useDesktopOrgAudience(!orgMode && enabled);
  /* Who the artifact reaches as this render knows it, for the sharing
     analytics: what a save started from. Unknown until its access is read. */
  const teamListRef = useRef([]);
  teamListRef.current = teams?.teams || [];
  const beforeSaveRef = useRef(UNKNOWN_SHARE_SNAPSHOT);
  beforeSaveRef.current = publishedUrl && !accessLoaded
    ? UNKNOWN_SHARE_SNAPSHOT
    : shareSnapshot({
      publishedUrl, accessMode, accessPassword, accessEmails, orgAllowed, ownerOnly,
      allowedTeamIds: teamIds, allowedUserIds: userIds,
    }, { teams: teamListRef.current });
  const refreshRequestRef = useRef(0);
  const busy = phase !== 'idle';
  /* Whether the open-time access read still has to run: set when the
     artifact on screen changes during a save (refresh() does nothing while
     one runs), and when a save that dropped that read fails. The effect on
     `busy` below runs it once the phase is idle again; `readAgain` wakes that
     effect for a failed save, whose phase may never render as busy. */
  const openReadPendingRef = useRef(false);
  const [readAgain, setReadAgain] = useState(0);

  // Moves the artifact to the cloud, then publishes it there with the access
  // asked for. The link a published one had is kept by the move.
  const moveThenPublish = useCallback(async (access) => {
    setPhase('publishing');
    setError('');
    setMoveError(null);
    let moved = null;
    try {
      moved = await moveToCloud(artifact);
      const r = await setArtifactAccess(moved, access);
      const mode = r?.accessMode || access?.mode || 'public';
      const next = { ...moved, publishedUrl: r?.url || moved.publishedUrl, accessMode: mode, accessProtected: mode === 'password', modified: false };
      if (!publishedUrl) trackArtifactPublished(publishedPageId(r) || moved.id || '', mode);
      setPublishedUrl(next.publishedUrl);
      setAccessMode(mode);
      setModified(false);
      onChange?.(next);
      return true;
    } catch (e) {
      setMoveError(e);
      const { key, message } = moveErrorKey(e);
      setError(i18n.t(`moveToCloud.errors.${key}`, { ns: 'artifacts', message }));
      // Moved, but the cloud refused the share: it is a cloud artifact now.
      if (moved) onChange?.(moved);
      return false;
    } finally {
      setPhase('idle');
    }
  }, [artifact, publishedUrl, onChange]);


  // `access` is the payload `buildAccessPayload` makes, sent as is, so its
  // `notify` (the newly added people to email) reaches the server whichever
  // route carries it.
  const publish = useCallback(async (access, { approvedDatasources = [] } = {}) => {
    if (phase !== 'idle' || !canAct) return false;
    // Signed in to a cloud on the desktop, a first publish moves the artifact
    // there (lib/moveToCloud decides, in one place). Asks first unless the
    // person said not to.
    if (!publishedUrl && publishMovesToCloud({ cloudState: cloud.state, orgMode, artifact })) {
      if (!moveDialogSkipped()) {
        setMoveError(null);
        setMoveRequest({ access });
        return false;
      }
      return moveThenPublish(access);
    }
    /* A read already in flight answers with the access from before this save,
       so it must not land after the save's answer and undo it. */
    ++refreshRequestRef.current;
    const wasPublished = !!publishedUrl;
    const before = beforeSaveRef.current;
    /* The answer is applied only if the artifact it saved is still on screen.
       Without this, A's answer landing after the viewer moved to B writes A's
       audience into B's state and marks B's access as loaded before B's own
       read answers (the same check as refresh()). */
    const identity = identityKey;
    const isCurrent = () => identity === identityKeyRef.current;
    setPhase('publishing');
    setError('');
    setNotice('');
    // A throw after the server answered is not a failed request, so it must
    // not be classified like one (a TypeError there is a bug, not the network).
    let answered = false;
    setLastNotified(null);
    try {
      // Same state machine, different transport. Both land on the server's
      // `publish_artifact`, so the response shape is identical — org mode just
      // addresses the artifact by identity instead of by path.
      const r = orgMode
        ? await setArtifactAccess(artifact, access)
        : await publishArtifact(targetPath, access, { approvedDatasources });
      answered = true;
      if (!r?.url) throw new Error(tr('noUrl'));
      // Server is authoritative (it degrades an empty restricted/password
      // selection back to public); fall back to the requested access.
      const m = r.accessMode || access?.mode || 'public';
      /* Only count the analytics event on the transition to published, not
         on every in-place access change. The save happened even when the
         viewer has since moved on, so it counts either way. */
      if (!wasPublished) trackArtifactPublished(r.report_id || r.reportId || artifact?.id || '', m);
      // What the answer says about the audience; a field it leaves out is
      // taken from the request that was sent.
      const restricted = m === 'restricted';
      const said = readAudienceAnswer(r);
      const asked = readAudienceRequest(access);
      const next = {
        publishedUrl: r.url,
        accessMode: m,
        accessProtected: m === 'password',
        accessPassword: m === 'password' ? (access?.password || '') : '',
        accessEmails: restricted ? (said.emails ?? asked.emails) : [],
        orgAllowed: restricted ? (said.orgAllowed ?? asked.orgAllowed) : false,
        allowedTeamIds: restricted ? (said.teamIds ?? asked.teamIds) : [],
        allowedUserIds: restricted ? (said.userIds ?? asked.userIds) : [],
        ownerOnly: restricted ? (said.ownerOnly ?? asked.ownerOnly) : false,
        artifactKey: r.artifactKey || artifact?.artifactKey || '',
        // The page just published, so later events name it before the list
        // reloads.
        reportId: publishedPageId(r) || artifact?.reportId || '',
        modified: false,
      };
      reportAccessChanged(artifact, {
        entry,
        before,
        after: shareSnapshot(next, { teams: teamListRef.current }),
        reportId: publishedPageId(r),
        access,
      });
      // False, so the panel now on screen does not act on another artifact's save.
      if (!isCurrent()) return false;
      setPublishedUrl(next.publishedUrl);
      setAccessMode(next.accessMode);
      setAccessPassword(next.accessPassword);
      setAccessEmails(next.accessEmails);
      setOrgAllowed(next.orgAllowed);
      setOwnerOnly(next.ownerOnly);
      setTeamIds(next.allowedTeamIds);
      setUserIds(next.allowedUserIds);
      setAccessLoaded(true);  // publish response is authoritative for the list
      setArtifactKey(next.artifactKey);
      setModified(false);
      setNotice(savedNotice(r));
      setLastNotified(notifiedFromAnswer(r, access));
      setPendingDatasources([]);
      // The server records the owner before it answers, so every link a
      // publish answers with is on record as this person's.
      setLinkOwnerRecorded(true);
      onChange?.({ ...artifact, ...next });
      return true;
    } catch (e) {
      reportAccessChangeFailed(artifact, { entry, ...(answered ? { reason: 'error', status: null } : publishFailure(e)) });
      if (isCurrent()) {
        if (!orgMode && isDatasourceApprovalError(e)) setPendingDatasources(pendingDatasourcesFromError(e));
        setError(friendlyPublishError(e));
        // The save dropped the open-time read above; with the access still
        // unread, that read runs again once the phase is idle, so the panel
        // doesn't wait on "Loading current access…" for a read never sent.
        if (orgMode && !accessLoadedRef.current) {
          openReadPendingRef.current = true;
          setReadAgain((n) => n + 1);
        }
      }
      return false;
    } finally {
      setPhase('idle');
    }
  }, [phase, canAct, orgMode, targetPath, identityKey, publishedUrl, artifact, onChange, entry, cloud.state, moveThenPublish]);

  const confirmMove = async ({ dontAskAgain = false } = {}) => {
    if (!moveRequest || moveBusy) return false;
    if (dontAskAgain) setMoveDialogSkipped(true);
    setMoveBusy(true);
    try {
      const ok = await moveThenPublish(moveRequest.access);
      if (ok) setMoveRequest(null);
      return ok;
    } finally {
      setMoveBusy(false);
    }
  };
  const cancelMove = () => { if (!moveBusy) setMoveRequest(null); };

  // Publish changes: the draft goes live at the same link, with the access it
  // has. In MindsHub mode too (ENG-4595), through the workspace route.
  const update = useCallback(async (opts) => {
    const approvedDatasources = Array.isArray(opts?.approvedDatasources) ? opts.approvedDatasources : [];
    if (phase !== 'idle' || !canAct) return false;
    const identity = identityKey;
    setPhase('updating');
    setError('');
    setNotice('');
    try {
      const r = orgMode ? await republishArtifact(artifact) : await updateArtifact(targetPath, { approvedDatasources });
      setModified(false);
      setNotice(savedNotice(r));
      setPendingDatasources([]);
      setLinkOwnerRecorded(true);
      const url = r?.url || publishedUrl;
      if (url) setPublishedUrl(url);
      onChange?.({ ...artifact, modified: false, publishedUrl: url });
      return true;
    } catch (e) {
      if (!orgMode && identity === identityKeyRef.current && isDatasourceApprovalError(e)) {
        setPendingDatasources(pendingDatasourcesFromError(e));
      }
      setError(publishRefusalMessage(e) ?? tr('updateFailed', { message: String(e?.message || e) }));
      return false;
    } finally {
      setPhase('idle');
    }
  }, [phase, canAct, orgMode, targetPath, identityKey, publishedUrl, artifact, onChange]);

  /* Resolves to { ok, notice }: whether the artifact stopped pointing at its
     page, and what to tell the person when the page itself stays live. The
     caller reads the notice here, since the state it also sets is not visible
     in the caller's closure. */
  const unpublish = useCallback(async () => {
    if (phase !== 'idle' || orgMode || !targetPath) return { ok: false, notice: '' };
    setPhase('unpublishing');
    setError('');
    setNotice('');
    const before = beforeSaveRef.current;
    try {
      const r = await unpublishArtifact(targetPath);
      const left = stopSharingNotice(r);
      reportWithdrawal(artifact, { entry, before, leftLive: !!left });
      setNotice(left);
      setLinkOwnerRecorded(null);
      setPublishedUrl('');
      onChange?.({ ...artifact, publishedUrl: '', reportId: '' });
      return { ok: true, notice: left };
    } catch (e) {
      setError(tr('stopFailed', { message: String(e?.message || e) }));
      return { ok: false, notice: '' };
    } finally {
      setPhase('idle');
    }
  }, [phase, orgMode, targetPath, artifact, onChange, entry]);

  // Cheap re-check of the server's published/modified status — lights up
  // "Update" when the artifact changes underneath an open preview, without a
  // reopen. No-op while an action is in flight (never clobbers it) and a
  // no-op when nothing actually changed (no needless parent re-render).
  const refresh = useCallback(async () => {
    if (phase !== 'idle' || !canAct) return;
    void loadPendingDatasources();
    // A response is applied only if it is still the latest request for the
    // artifact on screen. Without this, A's slow read landing after the viewer
    // moved to B writes A's recipients into B's editable list (ENG-3070).
    const request = ++refreshRequestRef.current;
    const identity = identityKey;
    const isCurrent = () => request === refreshRequestRef.current
      && identity === identityKeyRef.current;
    // Org mode reads the owner-only access route instead of the path-addressed
    // status endpoint. It is the ONLY way the audience reaches this client:
    // the artifact card carries none, and no `accessPassword`, on a
    // deployment whose artifacts root is shared by the whole organization,
    // because a card cannot tell owner from co-member. `publishedUrl` and
    // `modified` are not this route's to answer — autopublish owns both — so
    // they are left as the parent supplied them.
    if (orgMode) {
      setAccessLoadFailed(false);
      let a = null;
      try { a = await loadArtifactAccess(artifact); } catch { /* reported below */ }
      if (!isCurrent()) return;
      // A failure keeps whatever access is already loaded, and so does an
      // answer that doesn't say who the artifact reaches.
      const audience = a ? readArtifactAudience(a) : null;
      if (!audience) { setAccessLoadFailed(true); return; }
      const nextMode = a.accessMode || 'public';
      const nextEmails = audience.emails;
      const nextOrg = audience.orgAllowed;
      const nextTeams = audience.teamIds;
      const nextUsers = audience.userIds;
      const nextOwnerOnly = audience.ownerOnly === true;
      setAccessMode(nextMode);
      setAccessEmails(nextEmails);
      setOrgAllowed(nextOrg);
      setTeamIds(nextTeams);
      setUserIds(nextUsers);
      setOwnerOnly(nextOwnerOnly);
      setAccessPassword(a.accessPassword || '');
      if (a.artifactKey) setArtifactKey(a.artifactKey);
      const nextReportId = answeredReportId(a, artifact);
      setAccessLoaded(true);
      // The parent keeps its own copy of the artifact, so the loaded audience
      // goes back to it. Once the prop already carries it, a repeat report only
      // churns the parent, and this runs on every open and window focus.
      const propSame = modeFromArtifact(artifact) === nextMode
        && !!artifact?.orgAllowed === nextOrg
        && !!artifact?.ownerOnly === nextOwnerOnly
        && Array.isArray(artifact?.accessEmails)
        && artifact.accessEmails.join(',') === nextEmails.join(',')
        && (artifact?.allowedTeamIds || []).join(',') === nextTeams.join(',')
        && (artifact?.allowedUserIds || []).join(',') === nextUsers.join(',')
        && (artifact?.reportId || '') === nextReportId;
      if (propSame) return;
      onChange?.({
        ...artifact,
        reportId: nextReportId,
        accessMode: nextMode,
        accessEmails: nextEmails,
        orgAllowed: nextOrg,
        ownerOnly: nextOwnerOnly,
        allowedTeamIds: nextTeams,
        allowedUserIds: nextUsers,
      });
      return;
    }
    const s = await fetchArtifactStatus(targetPath);
    if (!s || !isCurrent()) return;
    setLinkOwnerRecorded(s.linkOwnerRecorded ?? null);
    const nextModified = !!s.modified;
    const nextUrl = s.publishedUrl || '';
    // The server is authoritative for the access list on every refresh — and
    // /artifacts/status intentionally omits the plaintext password, so we only
    // learn the mode and who it reaches here, never accessPassword.
    const nextMode = s.accessMode || 'public';
    const said = readAudienceAnswer(s);
    const nextEmails = said.emails ?? [];
    const nextOrg = said.orgAllowed === true;
    // A list the status leaves out reads as empty, as on the card.
    const nextTeams = said.teamIds ?? [];
    const nextUsers = said.userIds ?? [];
    /* isOwnerOnlyAccess takes the server's ownerOnly when it sends one, and
       derives it from the audience for a server that leaves it out. Only a
       restricted artifact is owner-only. */
    const nextOwnerOnly = nextMode === 'restricted' && isOwnerOnlyAccess(s) === true;
    if (s.artifactKey) setArtifactKey(s.artifactKey);
    const nextReportId = answeredReportId(s, artifact);
    /* The unknown audience (UNKNOWN_AUDIENCE: every field null) matches no
       answer, so the refresh replaces it with the server's. */
    const accessSame = nextMode === accessMode
      && nextOrg === orgAllowed
      && nextOwnerOnly === ownerOnly
      && nextEmails.join(',') === (accessEmails ?? []).join(',')
      && nextTeams.join(',') === (teamIds ?? []).join(',')
      && nextUsers.join(',') === (userIds ?? []).join(',');
    // Apply access unconditionally-ish (skip only when identical, to avoid a
    // churn render) and mark the list as loaded — this is the fix's core: the
    // list is now the real server one, not an empty/stale seed.
    if (!accessSame) {
      setAccessMode(nextMode);
      setAccessEmails(nextEmails);
      setOrgAllowed(nextOrg);
      setOwnerOnly(nextOwnerOnly);
      setTeamIds(nextTeams);
      setUserIds(nextUsers);
    }
    setAccessLoaded(true);
    // Nothing the parent cares about changed → skip the parent onChange (and
    // the modified/url setters) to avoid a needless grid/rail re-render.
    if (nextModified === modified && nextUrl === publishedUrl && accessSame
      && nextReportId === (artifact?.reportId || '')) return;
    setModified(nextModified);
    setPublishedUrl(nextUrl);
    // ⚠️ LOAD-BEARING: onChange MUST carry the access fields back into the
    // artifact prop. The broad re-sync effect above re-seeds accessEmails from
    // the prop whenever publishedUrl/accessMode change; if we dropped the
    // access fields here, that effect would immediately clobber the list we
    // just loaded (self-clobber). (ENG-931)
    onChange?.({
      ...artifact,
      modified: nextModified,
      publishedUrl: nextUrl,
      reportId: nextReportId,
      accessMode: nextMode,
      accessEmails: nextEmails,
      orgAllowed: nextOrg,
      ownerOnly: nextOwnerOnly,
      allowedTeamIds: nextTeams,
      allowedUserIds: nextUsers,
    });
  }, [phase, canAct, orgMode, targetPath, identityKey, modified, publishedUrl, accessMode, accessEmails, orgAllowed, ownerOnly, teamIds, userIds, artifact, onChange, loadPendingDatasources]);

  // Fetch the publish history for the rollback UI. Lazy: the panel calls this
  // when it opens, not on every render. Any error (404 / older server / not
  // published) clears the list so the UI hides the version section.
  const loadVersions = useCallback(async () => {
    if (orgMode || !targetPath || !publishedUrl) { setVersions([]); return; }
    setVersionsLoading(true);
    try {
      const r = await listArtifactVersions(targetPath);
      setVersions(Array.isArray(r?.versions) ? r.versions : []);
    } catch {
      setVersions([]);
    } finally {
      setVersionsLoading(false);
    }
  }, [orgMode, targetPath, publishedUrl]);

  // Roll the live URL back to an older version. The public URL is stable, so
  // afterwards we just re-sync status (the `modified` badge lights up — the
  // on-disk workspace now differs from the older live version) and the list.
  const activate = useCallback(async (md5) => {
    if (phase !== 'idle' || orgMode || !targetPath || !md5) return false;
    setPhase('activating');
    setError('');
    try {
      await activateArtifactVersion(targetPath, md5);
      return true;
    } catch (e) {
      setError(tr('rollBackFailed', { message: String(e?.message || e) }));
      return false;
    } finally {
      setPhase('idle');
      // Re-sync after the phase clears so refresh() (a no-op while busy) runs.
      refresh();
      loadVersions();
    }
  }, [phase, orgMode, targetPath, refresh, loadVersions]);

  // Hold the latest `refresh` in a ref so the listener effect below doesn't
  // re-subscribe every time `refresh`'s identity changes (it depends on
  // `artifact`, which the parent re-creates on every sync). Subscribe once
  // per (enabled, targetPath) instead of churning listeners each render.
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  // Pull the authoritative access list from the server when the viewer opens
  // (or switches artifacts without unmounting). This is what makes a
  // synthesized chat-bubble object — or a stale prop — show the *real* list
  // before it can be edited, and it works for every artifact type (unlike the
  // mount payload, which text/.md previews bypass). Keyed on the artifact's
  // identity (its path on desktop, project and id in MindsHub mode) so the
  // onChange-driven prop churn from refresh() itself doesn't re-fire it, and so
  // the accessLoaded reset is per-artifact-identity (never stuck — ENG-931).
  useEffect(() => {
    if (!enabled || !canAct) return;
    // Reset readiness from the prop's own knowledge first, then confirm via the
    // fetch: grid/rail (carry accessMode) stay usable immediately on desktop;
    // a chat-bubble (no accessMode) and every org card are guarded until the
    // fetch lands.
    setAccessLoaded(!orgMode && hasServerAccess(artifact));
    setAccessLoadFailed(false);
    openReadPendingRef.current = busy;
    refreshRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, canAct, identityKey]);

  /* refresh() does nothing while an action is in flight. A switch made during
     a save on the previous artifact therefore reads the new artifact's access
     once that save settles, and so does a failed save that dropped the open
     read; otherwise its panel would wait for a read that never starts. */
  useEffect(() => {
    if (busy || !openReadPendingRef.current) return;
    openReadPendingRef.current = false;
    if (enabled && canAct) refreshRef.current?.();
  }, [busy, enabled, canAct, readAgain]);

  // Refresh when the user returns to the window / tab — catches external
  // edits (files changed on disk) that don't flow through the parent's
  // refetch. `enabled` is the modal's open flag, so it only listens while
  // a preview is actually on screen.
  useEffect(() => {
    if (!enabled || !canAct) return undefined;
    const onWake = () => { if (document.visibilityState !== 'hidden') refreshRef.current?.(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [enabled, canAct, targetPath]);

  return {
    publishedUrl, accessMode, accessPassword, accessEmails, orgAllowed, ownerOnly, artifactKey, modified,
    allowedTeamIds: teamIds, allowedUserIds: userIds, orgSharing, orgAudience,
    accessLoaded, accessLoadFailed,
    phase, busy, error, setError, notice, linkOwnerRecorded, lastNotified,
    pendingDatasources,
    versions, versionsLoading,
    orgMode,
    // The artifact this controller acts on, and where sharing was opened
    // from, for the Share panel's analytics.
    artifact, entry,
    publish, update, unpublish, refresh, loadVersions, activate,
    // The move-to-cloud dialog's state (MoveToCloudDialog), desktop only.
    moveRequest, moveBusy, moveError, confirmMove, cancelMove,
  };
}

export default usePublish;
