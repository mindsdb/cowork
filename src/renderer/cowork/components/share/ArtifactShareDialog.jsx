// An artifact's (or a doc's) Share dialog, for its owner: the Share dialog
// over the artifact's publish controller (usePublish), which saves each
// change through the same `publish(access)` as before: MindsHub mode's
// access route, or Desktop's `/publish`.
//
// General access is Restricted, Anyone at ‹org› (sharing in MindsHub mode,
// or Desktop's organization audience), or Anyone with the link, which only
// ever views. Its settings hold a password for the link, a public website
// (MindsHub mode, where offered), viewer analytics and, on Desktop, the
// published versions. Desktop's footer stops sharing and publishes changes.
//
// The Share dialog's reads wait as before (useArtifactShareState): what
// sharing allows, then who the artifact reaches; until both answer, the
// dialog shows them loading (or Retry) and saves nothing.

import { useEffect, useState } from 'react';
import { Alert, Button, Input, Spinner } from '../ui';
import { Switch } from '../ui/Switch';
import { RetryAlert } from '../LoadStatus';
import { UpToDateTag, useSaveStatus } from '../UpToDateTag';
import { ShareDialog } from './ShareDialog';
import { CopyLinkButton } from './CopyLinkButton';
import { ArtifactVersions } from './ArtifactVersions';
import { NotifyResult } from './NotifyConfirm';
import { restrictedLockReason } from './shareLabels';
import { DatasourceApprovalNotice } from '../artifact/publish/DatasourceApprovalNotice';
import { ViewerAnalyticsSettings } from '../artifact/publish/ViewerAnalyticsSettings';
import { useArtifactShareState } from '../artifact/publish/useArtifactShareState';
import { unrecordedLinkWarning } from '../artifact/publish/linkLeftLive';
import { useArtifactStats } from '../artifact/stats/useArtifactStats';
import { isBackendArtifact } from '../../lib/artifactKinds';
import { reportLinkCopied, shareSnapshot } from '../../lib/artifactShareAnalytics';
import {
  AUDIENCE_CHOICE,
  SHARED_KIND,
  hasViewerAnalytics,
  mindsHubUnreachablePermissions,
  offersViewerAnalytics,
  orgShareLockReason,
} from '../../lib/orgSharing';
import { LOAD_STATUS, SHARE_ROLE } from '../../lib/sharingContract';
import { GENERAL_ACCESS, artifactAccessPayload, shareStateFromArtifact } from '../../lib/shareState';
import { useArtifactWebsites } from '../../../lib/artifactWebsites';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);

/* The password field takes the focus as it opens. */
const focusOnMount = (el) => { el?.focus(); };

/* One setting in the dialog's settings view. */
function SettingRow({ label, hint, checked, disabled, onChange, children }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-body text-sm text-ink">{label}</span>
        <Switch size="sm" aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      </div>
      {hint && <span className="font-body text-xs leading-snug text-ink-3">{hint}</span>}
      {children}
    </div>
  );
}

function SettingsSection({ title, children }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-t-0 border-x-0 border-solid border-line pb-3 last:border-b-0 last:pb-0">
      <h3 className="m-0 font-body text-sm font-semibold text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

/* The settings view: the link's password, a public website, viewer
   analytics and the published versions. Each saves as it changes, like the
   rest of the dialog, except a password, which saves once typed. */
/* Which advanced settings apply right now. Only these are shown: a password
   is a link's alone (and a website has none), so it appears only while
   general access is Anyone with the link. None at all, and the dialog offers
   no Advanced settings. */
function artifactSettingsShown({ pub, value, offerWebsite, followsEdits }) {
  const link = value?.general === GENERAL_ACCESS.LINK;
  const mode = pub.accessMode === 'restricted' && pub.ownerOnly ? AUDIENCE_CHOICE.PRIVATE : pub.accessMode;
  const shown = {
    password: link && !value.website,
    website: !!(offerWebsite || value?.website),
    analytics: !!(pub.artifact && pub.publishedUrl && offersViewerAnalytics(mode)),
    versions: !followsEdits && !pub.orgMode && pub.versions.length > 1,
  };
  return { ...shown, any: Object.values(shown).some(Boolean) };
}

function ArtifactShareSettings({ pub, value, save, shown, analytics }) {
  const { t } = useTranslation('artifacts');
  const hasPassword = shown.password && !!value.password;
  const [typing, setTyping] = useState(null);
  const passwordOpen = typing !== null || hasPassword;
  const savePassword = async () => {
    const password = (typing ?? '').trim();
    if (!password || password === value.password) return;
    if (await save({ ...value, password, website: false })) setTyping(null);
  };
  return (
    <div className="flex flex-col gap-4" data-testid="share-settings">
      {(shown.password || shown.website) && (
        <SettingsSection title={t('shareDialog.linkSettings')}>
          {shown.password && (
            <SettingRow
              label={t('shareDialog.requirePassword')}
              checked={passwordOpen}
              disabled={pub.busy}
              onChange={(on) => {
                if (on) { setTyping(''); return; }
                setTyping(null);
                if (hasPassword) void save({ ...value, password: '' });
              }}
            >
              {passwordOpen && (
                <div className="mt-2 flex items-center gap-2">
                  <Input
                    type="password"
                    value={typing ?? ''}
                    onChange={setTyping}
                    onKeyDown={(e) => { if (e.key === 'Enter') void savePassword(); }}
                    placeholder={hasPassword ? t('publish.newPassword') : t('publish.addPassword')}
                    aria-label={hasPassword ? t('publish.newPassword') : t('publish.addPassword')}
                    ref={focusOnMount}
                    className="min-w-0 flex-1"
                  />
                  <Button variant="primary" onClick={savePassword} disabled={pub.busy || !(typing ?? '').trim()}>
                    {pub.busy && <Spinner style={{ color: 'currentColor' }} />}
                    {t('revisionBar.save')}
                  </Button>
                </div>
              )}
            </SettingRow>
          )}
          {shown.website && (
            <SettingRow
              label={t('shareDialog.publishAsWebsite')}
              hint={t('publish.access.websiteDesc')}
              checked={!!value.website}
              disabled={pub.busy}
              onChange={(on) => void save({ ...value, general: GENERAL_ACCESS.LINK, website: on, password: '' })}
            />
          )}
          {value.website && analytics.data?.require_email === true && (
            <Alert variant="info">{t('publish.websiteEmailGateNotice')}</Alert>
          )}
        </SettingsSection>
      )}
      {pub.error && <Alert variant="danger">{pub.error}</Alert>}
      {shown.analytics && (
        <SettingsSection title={t('analytics.title')}>
          <ViewerAnalyticsSettings controller={analytics} />
        </SettingsSection>
      )}
      {shown.versions && (
        <SettingsSection title={t('publish.versionHistory')}>
          <ArtifactVersions pub={pub} />
        </SettingsSection>
      )}
    </div>
  );
}

/**
 * @param {{
 *   pub: ReturnType<typeof import('../artifact/publish/usePublish').usePublish>,
 *   title: string,
 *   followsEdits?: boolean,
 *   onClose: () => void,
 * }} props
 *
 * `followsEdits`: the server republishes the shared copy after every save (a
 * doc), so there is nothing to publish by hand and no versions to pick from.
 */
export function ArtifactShareDialog({ pub, title, followsEdits = false, headerAction = null, onClose }) {
  const { t } = useTranslation('artifacts');
  const {
    orgMode, sharing, orgAudience, orgName, sharingStatus, sharingReady, accessStatus, permissionsUnreachable,
  } = useArtifactShareState(pub);
  const teams = sharing?.teams?.teams || NONE;
  const isPublished = !!pub.publishedUrl;

  let status = LOAD_STATUS.READY;
  if (!sharingReady) status = sharingStatus === LOAD_STATUS.ERROR ? LOAD_STATUS.ERROR : LOAD_STATUS.LOADING;
  else if (accessStatus !== LOAD_STATUS.READY) status = accessStatus;
  const value = status === LOAD_STATUS.READY ? shareStateFromArtifact(pub, { orgMode, teams }) : null;

  // Roles in MindsHub mode, with sharing on: Desktop shares by email alone.
  const rolesOn = orgMode && !!sharing;
  // Desktop keeps the organization an artifact already reaches.
  const orgOffered = !!sharing || !!orgAudience;
  const keepsOrg = !!orgAudience || value?.general === GENERAL_ACCESS.ORG;
  const artifactWebsites = useArtifactWebsites();
  const offerWebsite = orgMode && artifactWebsites && !!pub.artifact && !isBackendArtifact(pub.artifact);

  const analytics = useArtifactStats(pub.artifact, {
    enabled: isPublished && !!pub.artifact && hasViewerAnalytics(pub.accessMode),
  });
  const analyticsSave = useSaveStatus(!!analytics.trackingBusy, !!analytics.error);
  const settingsShown = value ? artifactSettingsShown({ pub, value, offerWebsite, followsEdits }) : null;

  // The versions to roll back to, read once the dialog opens (Desktop).
  const loadVersions = pub.loadVersions;
  useEffect(() => {
    if (!followsEdits && isPublished) void loadVersions();
  }, [followsEdits, isPublished, loadVersions]);

  // Whom the last save asked to email, for the warning when it didn't go out.
  const [lastNotify, setLastNotify] = useState(null);
  const save = (next, { notify = null } = {}) => {
    setLastNotify(notify);
    return pub.publish(
      artifactAccessPayload(next, { orgMode, orgAudience: keepsOrg, rolesOn, notify }),
      { approvedDatasources: pub.pendingDatasources },
    );
  };

  const entry = pub.entry || 'viewer';
  // On Web the link waits until who can open it is known.
  const copyLink = isPublished && (!orgMode || pub.accessLoaded) && (
    <CopyLinkButton
      url={pub.publishedUrl}
      joined={!!settingsShown?.any}
      onCopied={() => reportLinkCopied(pub.artifact, {
        entry, access: shareSnapshot(pub, { teams }).audience, copiedFrom: 'panel',
      })}
    />
  );

  const unpublish = async () => {
    const result = await pub.unpublish();
    // Stays open when the page itself is still live, so the person reads why.
    if (result?.ok && !result.notice) onClose();
  };
  // `DELETE /publish` is Desktop's: in MindsHub mode an artifact is published
  // from birth, and Restricted with nobody is unsharing.
  const footerStart = isPublished && !orgMode && (
    <Button onClick={unpublish} disabled={pub.busy}>
      {pub.phase === 'unpublishing' && <Spinner style={{ color: 'currentColor' }} />}
      {pub.phase === 'unpublishing' ? t('liveAppShare.stopping') : t('publish.stopSharing')}
    </Button>
  );
  // Beside Done, which is the footer's one primary button.
  const footer = isPublished && (
    followsEdits ? (
      <UpToDateTag label={t('publish.updatesAsYouEdit')} />
    ) : pub.modified ? (
      <Button onClick={() => pub.update({ approvedDatasources: pub.pendingDatasources })} disabled={pub.busy}>
        {pub.phase === 'updating' && <Spinner style={{ color: 'currentColor' }} />}
        {pub.phase === 'updating' ? t('status.updating') : t('publish.update')}
      </Button>
    ) : (
      <UpToDateTag state={analyticsSave} />
    )
  );


  const notices = (
    <>
      {permissionsUnreachable && (
        <RetryAlert variant="warning" message={mindsHubUnreachablePermissions()} onRetry={sharing.retry} />
      )}
      <DatasourceApprovalNotice pending={pub.pendingDatasources} />
      {rolesOn && Object.values(value?.roles || {}).includes(SHARE_ROLE.EDITOR) && (
        <Alert variant="info">{t('shareDialog.editorsNote')}</Alert>
      )}
      {(pub.notice || pub.linkOwnerRecorded === false) && (
        <Alert variant="warning">{pub.notice || unrecordedLinkWarning()}</Alert>
      )}
      {lastNotify && (
        <NotifyResult
          added={lastNotify}
          emailed={pub.lastNotified ?? null}
          teamsState={sharing?.teams || null}
          orgName={orgName}
          emailsOnly={!sharing}
        />
      )}
    </>
  );

  return (
    <ShareDialog
      onClose={onClose}
      title={title}
      kind={SHARED_KIND.ARTIFACT}
      status={status}
      loadWhat={sharingReady ? t('publish.load.currentAccess') : t('publish.load.sharingSettings')}
      onRetry={sharingReady ? pub.refresh : pub.orgSharing.retry}
      value={value}
      onSave={save}
      error={pub.error}
      notifyOffered
      notices={notices}
      headerAction={headerAction}
      copyLink={copyLink}
      footerStart={footerStart}
      footer={footer}
      settings={settingsShown?.any && (
        <ArtifactShareSettings pub={pub} value={value} save={save} shown={settingsShown} analytics={analytics} />
      )}
      fields={{
        rolesOn,
        editorOffered: !!pub.editorOffered,
        owner: { you: true },
        orgName,
        teamsState: sharing?.teams || null,
        emailsOnly: !sharing,
        allowExternal: true,
        generalOptions: [
          GENERAL_ACCESS.RESTRICTED,
          ...(orgOffered ? [GENERAL_ACCESS.ORG] : []),
          GENERAL_ACCESS.LINK,
        ],
        orgLockReason: sharing ? orgShareLockReason(sharing.capabilities, SHARED_KIND.ARTIFACT) : null,
        restrictedLockReason: restrictedLockReason(),
      }}
    />
  );
}

export default ArtifactShareDialog;
