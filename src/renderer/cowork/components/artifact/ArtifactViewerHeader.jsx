import { ChevronLeft, Ellipsis, Monitor, Smartphone, Scaling } from 'lucide-react';
import { useState } from 'react';
import Ico from '../Icons';
import { ReportContentButton } from '../chat/ReportContentButton';
import { artifactIdentity } from '../../lib/artifactIdentity';
import { Badge, Button, Menu, Tooltip } from '../ui';
import { MoreActionsMenu } from './MoreActionsMenu';
import { host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { canDownloadArtifact, canShowInBrowserTab } from '../../lib/artifactKinds';
import { artifactExportFormats } from '../../lib/artifactExport';
import { ArtifactShareButton, SharedArtifactButton } from '../share/ArtifactShareButton';
import { ArtifactAddressPill } from './ArtifactAddressPill';
import { ArtifactAuthorshipBadge } from '../artifacts/ArtifactAuthorshipBadge';
import { IconButton } from './ArtifactViewerIconButton';
import { maximizeKeyShortcuts } from './useViewerLayout';
import { PreviewErrorsButton } from './PreviewErrorsButton';
import { ArtifactExportMenu } from './export/ArtifactExportMenu';
import { reportCopyWarningAnswered, reportDownloaded, reportLinkCopied, shareSnapshot } from '../../lib/artifactShareAnalytics';
import { copyNeedsWarning } from './publish/sharePanel';
import { COPY_WARNING_CHOICE } from './publish/OwnerOnlyCopyWarning';
import { DeckExportMenu } from './export/DeckExportMenu';
import { useTranslation } from '../../../lib/i18n';
import EditableHeaderTitle from '../EditableHeaderTitle';

export function ArtifactViewerHeader({
  title,
  authorship = null,
  mobile = null,
  workspace,
  review,
  publication,
  actions,
  // `{ errors, dismissed, dismiss }` from usePreviewDiagnostics.
  diagnostics,
  // The address pill: `{ kind, url, fallback }`.
  address = null,
  // How much room the artifact gets (useViewerLayout): `{ maximized,
  // onToggle(name) }`. Absent on surfaces without it.
  layout = null,
  // The chat column's controls instead of `layout`: `{ expanded, onToggleExpand }`.
  columnControls = null,
  // data-corner computed by the pane; undefined keeps the `layout` rule
  // below, '' means none.
  corner = undefined,
  titleId = 'artifact-viewer-title',
  onClose,
  onRename = null,
}) {
  const { t } = useTranslation('artifacts');
  const orgMode = useOrgMode();
  // Comments is a layer toggle on the revision line now (ENG-4227); `review`
  // stays in the props for callers that pass it.
  void review;
  const {
    canManage,
    publishable,
    controller: pub,
    hasActionPath,
    isPublished,
    disabledReason,
    shareRequest = null,
    onShareRequestClosed,
    onReviewUnshared = null,
  } = publication;
  // A caller with no address to give still gets the pill, named by the
  // title, so ↗ keeps its place.
  const shownAddress = address || { kind: isPublished ? 'published' : 'draft', url: '', fallback: title };
  // "Choose who" at the copy warning opens the Share dialog.
  const [chooseSignal, setChooseSignal] = useState(0);
  const owns = !!canManage && !!publishable && !!pub;
  // Only the published page's own address warns: a live app or a draft link is another address.
  const warnBeforeCopy = owns && shownAddress.kind === 'published' && copyNeedsWarning(pub);
  const shareEntry = pub?.entry || 'viewer';
  const {
    canOpenInBrowserTab,
    canOpenLocalFile,
    isBackendArtifact,
    isLiveApp,
    opensDraftLinkInTab,
    backendPort,
    artifact,
    deleteBusy,
    onReload,
    onOpenInBrowserTab,
    onOpenFolder,
    onOpenOS,
    onDownload,
    onDownloadPageOnly,
    onTrash,
    deckExport,
  } = actions;
  /* A file to save needs a serve or draft URL. A full-stack app's primary file
     is its static shell, not the app, so it offers none. */
  const canDownload = canDownloadArtifact(artifact);
  /* The tab-only rule is a web rule: on desktop an unpublished file opens in
     its default app instead, as it always has. Org mode serves no file a tab
     can load without the bearer, so there a tab opens only the shared page,
     as Live Artifacts' arrow does. A published artifact opens its shared
     page, which a tab always shows. A live app opens at the address where it
     runs, which is a page in every mode, not a file a tab could save. With
     draft links on, an unshared draft the preview opens by a signed link
     opens one in the tab too, which needs no bearer. */
  const canOpenAsTab = isLiveApp || opensDraftLinkInTab || (orgMode
    ? isPublished
    : (!host.isWeb || isPublished || canShowInBrowserTab(artifact)));
  const exportFormats = artifactExportFormats(workspace, artifact);
  const openDisabled = !hasActionPath || (isBackendArtifact && !backendPort);
  /* A page with files beside it (ENG-5509): Download saves a .zip of them
     all, and this saves the page alone. Only where the server says so. */
  const pageOnlyItem = canDownload && onDownloadPageOnly ? {
    key: 'download-page-only',
    label: t('header.downloadPageOnly'),
    icon: Ico.download(14),
    onClick: onDownloadPageOnly,
  } : null;
  const openMenuItems = [
    ...(canDownload ? [{
      label: t('documentPreview.download'),
      icon: Ico.download(14),
      onClick: onDownload,
    }] : []),
    ...(pageOnlyItem ? [pageOnlyItem] : []),
    ...(canOpenLocalFile ? [{
      label: host.isMac() ? t('header.showInFinder') : t('header.showInFolder'),
      icon: Ico.openFolder(14),
      onClick: onOpenFolder,
    }] : []),
  ];

  /* Export (the server's `exportFormats`, which cowork-server's
     artifact_capabilities() leaves empty for a caller who can't edit, so a
     reviewer and an ownerless artifact get none; addressed by the draft URL,
     so no draft URL means no Export). A slide deck lists its own formats
     instead (`deckExports`), which need no draft URL and are offered in org
     mode too. */
  const exportMenu = deckExport?.formats.length > 0 ? (
    <DeckExportMenu
      key={artifact?.id || artifact?.draftUrl}
      formats={deckExport.formats}
      making={deckExport.making}
      chatBusy={deckExport.chatBusy}
      notice={deckExport.notice}
      onExport={deckExport.onExport}
    />
  ) : exportFormats.length > 0 && artifact?.draftUrl ? (
    <ArtifactExportMenu
      key={artifact.draftUrl}
      draftUrl={artifact.draftUrl}
      formats={exportFormats}
      onExported={(format) => reportDownloaded(artifact, { entry: 'viewer', kind: 'export', format })}
    />
  ) : null;


  /* The owner's Share button, or, for someone else's shared artifact
     (ENG-4455), the same "Shared" button opening the dialog read-only (org
     mode only, where artifacts have owners other than the viewer). Either
     carries Export into its dialog. */
  const shareButton = canManage && publishable ? (
    <ArtifactShareButton
      controller={pub}
      title={title}
      disabled={!orgMode && !hasActionPath}
      disabledReason={disabledReason}
      openRequest={shareRequest}
      onRequestClosed={onShareRequestClosed}
      chooseSignal={chooseSignal}
      headerAction={exportMenu}
    />
  ) : !canManage && authorship && orgMode && publishable && isPublished && artifact ? (
    <SharedArtifactButton artifact={artifact} title={title} yourRole={workspace?.capabilities?.role || null} headerAction={exportMenu} />
  ) : null;

  return (
    // Three columns, 1fr auto 1fr (artifactWorkspace.css): the address pill
    // in the true centre, the title and the actions on either side.
    <div
      className="artifact-viewer-topbar is-centered bg-surface"
      // Full screen on a Mac, the window's buttons are drawn over this
      // corner (artifactWorkspace.css), as over a full screen doc's header.
      data-corner={corner !== undefined
        ? (corner || undefined)
        : (layout?.maximized && host.isElectron && host.isMac() ? 'window' : undefined)}
      data-tools={mobile ? String(mobile.toolsOpen) : undefined}
      style={{
      flex: '0 0 auto',
      borderBottom: '1px solid var(--line)',
      background: 'var(--surface)',
    }}>
      {mobile && (
        <>
          <button className="artifact-phone-back" type="button" aria-label={t('header.close')} onClick={onClose}>
            <ChevronLeft size={20} />
          </button>
          <div className="artifact-phone-controls">
            {mobile.viewport && (
              <label>
                {mobile.viewport === 'phone' ? <Smartphone size={18} /> : mobile.viewport === 'fit' ? <Scaling size={18} /> : <Monitor size={18} />}
                <select aria-label={t('header.viewport')} value={mobile.viewport}
                  onChange={event => mobile.setViewport(event.target.value)}>
                  <option value="phone">{t('header.phone')}</option>
                  <option value="fit">{t('header.fitDesktop')}</option>
                  <option value="desktop">{t('header.desktop')}</option>
                </select>
              </label>
            )}
            <button type="button" aria-label={t('header.tools')} aria-expanded={mobile.toolsOpen} onClick={mobile.toggleTools}>
              <Ellipsis size={19} />
            </button>
          </div>
        </>
      )}
      {/* Left — artifact title. */}
      <div className="artifact-viewer-title-zone min-w-0 flex items-center justify-start">
        {onRename ? (
          <>
            {/* The dialog's name stays the artifact's name, not "Rename …". */}
            <span id={titleId} className="sr-only" aria-hidden="true">{title}</span>
            <EditableHeaderTitle
              title={title}
              onRename={onRename}
              renameLabel={t('header.renameArtifact', { title })}
              fieldLabel={t('header.artifactName')}
              maxLength={200}
              className="s-h3 artifact-viewer-title"
              editableClassName="artifact-viewer-title--editable"
              inputClassName="artifact-viewer-title-input"
            />
          </>
        ) : (
          <div
            id={titleId}
            className="s-h3 text-ink overflow-hidden text-ellipsis whitespace-nowrap min-w-0 pr-3"
            title={title}
          >{title}</div>
        )}
        {/* The owner's name, "Another member" or "Unknown owner" (ENG-2979,
            ENG-4455). Renders nothing for
            the viewer's own artifact. A direct flex child of this zone
            (Tooltip renders the badge as its own trigger), so `shrink-0`
            keeps it whole while the title truncates. */}
        <ArtifactAuthorshipBadge authorship={authorship} className="shrink-0" />
      </div>

      {/* Middle — the artifact's address, with copy and open-in-a-tab. ↗ is
          never a button that opens nothing, nor a tab that would save a file
          instead of showing it. */}
      <div className="artifact-viewer-mode-zone min-w-0 flex items-center justify-center gap-2">
        {shownAddress && (
          <ArtifactAddressPill
            kind={shownAddress.kind}
            url={shownAddress.url}
            fallback={shownAddress.fallback}
            canOpen={!!canOpenInBrowserTab && canOpenAsTab}
            onOpen={onOpenInBrowserTab}
            warnBeforeCopy={warnBeforeCopy}
            onWarningAnswered={(choice) => {
              reportCopyWarningAnswered(pub?.artifact || artifact, { entry: shareEntry, choice, copiedFrom: 'viewer_header' });
              if (choice === COPY_WARNING_CHOICE.CHOOSE_WHO) setChooseSignal((n) => n + 1);
            }}
            onCopied={owns && shownAddress.kind === 'published' ? () => reportLinkCopied(pub.artifact || artifact, {
              entry: shareEntry, access: shareSnapshot(pub).audience, copiedFrom: 'viewer_header',
            }) : undefined}
          />
        )}
      </div>

      {/* Right — preview errors, reporting, publishing, more actions, and close. Stats is
          a layer toggle on the revision line (ENG-4455). */}
      <div className="artifact-viewer-action-zone flex flex-nowrap items-center justify-end gap-1.5">
        {artifact?.projectId && artifactIdentity(artifact) && (
          <ReportContentButton key={`${artifact.projectId}:${artifactIdentity(artifact)}:${workspace?.currentRevision?.id ?? ''}:${artifact.mtime ?? ''}`}
            trigger={IconButton} artifactTarget={{ projectId: String(artifact.projectId), artifactId: artifactIdentity(artifact) }} />
        )}
        {diagnostics && <PreviewErrorsButton diagnostics={diagnostics} />}
        {/* Sharing is owner-side chrome on BOTH deployments now. It used to be
            desktop-only, on the grounds that org mode's window is a review
            surface and publishing "lives on the gallery card instead" — but the
            card filters publish out in org mode too, so that left Cloud with no
            way to share at all (ENG-2316). On Cloud this changes the audience of
            an already-autopublished artifact; the controller handles the
            transport difference. */}
        {/* The draft is ahead of the published page (a change kept as a
            draft, ENG-4409): the same warning the artifact card shows, until
            it is published. A button opening the review of those changes when
            the shared version is known (ENG-4595), on every deployment. */}
        {canManage && publishable && isPublished && pub?.modified && (
          onReviewUnshared ? (
            <Tooltip content={t('header.reviewUnsharedHint')}>
              <button type="button" className="artifact-unshared-button" onClick={onReviewUnshared}>
                <Badge variant="warning" size="sm" dot>{t('status.unsharedChanges')}</Badge>
              </button>
            </Tooltip>
          ) : (
            <Tooltip content={t('header.unsharedChangesHint')}>
              <Badge variant="warning" size="sm" dot>{t('status.unsharedChanges')}</Badge>
            </Tooltip>
          )
        )}
        {shareButton}
        {/* Download is a visible control on every web host, org mode included.
            Desktop opens the file in its default app instead, and keeps
            Download in the Open button's menu. */}
        {host.isWeb && canDownload && (
          <Tooltip content={t('documentPreview.download')}>
            <IconButton aria-label={t('documentPreview.download')} onClick={onDownload}>
              {Ico.download(16)}
            </IconButton>
          </Tooltip>
        )}
        {!host.isWeb && (
          <div className="inline-flex items-center">
            <Button
              size="sm"
              disabled={openDisabled}
              title={isBackendArtifact && !backendPort ? t('header.waitingForPort') : undefined}
              onClick={onOpenOS}
              style={openMenuItems.length > 0 ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : undefined}
            >
              {Ico.externalLink(14)} {t('documentPreview.open')}
            </Button>
            {openMenuItems.length > 0 && (
              <Menu
                ariaLabel={t('header.openOptions')}
                align="end"
                width={190}
                trigger={
                  <Button
                    size="sm"
                    icon
                    aria-label={t('header.moreWaysToOpen')}
                    style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeftWidth: 0 }}
                  >
                    {Ico.chevDown(14)}
                  </Button>
                }
                items={openMenuItems}
              />
            )}
          </div>
        )}
        {/* Export lives in the Share dialog's header (ENG-5283), so a copy
            to hand around goes past who it could be shared with first. With
            no Share button to carry it, it stays here. */}
        {!shareButton && exportMenu}
        {/* Download, Open and Show in folder left this menu when they became
            visible controls, so nothing appears twice. "Open in browser" and
            "Open shared link" left too: they opened the published or serve
            URL, and ArtifactViewer's onOpenInBrowserTab opens that same URL
            from the browser-tab arrow, which shows whenever either exists.
            The same menu in every mode: Reload reloads through whatever the
            preview loads from, and Delete is disabled for a non-owner. */}
        <MoreActionsMenu
          items={[{
            key: 'reload',
            label: t('header.reloadPreview'),
            icon: Ico.reload(14),
            disabled: !hasActionPath,
            onClick: onReload,
          },
          // Web shows Download as its own button, so the page alone is here;
          // desktop has it beside Download, in the Open button's menu.
          ...(host.isWeb && pageOnlyItem ? [pageOnlyItem] : [])]}
          canManage={canManage}
          deleteDisabled={deleteBusy || !hasActionPath}
          onDelete={onTrash}
        />
        {/* Maximize, then close. One group that never wraps apart, so close
            stays at the end of the line in every state. */}
        {!mobile && <div className="artifact-viewer-window-controls">
          {columnControls?.onToggleExpand && (
            <Tooltip content={columnControls.expanded ? t('header.showChat') : t('header.expandColumn')}>
              <IconButton
                aria-label={columnControls.expanded ? t('header.showChat') : t('header.expandColumn')}
                onClick={columnControls.onToggleExpand}
              >
                {columnControls.expanded ? Ico.minimize(16) : Ico.maximize(16)}
              </IconButton>
            </Tooltip>
          )}
          {layout && (
            <Tooltip content={layout.maximized ? t('layout.restore') : t('layout.maximize')}>
              <IconButton
                aria-label={layout.maximized ? t('layout.restore') : t('layout.maximize')}
                aria-keyshortcuts={maximizeKeyShortcuts()}
                onClick={() => layout.onToggle('maximized')}
              >
                {layout.maximized ? Ico.minimize(16) : Ico.maximize(16)}
              </IconButton>
            </Tooltip>
          )}
          <Tooltip content={t('header.close')}>
            <IconButton onClick={onClose} aria-label={t('header.close')}>{Ico.close(16)}</IconButton>
          </Tooltip>
        </div>}
      </div>
    </div>
  );
}

export default ArtifactViewerHeader;
