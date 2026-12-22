import { downloadUnavailableMessage } from '../../lib/browserDownload';
// Artifacts rail card body.
//
// Strictly an "artifacts" surface: data source is `GET /v1/artifacts`
// (the canonical artifact registry the global Artifacts page uses),
// filtered to the active project. Loose project-tree files don't
// appear here — they're outside the artifact model and trying to
// preview one would 404 on `/v1/artifacts/preview-mount`.
//
// - Orphans resolve the active project name → { name, path } via the
//   projects list, so the path-prefix filter works.
// - Polls every 3s while streaming, plus once when streaming ends.
// - Click → the in-app viewer for what it previews; other types → OS openPath
//   on desktop, or a download on web.

import { Fragment, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import Ico from '../Icons';
import {
  fetchActiveProject,
  fetchArtifacts,
  fetchProjects,
} from '../../api';
import { ArtifactViewer } from '../artifact';
import { docPageTarget, isDocArtifact } from '../doc/docArtifact';
import DocModal from '../doc/DocModal';
import { OverflowMenu } from '../OverflowMenu';
import { ConfirmModal } from '../ConfirmModal';
import { host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { useLiveApps } from '../../../lib/liveApps';
import { noPreviewDownloadedNote, artifactOpenTarget } from '../../lib/artifactActions';
import { deleteArtifactWithPage } from '../../lib/artifactDelete';
import { shareLiveAppLabel, canShareLiveApp, isLiveAppCard } from '../../lib/liveAppSharing';
import { liveAppLines, liveAppOpenAddress } from '../../lib/liveAppState';
import { useLiveAppStates } from '../../hooks/useLiveAppStates';
import { LiveAppShareDialog } from '../artifacts/LiveAppShareDialog';
import { useArtifactAuthorships } from '../../hooks/useArtifactAuthorship';
import { railArtifactRows } from '../../lib/railArtifacts';
import { RailShowMore } from './RailShowMore';
import { useTranslation } from '../../../lib/i18n';

// How many rows the Artifacts list shows before "+ N more".
const RAIL_COLLAPSED_ROWS = 6;
import {
  canDownloadArtifact, canDownloadOrgDraft, canPreviewLocally, canPreviewOrgDraft, canShowInBrowserTab,
  isBackendArtifact, isInlinePreviewable, isWidgetArtifact,
} from '../../lib/artifactKinds';
import { canPreviewDocument } from '../../preview/kinds';
import { downloadArtifactFile } from '../../lib/artifactDownload';
import {
  ARTIFACT_PUBLISH_FIELDS, noteArtifactDeleted, onArtifactChanged, onArtifactDeleted, onArtifactRenamed, revalidate,
} from '../../lib/artifactsStore';
import { isSameArtifact } from '../artifact/artifactSameness';
import { canRemoveFromProject } from '../../lib/orgSharing';
import { RemoveArtifactDialog, REMOVE_ACTION } from '../project/RemoveArtifactDialog';
import { withArtifactTitle } from '../../lib/artifactList';

// Map a file extension to a glyph from `Icons.tsx`. Buckets group
// extensions that read the same at glance — code files all get the
// brackets icon, tabular data files all get the database icon, etc.
// Unknown / unmapped extensions fall through to a generic doc.
const EXT_ICON = {
  // Web / published
  html: 'globe', htm: 'globe',
  // Images
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image',
  svg: 'image', webp: 'image', bmp: 'image', ico: 'image',
  // Code
  py: 'code', js: 'code', mjs: 'code', cjs: 'code',
  ts: 'code', tsx: 'code', jsx: 'code',
  css: 'code', scss: 'code', less: 'code',
  sh: 'code', bash: 'code', zsh: 'code',
  rb: 'code', go: 'code', rs: 'code', java: 'code',
  c: 'code', h: 'code', cpp: 'code', hpp: 'code',
  yaml: 'code', yml: 'code', toml: 'code',
  // Tabular / data
  csv: 'database', tsv: 'database', parquet: 'database',
  xlsx: 'database', xls: 'database', xlsm: 'database',
  db: 'database', sqlite: 'database',
  json: 'database', jsonl: 'database', ndjson: 'database',
  sql: 'database',
  // Documents — md/pdf/txt fall through to doc, listed for clarity
  md: 'doc', mdx: 'doc', txt: 'doc', pdf: 'doc',
  rtf: 'doc', log: 'doc',
};

function iconForRow(row) {
  if (isDocArtifact(row)) return 'doc'; // stored as .json, but a document to the person
  const ext = String(row?.ext || '').replace(/^\./, '').toLowerCase();
  return EXT_ICON[ext] || 'doc';
}


export function WorkingFolderLive({
  project,
  isStreaming,
  conversationId = null,
  onAddressWithAgent,
  /*
   * Live apps: the parent hears which project the rail resolved, and hands
   * back, once, a copy duplicated into it from "Shared with you".
   */
  onProjectResolved,
  receivedCopy = null,
  onReceivedCopyShown,
  onOpenDoc,
  /* In a chat: the column beside it, for what the rail would preview in its own viewer. */
  onShowArtifact,
}) {
  const { t } = useTranslation('shell');
  const { t: tp } = useTranslation('projects');
  const orgMode = useOrgMode();
  const liveApps = useLiveApps();
  // Re-read when a turn starts or ends; the end is when the agent launches an app.
  const liveAppStates = useLiveAppStates(liveApps, isStreaming);
  const [resolvedProject, setResolvedProject] = useState(null);
  useEffect(() => {
    if (project) return;
    let cancelled = false;
    (async () => {
      try {
        const name = await fetchActiveProject();
        if (cancelled || !name) {
          if (!cancelled) setResolvedProject(null);
          return;
        }
        const projects = await fetchProjects();
        if (cancelled) return;
        setResolvedProject(projects.find((p) => p.name === name) || null);
      } catch {
        if (!cancelled) setResolvedProject(null);
      }
    })();
    return () => { cancelled = true; };
  }, [project]);

  const effectiveProject = project || resolvedProject;
  const effectiveProjectId = effectiveProject?.id || null;
  const reportResolved = useEffectEvent((id) => onProjectResolved?.(id));
  useEffect(() => {
    reportResolved(effectiveProjectId);
  }, [effectiveProjectId]);

  // Full server response; rows are derived so a chat switch inside the same
  // project regroups without a refetch.
  const [artifacts, setArtifacts] = useState([]);
  const { rows, currentCount } = useMemo(
    () => railArtifactRows(artifacts, conversationId),
    [artifacts, conversationId],
  );
  // Collapsed, the list shows this chat's artifacts and enough of the rest
  // of the project to fill RAIL_COLLAPSED_ROWS.
  const [expanded, setExpanded] = useState(false);
  const collapsedCount = Math.max(RAIL_COLLAPSED_ROWS, currentCount);
  const visibleRows = expanded ? rows : rows.slice(0, collapsedCount);
  // Each colleague's artifact names its owner, all of them in one lookup
  // (ENG-4455).
  const authorshipOf = useArtifactAuthorships(rows.map((r) => r.capabilities));
  const authorships = rows.map((r) => authorshipOf(r.capabilities));
  // Sticky per project: once any row needed the authorship column, keep
  // reserving it for this project even once a later poll's rows happen to be
  // owner-only. Recomputing straight from `rows` on every 3s poll made the
  // column — and every row's horizontal position — jump as a colleague's
  // artifact entered/left the visible rows. Only the project-switch effect
  // below ever turns it back off.
  const [markerColumn, setMarkerColumn] = useState(false);
  // Bumped on every project switch / streaming-tick load. The async
  // load checks the version against the latest before applying its
  // result, so a request that finishes after a project switch can't
  // overwrite the new project's rows. (Earlier the component used a
  // single `inFlight` ref, which dropped the new project's request
  // and let the prior project's response paint into the wrong view.)
  const loadVersion = useRef(0);

  // The request is scoped server-side, so the response is already this
  // project's list; `railArtifactRows` picks what the rail shows.
  // The streaming poll returns a fresh array every 3s; keep the current one
  // when nothing in it changed, so the rail and its viewer sync do not re-run.
  const applyArtifacts = (list, ticket) => {
    if (ticket !== loadVersion.current) return;
    // A widget (ENG-4684) is not a deliverable: the server leaves it out of
    // the list, and so does the rail.
    const next = Array.isArray(list) ? list.filter((a) => !isWidgetArtifact(a)) : [];
    setArtifacts((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  };

  // Must stay above the project-switch effect: on a move to another project's
  // chat, `rows` still holds the old project's list in this commit, and the
  // reset there has to run last.
  useEffect(() => {
    if (authorships.some(Boolean)) setMarkerColumn(true);
  }, [authorships]);

  const { name: projectName, id: projectId, path: projectPath } = effectiveProject || {};
  // Project switch — clear immediately, then load. The clear is
  // important: without it, the rail keeps painting the previous
  // project's artifacts until the new request returns, which reads
  // as "the wrong artifacts until I refresh."
  useEffect(() => {
    const ticket = ++loadVersion.current;
    setMarkerColumn(false);
    if (!projectName || !(projectId || projectPath)) {
      setArtifacts([]);
      return;
    }
    setArtifacts([]);
    fetchArtifacts({ projectId, projectPath })
      .then((list) => applyArtifacts(list, ticket))
      .catch(() => { if (ticket === loadVersion.current) setArtifacts([]); });
  }, [projectName, projectId, projectPath]);

  // An artifact renamed from any surface, or a store load: the rail does not refetch.
  useEffect(() => onArtifactRenamed(({ id, title }) => {
    setArtifacts((prev) => withArtifactTitle(prev, id, title));
  }), []);
  // A change made in the chat's column (a publish, an access change): only the
  // publish fields, since the column may hold the chat card, which can name
  // another file or a short id, and rows are keyed by path.
  useEffect(() => onArtifactChanged((change) => {
    const fields = Object.fromEntries(
      ARTIFACT_PUBLISH_FIELDS.filter((key) => key in change).map((key) => [key, change[key]]),
    );
    setArtifacts((prev) => (prev.some((row) => isSameArtifact(row, change))
      ? prev.map((row) => (isSameArtifact(row, change) ? { ...row, ...fields } : row))
      : prev));
  }), []);
  // Deleted from any surface (the column, the library): the rail does not refetch.
  useEffect(() => onArtifactDeleted((card) => {
    setArtifacts((prev) => {
      const next = prev.filter((row) => !isSameArtifact(row, card));
      return next.length === prev.length ? prev : next;
    });
  }), []);

  const listRef = useRef(null);
  const [revealPath, setRevealPath] = useState(null);
  /*
   * A copy duplicated from "Shared with you" into this project shows at once,
   * and its row scrolls into view: the rail scrolls, and the copy may land
   * out of sight, or past the collapsed list's end, where it would be hidden.
   */
  useEffect(() => {
    if (!receivedCopy?.path) return;
    onReceivedCopyShown?.();
    if (receivedCopy.projectId && receivedCopy.projectId !== effectiveProjectId) return;
    setArtifacts((prev) => [receivedCopy, ...prev.filter((r) => r.path !== receivedCopy.path)]);
    setExpanded(true);
    setRevealPath(receivedCopy.path);
  }, [receivedCopy]);
  useEffect(() => {
    if (!revealPath) return;
    const row = Array.from(listRef.current?.querySelectorAll('[data-artifact-path]') || [])
      .find((el) => el.dataset.artifactPath === revealPath);
    if (!row) return;
    row.scrollIntoView?.({ block: 'nearest' });
    setRevealPath(null);
  }, [revealPath, rows]);

  // Streaming poll — every 3s while live, plus once shortly after
  // streaming ends (catches artifacts written near the very end of
  // the turn). Each tick allocates a fresh ticket so its response
  // is discarded if a project switch lands between request and
  // resolution.
  const wasStreaming = useRef(isStreaming);
  useEffect(() => {
    const tick = () => {
      const proj = effectiveProject;
      if (!proj?.name || !(proj?.id || proj?.path)) return;
      const ticket = ++loadVersion.current;
      fetchArtifacts({ projectId: proj.id, projectPath: proj.path })
        .then((list) => applyArtifacts(list, ticket))
        .catch(() => { /* swallow — keep current rows */ });
    };
    if (isStreaming) {
      const id = setInterval(tick, 3000);
      wasStreaming.current = true;
      return () => clearInterval(id);
    }
    if (wasStreaming.current) {
      const id = setTimeout(tick, 1000);
      wasStreaming.current = false;
      return () => clearTimeout(id);
    }
  }, [isStreaming, effectiveProject?.name, effectiveProject?.path]);

  const [previewArt, setPreviewArt] = useState(null);
  // In a chat the column shows it; elsewhere this rail's own viewer.
  const preview = (artifact) => {
    if (onShowArtifact) onShowArtifact(artifact);
    else setPreviewArt(artifact);
  };
  // Keep the open viewer in sync with the 3s poll: when the artifact being
  // previewed is rebuilt, its row's `mtime` changes — propagate that into
  // `previewArt` so ArtifactViewer re-mounts and reloads the iframe instead
  // of showing the stale first load (ENG-375). No-op (same reference) when
  // nothing changed, so it doesn't churn renders.
  const [syncedArtifacts, setSyncedArtifacts] = useState(artifacts);
  if (syncedArtifacts !== artifacts) {
    setSyncedArtifacts(artifacts);
    const fresh = previewArt && artifacts.find((r) => r.path === previewArt.path);
    if (fresh && fresh.mtime !== previewArt.mtime) setPreviewArt({ ...previewArt, ...fresh });
  }
  // Which row's kebab menu is open. Single-open, and it hides that row's
  // timestamp so the kebab stays visible while its menu is up.
  const [openMenuPath, setOpenMenuPath] = useState(null);
  // Forget a menu whose row left the list, or it would reopen if the row came back.
  if (openMenuPath != null && !rows.some((r) => r.path === openMenuPath)) setOpenMenuPath(null);
  const [busyPath, setBusyPath] = useState(null);
  const [rowError, setRowError] = useState('');
  /* The neutral counterpart of rowError: what a click did, when it did
     something other than what a click usually does. */
  const [rowNote, setRowNote] = useState('');
  // Pending artifact-delete payload — drives the ConfirmModal, same
  // lifted-state pattern as the project-files / task-uploads deletes
  // in ContextCard and the task / project deletes in App.jsx.
  const [pendingDeleteArtifact, setPendingDeleteArtifact] = useState(null);
  // Someone else's artifact the project's owner is removing (ENG-4943).
  const [removeTarget, setRemoveTarget] = useState(null);
  // The live app whose "Share with…" dialog is open.
  const [shareTarget, setShareTarget] = useState(null);
  const [docArt, setDocArt] = useState(null);
  const onOpen = async (path) => {
    try { await host.openPath(path); } catch {}
  };
  // Used by the kebab menu's "Open" action. The deciding factor is
  // whether the artifact file is on THIS machine:
  //   - Electron + local (loopback) server → host.openPath, the file
  //     is on disk here so the OS default app can open it.
  //   - Electron pointed at a REMOTE server, or web → the path is on
  //     the server box, not here. Open the stateless `serveUrl` over
  //     HTTP (origin-relative → hits whatever server we're talking to).
  //     Falls back to publishedUrl, then a clear error.
  const canOpenLocalFile = host.isElectron && host.isLocalApiOrigin();

  // Kebab menu rows for one artifact.
  const menuItemsFor = (a) => {
    /*
     * Where the Open item goes: the OS on desktop; a tab when there is a serve
     * or shared URL. A separate Download item saves the file, so the two never
     * say the same thing.
     */
    const canOpenRemote = !!(a.serveUrl || a.publishedUrl);
    /*
     * canDownloadArtifact leaves out fullstack apps on BOTH routes: on a
     * non-org web deployment a fullstack app has a serveUrl too, and saving it
     * would save its shell index.html.
     */
    const canDownload = !canOpenLocalFile && canDownloadArtifact(a);
    /*
     * On web a tab shows only what canShowInBrowserTab allows; on any other
     * file it saves without a word, so those files get Download and no tab. An
     * unshared fullstack app with nothing to save keeps the tab item, which
     * says why it cannot open rather than promise a download. A live app opens
     * only where it runs, so it offers the tab only while it runs: the serve
     * URL's copy of its page has no backend.
     */
    const liveAppAddress = liveAppOpenAddress(a, { liveApps, states: liveAppStates });
    const canOpenTab = !canOpenLocalFile && (isLiveAppCard(a, liveApps)
      ? Boolean(liveAppAddress)
      : (!host.isWeb || canShowInBrowserTab(a)) && (canOpenRemote || !canDownload));
    const busy = busyPath === a.path;
    return [
      // The document types preview first wherever the shared gate allows them.
      canPreviewDocument(a, host) && {
        label: t('rail.artifacts.preview'),
        icon: (Ico.eye?.(13) || Ico.sparkle(14)),
        disabled: busy,
        onClick: () => {
          setRowError('');
          setRowNote('');
          preview(a);
        },
      },
      canOpenLocalFile && {
        label: t('rail.artifacts.openInOs'),
        icon: (Ico.externalLink || Ico.upload)(13),
        disabled: busy,
        onClick: () => openArtifactExternal(a),
      },
      canOpenTab && {
        label: t('rail.artifacts.openInNewTab'),
        icon: (Ico.externalLink || Ico.upload)(13),
        disabled: busy,
        onClick: () => (liveAppAddress ? openLiveApp(liveAppAddress) : openArtifactExternal(a)),
      },
      canDownload && {
        label: t('rail.artifacts.download'),
        icon: Ico.download(14),
        disabled: busy,
        /* Clears both lines as it starts, like a row click, so an earlier
           error never sits above a download that worked. */
        onClick: async () => {
          setRowError('');
          setRowNote('');
          if (!(await downloadArtifactFile(a, { entry: 'rail' }))) setRowError(downloadUnavailableMessage(t('rail.artifacts.noServableFile')));
        },
      },
      canShareLiveApp(a, liveApps) && {
        label: shareLiveAppLabel(),
        icon: Ico.userPlus(14),
        disabled: busy,
        onClick: () => setShareTarget(a),
      },
      // Confirm first, like the project-file, upload, task and project deletes.
      a.capabilities?.canEdit !== false && { divider: true },
      a.capabilities?.canEdit !== false && {
        label: t('common.delete'), icon: Ico.trash(14), danger: true, disabled: busy,
        onClick: () => setPendingDeleteArtifact(a),
      },
      // Someone else's artifact in the caller's own project: delete it or
      // give it back (ENG-4943).
      a.capabilities?.canEdit === false && canRemoveFromProject(a, effectiveProject) && { divider: true },
      a.capabilities?.canEdit === false && canRemoveFromProject(a, effectiveProject) && {
        label: tp('projectSharing.remove.menuItem'), icon: Ico.trash(14), danger: true, disabled: busy,
        onClick: () => setRemoveTarget(a),
      },
    ].filter(Boolean);
  };
  const openLiveApp = async (address) => {
    setRowNote('');
    try { await host.openExternal(address); } catch {}
  };
  const openArtifactExternal = async (a) => {
    /* An earlier click's note says nothing about this action, so it never
       sits beside the error this one may raise. */
    setRowNote('');
    if (!canOpenLocalFile) {
      // `serveUrl` is origin-relative (`/v1/...`). In a web tab a
      // relative URL resolves against the page origin (the server) —
      // fine. But an Electron renderer is loaded from file://app://,
      // so a relative URL would resolve there, not at the remote
      // server. Make it absolute via the configured API origin.
      const rel = a?.serveUrl || '';
      const url = rel
        ? (rel.startsWith('http') ? rel : `${host.getApiOrigin()}${rel}`)
        : (a?.publishedUrl || '');
      if (url) {
        try { await host.openExternal(url); } catch {}
        return;
      }
      /* Nothing to open and nothing to save: an unshared fullstack app, whose
         draft is only its shell index.html, or a card with no primary file. */
      setRowError(downloadUnavailableMessage(t('rail.artifacts.noServableFile')));
      return;
    }
    try {
      // Outside the app a doc is its rendered page, not its JSON.
      const result = await host.openPath((docPageTarget(a) || a).path);
      if (result && result.ok === false) {
        setRowError(result.reason || t('rail.artifacts.openFailed'));
      }
    } catch (e) {
      setRowError(e?.message || t('rail.artifacts.openFailed'));
    }
  };

  const onDeleteArtifact = async (a) => {
    if (!a?.path || a?.capabilities?.canEdit === false) return;
    setBusyPath(a.path);
    setRowError('');
    setRowNote('');
    // Optimistic remove — mirrors the Project Files / Task Uploads
    // deletes so the row vanishes the same frame the user confirms.
    // Reached only after the ConfirmModal is accepted (see the
    // menu's Delete item, which sets `pendingDeleteArtifact`).
    const previous = a;
    setArtifacts((prev) => prev.filter((r) => r.path !== a.path));
    try {
      const { leftLive } = await deleteArtifactWithPage(a, { orgMode, entry: 'rail_delete' });
      // The page itself is still open to anyone with its link.
      if (leftLive) setRowNote(leftLive);
    } catch (e) {
      setRowError(e?.message || t('rail.artifacts.deleteFailed'));
      // Restore the row on failure.
      setArtifacts((prev) => prev.find((r) => r.path === previous.path) ? prev : [previous, ...prev]);
    } finally {
      setBusyPath(null);
    }
  };
  // Inline-previewable artifacts open in the chat's column, or outside a
  // chat in the ArtifactViewer modal: HTML via a sandboxed iframe,
  // .md/.txt/.csv via the inline text path. Anything else falls through
  // to the OS handler so the user's default app picks it up, or on web
  // to a download.
  const onOpenArtifact = async (artifact) => {
    // A doc opens in the doc editor. Handed to the OS, its doc.cdoc.json
    // opened in whatever edits .json (Xcode, on the QA Mac, which crashed).
    // In a chat that is the pane beside it (`onOpenDoc`), as from the doc's
    // card, with "Edit with agent" and the doc on the chat's messages;
    // elsewhere a modal over the page.
    if (isDocArtifact(artifact)) {
      if (onOpenDoc) onOpenDoc(artifact);
      else setDocArt(artifact);
      return;
    }
    /*
     * In org mode the viewer renders the authenticated draft instead of local
     * bytes, and an artifact whose draft it cannot render keeps the published
     * URL. Local OS handoff remains a desktop-only capability. Desktop hands
     * an image to the default app; with no shell to hand it to, the viewer
     * shows it, as the chat card does. The document types join both previews
     * wherever the shared document gate allows them.
     */
    const hasBridge = host.isElectron;
    const canPreviewDoc = canPreviewDocument(artifact, host);
    const target = artifactOpenTarget({
      orgMode,
      published: !!artifact.publishedUrl,
      canPreviewInline: (hasBridge ? isInlinePreviewable(artifact) : canPreviewLocally(artifact)) || canPreviewDoc,
      canPreviewDraft: canPreviewOrgDraft(artifact) || canPreviewDoc,
      canPreviewPublished: isBackendArtifact(artifact),
      hasBridge,
      hasDraft: canDownloadOrgDraft(artifact),
      canDownload: canDownloadArtifact(artifact),
    });
    /* Cleared as the click starts, so a download that resolves late never
       erases an error another action raised in the meantime. */
    setRowError('');
    setRowNote('');
    if (target === 'published') {
      /*
       * Awaited so a rejected bridge call is caught rather than left loose.
       * No raw window.open fallback: host.openExternal is what restricts the
       * agent-writable URL to http(s)/mailto.
       */
      try { await host.openExternal(artifact.publishedUrl); } catch {}
    } else if (target === 'preview') {
      preview(artifact);
    } else if (target === 'download') {
      /* Nothing here renders the file and nobody shared it: its bytes are
         still one request away, and the note says why it saved. */
      if (await downloadArtifactFile(artifact, { entry: 'rail' })) {
        setRowNote(noPreviewDownloadedNote());
      } else {
        setRowError(downloadUnavailableMessage(t('rail.artifacts.noServableFile')));
      }
    } else if (target === 'os') {
      onOpen(artifact.path);
    }
  };

  // The card header used to print the project name + path here, but
  // both are already obvious from the page chrome (the project breadcrumb
  // / project-detail header). Keeping them in the rail double-printed
  // information and crowded the file list. The empty-state text below
  // covers the "no active workspace" case implicitly.

  // "Another member" marker column (ENG-2979). Reserved on every row once any
  // row needs it, so the names stay in one column; an owner-only list (always
  // the case on Desktop) keeps its three-column grid. Literal class strings —
  // Tailwind cannot see interpolated ones. `markerColumn` is the sticky flag
  // set by the rows effect; the `||` covers a row set within this same render
  // before that state commits.
  const hasAuthorshipMarker = markerColumn || authorships.some(Boolean);
  const rowGridCols = hasAuthorshipMarker
    ? 'grid-cols-[14px_12px_minmax(0,1fr)_auto]'
    : 'grid-cols-[14px_minmax(0,1fr)_auto]';

  return (
    <div className="pt-2">
      {rowError && (
        <p className="text-xs px-1 pb-0.5 text-danger">
          {rowError}
        </p>
      )}
      {/* Mounted while empty so a screen reader hears the note arrive. */}
      <div role="status" aria-live="polite">
        {rowNote && (
          <p className="text-xs px-1 pb-0.5 text-ink-3">
            {rowNote}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-4 px-1 pb-1">
          {t('rail.artifacts.empty')}
        </p>
      ) : (
        <div ref={listRef} className="flex flex-col gap-0.5">
          {visibleRows.map((a, i) => {
            const isPublished = !!a.publishedUrl;
            const menuOpen = openMenuPath === a.path;
            const authorship = authorships[i];
            const title = a.title || (a.path?.split('/').pop() || '');
            // A live app's state, then whom a copy came from, under the title.
            const lines = liveAppLines(a, { liveApps, states: liveAppStates });
            const sublines = lines ? [lines.state, lines.received].filter(Boolean) : [];
            return (
              <Fragment key={a.path}>
                {i > 0 && i === currentCount && (
                  <div
                    role="separator"
                    aria-label={t('rail.artifacts.otherInProject')}
                    className="h-px bg-[var(--border-0)] my-1 mx-1"
                  />
                )}
                <div
                  role="button"
                  tabIndex={0}
                  data-artifact-path={a.path}
                  onClick={() => onOpenArtifact(a)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenArtifact(a);
                    }
                  }}
                  title={`${a.path}${isPublished ? ` · ${t('rail.artifacts.published')}` : ''}${authorship ? ` · ${authorship.label}` : ''}`}
                  className={clsx(
                    'group relative grid items-center gap-2 rounded-md px-1 py-1 text-left',
                    'cursor-pointer transition-colors hover:bg-surface-2',
                    'outline-none focus-visible:ring-2 focus-visible:ring-offset-0 focus-visible:ring-accent [font:inherit]',
                    rowGridCols,
                  )}
                >
                  {/* Icon — picks up the accent color when the artifact
                      has a publishedUrl so the user can spot what's
                      published at a glance without opening each row. */}
                  <span
                    className="inline-flex"
                    style={{ color: isPublished ? 'var(--accent)' : 'var(--ink-4)' }}
                  >
                    {(Ico[iconForRow(a)] || Ico.doc)(13)}
                  </span>
                  {/* Authorship marker. No Tooltip: the row's native
                      `title` already names it, and two hints on one hover is what
                      ui/Tooltip replaced. role="img" so the label is announced. */}
                  {hasAuthorshipMarker && (authorship ? (
                    <span
                      role="img"
                      aria-label={authorship.label}
                      className="inline-flex"
                      style={{ color: 'var(--ink-4)' }}
                    >
                      {Ico.user(12)}
                    </span>
                  ) : (
                    <span aria-hidden="true" />
                  ))}
                  {sublines.length > 0 ? (
                    <span className="flex flex-col min-w-0">
                      <span className="text-sm text-ink truncate">{title}</span>
                      {sublines.map((line) => (
                        <span key={line} className="text-[11px] leading-[1.35] text-ink-4 [overflow-wrap:anywhere]">{line}</span>
                      ))}
                    </span>
                  ) : (
                    <span className="text-sm text-ink truncate">{title}</span>
                  )}
                  {/* Trailing slot: timestamp normally, kebab on hover
                      or while THIS row's menu is open. Shared-slot
                      trick keeps row width stable. */}
                  <span className="relative inline-flex items-center justify-end flex-none min-w-[22px]">
                    <span className={clsx(
                      'text-[10.5px] text-ink-4 transition-opacity',
                      'group-hover:opacity-0',
                      menuOpen && 'opacity-0',
                    )}>
                      {/* Server pre-formats `updated` as a phrase like
                          "updated 3h ago" — strip the redundant leading
                          "updated " so the column reads as a timestamp
                          rather than a sentence. */}
                      {String(a.updated || '').replace(/^updated\s+/i, '')}
                    </span>
                    {/* `contents` keeps the trigger positioned against the slot;
                        the handlers stop menu clicks and keys, which bubble
                        through the portal, from also opening the row. */}
                    <span
                      className="contents"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <OverflowMenu
                        open={menuOpen}
                        onOpenChange={(next) => setOpenMenuPath(next ? a.path : null)}
                        ariaLabel={t('rail.artifacts.actionsAriaLabel')}
                        icon={Ico.moreVert(14)}
                        width={180}
                        items={menuItemsFor(a)}
                        // `justify-end` (not center) pins the kebab to the
                        // right edge of the trailing slot, flush with where
                        // the project-files trash icon lands; the artifact
                        // timestamp ("3h ago") is wider than the project-file
                        // one ("3h"), so a centered kebab floated left.
                        triggerClassName={clsx(
                          'absolute inset-0 inline-flex items-center justify-end',
                          menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                        )}
                      />
                    </span>
                  </span>
                </div>
              </Fragment>
            );
          })}
          <RailShowMore
            hiddenCount={rows.length - collapsedCount}
            expanded={expanded}
            onToggle={() => setExpanded((open) => !open)}
          />
        </div>
      )}

      {shareTarget && (
        <LiveAppShareDialog artifact={shareTarget} onClose={() => setShareTarget(null)} />
      )}

      <ConfirmModal
        open={!!pendingDeleteArtifact}
        title={t('rail.artifacts.deleteTitle', { name: pendingDeleteArtifact?.title || pendingDeleteArtifact?.path?.split('/').pop() || t('rail.artifacts.deleteFallbackName') })}
        message={t('rail.artifacts.deleteMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.keep')}
        destructive
        onClose={() => setPendingDeleteArtifact(null)}
        onConfirm={() => {
          const target = pendingDeleteArtifact;
          setPendingDeleteArtifact(null);
          if (target) onDeleteArtifact(target);
        }}
      />

      <RemoveArtifactDialog
        artifact={removeTarget}
        project={effectiveProject}
        onClose={() => setRemoveTarget(null)}
        onRemoved={(action) => {
          const target = removeTarget;
          setArtifacts((prev) => prev.filter((r) => r.path !== target?.path));
          if (action === REMOVE_ACTION.DELETE && target) noteArtifactDeleted(target);
          revalidate().catch(() => {});
        }}
      />

      {docArt && <DocModal artifact={docArt} conversationId={conversationId} onClose={() => setDocArt(null)} />}

      <ArtifactViewer
        open={!!previewArt}
        artifact={previewArt}
        onClose={() => setPreviewArt(null)}
        onChange={(updated) => {
          setPreviewArt(updated);
          // The whole report: its access and page id too, which the rail's own
          // Download and Delete read, and the rail does not refetch.
          setArtifacts((prev) => prev.map((a) => a.path === updated.path ? { ...a, ...updated } : a));
        }}
        onDelete={(path) => {
          setArtifacts((prev) => prev.filter((a) => a.path !== path));
        }}
        conversationId={conversationId}
        onAddressWithAgent={onAddressWithAgent}
      />
    </div>
  );
}
