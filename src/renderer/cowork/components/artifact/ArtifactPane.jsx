import { downloadUnavailableMessage } from '../../lib/browserDownload';
// The artifact viewer's content, without the dialog around it: the modal
// (ArtifactViewer) and the chat's column (ArtifactColumn) both render it.
// Mounted only while an artifact is shown; the host keys it by an open counter.
// Renders the artifact's content in a sandboxed iframe (HTML / fullstack) or
// inline (md / csv / txt). The top bar has three responsive zones:
//
//   left   — artifact title (truncated)
//   middle — Preview / Source / Review modes
//   right  — Publish control · ⋯ menu · close
//
// With quick edits on (capabilities.canQuickEdit, ENG-4227), Preview carries a
// chat bar at the bottom: the user asks for a change and the server makes it
// directly or hands it to the artifact's chat (quickEdit/useQuickEdit).
//
// Publish/unpublish/update/change-access all live in the Share dialog,
// backed by the usePublish state machine — so this component is
// just chrome + preview.

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useInsertionEffect } from 'react';
import {
  allocateConversationId,
  sendablePicks,
  previewArtifact,
  artifactServeUrl,
} from '../../api';
// Only the feedback notice near the bottom of this file still draws an icon
// here; the rest of the chrome moved to ArtifactViewerHeader/Body and took the
// import with it, which left that one call site referencing nothing.
import Ico from '../Icons';
import { deleteArtifactWithPage } from '../../lib/artifactDelete';
import { useArtifactAuthorship } from '../../hooks/useArtifactAuthorship';
import { downloadArtifactFile } from '../../lib/artifactDownload';
import { useArtifactMultiFile } from './useArtifactMultiFile';
import { fetchAuthenticatedResponse } from '../../lib/authenticatedResource';
import {
  // Aliased: the component keeps its own `artifactRef` (a React ref).
  artifactRef as artifactWorkspaceRef,
  createDraftLink,
  loadArtifactDraftText,
  loadArtifactRevisions,
  renameArtifact,
} from '../../lib/artifactWorkspaceApi';
import { noteArtifactChanged, noteArtifactRenamed, onArtifactRenamed } from '../../lib/artifactsStore';
import { threadImageFiles } from '../../lib/commentImages';
import { isOpenThread } from '../../lib/commentsReducer';
import { commentFixMessage } from '../../lib/commentFixRequest';
import { imageAttachment } from '../../lib/imageAttachments';
import {
  RefusedDraftLink,
  draftLinkLifetimeMs,
  draftLinkUrl,
  publishedFrameLifetimeMs,
} from '../../lib/draftLinkRules';
import { useDraftLinks } from '../../../lib/draftLinks';
import { trackArtifactStatsOpened } from '../../lib/analytics';
import { diagnostic } from '../../../../shared/diagnostics';
import { artifactCommentsKey, artifactIdentity } from '../../lib/artifactIdentity';
import { isPublishableArtifact, isImageArtifact, isInlineArtifact, isVideoArtifact, isWidgetArtifact, BACKEND_ARTIFACT_TYPES } from '../../lib/artifactKinds';
import { hasViewerAnalytics } from '../../lib/orgSharing';
import { useBlobImageSrc } from '../AttachmentThumbnail';
import { ConfirmModal } from '../ConfirmModal';
import { ArtifactDeleteConfirm, useArtifactDeleteConfirm } from './ArtifactDeleteConfirm';
import { host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { useLiveApps } from '../../../lib/liveApps';
import { useLiveApp } from '../../hooks/useLiveApp';
import { launchLiveAppPrompt, liveAppViewerNotice } from '../../lib/liveAppState';
import { usePublish } from './publish/usePublish';
import { useArtifactComments, useArtifactCommentLayer } from './comments';
// Imported past the index so a test that mocks './comments' keeps the real
// posting and image upload, which used to live in this file.
import { useCommentActions } from './comments/useCommentActions';
import { useFrameEventGate } from './comments/frameEventGate';
import { ArtifactRevisionBar } from './workspace/ArtifactRevisionBar';
import { unpublishedChanges } from './workspace/unpublishedChanges';
import { useArtifactWorkspace } from './workspace/useArtifactWorkspace';
import { ArtifactViewerHeader } from './ArtifactViewerHeader';
import { ArtifactViewerBody } from './ArtifactViewerBody';
import { usePreviewDiagnostics } from './usePreviewDiagnostics';
import { normalizePreviewView, usePreviewTheme, usePreviewView } from './usePreviewView';
import { useBodyTheme } from '../../hooks/useBodyTheme';
import { useInlineArtifactState } from './useInlineArtifactState';
import { useMobilePreview } from './useMobilePreview';
import { usePreviewFit } from './usePreviewFit';
import { loadHtmlPreview, usesDraftLink, withdrawDraftLinks } from './htmlPreviewSource';
import { usePreviewCheckTarget } from './usePreviewCheckTarget';
import { usePreviewReloadTransition } from './usePreviewReloadTransition';
import { useTypingKeptOnReload } from './useTypingKeptOnReload';
import { useViewerLayers } from './useViewerLayers';
import { ViewerModeRail } from './ViewerModeRail';
import { useOriginChatAction } from './useOriginChatAction';
import { OriginChatContext } from '../../lib/originChat';
import { QuickEditBar } from './quickEdit/QuickEditBar';
import { useQuickEdit } from './quickEdit/useQuickEdit';
import { useVideoReview } from './video/useVideoReview';
import { ClipDialog } from './video/ClipDialog';
import {
  anchorForRequest, formatTimeRange, leadingTimeAnchor, parseTimeAnchor, timeScopeLine,
} from '../../lib/videoTime';
import { useDeckExport } from './export/useDeckExport';
import { countUserPrompts } from '../../lib/quickEditPrompt';
import { useChatTranscript, useConversationTranscript, useConversationTranscripts } from '../../lib/chatTranscriptContext';
import { requestConversationRefresh } from '../../lib/conversationRefresh';
import { useModelPickerContext } from '../../lib/modelPickerContext';
import { ModelEffortPicker, pickedEffort } from '../ModelEffortPicker';
import { MODEL_ROUTER } from '../../lib/modelCatalog';
import { useArtifactStats } from './stats/useArtifactStats';
import { canPreviewDocument, documentPreviewType } from '../../preview/kinds';
import { useTranslation } from '../../../lib/i18n';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { htmlText, showArtifactOnScreen } from '../../lib/voice/screenArtifacts';
import { useVoiceCallContext } from '../../lib/voice/voiceCallContext';
import { showWidgetOnScreen } from '../../lib/voice/screenWidgets';
import './artifactWorkspace.css';
import { headerCorner } from '../layout/headerCorner';
import { isSameArtifact } from './artifactSameness';
import { viewerSession } from './viewerSession';
import './artifactPane.css';
import {
  artifactExtension,
  countCsvRows,
  draftPreviewErrorMessage,
  isTextArtifact,
  isAbsoluteArtifactPreviewUrl,
  canFetchDraftWithCredentials,
  summarizeCsvPreview,
  withArtifactVersion,
} from './artifactPreviewUtils';

// Extensions we render inline with the lightweight text preview path
// (server `/v1/artifacts/preview` → text body). `.md` gets the full
// markdown renderer; `.csv` gets a parsed table; `.txt` and friends
// fall back to a monospace block.


// How long "Published" stays after a reviewed change goes live.
const PUBLISHED_NOTICE_MS = 4000;

/* The prompt's text when a close would drop Edit text. While the workspace
   status is 'saving', a request that has already gone out decides what
   happens to the text: a save keeps it unless the save fails, and a revision
   restore replaces it. So that prompt says the edits may be lost. */
const CLOSE_PROMPTS = {
  unsaved: 'viewer.closePrompt.unsaved',
  saving: 'viewer.closePrompt.saving',
};

export function ArtifactPane({
  artifact,
  onClose,
  onChange,
  onDelete,
  onAddressWithAgent,
  conversationId = null,
  resolveRepairConversation = null,
  // Outside a chat: show chat `id` (the bar's "Open in chat"). The viewer
  // stays open while the agent works there, and follows the reply itself.
  onOpenConversation = null,
  // One Share clicked outside the viewer (a new object per click): the viewer
  // opens with its Share dialog showing. `shareEntry` names where, for the
  // sharing events of that panel only; later opens are the header's own.
  shareRequest = null,
  shareEntry = 'viewer',
  // One open-comments counter clicked outside the viewer (a new object per
  // click, ENG-4560): the viewer opens on its Comments panel this time, and
  // later opens keep the layers this device remembers.
  commentsRequest = null,
  // Where a live inline copy of the artifact was when its Preview was clicked
  // (`{ view }`, a new object per click, ENG-4684): the preview opens on the
  // same place, through the restore a reload keeps its place with.
  viewRequest = null,
  // An inline artifact's Submit (window.anton.submit) sent from the full
  // view: the same chat turn the chat card's frame sends (ENG-4684). The
  // chat is shown after it, so the reply is in sight.
  onInlineSubmit = null,
  variant = 'modal',
  // The open counter the host keys this pane by; the preview's cache-buster
  // for an artifact with no mtime.
  openNonce = 0,
  maximized = false,
  onToggleMaximized,
  expanded = false,
  onToggleExpand,
  // Over the whole window: the column's sheet on a narrow window. The modal never sets it.
  fillsWindow = false,
  // In the column: what shows the chat (close the sheet, collapse an expanded
  // column), or nothing when the chat is already in sight.
  onShowChat,
  // The slide deck copies the agent is making (useDeckCopies). The host owns
  // them, since a copy goes on after this pane unmounts.
  deckCopies,
  // The host's handle on the unsaved-text guard: called with a function
  // `(then) => void` on mount and null on unmount.
  registerLeave,
}) {
  const { t } = useTranslation('artifacts');
  const side = variant === 'side';
  const sideTitleId = useId();
  const orgMode = useOrgMode();
  const liveApps = useLiveApps();
  const actionPath = artifact?.canonicalPath || artifact?.file_path || artifact?.path || '';
  const disabledReason = artifact?.actionDisabledReason || '';
  const hasActionPath = !!actionPath && !disabledReason;
  const draftPreviewUrl = artifact?.draftUrl || '';
  // Org web: when the deployment serves drafts on a draft host through signed
  // links (/health's draft_links), the HTML preview opens one; otherwise the
  // srcdoc path below stays as it was.
  const draftLinks = useDraftLinks();
  // Only a draft on this server's drafts route has a link to ask for: an
  // embedded (data:/blob:) or another origin's draft URL keeps its own route.
  const draftLinkEnabled = usesDraftLink(artifact, draftLinks);
  const hasPreviewSource = hasActionPath || !!draftPreviewUrl;
  const isBackendArtifact = BACKEND_ARTIFACT_TYPES.has(artifact?.type);
  /* An .xlsx, .docx, .pptx or .pdf file with a renderer is read-only here:
     no editable source, no comments and no agent repair. It previews in the
     sandboxed document frame only where canPreviewDocument says this shell
     may mount that frame. */
  const documentType = documentPreviewType(artifact);
  const showDocumentPreview = !!documentType && canPreviewDocument(artifact, host);
  // Backend artifacts treat the folder, not the entry html, as the
  // "thing" the user opens in their OS or browser. Prefer the server's
  // `folder` (the artifact's slug dir) — for fullstack apps the primary
  // sits in a `static/` subdir, so stripping the filename off the path
  // would point at `static/`, not the slug folder. Fall back to that
  // strip for records that don't carry `folder` (e.g. from a chat bubble).
  const artifactFolder = artifact?.folder || actionPath.replace(/[\\/][^\\/]*$/, '') || actionPath;
  // Mounted preview URL — iframe loads this with `src=` so relative
  // `<script>` / `<link>` refs in the HTML resolve against a real URL.
  // (srcdoc has no base URL → relative refs 404.)
  const [previewUrl, setPreviewUrl] = useState('');
  // Fetched draft HTML rendered via the iframe's `srcdoc` instead of `src=`
  // — set only by the draft-preview branch below (see
  // docs/artifact-collaboration-workflow/task-org-draft-preview-401.md).
  // Kept separate from `previewUrl` (always exactly one of the two is
  // non-empty) rather than merged into one variant type: every existing
  // `src=`-based preview path — proxy, locally-mounted static — is untouched
  // by that fix and keeps reading `previewUrl` exactly as before.
  const [previewDoc, setPreviewDoc] = useState('');
  // 'static' (HTML asset bundle) | 'proxy' (fullstack) — the comment marker
  // layer is server-injected only on the static serve path, so the pin/mode
  // affordance and the activation flag are gated on this.
  const [previewKind, setPreviewKind] = useState('');
  // The name the frame mounts with (useArtifactFrameName).
  const [previewFrameName, setPreviewFrameName] = useState(undefined);
  // Whether the iframe has finished its first paint — drives the loading
  // placeholder so it lingers past "URL is ready" until content is visible.
  const [iframeReady, setIframeReady] = useState(false);
  // Text preview state for .md/.txt/.csv — populated via
  // `/v1/artifacts/preview`. Holds `{ content, truncated, mime }`.
  const [textPreview, setTextPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  // "Open in a browser tab" failures: shown beside the preview, never in its
  // place, and cleared when another artifact opens.
  const [tabError, setTabError] = useState('');
  // The preview's signed link has expired: pages and files the draft loads
  // from now on are refused until a reload asks for a new link.
  const [draftLinkExpired, setDraftLinkExpired] = useState(false);
  // A published app's preview: why it has none ({ reason, message }, the
  // reason from publishedFrameCredential and the error it showed), and whether
  // its frame token is past the deadline, after which its requests fail.
  const [publishedFailure, setPublishedFailure] = useState(null);
  // An org fullstack app showing its frontend from the draft (loadHtmlPreview),
  // before it's published ('awaiting') or where its published app can't be
  // framed ('fallback'): the note's kind and the artifact it was loaded for,
  // so the note never outlives that load when the viewer moves to another file.
  const [draftNote, setDraftNote] = useState(null);
  const [publishedSessionEnded, setPublishedSessionEnded] = useState(false);
  const publishedDeadlineRef = useRef(0);
  const [backendPort, setBackendPort] = useState(null);
  const deletion = useArtifactDeleteConfirm();
  // Manual-reload counter — bumped by the link-pill reload button to
  // force a fresh mount/fetch even when the artifact's mtime is unchanged.
  const [reloadNonce, setReloadNonce] = useState(0);
  const liveAppView = liveApps && isBackendArtifact;
  const liveAppRead = useLiveApp(artifact, { enabled: liveAppView, refreshKey: reloadNonce });
  const liveAppNotice = liveAppViewerNotice(liveAppRead);
  const liveAppAddress = liveAppNotice?.address || '';
  // Comments chrome state. The top bar owns ONE switch (commentsOpen) that
  // shows/hides the floating comments toolbar; the toolbar owns the rest —
  // comment-placement mode, marker visibility, leaving.
  const [commentsOpen, setCommentsOpen] = useState(false);
  // The docked side panel: the comments inbox or Stats, never both.
  const [sidePanel, setSidePanel] = useState(null);
  const inboxOpen = sidePanel === 'comments';
  // The inbox controls keep their boolean interface. Opening the inbox
  // replaces Stats; closing it leaves Stats alone.
  const sidePanelRef = useRef(sidePanel);
  useInsertionEffect(() => {
    sidePanelRef.current = sidePanel;
  });
  const setLayerRef = useRef(null);
  const setInboxOpen = useCallback((next) => {
    const value = typeof next === 'function' ? next(sidePanelRef.current === 'comments') : next;
    // The inbox takes the slot from Stats, so the Stats layer goes off too.
    if (value) setLayerRef.current?.('stats', false);
    setSidePanel((current) => {
      if (value) return 'comments';
      return current === 'comments' ? null : current;
    });
  }, []);
  const [markersShown, setMarkersShown] = useState(true);
  const [repairBusy, setRepairBusy] = useState(false);
  const [textSelection, setTextSelection] = useState(null);
  const [feedbackNotice, setFeedbackNotice] = useState('');
  // Dismissed per repair, not per open: a suggestion the artifact has moved
  // past is worth mentioning once, not on every visit to the artifact.
  const [, setRepairDismissals] = useState(0);
  // Rendered twice: inline in the repair notice, and as the discard dialog's
  // error, so a failure is visible whether or not that dialog is open.
  const [repairNoticeError, setRepairNoticeError] = useState('');
  // The repair the create guard named, so the refusal can offer a way out
  // instead of stating a fact the user cannot act on.
  const [blockedBy, setBlockedBy] = useState(null);
  const [pendingDiscard, setPendingDiscard] = useState(null);
  // The CLOSE_PROMPTS entry showing before a close drops Edit text, or null.
  const [closePrompt, setClosePrompt] = useState(null);
  const textContentRef = useRef(null);

  // Publish/access state machine — the single source of truth for the
  // Share dialog (components/share) and the link-pill's published-URL display.
  // The hooks below report back from async work (status refreshes, saves) that
  // can settle after the viewer closed or moved to another artifact. Hosts
  // handle onChange by setting their preview state to the updated artifact, so
  // a late report would reopen a closed viewer or swap the one on screen
  // (ENG-3070). A report after the pane unmounted is dropped. A layout effect:
  // a passive cleanup runs after the commit, late enough to let one through.
  const mountedRef = useRef(false);
  useLayoutEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const artifactRef = useRef(artifact);
  useInsertionEffect(() => {
    artifactRef.current = artifact;
  });
  const onChangeRef = useRef(onChange);
  useInsertionEffect(() => {
    onChangeRef.current = onChange;
  });
  // A name shown before the lists catch up — a rename here or one made
  // elsewhere — for this artifact and the title its props had then. A new
  // title in props (the lists caught up) or another artifact drops it.
  const [renamed, setRenamed] = useState(null); // { id, base, title }
  const [renameNotice, setRenameNotice] = useState(null); // { id, kind, ... }
  const viewerId = artifactIdentity(artifact);
  const shownTitle = renamed && renamed.id === viewerId && renamed.base === (artifact?.title ?? null)
    ? renamed.title : null;
  // Kept across a new title in props, so a Retry stays offered.
  const notice = renameNotice?.id === viewerId ? renameNotice : null;
  // Only the latest rename request may apply its response.
  const renameSeqRef = useRef(0);
  const failedSeqRef = useRef(0);
  // The last name the server is known to have, in `renamed`'s shape: a failed
  // rename shows it again, since the title in props may predate it. `seq` orders
  // it against responses still on the way; `noted` says whether the lists have it.
  const confirmedRef = useRef(null); // { id, base, title, seq, noted }
  const applyConfirmed = useCallback(() => {
    const confirmed = confirmedRef.current;
    setRenamed(confirmed && { id: confirmed.id, base: confirmed.base, title: confirmed.title });
    if (confirmed && !confirmed.noted) {
      confirmed.noted = true;
      noteArtifactRenamed(confirmed.id, confirmed.title);
    }
  }, []);
  useEffect(() => onArtifactRenamed(({ id, title: name }) => {
    if (id && id === artifactIdentity(artifactRef.current)) {
      const base = artifactRef.current?.title ?? null;
      confirmedRef.current = { id, base, title: name, seq: renameSeqRef.current, noted: true };
      setRenamed({ id, base, title: name });
    }
  }), []);
  const handleRename = useCallback(async (name) => {
    const current = artifactRef.current;
    const id = artifactIdentity(current);
    const base = current?.title ?? null;
    const seq = ++renameSeqRef.current;
    setRenamed({ id, base, title: name });
    setRenameNotice(null);
    try {
      const result = await renameArtifact(current, name);
      if (seq !== renameSeqRef.current) {
        // A newer request owns the header, but this name is saved: it is the
        // one to fall back to if the newer request fails.
        if (seq > (confirmedRef.current?.seq ?? 0)) {
          confirmedRef.current = { id, base, title: result.name, seq, noted: false };
          if (failedSeqRef.current === renameSeqRef.current) applyConfirmed();
        }
        return;
      }
      confirmedRef.current = { id, base, title: result.name, seq, noted: true };
      setRenamed({ id, base, title: result.name });
      noteArtifactRenamed(id, result.name);
      if (!mountedRef.current) return;
      if (result.linkTitle === 'failed') setRenameNotice({ id, kind: 'linkFailed' });
      else if (result.linkTitle === 'unsupported') setRenameNotice({ id, kind: 'linkUnsupported' });
    } catch (err) {
      if (seq !== renameSeqRef.current) return;
      failedSeqRef.current = seq;
      applyConfirmed();
      if (mountedRef.current) setRenameNotice({ id, kind: 'error', message: String(err?.message || err) });
    }
  }, [applyConfirmed]);
  const reportChange = useCallback((updated) => {
    if (!mountedRef.current || !isSameArtifact(updated, artifactRef.current)) return;
    onChangeRef.current?.(updated);
  }, []);
  const [closedShareRequest, setClosedShareRequest] = useState(null);
  const panelEntry = shareRequest && closedShareRequest !== shareRequest ? shareEntry : 'viewer';
  const pub = usePublish(artifact, { onChange: reportChange, enabled: true, entry: panelEntry });
  // The card's address stands in until the publish state has loaded.
  const publishedAddress = pub.publishedUrl || artifact?.publishedUrl || '';
  // What a full-stack app's preview loads from in org mode, and nothing for
  // any other artifact, so publishing a draft never reloads its preview.
  const publishedFrameAddress = orgMode && isBackendArtifact ? publishedAddress : '';
  const draftNoteKind = !!artifact?.path && draftNote?.for === `${artifact.path}|${publishedFrameAddress}`
    ? draftNote.kind
    : '';
  const workspace = useArtifactWorkspace(artifact, {
    open: true,
    onChange: reportChange,
    previewOnly: !!documentType,
  });
  // The viewer's layers over its one preview (ENG-4227): Live edit (the
  // editor), Comments and Stats, each a tab on the panel rail with its own
  // side panel; Live edit and Comments are remembered on this device.
  const { layers, setLayer } = useViewerLayers();
  useInsertionEffect(() => {
    setLayerRef.current = setLayer;
  });
  // Comments asked for from outside: on for this open only, not remembered.
  // The next mount reads the remembered layers.
  useEffect(() => { if (commentsRequest) setLayer('comments', true, { remember: false }); }, [commentsRequest, setLayer]);
  // A phone or a narrow window edits by chatting (the bar at the bottom)
  // only: Live edit's in-page editing and pinning comments onto the page
  // don't fit there, so neither is offered. The rail's Edit tab takes the
  // person to the bar instead.
  const { isNarrow: compact, isMobile } = useBreakpoint();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [viewport, setViewport] = useState('phone');
  const showTools = toolsOpen || Boolean(shareRequest && shareRequest !== closedShareRequest);
  // The voice call's button, with every rule the app's other call buttons
  // keep, and its card while a call is up: the viewer covers the floating one.
  // In the column only the sheet over the whole window does.
  const { shortcut: callShortcut, card: callCard } = useVoiceCallContext();
  const showCall = !side || fillsWindow;
  const sidePanelId = useId();
  // The modal's quick edit bar takes the caret when it opens, once per artifact.
  // Not in the chat's column (the composer keeps it), and not when compact,
  // where on a phone the caret brings the keyboard up over the artifact.
  const autoFocusBar = variant === 'modal' && !compact;
  const [barFocusRequest, setBarFocusRequest] = useState(autoFocusBar ? 1 : 0);
  const barFocusUsed = useRef(0);
  const barFocusKey = `${artifact?.id}:${compact}`;
  const [barFocusKeySeen, setBarFocusKeySeen] = useState(barFocusKey);
  if (barFocusKeySeen !== barFocusKey) {
    setBarFocusKeySeen(barFocusKey);
    if (autoFocusBar) setBarFocusRequest((n) => n + 1);
  }
  const [sourceOffPrompt, setSourceOffPrompt] = useState(false);
  // Fallback target for a repair: a brand-new chat. Used when the viewer has no
  // host chat (opened from the artifacts list) and the host either offers no
  // resolver or can't reach the chat that created the artifact.
  const repairConversationId = useMemo(
    () => conversationId || (workspace.supported ? allocateConversationId() : ''),
    // Another artifact gets its own by mounting anew: hosts key the pane per artifact.
    [workspace.supported, conversationId],
  );
  // Both are per repair.
  const repairKey = `${workspace.repair?.id}:${artifact?.id}`;
  const [repairKeySeen, setRepairKeySeen] = useState(repairKey);
  if (repairKeySeen !== repairKey) {
    setRepairKeySeen(repairKey);
    setRepairNoticeError('');
    setBlockedBy(null);
  }

  const notifyUnreadFeedback = useCallback(() => {
    setFeedbackNotice(t('viewer.newFeedback'));
  }, [t]);

  useEffect(() => {
    if (!feedbackNotice) return undefined;
    const timer = window.setTimeout(() => setFeedbackNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [feedbackNotice]);

  // A stable composite key backs one thread across private drafts and published
  // versions. Derived before the early return so the hooks run unconditionally.
  const artifactKey = artifact?.artifactKey
    || pub.artifactKey
    || artifactCommentsKey(artifactIdentity(artifact));
  const commentsEnabled = !compact && !documentType && !!artifactKey && (
    workspace.commentsReady
    || (!!pub.publishedUrl && pub.accessMode === 'restricted')
  );
  // Injecting the inert marker bridge only needs the stable comment identity;
  // it does not need to wait for the comments transport to finish provisioning.
  // Waiting used to remount the whole HTML artifact as commentsReady flipped.
  const commentLayerRequested = !compact && !documentType && !!artifactKey;
  // Read by the load effect below rather than listed as its dependency. The key
  // can arrive from the status refresh after the preview painted — late on a
  // slow connection — and swapping `src` then reloads the page the user is
  // looking at just to add an inert bridge (ENG-3070).
  const commentLayerRequestedRef = useRef(commentLayerRequested);
  useInsertionEffect(() => {
    commentLayerRequestedRef.current = commentLayerRequested;
  });
  // Whether the mounted preview was loaded with the bridge.
  const commentLayerMountedRef = useRef(false);
  // Where the editor was when Live edit went off, for a comment-layer reload
  // that follows to land there too.
  const leftEditorViewRef = useRef(null);
  const _akParts = artifactKey.split('/');
  const commentUserDir = _akParts[0] || '';
  const commentReportId = _akParts.slice(1).join('/') || '';

  // Iframe handle + shared comments state. One `useArtifactComments` instance
  // backs the inbox panel; `useArtifactCommentLayer` pushes the pins to the
  // layer cowork-server injects into the frame and takes picks and pin clicks
  // back. Both stay dormant when comments are disabled.
  const iframeRef = useRef(null);
  // Reset key, not a URL: the srcdoc branch swaps `previewDoc` and leaves
  // `previewUrl` empty, so keying on the URL alone would carry the previous
  // document's errors onto a new one in org mode.
  //
  // Gated on a preview actually being mounted, not just on `open`: text and
  // image artifacts never mount an iframe, so `iframeRef.current` stays null
  // and the sender check below degrades to "accept anyone" — and the HTML
  // comparison view mounts its own `sandbox="allow-scripts"` frames of
  // agent-written HTML that could otherwise post into this channel. Same
  // rationale as the comments bridge's `commentsOpen` gate below.
  // A published app's frame holds only the app's own code: no preview shim
  // and no comment layer. Nothing in it may report errors to the agent,
  // move or scale the viewer, set inline state or drive comments.
  const frameHasOurShim = previewKind !== 'published';
  const shimmedPreview = frameHasOurShim && !!(previewUrl || previewDoc);
  const diagnostics = usePreviewDiagnostics(iframeRef, {
    enabled: shimmedPreview,
    resetKey: previewUrl || previewDoc,
  });
  // Where the user is in the preview, so Edit opens on the same slide. Same
  // gate and reset as the diagnostics above, for the same reasons.
  // A reload the viewer makes after a change keeps the place
  // (`keepPlace`, below): the preview goes back to the same slide.
  // A page the agent made follows the app's theme, as in the chat: told it, on a see-through frame (the frame's own
  // color-scheme keeps a page that sets none on its usual white). Never a live app's or a published one's.
  const frameTheme = useBodyTheme();
  const themedPreview = shimmedPreview && previewKind === 'static';
  usePreviewTheme(iframeRef, { enabled: themedPreview, theme: frameTheme, resetKey: `${previewFrameName}|${previewUrl || previewDoc}` });
  const previewView = usePreviewView(iframeRef, {
    enabled: shimmedPreview,
    resetKey: previewUrl || previewDoc,
    scopeKey: `${artifact?.id || ''}:${artifact?.path || ''}`,
  });
  // An inline artifact's state (`window.anton.setState`) is shared with its
  // chat card's frame: the viewer opens on the picks made there, and what is
  // picked here is saved and shown back in the card. Same gate as the
  // diagnostics above. Its Submit goes to the chat (onInlineSubmit), and
  // the chat is shown so the reply is in sight.
  const onInlineSubmitRef = useRef(onInlineSubmit);
  useInsertionEffect(() => {
    onInlineSubmitRef.current = onInlineSubmit;
  });
  // Where the modal closes so the chat shows, the column does what onShowChat
  // says (nothing when the chat is already in sight).
  const showChat = side ? onShowChat : onClose;
  const showChatRef = useRef(showChat);
  useInsertionEffect(() => {
    showChatRef.current = showChat;
  });
  const submitFromViewer = useCallback((submission) => {
    if (!onInlineSubmitRef.current) return;
    onInlineSubmitRef.current(artifactRef.current, submission);
    showChatRef.current?.();
  }, []);
  useInlineArtifactState(iframeRef, artifact, {
    enabled: shimmedPreview && isInlineArtifact(artifact),
    onSubmit: onInlineSubmit ? submitFromViewer : undefined,
  });
  const comments = useArtifactComments(commentUserDir, commentReportId, {
    enabled: commentsEnabled,
    onUnread: workspace.capabilities?.role === 'owner' ? notifyUnreadFeedback : undefined,
  });

  // A short quote of the blocking thread, so the refusal names the comment the
  // user has to deal with rather than the artifact as a whole.
  const blockedComment = useMemo(() => {
    if (!blockedBy?.commentThreadId) return '';
    const thread = (comments.threads || [])
      .find((item) => item.id === blockedBy?.commentThreadId);
    const text = (thread?.payload?.text || '').trim();
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  }, [blockedBy?.commentThreadId, comments.threads]);

  // Every resolve, from every card in the comments panel, releases whatever
  // repair was waiting on that thread. Resolving is the decision the
  // accept-or-reject rule was protecting, and a path that skips this is the
  // wedge itself. Release after the resolve, never before: a released repair
  // can no longer be decided.
  const setCommentStatus = useCallback(async (threadId, nextStatus) => {
    const ok = await comments.setStatus(threadId, nextStatus);
    if (ok && nextStatus === 'resolved') {
      await workspace.releaseRepairsForComment(threadId);
    }
    return ok;
  }, [comments, workspace]);
  // Comments and replies from the comments panel's composers, with their
  // images (useCommentActions).
  const {
    create: createArtifactComment,
    reply: replyToComment,
    loadImage: readCommentImage,
  } = useCommentActions(artifact, comments, {
    revisionId: workspace.currentRevision?.id || null,
    onError: setErr,
  });
  // The artifact's content version: its mtime and the viewer's reload count.
  // An image, a video and a Markdown document's images key their reads on it.
  const contentVersion = `${artifact?.mtime ?? 0}.${reloadNonce}`;
  // A video artifact (ENG-6072): the viewer's player, its sidecar, the time
  // on screen and the time comments (useVideoReview).
  const isVideo = isVideoArtifact(artifact) && !documentType;
  const video = useVideoReview(artifact, {
    enabled: isVideo && hasPreviewSource,
    orgMode,
    draftLinks,
    contentVersion,
    threads: comments.threads,
  });
  // The comments panel's composer, pinned to an element picked on the page.
  // The page only proposes it; the person writes and posts from the panel.
  const [draftAnchor, setDraftAnchor] = useState(null);
  const draftHasContentRef = useRef(false);
  // A pick was dropped because the composer holds a draft: the panel says so.
  const [pickIgnored, setPickIgnored] = useState(false);
  const [expandedCommentId, setExpandedCommentId] = useState(null);
  // The key can change in one mount (it can arrive with the publish state):
  // the anchor and the opened card belonged to the previous key's comments.
  const [commentStateKey, setCommentStateKey] = useState(artifactKey);
  if (commentStateKey !== artifactKey) {
    setCommentStateKey(artifactKey);
    setDraftAnchor(null);
    setPickIgnored(false);
    setExpandedCommentId(null);
  }
  const canCommentRef = useRef(true);
  useInsertionEffect(() => {
    canCommentRef.current = comments.capabilities?.canComment !== false;
  });
  // Picks and pin clicks the page reports while the pointer is over the
  // panel, or faster than a person clicks, are the page's own (frameEventGate).
  const allowFrameEvent = useFrameEventGate({ panelSelector: '.artifact-comments-panel' });
  // A pick from the page never replaces a draft being written: the page
  // could otherwise re-pin the person's words to another element.
  const onCommentPick = useCallback(({ selector, label }) => {
    if (!canCommentRef.current || !allowFrameEvent()) return;
    if (draftHasContentRef.current) {
      setPickIgnored(true);
      return;
    }
    setDraftAnchor({ selector, label });
  }, [allowFrameEvent]);
  const onCommentOpen = useCallback((id) => {
    if (allowFrameEvent()) setExpandedCommentId(id);
  }, [allowFrameEvent]);
  const onCommentDraftChange = useCallback((hasContent) => {
    draftHasContentRef.current = hasContent;
    if (!hasContent) setPickIgnored(false);
  }, []);
  const clearDraftAnchor = useCallback(() => setDraftAnchor(null), []);

  // The injected layer draws pins and reports picks and pin clicks; this hook
  // pushes pins down and exposes the controls the toolbar and inbox drive.
  // Nothing the frame sends writes: the artifact's own code shares that frame.
  const layer = useArtifactCommentLayer(iframeRef, {
    threads: comments.threads,
    // A live app's pane holds the app's own code and no comment layer.
    enabled: commentsEnabled && commentsOpen && !liveAppView && frameHasOurShim,
    hasLayer: frameHasOurShim,
    markersVisible: commentsOpen && markersShown,
    frameKey: previewUrl || previewDoc || null,
    reloadKey: reloadNonce,
    onPick: onCommentPick,
    onOpen: onCommentOpen,
  });
  const { setDraft: setLayerDraft } = layer;
  useEffect(() => {
    setLayerDraft?.(draftAnchor?.selector || null);
  }, [draftAnchor, setLayerDraft]);
  const createFromPanel = useCallback(async (input) => {
    const ok = await createArtifactComment(input);
    if (ok && input?.selector) setDraftAnchor(null);
    return ok;
  }, [createArtifactComment]);

  // One switch for the whole comments chrome. Opening resets to the default
  // sub-state (markers on, no side panel); closing also drops the iframe out of
  // comment-placement mode so no pin cursor lingers on a "plain" preview.
  // Either way Stats closes, since it shares the docked slot.
  // Comments and Live edit are exclusive (useViewerLayers): Comments on turns
  // Live edit off, so unsaved editor text is asked about first, and Comments
  // opens once the user agrees to drop it.
  // The layer to turn on once the user agrees to drop unsaved Live edit text.
  const layerAfterSourceOffRef = useRef(null);
  // Comments opened from its tab starts in Comment mode, ready to place one,
  // not Navigate. Restored on open, it starts in Navigate as before.
  const commentModeOnOpenRef = useRef(false);
  const toggleComments = () => {
    const on = !(layers.comments && commentsEnabled);
    if (on && layers.source && workspace.dirty) {
      layerAfterSourceOffRef.current = 'comments';
      setSourceOffPrompt(true);
      return;
    }
    commentModeOnOpenRef.current = on;
    setLayer('comments', on);
  };

  // "Comment at 0:12" from a video's player (ENG-6072): the inbox opens with
  // its composer on that moment or range. The person asked for it by name, so
  // it takes the place of any anchor the composer held.
  const pinVideoComment = (range) => {
    if (!canCommentRef.current) return;
    const anchor = video.commentAnchor(range);
    if (!anchor) return;
    if (!(layers.comments && commentsEnabled)) setLayer('comments', true);
    setSidePanel('comments');
    setPickIgnored(false);
    setDraftAnchor(anchor);
  };
  // A time comment's card or marker, clicked: the video goes to its time.
  const focusVideoThread = (id) => {
    const thread = (comments.threads || []).find((item) => item.id === id);
    const anchor = parseTimeAnchor(thread?.selector);
    if (!anchor) return;
    video.controllerRef.current?.pause?.();
    video.seek(anchor.start);
  };

  // Stats is the third layer (ENG-4455): on, it turns Live edit and Comments
  // off (comment mode included, so no markers are drawn beside it), asking
  // first about unsaved Live edit text, as Comments does.
  const toggleStats = (on) => {
    if (on && layers.source && workspace.dirty) {
      layerAfterSourceOffRef.current = 'stats';
      setSourceOffPrompt(true);
      return;
    }
    setLayer('stats', on);
  };

  const { exitMode: exitCommentMode, enterModeWhenReady: enterCommentModeWhenReady } = layer;
  // The Comments layer drives the comments chrome. Turned on (or restored on
  // open, once comments are available) it opens with the inbox and markers;
  // turned off it leaves comment mode and closes the inbox.
  const commentsActive = !!layers.comments && commentsEnabled;
  const [commentsActiveSeen, setCommentsActiveSeen] = useState(false);
  if (commentsActiveSeen !== commentsActive) {
    setCommentsActiveSeen(commentsActive);
    setCommentsOpen(commentsActive);
    if (commentsActive) {
      setFeedbackNotice('');
      setMarkersShown(true);
      setSidePanel('comments');
    } else {
      setSidePanel((current) => (current === 'comments' ? null : current));
      setTextSelection(null);
      setDraftAnchor(null);
      setPickIgnored(false);
      setExpandedCommentId(null);
    }
  }
  useEffect(() => {
    const enter = commentsActive && commentModeOnOpenRef.current;
    commentModeOnOpenRef.current = false;
    if (enter) enterCommentModeWhenReady?.();
    else if (!commentsActive) exitCommentMode();
  }, [commentsActive, exitCommentMode, enterCommentModeWhenReady]);
  // A viewer places no comments (ENG-5283). Comment mode can be on before the
  // list says so, or before a write is refused, so it goes off once it does.
  const commentsReadOnly = comments.capabilities?.canComment === false;
  useEffect(() => {
    if (commentsReadOnly) exitCommentMode();
  }, [commentsReadOnly, exitCommentMode]);

  const { refreshRepair, save: saveSource } = workspace;
  useEffect(() => {
    if (workspace.repair?.status !== 'queued') return undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const detail = await refreshRepair();
        if (!cancelled && detail?.repair?.status === 'queued') {
          timer = window.setTimeout(poll, 2500);
        }
      } catch {
        if (!cancelled) timer = window.setTimeout(poll, 5000);
      }
    };
    let timer = window.setTimeout(poll, 1200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [workspace.repair?.id, workspace.repair?.status, refreshRepair]);

  const markCommentsRead = comments.markRead;
  useEffect(() => {
    if (inboxOpen && comments.unreadCount > 0) markCommentsRead();
  }, [markCommentsRead, comments.unreadCount, inboxOpen]);

  const addressCommentWithAgent = async (thread) => {
    // With the "Ask for a change" bar, the comment is sent there as a message,
    // so its progress shows where every other change does, and comments sent
    // while one runs queue up behind it (ENG-4383).
    if (canQuickEdit && thread?.id) {
      if (quickEdit.runningThreadId === thread.id || quickEdit.queuedThreadIds.includes(thread.id)) return;
      const imageFiles = await threadImageFiles(thread, readCommentImage);
      // Not awaited: the bar shows the run, and the inbox follows it there.
      // A time comment on a video names its time and scenes, and its anchor
      // goes with the request so Anton re-cuts only that part (ENG-6072).
      // The server heads the request with the scope line; the local one is
      // for a hand-off to the chat that skips the server (images).
      const timeAnchor = isVideo ? parseTimeAnchor(thread.selector) : null;
      void quickEdit.send(commentFixMessage(thread, { scenes: video.scenes, scopedElsewhere: !!timeAnchor }), {
        images: imageFiles.map(imageAttachment),
        threadId: thread.id,
        ...(timeAnchor ? {
          anchor: anchorForRequest(timeAnchor),
          scopeLine: timeScopeLine(timeAnchor, video.scenes),
          scopeLabel: formatTimeRange(timeAnchor),
        } : {}),
      });
      return;
    }
    if (!onAddressWithAgent || repairBusy) return;
    setRepairBusy(true);
    setErr('');
    try {
      // Settle the target chat BEFORE the repair record exists. cowork-server
      // finishes a queued handoff only in a turn whose conversation matches the
      // id stored on it, so a repair minted against one chat and run in another
      // would stay queued forever. Inside a chat that's this chat; from the
      // artifacts list the host resolves the chat that created the artifact and
      // falls back to a fresh one.
      const targetConversationId = conversationId
        || (resolveRepairConversation ? await resolveRepairConversation(artifact) : '')
        || repairConversationId;
      const requested = await workspace.addressWithAgent({
        thread,
        conversationId: targetConversationId,
        // Normalized, folded and capped by the hook; the server reads
        // message, file and line, caps again and owns the prompt's size.
        previewErrors: diagnostics.errors,
      });
      if (requested) {
        // The thread's images go with the prompt, which names them in order
        // (ENG-4410).
        const imageFiles = await threadImageFiles(thread, readCommentImage);
        // The repair is reviewed here, so the viewer stays open and follows
        // the turn (ENG-4560).
        const restoreAgentChat = followAgentChat(targetConversationId);
        let started;
        try {
          started = await onAddressWithAgent({
            artifact,
            prompt: requested.prompt,
            repair: requested.repair,
            conversationId: targetConversationId,
            attachments: imageFiles.map(imageAttachment),
            inBackground: true,
          });
        } catch (startError) {
          restoreAgentChat();
          try { await workspace.cancelRepair(requested.repair.id); } catch { /* keep original error */ }
          throw startError;
        }
        if (started === false) {
          restoreAgentChat();
          await workspace.cancelRepair(requested.repair.id);
          // `false` has several causes (no provider, a project this user can't
          // run, a chat deleted meanwhile), so the message names none of them.
          setErr(t('viewer.agentCouldNotStart'));
        }
      }
    } catch (requestError) {
      if (requestError?.status === 422 && requestError?.detail?.repairId) {
        setBlockedBy(requestError.detail);
      } else {
        setErr(requestError?.message || t('viewer.sendToAgentFailed'));
      }
    } finally {
      setRepairBusy(false);
    }
  };

  const captureTextSelection = () => {
    if (!commentsOpen || !commentsEnabled) return;
    const selection = window.getSelection?.();
    const quote = selection?.toString().trim();
    const root = textContentRef.current;
    if (!quote || !root || !selection?.anchorNode || !root.contains(selection.anchorNode)) return;
    setTextSelection({
      type: 'text-quote',
      path: workspace.source?.path || artifact?.primary || '',
      quote: quote.slice(0, 500),
      revisionId: workspace.currentRevision?.id || null,
    });
  };

  const isText = isTextArtifact(artifact);
  const textExt = isText
    ? ((artifact?.ext || '').toLowerCase() || artifactExtension(actionPath))
    : '';

  /* A page previewed by URL (the desktop, and the web with draft links)
     shows in a frame this page can't read: sandboxed without same-origin
     access, and on the web on the draft host. Its HTML is read the way a
     text preview is, for the operator below: through the drafts route when
     the draft can carry the person's credential, else the desktop's file
     preview. Only once the operator first asks, so a page opened outside a
     call is read once, for its frame. */
  const readsPreviewSource = previewKind === 'static' && !!previewUrl
    && (draftPreviewUrl ? canFetchDraftWithCredentials(draftPreviewUrl, host.getApiOrigin()) : !host.isWeb);
  /* The page's HTML as read so far (`html`) and whether the read is still on
     its way (`reading`), for the page shown now: the first call starts the
     read. Null when the page needs none. */
  const previewSourceRef = useRef(null);
  useEffect(() => {
    previewSourceRef.current = null;
    if (!readsPreviewSource) return undefined;
    let cancelled = false;
    let source = null;
    const read = async () => (draftPreviewUrl ? loadArtifactDraftText(draftPreviewUrl) : previewArtifact(actionPath));
    previewSourceRef.current = () => {
      if (source) return source;
      source = { html: '', reading: true };
      read()
        .then((data) => {
          if (typeof data?.content === 'string') source.html = data.content;
        })
        .catch((error) => {
          // The operator then says no text of it can be read.
          if (!cancelled) diagnostic('renderer.cowork.components.artifact.ArtifactViewer', 'WARNING', 'artifact_screen_text_read_failed', error);
        })
        .finally(() => { source.reading = false; });
      return source;
    };
    return () => {
      cancelled = true;
      previewSourceRef.current = null;
    };
  }, [readsPreviewSource, previewUrl, draftPreviewUrl, actionPath]);

  /* What a voice call's operator reads of this artifact while it is open
     (lib/voice/screenArtifacts.js): its title, its type and the text it
     shows, read when the operator asks. */
  const onScreenRef = useRef(null);
  useInsertionEffect(() => {
    onScreenRef.current = { artifact, textPreview, previewDoc, textExt, video: isVideo ? video.snapshot : null };
  });
  // What a change asked for by voice needs (set where the ask bar's
  // controller is made, below): the call asks the way the bar does.
  const voiceChangeRef = useRef(null);
  useEffect(() => {
    if (!artifact) return undefined;
    return showArtifactOnScreen(() => {
      const { artifact: shown, textPreview: text, previewDoc: doc, textExt: ext, video: videoNow } = onScreenRef.current;
      if (!shown) return null;
      // A video has no text: the call hears where it is and what is selected,
      // so "change this part" means the part being watched (ENG-6072).
      if (videoNow) {
        const type = shown.type || (ext || artifactExtension(shown.path || '')).replace(/^\./, '');
        return { title: shown.title || shown.path?.split('/').pop() || '', type, text: '', video: videoNow() };
      }
      let visible = text?.content || '';
      if (!visible) {
        try { visible = iframeRef.current?.contentDocument?.body?.innerText || ''; } catch { visible = ''; }
      }
      if (!visible && doc) visible = htmlText(doc);
      const source = visible ? null : previewSourceRef.current?.();
      if (source) visible = htmlText(source.html);
      const type = shown.type || (ext || artifactExtension(shown.path || '')).replace(/^\./, '');
      return { title: shown.title || shown.path?.split('/').pop() || '', type, text: visible, reading: Boolean(source?.reading) };
    }, (request) => {
      const change = voiceChangeRef.current;
      if (!change?.can) return null;
      // Unsaved Live edit text: a change would land on top of it, which the
      // bar asks about first. The call can't, so it says so.
      if (change.dirty) throw new Error('This artifact has unsaved edits. Ask the user to save or discard them first.');
      // On a video, a request that starts with its time ("At 0:12–0:15: …")
      // carries that part as its anchor, as the bar's scope would.
      const anchor = onScreenRef.current?.video ? leadingTimeAnchor(request) : null;
      change.send(request, anchor ? { anchor } : undefined);
      return `Asked for the change to "${change.title}". Tell the user in a few words that it is being made, `
        + 'and they will see it in the preview.';
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifact?.path]);
  /* An inline artifact or widget shown here is live for the operator too
     (lib/voice/screenWidgets.js): its state, the page's text as read above,
     and its Submit, which goes the way the page's own does. */
  const inlineLive = shimmedPreview && isInlineArtifact(artifact);
  useEffect(() => {
    if (!inlineLive) return undefined;
    return showWidgetOnScreen(() => {
      const { artifact: shown, previewDoc: doc } = onScreenRef.current;
      if (!shown) return null;
      const html = doc || previewSourceRef.current?.()?.html || '';
      return { artifact: shown, html, onSubmit: onInlineSubmitRef.current ? submitFromViewer : null };
    });
  }, [inlineLive, submitFromViewer]);
  /*
   * With live apps on, a full-stack app shares through "Share with…" on its
   * card, and cowork-server refuses to publish one as a page, so the header
   * offers no page Share until it is published (it never is, unless that
   * happened before live apps were turned on).
   *
   * Nor where the server says it can't be published (`canPublish` false in
   * the workspace's or the card's capabilities), as it does for a widget
   * (ENG-4684): input collected in the chat, not a deliverable. A widget is
   * left out here too, for a server that does not send the capability yet.
   */
  const publishCapabilities = workspace.capabilities || artifact?.capabilities;
  const publishable = isPublishableArtifact(artifact)
    && !isWidgetArtifact(artifact)
    && publishCapabilities?.canPublish !== false
    && !(liveApps && isBackendArtifact && !pub.publishedUrl);
  const canManage = workspace.capabilities
    ? workspace.capabilities.canEdit !== false
    : artifact?.capabilities
      ? artifact.capabilities.canEdit !== false
      : !orgMode;
  // Unlike canManage, a client-side guess must never override the card's
  // server-sent role: a guessed reviewer would hide "Another member" on the
  // user's own artifact, and a guessed owner would hide it on a colleague's.
  // Server-sent workspace capabilities win; otherwise the card's (ENG-2979).
  // The owner is named once MindsHub answers for `ownerUserId` (ENG-4455).
  const authorship = useArtifactAuthorship(
    (workspace.capabilitiesFromServer ? workspace.capabilities : null) ?? artifact?.capabilities,
  );

  // Stats are for the owner of a published artifact only, and a public
  // website has none.
  const statsAvailable = !!pub.publishedUrl && canManage && hasViewerAnalytics(pub.accessMode);
  const statsOpen = statsAvailable && sidePanel === 'stats';
  const stats = useArtifactStats(artifact, { enabled: statsOpen });
  // The Stats layer drives the docked slot. It turns off when Stats stops
  // being available, so Stats does not come back and report itself unasked.
  const statsActive = !!layers.stats && statsAvailable;
  const [statsActiveSeen, setStatsActiveSeen] = useState(false);
  if (statsActiveSeen !== statsActive) {
    setStatsActiveSeen(statsActive);
    setSidePanel((current) => (statsActive ? 'stats' : current === 'stats' ? null : current));
  }
  useEffect(() => {
    if (statsActive) exitCommentMode();
    else if (layers.stats) setLayer('stats', false);
  }, [layers.stats, statsActive, exitCommentMode, setLayer]);
  // One event each time Stats opens, after its first successful load.
  const statsIdentity = artifactIdentity(artifact) || artifact?.id || '';
  const statsTrackedRef = useRef(null);
  useEffect(() => {
    if (!statsOpen) {
      statsTrackedRef.current = null;
      return;
    }
    if (statsTrackedRef.current === statsIdentity || !stats.data) return;
    statsTrackedRef.current = statsIdentity;
    trackArtifactStatsOpened({
      artifactId: statsIdentity,
      accessMode: pub.accessLoaded ? pub.accessMode : null,
      hasViews: (stats.data.total_views || 0) > 0,
    });
  }, [statsOpen, stats.data, statsIdentity, pub.accessLoaded, pub.accessMode]);

  // Image artifacts skip the HTML mount pipeline entirely (there's no server
  // dir to register for iframe serving) and load straight from the artifact's
  // serve URL — same CSP workaround as AttachmentThumbnail (fetch + blob:,
  // since a direct loopback <img src> is blocked). `withArtifactVersion` busts the
  // fetch on a content change or a manual reload, matching the iframe/text
  // cache-busting below. A Markdown document's own images key on the same
  // version (ArtifactViewerBody), so Reload fetches them again too
  // (`contentVersion`, above).
  // A page with files beside it downloads as a .zip; it also offers the page
  // alone (ENG-5509).
  const multiFile = useArtifactMultiFile(artifact, artifact?.mtime ?? 0);
  const isImage = isImageArtifact(artifact);
  // Hosted drafts are served by the authenticated drafts API. The serve
  // route is only available on desktop.
  const imageRawUrl = isImage && orgMode && draftPreviewUrl
    && canFetchDraftWithCredentials(draftPreviewUrl, host.getApiOrigin())
    ? new URL(draftPreviewUrl, host.getApiOrigin()).href
    : isImage ? artifactServeUrl(artifact) : '';
  const imageUrl = imageRawUrl
    ? withArtifactVersion(imageRawUrl, contentVersion)
    : '';
  const { src: imageSrc, failed: imageFailed } = useBlobImageSrc({ url: imageUrl || null });

  // Reset the painted flag whenever the mounted preview changes so the
  // placeholder reappears for the new content.
  const [paintedFor, setPaintedFor] = useState({ previewUrl, previewDoc });
  if (paintedFor.previewUrl !== previewUrl || paintedFor.previewDoc !== previewDoc) {
    setPaintedFor({ previewUrl, previewDoc });
    setIframeReady(false);
  }

  // Esc, the portal and the body-scroll lock of the modal live in <Modal>; the
  // column (SideColumn) has no Esc and no lock.

  // Mount the artifact when opened.
  //   - Text (.md/.txt/.csv): skip the iframe entirely and fetch the
  //     body via `/v1/artifacts/preview` so we can render it inline.
  //   - Static (HTML-only): server registers the parent dir under a
  //     token and returns a URL that serves the entry HTML; sibling
  //     assets resolve naturally because they share the URL prefix.
  //   - Proxy (backend+frontend): main hosts a loopback HTTP forwarder
  //     pointed at the artifact's backend port (read lazily from
  //     metadata.json on every request, so a restarted backend on a
  //     new port keeps working).
  const loadKey = `${artifact?.path}\n${artifact?.mtime}\n${actionPath}\n${hasPreviewSource}\n${disabledReason}\n${draftPreviewUrl}\n${isText}\n${textExt}\n${isImage}\n${isVideo}\n${liveAppView}\n${showDocumentPreview}\n${reloadNonce}\n${draftLinkEnabled}\n${orgMode}\n${publishedFrameAddress}`;
  // What the previous load showed goes as soon as an input changes; the
  // effect below then starts the next one.
  const [loadKeySeen, setLoadKeySeen] = useState('');
  if (loadKeySeen !== loadKey) {
    setLoadKeySeen(loadKey);
    setPreviewUrl('');
    setTextPreview(null);
    if (hasPreviewSource) {
      // An image, a video, a live app and a document load themselves.
      setLoading(isText || !(isImage || isVideo || liveAppView || showDocumentPreview));
      setErr('');
      setPreviewDoc('');
      setPreviewKind('');
      setPreviewFrameName(undefined);
      setBackendPort(null);
      setDraftLinkExpired(false);
      setPublishedFailure(null);
      setPublishedSessionEnded(false);
    } else {
      setErr(disabledReason || t('viewer.noLocalPath'));
    }
  }
  // The reset above is on screen before the effect's cleanup runs: a load that
  // settles in between must not write over it.
  const cancelLoadRef = useRef(/** @type {(() => void) | null} */ (null));
  useLayoutEffect(() => () => { cancelLoadRef.current?.(); }, [loadKey]);
  useEffect(() => {
    if (!artifact || !hasPreviewSource) return;
    publishedDeadlineRef.current = 0;
    let cancelled = false;
    cancelLoadRef.current = () => { cancelled = true; };
    const withCommentLayer = commentLayerRequestedRef.current;
    commentLayerMountedRef.current = withCommentLayer;
    if (isText) {
      const previewRequest = draftPreviewUrl
        ? loadArtifactDraftText(draftPreviewUrl, {
            // The same split the draft-HTML branch makes below, so a
            // data:/blob: or cross-origin draft renders here too instead of
            // failing only for text.
            withCredentials: canFetchDraftWithCredentials(draftPreviewUrl, host.getApiOrigin()),
            // Only the full body can be counted; the viewer gets the cut text.
            countRows: textExt === '.csv' ? countCsvRows : undefined,
          })
        : previewArtifact(actionPath);
      previewRequest
        .then((data) => {
          if (cancelled) return;
          if (!data || typeof data.content !== 'string') {
            throw new Error(t('viewer.noContent'));
          }
          setTextPreview({
            content: data.content,
            truncated: !!data.truncated,
            mime: data.mime || '',
            totalRows: Number.isInteger(data.total_rows) && data.total_rows >= 0 ? data.total_rows : null,
          });
        })
        .catch((e) => { if (!cancelled) setErr(draftPreviewErrorMessage(e)); })
        .finally(() => { if (!cancelled) setLoading(false); });
      return () => { cancelled = true; };
    }
    if (isImage || isVideo) {
      // The `imageSrc` hook above does its own fetch keyed on `imageUrl`, and
      // the video plays from its own URL (useVideoReview); nothing to mount
      // server-side for either.
      return () => { cancelled = true; };
    }
    if (liveAppView) {
      // Nothing to mount here: LiveAppPanel shows a running app from its own
      // address, or the notice, never the serve route's backend-less copy.
      return () => { cancelled = true; };
    }
    if (showDocumentPreview) {
      /* DocumentPreview fetches the file and renders it in its own frame. No
         preview URL or document is set and iframeRef stays unattached, so
         usePreviewDiagnostics and the comment bridge never see that frame. */
      return () => { cancelled = true; };
    }
    // Cache-buster for the iframe so a content change (or just reopening /
    // a manual reload) fetches fresh content instead of the webview's
    // first-loaded copy. Prefer the server's content `mtime` — it changes
    // only on a real edit — and fold in the per-open nonce + manual-reload
    // counter so reopens and the reload button always re-fetch.
    // Workspace saves explicitly bump reloadNonce below. Keeping the initial
    // revision response out of this key prevents a just-painted iframe from
    // being thrown away merely because editing metadata finished loading.
    const baseVersion = artifact?.mtime || openNonce;
    const cacheVersion = `${baseVersion}.${reloadNonce}`;
    // The page itself comes from the loader the inline chat card shares
    // (htmlPreviewSource.js): a signed draft link, a navigable draft URL, a
    // fetched srcdoc document, or the desktop mount by path. Text and images
    // took their own branches above, so only framed HTML reaches it.
    //
    // NOTE (ENG-931): the static mount deliberately does NOT adopt the
    // server's published URL. usePublish's open refresh() pulls the
    // authoritative published/access state from /artifacts/status, and an
    // adoption from this async callback's stale closure raced with it.
    const reading = new AbortController();
    let expiry = null;
    loadHtmlPreview({
      artifact,
      actionPath,
      hasActionPath,
      cacheVersion,
      withCommentLayer,
      draftLinkEnabled,
      signal: reading.signal,
      // A fullstack app in org mode shows from its artifact host, once published.
      publishedApp: orgMode ? { url: publishedFrameAddress } : null,
    })
      .then((source) => {
        if (cancelled) return;
        setPreviewKind(source.kind);
        setPreviewFrameName(source.frameName);
        const noteKind = source.awaitingPublish ? 'awaiting' : source.publishedFallback ? 'fallback' : '';
        setDraftNote(noteKind ? { for: `${artifact?.path}|${publishedFrameAddress}`, kind: noteKind } : null);
        // A published app's frame never takes a comment layer, so there is
        // none to reload for when comments open or Live edit closes.
        if (source.kind === 'published') commentLayerMountedRef.current = true;
        // previewUrl/previewDoc were both reset to '' at the top of this
        // effect, so setting one keeps them mutually exclusive.
        if (source.doc) setPreviewDoc(source.doc);
        else setPreviewUrl(source.url);
        if (source.port != null) setBackendPort(source.port);
        // Each signed draft link expires; then the viewer offers a reload.
        // A published app's token too, but its frame must not take input
        // after that, so the overlay comes up a margin before.
        if (source.expiresAt != null) {
          if (source.kind === 'published') {
            const left = publishedFrameLifetimeMs(source.expiresAt);
            publishedDeadlineRef.current = Date.now() + left;
            expiry = setTimeout(() => setPublishedSessionEnded(true), left);
          } else {
            expiry = setTimeout(() => setDraftLinkExpired(true), draftLinkLifetimeMs(source.expiresAt));
          }
        }
      })
      .catch(async (e) => {
        if (cancelled) return;
        // Links off reruns this effect, which then takes the srcdoc path.
        if (e?.stage === 'draft-link' && await withdrawDraftLinks(e.cause)) return;
        if (cancelled) return;
        setDraftNote(null);
        if (e?.port != null) setBackendPort(e.port);
        if (e?.stage === 'published' && e.reason) setPublishedFailure({ reason: e.reason, message: e.message });
        setErr(e?.message || t('viewer.loadFailed'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      reading.abort();
      clearTimeout(expiry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey]);

  // A change of a published app's access needs another kind of credential
  // (a link key or a token), so the frame loads again. The access loading
  // for the first time is no change: the frame already has the right one.
  const frameAccessRef = useRef(pub.accessMode);
  useEffect(() => {
    const previous = frameAccessRef.current;
    frameAccessRef.current = pub.accessMode;
    if (publishedFrameAddress && previous && pub.accessMode && previous !== pub.accessMode) {
      setReloadNonce((n) => n + 1);
    }
  }, [pub.accessMode, publishedFrameAddress]);

  // A timer runs late in a sleeping laptop or a throttled background tab, so
  // the deadline is checked again whenever the page comes back.
  useEffect(() => {
    const check = () => {
      const deadline = publishedDeadlineRef.current;
      if (deadline && Date.now() >= deadline) setPublishedSessionEnded(true);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);

  const { keepPlace, forgetPlace } = previewView;
  // Opening comments on a preview mounted before the key arrived is the one
  // time a reload is worth it: the user asked for the markers.
  useEffect(() => {
    if (!commentsOpen || !commentLayerRequested) return;
    if (!(previewUrl || previewDoc) || commentLayerMountedRef.current) return;
    // The page comes back on the slide the user was commenting on, or the
    // one they were editing when they came from Live edit.
    keepPlace(leftEditorViewRef.current);
    leftEditorViewRef.current = null;
    setReloadNonce((n) => n + 1);
  }, [commentsOpen, commentLayerRequested, previewUrl, previewDoc, keepPlace]);

  // Parse CSV → GFM pipe table once per loaded text. We cap at
  // CSV_PREVIEW_ROW_LIMIT data rows to keep the markdown renderer
  // snappy on large files.
  const csvPreview = useMemo(() => {
    if (!isText || textExt !== '.csv' || !textPreview?.content) return null;
    return summarizeCsvPreview(textPreview?.content, {
      truncated: textPreview?.truncated,
      totalRows: textPreview?.totalRows,
    });
  }, [isText, textExt, textPreview?.content, textPreview?.truncated, textPreview?.totalRows]);

  // Keep these callbacks above the early return: every render must execute
  // the same hook sequence.
  const reloadPreview = useCallback(() => {
    if (!hasPreviewSource) return;
    setIframeReady(false);
    setReloadNonce((n) => n + 1);
  }, [hasPreviewSource]);

  // Keeping the place across a reload the viewer makes after a change
  // (ENG-4383): a save, a quick edit, an agent's change, the preview check,
  // the comment layer arriving. The preview goes back to the slide it was
  // on, or, with Live edit on, to the one the editor is on, since that is
  // where the user was working. The user's own Reload (the ⋯ menu) starts
  // the page over, as a reload in a browser would.
  const editorViewRef = useRef(null);
  const onEditorView = useCallback((view) => { editorViewRef.current = view; }, []);
  useEffect(() => { editorViewRef.current = null; }, [artifact?.id, artifact?.path]);
  const sourceOnRef = useRef(false);
  const keepTyping = useTypingKeptOnReload(iframeRef, iframeReady);
  const keepPreviewPlace = useCallback(() => {
    keepTyping();
    keepPlace(sourceOnRef.current ? editorViewRef.current : null);
  }, [keepPlace, keepTyping]);
  const reloadKeepingPlace = useCallback(() => {
    keepPreviewPlace();
    reloadPreview();
  }, [keepPreviewPlace, reloadPreview]);
  const onReload = useCallback(() => {
    forgetPlace();
    reloadPreview();
  }, [forgetPlace, reloadPreview]);
  // Opened from a live inline card: its first document restores the place
  // the card was at. Once per request and mount: an unmount drops the kept
  // place (usePreviewView), so StrictMode's second mount applies it again.
  const appliedViewRequestRef = useRef(null);
  useEffect(() => () => { appliedViewRequestRef.current = null; }, []);
  useEffect(() => {
    if (!viewRequest?.view || appliedViewRequestRef.current === viewRequest) return;
    appliedViewRequestRef.current = viewRequest;
    keepPlace(viewRequest.view);
  }, [viewRequest, keepPlace]);
  // Content that changed elsewhere (the host reports a new mtime) reloads
  // the preview through its new version: that keeps the place too. A layout
  // effect: usePreviewView forgets the place in an effect of the same commit.
  const mtimeRef = useRef({ key: '', mtime: null });
  useLayoutEffect(() => {
    const key = `${artifact?.id || ''}:${artifact?.path || ''}`;
    const mtime = artifact?.mtime ?? null;
    const previous = mtimeRef.current;
    mtimeRef.current = { key, mtime };
    if (previous.key === key && previous.mtime !== null && mtime !== previous.mtime) keepPreviewPlace();
  }, [artifact?.id, artifact?.path, artifact?.mtime, keepPreviewPlace]);

  const saveWorkspace = useCallback(async (...args) => {
    const saved = await saveSource(...args);
    if (saved) reloadKeepingPlace();
    return saved;
  }, [reloadKeepingPlace, saveSource]);

  // The agent's preview check (ENG-4207): while this viewer shows an iframe
  // preview, a check for its slug reloads it here and reports what it saw.
  // Not gated on previewUrl/previewDoc: a reload clears both for a moment,
  // and the check must not lose its viewer to its own reload. Live apps,
  // documents, images and text have no diagnostics to report, so a check for
  // them answers "unavailable", and so does a published app (below).
  const framedPreview = hasPreviewSource && !isImage && !isVideo && !isText && !showDocumentPreview && !liveAppView;
  // A quick edit's reloads (its preview check, the applied edit, its Undo)
  // cover the preview while it reloads instead of flashing it blank
  // (usePreviewReloadTransition). Other reloads stay as they were.
  const previewReload = usePreviewReloadTransition({
    enabled: framedPreview,
    iframeReady,
    hold: previewView.whenRestored,
  });
  const reloadCovered = previewReload.reload;
  // The saved content changed: the preview reloads and the host hears of it, in
  // one render, behind the cover. If the pane unmounts before that, only the
  // lists hear of it: the host's onChange would reopen the viewer (reportChange).
  const reloadChanged = (card) => {
    const changed = () => ({ ...card, mtime: Date.now() / 1000 });
    void reloadCovered(() => {
      reloadKeepingPlace();
      reportChange(changed());
    }, () => noteArtifactChanged(changed()));
  };
  const reloadPreviewSmoothly = useCallback(() => {
    void reloadCovered(reloadKeepingPlace);
  }, [reloadKeepingPlace, reloadCovered]);
  usePreviewCheckTarget({
    slug: artifact?.slug || artifactFolder.split(/[\\/]/).filter(Boolean).pop() || '',
    // A published app's frame sends no diagnostics, and a reload would only
    // mint a new token and report "clean". Decided by the artifact, not by
    // previewKind, which is empty while each load fetches its credential.
    enabled: framedPreview && !(orgMode && isBackendArtifact),
    reload: reloadPreviewSmoothly,
    iframeReady,
    errors: diagnostics.errors,
  });

  // The chat the viewer sits in, when it does: the bar mirrors the agent's
  // reply to a message it handed to that chat from the same task state the
  // transcript renders (no second stream). Another chat's messages are not it.
  const inChatTranscript = useChatTranscript();
  // Outside a chat (the Artifacts page) the viewer stays open when it hands a
  // message to the artifact's chat, and follows that chat's transcript from
  // the app's task state instead (ENG-4560).
  const [agentChatId, setAgentChatId] = useState(null);
  const agentChatIdRef = useRef(agentChatId);
  useInsertionEffect(() => {
    agentChatIdRef.current = agentChatId;
  });
  const handedOffTranscript = useConversationTranscript(inChatTranscript ? null : agentChatId);
  const transcripts = useConversationTranscripts();
  const transcriptsRef = useRef(transcripts);
  useInsertionEffect(() => {
    transcriptsRef.current = transcripts;
  });
  // Follow chat `id` from here on; the returned function puts back the one
  // followed before, for a send that did not start.
  const followAgentChat = (id) => {
    if (inChatTranscript || !id) return () => {};
    const before = agentChatIdRef.current;
    agentChatIdRef.current = String(id);
    setAgentChatId(String(id));
    return () => {
      agentChatIdRef.current = before;
      setAgentChatId(before);
    };
  };
  const chatTranscript = inChatTranscript || handedOffTranscript;
  const chatMessages = chatTranscript
    && (!conversationId || String(chatTranscript.conversationId || '') === String(conversationId))
    ? chatTranscript.messages
    : null;

  // A turn in this chat may change the artifact (a bar message the agent took
  // over, or any other turn). When one ends, ask for the head revision once:
  // if it moved since the turn began, show the new content (behind the reload
  // cover) and refresh the revision line, or, over unsaved editor text, say
  // so instead of reloading. The signal is the chat's own live row, so
  // nothing polls.
  const chatLive = !!chatMessages?.some((m) => m?.role === '_streaming');
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const turnWatchRef = useRef({ live: chatLive, startHead: null });
  // A change to a published artifact from the bar is reviewed before it goes
  // live (ENG-4409): the comparison opens with Publish this change, Keep as
  // draft and, for a direct edit, Undo. Desktop only: MindsHub mode
  // autopublishes, and has no Update to offer.
  const reviewsPublish = !!pub.publishedUrl && !pub.orgMode && canManage && publishable && hasActionPath;
  // The bar handed a message to this chat, so the turn that ends next is the
  // one that made its change.
  const handedOffRef = useRef(false);
  const latestRef = useRef({});
  useInsertionEffect(() => {
    latestRef.current = { workspace, artifact, pub, reviewsPublish };
  });
  useEffect(() => {
    const watch = turnWatchRef.current;
    if (chatLive && !watch.live) watch.startHead = workspace.currentRevision?.id || null;
    if (!chatLive && watch.live) {
      const startHead = watch.startHead;
      const handedOff = handedOffRef.current;
      handedOffRef.current = false;
      void (async () => {
        let head;
        try {
          const { workspace: ws, artifact: card } = latestRef.current;
          const data = await loadArtifactRevisions(card, ws.source?.path || null);
          head = data?.revisions?.[0]?.id || null;
        } catch {
          return;
        }
        const { workspace: ws, artifact: card } = latestRef.current;
        // Unchanged, or already shown (an applied quick edit refreshed it).
        if (!head || head === startHead || head === (ws.currentRevision?.id || null)) return;
        if (ws.dirty) {
          setChangedElsewhere(true);
          return;
        }
        reloadChanged(card);
        try { await ws.load(); } catch { /* the preview shows the change either way */ }
        const { pub: publication, reviewsPublish: reviews } = latestRef.current;
        if (handedOff && reviews && startHead) {
          void publication.refresh?.();
          await ws.reviewPublish?.(startHead, head);
        }
      })();
    }
    watch.live = chatLive;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatLive]);
  const reloadChangedElsewhere = () => {
    setChangedElsewhere(false);
    reloadChanged(artifact);
    void workspace.load().catch(() => {});
  };
  // The bar's model and effort, picked with the composer's own picker and
  // catalog. Effort null is "no pick": medium where the model offers it.
  const modelPicker = useModelPickerContext();
  // The last pick outlives a close; one the model list no longer offers (signed
  // out, another account) falls back to the router. A pick is the picker's
  // model object ({ id, name }), as MODEL_ROUTER is.
  const [barModel, setBarModel] = useState(() => {
    const pick = viewerSession.barPick();
    const id = pick?.model?.id;
    return id && (modelPicker?.models || []).some((m) => m?.id === id) ? pick.model : MODEL_ROUTER;
  });
  const [barEffort, setBarEffort] = useState(() => (barModel !== MODEL_ROUTER ? viewerSession.barPick()?.effort ?? null : null));

  // Quick edits (ENG-4227): offered in Preview to whoever can edit, when the
  // server turned them on. A document (a PDF, Word, Excel or PowerPoint file)
  // is no exception (ENG-4687): its workspace says whether its edits run in
  // place (`quickEditDirect`) or go to the chat, as for a web page.
  // A video is the exception (ENG-6072): it has no editable source, so its
  // workspace answers "not source-editable" and grants no quick edits, yet a
  // change request on it goes to Anton through the same route. Whoever may
  // edit it gets the bar.
  const canQuickEdit = isVideo
    ? hasPreviewSource && workspace.capabilities?.canEdit !== false && artifact?.capabilities?.canEdit !== false
    : workspace.capabilities?.canQuickEdit === true && workspace.capabilities?.canEdit !== false;
  // The chat the artifact belongs to, chosen the way a comment repair chooses
  // it: this chat, else the one that made the artifact.
  const resolveArtifactConversation = async () => conversationId
    || (resolveRepairConversation ? await resolveRepairConversation(artifact) : '')
    || '';
  // Sends a prompt to the artifact's chat in the background and follows that
  // chat here. `handOff` marks the next turn as the bar's change, which a
  // published artifact reviews before it goes live; a deck copy makes a new
  // file and changes nothing here, so it isn't one.
  const sendInArtifactChat = async (prompt, images = [], { recount, onTarget, handOff = false } = {}) => {
    if (!onAddressWithAgent) return false;
    const target = (await resolveArtifactConversation()) || repairConversationId;
    // The chat followed until now may not be this one: count the prompt's
    // earlier copies in the chat it goes to.
    if (!inChatTranscript && target) {
      recount?.(countUserPrompts(transcriptsRef.current?.(target)?.messages, prompt));
    }
    if (target) onTarget?.(target);
    const restoreAgentChat = followAgentChat(target);
    if (handOff) handedOffRef.current = true;
    let started = false;
    try {
      started = await onAddressWithAgent({
        artifact, prompt, conversationId: target, attachments: images, inBackground: true,
      });
    } finally {
      if (started === false) {
        if (handOff) handedOffRef.current = false;
        restoreAgentChat();
      }
    }
    return started !== false;
  };
  // Comments the bar resolved by applying their fix, so an Undo reopens them.
  const resolvedByEditRef = useRef(new Set());
  const quickEdit = useQuickEdit(artifact, {
    enabled: canQuickEdit,
    // Without a decisions model every message goes to the chat. An older
    // server that sends no flag edits directly, as it did before the flag.
    direct: isVideo || workspace.capabilities?.quickEditDirect !== false,
    headRevisionId: workspace.currentRevision?.id || null,
    resolveConversation: async () => (await resolveArtifactConversation()) || null,
    // Same send the comment repair uses, with a fresh chat as the last resort.
    // Outside a chat the turn runs in that chat without leaving this page.
    continueInChat: (prompt, images = [], extra = {}) => sendInArtifactChat(prompt, images, { ...extra, handOff: true }),
    countInChat: (prompt) => countUserPrompts(chatMessages, prompt),
    picks: () => {
      const { model, reasoningEffort } = sendablePicks(
        barModel?.id,
        pickedEffort({ model: barModel, effort: barEffort, modelMeta: modelPicker?.modelMeta }),
      );
      return { model, reasoningEffort };
    },
    // As after a Source save: the host hears of the new content (its card
    // and any URL it derives), and the preview reloads in the same render.
    onApplied: async ({ previewFresh = false, edit = null } = {}) => {
      // The server keeps the edit (or its undo) in the chat's quick-edit card;
      // the open chat fetches it again to show it.
      if (conversationId) requestConversationRefresh(conversationId);
      const loading = workspace.load().catch(() => { /* the preview shows the change either way */ });
      // The edit's own preview check already reloaded the preview after its
      // last write: a second reload would only flash the same page.
      if (!previewFresh) {
        // Not awaited: the bar is free again while the cover fades.
        reloadChanged(artifact);
      }
      await loading;
      if (!reviewsPublish) return;
      // The draft is now ahead of the published page (or, after an undo, may
      // be level with it again): the Share control learns which.
      void pub.refresh();
      if (edit?.previousRevisionId && edit.revisionId) {
        await workspace.reviewPublish?.(edit.previousRevisionId, edit.revisionId, { replyId: edit.replyId });
      }
    },
    onStale: () => { void workspace.load(); },
    // A comment sent to the bar (Address with agent) is resolved once the
    // edit made for it is applied, as the agent's repair resolved it, and
    // opened again if that edit is undone. Only a comment still open is
    // resolved, and only one resolved this way is reopened.
    onThreadAddressed: (threadId) => {
      const thread = comments.threads.find((item) => item.id === threadId);
      if (!thread || thread.status === 'resolved' || thread.status === 'dismissed') return;
      resolvedByEditRef.current.add(threadId);
      void setCommentStatus(threadId, 'resolved');
    },
    onThreadReopened: (threadId) => {
      if (!resolvedByEditRef.current.delete(threadId)) return;
      // Dismissed or reopened by hand since: the person's choice stands.
      const thread = comments.threads.find((item) => item.id === threadId);
      if (thread?.status !== 'resolved') return;
      void setCommentStatus(threadId, 'open');
    },
  });
  // "Insert clip" on a video (ENG-6075): the moment or range it goes at, while
  // the dialog is open. The insert is a change request with that anchor and
  // the clip, which Anton applies by re-cutting the video.
  const [clipRange, setClipRange] = useState(null);
  const canInsertClip = isVideo && hasPreviewSource && canQuickEdit;
  const insertClip = (clip) => {
    const request = clipRange ? video.clipInsertRequest(clipRange, clip) : null;
    if (request) void quickEdit.send(request.message, request.options);
  };
  // A sound lane's change (ENG-6108): a request like the bar's, scoped to its track.
  const sendSoundRequest = (kind, data) => {
    const request = video.soundRequest(kind, data);
    if (request) void quickEdit.send(request.message, request.options);
  };
  const voiceChangeTitle = artifact?.title || artifact?.path?.split('/').pop() || '';
  const quickEditSend = quickEdit.send;
  const workspaceDirty = !!workspace.dirty;
  useEffect(() => {
    voiceChangeRef.current = { can: canQuickEdit, dirty: workspaceDirty, send: quickEditSend, title: voiceChangeTitle };
  }, [canQuickEdit, workspaceDirty, quickEditSend, voiceChangeTitle]);

  // The publish review's choices (ENG-4409). Publish this change re-publishes
  // the draft to the same link with the same access (usePublish update), then
  // says "Published" for a moment. Keep as draft closes it, leaving the
  // header's "Unshared changes" and the Share dialog's Update. Undo is the
  // bar's own, offered while that edit is still the one to undo.
  const [publishReviewFailed, setPublishReviewFailed] = useState(false);
  const [changePublished, setChangePublished] = useState(false);
  const reviewingPublish = workspace.comparison?.kind === 'publish';
  const [comparisonSeen, setComparisonSeen] = useState(workspace.comparison);
  if (comparisonSeen !== workspace.comparison) {
    setComparisonSeen(workspace.comparison);
    setPublishReviewFailed(false);
  }
  useEffect(() => {
    if (!changePublished) return undefined;
    const timer = setTimeout(() => setChangePublished(false), PUBLISHED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [changePublished]);
  // "Published" goes in the bar's thread, where the change it puts live was
  // asked for, with the revision the page now shows; the notice above the
  // preview only where there is no bar.
  const announcePublished = () => {
    const number = workspace.currentRevision?.number;
    if (canQuickEdit) {
      quickEdit.note(Number.isFinite(number)
        ? t('viewer.publishedRevisionNote', { number })
        : t('viewer.publishedNote'));
    } else {
      setChangePublished(true);
    }
  };
  const reviewReplyId = reviewingPublish ? workspace.comparison.review?.replyId || null : null;
  const reviewReply = reviewReplyId ? quickEdit.messages.find((m) => m.id === reviewReplyId) : null;
  const publishReview = reviewingPublish ? {
    busy: pub.phase === 'updating' || !!reviewReply?.undoing,
    error: (publishReviewFailed && pub.error) || reviewReply?.undoError || '',
    onPublish: async () => {
      setPublishReviewFailed(false);
      if (await pub.update()) {
        workspace.setComparison(null);
        announcePublished();
      } else {
        setPublishReviewFailed(true);
      }
    },
    onKeepDraft: () => {
      workspace.setComparison(null);
      void pub.refresh();
    },
    onUndo: reviewReplyId && quickEdit.undoableId === reviewReplyId && !quickEdit.running
      ? async () => {
        if (await quickEdit.undo(reviewReplyId)) workspace.setComparison(null);
      }
      : undefined,
  } : null;

  // Changes not shared yet (ENG-4595): the draft has moved past the live
  // page. Opening the artifact shows them against the shared version, with
  // Publish changes and Keep as draft, once per open; the header's "Unshared
  // changes" opens the same review again. The shared version is the one the
  // workspace load names (`publishedRevision`).
  const unsharedFrom = workspace.publishedRevision?.id || null;
  const unsharedTo = workspace.currentRevision?.id || null;
  const canReviewUnshared = canManage && publishable
    && !!pub.publishedUrl && !!pub.modified
    && !!unsharedFrom && !!unsharedTo && unsharedFrom !== unsharedTo;
  const reviewUnshared = useCallback(() => {
    if (!canReviewUnshared || workspace.comparison) return;
    void workspace.reviewPublish(unsharedFrom, unsharedTo, { unshared: true });
  }, [canReviewUnshared, unsharedFrom, unsharedTo, workspace]);
  // The artifact whose review has shown this open: once per open, so keeping
  // the draft (or a quick edit's own review) never brings it back by itself.
  const unsharedShownRef = useRef('');
  const unsharedKey = artifactIdentity(artifact) || artifact?.path || '';
  useEffect(() => {
    if (!unsharedKey) unsharedShownRef.current = '';
  }, [unsharedKey]);
  useEffect(() => {
    if (!canReviewUnshared || !unsharedKey || unsharedShownRef.current === unsharedKey) return;
    // Not over something already on screen, a running edit or unsaved text.
    if (workspace.comparison || quickEdit.running || workspace.dirty) return;
    unsharedShownRef.current = unsharedKey;
    reviewUnshared();
  }, [canReviewUnshared, unsharedKey, workspace.comparison, workspace.dirty, quickEdit.running, reviewUnshared]);

  // What the revision bar says about the published page: how many saved
  // revisions it is behind, and Publish changes to catch it up. Read from the
  // revision the server names as live (`publishedRevision`), so it holds on
  // every deployment, including org mode, where `pub.modified` is never set
  // because autopublish is meant to follow every change. A publish that is
  // slow or failed would otherwise leave the bar saying "Up to date".
  const unpublished = canManage && publishable && !!pub.publishedUrl
    ? unpublishedChanges({ head: workspace.currentRevision, live: workspace.publishedRevision, revisions: workspace.revisions })
    : null;
  const publishChanges = async () => {
    if (await pub.update()) {
      announcePublished();
      // The live revision is the workspace load's to name again.
      if (!workspace.dirty) void workspace.load().catch(() => {});
    }
  };

  // Live edit (`source`): the code editor, in the preview's place at any
  // width. Turning it off with unsaved text asks first.
  // A document (ENG-4687) has no text to edit: its source is binary, and a
  // text file an older server sends beside it isn't the document.
  const canSource = !compact && !!workspace.source && !workspace.source.binary && !documentType
    && workspace.capabilities?.canEdit !== false;
  const sourceOn = layers.source && canSource;
  const manualViewport = isMobile && framedPreview && !sourceOn && !commentsOpen && !statsOpen ? viewport : 'phone';
  const mobileStyle = useMobilePreview(iframeRef, manualViewport, iframeReady);
  // A page cut off in the frame with nothing to scroll is fitted to it.
  const previewFit = usePreviewFit(iframeRef, {
    enabled: shimmedPreview && manualViewport === 'phone',
    resetKey: previewUrl || previewDoc,
  });
  useInsertionEffect(() => {
    sourceOnRef.current = sourceOn;
  });
  // Leaving Live edit for Comments, Stats or the plain preview (ENG-4455):
  // the preview goes to where the editor was, so the user stays on the slide
  // they were working on. The preview can only take a place as it loads, so
  // it reloads behind the cover, unless the comment layer is about to reload
  // it anyway, which then lands there. Nothing reloads when the editor is
  // where the preview already is.
  const wasSourceOnRef = useRef(sourceOn);
  // A layout effect: the reload for the comment layer reads the place left
  // here in an effect of the same commit.
  useLayoutEffect(() => {
    const was = wasSourceOnRef.current;
    wasSourceOnRef.current = sourceOn;
    if (!was || sourceOn || !framedPreview) return;
    const view = editorViewRef.current;
    if (!view) return;
    const editorAt = JSON.stringify(normalizePreviewView({ ...view, type: 'view' }));
    if (editorAt === JSON.stringify(previewView.view)) return;
    if (layers.comments && commentLayerRequested && !commentLayerMountedRef.current) {
      leftEditorViewRef.current = view;
      return;
    }
    // Comments asked for Comment mode on the page this reload replaces.
    const commentMode = layers.comments;
    void previewReload.reload(() => {
      if (commentMode) layer.enterModeOnNextLoad?.();
      keepPlace(view);
      reloadPreview();
    });
  // Only on Live edit going off; the rest is read as it is then.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceOn]);
  const setSourceLayer = (on) => {
    if (!on && workspace.dirty) {
      setSourceOffPrompt(true);
      return;
    }
    setLayer('source', on);
  };
  // `workspace.mode` and `setMode`, for the callers that still speak modes:
  // 'edit' is Source on, 'review' Comments on, 'preview' neither.
  const viewerMode = sourceOn ? 'edit' : (commentsOpen ? 'review' : 'preview');
  const setViewerMode = (mode) => {
    if (mode === 'edit') setLayer('source', true);
    else if (mode === 'review') setLayer('comments', true);
    else {
      setSourceLayer(false);
      setLayer('comments', false);
    }
  };
  const workspaceView = { ...workspace, mode: viewerMode, setMode: setViewerMode };

  /* Closing resets the workspace, which drops Edit text that was never saved,
     so the Close button, Esc and the backdrop ask first while there is some.
     The text stays unsaved until a save's reply arrives, so a close during a
     save asks too, with the prompt for a save in flight. `then` runs once the
     viewer has closed (Open chat's way out), so not if the person stays. */
  const closeThen = (then) => {
    if (workspace.dirty) {
      setClosePrompt({ key: workspace.status === 'saving' ? CLOSE_PROMPTS.saving : CLOSE_PROMPTS.unsaved, then });
      return;
    }
    onClose?.();
    then?.();
  };
  // Modal hands its own argument to onClose; a plain close runs nothing after.
  const requestClose = () => closeThen(null);
  // The host's way out (Esc, the backdrop, another card) goes through the same
  // guard. A stable wrapper is registered once; it calls the latest closeThen,
  // which reads workspace.dirty at call time.
  const leaveRef = useRef(closeThen);
  useInsertionEffect(() => {
    leaveRef.current = closeThen;
  });
  const registerLeaveRef = useRef(registerLeave);
  useInsertionEffect(() => {
    registerLeaveRef.current = registerLeave;
  });
  useEffect(() => {
    const register = registerLeaveRef.current;
    register?.((then) => leaveRef.current(then));
    return () => register?.(null);
  }, []);
  // The rail's Open chat: the chat this artifact was made in, with the
  // artifact docked beside it where the column leaves the chat in sight.
  // None in the chat's own column.
  const openChatAction = useOriginChatAction({
    artifact,
    open: variant === 'modal',
    conversationId,
    close: closeThen,
    dock: compact ? undefined : () => ({ view: previewView.view }),
  });
  const chats = useContext(OriginChatContext);

  // A slide deck's Export (PDF, PowerPoint, Google Slides).
  const deckExport = useDeckExport({
    artifact,
    workspace,
    iframeRef,
    chatLive,
    canStartCopy: Boolean(onAddressWithAgent),
    startCopy: (prompt, extra) => sendInArtifactChat(prompt, [], extra),
    countInChat: (prompt) => countUserPrompts(chatMessages, prompt),
    copies: deckCopies,
  });
  if (!artifact) return null;

  // The bar's "Open in chat" after it handed a message to a chat. In a chat,
  // closing the modal shows it. Outside one, the chat opens with the artifact
  // docked beside it; with no host for that, the page's own handler.
  const handedOffChatId = chatTranscript?.conversationId || agentChatId;
  let openHandedOffChat = null;
  if (!inChatTranscript && agentChatId) {
    if (chats) {
      openHandedOffChat = () => closeThen(() => (compact
        ? chats.open(String(handedOffChatId))
        : chats.open(String(handedOffChatId), { dock: { artifact, view: previewView.view } })));
    } else if (onOpenConversation) {
      openHandedOffChat = () => onOpenConversation(handedOffChatId);
    }
  }
  const barOpenChat = side ? onShowChat : (openHandedOffChat || onClose);

  const title = shownTitle || artifact.title || artifact.path?.split('/').pop();
  const isPublished = !!pub.publishedUrl;

  // Open the local file only when the file is actually on this machine
  // (Electron + loopback server). When the desktop app points at a REMOTE
  // server, or in web, the path is on the server box, so we fall back to
  // the HTTP serve/published URL.
  const canOpenLocalFile = host.isElectron && host.isLocalApiOrigin();

  // Open the artifact's containing folder in the OS file manager.
  const onOpenFolder = async () => {
    if (!canOpenLocalFile) return;
    try {
      const res = await host.openPath(artifactFolder || actionPath);
      if (res && res.ok === false) setErr(res.reason || t('viewer.openFolderFailed'));
    } catch (e) {
      setErr(e?.message || t('viewer.openFolderFailed'));
    }
  };

  // Open the local file / served preview (HTML → default browser, other
  // types → their default app). Handles backend artifacts + the web shell.
  const onOpenOS = async () => {
    if (isBackendArtifact && canOpenLocalFile) {
      if (!backendPort) {
        setErr(t('viewer.portNotReady'));
        return;
      }
      try { await host.openExternal(`http://127.0.0.1:${backendPort}`); }
      catch (e) { setErr(e?.message || t('viewer.openFailed')); }
      return;
    }
    if (!canOpenLocalFile) {
      const rel = artifact?.serveUrl || '';
      const url = rel
        ? (rel.startsWith('http') ? rel : `${host.getApiOrigin()}${rel}`)
        : (pub.publishedUrl || '');
      if (url) {
        try { await host.openExternal(url); }
        catch (e) { setErr(e?.message || t('viewer.openFailed')); }
        return;
      }
      setErr(t('viewer.remoteNoUrl'));
      return;
    }
    if (!hasActionPath) {
      setErr(disabledReason || t('viewer.noLocalPath'));
      return;
    }
    try {
      const result = await host.openPath(actionPath);
      if (result && result.ok === false) throw new Error(result.reason || t('viewer.openArtifactFailed'));
    } catch (e) {
      setErr(e?.message || t('viewer.openFailed'));
    }
  };

  // A running live app's own address; the controls that call this show only
  // while there is one.
  const onOpenLiveApp = async () => {
    try { await host.openExternal(liveAppAddress); }
    catch (e) { setErr(e?.message || t('viewer.openFailed')); }
  };

  // Launch asks the agent in a chat of the app's project, which launches it
  // behind the usual card, and the chat is shown.
  const onLaunchLiveApp = async () => {
    try {
      const started = await onAddressWithAgent({ artifact, prompt: launchLiveAppPrompt(artifact), conversationId });
      if (started === false) setErr(t('viewer.agentCouldNotLaunch'));
      else showChat?.();
    } catch (e) {
      setErr(e?.message || t('viewer.askLaunchFailed'));
    }
  };

  // "Open this artifact in a browser tab", for the control beside the mode
  // tabs, which org mode keeps too. No raw window.open fallback:
  // host.openExternal is what restricts the agent-writable URL to
  // http(s)/mailto, so a failure is reported instead of bypassing it.
  //
  // Preference order: the published URL is what the artifact *is* and what a
  // person would share; the served URL is desktop's local HTTP view; the
  // authenticated draft URL is org mode's route to an artifact nobody has
  // published yet. A live app has one address, where it runs; a copy of its
  // page anywhere else has no backend.
  const browserTabTarget = liveAppView
    ? liveAppAddress
    : pub.publishedUrl || artifact?.serveUrl || draftPreviewUrl || '';
  // ...but only `publishedUrl` carries its own origin; the server returns
  // `serveUrl` and `draftUrl` origin-relative. Web tolerates that because
  // `window.open` resolves against the page, and desktop no longer reaches
  // here with a relative value at all (see `onOpenInBrowserTab` below).
  // Absolutized anyway, through the same helper the draft-preview path above
  // uses, so the value means one thing on both shells: a relative URL handed
  // to `shell.openExternal` opens nothing and reports success (ENG-2847).
  const browserTabUrl = !browserTabTarget || isAbsoluteArtifactPreviewUrl(browserTabTarget)
    ? browserTabTarget
    : `${host.getApiOrigin()}${browserTabTarget}`;

  // Org web, unpublished: the authenticated draft URL cannot open in a tab (the
  // tab carries no bearer), so open a fresh signed link instead, in a tab
  // opened inside the click (host.openPendingTab), where popup blockers allow
  // it. A failure is shown next to the preview, never in its place, and only
  // while the same artifact is open.
  const openDraftLinkInTab = async (ref) => {
    const clicked = artifact;
    setTabError('');
    const tab = host.openPendingTab();
    if (!tab) {
      setTabError(t('viewer.popupBlocked'));
      return;
    }
    try {
      const url = draftLinkUrl(await createDraftLink(ref.projectRef, ref.artifactId));
      if (!tab.navigate(url)) throw new RefusedDraftLink();
    } catch (e) {
      tab.close();
      await withdrawDraftLinks(e);
      if (mountedRef.current && isSameArtifact(artifactRef.current, clicked)) {
        setTabError(draftPreviewErrorMessage(e, t('viewer.openInBrowserFailed')));
      }
    }
  };

  // An unpublished draft the preview opens by link opens by link in a tab
  // too. A live app opens where it runs, a backend artifact with an action
  // path previews through its own runtime, and a card without a full identity
  // cannot ask for a link: these keep the old route. So do text, images and
  // Office and PDF files, whose own previews set their tab rules.
  const draftLinkRef = !isPublished && !liveAppView && draftLinkEnabled
    && !isText && !isImage && !isVideo && !documentType && !(isBackendArtifact && hasActionPath)
    ? artifactWorkspaceRef(artifact)
    : null;

  // On desktop an unpublished artifact CANNOT be opened over the served URL,
  // however well-formed it is: the loopback server requires a bearer token
  // (`require_auth` defaults on in local tenancy), and main injects that token
  // into this window's own session only (`app.ts` webRequest). shell.openExternal
  // launches a separate browser process, which carries no such header and gets
  // 401. The local file needs no credential, so hand it to the OS instead —
  // the same route the header's Open button takes. `onOpenOS` already owns
  // the fullstack-backend and missing-path cases, so delegate rather than
  // restate them.
  //
  // Published stays on openExternal: that URL is public, absolute, and the
  // thing a person actually wants a tab of. Org/web has no local file, so it
  // stays on the URL too.
  //
  // NOT `draftNavigationIsAuthorized` (ENG-2818), despite the matching shape:
  // that answers whether a navigation *inside this window* is authorized, and
  // it is true here — main's header injection covers the app's own requests.
  // This control leaves the window entirely, which is the one case that
  // injection does not reach.
  const onOpenInBrowserTab = () => {
    if (!isPublished && canOpenLocalFile && !liveAppView) return onOpenOS();
    if (draftLinkRef) return openDraftLinkInTab(draftLinkRef);
    if (!browserTabUrl) return;
    host.openExternal(browserTabUrl).catch(() => {
      setErr(t('viewer.openInBrowserFailed'));
    });
  };

  // Universal "save to disk" — type-agnostic stream with
  // Content-Disposition: attachment, through the serve URL on desktop or the
  // authenticated draft URL on an org deployment (ENG-2044).
  const onDownload = async () => {
    if (!(await downloadArtifactFile(artifact, { actionPath, entry: 'viewer' }))) {
      setErr(downloadUnavailableMessage(disabledReason || t('viewer.noDownload')));
    }
  };
  const onDownloadPageOnly = multiFile ? async () => {
    if (!(await downloadArtifactFile(artifact, { actionPath, entry: 'viewer', pageOnly: true }))) {
      setErr(downloadUnavailableMessage(disabledReason || t('viewer.noDownload')));
    }
  } : null;

  const onTrash = () => {
    if (pub.busy || deletion.busy) return;
    if (!hasActionPath) {
      setErr(disabledReason || t('viewer.noLocalPath'));
      return;
    }
    deletion.request();
  };

  const onConfirmDelete = async () => {
    // The whole artifact folder is removed (not just the primary file) so
    // metadata.json goes too and the artifact disappears from the listing.
    setErr('');
    try {
      const { leftLive } = await deleteArtifactWithPage(artifact, {
        orgMode, entry: 'viewer_delete', unpublishPath: actionPath, publish: pub,
      });
      onDelete?.(actionPath, { notice: leftLive });
      // The artifact is gone but its page is still open to anyone with the
      // link: say so here rather than close over it.
      if (leftLive) {
        setErr(leftLive);
        return;
      }
      onClose?.();
    } catch (e) {
      setErr(e?.message || t('viewer.deleteFailed'));
    }
  };

  // The panel rail on the viewer's right edge (ViewerModeRail, ENG-4455): one
  // tab per layer this person may use, each opening its side panel. Clicking
  // the open one closes it; the unsaved Live edit prompt guards both ways out.
  // Comments still to review: open ones, as an inbox counts what is in it.
  // Resolved and dismissed ones are done with.
  const openCommentCount = (comments.threads || []).filter(isOpenThread).length;
  const railTabs = [
    compact && canQuickEdit && {
      id: 'ask',
      icon: Ico.edit(16),
      label: t('rail.askChange'),
      description: t('rail.askChangeHint'),
      pressed: false,
      onSelect: () => setBarFocusRequest((n) => n + 1),
    },
    canSource && {
      id: 'source',
      icon: Ico.edit(16),
      label: t('layers.source'),
      description: t('rail.sourceHint'),
      pressed: sourceOn,
      onSelect: () => setSourceLayer(!sourceOn),
    },
    commentsEnabled && {
      id: 'comments',
      icon: Ico.chats(16),
      label: t('layers.comments'),
      description: t('rail.commentsHint'),
      pressed: !!commentsOpen,
      onSelect: () => toggleComments(),
      badge: openCommentCount,
      badgeLabel: t('rail.commentsOpen', { count: openCommentCount }),
    },
    statsAvailable && {
      id: 'stats',
      icon: Ico.chartColumn(16),
      label: t('layers.stats'),
      description: t('rail.statsHint'),
      pressed: statsOpen,
      onSelect: () => toggleStats(!statsOpen),
    },
  ];
  // The address pill: where this artifact can be opened. A published page or
  // a running live app has its own address; a draft has the address the
  // browser-tab action opens, or none until a signed link is minted.
  const addressModel = liveAppView && liveAppAddress
    ? { kind: 'live', url: liveAppAddress, fallback: title }
    : isPublished
      ? { kind: 'published', url: pub.publishedUrl, fallback: title }
      // Embedded content (data:/blob:) is no address to read or copy.
      : { kind: 'draft', url: draftLinkRef || /^(?:data|blob):/i.test(browserTabUrl) ? '' : browserTabUrl, fallback: artifact.slug || title };
  const headerReview = {
    enabled: commentsEnabled,
    open: commentsOpen,
    controller: comments,
    onToggle: toggleComments,
  };
  const bodyStats = {
    open: statsOpen,
    controller: stats,
    accessMode: pub.accessMode,
    accessLoaded: !!pub.accessLoaded,
    onClose: () => setLayer('stats', false),
  };
  const publication = {
    canManage,
    publishable,
    controller: pub,
    hasActionPath,
    isPublished,
    disabledReason,
    shareRequest,
    onShareRequestClosed: () => setClosedShareRequest(shareRequest),
    onReviewUnshared: canReviewUnshared && !workspace.comparison ? reviewUnshared : null,
  };
  const artifactActions = {
    canOpenInBrowserTab: !!browserTabUrl,
    canOpenLocalFile,
    isBackendArtifact,
    isLiveApp: liveAppView,
    opensDraftLinkInTab: !!draftLinkRef,
    backendPort,
    artifact,
    deleteBusy: deletion.busy,
    onReload,
    onOpenInBrowserTab,
    onOpenFolder,
    onOpenOS,
    onDownload,
    onDownloadPageOnly,
    onTrash,
    deckExport,
  };
  /* The document preview's plain source and callbacks. The draft URL is made
     absolute here and versioned like the image URL, so a reload or a new
     mtime remounts the preview with a new frame and token. fetchFile hands
     DocumentPreview's abort signal to fetchAuthenticatedResponse as its
     `signal` option. */
  const documentPreview = showDocumentPreview ? {
    source: {
      url: withArtifactVersion(
        isAbsoluteArtifactPreviewUrl(draftPreviewUrl) ? draftPreviewUrl : `${host.getApiOrigin()}${draftPreviewUrl}`,
        contentVersion,
      ),
      previewType: documentType,
      filename: title || 'file',
    },
    fetchFile: (url, signal) => fetchAuthenticatedResponse(url, { signal }),
    download: () => downloadArtifactFile(artifact, { actionPath, entry: 'viewer' }),
    openInDefaultApp: onOpenOS,
    onLoadError: (loadError) => setErr(draftPreviewErrorMessage(loadError, t('viewer.loadFileFailed'))),
  } : null;
  // One revision of a document, for the comparison's two sides (ENG-4687):
  // the same preview, fed the revision's own bytes (`contentUrl`).
  const revisionDocument = documentPreview
    ? (revision) => (revision?.contentUrl ? {
      ...documentPreview,
      source: {
        ...documentPreview.source,
        url: isAbsoluteArtifactPreviewUrl(revision.contentUrl) ? revision.contentUrl : `${host.getApiOrigin()}${revision.contentUrl}`,
      },
    } : null)
    : null;
  const previewModel = {
    draftUrl: draftPreviewUrl,
    contentVersion,
    document: documentPreview,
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
    // A video's player (ENG-6072): VideoPreview's props.
    video: isVideo && hasPreviewSource ? {
      src: video.src,
      sourceKey: video.sourceKey,
      onSourceError: video.retrySource,
      poster: video.poster,
      failed: video.failed,
      title,
      scenes: video.scenes,
      fps: video.fps,
      versions: video.versions,
      version: video.version,
      onVersionChange: video.changeVersion,
      markers: commentsOpen && markersShown ? video.markers : [],
      onMarker: (marker) => {
        if (!(layers.comments && commentsEnabled)) setLayer('comments', true);
        setExpandedCommentId(marker.id);
      },
      selection: video.selection,
      onSelectionChange: video.setSelection,
      onTimeChange: video.onTimeChange,
      onDurationChange: video.onDurationChange,
      canComment: commentsEnabled && comments.capabilities?.canComment !== false,
      onComment: pinVideoComment,
      onInsertClip: canInsertClip ? setClipRange : null,
      // The sound lanes (ENG-6108): requests go the way the bar's do.
      sound: video.audio || video.hasSoundInfo ? {
        audio: video.audio,
        stems: video.stems,
        track: video.track,
        onTrack: video.setTrack,
        onRequest: canInsertClip ? sendSoundRequest : null,
        offersAdd: video.hasSoundInfo,
      } : null,
      controllerRef: video.controllerRef,
    } : null,
    liveApp: liveAppView
      ? { notice: liveAppNotice, state: liveAppRead.state, reloadKey: reloadNonce, onOpen: onOpenLiveApp, onLaunch: onAddressWithAgent ? onLaunchLiveApp : undefined }
      : null,
    url: previewUrl,
    doc: previewDoc,
    kind: previewKind,
    frameTheme: themedPreview ? frameTheme : null,
    frameName: previewFrameName,
    // Only while the error on screen is still the one the load failed with.
    publishedFailure: publishedFailure && err === publishedFailure.message
      ? { reason: publishedFailure.reason, url: publishedAddress }
      : null,
    sessionEnded: publishedSessionEnded,
    iframeRef,
    view: previewView,
    fitStyle: mobileStyle || previewFit.style,
    scrollDesktop: manualViewport === 'desktop',
    // The Live editor's own place, for a save made from it (keepPreviewPlace).
    onEditorView,
    title,
    iframeReady,
    setIframeReady,
    onReload,
    // The quick-edit reload cover: 'idle' | 'covering' | 'waiting' | 'revealing'.
    reloadPhase: previewReload.phase,
  };
  const bodyReview = {
    layer,
    open: commentsOpen,
    enabled: commentsEnabled,
    inboxOpen,
    setInboxOpen,
    markersShown,
    setMarkersShown,
    onToggle: toggleComments,
    userDir: commentUserDir,
    reportId: commentReportId,
    controller: comments,
    onStatus: setCommentStatus,
    onAddressWithAgent: addressCommentWithAgent,
    onCreate: createArtifactComment,
    onReply: replyToComment,
    onCreateFromPanel: createFromPanel,
    draftAnchor,
    pickIgnored,
    clearDraftAnchor,
    onDraftChange: onCommentDraftChange,
    expandedCommentId,
    setExpandedCommentId,
    loadCommentImage: readCommentImage,
    // Comments sent to the "Ask for a change" bar: the one it is on, and
    // those waiting their turn.
    agentRunningThreadId: canQuickEdit ? quickEdit.runningThreadId : null,
    agentQueuedThreadIds: canQuickEdit ? quickEdit.queuedThreadIds : [],
    textSelection,
    setTextSelection,
    // A video has no comment layer: a card goes to its comment's time, and
    // there is no Navigate / Comment switch (comments are made from the player).
    onFocusThread: isVideo ? focusVideoThread : null,
    placesInFrame: !isVideo,
  };

  // A phone's modal is always full screen (a sheet, ui/Modal): the host passes
  // no onToggleMaximized there, so there is no maximize or restore.
  const headerLayout = variant === 'modal' && onToggleMaximized
    ? { maximized, onToggle: () => onToggleMaximized() }
    : null;
  // The modal leaves the corner to the header's own rule from `layout` (the
  // window's corner over full screen on a Mac), which gives the same result.
  const corner = side ? (headerCorner({ fillsWindow, expanded }) || '') : undefined;

  return (
    <div
      className={`artifact-pane${side ? ' artifact-pane--side' : ''}`}
      role={side ? 'region' : undefined}
      aria-label={side ? title : undefined}
    >
      <ArtifactViewerHeader
        mobile={isMobile ? {
          toolsOpen: showTools, toggleTools: () => setToolsOpen(!toolsOpen),
          viewport: framedPreview && !sourceOn && !commentsOpen && !statsOpen ? viewport : null,
          setViewport,
        } : null}
        title={title}
        authorship={authorship}
        workspace={workspaceView}
        review={headerReview}
        publication={publication}
        actions={artifactActions}
        diagnostics={diagnostics}
        address={addressModel}
        layout={headerLayout}
        columnControls={side ? { expanded, onToggleExpand } : null}
        corner={corner}
        titleId={side ? sideTitleId : undefined}
        onClose={requestClose}
        onRename={workspace.capabilities?.canRename && !workspace.comparison ? handleRename : null}
      />

      {workspace.currentRevision && (!isMobile || showTools || workspace.dirty || sourceOn) && (
        <ArtifactRevisionBar
          revision={workspace.currentRevision}
          revisions={workspace.revisions}
          status={workspace.status}
          dirty={workspace.dirty}
          canEdit={workspace.capabilities?.canEdit !== false}
          onSave={() => saveWorkspace()}
          onDiscard={workspace.discard}
          onCompare={workspace.compareRevision}
          saveInEditor={sourceOn}
          unpublished={unpublished}
          onPublishChanges={publishChanges}
          publishing={pub.phase === 'updating'}
        />
      )}
      {(workspace.error || workspace.conflict) && (
        <div className="artifact-workspace-notice" role="alert">
          {workspace.conflict
            ? t('viewer.conflict')
            : workspace.error}
        </div>
      )}
      {tabError && (
        <div className="artifact-workspace-notice" role="alert">{tabError}</div>
      )}
      {notice && (notice.kind !== 'linkUnsupported' || isPublished) && (
        <div className="artifact-workspace-notice" role={notice.kind === 'linkUnsupported' ? 'status' : 'alert'}>
          {notice.kind === 'error' && t('viewer.renameFailed', { message: notice.message })}
          {notice.kind === 'linkUnsupported' && t('viewer.renameLinkUnsupported')}
          {notice.kind === 'linkFailed' && (
            <>
              {t('viewer.renameLinkFailed')}{' '}
              <button type="button" className="underline" onClick={() => handleRename(title)}>
                {t('viewer.renameRetry')}
              </button>
            </>
          )}
        </div>
      )}
      {changedElsewhere && (
        <button type="button" className="artifact-feedback-notice" onClick={reloadChangedElsewhere}>
          {Ico.reload(14)} <span>{t('viewer.changedElsewhere')}</span>
        </button>
      )}
      {draftNoteKind === 'awaiting' && (
        <div className="artifact-feedback-notice is-status" role="status">
          {Ico.clock(14)} <span>{t('viewer.frontendBeforePublish')}</span>
        </div>
      )}
      {draftNoteKind === 'fallback' && (
        <div className="artifact-feedback-notice is-status" role="status">
          {Ico.eye(14)} <span>
            {t('viewer.frontendInsteadOfLive')}
            {publishedAddress && (
              <button type="button" className="artifact-notice-action" onClick={() => { void host.openExternal(publishedAddress); }}>
                {t('viewer.openLiveApp')}
              </button>
            )}
          </span>
        </div>
      )}
      {draftLinkExpired && (
        <button type="button" className="artifact-feedback-notice" onClick={onReload}>
          {Ico.reload(14)} <span>{t('viewer.linkExpired')}</span>
        </button>
      )}
      {changePublished && (
        <div className="artifact-feedback-notice is-status" role="status">
          {Ico.check(14)} <span>{t('viewer.changePublished')}</span>
        </div>
      )}
      {feedbackNotice && (
        <button
          type="button"
          className="artifact-feedback-notice"
          onClick={() => setLayer('comments', true)}
        >
          {Ico.chats(14)} <span>{feedbackNotice}</span>
        </button>
      )}
      {/* A superseded suggestion is still decidable, so it is announced rather
          than taking over the canvas the way a current one does. */}
      {/* Any pending suggestion, not only a superseded one: the comparison
          auto-opens at most once, so without this a decision closed without
          being made would have no way back and would keep gating the file. */}
      {workspace.repairPending
        && !workspace.comparison
        && !viewerSession.isRepairDismissed(workspace.repair.id) && (
        <div className="artifact-repair-notice" role="status">
          <span>
            {workspace.repairSuperseded
              ? t('viewer.suggestionSuperseded')
              : t('viewer.suggestionWaiting')}
            {repairNoticeError ? ` ${repairNoticeError}` : ''}
          </span>
          <button
            type="button"
            disabled={repairBusy}
            onClick={async () => {
              setRepairNoticeError('');
              setRepairBusy(true);
              try {
                await workspace.refreshRepair();
              } catch (noticeError) {
                setRepairNoticeError(noticeError?.message || t('viewer.openSuggestionFailed'));
              } finally {
                setRepairBusy(false);
              }
            }}
          >
            {t('viewer.viewChange')}
          </button>
          <button
            type="button"
            disabled={repairBusy}
            onClick={() => setPendingDiscard({ repairId: workspace.repair.id })}
          >
            {t('revisionBar.discard')}
          </button>
          <button
            type="button"
            className="artifact-repair-notice-dismiss"
            aria-label={t('publish.dismiss')}
            onClick={() => { viewerSession.dismissRepair(workspace.repair.id); setRepairDismissals((n) => n + 1); }}
          >
            {Ico.close(12)}
          </button>
        </div>
      )}
      {/* The create guard names its blocker, so the refusal carries the way
          out rather than describing a state the user cannot change. */}
      {blockedBy && (
        <div className="artifact-repair-notice" role="status">
          <span>
            {blockedComment
              ? t('viewer.blockedFor', { comment: blockedComment })
              : t('viewer.blockedFile')}
          </span>
          <button
            type="button"
            disabled={repairBusy}
            onClick={() => setPendingDiscard({ repairId: blockedBy.repairId, clearBlocker: true })}
          >
            {t('viewer.discardPending')}
          </button>
          <button
            type="button"
            className="artifact-repair-notice-dismiss"
            aria-label={t('publish.dismiss')}
            onClick={() => setBlockedBy(null)}
          >
            {Ico.close(12)}
          </button>
        </div>
      )}

      {/* The body and, on its right edge, the panel rail. */}
      <div className="artifact-viewer-workarea">
        <ArtifactViewerBody
          layers={{
            source: sourceOn,
            // The Live edit panel's close: the same way out as its rail tab.
            onExitSource: () => setSourceLayer(false),
            // Save and Discard, in the Live edit panel.
            editActions: {
              dirty: !!workspace.dirty,
              saving: workspace.status === 'saving',
              canEdit: workspace.capabilities?.canEdit !== false,
              onSave: () => saveWorkspace(),
              onDiscard: workspace.discard,
            },
          }}
          workspace={{ ...workspaceView, save: saveWorkspace }}
          preview={previewModel}
          review={bodyReview}
          stats={bodyStats}
          agentReview={{ busy: repairBusy, setBusy: setRepairBusy }}
          publishReview={publishReview}
          sidePanelId={sidePanelId}
        />
        {(!isMobile || showTools || sourceOn || commentsOpen || statsOpen) && <ViewerModeRail
          label={t('rail.ariaLabel')}
          tabs={railTabs}
          tools={callShortcut && showCall ? [{
            id: 'voice',
            icon: Ico.voice(16),
            label: callShortcut.label,
            description: callShortcut.onClick && !callShortcut.live ? t('rail.voiceHint') : '',
            live: Boolean(callShortcut.live),
            disabled: Boolean(callShortcut.disabled),
            onSelect: callShortcut.onClick,
          }] : []}
          actions={openChatAction ? [openChatAction] : []}
          panelId={sidePanelId}
        />}
      </div>

      {showCall && callCard && <div className="artifact-viewer-call">{callCard}</div>}

      {canQuickEdit && (
        <QuickEditBar
          controller={quickEdit}
          chatMessages={chatMessages}
          // Messages go to the chat without a decisions model, and the chat
          // has its own picker, so the bar shows none then.
          picker={quickEdit.direct && modelPicker ? (
            <ModelEffortPicker
              models={modelPicker.models}
              modelMeta={modelPicker.modelMeta}
              model={barModel}
              onModelChange={(next) => { setBarModel(next); setBarEffort(null); viewerSession.setBarPick({ model: next, effort: null }); }}
              effort={barEffort}
              onEffortChange={(next) => { setBarEffort(next); viewerSession.setBarPick({ model: barModel, effort: next }); }}
            />
          ) : null}
          // Unsaved editor text: sending asks to save or discard it first,
          // so the edit never lands on top of it.
          unsaved={!!workspace.dirty}
          onSaveUnsaved={async () => {
            const saved = await saveWorkspace();
            return saved?.revision?.id || null;
          }}
          onDiscardUnsaved={workspace.discard}
          focusRequest={barFocusRequest}
          focusUsed={barFocusUsed}
          onOpenChat={barOpenChat}
          // A comment the agent worked on in the chat: once its turn ends the
          // bar asks whether to resolve it (ENG-4560).
          threadStatus={(threadId) => (comments.threads || []).find((item) => item.id === threadId)?.status || null}
          onResolveThread={(threadId) => setCommentStatus(threadId, 'resolved')}
          // On a video: Whole video · At 0:12 · 0:12–0:15 (ENG-6072).
          scope={isVideo && hasPreviewSource ? {
            value: video.scope,
            options: video.scopeOptions,
            onChange: video.setScope,
            resolve: video.resolveScope,
          } : null}
        />
      )}

      {canInsertClip && (
        <ClipDialog
          open={!!clipRange}
          onClose={() => setClipRange(null)}
          canGenerate={!!modelPicker?.video?.available}
          orgMode={orgMode}
          projectId={artifact?.projectId || ''}
          source={clipRange ? {
            artifact, sidecar: video.sidecar, time: clipRange.start, selection: Number.isFinite(clipRange.end) ? clipRange : null,
          } : null}
          insert={clipRange ? {
            label: Number.isFinite(clipRange.end)
              ? t('video.insert.overLabel', { range: formatTimeRange(clipRange) })
              : t('video.insert.atLabel', { time: formatTimeRange(clipRange) }),
            onInsert: insertClip,
          } : null}
        />
      )}

      <ConfirmModal
        open={sourceOffPrompt}
        title={t('layers.sourceOffPrompt.title')}
        message={t('layers.sourceOffPrompt.message')}
        confirmLabel={t('layers.sourceOffPrompt.confirmLabel')}
        cancelLabel={t('viewer.keepEditing')}
        destructive
        onClose={() => {
          layerAfterSourceOffRef.current = null;
          setSourceOffPrompt(false);
        }}
        onConfirm={() => {
          setSourceOffPrompt(false);
          workspace.discard();
          // Asked on the way to Comments or Stats: open it, which turns Live
          // edit off.
          const next = layerAfterSourceOffRef.current;
          if (next) {
            layerAfterSourceOffRef.current = null;
            if (next === 'comments') commentModeOnOpenRef.current = true;
            setLayer(next, true);
          } else {
            setLayer('source', false);
          }
        }}
      />

      <ConfirmModal
        open={!!pendingDiscard}
        title={t('viewer.discardTitle')}
        message={t('viewer.discardMessage')}
        confirmLabel={t('revisionBar.discard')}
        destructive
        busy={repairBusy}
        error={repairNoticeError}
        onClose={() => setPendingDiscard(null)}
        onConfirm={async () => {
          setRepairNoticeError('');
          setRepairBusy(true);
          try {
            await workspace.cancelRepair(pendingDiscard.repairId, { discardReady: true });
            if (pendingDiscard.clearBlocker) setBlockedBy(null);
            setPendingDiscard(null);
          } catch (discardError) {
            setRepairNoticeError(discardError?.message || t('viewer.discardFailed'));
          } finally {
            setRepairBusy(false);
          }
        }}
      />

      <ConfirmModal
        open={!!closePrompt}
        title={closePrompt ? t(`${closePrompt.key}.title`) : undefined}
        message={closePrompt ? t(`${closePrompt.key}.message`) : undefined}
        confirmLabel={closePrompt ? t(`${closePrompt.key}.confirmLabel`) : undefined}
        cancelLabel={t('viewer.keepEditing')}
        destructive
        onClose={() => setClosePrompt(null)}
        onConfirm={() => {
          const then = closePrompt?.then;
          setClosePrompt(null);
          onClose?.();
          then?.();
        }}
      />

      <ArtifactDeleteConfirm title={title} dialog={deletion.dialog(onConfirmDelete)} />
    </div>
  );
}
