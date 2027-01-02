import { Suspense, lazy, useEffect, useState } from 'react';
import { ErrorBoundary } from '../../../ErrorBoundary';
import Ico from '../Icons';
import { Button, Spinner } from '../ui';
import { host } from '../../../platform/host';
import { MarkdownContent } from '../markdown/MarkdownContent';
import { ConfirmModal } from '../ConfirmModal';
import { CommentsPanel, CommentsToolbar } from './comments';
import { useDraftImageLoader } from './draftImages';
import { StatsPanel } from './stats/StatsPanel';
import { LiveEditPanel } from './workspace/LiveEditPanel';
import { TextSelectionComment } from './workspace/TextSelectionComment';
import { LiveAppPreview } from './LiveAppPreview';
import { liveAppPreviewOrigin } from '../../lib/liveAppPreview';
import { launchLiveAppLabel } from '../../lib/liveAppState';
import { DocumentPreview } from '../../preview/DocumentPreview';
import { VideoPreview } from './video/VideoPreview';
import { csvPreviewNotice } from './artifactPreviewUtils';
import { ViewerSidePanel } from './ViewerSidePanel';
import { useTranslation } from '../../../lib/i18n';
import { PublishedPreviewNotice, PublishedSessionEnded } from './PublishedPreviewNotice';
import { PUBLISHED_FRAME_ALLOW, PUBLISHED_FRAME_SANDBOX } from './htmlPreviewSource';

// The editor and comparison pull in parse5 for the HTML visual editor, which
// most sessions never open, so they load with the first artifact viewer.
const ArtifactComparison = lazy(() => import('./workspace/ArtifactComparison')
  .then((m) => ({ default: m.ArtifactComparison })));
const ArtifactSourceEditor = lazy(() => import('./workspace/ArtifactSourceEditor')
  .then((m) => ({ default: m.ArtifactSourceEditor })));

function ArtifactBoundary({ children, onClose }) {
  const { t } = useTranslation('artifacts');
  const fallback = (
    <div role="alert" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-surface p-4 text-center">
      {onClose ? t('body.comparisonFailed') : t('body.editorFailed')}
      <Button onClick={() => window.location.reload()}>{t('body.reloadApp')}</Button>
      {onClose && <Button onClick={onClose}>{t('comparison.close')}</Button>}
    </div>
  );
  return (
    <ErrorBoundary scope={onClose ? 'renderer.artifact.comparison' : 'renderer.artifact.editor'} fallback={fallback}>
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  );
}

const FONT_BODY = "'Inter', system-ui, sans-serif";
const FONT_DISPLAY = "var(--font-display, 'Inter', sans-serif)";
const FONT_MONO = "var(--font-mono)";

// Full-bleed "Preview" placeholder shown over the preview region until the
// iframe has actually painted (or while a text preview is fetching), so the
// user never sees a flash of empty grey.
export function PreviewPlaceholder() {
  const { t } = useTranslation('artifacts');
  return (
    <div aria-hidden="true" className="absolute inset-0 grid bg-surface-2 overflow-hidden" style={{ placeItems: 'center' }}>
      <span style={{
        fontFamily: FONT_DISPLAY, fontWeight: 600,
        fontSize: 'clamp(40px, 9vw, 84px)', color: 'var(--ink)', opacity: 0.06,
        transform: 'rotate(-12deg)', letterSpacing: '-0.02em',
        userSelect: 'none', whiteSpace: 'nowrap',
      }}>{t('body.previewWatermark')}</span>
      <div style={{
        position: 'absolute', bottom: 22,
        display: 'flex', alignItems: 'center', gap: 8,
        color: 'var(--ink-4)', fontFamily: FONT_BODY, fontSize: 12,
      }}>
        <Spinner /> {t('documentPreview.loading')}
      </div>
    </div>
  );
}

// Live apps keep their own origin while the pane hosts their trusted bootstrap.
function LiveAppPanel({ notice, state, reloadKey, onOpen, onLaunch }) {
  const origin = host.isWeb ? liveAppPreviewOrigin(state) : '';
  if (origin) return <LiveAppPreview key={`${state.launchId}:${reloadKey}`} origin={origin} launchId={state.launchId} reloadKey={reloadKey} onOpen={onOpen} />;
  if (!notice) return <PreviewPlaceholder />;
  const address = notice.address ? new URL(notice.address) : null;
  return (
    <div className="absolute inset-0 grid" style={{ placeItems: 'center', padding: 28 }}>
      <div style={{
        display: 'grid', justifyItems: 'center', gap: 12, maxWidth: 460,
        textAlign: 'center', fontFamily: FONT_BODY,
      }}>
        <div className="text-ink-2 text-13">{notice.text}</div>
        {address && (
          <Button onClick={onOpen} title={address.href}>
            {Ico.arrowUpRight(14)}
            {address.host}
          </Button>
        )}
        {notice.canLaunch && onLaunch && (
          <Button onClick={onLaunch}>
            {Ico.play(14)}
            {launchLiveAppLabel()}
          </Button>
        )}
      </div>
    </div>
  );
}

export function ArtifactViewerBody({
  workspace,
  // The viewer's Live edit layer (ENG-4227): `{ source, onExitSource,
  // editActions }`, the editor in the preview's place, its panel's close and
  // its Save / Discard. Without it the body follows `workspace.mode`.
  layers = null,
  // The side panel's element id, for the rail's tabs to point at.
  sidePanelId,
  preview,
  review,
  stats = null,
  agentReview,
  // The publish review's actions (ArtifactComparison `publishReview`).
  publishReview = null,
}) {
  const { t } = useTranslation('artifacts');
  const {
    draftUrl: draftPreviewUrl,
    contentVersion,
    document: documentPreview,
    // A video's player (ENG-6072), or null.
    video: videoPreview = null,
    revisionDocument,
    error: err,
    setError: setErr,
    isText,
    isImage,
    imageSrc,
    imageFailed,
    loading,
    text: textPreview,
    textContentRef,
    captureTextSelection,
    textExtension: textExt,
    artifact,
    csv: csvPreview,
    onDownload,
    onOpenOS,
    liveApp,
    url: previewUrl,
    doc: previewDoc = '',
    kind: previewKind,
    // The app's theme for a page that follows it (ArtifactViewer): a see-through frame in that color scheme.
    frameTheme = null,
    frameName,
    iframeRef,
    view: previewView = null,
    onEditorView = null,
    fitStyle = null,
    title,
    iframeReady,
    setIframeReady,
    onReload,
    // A published app's preview: why it has none, and whether its token is
    // past the viewer's deadline (only ever set for a published frame).
    publishedFailure = null,
    sessionEnded = false,
    reloadPhase = 'idle',
  } = preview;
  const {
    layer,
    open: commentsOpen,
    enabled: commentsEnabled,
    inboxOpen,
    onToggle: toggleComments,
    userDir: commentUserDir,
    reportId: commentReportId,
    controller: comments,
    onAddressWithAgent: addressCommentWithAgent,
    onCreate: createArtifactComment,
    textSelection,
    setTextSelection,
  } = review;
  const { busy: repairBusy, setBusy: setRepairBusy } = agentReview;
  // A viewer of a shared artifact reads its comments and leaves none
  // (ENG-5283). A missing key is an older server, which decides per write.
  const canComment = comments?.capabilities?.canComment !== false;
  const sourcePath = workspace.source?.path || '';
  const htmlSource = !!workspace.source && (
    workspace.source.contentType === 'html'
    || workspace.source.contentType === 'htm'
    || /\.html?$/i.test(sourcePath)
  );
  const editorKey = htmlSource ? `${workspace.source.artifactId || ''}:${sourcePath}` : '';
  const showEditor = (layers ? layers.source : workspace.mode === 'edit') && !!workspace.source && !workspace.source.binary;
  const [retainedEditorKey, setRetainedEditorKey] = useState('');
  // The one side panel (ViewerSidePanel) holds whichever of Live edit, the
  // comments inbox and Stats is open; the viewer keeps them exclusive.
  const inboxShown = !!(commentsOpen && inboxOpen && commentsEnabled && commentUserDir && commentReportId);
  const sideMode = showEditor ? 'source' : inboxShown ? 'comments' : stats?.open ? 'stats' : null;
  // The Live edit panel's slot, where the editor renders its controls.
  const [liveEditSlot, setLiveEditSlot] = useState(null);
  // Rejecting restores the pre-agent content over head. Once the artifact has
  // moved on, that also discards the work written since, so the server refuses
  // until the user has been told exactly that and said yes.
  const [confirmRejectHead, setConfirmRejectHead] = useState(null);
  const [confirmRejectError, setConfirmRejectError] = useState('');
  // One loader for Preview and Edit's split preview, so switching between
  // them asks for no image twice. Keyed on the viewer's content version, so a
  // change to the artifact or a Reload asks again.
  const loadDraftImage = useDraftImageLoader(draftPreviewUrl, contentVersion);

  // Once the preview has painted, prepare the HTML editor during idle time.
  // The first Edit click is then a surface swap, not a second parse/download;
  // after visiting Edit we keep both iframes alive for instant mode changes.
  if (editorKey && retainedEditorKey !== editorKey && showEditor) setRetainedEditorKey(editorKey);
  useEffect(() => {
    if (!editorKey || retainedEditorKey === editorKey || showEditor) return undefined;
    if (!iframeReady) return undefined;
    const prepare = () => setRetainedEditorKey(editorKey);
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(prepare, { timeout: 1200 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const handle = window.setTimeout(prepare, 80);
    return () => window.clearTimeout(handle);
  }, [editorKey, iframeReady, retainedEditorKey, showEditor]);

  const sourceEditor = workspace.source && !workspace.source.binary ? (
    <ArtifactBoundary>
      <ArtifactSourceEditor
        source={workspace.source}
        value={workspace.draft}
        onChange={workspace.setDraft}
        onSave={(content) => workspace.save('Edited artifact', content)}
        draftUrl={draftPreviewUrl}
        loadImage={loadDraftImage}
        active={showEditor}
        previewView={previewView}
        onViewChange={onEditorView}
        editActions={layers?.editActions || null}
        controlsTarget={liveEditSlot}
      />
    </ArtifactBoundary>
  ) : null;

  const previewContent = err ? (
    publishedFailure ? (
      <PublishedPreviewNotice message={err} reason={publishedFailure.reason} url={publishedFailure.url} onReload={onReload} />
    ) : (
      <div className="absolute inset-0 grid" style={{ placeItems: 'center', padding: 28 }}>
        <div style={{ color: 'var(--danger)', fontSize: 13, textAlign: 'center', maxWidth: 460, fontFamily: FONT_BODY }}>{err}</div>
      </div>
    )
  ) : liveApp ? (
    <LiveAppPanel {...liveApp} />
  ) : documentPreview ? (
    <DocumentPreview {...documentPreview} />
  ) : videoPreview ? (
    <VideoPreview {...videoPreview} />
  ) : isText ? (
    loading || !textPreview ? (
      <PreviewPlaceholder />
    ) : (
      <div
        ref={textContentRef}
        onMouseUp={captureTextSelection}
        className="bg-surface min-h-full" style={{ maxWidth: 920, margin: '0 auto', padding: '24px 28px' }}
      >
        {textExt === '.md' ? (
          <MarkdownContent text={textPreview.content} id={artifact.path} loadImage={loadDraftImage} />
        ) : textExt === '.csv' && csvPreview ? (
          <MarkdownContent text={csvPreview.markdown} id={artifact.path} />
        ) : (
          <pre style={{
            margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            fontFamily: FONT_MONO, fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.55,
          }}>{textPreview.content}</pre>
        )}
        {(textPreview.truncated || (csvPreview && csvPreview.truncated)) && (
          <div style={{
            marginTop: 18, padding: '10px 14px', borderRadius: 8,
            background: 'var(--surface-2)', border: '1px solid var(--line)',
            color: 'var(--ink-3)', fontSize: 12.5, fontFamily: FONT_BODY,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 12, flexWrap: 'wrap',
          }}>
            <span>
              {csvPreviewNotice(csvPreview)}
            </span>
            <Button onClick={host.isWeb ? onDownload : onOpenOS}>
              {host.isWeb ? Ico.download(14) : Ico.externalLink(14)}
              {host.isWeb ? t('body.downloadFull') : t('body.openFullInOs')}
            </Button>
          </div>
        )}
      </div>
    )
  ) : isImage ? (
    imageFailed ? (
      <div className="absolute inset-0 grid" style={{ placeItems: 'center', padding: 28 }}>
        <div style={{ color: 'var(--ink-3)', fontSize: 13, fontFamily: FONT_BODY }}>{t('body.imageFailed')}</div>
      </div>
    ) : imageSrc ? (
      <div className="absolute inset-0 flex items-center justify-center p-6">
        <img
          src={imageSrc}
          alt={title || t('body.artifactPreview')}
          className="max-w-full w-auto h-auto object-contain" style={{ maxHeight: '100%' }}
        />
      </div>
    ) : (
      <PreviewPlaceholder />
    )
  ) : (
    <>
      {(previewUrl || previewDoc) && (
        <iframe
          key={frameName}
          ref={iframeRef}
          name={frameName}
          title={title || t('body.artifactPreview')}
          // The comment-layer activation flag (when applicable) is already
          // baked into previewUrl/previewDoc at mount time, so neither prop
          // below is reactive after the initial mount.
          src={previewUrl || undefined}
          srcDoc={previewDoc || undefined}
          onLoad={() => { setIframeReady(true); layer.onIframeLoad(); }}
          // A local proxy and a published app are origins of their own, so
          // allow-same-origin keeps theirs, never Cowork's. A published app
          // gets what the published page's frame has.
          sandbox={previewKind === 'published'
            ? PUBLISHED_FRAME_SANDBOX
            : previewKind === 'proxy'
              ? 'allow-scripts allow-same-origin allow-popups allow-forms allow-modals'
              : 'allow-scripts allow-popups allow-forms allow-modals'}
          allow={previewKind === 'published' ? PUBLISHED_FRAME_ALLOW : undefined}
          // Past the deadline the app's frame takes no input at all: the
          // overlay stops the pointer, inert stops keys and Tab.
          inert={sessionEnded}
          style={{
            width: '100%', height: '100%', border: 0,
            ...(frameTheme ? { background: 'transparent', colorScheme: frameTheme } : { background: '#fff' }),
            opacity: iframeReady ? 1 : 0, transition: 'opacity var(--dur-layout) ease',
            // A page cut off with nothing to scroll: as tall as it asks,
            // scaled to fit (usePreviewFit).
            ...fitStyle,
          }}
        />
      )}
      {sessionEnded && <PublishedSessionEnded onReload={onReload} frameRef={iframeRef} />}
      {/* Under the reload cover the page reloads unseen: no placeholder
          flashes in between, the cover itself is the wait. */}
      {(loading || !(previewUrl || previewDoc) || !iframeReady) && reloadPhase === 'idle' && <PreviewPlaceholder />}
      {reloadPhase !== 'idle' && (
        <div
          className="artifact-preview-reload-cover"
          data-phase={reloadPhase}
          data-testid="preview-reload-cover"
          aria-hidden="true"
        />
      )}
    </>
  );

  return (
    <>
      {/* Text renders inline; other artifacts use a sandboxed iframe. */}
      <div className="artifact-viewer-body">
        {/* With Comments' pill the page ends above a margin, and the pill
            sits on the edge between them, as Live edit's does. */}
        <div className={`artifact-review-stage${commentsOpen && commentsEnabled && review.placesInFrame !== false ? ' has-mode-pill' : ''}`}>
          <div className="artifact-viewer-canvas" style={{ overflow: isText ? 'auto' : 'hidden' }}>
            {/* A framed preview sits in its surface from the first render. The
                workspace source loads separately and, on a slow connection,
                after the page painted; moving the iframe into a surface only
                once `htmlSource` turned true re-created it and reloaded the
                page (ENG-3070). */}
            {htmlSource || !(isText || isImage) ? (
              <>
                {htmlSource && (showEditor || retainedEditorKey === editorKey) && (
                  <div className="artifact-mode-surface is-source-side" data-testid="source-surface" hidden={!showEditor}>{sourceEditor}</div>
                )}
                {!htmlSource && showEditor ? sourceEditor : (
                  <div className="artifact-mode-surface is-preview-side" data-testid="preview-surface" hidden={showEditor}>{previewContent}</div>
                )}
              </>
            ) : showEditor ? sourceEditor : previewContent}
          </div>
          {/* The compact toolbar is for placing and revealing comments. It
              shows with the inbox, and closing either turns Comments off.
              Not over a published app: its frame holds only the app's own
              code, with no comment layer to place a pin, so Comment would do
              nothing; its comments are left in the inbox's composer. Nor for
              a viewer, who reads comments but places none (ENG-5283). */}
          {commentsOpen && commentsEnabled && previewKind !== 'published' && canComment && review.placesInFrame !== false && (
            <CommentsToolbar
              mode={layer.mode}
              onChangeMode={(on) => layer.setPlacing?.(on)}
            />
          )}
          {/* Stats replaces the comments chrome, so no composer opens beside it. */}
          {textSelection && commentsOpen && !stats?.open && canComment && (
            <TextSelectionComment
              selection={textSelection}
              onCancel={() => setTextSelection(null)}
              onCreate={createArtifactComment}
            />
          )}
        </div>
        {/* Docked beside the stage on desktop, over it on compact screens. */}
        <ViewerSidePanel
          id={sidePanelId}
          mode={sideMode}
          label={sideMode ? t(`layers.${sideMode}`) : undefined}
        >
          {(mode) => (mode === 'source' ? (
            <LiveEditPanel slotRef={setLiveEditSlot} onClose={layers?.onExitSource || null} />
          ) : mode === 'comments' ? (
            <CommentsPanel
              threads={comments.threads}
              anchorStates={layer.anchorStates}
              error={comments.error}
              expired={comments.expired}
              viewer={comments.viewer}
              capabilities={comments.capabilities}
              onStatus={review.onStatus || comments.setStatus}
              agentBusy={repairBusy}
              agentWorkingThreadId={review.agentRunningThreadId
                || (workspace.repair?.status === 'queued' ? workspace.repair.commentThreadId : null)}
              agentQueuedThreadIds={review.agentQueuedThreadIds}
              onAddressWithAgent={workspace.capabilities?.canAddressWithAgent !== false
                ? addressCommentWithAgent
                : undefined}
              onDeleteThread={comments.deleteThread}
              onEditThread={comments.editThread}
              onCreate={review.onCreateFromPanel || createArtifactComment}
              onReply={review.onReply}
              onEditReply={comments.editReply}
              onDeleteReply={comments.deleteReply}
              anchor={review.draftAnchor}
              pickIgnored={review.pickIgnored}
              onClearAnchor={review.clearDraftAnchor}
              onDraftChange={review.onDraftChange}
              expandedId={review.setExpandedCommentId ? review.expandedCommentId ?? null : undefined}
              onExpandedChange={review.setExpandedCommentId}
              loadImage={review.loadCommentImage}
              onHoverThread={layer.hlOn}
              onLeaveThread={layer.hlOff}
              onFocusThread={review.onFocusThread || layer.focus}
              onClose={toggleComments}
            />
          ) : (
            <StatsPanel
              data={stats?.controller?.data ?? null}
              loading={!!stats?.controller?.loading}
              error={stats?.controller?.error ?? null}
              trackingBusy={!!stats?.controller?.trackingBusy}
              deleting={!!stats?.controller?.deleting}
              viewer={stats?.controller?.viewer ?? null}
              accessMode={stats?.accessMode}
              accessLoaded={!!stats?.accessLoaded}
              onToggleTracking={stats?.controller?.setTracking}
              onOpenViewer={stats?.controller?.openViewer}
              onCloseViewer={stats?.controller?.closeViewer}
              onDeleteAnalytics={stats?.controller?.deleteAnalytics}
              onRetry={stats?.controller?.reload}
              onClose={stats?.onClose}
            />
          ))}
        </ViewerSidePanel>
        {workspace.comparison && (
          <ArtifactBoundary onClose={() => workspace.setComparison(null)}>
            <ArtifactComparison
              comparison={workspace.comparison}
              busy={repairBusy || workspace.status === 'saving'}
              contentType={workspace.source?.contentType}
              baseUrl={draftPreviewUrl}
              documentFor={revisionDocument}
              onClose={() => workspace.setComparison(null)}
              onRestore={workspace.restoreRevision}
              publishReview={publishReview}
              onReject={async () => {
                setRepairBusy(true);
                try {
                  // No confirmed head on the first attempt: a superseded repair is
                  // refused here rather than quietly reverting the later work.
                  await workspace.decideRepair('rejected');
                } catch (decisionError) {
                  if (decisionError?.status === 409) {
                    setConfirmRejectHead(workspace.currentRevision?.id || null);
                  } else {
                    setErr(decisionError?.message || t('body.rejectFailed'));
                  }
                } finally {
                  setRepairBusy(false);
                }
              }}
              onAccept={async () => {
                const threadId = workspace.repair?.commentThreadId;
                setRepairBusy(true);
                try {
                  // Only resolve the comment once the decision actually landed;
                  // an ignored call used to look identical to a successful one.
                  const outcome = await workspace.decideRepair('accepted');
                  // The hook owns the message for this case; repeating it here put
                  // the same sentence in two banners at once.
                  if (!outcome?.decided) return;
                  const resolved = threadId
                    ? await comments.setStatus(threadId, 'resolved')
                    : true;
                  if (!resolved) {
                    setErr(t('body.resolveFailed'));
                  }
                  await workspace.load();
                  onReload();
                } catch (decisionError) {
                  setErr(decisionError?.message || t('body.acceptFailed'));
                } finally {
                  setRepairBusy(false);
                }
              }}
            />
          </ArtifactBoundary>
        )}
        <ConfirmModal
          open={confirmRejectHead !== null}
          title={t('body.restoreTitle')}
          message={t('body.restoreMessage')}
          confirmLabel={t('body.restoreAnyway')}
          busyLabel={t('body.restoring')}
          destructive
          busy={repairBusy}
          error={confirmRejectError}
          onClose={() => { setConfirmRejectHead(null); setConfirmRejectError(''); }}
          onConfirm={async () => {
            // Held open until the restore lands: it rewrites the artifact, so
            // closing first left a beat where nothing said the click had taken.
            // A failure stays in the dialog, where the decision was made.
            setConfirmRejectError('');
            setRepairBusy(true);
            try {
              await workspace.decideRepair('rejected', {
                confirmedHeadRevisionId: confirmRejectHead,
              });
              setConfirmRejectHead(null);
            } catch (decisionError) {
              setConfirmRejectError(decisionError?.message
                || t('body.restoreFailed'));
            } finally {
              setRepairBusy(false);
            }
          }}
        />
      </div>
    </>
  );
}

export default ArtifactViewerBody;
