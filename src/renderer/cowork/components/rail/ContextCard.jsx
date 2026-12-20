import { diagnostic } from '../../../../shared/diagnostics';
// Context card body — surfaces memories (Project + Global) AND
// project instructions (`.anton/anton.md`) plus any legacy `.context/`
// files. Listed via GET /projects/{name}/files; Working folder hides
// `.anton/` and `.context/` trees except this rail shows instructions
// (and legacy context paths).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { projectLabelByName } from '../../lib/projectLabel';
import clsx from 'clsx';
import Ico from '../Icons';
import { Tooltip } from '../ui';
import {
  attachmentRawUrl,
  deleteAttachment,
  deleteMemory,
  deleteProjectFile,
  fetchAttachments,
  fetchMemory,
  findMemoryEntry,
  labelCategory,
  listProjectFiles,
  moveAttachmentToProject,
  saveMemory,
  uploadAttachments,
  uploadProjectFiles,
  ANTON_PROJECT_INSTRUCTIONS_PATH,
} from '../../api';
import ContextFileModal from '../project/ContextFileModal';
import { ConfirmModal } from '../ConfirmModal';
import { OverflowMenu } from '../OverflowMenu';
import { RailShowMore } from './RailShowMore';
import * as host from '../../../platform/host';
import { useFileDrop, FileDropOverlay } from '../../lib/useFileDrop';
import { openAuthenticatedResource } from '../../lib/authenticatedResource';
import { notUploadedSentence } from '../../lib/projectUploads';
import { refusedUploadsSentence, splitRefusedUploads } from '../../lib/uploadFileTypes';
import { canUseSharedResource, canWriteProjectFiles } from '../../lib/sharedResourceAccess';
import { useOrgMode } from '../../../lib/orgMode';
import { ChatFoldersSection } from './ChatFoldersSection';
import { ChatFoldersOffer } from './ChatFoldersOffer';
import { ActiveConnectionsSection } from './ActiveConnectionsSection';
import { desktopOfferAvailable } from '../../lib/desktopOffer';
import { PROJECT_FILES_CHANGED } from '../sharepoint/SharePointImportModal';
import i18n, { useTranslation } from '../../../lib/i18n';

/*
  Ticket guard for the async loads that paint shared state. Every start claims
  the next ticket and a response only applies while its ticket is still the
  latest, so a read that began before a mutation can never repaint over the
  refresh that mutation triggered.
*/
function useLoadTicket() {
  const latest = useRef(0);
  return useMemo(() => ({
    claim: () => ++latest.current,
    isCurrent: (ticket) => ticket === latest.current,
    invalidate: () => { latest.current += 1; },
  }), []);
}

function relativeAge(ts) {
  if (!ts) return '';
  const d = typeof ts === 'string' ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const secs = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (secs < 60) return i18n.t('common.time.justNow', { ns: 'shell' });
  if (secs < 3600) return i18n.t('common.time.minutesShort', { ns: 'shell', count: Math.floor(secs / 60) });
  if (secs < 86400) return i18n.t('common.time.hoursShort', { ns: 'shell', count: Math.floor(secs / 3600) });
  return i18n.t('common.time.daysShort', { ns: 'shell', count: Math.floor(secs / 86400) });
}

function mergeFileResource(current, fresh) {
  const merged = { ...current, ...fresh };
  const currentModifiedAt = Date.parse(current?.attribution?.lastModifiedAt || '');
  const freshModifiedAt = Date.parse(fresh?.attribution?.lastModifiedAt || '');
  // A synthetic row is the server's explicit tombstone for deleted
  // instructions. Its null attribution timestamp is intentional, not evidence
  // that the response predates the current file, so it must replace every bit
  // of the former resource metadata.
  const freshIsSynthetic = fresh?.synthetic === true;
  // Only an ordering both sides can actually prove keeps the current metadata.
  // A response that simply carries no timestamp is unknown, not older, and
  // must not pin a revoked capability or another member's edit out of view.
  const freshMetadataIsOlder = !freshIsSynthetic
    && Number.isFinite(currentModifiedAt)
    && Number.isFinite(freshModifiedAt)
    && freshModifiedAt < currentModifiedAt;
  if (freshMetadataIsOlder) {
    // A project-file list request can already be in flight when a write
    // succeeds. Do not let that older snapshot replace the PUT response's
    // actor, timestamp, or permission decision when it eventually settles.
    merged.attribution = current.attribution;
    merged.capabilities = current.capabilities;
    merged.modified = current.modified;
    merged.size = current.size;
  }
  if (Object.prototype.hasOwnProperty.call(fresh, 'synthetic')) {
    merged.synthetic = freshMetadataIsOlder ? current.synthetic : fresh.synthetic;
  } else if (fresh.modified != null) {
    // Read/write responses for a real file omit the listing-only synthetic
    // flag. A modification timestamp proves the placeholder now exists.
    merged.synthetic = false;
  }
  return merged;
}

// Hover says what the file is for, not what's in it: memory files grow
// to pages of raw markdown, and clicking opens the editor anyway.
// Message keys; translated at render.
const MEMORY_DESCRIPTIONS = {
  lessons: 'rail.context.memoryDescriptions.lessons',
  rules: 'rail.context.memoryDescriptions.rules',
  profile: 'rail.context.memoryDescriptions.profile',
};

function MemoryRow({ entry, onOpen }) {
  const { t } = useTranslation('shell');
  const descriptionKey = MEMORY_DESCRIPTIONS[entry.category];
  return (
    <Tooltip content={descriptionKey ? t(descriptionKey) : undefined}>
      <button
        type="button"
        onClick={onOpen}
        className={clsx(
          'group grid items-center gap-2 rounded-card-row px-1 py-1 text-left',
          'cursor-pointer transition-colors hover:bg-surface-2',
          'border-0 bg-transparent w-full grid-cols-[14px_minmax(0,1fr)_auto] [font:inherit]'
        )}
      >
        <span className="text-ink-4 inline-flex flex-none">{Ico.code(14)}</span>
        <span className="block truncate text-sm text-ink min-w-0">
          {labelCategory(entry.category) || entry.name}
        </span>
        {entry.modifiedAt && (
          <span className="text-[10.5px] text-ink-4">{relativeAge(entry.modifiedAt)}</span>
        )}
      </button>
    </Tooltip>
  );
}

// Row for a project context file (anton.md or any uploaded file).
// Same visual rhythm as MemoryRow but distinguishes the always-
// present anton.md with a subtle "Project instructions" label.
function attachmentSourceIcon(item) {
  const source = item.source || item.kind || 'file';
  if (source === 'connector') return Ico.link(14);
  if (item.mime && String(item.mime).startsWith('image/')) return Ico.image(14);
  return Ico.doc(14);
}

function SessionAttachmentRow({
  item, menuOpen, onMenuOpenChange, onOpen, menuItems = [],
}) {
  const { t } = useTranslation('shell');
  const label = item.name || item.id || t('rail.context.attachmentFallbackName');
  const when = item.updated_at || item.created_at || item.updatedAt || item.createdAt;
  // The mime/size used to be a second visible line — moved to the
  // hover tooltip so the row is one line like Project Files. Same
  // info, half the vertical weight in the rail.
  const titleSegments = [
    item.note || item.textPreview || null,
    item.mime || null,
    item.size ? `${Math.ceil(item.size / 1024)} KB` : null,
  ].filter(Boolean);
  const titleText = titleSegments.length ? `${label} — ${titleSegments.join(' · ')}` : label;
  const canOpen = !!onOpen;
  const hasMenuActions = menuItems.length > 0;
  return (
    <div
      role={canOpen ? 'button' : undefined}
      tabIndex={canOpen ? 0 : undefined}
      onClick={canOpen ? onOpen : undefined}
      onKeyDown={canOpen
        ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen?.(); } }
        : undefined}
      title={titleText}
      className={clsx(
        'group relative grid items-center gap-2 rounded-card-row px-1 py-1 text-left',
        canOpen && 'cursor-pointer transition-colors hover:bg-surface-2',
        'outline-none focus-visible:ring-2 focus-visible:ring-offset-0 focus-visible:ring-accent grid-cols-[14px_minmax(0,1fr)_auto] [font:inherit]'
      )}
    >
      <span className="text-ink-4 inline-flex flex-none">{attachmentSourceIcon(item)}</span>
      <span className="block truncate text-sm text-ink min-w-0">{label}</span>
      {/* Trailing slot: age normally, kebab on hover or while the
          row's menu is open. Same shared-slot trick as Project Files'
          trash so the row width doesn't jump. */}
      <span className="relative inline-flex items-center justify-end flex-none min-w-4">
        {when ? (
          <span className={clsx(
            'text-[10.5px] text-ink-4 transition-opacity',
            hasMenuActions && 'group-hover:opacity-0',
            menuOpen && 'opacity-0',
          )}>
            {relativeAge(when)}
          </span>
        ) : null}
        {hasMenuActions && (
          <OverflowMenu
            open={menuOpen}
            onOpenChange={onMenuOpenChange}
            ariaLabel={t('rail.context.taskUploadActionsAriaLabel')}
            width={180}
            items={menuItems}
            triggerClassName={clsx(
              'absolute inset-0 inline-flex items-center justify-end',
              menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            )}
          />
        )}
      </span>
    </div>
  );
}

function ContextFileRow({ file, onOpen, onRequestDelete, deletable = true }) {
  const { t } = useTranslation('shell');
  const isAnton = file.path === ANTON_PROJECT_INSTRUCTIONS_PATH;
  const canDelete = deletable && !!onRequestDelete;
  // The row was a <button>, but nesting a <button> inside a
  // <button> is invalid HTML and breaks the trash icon's click in
  // some browsers. Switch the outer to a div with role="button" so
  // the trash can be a real interactive child.
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen?.(); } }}
      title={`${file.path}${file.size ? ` · ${Math.ceil(file.size / 1024)} KB` : ''}`}
      className={clsx(
        'group grid items-center gap-2 rounded-card-row px-1 py-1 text-left',
        'cursor-pointer transition-colors hover:bg-surface-2',
        'outline-none focus-visible:ring-2 focus-visible:ring-offset-0 focus-visible:ring-accent grid-cols-[14px_minmax(0,1fr)_auto] [font:inherit]'
      )}
    >
      <span className="text-ink-4 inline-flex flex-none">{Ico.doc(14)}</span>
      <span className="block truncate text-sm text-ink min-w-0">
        {isAnton ? t('rail.context.instructions') : (file.path || file.name)}
      </span>
      {/* Trailing slot: age normally, trash on hover. Both share
          the same column with relative/absolute stacking so the
          row width doesn't change between hover states. The age
          drives the column's intrinsic width (the trash icon is
          ~14px wide, roughly the same as "1m"/"2h"/"3d"). */}
      <span className="relative inline-flex items-center justify-end flex-none min-w-4">
        {file.modified ? (
          <span className={clsx(
            'text-[10.5px] text-ink-4 transition-opacity',
            canDelete && 'group-hover:opacity-0 group-focus-within:opacity-0',
          )}>
            {relativeAge(file.modified * 1000)}
          </span>
        ) : null}
        {canDelete && (
          <Tooltip content={t('rail.context.deleteFile')}>
            <button
              type="button"
              aria-label={t('rail.context.deleteFileAriaLabel', { name: file.path || file.name })}
              onClick={(e) => {
                // Don't let the click bubble up to the row — that
                // would open the file modal instead of confirming
                // a delete.
                e.stopPropagation();
                onRequestDelete(file);
              }}
              className={clsx(
                'absolute inset-0 inline-flex items-center justify-end',
                'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                'transition-opacity rounded',
                'text-ink-4 hover:text-danger',
                'bg-transparent border-0 cursor-pointer p-0',
              )}
            >
              {Ico.trash(14)}
            </button>
          </Tooltip>
        )}
      </span>
    </div>
  );
}

// A project file that lives in another service (Google Drive, Notion):
// opens there, and removing it only untags it from this project. The caller
// passes the service's own "open in" labels, since each names its service.
function ReferenceRow({ file, icon, openNamedLabel, openLabel, onRequestDelete }) {
  const { t } = useTranslation('shell');
  const openExternally = () => { if (file.url) host.openExternal(file.url); };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={openExternally}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openExternally(); } }}
      title={openNamedLabel}
      className={clsx(
        'group grid items-center gap-2 rounded-card-row px-1 py-1 text-left',
        'cursor-pointer transition-colors hover:bg-surface-2',
        'outline-none focus-visible:ring-2 focus-visible:ring-offset-0 focus-visible:ring-accent grid-cols-[14px_minmax(0,1fr)_auto] [font:inherit]'
      )}
    >
      <span className="text-ink-4 inline-flex flex-none">{icon}</span>
      <span className="block truncate text-sm text-ink min-w-0">{file.name || t('rail.context.untitled')}</span>
      {/* Both actions show together on hover — unlike ContextFileRow's
          single age/trash swap, there's no "normal" state content to
          protect here, so open + delete can just sit side by side. */}
      <span className={clsx(
        'inline-flex items-center gap-1 flex-none transition-opacity',
        'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
      )}>
        <span
          role="button"
          tabIndex={-1}
          aria-hidden
          title={openLabel}
          className="text-ink-4 inline-flex items-center justify-center"
        >
          {Ico.externalLink(12)}
        </span>
        {onRequestDelete && (
          <Tooltip content={t('rail.context.removeFromProjectFiles')}>
            <button
              type="button"
              aria-label={t('rail.context.removeFromProjectFilesAriaLabel', { name: file.name || t('rail.context.fileFallbackName') })}
              onClick={(e) => {
                // Don't let the click bubble up to the row — that would
                // open the file instead of confirming a delete.
                e.stopPropagation();
                onRequestDelete(file);
              }}
              className={clsx(
                'inline-flex items-center justify-center rounded',
                'text-ink-4 hover:text-danger',
                'bg-transparent border-0 cursor-pointer p-0',
              )}
            >
              {Ico.trash(14)}
            </button>
          </Tooltip>
        )}
      </span>
    </div>
  );
}

export function ContextCard({ project, conversationId, refreshKey = 0, onAddGoogleDriveFiles, onAddSharePointFiles, onFetchGoogleDriveFiles, onRemoveGoogleDriveFile,
  onAddNotionPages, onFetchNotionPages, onRemoveNotionPage,
  projects = [],
  // A chat's connections and its turned-off list: passed only by a chat, so a
  // project page shows no connection switches.
  connections, disabledConnections, onToggleConnection, onManageTools,
}) {
  const { t } = useTranslation('shell');
  const [sections, setSections] = useState([]);
  const [projectFiles, setProjectFiles] = useState([]);
  // The server caps the listing. Without surfacing it, a project with more
  // files than the cap looks like a project with exactly that many.
  const [filesTruncated, setFilesTruncated] = useState(false);
  // Google Drive files the user picked via "Attach Google Drive files"
  // below — reference-only (name + link), never downloaded. They live
  // on the connection's _picked_files grant, not in the project folder,
  // so they're tracked separately from `projectFiles` and merged only
  // at render time.
  const [driveFiles, setDriveFiles] = useState([]);
  // Notion pages added to this project, kept the same way as driveFiles.
  const [notionPages, setNotionPages] = useState([]);
  const [sessionAttachments, setSessionAttachments] = useState([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [attachmentsError, setAttachmentsError] = useState(null);
  // `openEntry` is a memory file; `openFile` is a project context
  // file. Both feed into `ContextFileModal` (one component, two
  // wirings) so the UX feels identical regardless of which surface
  // the row was opened from.
  const [openEntry, setOpenEntry] = useState(null);
  const [openFile, setOpenFile] = useState(null);
  // A task upload opened in the file modal — same component/UX as
  // project files, but driven by the attachment's raw URL (no project
  // file path, so the modal renders images inline and opens others in
  // the OS shell rather than doing project-file IO).
  const [openAttachment, setOpenAttachment] = useState(null);
  const [showAll, setShowAll] = useState(false);
  // Row-level delete + header-level upload state.
  // `pendingDeleteFile` drives the ConfirmModal — set when the user
  // clicks the trash icon on a row, cleared on close/confirm. We
  // follow the established ConfirmModal pattern (lifted state +
  // payload) but keep it local to ContextCard rather than prop-
  // drilling up to App.jsx — the delete is internal to the rail
  // and doesn't need to participate in app-level routing.
  const [pendingDeleteFile, setPendingDeleteFile] = useState(null);
  const [pendingDeleteDriveFile, setPendingDeleteDriveFile] = useState(null);
  const [pendingDeleteNotionPage, setPendingDeleteNotionPage] = useState(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  // Separate from uploadBusy: the Drive connect-then-pick flow can now take
  // minutes (waiting on OAuth + the picker), not the near-instant round trip
  // local uploads are. Gating the whole menu trigger on one shared flag
  // would disable the unrelated "Attach files" (local) item for that whole
  // wait — this only disables the "Attach Google Drive files" item itself.
  const [drivePickerBusy, setDrivePickerBusy] = useState(false);
  const [notionPickerBusy, setNotionPickerBusy] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileInputRef = useRef(null);
  // Mirror state for the Task Uploads section — separate from project
  // files because upload/delete hit different endpoints and a busy
  // state in one shouldn't grey out the other.
  const [taskUploadBusy, setTaskUploadBusy] = useState(false);
  const [taskUploadError, setTaskUploadError] = useState('');
  const taskUploadInputRef = useRef(null);
  // Which attachment's kebab menu is currently open. Single-open
  // policy — clicking one closes any other. The popup itself is rendered
  // by the shared Base UI-backed <OverflowMenu>, so it portals out of the
  // RailCard overflow container and keeps keyboard/focus behavior in one
  // place.
  const [openAttachmentMenuId, setOpenAttachmentMenuId] = useState(null);
  const [pendingDeleteAttachment, setPendingDeleteAttachment] = useState(null);
  // Bump to re-run the attachments effect after a mutation (upload /
  // delete / move) without needing to wire `onChanged` up to App.jsx.
  const [attachmentsTick, setAttachmentsTick] = useState(0);
  const bumpAttachments = useCallback(() => setAttachmentsTick((n) => n + 1), []);

  const memoryTicket = useLoadTicket();
  // Mirrors the sections that were actually applied, so a superseded read can
  // still resolve the row the user clicked against the newest listing.
  const appliedSections = useRef([]);

  const applyMemorySections = useCallback((data) => {
    if (!data?.sections) return;
    appliedSections.current = data.sections;
    setSections(data.sections);
    setOpenEntry((prev) => (
      prev?.path ? findMemoryEntry(data.sections, prev.path) || prev : prev
    ));
  }, []);

  const reloadMemory = useCallback(({ forceFresh = false } = {}) => {
    const ticket = memoryTicket.claim();
    return fetchMemory(project, { forceFresh })
      .then((data) => {
        if (!memoryTicket.isCurrent(ticket)) return null;
        applyMemorySections(data);
        return data;
      })
      .catch(() => null);
  }, [project?.id, project?.path, applyMemorySections, memoryTicket]);

  const openMemoryEntry = useCallback((entry) => {
    reloadMemory().then(() => {
      setOpenEntry(findMemoryEntry(appliedSections.current, entry.path) || entry);
    });
  }, [reloadMemory]);

  useEffect(() => {
    reloadMemory();
    return () => { memoryTicket.invalidate(); };
  }, [refreshKey, reloadMemory, memoryTicket]);

  // Every instructions fetch (mount + reload-on-edit) claims a ticket. Without
  // it, saving a context edit and immediately switching projects could let the
  // late response paint into the new project — the same shape of bug
  // WorkingFolderLive had.
  const filesTicket = useLoadTicket();

  // List every file in the working folder (the project root). Anton
  // creates files in here as the project evolves (the instructions
  // file, scratchpad outputs, generated artifacts, etc.). The card
  // surfaces all of them so the user has a single view of the
  // project's real state. Hidden dirs (`.anton/` body, `.git/`, etc.)
  // are filtered out, with the canonical `.anton/anton.md`
  // instructions row pinned to the top so it's always reachable.
  // The slug the file, Drive and Notion reads are keyed on, never shown.
  const projectSlug = project?.name;
  const reloadFiles = useCallback(({ forceFresh = false } = {}) => {
    if (!projectSlug) { setProjectFiles([]); setFilesTruncated(false); return; }
    const ticket = filesTicket.claim();
    listProjectFiles(projectSlug, { forceFresh })
      .then((data) => {
        if (!filesTicket.isCurrent(ticket)) return;
        const all = Array.isArray(data?.files) ? data.files : [];
        setFilesTruncated(data?.truncated === true);
        // Filter: keep the canonical instructions file from `.anton/`
        // but otherwise hide hidden trees (anything starting with `.`
        // at any path segment) so the rail isn't drowned in
        // metadata. Same heuristic as WorkingFolderLive's filter
        // before we switched it to the artifacts-only registry.
        const visible = all.filter((f) => {
          if (!f || f.is_dir) return false;
          const p = String(f.path || '');
          if (p === ANTON_PROJECT_INSTRUCTIONS_PATH) return true;
          // Hide hidden segments.
          if (p.split('/').some((seg) => seg.startsWith('.'))) return false;
          return true;
        });
        // Instructions first, then everything else by mtime desc.
        visible.sort((a, b) => {
          const ai = a.path === ANTON_PROJECT_INSTRUCTIONS_PATH ? 0 : 1;
          const bi = b.path === ANTON_PROJECT_INSTRUCTIONS_PATH ? 0 : 1;
          if (ai !== bi) return ai - bi;
          return (b.modified || 0) - (a.modified || 0);
        });
        setProjectFiles((currentFiles) => {
          const currentByPath = new Map(currentFiles.map((file) => [file.path, file]));
          return visible.map((fresh) => {
            const current = currentByPath.get(fresh.path);
            return current ? mergeFileResource(current, fresh) : fresh;
          });
        });
        // Keep an open modal on the same file while replacing its stale list
        // metadata with the server's latest attribution and capabilities.
        setOpenFile((current) => {
          if (!current?.path) return current;
          const fresh = visible.find((file) => file.path === current.path);
          return fresh ? mergeFileResource(current, fresh) : current;
        });
      })
      .catch(() => {
        if (!filesTicket.isCurrent(ticket)) return;
        setProjectFiles([]);
        // Cleared with the list it described. A flag left set here
        // outlives its listing and reports truncation for a load that
        // never landed.
        setFilesTruncated(false);
      });
  }, [projectSlug, filesTicket]);

  const refreshOpenFileResource = useCallback((resource) => {
    if (!resource || typeof resource !== 'object') return;
    setProjectFiles((currentFiles) => currentFiles.map((current) => (
      current.path === resource.path
        ? mergeFileResource(current, resource)
        : current
    )));
    setOpenFile((current) => (
      current
        ? mergeFileResource(current, { ...resource, path: resource.path || current.path })
        : current
    ));
  }, []);

  useEffect(() => {
    // The notice describes one project's listing: the branch below never
    // reaches reloadFiles, and a switch would show it through the next load.
    setFilesTruncated(false);
    if (!project?.name) {
      setProjectFiles([]);
      // Bump the ticket so any in-flight load from a prior project
      // gets discarded when it finally lands.
      filesTicket.invalidate();
      return;
    }
    reloadFiles();
  }, [project?.name, reloadFiles, filesTicket]);

  // Google Drive reference files live on the connection's _picked_files
  // grant, but each entry is tagged with the project(s) it was added
  // to — App.jsx's fetchGoogleDriveReferenceFiles filters to just this
  // project, so this does depend on `project.name` the same way
  // reloadFiles does.
  const reloadDriveFiles = useCallback(() => {
    if (!onFetchGoogleDriveFiles || !projectSlug) { setDriveFiles([]); return; }
    onFetchGoogleDriveFiles(projectSlug)
      .then((res) => setDriveFiles(Array.isArray(res?.files) ? res.files : []))
      .catch(() => setDriveFiles([]));
  }, [onFetchGoogleDriveFiles, projectSlug]);

  useEffect(() => {
    reloadDriveFiles();
  }, [reloadDriveFiles, refreshKey]);

  // Disconnecting a Google Drive connection elsewhere (Connected Apps and
  // Data, or the in-chat "Modify connection" bubble) removes its
  // _picked_files grant along with the whole vault record, but nothing here
  // was listening for that — the card only refetches on mount/project-switch/
  // refreshKey, none of which disconnect touches. Mirrors the existing
  // `anton:projects-changed` event idiom (see App.jsx) rather than prop-
  // drilling connection state down through ChatView/ProjectsView.
  useEffect(() => {
    window.addEventListener('anton:connections-changed', reloadDriveFiles);
    return () => window.removeEventListener('anton:connections-changed', reloadDriveFiles);
  }, [reloadDriveFiles]);

  const reloadNotionPages = useCallback(() => {
    if (!onFetchNotionPages || !projectSlug) { setNotionPages([]); return; }
    onFetchNotionPages(projectSlug)
      .then((res) => setNotionPages(Array.isArray(res?.files) ? res.files : []))
      .catch(() => setNotionPages([]));
  }, [onFetchNotionPages, projectSlug]);

  useEffect(() => {
    reloadNotionPages();
  }, [reloadNotionPages, refreshKey]);

  useEffect(() => {
    window.addEventListener('anton:connections-changed', reloadNotionPages);
    return () => window.removeEventListener('anton:connections-changed', reloadNotionPages);
  }, [reloadNotionPages]);
  // A SharePoint import can start from the composer as well as here, so the
  // import announces its project and this card refetches that project's files.
  useEffect(() => {
    const onProjectFilesChanged = (event) => {
      if (event?.detail?.project === project?.name) reloadFiles({ forceFresh: true });
    };
    window.addEventListener(PROJECT_FILES_CHANGED, onProjectFilesChanged);
    return () => window.removeEventListener(PROJECT_FILES_CHANGED, onProjectFilesChanged);
  }, [project?.name, reloadFiles]);

  const sessionRelevant = conversationId
    && !String(conversationId).startsWith('tmp-')
    && !!project?.name;
  // Working folders are local paths on this machine: desktop only, and the
  // server refuses them in org mode, so they are hidden rather than refused.
  const orgMode = useOrgMode();
  const canUseWorkingFolders = sessionRelevant && host.isElectron && !orgMode;

  // Cleared while rendering, so switching tasks never paints the previous
  // task's rows with "Loading attachments…". Loading is only set here on
  // conversation change (not on refreshKey), so same-task refetches stay quiet.
  const attachmentsFor = `${Boolean(sessionRelevant)}:${conversationId}`;
  const [clearedFor, setClearedFor] = useState(null);
  if (clearedFor !== attachmentsFor) {
    setClearedFor(attachmentsFor);
    setSessionAttachments([]);
    setAttachmentsError(null);
    setAttachmentsLoading(Boolean(sessionRelevant));
  }
  // Each read starts with no error, as the request below goes out.
  const readKey = sessionRelevant ? `${conversationId}:${refreshKey}:${projectSlug}:${attachmentsTick}` : null;
  const [readStarted, setReadStarted] = useState(null);
  if (readStarted !== readKey) {
    setReadStarted(readKey);
    if (readKey) setAttachmentsError(null);
  }

  useEffect(() => {
    if (!sessionRelevant) {
      return undefined;
    }
    let cancelled = false;
    fetchAttachments(project.name, conversationId)
      .then((data) => {
        if (cancelled) return;
        const raw = Array.isArray(data?.attachments) ? data.attachments : [];
        const sorted = [...raw].sort((a, b) => {
          const ta = new Date(a.updated_at || a.created_at || a.updatedAt || a.createdAt || 0).getTime();
          const tb = new Date(b.updated_at || b.created_at || b.updatedAt || b.createdAt || 0).getTime();
          return tb - ta;
        });
        setSessionAttachments(sorted);
      })
      .catch((err) => {
        if (!cancelled) {
          setSessionAttachments([]);
          setAttachmentsError(err?.message || i18n.t('rail.context.loadAttachmentsFailed', { ns: 'shell' }));
        }
      })
      .finally(() => {
        if (!cancelled) setAttachmentsLoading(false);
      });
    return () => { cancelled = true; };
  }, [sessionRelevant, conversationId, refreshKey, project?.name, attachmentsTick]);

  // Order: Project section first, Global second. The deployment's rules are
  // nothing learned, so they stay on the Memories page.
  const ordered = useMemo(() => {
    const sorted = sections.filter((s) => s.scope !== 'Deployment').sort((a, b) => {
      if (a.scope === 'Project' && b.scope !== 'Project') return -1;
      if (b.scope === 'Project' && a.scope !== 'Project') return 1;
      return 0;
    });
    return sorted.map((s) => ({
      ...s,
      files: (s.files || [])
        .filter((f) => String(f.content || '').trim())
        .map((f) => ({
          ...f,
          scope: s.scope,
        })),
    }));
  }, [sections]);

  const totalMemoryFiles = useMemo(() => ordered.reduce((n, s) => n + s.files.length, 0), [ordered]);
  const totalProjectFiles = projectFiles.length + driveFiles.length + notionPages.length;
  const hasAnyProjectFiles = totalProjectFiles > 0;
  const hasConnections = Array.isArray(connections) && connections.length > 0;

  // Suppress the whole card only when there's truly nothing to act
  // on AND no project to upload into. Inside a project we always
  // render the Files section so the new "+ Add file" / empty-state
  // upload affordance is reachable on a fresh project too.
  const blockGlobalEmpty = !project?.name
    && totalMemoryFiles === 0
    && !hasAnyProjectFiles
    && !hasConnections
    && !sessionRelevant;

  // A viewer of a shared project reads its files and adds, changes or
  // deletes none (ENG-5283); the server refuses each of those too.
  const canWriteFiles = canWriteProjectFiles(project);

  // Drag OS files onto the context card to add them as PROJECT files.
  // Reuses the same upload + reload the "+ Add file" affordance uses.
  const handleProjectFilesDrop = async (files) => {
    if (!files.length || !project?.name) return;
    setUploadError('');
    setUploadBusy(true);
    try {
      const uploaded = await uploadProjectFiles(project.name, files);
      reloadFiles();
      setUploadError(notUploadedSentence(uploaded));
    } catch (err) {
      setUploadError(err?.message || t('rail.context.uploadFailed'));
    } finally {
      setUploadBusy(false);
    }
  };
  const { isDragging: projectFilesDragging, dropHandlers: projectFileDropHandlers } = useFileDrop({
    onFiles: handleProjectFilesDrop,
    disabled: !project?.name || uploadBusy || !canWriteFiles,
  });

  if (blockGlobalEmpty) {
    return (
      <p className="text-sm text-ink-4 px-1 pt-2 pb-1">
        {t('rail.context.emptyMemories')}
      </p>
    );
  }

  return (
    <div className="relative flex flex-col gap-3 pt-2" {...projectFileDropHandlers}>
      <FileDropOverlay active={projectFilesDragging} label={t('rail.context.dropToAdd')} />
      {/* All working-folder files. Instructions row is pinned first;
          the rest follow by most-recent-mtime. >10 files gets a
          fixed-height scroll container so the rail stays compact.
          Always render the section (even when empty) when the
          project is loaded, so the "+ Add file" affordance is
          reachable on fresh projects too. */}
      {project?.name && (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-1 mb-1">
            <span className="section-label">
              {t('rail.context.projectFiles')}{totalProjectFiles > 1 ? ` · ${totalProjectFiles}` : ''}
            </span>
            {canWriteFiles && <OverflowMenu
              icon={Ico.plus(14)}
              label={t('rail.context.addToProject')}
              title={uploadBusy ? t('rail.context.uploading') : t('rail.context.addToProject')}
              disabled={uploadBusy}
              width={220}
              triggerClassName="h-5 w-5 justify-center rounded hover:bg-surface-2"
              items={[
                {
                  id: 'attach-computer',
                  label: t('rail.context.attachFiles'),
                  icon: Ico.upload(14),
                  onClick: () => fileInputRef.current?.click(),
                },
                ...(onAddGoogleDriveFiles ? [{
                  id: 'attach-gdrive',
                  label: drivePickerBusy ? t('rail.context.connecting') : t('rail.context.attachDriveFiles'),
                  icon: Ico.googleDrive(14),
                  disabled: drivePickerBusy,
                  onClick: () => {
                    setDrivePickerBusy(true);
                    setUploadError('');
                    Promise.resolve(onAddGoogleDriveFiles(project?.name))
                      .then(() => reloadDriveFiles())
                      .catch((err) => setUploadError(err?.message || t('rail.context.addDriveFilesFailed')))
                      .finally(() => setDrivePickerBusy(false));
                  },
                }] : []),
                ...(onAddNotionPages ? [{
                  id: 'attach-notion',
                  label: notionPickerBusy ? 'Opening Notion…' : 'Add pages from Notion',
                  icon: Ico.notion(14),
                  disabled: notionPickerBusy,
                  onClick: () => {
                    setNotionPickerBusy(true);
                    setUploadError('');
                    Promise.resolve(onAddNotionPages(project?.name))
                      .then(() => reloadNotionPages())
                      .catch((err) => setUploadError(err?.message || 'Could not add Notion pages.'))
                      .finally(() => setNotionPickerBusy(false));
                  },
                }] : []),
                ...(onAddSharePointFiles && project?.name ? [{
                  id: 'attach-sharepoint',
                  label: t('rail.context.addFromSharePoint'),
                  icon: Ico.folder(14),
                  onClick: () => onAddSharePointFiles(project.name),
                }] : []),
              ]}
            />}
          </div>
          {/* Hidden file input — driven by the visible "+" button so
              we get the OS file picker for free. `multiple` matches
              the upload API which accepts a list. */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={async (e) => {
              const files = Array.from(e.target.files || []);
              // Reset the input so re-uploading the same filename
              // re-triggers `onChange` (browsers dedupe by value).
              e.target.value = '';
              if (!files.length || !project?.name) return;
              setUploadBusy(true);
              setUploadError('');
              try {
                const uploaded = await uploadProjectFiles(project.name, files);
                reloadFiles();
                setUploadError(notUploadedSentence(uploaded));
              } catch (err) {
                setUploadError(err?.message || t('rail.context.uploadFailed'));
              } finally {
                setUploadBusy(false);
              }
            }}
          />
          {uploadError && (
            <p className="text-xs px-1 pb-0.5 text-danger">
              {uploadError}
            </p>
          )}
          {!hasAnyProjectFiles && !uploadBusy && canWriteFiles && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={clsx(
                'flex items-center gap-2 px-1 py-1 rounded-card-row',
                'text-[12px] text-ink-4 hover:text-ink hover:bg-surface-2',
                'cursor-pointer bg-transparent border-0 text-left',
              )}
            >
              <span className="text-ink-4 inline-flex flex-none">{Ico.upload(14)}</span>
              <span>{t('rail.context.emptyProjectFiles')}</span>
            </button>
          )}
          {hasAnyProjectFiles && (
            <div
              className={clsx(
                'flex flex-col gap-0.5',
                totalProjectFiles > 10 && 'overflow-y-auto pr-1 scroll-clean',
              )}
              style={totalProjectFiles > 10 ? { maxHeight: 220 } : undefined}
            >
              {projectFiles.map((f) => (
                <ContextFileRow
                  key={f.path}
                  file={f}
                  onOpen={() => setOpenFile(f)}
                  onRequestDelete={(file) => setPendingDeleteFile(file)}
                  deletable={f.path !== ANTON_PROJECT_INSTRUCTIONS_PATH ? canWriteFiles : (
                    host.isWeb
                    && !f.synthetic
                    && canUseSharedResource(f, 'canDelete')
                    && canUseSharedResource(project, 'canEditInstructions')
                  )}
                />
              ))}
              {driveFiles.map((f) => (
                <ReferenceRow
                  key={`gdrive-${f.id}`}
                  file={f}
                  icon={Ico.googleDrive(14)}
                  openNamedLabel={t('rail.context.openNamedInDrive', { name: f.name })}
                  openLabel={t('rail.context.openInDrive')}
                  onRequestDelete={(file) => setPendingDeleteDriveFile(file)}
                />
              ))}
              {notionPages.map((p) => (
                <ReferenceRow
                  key={`notion-${p._connectionName}-${p.id}`}
                  file={p}
                  icon={Ico.notion(14)}
                  openNamedLabel={t('rail.context.openNamedInNotion', { name: p.name })}
                  openLabel={t('rail.context.openInNotion')}
                  onRequestDelete={(page) => setPendingDeleteNotionPage(page)}
                />
              ))}
            </div>
          )}
          {/* Outside the list on purpose. Above ten rows the list becomes a
              220px scroll box and a truncated listing carries up to 2000
              rows, so nested here the sentence explaining the list was cut
              sat a couple of thousand rows below the visible area. */}
          {filesTruncated && (
            <div
              style={{
                padding: '6px 2px',
                fontSize: 11.5,
                color: 'var(--ink-4)',
              }}
            >
              {t('rail.context.truncated')}
            </div>
          )}
        </div>
      )}

      {sessionRelevant && (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-1 mb-1">
            <span className="section-label">
              {t('rail.context.taskUploads')}{sessionAttachments.length > 1 ? ` · ${sessionAttachments.length}` : ''}
            </span>
            <Tooltip content={t('rail.context.attachToTask')}>
              {/* Native title only while disabled — a disabled button fires no
                  hover/focus events, so the styled Tooltip can't open. */}
              <button
                type="button"
                aria-label={t('rail.context.attachToTask')}
                title={taskUploadBusy ? t('rail.context.uploading') : undefined}
                disabled={taskUploadBusy}
                onClick={() => taskUploadInputRef.current?.click()}
                className={clsx(
                  'inline-flex items-center justify-center',
                  'h-5 w-5 rounded',
                  'text-ink-4 hover:text-ink hover:bg-surface-2',
                  'transition-colors bg-transparent border-0 cursor-pointer',
                  'disabled:opacity-50 disabled:cursor-wait',
                )}
              >
                {Ico.plus(14)}
              </button>
            </Tooltip>
          </div>
          <input
            ref={taskUploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={async (e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = '';
              if (!files.length || !project?.name || !conversationId) return;
              const { allowed, refused } = splitRefusedUploads(files);
              setTaskUploadError(refusedUploadsSentence(refused));
              if (!allowed.length) return;
              setTaskUploadBusy(true);
              try {
                await uploadAttachments(allowed, { projectName: project.name, sessionId: conversationId });
                bumpAttachments();
              } catch (err) {
                setTaskUploadError(err?.message || t('rail.context.uploadFailed'));
              } finally {
                setTaskUploadBusy(false);
              }
            }}
          />
          {taskUploadError && (
            <p className="text-xs px-1 pb-0.5 text-danger">
              {taskUploadError}
            </p>
          )}
          {attachmentsLoading && (
            <p className="text-[12px] text-ink-4 px-1 pb-0.5">{t('rail.context.loadingAttachments')}</p>
          )}
          {attachmentsError && (
            <p className="text-[12px] px-1 pb-0.5 text-[var(--danger-600,#b3261e)]">
              {attachmentsError}
            </p>
          )}
          {!attachmentsLoading && !attachmentsError && sessionAttachments.length === 0 && !taskUploadBusy && (
            <button
              type="button"
              onClick={() => taskUploadInputRef.current?.click()}
              className={clsx(
                'flex items-center gap-2 px-1 py-1 rounded-card-row',
                'text-[12px] text-ink-4 hover:text-ink hover:bg-surface-2',
                'cursor-pointer bg-transparent border-0 text-left',
              )}
            >
              {/* Same attach-paperclip glyph the empty-state used,
                  but the row is now an active "click to upload"
                  affordance — the explicit "+" header button is the
                  primary surface, this is a fallback for when the
                  list is empty and the user might miss the header. */}
              <span className="text-ink-4 inline-flex flex-none">{Ico.attach(14)}</span>
              <span>{t('rail.context.emptyTaskUploads')}</span>
            </button>
          )}
          {!attachmentsLoading
            && sessionAttachments.map((item) => {
              const rawUrl = attachmentRawUrl(project?.name, conversationId, item.id);
              const closeAttachmentMenu = () => setOpenAttachmentMenuId(null);
              const menuItems = [
                /* Desktop has nowhere to open an upload, so it saves it
                   (openAuthenticatedResource) and says Download. */
                rawUrl && {
                  id: 'open',
                  label: host.isWeb ? t('rail.context.open') : t('rail.artifacts.download'),
                  icon: host.isWeb ? Ico.upload(14) : Ico.download(14),
                  onClick: () => {
                    closeAttachmentMenu();
                    openAuthenticatedResource(rawUrl, { filename: item.name }).catch(() => {});
                  },
                },
                {
                  id: 'move',
                  label: t('rail.context.moveToProjectFiles'),
                  icon: Ico.folder(14),
                  onClick: () => {
                    closeAttachmentMenu();
                    // Optimistic: drop from Task uploads right away
                    // so the row disappears the moment the user
                    // clicks. The server move is fast (rename(2) on
                    // local disk) but the followup fetchAttachments
                    // round-trip adds visible latency. We refetch
                    // project files after the server confirms so the
                    // moved row appears in PROJECT FILES, and on
                    // error we reattach the row to TASK UPLOADS.
                    const previous = item;
                    setSessionAttachments((prev) => prev.filter((a) => a.id !== item.id));
                    (async () => {
                      try {
                        await moveAttachmentToProject(project.name, conversationId, item.id);
                        reloadFiles();
                      } catch (err) {
                        setTaskUploadError(err?.message || t('rail.context.moveFailed'));
                        // Restore the row so the user sees the
                        // file still belongs to the task.
                        setSessionAttachments((prev) => {
                          if (prev.find((a) => a.id === previous.id)) return prev;
                          return [previous, ...prev];
                        });
                      }
                    })();
                  },
                },
                { separator: true },
                {
                  id: 'delete',
                  label: t('common.delete'),
                  icon: Ico.trash(14),
                  danger: true,
                  onClick: () => {
                    closeAttachmentMenu();
                    setPendingDeleteAttachment(item);
                  },
                },
              ].filter(Boolean);
              return (
                <SessionAttachmentRow
                  key={item.id}
                  item={item}
                  menuOpen={openAttachmentMenuId === item.id}
                  menuItems={menuItems}
                  onMenuOpenChange={(next) => setOpenAttachmentMenuId(next ? item.id : null)}
                  onOpen={() => {
                    // Open the shared ContextFileModal — same UX as a
                    // project file. The modal shows images, text, Office
                    // files and PDFs inline, and downloads anything else on
                    // web or gives it a Download escape hatch on desktop.
                    setOpenAttachmentMenuId(null);
                    setOpenAttachment(item);
                  }}
                />
              );
            })}
        </div>
      )}

      {canUseWorkingFolders && (
        <ChatFoldersSection key={conversationId} conversationId={conversationId} refreshKey={refreshKey} />
      )}
      {sessionRelevant && !canUseWorkingFolders && desktopOfferAvailable() && <ChatFoldersOffer />}

      {hasConnections && (
        <ActiveConnectionsSection
          key={conversationId}
          connections={connections}
          disabledConnections={disabledConnections}
          onToggleConnection={onToggleConnection}
          onManageTools={onManageTools}
        />
      )}

      {ordered.map((section) => {
        const max = showAll ? section.files.length : 4;
        const visible = section.files.slice(0, max);
        if (visible.length === 0) return null;
        return (
          <div key={section.scope} className="flex flex-col gap-0.5">
            <span className="section-label px-1 mb-1">
              {/* Display label spelled out — "Project" / "Global" on
                  their own read as project metadata, not memory. The
                  vault scope (`section.scope`) is still the canonical
                  id used to save/edit; this is purely the heading
                  shown in the rail. */}
              {section.scope === 'Project' ? t('rail.context.projectMemory')
                : section.scope === 'Global' ? t('rail.context.globalMemory')
                : section.scope}
            </span>
            {visible.map((entry) => (
              <MemoryRow
                key={entry.path || entry.category}
                entry={entry}
                onOpen={() => openMemoryEntry(entry)}
              />
            ))}
            <RailShowMore
              hiddenCount={section.files.length - 4}
              expanded={showAll}
              onToggle={() => setShowAll((all) => !all)}
            />
          </div>
        );
      })}

      <ContextFileModal
        open={!!openEntry}
        title={labelCategory(openEntry?.category) || openEntry?.name || ''}
        subtitle={
          openEntry?.scope === 'Project' && openEntry?.projectName
            ? t('rail.context.projectMemorySubtitle', { name: projectLabelByName(projects, openEntry.projectName) })
            : (openEntry?.scope === 'Global' ? t('rail.context.globalScope') : (openEntry?.scope || ''))
        }
        initialContent={openEntry?.content || ''}
        saver={async (content) => {
          if (!openEntry) return;
          await saveMemory({
            scope: openEntry.scope,
            category: openEntry.category,
            content,
            projectId: openEntry.scope === 'Project' ? openEntry.projectId : null,
          });
        }}
        remover={async () => {
          if (!openEntry) return;
          await deleteMemory({
            scope: openEntry.scope,
            category: openEntry.category,
            projectId: openEntry.scope === 'Project' ? openEntry.projectId : null,
          });
        }}
        emptyMessage={t('rail.context.emptyMemory')}
        placeholder={t('rail.context.memoryPlaceholder')}
        dense
        editable={canUseSharedResource(openEntry, 'canEdit')}
        deletable={canUseSharedResource(openEntry, 'canDelete')}
        attributionResource={openEntry}
        onClose={() => setOpenEntry(null)}
        onChanged={() => { reloadMemory({ forceFresh: true }); }}
      />
      <ContextFileModal
        open={!!openFile}
        projectName={project?.name}
        projectPath={project?.path}
        filePath={openFile?.path}
        isAntonMd={openFile?.path === ANTON_PROJECT_INSTRUCTIONS_PATH}
        // Delete is the file row's own flow (its trash button + confirm).
        remover={null}
        editable={openFile?.path === ANTON_PROJECT_INSTRUCTIONS_PATH
          ? canUseSharedResource(openFile, 'canEdit')
            && canUseSharedResource(project, 'canEditInstructions')
          : canWriteFiles}
        deletable={openFile?.path === ANTON_PROJECT_INSTRUCTIONS_PATH
          ? host.isWeb
            && canUseSharedResource(openFile, 'canDelete')
            && canUseSharedResource(project, 'canEditInstructions')
          : canWriteFiles}
        attributionResource={openFile?.path === ANTON_PROJECT_INSTRUCTIONS_PATH
          ? openFile
          : null}
        onResourceLoaded={refreshOpenFileResource}
        onClose={() => setOpenFile(null)}
        onChanged={() => reloadFiles({ forceFresh: true })}
      />
      {/* Task upload modal — same component, driven by the attachment's
          raw URL. No `projectName`/`projectPath` is passed, so the modal
          does no project-file IO: images render inline from `rawUrl`,
          .xlsx/.docx/.pptx/.pdf open in the document preview, UTF-8 text
          under the inline cap shows as text, and anything else lands in
          'binary' mode, which downloads it on web and offers Download on
          desktop: the OS browser an Open would hand `rawUrl` to carries
          no server token.
          `filePath` is the name only (for the extension checks + header
          title), NOT a real project path, so there is nothing for Edit to
          save to. */}
      <ContextFileModal
        open={!!openAttachment}
        title={openAttachment?.name}
        filePath={openAttachment?.name}
        rawUrl={openAttachment
          ? attachmentRawUrl(project?.name, conversationId, openAttachment.id)
          : ''}
        showRawText
        showEditAction={false}
        // Delete is the attachment row's own flow (its menu + confirm).
        remover={null}
        onClose={() => setOpenAttachment(null)}
        onChanged={() => setOpenAttachment(null)}
      />

      {/* Hover-trash confirm — same in-app pattern as App.jsx's
          delete-task / delete-project modals (ConfirmModal with
          `destructive` style). We don't surface server failures in
          a toast yet — if the DELETE fails the reloadFiles() call
          below will leave the row visible, which is the same self-
          correcting behavior the memory rail uses on edit. */}
      <ConfirmModal
        open={!!pendingDeleteFile}
        title={t('rail.context.deleteFileTitle', { name: pendingDeleteFile?.path || pendingDeleteFile?.name || t('rail.context.fileFallbackName') })}
        message={t('rail.context.deleteFileMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.keep')}
        destructive
        onClose={() => setPendingDeleteFile(null)}
        onConfirm={async () => {
          const target = pendingDeleteFile;
          setPendingDeleteFile(null);
          if (!target || !project?.name) return;
          const isInstructions = target.path === ANTON_PROJECT_INSTRUCTIONS_PATH;
          if (!isInstructions && !canWriteFiles) return;
          if (isInstructions && !(
            canUseSharedResource(target, 'canDelete')
            && canUseSharedResource(project, 'canEditInstructions')
          )) return;
          // Protected instructions stay visible until the server confirms the
          // delete. Ordinary project files keep their historical optimistic UI.
          if (!isInstructions) {
            setProjectFiles((prev) => prev.filter((f) => f.path !== target.path));
          }
          try {
            await deleteProjectFile(project.name, target.path);
            // Instructions have a synthetic always-reachable row after delete,
            // so refresh its cleared content, attribution, and capabilities.
            if (isInstructions) reloadFiles({ forceFresh: true });
          } catch (err) {
            diagnostic("renderer.cowork.components.rail.ContextCard", "ERROR", "context_delete_file_failed", '[context] delete file failed', err);
            setUploadError(err?.message || t('rail.context.deleteFileFailed'));
            // Restore by refetching the canonical list from server.
            reloadFiles();
          }
        }}
      />

      {/* Same pattern as the real-file delete above — optimistic
          remove, reloadDriveFiles() to self-correct on failure. This
          only revokes our own _picked_files bookkeeping; the file
          itself is untouched in Drive. */}
      <ConfirmModal
        open={!!pendingDeleteDriveFile}
        title={t('rail.context.removeDriveFileTitle', { name: pendingDeleteDriveFile?.name || t('rail.context.fileFallbackName') })}
        message={t('rail.context.removeDriveFileMessage')}
        confirmLabel={t('common.remove')}
        cancelLabel="Keep"
        destructive
        onClose={() => setPendingDeleteDriveFile(null)}
        onConfirm={async () => {
          const target = pendingDeleteDriveFile;
          setPendingDeleteDriveFile(null);
          if (!target || !onRemoveGoogleDriveFile) return;
          setDriveFiles((prev) => prev.filter((f) => f.id !== target.id));
          try {
            const res = await onRemoveGoogleDriveFile(target.id, target._connectionName, project?.name);
            if (!res?.ok) throw new Error(res?.reason || t('rail.context.removeFileFailed'));
          } catch (err) {
            diagnostic("renderer.cowork.components.rail.ContextCard", "ERROR", "context_remove_drive_file_failed", '[context] remove drive file failed', err);
            setUploadError(err?.message || t('rail.context.removeFileFailed'));
            reloadDriveFiles();
          }
        }}
      />

      <ConfirmModal
        open={!!pendingDeleteNotionPage}
        title={`Remove "${pendingDeleteNotionPage?.name || 'page'}" from project files?`}
        message="The agent will no longer be pointed to this page in this project. The page itself is not affected in Notion."
        confirmLabel="Remove"
        cancelLabel="Keep"
        destructive
        onClose={() => setPendingDeleteNotionPage(null)}
        onConfirm={async () => {
          const target = pendingDeleteNotionPage;
          setPendingDeleteNotionPage(null);
          if (!target || !onRemoveNotionPage) return;
          setNotionPages((prev) => prev.filter((p) => !(p.id === target.id && p._connectionName === target._connectionName)));
          try {
            const res = await onRemoveNotionPage(target.id, target._connectionName, project?.name);
            if (!res?.ok) throw new Error(res?.reason || 'Could not remove the page.');
          } catch (err) {
            diagnostic("renderer.cowork.components.rail.ContextCard", "ERROR", "context_remove_notion_page_failed", '[context] remove notion page failed', err);
            setUploadError(err?.message || 'Could not remove the page.');
            reloadNotionPages();
          }
        }}
      />

      <ConfirmModal
        open={!!pendingDeleteAttachment}
        title={t('rail.context.deleteFileTitle', { name: pendingDeleteAttachment?.name || pendingDeleteAttachment?.id || t('rail.context.attachmentFallbackLower') })}
        message={t('rail.context.deleteAttachmentMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.keep')}
        destructive
        onClose={() => setPendingDeleteAttachment(null)}
        onConfirm={async () => {
          const target = pendingDeleteAttachment;
          setPendingDeleteAttachment(null);
          if (!target?.id) return;
          // Optimistic remove — same rationale as project-file
          // delete above. The attachments fetch isn't instant, and
          // waiting for it before clearing the row leaves the modal-
          // close → row-still-there gap that felt like "nothing
          // happened".
          setSessionAttachments((prev) => prev.filter((a) => a.id !== target.id));
          try {
            await deleteAttachment(target.id, {
              projectName: project?.name,
              sessionId: conversationId,
            });
          } catch (err) {
            diagnostic("renderer.cowork.components.rail.ContextCard", "ERROR", "context_delete_attachment_failed", '[context] delete attachment failed', err);
            setTaskUploadError(err?.message || t('rail.context.deleteAttachmentFailed'));
            bumpAttachments();
          }
        }}
      />
    </div>
  );
}
