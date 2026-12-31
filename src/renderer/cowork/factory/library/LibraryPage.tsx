import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject,
} from 'react';
import { createLucideIcon, Info } from 'lucide-react';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Tabs, TabPanel } from '../../components/ui/Tabs';
import Ico from '../../components/Icons';
import OverflowMenu from '../../components/OverflowMenu';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref, ProjectFileLinkContext } from '../../components/markdown/markdownReader';
import { KEEPS_CLICK_FOCUS } from '../../lib/clickFocus';
import { copyText } from '../../lib/clipboard';
import { Icon } from '../../components/ui/Icon';
import { PageHeader } from '../../components/collection';
import { LibraryKindChip, PillsRow, ViewPill } from '../parts';
import { WorkspaceBarMenu } from '../workspace/WorkspaceBarMenu';
import {
  attachmentNameOf, isDeletable, pageGroup, readPage, readRelativeLinkPage, refusedLinkPageId,
  type PageDetail, type PageSummary, type WrittenVersion,
} from './pages';
import { FirstReadRefusedLine, MissingFileLine, usePageFileLines, WatcherStoppedNotice } from './PageFileLines';
import { LibraryImageContext } from './pageImages';
import { LibraryReader, type LibraryPageText, type LinkPlace } from './LibraryReader';
import { useLibraryLinks, type LinkNotice, type PageLinks } from './useLibraryLinks';
import { ProjectFileCard } from './ProjectFileCard';
import { usePageImages } from './usePageImages';
import {
  claimPageEdit, finishPageEdit, holdsPageEditClaim, holdsRestorableDraft, PageEditSession, pageEditInUse, releasePageEdit,
  type PageEditHandle, type PageEditView,
} from './PageEditor';
import { relativePageTarget, type RelativePageTarget } from './relativePage';
import { StatusRegion, type ShownLines, type StatusLine } from './StatusRegion';
import { settledPageSaves, type PageSaveRace, type SaveOutcome } from './usePageSave';
import { HistoricalPage } from './HistoricalPage';
import { VersionDiff } from './VersionDiff';
import { VersionsPanel } from './VersionsPanel';
import { VersionHistory } from './VersionHistory';
import { useVersionList } from './useVersionList';
import { LoadError } from './LoadError';
import { PageLinearSync, usePageLinearSync } from './PageLinearSync';
import { PagePanel } from './PagePanel';
import { FindingsSyncLine, resolveFindingsClash, useFindingsSync, useLinearClash } from './FindingsSync';
import { PageOutline } from './PageOutline';
import { PanelCard } from '../parts/PanelCard';
import type { ReaderTray } from './trayReader';
import { PageTrayBody, usePageTrayHost, usePageWriterName } from './usePageTrayHost';
import { clockTime } from './versionLabels';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { findingsAgent, useNewSession } from '../subSessions/newSession';
import { updatePageItems } from './updatePageAction';
import { acceptsFactoryShortcut, dialogOwnsFactoryKeys, remindOnZ } from '../keys/factoryKeys';
import { shiftShortcut, shiftShortcutAria, usesMacShortcuts } from '../../lib/shortcutLabel';
import { useElementWidthOf } from '../../hooks/useElementWidth';
import { focusLibraryHeading } from './focusLibraryHeading';
import { ImagePage } from './ImagePage';
import { usePage } from './usePage';
import './library-page.css';

const MarkdownIcon = createLucideIcon('Markdown', [
  ['rect', { x: '2', y: '5', width: '20', height: '14', rx: '2', key: 'box' }],
  ['path', { d: 'M6 15V9l2.5 3L11 9v6 M16 9v6 m-2-2 2 2 2-2', key: 'mark' }],
]);

/* Reads the page a link on the shown page names: by id, or a relative link's
   target, which must be the project's page at the target's path, found in
   `listed` before a read of the project's list. A newer read, another page,
   closing the page or leaving its pane's navigation aborts the read before. */
function useLinkTarget(pageId: string, projectId: string, navigationActive: boolean, listed?: readonly PageSummary[]) {
  const linkLoad = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => linkLoad.current?.abort(), [pageId]);
  useLayoutEffect(() => {
    if (!navigationActive) linkLoad.current?.abort();
  }, [navigationActive]);
  return async function loadTarget(target: string | RelativePageTarget) {
    linkLoad.current?.abort();
    const controller = new AbortController();
    linkLoad.current = controller;
    const detail = typeof target === 'string' ? await readPage(target, controller.signal)
      : await readRelativeLinkPage(projectId, target, controller.signal, listed);
    if (controller.signal.aborted || !detail) return null;
    return {
      pageId: detail.page_id, text: detail.body_markdown, path: detail.path, version: detail.version, detail,
      attachmentName: attachmentNameOf(detail),
    };
  };
}

/*
 * Answers the page an edit opens on. A save an earlier editor of the page
 * sent as it closed may still be on its way, and its draft would open as a
 * restored one, so the answer waits for it. When this window saved a version
 * that `from` doesn't hold yet, it reads the page again, calls `onStale` so
 * the page's own read catches up and shows a read that fails, and answers
 * the page read, or null when that read fails. An aborted `signal` abandons
 * the wait, which then answers null.
 */
async function pageToEdit(from: PageDetail, onStale: () => void, signal: AbortSignal): Promise<PageDetail | null> {
  const landed = await settledPageSaves(from.page_id);
  if (signal.aborted) return null;
  if (landed === null || landed <= from.version) return from;
  onStale();
  const current = await readPage(from.page_id, signal, from.project_id).catch(() => null);
  return signal.aborted ? null : current;
}

/* A page's wait to open an edit of its page: the claim it holds on that
   edit, and the controller that abandons it. */
interface EditWait {
  pageId: string;
  claim: object;
  controller: AbortController;
}

/*
 * The page's wait to open an edit, from Edit or from the draft look, while
 * one is on its way. `begin` starts a wait that claims the page's edit, and
 * abandons the one before. `take` ends a wait as it answers, and says whether
 * it still was the page's: a wait abandoned meanwhile already let its claim
 * go. A newer wait, another page or closing the page abandons the wait.
 */
function useEditWait(pageId: string) {
  const current = useRef<EditWait | null>(null);
  const end = useCallback(() => {
    const wait = current.current;
    if (!wait) return;
    current.current = null;
    wait.controller.abort();
    releasePageEdit(wait.pageId, wait.claim);
  }, []);
  const begin = useCallback((id: string): EditWait => {
    end();
    const wait: EditWait = { pageId: id, claim: {}, controller: new AbortController() };
    claimPageEdit(id, wait.claim);
    current.current = wait;
    return wait;
  }, [end]);
  const take = useCallback((wait: EditWait): boolean => {
    if (wait.controller.signal.aborted) return false;
    if (current.current === wait) current.current = null;
    return true;
  }, []);
  useLayoutEffect(() => end, [pageId, end]);
  return { begin, take, waiting: () => current.current !== null };
}

/* The Library and a work item's page can both show the same User story.
   Both claim its one edit and wait for an earlier closing save before
   choosing the version to open. An edit opens by itself and never takes
   focus. `writable` says the page shows and takes an edit now, and `active`
   that it has the user's navigation, so it takes the edit from another view
   of the page. */
function useEditOpening({ pageId, page, retry, readOnlyReason, openEditor, editing, writable, active }: {
  pageId: string;
  page: PageDetail | null;
  retry: () => void;
  readOnlyReason: string | null;
  openEditor: (current: PageDetail, claim: object) => void;
  editing: { page: PageDetail; claim: object } | null;
  writable: boolean;
  active: boolean;
}) {
  /* The edit session registers as the page's one edit as it mounts, which
     runs before this, so the claim of the wait that opened it can go. */
  useEffect(() => {
    if (editing) releasePageEdit(editing.page.page_id, editing.claim);
  }, [editing]);
  const editWait = useEditWait(pageId);
  /* Opens the edit a wait answered, or lets the wait's claim go. */
  function settleEditWait(wait: EditWait, current: PageDetail | null, opens: boolean) {
    if (!editWait.take(wait)) return;
    if (current && opens) openEditor(current, wait.claim);
    else releasePageEdit(wait.pageId, wait.claim);
  }
  /* Opens the edit once an earlier one's closing save has settled. The page
     claims the edit while it waits, so another page of it that mounts
     meanwhile leaves the draft to this one. If another view asks for the same
     edit during the wait, only the latest claimant gets an editor. */
  function waitToEdit(from: PageDetail) {
    const wait = editWait.begin(from.page_id);
    void pageToEdit(from, retry, wait.controller.signal).then(current => {
      settleEditWait(wait, current, holdsPageEditClaim(from.page_id, wait.claim));
    });
  }
  /* A local draft opens with the restored notice and Discard. It looks once per page,
     never on a page whose file is read-only, and again after the wait, since
     a save on its way can take the draft. A draft that an edit open in
     another view is writing, or about to open on, isn't one to
     restore. Leave it to the view that owns it. A look whose wait was
     abandoned, as React's development remount abandons it, looks again. */
  const draftLook = useRef<{ pageId: string; wait: EditWait | null } | null>(null);
  useEffect(() => {
    if (!page) return;
    const looked = draftLook.current;
    if (looked?.pageId === page.page_id && !looked.wait?.controller.signal.aborted) return;
    if (readOnlyReason !== null || !holdsRestorableDraft(page)) {
      draftLook.current = { pageId: page.page_id, wait: null };
      return;
    }
    const wait = editWait.begin(page.page_id);
    draftLook.current = { pageId: page.page_id, wait };
    void pageToEdit(page, retry, wait.controller.signal).then(current => {
      if (!wait.controller.signal.aborted) draftLook.current = { pageId: page.page_id, wait: null };
      settleEditWait(wait, current, current !== null && (writable ? holdsPageEditClaim(page.page_id, wait.claim) : holdsRestorableDraft(current, wait.claim)));
    });
  });
  /* The editor opens after loading, so the user types into it with one click and
     focus stays where it is. It never opens on a read-only file, and never
     takes the edit from another view that has it open or is about to open
     it. It looks at each render, so it opens once that edit has closed and
     the page draws again. */
  useEffect(() => {
    if (!writable || !page || editing || readOnlyReason !== null || pageEditInUse(page.page_id)) return;
    waitToEdit(page);
  });
  /* A second view of the same page shares its one writer. Take it over
     once when this view becomes active: the other view's edit finishes
     first, and the wait for its closing save lets this one open on what it saved. */
  const activePage = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !writable || readOnlyReason !== null || !page) {
      activePage.current = null;
      return;
    }
    // A quick switch back can reactivate the editor while its closing save
    // is still pending. Claim it again after that editor has actually left.
    if (editing || activePage.current === page.page_id) return;
    activePage.current = page.page_id;
    if (!pageEditInUse(page.page_id) || editWait.waiting()) return;
    finishPageEdit(page.page_id);
    waitToEdit(page);
  });
}

/* Whether the open edit's file became read-only, which closes the edit once
   its last paste has its link in the draft. The draft stays in the window,
   and opens again once the file takes a save. While the file is still
   read-only, the edit closes only while `shown`. */
function useRetiringEdit(
  editing: { page: PageDetail; claim: object } | null, readOnlyReason: string | null, handle: RefObject<PageEditHandle | null>, shown: boolean,
): boolean {
  // A file can become writable again before the last paste finishes.
  // Keep the retiring editor out of the page until its draft is ready.
  const [suspended, setSuspended] = useState<object | null>(null);
  if (editing && readOnlyReason !== null && suspended !== editing.claim) setSuspended(editing.claim);
  const retiring = editing !== null && editing.claim === suspended;
  useLayoutEffect(() => {
    if (!editing || !retiring) return;
    handle.current?.suspendAutoSave();
    if (shown || readOnlyReason === null) finishPageEdit(editing.page.page_id);
  }, [editing, retiring, readOnlyReason, handle, shown]);
  return retiring;
}

/* The editor handles the shortcut while it has focus. This handles the
   same shortcut on the surrounding controls, including the Versions panel. */
function saveEditShortcut(event: KeyboardEvent, edit: PageEditView) {
  const modifier = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (event.defaultPrevented || event.key.toLowerCase() !== 's' || !modifier || event.altKey || event.shiftKey) return;
  const target = event.nativeEvent.composedPath()[0] ?? event.target;
  if (dialogOwnsFactoryKeys(target) || (target instanceof Element && target.closest('[role="menu"]'))) return;
  event.preventDefault();
  void edit.save();
}

export interface LibraryTabTarget {
  workItemId?: string;
  /* The work item's title, for its tab until the window's list holds the item. */
  workItemTitle?: string;
  id: string;
  /* The page's title and project, as the opener knows them. A link to a
     page whose first read the sidecar refused may know only the page's id. */
  title?: string;
  projectId?: string;
  line?: number;
  heading?: string;
  /* The heading id to open when the page has no `heading`. */
  fallbackHeading?: string;
  /* A tray send whose thread the page opens in view, from a thread address
     or an answered-notes notification. */
  sendId?: string;
}

export type OpenLibraryTab = (page: LibraryTabTarget, detail?: PageDetail) => void;

interface WorkItemDescriptionProps {
  notesPageId: string;
  fileRead?: number;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /* Counts the work item's `tray_send.changed` events. */
  trayChanged?: number;
  /* The line under the text that says who keeps it up to date, with
     Versions: the user and the agents, or the user alone on a to-do, which
     runs no agents. Absent, the line and Versions don't show. */
  caption?: 'shared' | 'yours';
  /* Opens the Versions panel each time it moves above 0, as the work item
     page's More menu asks, on mount too; 0 opens nothing. */
  versionsRequest?: number;
}

/* User stories and Library pages save after the same pause in typing. */
const IN_PLACE_IDLE_MS = 1500;

/* A work item's or a to-do's note, open for typing as a Library page is:
   the editor opens once the note has loaded, without focus, so a click
   anywhere in it places the caret. A read-only file shows its text and its
   line, and takes no caret. */
export function WorkItemDescription(props: WorkItemDescriptionProps) {
  const { notesPageId, fileRead } = props;
  const { t } = useTranslation('factoryLibrary');
  const headingId = useId();
  const read = usePage(notesPageId, fileRead);
  if (read.page) return <Description key={notesPageId} {...props} page={read.page} failed={read.failure !== null} retry={read.retry} />;
  return <section aria-labelledby={headingId} className="library-in-place font-body text-[13px] leading-[1.5] text-ink-2">
    <h2 id={headingId} className="sr-only">{t('description')}</h2>
    {read.failure ? <LoadError message={t('pageLoadError')} retry={read.retry} /> : <span role="status">{t('loading')}</span>}
  </section>;
}

/* The User story is the Library page's editor, tray, file warnings and
   Versions panel in the work item's column. */
function Description({
  notesPageId: pageId, onOpenPage, navigationActive = true, visible = true, connected = true, trayChanged = 0, caption,
  versionsRequest = 0, page, failed, retry,
}: WorkItemDescriptionProps & { page: PageDetail; failed: boolean; retry: () => void }) {
  const { t } = useTranslation('factoryLibrary');
  /* The note's images, read as the Library reader reads a page's, so an
     image pasted or dropped into the User story shows. */
  const pageImages = usePageImages(pageId, page.path, page.body_markdown, page.version);
  const box = useRef<HTMLElement>(null);
  const headingId = useId();
  const links = useRef<AbortController | null>(null);
  const [linkError, setLinkError] = useState<'pageNotFound' | 'pageLoadFailed' | null>(null);
  useLayoutEffect(() => () => links.current?.abort(), [navigationActive]);
  async function openNoteLink(href: string) {
    if (!onOpenPage) return;
    const absolute = parseLibraryHref(href, page.page_id);
    const relative = absolute ? null : parseRelativeLibraryHref(href);
    const fragment = absolute ?? relative;
    const target = relative ? relativePageTarget(page.path, relative.path) : null;
    if (!fragment) return;
    links.current?.abort();
    const controller = new AbortController();
    links.current = controller;
    setLinkError(null);
    const place = {
      line: fragment.line ?? undefined, heading: fragment.heading, fallbackHeading: fragment.fallbackHeading,
      ...(fragment.sendId && { sendId: fragment.sendId }),
    };
    try {
      const detail = absolute?.pageId === page.page_id ? page
        : absolute ? await readPage(absolute.pageId, controller.signal)
          : target && await readRelativeLinkPage(page.project_id, target, controller.signal);
      if (controller.signal.aborted) return;
      if (detail) {
        onOpenPage({ id: detail.page_id, title: detail.title, projectId: detail.project_id, ...place }, detail);
      } else setLinkError('pageNotFound');
    } catch (error) {
      if (controller.signal.aborted) return;
      /* A page whose first read the sidecar refused opens in its own tab,
         which reads it and says why. */
      const refusedId = refusedLinkPageId(error, absolute?.pageId);
      if (refusedId) onOpenPage({ id: refusedId, ...place });
      else setLinkError('pageLoadFailed');
    }
  }
  const files = usePageFileLines({ page, connected, onRestored: retry, focusHeading: () => box.current?.focus() });
  const [editing, setEditing] = useState<{ page: PageDetail; claim: object } | null>(null);
  const [versions, setVersions] = useState(false);
  const [versionsAsked, setVersionsAsked] = useState(0);
  if (versionsRequest !== versionsAsked) {
    setVersionsAsked(versionsRequest);
    if (versionsRequest > 0) setVersions(true);
  }
  const [diff, setDiff] = useState<{ before: number; after: number } | null>(null);
  const [history, setHistory] = useState<number | null>(null);
  const agent = usePageWriterName(page);
  /* The tray shows under the text only while it holds something. A send's
     outcome or a failed highlight asks for the user's eye there. */
  const [trayShown, setTrayShown] = useState(false);
  const [trayAsks, showTray] = useReducer((n: number) => n + 1, 0);
  const trayBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (trayAsks > 0) trayBox.current?.scrollIntoView({ block: 'nearest' });
  }, [trayAsks]);
  const host = usePageTrayHost({
    page, writer: agent || null, writerContext: page.writer_context, headVersion: page.version, connected, changed: trayChanged,
    trayShown: trayShown && visible, onShowTray: showTray, onStalePage: retry,
  });
  if (host.holdsSomething !== trayShown) setTrayShown(host.holdsSomething);
  function showThread(id: string) {
    setDiff(null);
    host.showThread(id);
  }

  /* Whether the edit has gone to another view of the note. */
  const [yielded, setYielded] = useState(false);
  function openEditor(current: PageDetail, claim: object) {
    setDiff(null);
    setYielded(false);
    setEditing({ page: current, claim });
  }
  /* The User story opens its edit only while it shows, and leaves
     it to the views that show meanwhile. It opens nothing after a failed
     read until a read answers: an opening behind this window's own save
     reads the page again, and a read that keeps failing would read again
     at each render. */
  useEditOpening({
    pageId, page, retry, readOnlyReason: files.readOnlyReason, openEditor, editing, writable: visible && !failed, active: navigationActive,
  });
  const editHandle = useRef<PageEditHandle>(null);
  const retiring = useRetiringEdit(editing, files.readOnlyReason, editHandle, true);
  function showReader(claim: object) {
    setEditing(current => (current?.claim === claim ? null : current));
    setYielded(true);
    setDiff(null);
    retry();
  }
  /* Avoid mounting a reader and loading its images just before the editor. */
  const opening = visible && navigationActive && !failed && files.readOnlyReason === null && !editing && !yielded;
  function layout(edit: PageEditView | null) {
    return <div role="presentation" className="flex min-w-0 flex-col gap-3"
      onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})}>
      <section ref={box} tabIndex={-1} aria-labelledby={headingId}
        className="library-in-place grid min-w-0 gap-2 rounded-sm font-body text-[13px] leading-[1.5] text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        {files.confirmModal}
        <h2 id={headingId} className="sr-only">{t('description')}</h2>
        {files.lines}
        {linkError && <LoadError message={t('reader.' + linkError, { ns: 'factory' })} />}
        {failed && <LoadError message={t('pageLoadError')} retry={retry} />}
        {/* The save line sits under the text, so a save after each pause
            never moves the line the user types in. */}
        {edit ? <>
          <StatusRegion lines={edit.notices} linesClassName="grid gap-2" place={edit.place} />
          {/* The editor grows with the text, so the side around it scrolls
              the whole document as one, with the cards under it. */}
          <div className={diff ? 'hidden' : 'flex min-w-0 flex-col'}>{edit.body}</div>
          {edit.statusText}
          <StatusRegion lines={edit.spoken} />
        </> : !diff && (opening ? <span role="status">{t('loading')}</span> : <LibraryImageContext.Provider value={pageImages}>
          <MarkdownContent text={page.body_markdown} reader readerPageId={pageId} onLibraryLink={openNoteLink} />
        </LibraryImageContext.Provider>)}
        {diff && <VersionDiff pageId={pageId} {...diff} agent={null} writerSessionId={null}
          editBase={edit?.baseVersion} onClose={() => setDiff(null)} />}
      </section>
      {caption && <div className="flex flex-wrap items-baseline gap-x-1 font-body text-xs text-ink-3">
        <span>{t(caption === 'shared' ? 'descriptionEdit.shared' : 'descriptionEdit.yours')} ·</span>
        <Button variant="link" aria-expanded={versions} onClick={() => setVersions(!versions)}>
          {t('descriptionEdit.versions')}</Button>
      </div>}
      {versions && <VersionsPanel pageId={pageId} headVersion={Math.max(page.version, edit?.baseVersion ?? 0)} connected={connected}
        readOnlyReason={files.readOnlyReason} agent={null} writerSessionId={null} editBase={edit?.baseVersion}
        onCompare={(before, after) => {
          /* The side that scrolls the text loses its place under a shorter diff. */
          edit?.place.note();
          setDiff({ before, after });
        }} onRestored={retry} onFileRefused={retry} />}
      {trayShown && <div ref={trayBox}><PanelCard title={t('pageView.comments')} count={host.noteCount}>
        <PageTrayBody host={host} page={page} showUserAddedNotice onOpenThread={showThread} />
      </PanelCard></div>}
      {history !== null && visible && <HistoricalPage key={history} pageId={pageId} version={history} title={page.title}
        onClose={() => setHistory(null)} />}
      {host.overlays}
    </div>;
  }
  return editing ? <PageEditSession page={editing.page} headVersion={page.version} agent={null} writerSessionId={null}
    connected={connected} focusOnOpen={false} visible={visible} covered={diff !== null} takesImages="note" savesRestoredDraft
    idleMs={IN_PLACE_IDLE_MS} onLibraryLink={openNoteLink} readerPageId={pageId} latest={page}
    tray={host.readerTray({
      canPlaceThreads: !failed && diff === null && history === null && visible, stacksThreads: true,
      onToggle: showTray, onOpenVersion: setHistory,
    })}
    onBodyShown={() => setDiff(null)} onFinished={() => showReader(editing.claim)}
    handle={editHandle}>{edit => layout(retiring ? null : edit)}</PageEditSession> : layout(null);
}

/* The page's two views: the page's text, and every version of it. */
type PageView = 'page' | 'activity';

/* The pane width under which the right panel starts closed: there it takes
   half the pane (library-page.css), which leaves the text too little room. */
const NARROW_PANE = 720;

export interface LibraryPageProps {
  line?: number;
  heading?: string;
  fallbackHeading?: string;
  /* A tray send whose thread the page brings into view on each new visit. */
  sendId?: string;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  navigation?: object;
  visible?: boolean;
  summary: PageSummary;
  listed: boolean;
  /* The page's project's listed and reminded pages as the Library list last
     read them, which a relative link looks for its page in before it reads
     the list again. */
  listedPages?: readonly PageSummary[];
  /* False while the sidecar is unreachable and the Library shows its last list. */
  connected: boolean;
  written?: WrittenVersion | null;
  /* Counts the page's `tray_send.changed` events, so its tray reads again. */
  trayChanged?: number;
  openedVersion?: number;
  opened?: PageDetail;
  refreshRead?: number;
  /* The own name of the project's Library folder, which an image's page puts
     before the image's folder: undefined until the host has read it, and null
     when it names none or can't be read. */
  folderName?: string | null;
  /* The way back to the Library's list, and to the page before a linked
     one, for a host outside the workspace, whose pane bar carries both
     there. The page draws them as a crumb row above its title. */
  onList?: () => void;
  onBack?: () => void;
  initialScrollTop?: number;
  onScrollPosition?: (top: number) => void;
  onMissing?: (id: string) => void;
  onLinkedPage: (page: PageDetail, previousScrollTop: number, place: LinkPlace) => void;
  onDisplayed: (page: PageDetail) => void;
  onMarkUnread: (page: PageSummary) => void;
  markDisabled: boolean;
  onRemind?: (page: PageSummary, anchor: HTMLElement | null) => void;
  remindDisabled?: boolean;
  markError: ReactNode;
  /* Archives the shown page. Without it, the page offers no Archive or
     Remove from the Library. */
  onMoveToTrash?: (page: PageSummary) => void;
  trashDisabled?: boolean;
  /* Reads the Library list again after a Restore file the sidecar answered.
     A refused one changes nothing the list's stream would announce. */
  onFileRestored?: () => void;
}

/* A Library page: an image on its own page, and every other kind in the reader. */
export function LibraryPage(props: LibraryPageProps) {
  return props.summary.kind === 'image' ? <ImagePage key={props.summary.page_id} {...props} /> : <MarkdownPage {...props} />;
}

function MarkdownPage({
  summary: initial, line, heading, fallbackHeading, sendId, onOpenPage, navigation, navigationActive = true, visible = true, listed, listedPages, connected, written,
  trayChanged = 0,
  openedVersion, opened, refreshRead, initialScrollTop,
  onList, onBack, onLinkedPage, onDisplayed, onMarkUnread, markDisabled, markError, onMoveToTrash, trashDisabled = false,
  onFileRestored, onRemind, remindDisabled = false, onScrollPosition, onMissing,
}: LibraryPageProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const { page, failure, retry, loadedAt } = usePage(initial.page_id, refreshRead, initial, opened, onMissing, visible);
  const error = failure !== null;
  const stopped = page?.watcher_stopped;
  /* The version the page's first read showed, which the line about a saved
     version counts from, and the page's head as its last read showed it,
     which its versions, its threads, its edit and its panel follow. Both
     come from the page's detail: the list row of a file Cowork hadn't read
     says version 0 while the read that opened the page took version 1.
     Another page counts from its own first read. Until the first read
     answers, the row's head stands in. */
  const [firstRead, setFirstRead] = useState<{ pageId: string; version: number } | null>(null);
  if (page && firstRead?.pageId !== page.page_id) setFirstRead({ pageId: page.page_id, version: page.version });
  const firstVersion = page && firstRead?.pageId === page.page_id ? firstRead.version : null;
  const headVersion = page?.version ?? initial.head_version;
  const canonicalItem = page?.is_findings_document ? page.work_item_id : null;
  const inbox = useInboxSnapshot();
  const source = canonicalItem ? inbox?.work_items.find(item => item.id === canonicalItem)?.sources.find(link => link.provider === 'linear') : undefined;
  const sync = useFindingsSync(canonicalItem, initial.page_id, headVersion, visible, connected, source?.url, refreshRead);
  const upload = usePageLinearSync(initial.page_id, headVersion, visible, connected, !!page && !canonicalItem);
  const syncState = canonicalItem ? sync : upload;
  const clash = useLinearClash(initial.page_id, syncState.state, syncState.busy || !connected, action => {
    if (canonicalItem) resolveFindingsClash(sync, canonicalItem, action);
    else void upload.act(action);
  }, page);
  const linearHead = syncState.state?.common_version;
  useEffect(() => {
    if (visible && linearHead != null && linearHead > headVersion) retry();
  }, [visible, linearHead, headVersion, retry]);
  /* A first read the sidecar refused because Cowork can't keep the file of a
     page with no version yet. */
  const firstReadRefused = !page && failure?.kind === 'refused' ? failure.refusal : null;
  const summary = listed || !page ? initial : page;
  const newSession = useNewSession(findingsAgent(inbox, canonicalItem, summary.writer_session_id));
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);
  const article = useRef<HTMLElement>(null);
  /* Anchor the reminder picker to the menu in the workspace bar. */
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const loadTarget = useLinkTarget(summary.page_id, summary.project_id, navigationActive, listedPages);
  const [sourceFor, setSourceFor] = useState<string | null>(null);
  if (sourceFor && sourceFor !== summary.page_id) setSourceFor(null);
  const sourceMode = sourceFor === summary.page_id;
  const [copyFailedFor, setCopyFailedFor] = useState<string | null>(null);
  /* The page whose Activity view shows. Another page opens on its Page
     view, and so does this page when it shows again. */
  const [activityFor, setActivityFor] = useState<string | null>(null);
  if (activityFor !== null && activityFor !== summary.page_id) setActivityFor(null);
  const view: PageView = activityFor === summary.page_id ? 'activity' : 'page';
  /* A diff belongs to the view that opened it, so a switch closes it. */
  const showView = (next: PageView) => {
    setDiff(null);
    setActivityFor(next === 'activity' ? summary.page_id : null);
  };
  const [history, setHistory] = useState<{ pageId: string; version: number } | null>(null);
  if (history && history.pageId !== summary.page_id) setHistory(null);
  const [diff, setDiff] = useState<{ pageId: string; before: number; after: number } | null>(null);
  // A diff belongs to the page it opened on, so leaving that page closes it.
  if (diff && diff.pageId !== summary.page_id) setDiff(null);
  /* The page's box fills its pane and can change when its file becomes
     read-only. The pane is narrow under NARROW_PANE. A width of 0 says nothing:
     the box is not measured yet, or the workspace hides its pane. So the
     pane reads as wide until measured, and a hidden pane keeps the answer
     its last width gave. */
  const [pageBox, setPageBox] = useState<HTMLDivElement | null>(null);
  const paneWidth = useElementWidthOf(pageBox);
  const [narrow, setNarrow] = useState(false);
  if (paneWidth > 0 && (paneWidth < NARROW_PANE) !== narrow) setNarrow(paneWidth < NARROW_PANE);
  /* Whether the right panel shows. It shows with the page, but starts closed
     in a narrow pane, where it would leave the text too little room. Once
     the user opens or closes it, that choice wins over the default for as
     long as the page shows, and so does a send or a highlight that needs the
     user's eye, which opens it again. */
  const [chosenPanel, setChosenPanel] = useState<boolean | null>(null);
  const panelOpen = chosenPanel ?? !narrow;
  const panelId = useId();
  // The list also refreshes when a work item is renamed without a new report version.
  const agent = usePageWriterName(summary);
  const host = usePageTrayHost({
    page: summary, writer: agent || null, writerContext: page?.writer_context, headVersion, connected, changed: trayChanged,
    trayShown: panelOpen, onShowTray: () => setChosenPanel(true), onStalePage: retry,
  });
  /* Brings a send's thread on this page into view, over the page's diff. */
  function showThread(id: string) {
    setDiff(null);
    host.showThread(id);
  }
  /* Each visit that names a send, a new navigation in the workspace, brings
     its thread into view once (React's "adjust state when a prop changes"). */
  const [threadVisit, setThreadVisit] = useState<{ navigation?: object; sendId?: string }>({});
  if (threadVisit.navigation !== navigation || threadVisit.sendId !== sendId) {
    setThreadVisit({ navigation, sendId });
    if (sendId) showThread(sendId);
  }
  /* Keep the opening version for the entire session. Later reads go through
     its newer-version checks, including while the source is showing. */
  const [editing, setEditing] = useState<{ page: PageDetail; claim: object } | null>(null);
  if (editing && editing.page.page_id !== summary.page_id) setEditing(null);
  const editHandle = useRef<PageEditHandle>(null);
  const scroll = useRef(0);
  const reportScroll = useCallback((top: number) => {
    scroll.current = top;
    onScrollPosition?.(top);
  }, [onScrollPosition]);
  /* A closing save can race another write during a handoff to a second pane. */
  const [readRace, setReadRace] = useState<{ pageId: string; race: PageSaveRace } | null>(null);
  /* The lines Read's status region showed. The header that holds the region
     moves when the page's own diff opens or closes, which mounts the region
     again, and a line it showed comes back in place rather than as news. */
  const [readLinesShown, setReadLinesShown] = useState<ShownLines>(() => new Set());
  const recordReadLines = useCallback((keys: readonly string[]) => {
    setReadLinesShown(shown => new Set([...shown, ...keys]));
  }, []);
  const links: PageLinks<LibraryPageText & { detail: PageDetail }> = {
    loadPage: loadTarget, onScrollPosition: reportScroll, navigation, navigationActive, line, heading, fallbackHeading,
    loadRelativePage: async (path, fromPageId) => {
      if (page?.page_id !== fromPageId) return null;
      const target = relativePageTarget(page.path, path);
      return target ? loadTarget(target) : null;
    },
    onOpenPage: onOpenPage ? ({ detail }, fragment) => onOpenPage({
      id: detail.page_id, title: detail.title, projectId: detail.project_id, ...fragment,
    }, detail) : undefined,
    onOpenRefusedPage: onOpenPage ? (id, fragment) => {
      const row = listedPages?.find(listedPage => listedPage.page_id === id);
      onOpenPage({ id, ...(row && { title: row.title, projectId: row.project_id }), ...fragment });
    } : undefined,
    onOpenThread: showThread,
    onDisplayPage: ({ detail }, top, place) => onLinkedPage(detail, top, place),
  };
  const [linkNotice, setLinkNotice] = useState<LinkNotice>(null);
  const [jump, setJump] = useState<LinkPlace | null>(null);
  const visit = useMemo(() => ({ pageId: summary.page_id, navigation, line, heading, fallbackHeading }),
    [summary.page_id, navigation, line, heading, fallbackHeading]);
  const [previousVisit, setPreviousVisit] = useState(visit);
  if (previousVisit !== visit) {
    setPreviousVisit(visit);
    if (line || heading || sendId) {
      setActivityFor(null);
      setDiff(null);
    }
    setJump(null);
    setLinkNotice(null);
  }
  useLayoutEffect(() => { scroll.current = initialScrollTop ?? 0; }, [visit, initialScrollTop]);
  const openLink = useLibraryLinks(summary.page_id, {
    ...links, scrollTop: () => scroll.current, jump: setJump, setNotice: setLinkNotice,
  });
  const navigationTarget = jump ? { ...jump, top: 0, visit: jump } : {
    line: line ?? undefined, heading: heading ?? undefined, fallbackHeading: fallbackHeading ?? undefined,
    top: initialScrollTop, visit,
  };
  const attachmentName = page && attachmentNameOf(page);
  const renderFile = useCallback(({ name }: { name: string }) => (
    name === attachmentName ? <ProjectFileCard key={summary.page_id} pageId={summary.page_id} name={name} /> : null
  ), [summary.page_id, attachmentName]);
  async function copyAddress() {
    const copied = await copyText(libraryMarkdownAddress(summary.page_id, summary.title));
    setCopyFailedFor(copied ? null : summary.page_id);
  }
  const opensAt = openedVersion ?? firstVersion;
  const saved = written && page && opensAt !== null && written.version > opensAt && page.version === written.version
    ? written : null;
  function versionLine(version: WrittenVersion): string {
    // An agent started to update the page saves it under its own name.
    const saver = version.actor_name ? agentNameOf(t, inbox?.sessions ?? [], { name: version.actor_name, projectId: summary.project_id }) : agent;
    if (version.concurrent_with === null) return t('versions.saved', { writer: saver, version: version.version });
    if (version.concurrent_actor === 'external') {
      return t('versions.afterOutsideEdit', { writer: saver, version: version.version, earlier: version.concurrent_with });
    }
    return t('versions.raced', { first: version.concurrent_with, second: version.version });
  }
  const group = pageGroup(summary.kind);
  const shownDiff = diff?.pageId === summary.page_id ? diff : null;
  function openMarginThread(id: string) {
    showView('page');
    showThread(id);
  }
  const knownVersion = Math.max(headVersion, initial.head_version, written?.version ?? 0, linearHead ?? 0);
  const versionList = useVersionList(summary.page_id, knownVersion, connected);
  /* The right panel's toggle, which takes focus when ] closes the panel
     from inside it, and the Activity view, which takes it after a restore. */
  const panelToggle = useRef<HTMLButtonElement>(null);
  const activityView = useRef<HTMLDivElement>(null);
  function togglePanel() {
    setChosenPanel(!panelOpen);
  }
  /* ] from inside the panel closes it, which takes away what had focus, so
     focus goes to the toggle that opens it again. */
  function closePanel() {
    setChosenPanel(false);
    panelToggle.current?.focus({ preventScroll: true });
  }
  /* Focus goes to the Activity view once it shows its list: after See all,
     and after closing a diff the Activity view showed, which takes away the
     diff's Close button. */
  const focusActivity = useRef(false);
  useLayoutEffect(() => {
    if (!focusActivity.current || diff || view !== 'activity') return;
    focusActivity.current = false;
    activityView.current?.focus();
  }, [diff, view]);
  /* See all shows every version in the Activity view. When the view already
     lists them, nothing renders again, so focus moves at once. */
  function seeAllVersions() {
    if (view === 'activity' && !diff) {
      activityView.current?.focus();
      return;
    }
    focusActivity.current = true;
    showView('activity');
  }
  const raced = saved?.concurrent_with ?? null;
  /* Archives the page, once `saved` ends when it is given. In Edit, that is
     the draft's save: the sidecar refuses a save of an archived page, as it
     would the save the editor sends as the archive closes the page. The
     archive goes ahead whatever the save left, and a draft a failed save
     kept stays in the window. */
  const moveToTrash = onMoveToTrash && isDeletable(summary.kind) ? (saved?: Promise<unknown>) => {
    if (saved) void saved.then(() => onMoveToTrash(summary));
    else onMoveToTrash(summary);
  } : undefined;
  const restoreFocus = useRef(false);
  const files = usePageFileLines({
    page, connected, removeDisabled: trashDisabled,
    onRemove: moveToTrash && (() => moveToTrash(editHandle.current?.saveBeforeArchive())),
    onRestored: () => {
      retry();
      onFileRestored?.();
    },
    focusHeading: () => {
      if (article.current) focusLibraryHeading(article.current);
      else restoreFocus.current = true;
    },
  });
  /* The line a refused first read shows. A first read that finds no file
     (`page_file_missing`) shows the missing-file line, with no Restore file,
     since the page has no version to write back. */
  const firstReadLine = firstReadRefused === 'missing'
    ? <MissingFileLine title={summary.title} onRemove={moveToTrash && (() => moveToTrash())} removeDisabled={trashDisabled} />
    : firstReadRefused && <FirstReadRefusedLine state={firstReadRefused} />;
  const [yielded, setYielded] = useState<string | null>(null);
  function openEditor(current: PageDetail, claim: object) {
    setReadRace(null);
    setYielded(null);
    setEditing({ page: current, claim });
  }
  const writable = visible && !error && files.readOnlyReason === null;
  useEditOpening({
    pageId: summary.page_id, page, retry, readOnlyReason: files.readOnlyReason, openEditor, editing, writable, active: navigationActive,
  });
  // Leave Activity mounted while the user is looking at it.
  const retiring = useRetiringEdit(editing, files.readOnlyReason, editHandle, view === 'page');
  useLayoutEffect(() => {
    if (!editing || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) focusLibraryHeading(article.current);
  }, [editing]);
  /* After the final save, yield the editor to its next owner. Refresh
     the reader if the save landed and retain any race notice. */
  function showReader({ state, race: raceRun }: SaveOutcome, from: PageDetail, claim: object) {
    const shown = state.kind === 'saved' ? Math.max(state.version, from.version) : from.version;
    if (!page || shown > page.version) retry();
    setDiff(null);
    setYielded(from.page_id);
    setReadRace(raceRun && { pageId: from.page_id, race: raceRun });
    setEditing(current => current?.claim === claim ? null : current);
  }
  function versionAlert(line: string, compare: { before: number; after: number } | null): ReactNode {
    return <Alert actions={compare && <Button size="sm"
      onClick={() => setDiff({ pageId: summary.page_id, ...compare })}>{t('versions.showDiff')}</Button>}>
      {line}</Alert>;
  }
  /* Opens the reminder picker under the More button. */
  function remind() {
    onRemind?.(summary, menu?.querySelector('button') ?? null);
  }
  /* The race shows until a newer version is announced. */
  const race = readRace?.pageId === summary.page_id && !(saved && saved.version > readRace.race.second)
    ? readRace.race : null;
  /* In Read, the page's lines scroll with the text inside the reader's
     column. While the page loads, or a version diff replaces the reader,
     they sit in the same column above them. */
  const headerInReader = !!page && !(shownDiff && view === 'page');
  const markdownButton = useRef<HTMLButtonElement>(null);
  const canToggle = !!editing && !retiring && view === 'page' && !history && !diff && files.readOnlyReason === null;
  const toggleSource = useCallback(() => {
    setSourceFor(current => current === summary.page_id ? null : summary.page_id);
  }, [summary.page_id]);
  const lastMode = useRef({ pageId: summary.page_id, sourceMode });
  useLayoutEffect(() => {
    if (lastMode.current.pageId === summary.page_id && lastMode.current.sourceMode !== sourceMode) editHandle.current?.focus();
    lastMode.current = { pageId: summary.page_id, sourceMode };
  }, [sourceMode, summary.page_id]);
  useEffect(() => {
    if (!navigationActive || !visible) return;
    function pageKey(event: globalThis.KeyboardEvent) {
      const target = event.composedPath()[0] ?? event.target;
      // The workspace can park focus on this pane until the first click.
      const atPage = target === document.body || target === article.current?.closest('[data-factory-key-view]');
      if (atPage && onRemind && !remindDisabled && event.key.toLowerCase() === 'z'
        && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && acceptsFactoryShortcut(event)) {
        event.preventDefault();
        onRemind(summary, menu?.querySelector('button') ?? null);
        return;
      }
      const modifier = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!canToggle || !markdownButton.current || markdownButton.current.disabled || !modifier || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'm'
        || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || dialogOwnsFactoryKeys(target)) return;
      const editor = target instanceof Element && article.current?.contains(target) && target.closest('.cm-content');
      if (!editor && (!acceptsFactoryShortcut(event) || !article.current?.querySelector('.cm-content'))) return;
      event.preventDefault();
      toggleSource();
    }
    window.addEventListener('keydown', pageKey);
    return () => window.removeEventListener('keydown', pageKey);
  }, [canToggle, menu, navigationActive, onRemind, remindDisabled, summary, toggleSource, visible]);
  /* The tray the reader and the editor attach to the page. Threads place on
     the text only while it shows the head: a newer list row means a read of
     the page is on its way. The row of a file Cowork hadn't read says
     version 0, which no read is older than. */
  function pageTray(shown: PageDetail, uncovered: boolean): ReaderTray {
    return host.readerTray({
      newSession, canPlaceThreads: !error && shown.version >= summary.head_version && uncovered && visible,
      onToggle: togglePanel, onOpenVersion: version => setHistory({ pageId: shown.page_id, version }),
    });
  }

  function layout(edit: PageEditView | null): ReactNode {
    const markdownLabel = t('edit.viewMarkdown');
    const markdownDisabled = !canToggle || !edit?.outline;
    const moreMenu = <span ref={setMenu}><OverflowMenu size="sm" icon={Ico.more(14)} items={[
      ...onRemind ? [{ id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: remindDisabled, onClick: remind }] : [],
      ...updatePageItems(summary, t),
      ...summary.read_at ? [{ id: 'mark-unread', label: t('markUnread'), disabled: markDisabled, onClick: () => onMarkUnread(summary) }] : [],
      { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: copyAddress },
      ...edit ? [{ id: 'view-markdown', label: markdownLabel, hint: shiftShortcut('M'), disabled: markdownDisabled, onClick: toggleSource }] : [],
      ...moveToTrash ? [
        { id: 'trash-separator', separator: true },
        { id: 'move-to-trash', label: t('archived.move'), danger: true, disabled: trashDisabled, onClick: () => moveToTrash(edit?.saveBeforeArchive()) },
      ] : [],
    ]} /></span>;
    const watcherNotice = stopped && <WatcherStoppedNotice stopped={stopped} />;
    const copyFailed = copyFailedFor === summary.page_id
      && <Alert role="alert" variant="danger">{tReader('reader.copyFailed')}</Alert>;
    const pageDiff = shownDiff && <VersionDiff pageId={shownDiff.pageId} before={shownDiff.before} after={shownDiff.after}
      agent={agent || null} writerSessionId={summary.writer_session_id} editBase={edit?.mark ? edit.baseVersion : undefined} onClose={() => {
        focusActivity.current = view === 'activity';
        setDiff(null);
      }} />;
    /* A diff replaces the text in Page, or the version list in Activity. */
    const diffInPage = view === 'page' ? pageDiff : null;
    const panelLabel = t('pageView.panel');

    const editingOlderVersion = edit?.mark && versionList.versions?.some(version =>
      version.version === linearHead && version.actor.provider === 'linear') ? edit.baseVersion : undefined;

    const titleRow = <div className="library-page-title">
      <span className="library-page-title__lead">
        <h1 className="library-page-title__name" title={summary.title}>{summary.title}</h1>
        {group && <LibraryKindChip group={group} />}
      </span>
      <span className="library-page-title__end">
        {edit?.statusText}
        <WorkspaceBarMenu>{moreMenu}</WorkspaceBarMenu>
      </span>
    </div>;

    /* What to say of the page's newest version: that it raced another one, or who saved it. */
    const news = race ? {
      key: `${summary.page_id}:race:${race.first}:${race.second}`,
      words: t('versions.raced', { first: race.first, second: race.second }),
      compare: { before: race.first, after: race.second },
    } : saved ? {
      key: `${summary.page_id}:saved:${saved.version}`,
      words: versionLine(saved),
      compare: raced === null ? null : { before: raced, after: saved.version },
    } : null;

    function readColumn(): ReactNode {
      const statusLines: StatusLine[] = news ? [{ key: news.key, line: versionAlert(news.words, news.compare) }] : [];
      const header = <div className="library-reader-head">
        <StatusRegion className="pb-3" lines={statusLines} memory={{ shown: readLinesShown, onShown: recordReadLines }} />
        <div className="select-text">
          {watcherNotice && <div className="mb-3">{watcherNotice}</div>}
          {files.lines && <div className="mb-3 grid gap-2">{files.lines}</div>}
          {copyFailed}
          {firstReadLine || (error && <LoadError message={t('pageLoadError')} retry={retry} />)}
          {page?.asked && <p className="mb-3 font-body text-sm text-ink-2">{t('asked', { request: page.asked })}</p>}
        </div>
      </div>;
      return <>
        {!headerInReader && <div className="library-reader-column max-h-[50%] shrink-0 overflow-y-auto">{header}</div>}
        <div className="flex min-h-0 flex-1">
          <div className={diffInPage ? 'hidden' : 'flex min-h-0 flex-1 flex-col select-text'}>
            {page ? <LibraryReader pageId={page.page_id} text={page.body_markdown} path={page.path} version={page.version} annotations={clash.annotations}
              tray={pageTray(page, !history && !diffInPage)} header={headerInReader ? header : null}
              attachmentName={attachmentNameOf(page)} initialScrollTop={initialScrollTop} visible={visible} {...links} />
              : !error && <p role="status" className="library-reader-column">{t('loading')}</p>}
          </div>
          {diffInPage && <div className="flex min-h-0 flex-1 px-[22px] pb-4">{diffInPage}</div>}
        </div>
      </>;
    }

    function editColumn(editView: PageEditView): ReactNode {
      const pageLines = watcherNotice || files.lines || copyFailed || error || page?.asked || linkNotice;
      const outline = editView.outline;
      /* Over an open editor, the amber rules and their labels show what a
         version changed. A line of the page's would move the row the user
         types on, so only a screen reader gets it. */
      const heard: StatusLine[] = news && !editView.mark && saved?.version === editView.baseVersion
        ? [{ key: news.key, line: <span className="sr-only">{news.words}</span> }] : [];
      return <div className="library-reader-layout">
        {/* The 2 px top and 12 px body margin provide the preview's full top inset. */}
        <div className="library-page-edit flex min-h-0 flex-col pt-0.5 pb-5">
          {pageLines && <div className="mt-3 grid max-h-[40%] shrink-0 gap-2 overflow-y-auto select-text">
            {watcherNotice}
            {files.lines}
            {copyFailed}
            {error && <LoadError message={t('pageLoadError')} retry={retry} />}
            {linkNotice && <div role="alert" className="library-reader-notice">
              {tReader('reader.' + linkNotice.kind)} <code>{linkNotice.address}</code>
            </div>}
            {page?.asked && <p className="font-body text-sm text-ink-2">{t('asked', { request: page.asked })}</p>}
          </div>}
          <StatusRegion className="mt-3 shrink-0" linesClassName="grid gap-2" lines={editView.notices} place={editView.place} />
          <div className="mt-3 flex min-h-0 flex-1 flex-col select-text">
            {editView.body}
            <StatusRegion lines={[...heard, ...editView.spoken]} />
          </div>
        </div>
        {outline && <PageOutline current={outline.current === null ? null : String(outline.current)}
          entries={outline.headings.map(heading => ({ key: String(heading.line), level: heading.level, label: heading.label, line: heading.line }))}
          onJump={entry => outline.reveal(entry.line)} />}
      </div>;
    }

    return <div ref={setPageBox} role="presentation" className="library-page" tabIndex={edit ? -1 : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})} onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}>
    <article ref={article} className="library-page__col">
      {/* Z from anywhere in the page bubbles to this wrapper, which only catches it. */}
      <div role="presentation" className="contents" onKeyDown={event => { if (onRemind && !remindDisabled) remindOnZ(event, remind); }}>
      {files.confirmModal}
      {/* The crumb's own 6 px inline padding puts its text on the 22 px edge. */}
      {onList && <PageHeader crumbs={[{ label: t('title'), onClick: onList }]} onBack={onBack} className="pl-4" />}
      <Tabs className="library-page__views" value={view} onValueChange={value => showView(value as PageView)}>
        {titleRow}
        {canonicalItem ? <FindingsSyncLine key={canonicalItem} itemId={canonicalItem} sync={sync} connected={connected}
          editBase={editingOlderVersion} /> : <PageLinearSync page={summary} sync={upload} connected={connected}
          editBase={editingOlderVersion} />}
        {/* Keep action failures visible on both Page and Activity. */}
        <div className="library-page-lines select-text">{markError}</div>
        <PillsRow label={t('pageView.views')} actions={<>
          {edit && <Button ref={markdownButton} icon variant="subtle" size="sm" toggle aria-pressed={sourceMode} disabled={markdownDisabled}
            aria-keyshortcuts={shiftShortcutAria('M')} aria-label={markdownLabel} title={markdownLabel + ' (' + shiftShortcut('M') + ')'}
            onClick={toggleSource}>
            <Icon of={MarkdownIcon} size={16} className="factory-pills-row__icon" />
          </Button>}
          <Button ref={panelToggle} icon variant="subtle" size="sm" toggle
            aria-expanded={panelOpen} aria-controls={panelOpen ? panelId : undefined} aria-label={panelLabel} title={panelLabel} onClick={togglePanel}>
            <Icon of={Info} size={16} className="factory-pills-row__icon" />
          </Button>
        </>}>
          <ViewPill value="page">{t('pageView.page')}</ViewPill>
          <ViewPill value="activity">{t('pageView.activity')}</ViewPill>
        </PillsRow>
        {/* Page stays mounted while Activity shows, so the reader keeps its scroll. */}
        <TabPanel bare value="page" keepMounted className="library-page__main" data-panel={panelOpen ? 'open' : 'closed'}>
          {clash.notice}
          {edit && !edit.mark && clash.annotations.length > 0 && <div className="library-findings-clash__editor">
            {clash.annotations.map(annotation => <div key={annotation.from}>{annotation.render(null)}</div>)}
          </div>}
          {edit ? <>
            <div className={diffInPage ? 'hidden' : 'contents'}>{editColumn(edit)}</div>
            {diffInPage && <div className="flex min-h-0 flex-1 px-[22px] pb-4">{diffInPage}</div>}
          </> : readColumn()}
        </TabPanel>
        <TabPanel bare ref={activityView} value="activity" className="library-page__main library-page__activity">
          {view === 'activity' && (pageDiff
            ? <div className="flex min-h-0 flex-1 flex-col">{pageDiff}</div>
            : <VersionHistory pageId={summary.page_id} headVersion={headVersion} list={versionList} connected={connected}
              readOnlyReason={files.readOnlyReason} agent={agent || null} writerSessionId={summary.writer_session_id}
              editBase={edit?.mark ? edit.baseVersion : undefined} restoreFocus={activityView}
              onCompare={(before, after) => setDiff({ pageId: summary.page_id, before, after })}
              onOpen={version => setHistory({ pageId: summary.page_id, version })}
              onRestored={retry} onFileRefused={retry} />)}
        </TabPanel>
      </Tabs>
      </div>
    </article>
    {panelOpen && <PagePanel id={panelId} summary={summary} headVersion={headVersion} writer={agent || null} agent={agent || null} versions={versionList}
      linear={canonicalItem ? (sync.state?.destination?.ticket || (sync.state?.state === 'local' ? t('findingsSync.noTicket') : null))
        : upload.state?.destination && upload.state.state !== 'needs_consent' && <SafeCodeExternalLink value={upload.state.destination.url} className="btn-link library-props__link">
          {upload.state.destination.label}</SafeCodeExternalLink>}
      writerContext={page && summary.writer_session_id && (page.writer_context !== undefined || error) ? <>
        {!connected ? t('trayDelivery.reconnecting', { time: clockTime(loadedAt) })
          : error || !page?.writer_context || page.writer_context === 'unknown'
          ? <>{t('trayDelivery.unknown')} <Button variant="link" className="whitespace-nowrap" onClick={retry}>{t('retry')}</Button></>
          : t('trayDelivery.' + page.writer_context, { agent })}
      </> : null}
      onSeeAll={seeAllVersions} onClose={closePanel}
      comments={{
        noteCount: host.noteCount,
        /* Open the thread shows the send in the text and keeps the panel
           open, so the user can go on to the next send. */
        tray: <PageTrayBody host={host} page={summary} showUserAddedNotice={page !== null && !page.is_findings_document}
          onOpenThread={openMarginThread} />,
      }} />}
    {history && history.pageId === summary.page_id && visible &&
      <HistoricalPage key={history.pageId + ':' + history.version} pageId={history.pageId}
        version={history.version} title={summary.title} onClose={() => setHistory(null)} />}
    {host.overlays}
    </div>;
  }
  // Avoid mounting a reader and its actions just for the duration of a closing save.
  const loading = <p role="status" className="library-reader-column">{t('loading')}</p>;
  if (page && writable && navigationActive && !editing && yielded !== page.page_id) return loading;
  return editing
    ? <ProjectFileLinkContext.Provider value={renderFile}>
      <PageEditSession page={editing.page} agent={agent || null}
        headVersion={knownVersion} history={versionList}
        writerSessionId={summary.writer_session_id} connected={connected} visible={visible && view === 'page'} covered={diff !== null} focusOnOpen={false}
        takesImages="page" idleMs={IN_PLACE_IDLE_MS} sourceMode={sourceMode}
        onLibraryLink={openLink} readerPageId={summary.page_id} navigationTarget={navigationTarget} onScrollPosition={reportScroll}
        tray={pageTray(page ?? editing.page, diff === null && !history && view === 'page')} latest={page} handle={editHandle}
        onBodyShown={() => setDiff(null)} onFinished={outcome => showReader(outcome, editing.page, editing.claim)}>
        {edit => layout(retiring ? null : edit)}
      </PageEditSession>
    </ProjectFileLinkContext.Provider>
    : layout(null);
}
