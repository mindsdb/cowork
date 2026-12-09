// PublishMenu — the self-contained Publish / Published control for the
// artifact viewer top bar.
//
// A Base UI Popover anchored to the trigger, driving the full publish
// state machine off `usePublish`:
//
//   not published → "Share" (every choice open, Only me last, + Share)
//   publishing    → button shows a spinner
//   published     → URL + current access + Unpublish + Update button, or an
//                    "Up to date" status when there is nothing to publish
//     ├─ Change          → edit access in place (no unpublish→publish)
//     └─ Change password → focused password change (password mode only)
//
// Self-hosting the panel here means every entry point that renders the
// viewer (Artifacts grid, chat bubble, working-folder rail) gets the same
// rich flow — previously only the grid had it.

import { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import Ico from '../../Icons';
import { Alert, Button, Checkbox, OutsidePressLayer, Spinner, Tooltip } from '../../ui';
import { unrecordedLinkWarning } from './linkLeftLive';
import i18n, { useTranslation } from '../../../../lib/i18n';
import { copyText } from '../../../lib/clipboard';
import {
  reportLinkCopied, reportShareOpened, reportSharePanelShown, shareSnapshot,
} from '../../../lib/artifactShareAnalytics';
import { SHARE_PANEL, sharePanelFor } from './sharePanel';
import {
  ACCESS_LABELS,
  AccessChooser,
  accessDraftFromArtifact,
  addedIndividuals,
  accessSummaryLabel,
  buildAccessPayload,
  isAccessDraftValid,
  newAccessDraft,
  parseEmailList,
} from './AccessChooser';
import { SharedWithList, useRecipientItems } from '../../RecipientRows';
import { AUDIENCE_CHOICE, hasViewerAnalytics, mindsHubUnreachablePermissions, offersViewerAnalytics, recipientSummary } from '../../../lib/orgSharing';
import { LOAD_STATUS } from '../../../lib/sharingContract';
import { LoadStatus, RetryAlert } from '../../LoadStatus';
import { useArtifactShareState } from './useArtifactShareState';
import OrgAlsoHasAccessNote from './OrgAlsoHasAccessNote';
import { shareStateIcon } from '../../ShareStateLabel';
import { UpToDateTag, useSaveStatus } from '../../UpToDateTag';
import { useArtifactStats } from '../stats/useArtifactStats';
import { ViewerAnalyticsSettings } from './ViewerAnalyticsSettings';
import { isBackendArtifact } from '../../../lib/artifactKinds';
import { useArtifactWebsites } from '../../../../lib/artifactWebsites';
import { DatasourceApprovalNotice } from './DatasourceApprovalNotice';

const FONT_BODY = "'Inter', system-ui, sans-serif";
const FONT_DISPLAY = "var(--font-display, 'Inter', sans-serif)";

// Has the editable draft diverged from what's currently live? Decides whether
// the change-access view shows the "Update" button (changes to publish) or the
// "Up to date" status (nothing to publish).
function draftDiffers(draft, current) {
  if (draft.mode !== current.mode) return true;
  // Nothing else to compare: the mode IS the whole selection.
  if (draft.mode === AUDIENCE_CHOICE.PRIVATE || draft.mode === AUDIENCE_CHOICE.WEBSITE) return false;
  if (draft.mode === AUDIENCE_CHOICE.PASSWORD) return (draft.password || '') !== (current.password || '');
  if (draft.mode === AUDIENCE_CHOICE.SPECIFIC) {
    const a = parseEmailList(draft.emailsText).valid.join(',');
    const b = parseEmailList(current.emailsText).valid.join(',');
    const ids = (list) => [...(list || [])].sort().join(',');
    return a !== b
      || ids(draft.teamIds) !== ids(current.teamIds)
      || ids(draft.userIds) !== ids(current.userIds);
  }
  return false;
}

// ── Small shared bits ───────────────────────────────────────────────────

// The panel's middle section: it shrinks and scrolls first when the popup hits
// its height cap, so the header and the footer's buttons stay on screen.
const SCROLL_BODY = 'min-h-0 overflow-y-auto overscroll-contain';
// Notices sit by the footer so they stay in view, and may shrink too: a long
// warning next to an error must not push the footer out of the popup.
const ALERT_ROW = 'mx-4 mb-3 min-h-0 overflow-y-auto';

export function PanelHeader({ title }) {
  // .s-h3 already sets color:var(--ink); it does not set padding/border, so
  // those move safely to utilities. Directional border zeroes its off-axis
  // sides (preflight-off box-paint footgun).
  return (
    <div className="s-h3 py-3 px-4 border-b border-t-0 border-x-0 border-solid border-line">{title}</div>
  );
}

export function SectionLabel({ children, action }) {
  return (
    <div className="flex items-baseline justify-between gap-2 mb-2">
      <span className="font-body font-semibold text-sm text-ink">{children}</span>
      {action}
    </div>
  );
}

// Teal text link used for Change / Dismiss / Change password.
function LinkButton({ onClick, children }) {
  return (
    <button type="button" onClick={onClick} className="bg-transparent border-0 cursor-pointer p-0 font-body text-sm font-medium text-accent">{children}</button>
  );
}

// Footer action buttons. `primary` = accent fill, otherwise neutral.
// `title` here is only ever a disabled-state hint (the "Loading current
// access…" guard). A hover/focus tooltip can't fire on a disabled control, so
// this stays as a native `title=` rather than ui/Tooltip.
function FooterButton({ onClick, disabled, primary, busy, busyLabel, title, children }) {
  return (
    <Button variant={primary ? 'primary' : 'default'} onClick={onClick} disabled={disabled} title={title}>
      {busy && <Spinner style={{ color: 'currentColor' }} />}
      {busy ? busyLabel : children}
    </Button>
  );
}

function UrlField({ url, onCopied }) {
  const { t } = useTranslation('artifacts');
  const [copied, setCopied] = useState(false);
  const display = (url || '').replace(/^https?:\/\//, '');
  const onCopy = async () => {
    if (await copyText(url)) {
      onCopied?.();
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };
  return (
    <div className="flex items-center gap-[6px] bg-surface-2 border border-solid border-line rounded-card-row pt-0 pr-[6px] pb-0 pl-[10px]">
      <span title={url} className="flex-1 min-w-0 font-[family-name:var(--font-mono)] text-[12px] text-ink-2 overflow-hidden text-ellipsis whitespace-nowrap py-2 px-0">{display}</span>
      <Tooltip content={copied ? t('publish.copied') : t('publish.copyUrl')}>
        <button
          type="button" onClick={onCopy} aria-label={t('publish.copyUrl')}
          className="shrink-0 w-[26px] h-[26px] rounded-[6px] bg-transparent border-0 cursor-pointer inline-grid place-items-center"
          style={{ color: copied ? 'var(--accent)' : 'var(--ink-4)' }}
        >{copied ? Ico.check(14) : Ico.copy(14)}</button>
      </Tooltip>
    </div>
  );
}

// The "current access" card (summary view). Shared with specific teams and
// people, it lists them right away (the first few, then "+N more"), so seeing
// who has access never takes a click. `picker`, when given, takes the card's
// place: `(desc) => the access dropdown`, which switches the access from
// here, given the card's line (how many are on a list); the list then
// follows it in a box of its own.
//
// `readOnly`: shown to someone who doesn't own the artifact (SharedWithMenu,
// ENG-4455), so its words are about the owner's choice, not the reader's:
// "Only its owner" for an owner-only link, and, when the lists are withheld
// (the reader is outside the org), what kind of list it is without one.
export function AccessSummaryCard({ pub, sharing, orgAudience = null, orgName, picker = null, readOnly = false }) {
  const { t } = useTranslation('artifacts');
  const orgSharing = !!sharing;
  const summary = accessSummaryLabel(pub, { orgSharing, orgAudience: !!orgAudience, orgName });
  const m = readOnly && pub?.accessMode === 'restricted' && pub?.ownerOnly
    ? { icon: Ico.lock, title: t('publish.sharedWith.ownerOnlyTitle'), desc: t('publish.sharedWith.ownerOnlyDesc') }
    : readOnly && (summary === ACCESS_LABELS.specific || summary === ACCESS_LABELS.specificPeople)
      ? { icon: summary.icon, title: summary.title, desc: t('publish.sharedWith.listWithheld') }
      : summary;
  const draft = accessDraftFromArtifact(pub, { orgSharing, orgAudience: !!orgAudience, teams: sharing?.teams?.teams || [] });
  const listed = draft.mode === AUDIENCE_CHOICE.SPECIFIC;
  const emails = listed ? parseEmailList(draft.emailsText).valid : [];
  const teamIds = listed && orgSharing ? draft.teamIds : [];
  const userIds = listed && orgSharing ? draft.userIds : [];
  const count = emails.length + teamIds.length + userIds.length;
  const desc = count > 0
    ? recipientSummary({ teamIds, userIds, emails }, { orgName, emailsOnly: !orgSharing })
    : m.desc;
  const list = count > 0 && (
    <SharedWithList
      teamIds={teamIds}
      userIds={userIds}
      emails={emails}
      orgName={orgName}
      teamsState={sharing?.teams || null}
      emailsOnly={!orgSharing}
    />
  );
  const orgNote = !readOnly && draft.keepOrgAllowed && <OrgAlsoHasAccessNote />;
  if (picker) {
    return (
      <div className="flex flex-col gap-2" data-testid="access-summary">
        {picker(desc)}
        {list && <div className="rounded-card border border-solid border-line bg-surface-2 py-1 px-1">{list}</div>}
        {orgNote}
      </div>
    );
  }
  return (
    <div className="flex flex-col rounded-card bg-surface-2 border border-solid border-line" data-testid="access-summary">
      <div className="flex items-center gap-[10px] py-[10px] px-3">
        <span className="inline-grid place-items-center shrink-0 w-[30px] h-[30px] rounded-card-row bg-surface border border-solid border-line text-ink-3">{m.icon(16)}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-body font-semibold text-[13px] text-ink">{m.title}</span>
          <span className="block font-body text-[11.5px] text-ink-3 mt-px">{desc}</span>
        </span>
        <span className="shrink-0 text-ink-4 inline-flex">{Ico.check(14)}</span>
      </div>
      {count > 0 && (
        <div className="border-t border-b-0 border-x-0 border-solid border-line py-1 px-1">
          <SharedWithList
            teamIds={teamIds}
            userIds={userIds}
            emails={emails}
            orgName={orgName}
            teamsState={sharing?.teams || null}
            emailsOnly={!orgSharing}
          />
        </div>
      )}
      {orgNote && <div className="px-3 pb-2.5">{orgNote}</div>}
    </div>
  );
}

// Shown in the footer, in place of its buttons, when a save adds people one
// by one (not teams, the org, a password or public): whether to tell them by
// email. Either answer saves; Escape goes back to editing.
const NOTIFY_SHOWN = 3;

export function NotifyConfirm({ added, sharing, orgName, busy, choice, onDecide }) {
  const { t } = useTranslation('artifacts');
  const items = useRecipientItems(
    { userIds: added.userIds, emails: added.emails },
    { teamsState: sharing?.teams || null, orgName, emailsOnly: !sharing },
  );
  const notifyRef = useRef(null);
  useEffect(() => { notifyRef.current?.focus(); }, []);
  const count = items.length;
  const names = items.slice(0, NOTIFY_SHOWN).map((item) => item.primary).join(', ');
  const more = count - Math.min(count, NOTIFY_SHOWN);
  return (
    <div role="group" aria-label={t('publish.notify.ariaLabel')} data-testid="notify-confirm" className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-body font-semibold text-sm text-ink">
          {t('publish.notify.question', { count })}
        </span>
        <span className="truncate font-body text-xs text-ink-3" title={items.map((item) => item.primary).join(', ')}>
          {names}{more > 0 && <span className="text-ink-4">{` ${t('comparison.more', { count: more })}`}</span>}
        </span>
      </div>
      <div className="flex justify-end gap-2">
        <FooterButton onClick={() => onDecide(false)} disabled={busy}
          busy={busy && choice === false} busyLabel={t('publish.saving')}>
          {t('publish.notify.dontNotify')}
        </FooterButton>
        <Button ref={notifyRef} variant="primary" onClick={() => onDecide(true)} disabled={busy}>
          {busy && choice === true && <Spinner style={{ color: 'currentColor' }} />}
          {busy && choice === true ? t('publish.saving') : t('publish.notify.notify')}
        </Button>
      </div>
    </div>
  );
}

/* "Email Sam Lee a link": who the people a share adds are, by name, the
   first few then "and N others". */
function useAddedNames(added, { sharing, orgName }) {
  const items = useRecipientItems(
    { userIds: added.userIds, emails: added.emails },
    { teamsState: sharing?.teams || null, orgName, emailsOnly: !sharing },
  );
  const first = items.slice(0, NOTIFY_SHOWN).map((item) => item.primary).join(', ');
  return { first, more: Math.max(0, items.length - NOTIFY_SHOWN), count: items.length, all: items.map((item) => item.primary).join(', ') };
}

// The choose panel's "email them" box, ticked by default, beside Share.
function EmailAddedCheckbox({ added, sharing, orgName, checked, onCheckedChange, disabled }) {
  const { t } = useTranslation('artifacts');
  const names = useAddedNames(added, { sharing, orgName });
  return (
    <label className="flex min-w-0 flex-1 items-center gap-2 cursor-pointer font-body text-[13px] text-ink" title={names.all} data-testid="email-added">
      <Checkbox size="sm" checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
      {/* A count, not names: the people are listed just above, and names cut off. */}
      <span className="min-w-0 break-words">{t('publish.emailPeople', { count: names.count })}</span>
    </label>
  );
}

// After a share from the choose panel: that it saved, and who was emailed
// when the server says the email went out.
// `emailed`: true when the server took the request to email them, false
// when that request failed, null when it asked nobody or does not say.
function SharedResult({ added, sharing, orgName, emailed }) {
  const { t } = useTranslation('artifacts');
  const names = useAddedNames(added, { sharing, orgName });
  const named = { names: names.first, more: names.more };
  if (emailed === false) {
    return (
      <Alert variant="warning" className={ALERT_ROW} data-testid="share-result">
        {t('publish.result.sharedNotEmailed', named)}
      </Alert>
    );
  }
  return (
    <Alert variant="success" role="status" className={ALERT_ROW} data-testid="share-result">
      {emailed ? t('publish.result.sharedEmailed', named) : t('publish.result.shared')}
    </Alert>
  );
}

function ErrorRow({ message }) {
  if (!message) return null;
  return <Alert variant="danger" className={ALERT_ROW}>{message}</Alert>;
}

/* What the last action left live, or a warning that this link has no owner on
   record (linkLeftLive.js). */
function NoticeRow({ message }) {
  if (!message) return null;
  return <Alert variant="warning" className={ALERT_ROW}>{message}</Alert>;
}

// ── Version history ───────────────────────────────────────────────────────

function formatWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// versions are newest-first, so the highest version number is at index 0.
function versionLabel(v, i, total) {
  return v.title || i18n.t('publish.version', { ns: 'artifacts', number: total - i });
}

function VersionList({ versions, activatingMd5, busy, onActivate }) {
  const { t } = useTranslation('artifacts');
  return (
    <div className="flex flex-col gap-[6px] max-h-[240px] overflow-y-auto">
      {versions.map((v, i) => {
        const live = v.isCurrent;
        const acting = activatingMd5 === v.md5;
        return (
          <div
            key={v.md5 || i}
            className="flex items-center gap-[10px] py-2 px-[10px] rounded-card-row"
            style={{
              background: live ? 'var(--accent-bg)' : 'var(--surface-2)',
              border: `1px solid ${live ? 'var(--accent)' : 'var(--line)'}`,
            }}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-body font-semibold text-sm text-ink overflow-hidden text-ellipsis whitespace-nowrap">
                {versionLabel(v, i, versions.length)}
              </span>
              <span className="block font-body text-xs text-ink-3 mt-px">
                {formatWhen(v.publishedAt) || '—'}
              </span>
            </span>
            {live ? (
              <span className="shrink-0 inline-flex items-center gap-[5px] font-body font-semibold text-[11.5px] text-accent">
                <span className="w-[6px] h-[6px] rounded-full bg-accent" /> {t('publish.live')}
              </span>
            ) : (
              <Button onClick={() => onActivate(v.md5)} disabled={busy} className="shrink-0">
                {acting && <Spinner style={{ color: 'currentColor' }} />}
                {acting ? t('publish.rollingBack') : t('publish.makeLive')}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Main control ─────────────────────────────────────────────────────────

// Requests already opened. A request opens one panel: StrictMode's second
// mount and a later remount of the menu don't open or report it again.
const openedRequests = new WeakSet();

// `openRequest` is one Share clicked outside the viewer: the menu opens its
// panel once, when it mounts, even if it mounts after the viewer, and calls
// `onRequestClosed` when that panel closes. Any later open is the header's own.
// A first share picks no audience on any open: the person says with whom.
// `followsEdits`: the server republishes the shared copy after every save (a
// doc), so there is nothing to update by hand and no versions to pick from.
export function PublishMenu({
  controller, disabled = false, disabledReason = '', noun = 'app', followsEdits = false,
  openRequest = null, onRequestClosed,
  // A count the viewer header raises to open the panel on the choices
  // ("Choose who" at its copy warning).
  chooseSignal = 0,
}) {
  const { t } = useTranslation('artifacts');
  const whoCanAccess = t(noun === 'doc' ? 'publish.whoCanAccessDoc' : 'publish.whoCanAccess');
  const pub = controller;
  const isPublished = !!pub.publishedUrl;
  const entry = pub.entry || 'viewer';
  const [fromRequest, setFromRequest] = useState(() => !!openRequest && !disabled && !openedRequests.has(openRequest));
  const [open, setOpen] = useState(fromRequest);
  const close = () => {
    setOpen(false);
    if (!fromRequest) return;
    setFromRequest(false);
    onRequestClosed?.();
  };
  // summary | access | password | versions — only meaningful while published.
  const [view, setView] = useState('summary');
  // Viewer analytics settings (ENG-4455), read with the stats while the panel
  // is open on a published artifact.
  // Not for a public website: its stats routes answer 404.
  const analytics = useArtifactStats(pub.artifact, {
    enabled: open && isPublished && !!pub.artifact && hasViewerAnalytics(pub.accessMode),
  });
  // The analytics switches save as they flip; the footer says so.
  const analyticsSave = useSaveStatus(!!analytics.trackingBusy, !!analytics.error);
  // Which reads the panel waits on, and whether it may claim "Shared"
  // (useArtifactShareState).
  const {
    orgMode, sharing, orgAudience, chooserSharing, orgName, sharingStatus, sharingReady, accessStatus, shareState, isSharedWithSomeone,
    permissionsUnreachable,
  } = useArtifactShareState(pub);
  // "Public website": MindsHub mode, a deployment that allows it (/health's
  // artifact_websites) and a static artifact; the publisher refuses it for a
  // fullstack app, live apps included.
  const artifactWebsites = useArtifactWebsites();
  const offerWebsite = orgMode && artifactWebsites && !!pub.artifact && !isBackendArtifact(pub.artifact);
  const isWebsite = pub.accessMode === AUDIENCE_CHOICE.WEBSITE;
  const sharingSettingsStatus = !sharingReady && (
    <LoadStatus status={sharingStatus} what={t('publish.load.sharingSettings')} onRetry={pub.orgSharing.retry} />
  );
  const permissionsNotice = permissionsUnreachable && (
    <RetryAlert variant="warning" className="mb-2" message={mindsHubUnreachablePermissions()} onRetry={sharing.retry} />
  );
  const accessLoadStatus = accessStatus !== LOAD_STATUS.READY && (
    <LoadStatus status={accessStatus} what={t('publish.load.currentAccess')} onRetry={pub.refresh} />
  );
  const draftOptions = { orgSharing: !!sharing, orgAudience: !!orgAudience, teams: sharing?.teams?.teams || [] };
  // The draft the live access reads as.
  const seedDraft = () => accessDraftFromArtifact(pub, draftOptions);
  // Editable access draft for the publish + change-access flows.
  // Nothing picked: Share waits for a choice, so nobody shares as Only me
  // without choosing it.
  const firstShareDraft = () => newAccessDraft({ preselect: false });
  const [draft, setDraft] = useState(() => (isPublished ? seedDraft() : firstShareDraft()));
  // Has the user touched the access draft? Gates the late-arrival re-seed below
  // so we never clobber edits-in-progress when the server list lands (ENG-931).
  const [draftDirty, setDraftDirty] = useState(false);
  const [pwd, setPwd] = useState({ value: '', reveal: false });
  const [activatingMd5, setActivatingMd5] = useState('');
  // Asking whether to email the people a save adds: `{ draft, added, then }`,
  // `then` being 'publish' (first share) or 'apply' (an access change).
  const [notifyPrompt, setNotifyPrompt] = useState(null);
  const [notifyChoice, setNotifyChoice] = useState(null);
  // The choose panel (Web, Only me): email the people a share adds (ticked
  // by default), and what the share added.
  const [emailAdded, setEmailAdded] = useState(true);
  const [sharedAdded, setSharedAdded] = useState(null);
  const panelShownRef = useRef(false);
  // What a first share in flight adds, so the panel it publishes opens on its
  // result instead of re-seeding.
  const firstShareRef = useRef(null);
  const footerRef = useRef(null);
  const panel = sharePanelFor(pub);
  const freshChooseDraft = () => newAccessDraft({ preselect: false });

  // Re-seed the panel each time it opens (and whenever published-state
  // flips underneath it) so it never shows a stale draft.
  useEffect(() => {
    if (!open) {
      firstShareRef.current = null;
      return;
    }
    if (isPublished && firstShareRef.current) {
      const { added } = firstShareRef.current;
      firstShareRef.current = null;
      setSharedAdded(added);
      // An Only me share has no result line; staying on its link is the
      // owner's choice, as after picking Only me on Web.
      if (!added) setDraftDirty(true);
      setView('summary');
      setDraft(seedDraft());
      if (!followsEdits) pub.loadVersions();
      return;
    }
    pub.setError('');
    setPwd({ value: '', reveal: false });
    setDraftDirty(false);
    setNotifyPrompt(null);
    setEmailAdded(true);
    setSharedAdded(null);
    panelShownRef.current = false;
    if (isPublished) {
      if (panel === SHARE_PANEL.CHOOSE) {
        setView('choose');
        setDraft(freshChooseDraft());
      } else {
        setView('summary');
        setDraft(seedDraft());
      }
      if (!followsEdits) pub.loadVersions();  // lazy-load history for the rollback section
    } else {
      setView('publish');
      setDraft(firstShareDraft());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isPublished]);

  // Late-arriving authoritative access (ENG-931): when the panel is opened from
  // a source whose artifact object lacked the real list (e.g. a chat bubble),
  // the draft is seeded empty and the true list arrives a moment later via
  // usePublish's open refresh(). Re-seed the Change-access draft when that
  // loaded access changes — but never over edits the user already started.
  useEffect(() => {
    if (!open || view !== 'access' || draftDirty) return;
    setDraft(seedDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, view, draftDirty, pub.accessLoaded, pub.accessMode, pub.orgAllowed, (pub.accessEmails || []).join(','), (pub.allowedTeamIds || []).join(','), (pub.allowedUserIds || []).join(','), !!sharing, sharing?.teams?.status, !!orgAudience]);

  // The share's result line belongs to the summary that share opened on.
  // Every later change of who can open it starts from another view, so
  // leaving the summary takes the line away. (A republish of the content
  // saves from the summary and keeps it: who can open it did not change.)
  if (sharedAdded && view !== 'summary') setSharedAdded(null);


  // Web reads who can open the artifact after the panel opens: once it is
  // known to be Only me, the panel turns to the choices, unless the person
  // already moved on or just shared from it.
  if (open && view === 'summary' && !draftDirty && !sharedAdded && panel === SHARE_PANEL.CHOOSE) {
    setView('choose');
    setDraft(freshChooseDraft());
  }

  // Which panel this open showed, once it is known.
  useEffect(() => {
    if (!open || panelShownRef.current || panel === null) return;
    panelShownRef.current = true;
    reportSharePanelShown(pub.artifact, { entry, panel });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, panel]);

  // "Choose who" at the viewer header's copy warning opens the panel, which
  // opens on the choices for an artifact only its owner can open.
  const [chooseSeen, setChooseSeen] = useState(chooseSignal);
  const [chooseOpened, setChooseOpened] = useState(0);
  if (chooseSignal !== chooseSeen) {
    setChooseSeen(chooseSignal);
    if (!disabled && !open) {
      setOpen(true);
      setChooseOpened(chooseSignal);
    }
  }

  // On Desktop, an Everyone draft whose card went away (the organization
  // changed, or the audience turned off) is rebuilt as the panel would open,
  // and follows the saved access again.
  useEffect(() => {
    if (!open || orgMode || sharing || orgAudience || draft.mode !== AUDIENCE_CHOICE.ORG) return;
    setDraft(isPublished ? seedDraft() : firstShareDraft());
    setDraftDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, orgMode, !!sharing, !!orgAudience]);

  const current = seedDraft();
  const draftValid = (d) => isAccessDraftValid(d, { orgSharing: !!sharing });
  const accessPayload = (d, notify) => buildAccessPayload(d, { orgMode, orgAudience: !!orgAudience, notify });

  // Saves `d`, first asking whether to email the individuals it adds over
  // `saved` (none added: saved without asking, nobody notified).
  const saveAccess = (d, saved, then) => {
    if (!sharingReady) return Promise.resolve(false);
    const added = addedIndividuals(d, saved, { orgSharing: !!sharing });
    if (added.userIds.length + added.emails.length > 0) {
      setNotifyChoice(null);
      setNotifyPrompt({ draft: d, added, then });
      return Promise.resolve(false);
    }
    return commitAccess(d, null);
  };
  const commitAccess = async (d, notify) => {
    const ok = await pub.publish(accessPayload(d, notify), { approvedDatasources: pub.pendingDatasources });
    if (ok) setView('summary');
    return ok;
  };
  // Notify lists exactly the individuals this save adds; Don't notify sends
  // no `notify` at all.
  const decideNotify = async (notify) => {
    if (!notifyPrompt || pub.busy) return;
    setNotifyChoice(notify);
    await commitAccess(notifyPrompt.draft, notify ? notifyPrompt.added : null);
    setNotifyPrompt(null);
  };
  const editDraft = (d) => {
    setDraft(d);
    setNotifyPrompt(null);
  };

  const doApplyAccess = async () => {
    // Never submit an access change before the real prior list has loaded —
    // that's exactly the silent-wipe path (ENG-931). Belt-and-suspenders with
    // the disabled "Update" button below.
    if (!pub.accessLoaded) return;
    if (!draftValid(draft) || !draftDiffers(draft, current)) return;
    await saveAccess(draft, current, 'apply');
  };
  // The choose panel shares in one press: the people it adds are emailed
  // when the box is ticked, with no question afterwards.
  const chosenAdded = addedIndividuals(draft, newAccessDraft(), { orgSharing: !!sharing });
  const chosenAddsPeople = chosenAdded.userIds.length + chosenAdded.emails.length > 0;
  const chooseReady = sharingReady && pub.accessLoaded && draftValid(draft);
  const doShareChosen = async () => {
    if (pub.busy || !chooseReady) return;
    // It already is Only me: nothing to save, the panel shows its link.
    if (draft.mode === AUDIENCE_CHOICE.PRIVATE) {
      setView('summary');
      return;
    }
    const notify = chosenAddsPeople && emailAdded ? chosenAdded : null;
    const ok = await pub.publish(accessPayload(draft, notify), { approvedDatasources: pub.pendingDatasources });
    // Set together, so the panel never turns back to the choices in between.
    if (ok) {
      setSharedAdded(notify || { userIds: [], emails: [] });
      setView('summary');
    }
  };
  // A first share is the same one press, with no question afterwards. Only
  // MindsHub mode can have MindsHub email the people it adds, so Desktop
  // offers no email.
  const offersEmail = orgMode && chosenAddsPeople;
  const doPublish = async () => {
    if (pub.busy || !sharingReady || !draftValid(draft)) return;
    const notify = offersEmail && emailAdded ? chosenAdded : null;
    const added = draft.mode === AUDIENCE_CHOICE.PRIVATE ? null : (notify || { userIds: [], emails: [] });
    firstShareRef.current = { added };
    const ok = await commitAccess(draft, notify);
    if (ok) setSharedAdded(added);
    else firstShareRef.current = null;
  };
  const copyAccess = () => shareSnapshot(pub, { teams: sharing?.teams?.teams || [] }).audience;

  const notifyConfirm = notifyPrompt && (
    <NotifyConfirm
      added={notifyPrompt.added}
      sharing={sharing}
      orgName={orgName}
      busy={pub.busy}
      choice={notifyChoice}
      onDecide={decideNotify}
    />
  );
  const doSavePassword = async () => {
    const value = pwd.value.trim();
    if (!value || value === (pub.accessPassword || '')) return;
    const ok = await pub.publish({ mode: 'password', password: value }, { approvedDatasources: pub.pendingDatasources });
    if (ok) { setView('summary'); setPwd({ value: '', reveal: false }); }
  };
  const doUnpublish = async () => {
    const result = await pub.unpublish();
    // Stays open when the page itself is still live, so the person reads why.
    if (result?.ok && !result.notice) close();
  };
  const doActivate = async (md5) => {
    if (pub.busy) return;
    setActivatingMd5(md5);
    try { await pub.activate(md5); } finally { setActivatingMd5(''); }
  };

  const triggerStyle = {
    cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1,
    fontFamily: FONT_BODY, fontWeight: 600, fontSize: 13, lineHeight: 1,
    display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 8,
    // One look whether or not it's published yet (ENG-4687).
    background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)',
    padding: '7px 8px 7px 10px',
  };

  const reportOpened = () => reportShareOpened(pub.artifact, {
    entry,
    // Unknown until the artifact's access has been read, whatever the card's
    // default mode says.
    isShared: shareState.kind === 'unknown' || (isPublished && !pub.accessLoaded)
      ? null
      : isSharedWithSomeone,
  });
  // An open from the header's "Choose who" reports once, as a click does.
  useEffect(() => {
    if (chooseOpened) reportOpened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chooseOpened]);
  // A panel opened by a request reports its open once, as a click does.
  useEffect(() => {
    if (!fromRequest || openedRequests.has(openRequest)) return;
    openedRequests.add(openRequest);
    reportOpened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {/* Outside-press dismiss. Clicks inside the artifact preview <iframe>
          never reach Base UI's parent-document listener, so without this
          layer almost anywhere the user clicks would leave the popover open.
          See OutsidePressLayer. */}
      {open && (
        <OutsidePressLayer
          data-testid="publish-menu-outside-dismiss"
          onPress={close}
          zIndex={89}
        />
      )}
      <Popover.Root
        open={open}
        onOpenChange={(v, details) => {
          if (disabled) return;
          // Escape while asking about notifying goes back to editing.
          if (!v && notifyPrompt && details?.reason === 'escape-key') {
            if (!pub.busy) setNotifyPrompt(null);
            return;
          }
          if (!v) {
            close();
            return;
          }
          if (!open) reportOpened();
          setOpen(true);
        }}
      >
        {/* Who can open it, on hover, once it's shared (not over the open
            panel, and not when the reason it's disabled is the hint). Inside
            the trigger's render, so the popover keeps its anchor. */}
        <Popover.Trigger
          disabled={disabled}
          title={disabled ? (disabledReason || undefined) : undefined}
          style={triggerStyle}
          data-share-state={shareState.kind}
          render={(props) => (
            <Tooltip content={isSharedWithSomeone && !open && !disabled ? shareState.hint : null}>
              <button type="button" {...props} />
            </Tooltip>
          )}
        >
          {/* "Shared" is a claim about other people having access. An
              owner-only artifact is published — on Cloud everything is, from
              birth — but nobody else can open it, so the button that offers to
              change that still reads "Share". */}
          {isSharedWithSomeone
            ? (
              <>
                <span aria-hidden="true" className="inline-flex text-ink-3">{shareStateIcon(shareState.kind, 14)}</span>
                {t('publish.shared')}
                <span aria-hidden="true" className="inline-flex text-ink-3">{Ico.chevDown(14)}</span>
              </>
            )
            : t('publish.share')}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="end" sideOffset={8} style={{ zIndex: 90 }}>
            <Popover.Popup style={{
              width: 'min(380px, 92vw)',
              // No border — floats on --sh-popup alone (ENG-790), same
              // treatment as ui/Menu.jsx's dropdown popups.
              background: 'var(--surface)', borderRadius: 14,
              boxShadow: 'var(--sh-popup)', overflow: 'hidden',
              fontFamily: FONT_BODY, outline: 'none',
              // Never taller than the space Base UI measures beside the
              // trigger: the body scrolls, the header and footer stay put.
              // 80vh covers the frames before the Positioner first measures.
              maxHeight: 'var(--available-height, 80vh)',
              display: 'flex', flexDirection: 'column',
            }}>
              {/* NOT PUBLISHED: every choice open, nothing picked, Only me
                  last; the footer shares it. */}
              {!isPublished && (
                <>
                  <PanelHeader title={t('publish.share')} />
                  <div className={`py-3 px-4 ${SCROLL_BODY}`} data-testid="publish-menu-body">
                    <SectionLabel>{t('publish.whoShouldSee')}</SectionLabel>
                    {sharingSettingsStatus || (
                      <>
                        {permissionsNotice}
                        <AccessChooser listed value={draft} onChange={editDraft} onSubmit={doPublish} sharing={chooserSharing} ariaLabel={t('publish.whoShouldSee')} website={offerWebsite} menuBoundaryRef={footerRef} />
                      </>
                    )}
                  </div>
                  <DatasourceApprovalNotice pending={pub.pendingDatasources} className={ALERT_ROW} />
                  <NoticeRow message={pub.notice} />
                  <ErrorRow message={pub.error} />
                  <div ref={footerRef} className="flex items-center justify-between gap-3 py-3 px-4 border-t border-b-0 border-x-0 border-solid border-line">
                    {offersEmail ? (
                      <EmailAddedCheckbox
                        added={chosenAdded}
                        sharing={sharing}
                        orgName={orgName}
                        checked={emailAdded}
                        onCheckedChange={setEmailAdded}
                        disabled={pub.busy}
                      />
                    ) : <span />}
                    <FooterButton primary onClick={doPublish}
                      disabled={pub.busy || !sharingReady || !draftValid(draft)}
                      busy={pub.phase === 'publishing'} busyLabel={t('publish.sharingBusy')}>
                      {t('publish.share')}
                    </FooterButton>
                  </div>
                </>
              )}
  
              {/* WEB, ONLY ME: the same choices as a first share, Only me
                  last. Picking Only me shows the link it already has. */}
              {isPublished && view === 'choose' && (
                <>
                  <PanelHeader title={t('publish.share')} />
                  <div className={`py-3 px-4 ${SCROLL_BODY}`} data-testid="publish-menu-body">
                    <SectionLabel>{t('publish.whoShouldSee')}</SectionLabel>
                    {sharingSettingsStatus || accessLoadStatus || (
                      <>
                        {permissionsNotice}
                        <AccessChooser
                          listed
                          value={draft}
                          onChange={(d) => { editDraft(d); setDraftDirty(true); }}
                          onSubmit={doShareChosen}
                          sharing={chooserSharing}
                          ariaLabel={t('publish.whoShouldSee')}
                          website={offerWebsite}
                          menuBoundaryRef={footerRef}
                        />
                      </>
                    )}
                  </div>
                  <ErrorRow message={pub.error} />
                  <div ref={footerRef} className="flex items-center justify-between gap-3 py-3 px-4 border-t border-b-0 border-x-0 border-solid border-line">
                    {chosenAddsPeople ? (
                      <EmailAddedCheckbox
                        added={chosenAdded}
                        sharing={sharing}
                        orgName={orgName}
                        checked={emailAdded}
                        onCheckedChange={setEmailAdded}
                        disabled={pub.busy}
                      />
                    ) : <span />}
                    <FooterButton primary onClick={doShareChosen}
                      disabled={pub.busy || !chooseReady}
                      busy={pub.phase === 'publishing'} busyLabel={t('publish.sharingBusy')}>
                      {pub.error ? t('publish.tryAgain') : t('publish.share')}
                    </FooterButton>
                  </div>
                </>
              )}

              {/* PUBLISHED */}
              {isPublished && view !== 'choose' && (
                <>
                  {/* The same claim as the trigger: an owner-only artifact
                      is published but not shared. */}
                  <PanelHeader title={isSharedWithSomeone ? t('publish.shared') : t('publish.share')} />
  
                  <div className={SCROLL_BODY} data-testid="publish-menu-body">
                    {/* On Web the link waits until who can open it is known,
                        so an Only me artifact never leads with it. */}
                    {(!orgMode || pub.accessLoaded) && (
                      <div className="py-3 px-4 border-b border-t-0 border-x-0 border-solid border-line">
                        <SectionLabel>{isWebsite ? t('publish.websiteAddress') : t('publish.websiteUrl')}</SectionLabel>
                        <UrlField
                          url={pub.publishedUrl}
                          onCopied={() => reportLinkCopied(pub.artifact, { entry, access: copyAccess(), copiedFrom: 'panel' })}
                        />
                      </div>
                    )}

                    <div className="py-3 px-4">
                      {view === 'summary' && (
                        <>
                          {/* The card is a dropdown: picking another access
                              opens the change, with Update to save it. The
                              people on a list are edited from Edit list. */}
                          <SectionLabel action={current.mode === AUDIENCE_CHOICE.SPECIFIC && sharingReady && pub.accessLoaded && (
                            <LinkButton onClick={() => { setDraft(seedDraft()); setDraftDirty(false); setView('access'); }}>{t('publish.editList')}</LinkButton>
                          )}>
                            {whoCanAccess}
                          </SectionLabel>
                          {accessLoadStatus || sharingSettingsStatus || (<>
                            {permissionsNotice}
                            <AccessSummaryCard
                              pub={pub}
                              sharing={sharing}
                              orgAudience={orgAudience}
                              orgName={orgName}
                              // Not before the real list is in: a pick drafts
                              // over it, and would not be re-seeded (ENG-931).
                              picker={current.mode && pub.accessLoaded ? (desc) => (
                                <AccessChooser
                                  showEditor={false}
                                  chosenDesc={desc}
                                  ariaLabel={whoCanAccess}
                                  value={current}
                                  sharing={chooserSharing}
                                  website={offerWebsite}
                                  onChange={(d) => {
                                    if (d.mode === current.mode) return;
                                    editDraft(d);
                                    setDraftDirty(true);
                                    setView('access');
                                  }}
                                />
                              ) : null}
                            />
                          </>)}
                          {pub.accessMode === 'password' && (
                            <div className="mt-2 flex justify-end">
                              <LinkButton onClick={() => { setPwd({ value: '', reveal: false }); setView('password'); }}>{t('publish.changePassword')}</LinkButton>
                            </div>
                          )}
                          {!followsEdits && !orgMode && pub.versions.length > 1 && (
                            <div className="mt-3">
                              <LinkButton onClick={() => setView('versions')}>{t('publish.versionHistoryCount', { count: pub.versions.length })}</LinkButton>
                            </div>
                          )}
                        </>
                      )}
  
                      {view === 'access' && (
                        <>
                          <SectionLabel action={<LinkButton onClick={() => {
                            setDraft(seedDraft());
                            // On Web an Only me summary is there because the
                            // owner picked Only me: keep it rather than turn
                            // back to the choices.
                            setDraftDirty(panel === SHARE_PANEL.CHOOSE);
                            setNotifyPrompt(null);
                            setView('summary');
                          }}>{t('publish.dismiss')}</LinkButton>}>
                            {whoCanAccess}
                          </SectionLabel>
                          {sharingSettingsStatus || accessLoadStatus || (
                            <>
                              {permissionsNotice}
                              <AccessChooser value={draft} onChange={(d) => { editDraft(d); setDraftDirty(true); }} onSubmit={doApplyAccess} sharing={chooserSharing} ariaLabel={whoCanAccess} website={offerWebsite} />
                              {draft.mode === AUDIENCE_CHOICE.WEBSITE && analytics.data?.require_email === true && (
                                <Alert variant="info" className="mt-2">{t('publish.websiteEmailGateNotice')}</Alert>
                              )}
                            </>
                          )}
                        </>
                      )}
  
                      {view === 'password' && (
                        <>
                          <SectionLabel action={<LinkButton onClick={() => setView('summary')}>{t('publish.dismiss')}</LinkButton>}>
                            {t('publish.changePassword')}
                          </SectionLabel>
                          <div className="flex items-center gap-[6px] bg-surface-2 border border-solid border-line rounded-card-row pt-0 pr-2 pb-0 pl-[10px]">
                            <input
                              type={pwd.reveal ? 'text' : 'password'} value={pwd.value}
                              onChange={(e) => setPwd((p) => ({ ...p, value: e.target.value }))}
                              onKeyDown={(e) => { if (e.key === 'Enter') doSavePassword(); }}
                              autoFocus placeholder={t('publish.newPassword')}
                              className="flex-1 min-w-0 bg-transparent border-0 [outline:none] text-ink font-[family-name:var(--font-mono)] text-[13px] py-[9px] px-0"
                            />
                            <Tooltip content={pwd.reveal ? t('publish.hide') : t('publish.show')}>
                              <button type="button" onClick={() => setPwd((p) => ({ ...p, reveal: !p.reveal }))}
                                aria-label={pwd.reveal ? t('publish.hidePassword') : t('publish.showPassword')}
                                className="bg-transparent border-0 cursor-pointer text-ink-4 inline-flex p-1">
                                {pwd.reveal ? Ico.eyeOff(16) : Ico.eye(16)}
                              </button>
                            </Tooltip>
                          </div>
                        </>
                      )}
  
                      {view === 'versions' && (
                        <>
                          <SectionLabel action={<LinkButton onClick={() => setView('summary')}>{t('publish.dismiss')}</LinkButton>}>
                            {t('publish.versionHistory')}
                          </SectionLabel>
                          <VersionList
                            versions={pub.versions}
                            activatingMd5={activatingMd5}
                            busy={pub.busy}
                            onActivate={doActivate}
                          />
                          <p className="mt-[10px] mx-[2px] mb-0 font-body text-xs text-ink-3 leading-[1.4]">
                            {t('publish.versionsNote')}
                          </p>
                        </>
                      )}
                    </div>

                    {/* Whatever access is picked or being changed: analytics
                        is its own setting, saved as it flips
                        (offersViewerAnalytics says where it is not offered). */}
                    {pub.artifact && view !== 'versions'
                      && offersViewerAnalytics(view === 'access' ? draft.mode : current.mode) && (
                      <div className="py-3 px-4 border-t border-b-0 border-x-0 border-solid border-line">
                        <SectionLabel>{t('analytics.title')}</SectionLabel>
                        <ViewerAnalyticsSettings controller={analytics} />
                      </div>
                    )}
                  </div>
  
                  {sharedAdded && view === 'summary' && (
                    <SharedResult
                      added={sharedAdded}
                      sharing={sharing}
                      orgName={orgName}
                      emailed={pub.lastNotified ?? null}
                    />
                  )}
                  <DatasourceApprovalNotice pending={pub.pendingDatasources} className={ALERT_ROW} />
                  <NoticeRow message={pub.notice || (pub.linkOwnerRecorded === false ? unrecordedLinkWarning() : '')} />
                  <ErrorRow message={pub.error} />
  
                  <div className="flex items-center justify-between gap-2 py-3 px-4 border-t border-b-0 border-x-0 border-solid border-line">
                    {notifyConfirm || (<>
                    {!orgMode ? (
                      <FooterButton onClick={doUnpublish} disabled={pub.busy}
                        busy={pub.phase === 'unpublishing'} busyLabel={t('liveAppShare.stopping')}>
                        {t('publish.stopSharing')}
                      </FooterButton>
                    ) : (
                      // `DELETE /publish` is local-only, and there is nothing to
                      // stop on Cloud: an artifact is autopublished from birth.
                      // Narrowing the audience back to "Only me" is what
                      // unsharing means there, and the access view already does
                      // it — so an empty spacer keeps the footer's layout.
                      <span />
                    )}
  
                    {view === 'password' ? (
                      <FooterButton primary onClick={doSavePassword}
                        disabled={pub.busy || !pwd.value.trim() || pwd.value.trim() === (pub.accessPassword || '')}
                        busy={pub.phase === 'publishing'} busyLabel={t('publish.saving')}>
                        {t('revisionBar.save')}
                      </FooterButton>
                    ) : view === 'access' ? (
                      !pub.accessLoaded || !sharingReady ? (
                        // Real prior list not fetched yet — block "Update" so an
                        // empty/stale draft can't overwrite the server's list (ENG-931).
                        // Nor before what sharing allows is known (above).
                        <FooterButton primary disabled title={pub.accessLoaded || accessStatus === LOAD_STATUS.ERROR ? undefined : t('publish.loadingAccess')}>
                          {t('publish.update')}
                        </FooterButton>
                      ) : (draftDiffers(draft, current) || (pub.modified && !followsEdits)) ? (
                        <FooterButton primary onClick={doApplyAccess}
                          disabled={pub.busy || !draftValid(draft)}
                          busy={pub.phase === 'publishing'} busyLabel={t('status.updating')}>
                          {t('publish.update')}
                        </FooterButton>
                      ) : (
                        <UpToDateTag />
                      )
                    ) : followsEdits ? (
                      <UpToDateTag label={t('publish.updatesAsYouEdit')} />
                    ) : pub.modified ? (
                      <FooterButton primary onClick={() => pub.update({ approvedDatasources: pub.pendingDatasources })} disabled={pub.busy}
                        busy={pub.phase === 'updating'} busyLabel={t('status.updating')}>
                        {t('publish.update')}
                      </FooterButton>
                    ) : (
                      <UpToDateTag state={analyticsSave} />
                    )}
                    </>)}
                  </div>
                </>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

export default PublishMenu;
