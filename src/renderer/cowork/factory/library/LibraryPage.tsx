import {
  useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject,
} from 'react';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import OverflowMenu from '../../components/OverflowMenu';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from '../../components/markdown/markdownReader';
import { KEEPS_CLICK_FOCUS } from '../../lib/clickFocus';
import { copyText } from '../../lib/clipboard';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { PageHeader } from '../../components/collection';
import { isDeletable, pageGroup, pageWorkItemLabel, readPage, type PageDetail, type PageSummary, type WatcherStopped, type WrittenVersion } from './pages';
import { usePageFileLines, WatcherStoppedNotice } from './PageFileLines';
import { LibraryReader, readerTopLine, type LibraryPageText } from './LibraryReader';
import {
  claimPageEdit, finishPageEdit, holdsPageEditClaim, holdsRestorableDraft, PageEditSession, releasePageEdit,
  type PageEditHandle, type PageEditView,
} from './PageEditor';
import { relativePageTarget } from './relativePage';
import { StatusRegion, type ShownLines, type StatusLine } from './StatusRegion';
import { settledPageSaves, type PageSaveRace, type SaveOutcome } from './usePageSave';
import { HistoricalPage } from './HistoricalPage';
import { VersionDiff } from './VersionDiff';
import { VersionsPanel } from './VersionsPanel';
import { LoadError } from './LoadError';
import { TrayButton, TrayPanel } from './TrayPanel';
import { useAgentResume } from '../resume/AgentResume';
import { useLibraryTray } from './useLibraryTray';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { updatePageItems } from './updatePageAction';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import { acceptsFactoryShortcut, dialogOwnsFactoryKeys } from '../keys/factoryKeys';
import { usesMacShortcuts } from '../../lib/shortcutLabel';

export function focusLibraryHeading(container: HTMLElement | null) {
  const heading = container?.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function usePage(pageId: string, refreshRead?: number, summary?: PageSummary, opened?: PageDetail, onMissing?: (id: string) => void) {
  const missing = useRef(onMissing);
  useLayoutEffect(() => { missing.current = onMissing; }, [onMissing]);
  const projectId = summary?.project_id;
  const headVersion = summary?.head_version;
  const fileLink = summary?.file_link ?? false;
  const fileMissing = summary?.file_missing ?? false;
  const [page, setPage] = useState<PageDetail | null>(opened ?? null);
  const [error, setError] = useState(false);
  const [location, setLocation] = useState({ pageId, opened });
  if (location.pageId !== pageId || location.opened !== opened) {
    setLocation({ pageId, opened });
    setPage(opened ?? null);
    setError(false);
  }
  const [attempt, requestAgain] = useReducer(n => n + 1, 0);
  const readSinceOpen = useRef<PageDetail | undefined>(undefined);
  useEffect(() => {
    /* Use the linked page's initial read until a new head or file state
       invalidates it. A link that later disappears needs a fresh read too. */
    if (opened && opened !== readSinceOpen.current && opened.version === headVersion
      && (opened.file_state === 'link') === fileLink && (opened.file_state === 'missing') === fileMissing
      && refreshRead === undefined && !attempt) return;
    readSinceOpen.current = opened;
    const controller = new AbortController();
    readPage(pageId, controller.signal, projectId).then(result => {
      if (!controller.signal.aborted) {
        setPage(result);
        setError(!result);
        if (!result) missing.current?.(pageId);
      }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [pageId, projectId, headVersion, fileLink, fileMissing, attempt, opened, refreshRead]);
  function retry() {
    setError(false);
    requestAgain();
  }
  return { page, error, retry };
}

/* Reads the page a link on the shown page names. A newer read, another page,
   closing the page or leaving its pane's navigation aborts the read before. */
function useLinkTarget(pageId: string, projectId: string, navigationActive: boolean) {
  const linkLoad = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => linkLoad.current?.abort(), [pageId]);
  useLayoutEffect(() => {
    if (!navigationActive) linkLoad.current?.abort();
  }, [navigationActive]);
  return async function loadTarget(id: string, expectedPath?: string) {
    linkLoad.current?.abort();
    const controller = new AbortController();
    linkLoad.current = controller;
    const detail = await readPage(id, controller.signal, expectedPath === undefined ? undefined : projectId);
    if (controller.signal.aborted || !detail || (expectedPath !== undefined && detail.path !== expectedPath)) return null;
    return {
      pageId: detail.page_id, text: detail.body_markdown, path: detail.path, version: detail.version, detail,
      attachmentName: detail.kind === 'source' ? detail.attachment?.name : undefined,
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
  return { begin, take };
}

/* The Library and the work-item description can both show the same note.
   Both claim its one edit and wait for an earlier closing save before
   choosing the version to open. */
function useEditOpening(
  pageId: string, page: PageDetail | null, retry: () => void, readOnlyReason: string | null,
  focusOnOpen: RefObject<boolean>, openEditor: (current: PageDetail, focus: boolean, claim: object) => void,
  editing: { page: PageDetail; claim: object } | null,
) {
  /* The edit session registers as the page's one edit as it mounts, which
     runs before this, so the claim of the wait that opened it can go. */
  useEffect(() => {
    if (editing) releasePageEdit(editing.page.page_id, editing.claim);
  }, [editing]);
  const editWait = useEditWait(pageId);
  /* Opens the edit a wait answered, or lets the wait's claim go. */
  function settleEditWait(wait: EditWait, current: PageDetail | null, opens: boolean, focus: boolean) {
    if (!editWait.take(wait)) return;
    if (current && opens) openEditor(current, focus, wait.claim);
    else releasePageEdit(wait.pageId, wait.claim);
  }
  /* An edit of the page open in another view finishes first, and
     the wait for its closing save lets this one open on what it saved. The
     page claims the edit while it waits, so another page of it that mounts
     meanwhile leaves the draft to this one. When Edit is pressed in two
     panes during one wait, the later press holds the claim, and only that
     pane opens: the other stays in Read. */
  async function startEditing(from: PageDetail) {
    finishPageEdit(from.page_id);
    const wait = editWait.begin(from.page_id);
    const current = await pageToEdit(from, retry, wait.controller.signal);
    settleEditWait(wait, current, holdsPageEditClaim(from.page_id, wait.claim), true);
  }
  /* A page that opens while the window holds a draft of it opens in Edit,
     where the draft's restored line and Discard show. It looks once per page,
     never on a page whose file is read-only, and again after the wait, since
     a save on its way can take the draft. A draft that an edit open in
     another view is writing, or about to open on, isn't one to
     restore, so the page opens in Read beside that edit. The editor takes
     focus only in the pane that has the user's. A look whose wait was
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
      settleEditWait(wait, current, current !== null && holdsRestorableDraft(current, wait.claim), focusOnOpen.current);
    });
  });
  return startEditing;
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

/* Asks, from an event, that the switch option the user pressed takes focus
   once the page renders the mode `editing` names. */
function useSwitchFocus(holder: RefObject<HTMLSpanElement | null>, editing: unknown): () => void {
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (!asked.current) return;
    asked.current = false;
    holder.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [holder, editing]);
  return useCallback(() => { asked.current = true; }, []);
}

// Use this field on the work-item page when its notes_page_id is populated.
export interface LibraryTabTarget {
  id: string;
  title: string;
  projectId: string;
  line?: number;
  heading?: string;
  /* A tray send whose thread the page opens in view, from a thread address
     or an answered-notes notification. */
  sendId?: string;
}

export type OpenLibraryTab = (page: LibraryTabTarget, otherPane: boolean, detail?: PageDetail) => void;

interface WorkItemDescriptionProps {
  notesPageId: string;
  fileRead?: number;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
}

export function WorkItemDescription(props: WorkItemDescriptionProps) {
  return <Description key={props.notesPageId} {...props} />;
}

/* The work item's note uses the Library's editor, file warnings, and
   Versions panel. The window keys the edit by note, so a new version can
   refresh its History without replacing the user's draft. */
function Description({
  notesPageId: pageId, fileRead, onOpenPage, navigationActive = true, visible = true, connected = true,
}: WorkItemDescriptionProps) {
  const { t } = useTranslation('factoryLibrary');
  const { page, error, retry } = usePage(pageId, fileRead);
  const box = useRef<HTMLElement>(null);
  const headingId = useId();
  const links = useRef<AbortController | null>(null);
  const [linkError, setLinkError] = useState<'pageNotFound' | 'pageLoadFailed' | null>(null);
  useLayoutEffect(() => () => links.current?.abort(), [navigationActive]);
  async function openNoteLink(href: string, otherPane = false) {
    if (!page || !onOpenPage) return;
    const absolute = parseLibraryHref(href, page.page_id);
    const relative = absolute ? null : parseRelativeLibraryHref(href);
    const fragment = absolute ?? relative;
    const target = relative ? relativePageTarget(page.path, relative.path) : null;
    const targetId = absolute?.pageId ?? target?.id;
    if (!fragment) return;
    links.current?.abort();
    if (!targetId) { setLinkError('pageNotFound'); return; }
    const controller = new AbortController();
    links.current = controller;
    setLinkError(null);
    try {
      const detail = absolute?.pageId === page.page_id ? page : await readPage(
        targetId, controller.signal, target ? page.project_id : undefined);
      if (controller.signal.aborted) return;
      if (detail && (!target || target.path === detail.path)) {
        onOpenPage({ id: detail.page_id, title: detail.title, projectId: detail.project_id,
          line: fragment.line ?? undefined, heading: fragment.heading ?? undefined,
          ...(fragment.sendId && { sendId: fragment.sendId }) }, otherPane, detail);
      } else setLinkError('pageNotFound');
    } catch { if (!controller.signal.aborted) setLinkError('pageLoadFailed'); }
  }
  const files = usePageFileLines({ page, connected, onRestored: retry, focusHeading: () => box.current?.focus() });
  const [editing, setEditing] = useState<{ page: PageDetail; focus: boolean; claim: object } | null>(null);
  const [versions, setVersions] = useState(false);
  const [diff, setDiff] = useState<{ before: number; after: number } | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const focusOnOpen = useRef(navigationActive);
  useLayoutEffect(() => { focusOnOpen.current = navigationActive; }, [navigationActive]);
  useLayoutEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      if (focusOnOpen.current) editButton.current?.focus();
    }
  }, [editing]);

  function openEditor(current: PageDetail, focus: boolean, claim: object) {
    setDiff(null);
    setEditing({ page: current, focus, claim });
  }
  const startEditing = useEditOpening(pageId, page, retry, files.readOnlyReason, focusOnOpen, openEditor, editing);
  function showReader() {
    setEditing(null);
    setDiff(null);
    retry();
  }
  async function done(edit: PageEditView) {
    const outcome = await edit.save();
    if (outcome.state.kind !== 'clean' && outcome.state.kind !== 'saved') return;
    returnFocus.current = true;
    showReader();
  }
  function clickBox(event: MouseEvent) {
    if (!page || files.readOnlyReason || diff || event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof Element && target.closest('a, button, input, [role="link"], [role="button"], [role="alert"], [role="status"]')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(event.currentTarget)) return;
    void startEditing(page);
  }
  function layout(edit: PageEditView | null) {
    const buttonClass = 'rounded-sm border-0 bg-transparent p-0 text-inherit underline-offset-2 enabled:cursor-pointer hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
    const head = Math.max(page?.version ?? 0, edit?.baseVersion ?? 0);
    return <div role="presentation" className="flex min-w-0 flex-col gap-3" onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})}>
      <div className="grid min-w-0 flex-1 content-start gap-1.5">
        <div role="presentation" onClick={edit ? undefined : clickBox}>
          <section ref={box} tabIndex={-1} aria-labelledby={headingId}
            className="grid min-w-0 gap-2 rounded-sm font-body text-[13px] leading-[1.5] text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {files.confirmModal}
            <h2 id={headingId} className="sr-only">{t('description')}</h2>
            {files.lines}
            {linkError && <LoadError message={t('reader.' + linkError, { ns: 'factory' })} />}
            {error && <LoadError message={t('pageLoadError')} retry={retry} />}
            {edit ? <>
              {edit.statusText}
              <StatusRegion lines={edit.notices} linesClassName="grid gap-2" />
              <div className={diff ? 'hidden' : 'flex min-h-32 max-h-[60vh] flex-col'}>{edit.body}</div>
              <StatusRegion lines={edit.afterBody} />
            </> : !diff && (page
              ? onOpenPage ? <MarkdownContent text={page.body_markdown} reader readerPageId={pageId} onLibraryLink={openNoteLink} />
                : <p className="m-0 whitespace-pre-wrap break-words select-text">{page.body_markdown}</p>
              : !error && <span role="status">{t('loading')}</span>)}
            {diff && <VersionDiff pageId={pageId} {...diff} agent={null} writerSessionId={null}
              editBase={edit?.baseVersion} onClose={() => setDiff(null)} />}
          </section>
        </div>
        {(page || edit) && <div className="flex flex-wrap items-baseline gap-x-1 font-body text-xs text-ink-3">
          <span>{t('descriptionEdit.shared')} ·</span>
          <button type="button" ref={editButton} className={buttonClass} disabled={!edit && !!files.readOnlyReason}
            onClick={() => edit ? void done(edit) : page && void startEditing(page)}>
            {t(edit ? 'descriptionEdit.done' : 'descriptionEdit.edit')}</button>
          <span aria-hidden="true">·</span>
          <button type="button" className={BYLINE_LINK_CLASS} aria-expanded={versions} onClick={() => setVersions(!versions)}>
            {t('descriptionEdit.versions')}</button>
        </div>}
      </div>
      {versions && <VersionsPanel pageId={pageId} headVersion={head} connected={connected}
        readOnlyReason={files.readOnlyReason} agent={null} writerSessionId={null} editBase={edit?.baseVersion}
        onCompare={(before, after) => setDiff({ before, after })} onRestored={retry} onFileRefused={retry} />}
    </div>;
  }
  return editing ? <PageEditSession page={editing.page} headVersion={page?.version ?? editing.page.version}
    agent={null} writerSessionId={null} connected={connected} focusOnOpen={editing.focus} visible={visible}
    onBodyShown={() => setDiff(null)} onFinished={showReader}>{layout}</PageEditSession> : layout(null);
}

/* The byline with its work item title, which opens the work item's page once
   the Inbox provides an opener. The title takes the translation's slot, so it
   can render as a button wherever the locale puts it. */
/* The board's link color: cyan in dark, the accent in light, with an underline
   only on hover and keyboard focus. */
const BYLINE_LINK_CLASS = 'border-0 bg-transparent p-0 cursor-pointer rounded-sm text-accent-2 dark:text-cyan-300 '
  + 'underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

function Byline({ text, item, onOpen }: { text: string; item: string; onOpen: (() => void) | null }) {
  return <>{withTextSlot(text, onOpen
    ? <button type="button" className={BYLINE_LINK_CLASS} onClick={onOpen}>{item}</button>
    : item)}</>;
}

interface LibraryPageProps {
  line?: number;
  heading?: string;
  /* A tray send whose thread the page brings into view on each new visit. */
  sendId?: string;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  navigation?: object;
  visible?: boolean;
  summary: PageSummary;
  listed: boolean;
  /* False while the sidecar is unreachable and the Library shows its last list. */
  connected: boolean;
  written?: WrittenVersion | null;
  /* Counts the page's `tray_send.changed` events, so its tray reads again. */
  trayChanged?: number;
  openedVersion?: number;
  opened?: PageDetail;
  refreshRead?: number;
  onList: () => void;
  onBack?: () => void;
  initialScrollTop?: number;
  onScrollPosition?: (top: number) => void;
  onMissing?: (id: string) => void;
  onLinkedPage: (page: PageDetail, previousScrollTop: number) => void;
  onDisplayed: (page: PageDetail) => void;
  onMarkUnread: (page: PageSummary) => void;
  markDisabled: boolean;
  onRemind?: (page: PageSummary, anchor: HTMLElement | null) => void;
  remindDisabled?: boolean;
  markError: ReactNode;
  /* The home project's list owns its notice. A page reached across projects
     reads its own project's notice from the detail response. */
  watcherStopped?: WatcherStopped | null;
  /* Moves the shown page to the Trash. Without it, the page offers no Move
     to Trash or Remove from the Library. */
  onMoveToTrash?: (page: PageSummary) => void;
  trashDisabled?: boolean;
  /* Reads the Library list again after a Restore file the sidecar answered.
     A refused one changes nothing the list's stream would announce. */
  onFileRestored?: () => void;
}

export function LibraryPage({
  summary: initial, line, heading, sendId, onOpenPage, navigation, navigationActive = true, visible = true, listed, connected, written, trayChanged = 0,
  openedVersion, opened, refreshRead, initialScrollTop,
  onList, onBack, onLinkedPage, onDisplayed, onMarkUnread, markDisabled, markError, onMoveToTrash, trashDisabled = false,
  onFileRestored, watcherStopped, onRemind, remindDisabled = false, onScrollPosition, onMissing,
}: LibraryPageProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const { page, error, retry } = usePage(initial.page_id, refreshRead, initial, opened, onMissing);
  const stopped = watcherStopped === undefined ? page?.watcher_stopped : watcherStopped;
  const [firstVersion] = useState(initial.head_version);
  const summary = listed || !page ? initial : page;
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);
  const article = useRef<HTMLElement>(null);
  /* The More menu's wrapper, whose button the reminder picker opens under.
     Read and Edit each draw their own, so the page holds the one shown. */
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const loadTarget = useLinkTarget(summary.page_id, summary.project_id, navigationActive);
  const focusOnOpen = useRef(navigationActive);
  useLayoutEffect(() => { focusOnOpen.current = navigationActive; }, [navigationActive]);
  useLayoutEffect(() => {
    if (focusOnOpen.current) focusLibraryHeading(article.current);
  }, [summary.page_id]);
  const [copyFailedFor, setCopyFailedFor] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [history, setHistory] = useState<{ pageId: string; version: number } | null>(null);
  const [threadTarget, setThreadTarget] = useState<{ pageId: string; sendId: string; seq: number } | null>(null);
  if (history && history.pageId !== summary.page_id) setHistory(null);
  if (threadTarget && threadTarget.pageId !== summary.page_id) setThreadTarget(null);
  const [diff, setDiff] = useState<{ pageId: string; before: number; after: number } | null>(null);
  // A diff belongs to the page it opened on, so leaving that page closes it.
  if (diff && diff.pageId !== summary.page_id) setDiff(null);
  /* Brings a send's thread on this page into view, over the page's diff. */
  function showThread(id: string) {
    setDiff(null);
    setThreadTarget(previous => ({ pageId: summary.page_id, sendId: id, seq: (previous?.seq ?? 0) + 1 }));
  }
  /* Each visit that names a send, a new navigation in the workspace, brings
     its thread into view once (React's "adjust state when a prop changes"). */
  const [threadVisit, setThreadVisit] = useState<{ navigation?: object; sendId?: string }>({});
  if (threadVisit.navigation !== navigation || threadVisit.sendId !== sendId) {
    setThreadVisit({ navigation, sendId });
    if (sendId) showThread(sendId);
  }
  /* The page as the switch to Edit found it, while the page shows in Edit,
     whether the editor takes focus as it opens, and the line it opens at.
     The mode belongs to the page, so another page opens in Read. */
  const [editing, setEditing] = useState<{ page: PageDetail; focus: boolean; claim: object; line?: number } | null>(null);
  if (editing && editing.page.page_id !== summary.page_id) setEditing(null);
  const editHandle = useRef<PageEditHandle>(null);
  /* Where the reader last scrolled to, and where it was when Edit opened,
     so Read opens there again rather than at the line or the scroll top the
     page opened with. A new navigation of the page goes where it says. The
     last scroll is the one entry of a map, keyed by its page, which the
     switch to Edit reads: React's compiler takes a ref read there as one
     during render. */
  const [readerTop] = useState(() => new Map<string, number>());
  const [readerReturn, setReaderReturn] = useState<{ pageId: string; navigation?: object; top: number } | null>(null);
  /* The return belongs to the visit that opened Edit, so another page ends
     it, and coming back to this page goes where that navigation says. */
  if (readerReturn && readerReturn.pageId !== summary.page_id) setReaderReturn(null);
  const returned = readerReturn && readerReturn.pageId === summary.page_id && readerReturn.navigation === navigation
    ? readerReturn : null;
  function reportScroll(top: number) {
    readerTop.clear();
    readerTop.set(summary.page_id, top);
    onScrollPosition?.(top);
  }
  /* The race the save on Read ran, which the page names in Read as the edit
     named it. */
  const [readRace, setReadRace] = useState<{ pageId: string; race: PageSaveRace } | null>(null);
  /* The lines Read's status region showed. The header that holds the region
     moves when the page's own diff opens or closes, which mounts the region
     again, and a line it showed comes back in place rather than as news. */
  const [readLinesShown, setReadLinesShown] = useState<ShownLines>(() => new Set());
  const recordReadLines = useCallback((keys: readonly string[]) => {
    setReadLinesShown(shown => new Set([...shown, ...keys]));
  }, []);
  /* Switching mounts the page anew inside or outside the edit session, so
     the switch option the user pressed is a new element. Read moves focus to
     it; Edit's editor takes focus itself. */
  const switchHolder = useRef<HTMLSpanElement>(null);
  const focusSwitch = useSwitchFocus(switchHolder, editing);
  /* Focuses what shows in the editor's place: the editor, or the button that
     closes the diff or the clash view there. */
  function focusEditorBox() {
    editHandle.current?.focus();
  }
  /* Closing the page's own diff in Edit gives focus back to what shows in
     the editor's place, so the keyboard stays in the page. */
  const focusEditor = useRef(false);
  useLayoutEffect(() => {
    if (!focusEditor.current || diff) return;
    focusEditor.current = false;
    focusEditorBox();
  }, [diff]);

  function showLinkedPage({ detail }: LibraryPageText & { detail: PageDetail }, previousScrollTop: number) {
    onLinkedPage(detail, previousScrollTop);
  }
  async function copyAddress() {
    const copied = await copyText(libraryMarkdownAddress(summary.page_id, summary.title));
    setCopyFailedFor(copied ? null : summary.page_id);
  }
  // The list also refreshes when a work item is renamed without a new report version.
  const writer = summary.writer_name || (summary.writer_flow_agent && t('writers.' + summary.writer_flow_agent)) || summary.writer_session_id;
  const agent = (summary.writer_flow_agent && t('writers.' + summary.writer_flow_agent)) || writer;
  const saved = written && page && written.version > (openedVersion ?? firstVersion) && page.version === written.version
    ? written : null;
  function versionLine(version: WrittenVersion): string {
    // An agent started to update the page saves it under its own name.
    const saver = version.actor_name || agent;
    if (version.concurrent_with === null) return t('versions.saved', { writer: saver, version: version.version });
    if (version.concurrent_actor === 'external') {
      return t('versions.afterOutsideEdit', { writer: saver, version: version.version, earlier: version.concurrent_with });
    }
    return t('versions.raced', { first: version.concurrent_with, second: version.version });
  }
  const item = pageWorkItemLabel(summary);
  const openWorkItem = useWorkItemOpener();
  const itemId = summary.work_item_id;
  const group = pageGroup(summary.kind);
  const shownDiff = diff?.pageId === summary.page_id ? diff : null;
  const inbox = useInboxSnapshot();
  const { requestResume, popover } = useAgentResume();
  const tray = useLibraryTray({
    requestResume,
    pageId: initial.page_id, connected, changed: trayChanged, snapshot: inbox, onStalePage: retry,
    pageWriter: { sessionId: summary.writer_session_id, label: agent || null, workItemTitle: summary.work_item_title },
  });
  const [trayButton, setTrayButton] = useState<HTMLButtonElement | null>(null);
  const raced = saved?.concurrent_with ?? null;
  /* Moves the page to the Trash, once `saved` ends when it is given. In
     Edit, that is the draft's save: the sidecar refuses a save of a page in
     the Trash, as it would the save the editor sends as the move closes the
     page. The move goes ahead whatever the save left, and a draft a failed
     save kept stays in the window. */
  const moveToTrash = onMoveToTrash && isDeletable(summary.kind) ? (saved?: Promise<unknown>) => {
    if (saved) void saved.then(() => onMoveToTrash(summary));
    else onMoveToTrash(summary);
  } : undefined;
  const files = usePageFileLines({
    page, connected, removeDisabled: trashDisabled,
    onRemove: moveToTrash && (() => moveToTrash(editing ? editHandle.current?.save() : undefined)),
    onRestored: () => {
      retry();
      onFileRestored?.();
    },
    /* Edit draws no title, so focus goes to the editor there. */
    focusHeading: () => {
      if (editing) focusEditorBox();
      else focusLibraryHeading(article.current);
    },
  });
  /* Edit opens at the line of the block at the top of the reader, so the
     switch keeps the place on the page, as Read keeps it on the way back. */
  function openEditor(current: PageDetail, focus: boolean, claim: object) {
    const top = readerTop.get(current.page_id);
    if (top !== undefined) setReaderReturn({ pageId: current.page_id, navigation, top });
    setDiff(null);
    setReadRace(null);
    setEditing({ page: current, focus, claim, line: readerTopLine(article.current) });
  }
  const startEditing = useEditOpening(summary.page_id, page, retry, files.readOnlyReason, focusOnOpen, openEditor, editing);
  /* Goes back to the reader after the edit's last save, which reads the
     page again when the save landed a newer version, and names a race the
     save ran in Read. */
  function showReader({ state, race: raceRun }: SaveOutcome, from: PageDetail) {
    const shown = state.kind === 'saved' ? Math.max(state.version, from.version) : from.version;
    if (!page || shown > page.version) retry();
    setDiff(null);
    setReadRace(raceRun && { pageId: from.page_id, race: raceRun });
    setEditing(null);
  }
  /* Read saves the draft first, and stays in Edit when the save fails, where
     the Not saved line and Retry show and the draft stays. A save that
     landed goes back to the reader, and focus to the switch. */
  async function stopEditing(edit: PageEditView, from: PageDetail) {
    const outcome = await edit.save();
    if (outcome.state.kind !== 'clean' && outcome.state.kind !== 'saved') return;
    focusSwitch();
    showReader(outcome, from);
  }
  function versionAlert(line: string, compare: { before: number; after: number } | null): ReactNode {
    return <Alert actions={compare && <Button size="sm"
      onClick={() => setDiff({ pageId: summary.page_id, ...compare })}>{t('versions.showDiff')}</Button>}>
      {line}</Alert>;
  }
  /* Opens the reminder picker under the More button, in Read and in Edit. */
  function remind() {
    onRemind?.(summary, menu?.querySelector('button') ?? null);
  }
  /* A race the save on Read ran shows until a newer version is announced. */
  const race = readRace?.pageId === summary.page_id && !(saved && saved.version > readRace.race.second)
    ? readRace.race : null;
  /* In Read, the header scrolls with the text inside the reader's centered
     column. While the page loads, or a version diff replaces the reader, it
     sits in the same column above them. */
  const headerInReader = !!page && !shownDiff;
  /* Moving the header between the column above and the reader mounts it
     again, which drops focus to the body when it was inside the header. */
  useLayoutEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) focusLibraryHeading(article.current);
  }, [headerInReader]);
  /* While the page shows in Edit in the pane with the user's focus, focus
     that sits nowhere goes back to what shows in the editor's place, so
     typing and Cmd-S reach the page again: when the page shows again with
     focus on the document's body or still in the panel that hid, and when
     the shell drops focus from a control in the bar of the page's own pane,
     such as Forward or the breadcrumb, a frame after a mouse click on it.
     A bar control loses focus to nowhere in two other ways, which leave
     focus where they put it: the window loses focus, as on a switch to
     another app, and a mouse press on something that takes no focus, such
     as text, drops focus to the body while the button is down. The shell's
     drop comes after the button is up. */
  const editShown = editing !== null && visible && navigationActive;
  useEffect(() => {
    if (!editShown) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest('[hidden]')) editHandle.current?.focus();
    let buttonDown = false;
    const pressed = () => { buttonDown = true; };
    const released = () => { buttonDown = false; };
    const dropped = (event: FocusEvent) => {
      if (event.relatedTarget !== null || buttonDown || !document.hasFocus()) return;
      /* The page listens only while its pane is active, and a press on the
         other pane's bar makes that pane active first, so a bar here is the
         page's own. */
      if (event.target instanceof Element && event.target.closest('.factory-workspace__bar')) editHandle.current?.focus();
    };
    document.addEventListener('mousedown', pressed, true);
    document.addEventListener('mouseup', released, true);
    document.addEventListener('focusout', dropped);
    return () => {
      document.removeEventListener('mousedown', pressed, true);
      document.removeEventListener('mouseup', released, true);
      document.removeEventListener('focusout', dropped);
    };
  }, [editShown]);
  /* The page in Read (`edit` null) or in Edit. Read draws the page's header
     at the top of the reader's column, with its lines in the status region.
     The switch and the actions take a row of their own above the title, as
     the reader boards draw them, so a long title keeps the column's width.
     The actions sit 2px apart. Edit draws no header: a column 700px wide
     holds the bar, with the switch and the save state at its start and
     Versions and More at its end, then the edit's lines, the editor in the
     reader's place, and the lines about the last save after it. */
  function layout(edit: PageEditView | null): ReactNode {
    const viewSwitch = <span ref={switchHolder} className="contents">
      <ToggleGroup size="md" aria-label={t('edit.view')} value={edit ? 'edit' : 'read'}
        onValueChange={value => {
          if (value === 'edit' && page) void startEditing(page);
          else if (edit && editing) void stopEditing(edit, editing.page);
        }}
        options={[
          { value: 'read', label: t('edit.read') },
          { value: 'edit', label: t('edit.edit'), disabled: !page || files.readOnlyReason !== null,
            tooltip: files.readOnlyReason ?? undefined },
        ]} />
    </span>;
    const versionsButton = <Button size="sm" variant={versionsOpen ? 'tinted' : 'subtle'} aria-pressed={versionsOpen}
      onClick={() => setVersionsOpen(!versionsOpen)}>
      {t('history.title')}</Button>;
    const moreMenu = <span ref={setMenu}><OverflowMenu size="sm" items={[
      ...updatePageItems(summary, t),
      ...onRemind ? [{ id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: remindDisabled, onClick: remind }] : [],
      { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: copyAddress },
      ...moveToTrash ? [
        { id: 'trash-separator', separator: true },
        { id: 'move-to-trash', label: t('trash.move'), danger: true, disabled: trashDisabled, onClick: () => moveToTrash(edit?.save()) },
      ] : [],
    ]} /></span>;
    const watcherNotice = stopped && <WatcherStoppedNotice stopped={stopped} />;
    const copyFailed = copyFailedFor === summary.page_id
      && <Alert role="alert" variant="danger">{tReader('reader.copyFailed')}</Alert>;
    const pageDiff = shownDiff && <VersionDiff pageId={shownDiff.pageId} before={shownDiff.before} after={shownDiff.after}
      agent={agent || null} writerSessionId={summary.writer_session_id} editBase={edit?.baseVersion} onClose={() => {
        focusEditor.current = edit !== null;
        setDiff(null);
      }} />;

    function readColumn(): ReactNode {
      const statusLines: StatusLine[] = race ? [{
        key: `${summary.page_id}:race:${race.first}:${race.second}`,
        line: versionAlert(t('versions.raced', { first: race.first, second: race.second }), { before: race.first, after: race.second }),
      }] : saved ? [{
        key: `${summary.page_id}:saved:${saved.version}`,
        line: versionAlert(versionLine(saved), raced === null ? null : { before: raced, after: saved.version }),
      }] : [];
      const header = <div className="library-reader-head">
        <PageHeader crumbs={[{ label: t('title'), onClick: onList }]} onBack={onBack} title={summary.title}
          kicker={group && <span className="library-kind-chip">{t('kind.' + group)}</span>}
          toolbar={<>
            {viewSwitch}
            <span className="flex flex-wrap items-center justify-end gap-0.5">
              <TrayButton count={tray.count} open={tray.open} onClick={tray.toggle} ref={setTrayButton} />
              {versionsButton}
              <Button size="sm" variant="subtle" onClick={() => onMarkUnread(summary)} disabled={markDisabled || !summary.read_at}>{t('markUnread')}</Button>
              {moreMenu}
            </span>
          </>}
          subtitle={<span className="inline-flex flex-wrap items-center gap-2">
            {writer && <span>{item ? <Byline text={t('bylineItem', { writer, item: TEXT_SLOT })} item={item}
              onOpen={openWorkItem && itemId ? () => openWorkItem(itemId) : null} /> : t('byline', { writer })}</span>}
          </span>} />
        <StatusRegion className="library-reader-head-inset pb-3" lines={statusLines}
          memory={{ shown: readLinesShown, onShown: recordReadLines }} />
        <div className="library-reader-head-inset select-text">
          {watcherNotice && <div className="mb-3">{watcherNotice}</div>}
          {files.lines && <div className="mb-3 grid gap-2">{files.lines}</div>}
          {markError}
          {copyFailed}
          {error && <LoadError message={t('pageLoadError')} retry={retry} />}
          {page?.asked && <p className="mb-3 font-body text-sm text-ink-2">{t('asked', { request: page.asked })}</p>}
        </div>
      </div>;
      return <>
        {!headerInReader && <div className="library-reader-column max-h-[50%] shrink-0 overflow-y-auto">{header}</div>}
        <div className="flex min-h-0 flex-1">
          <div className={shownDiff ? 'hidden' : 'flex min-h-0 flex-1 flex-col select-text'}>
            {page ? <LibraryReader pageId={page.page_id} text={page.body_markdown} path={page.path} version={page.version}
              tray={{ ...tray.reader, threadTarget,
                onOpenVersion: version => setHistory({ pageId: page.page_id, version }) }} header={headerInReader ? header : null}
              attachmentName={page.kind === 'source' ? page.attachment?.name : undefined} loadPage={loadTarget}
              initialScrollTop={returned ? returned.top : initialScrollTop} onScrollPosition={reportScroll}
              loadRelativePage={async (path, fromPageId) => {
                if (page.page_id !== fromPageId) return null;
                const target = relativePageTarget(page.path, path);
                return target ? loadTarget(target.id, target.path) : null;
              }}
              line={returned ? null : line} heading={returned ? null : heading} navigation={navigation}
              navigationActive={navigationActive} visible={visible}
              onOpenPage={onOpenPage ? ({ detail }, fragment, otherPane) => onOpenPage({
                id: detail.page_id, title: detail.title, projectId: detail.project_id, ...fragment,
              }, otherPane, detail) : undefined}
              onOpenThread={showThread} onDisplayPage={showLinkedPage} />
              : !error && <p role="status" className="library-reader-column">{t('loading')}</p>}
          </div>
          {pageDiff && <div className="flex min-h-0 flex-1 px-8 pb-4">{pageDiff}</div>}
        </div>
      </>;
    }

    /* The column is 700px wide and centered, with a 16px gutter on each side
       once the view is narrower. The editor fills its height, down to 20px
       over its bottom, while a diff takes its own height, so the lines after
       the body follow it. The page's own diff hides the edit's body, as it
       hides the reader. */
    function editColumn(view: PageEditView): ReactNode {
      const pageLines = watcherNotice || files.lines || copyFailed || error;
      return <div className="flex min-h-0 flex-1 flex-col px-4 pt-[18px] pb-5">
        <div className="mx-auto flex min-h-0 w-full max-w-[700px] flex-1 flex-col">
          {/* The bar is a row in the order the eye reads it, which is also
              its Tab order: the switch, the save text with its Retry, then
              Versions and More at the row's end. The save text takes the
              room between them and wraps inside it. A bar narrower than
              30rem leaves the text less than about 12rem in English and
              German, so the text moves under the row onto a line as wide as
              the bar, and Versions and More keep the first row as the text
              changes. Tab then goes from the switch to Retry under the row,
              and back up to Versions. The text's own padding centers its
              first line on the controls beside it, and leaves a gap above it
              under them. The first row is the switch's own height, as the
              boards draw it: 34.75px, ToggleGroup md's 12.5px text at its
              1.5 line height, 5px item and 2px group padding, and a 1px
              border. Versions and More center on that height. */}
          <div className="shrink-0 [container-type:inline-size]">
            <div className="flex flex-wrap items-start">
              <div className="mr-3.5 flex">{viewSwitch}</div>
              <div className="min-w-0 flex-1 [@container_(max-width:30rem)]:order-last [@container_(max-width:30rem)]:basis-full">
                {view.statusText}</div>
              <div className="ml-auto flex min-h-[34.75px] items-center gap-2 pl-2">{versionsButton}{moreMenu}</div>
            </div>
          </div>
          {pageLines && <div className="mt-3 grid shrink-0 gap-2 select-text">
            {watcherNotice}
            {files.lines}
            {copyFailed}
            {error && <LoadError message={t('pageLoadError')} retry={retry} />}
          </div>}
          <StatusRegion className="mt-3 shrink-0" linesClassName="grid gap-2" lines={view.notices} />
          <div className="mt-3 flex min-h-0 flex-1 flex-col select-text">
            <div className={shownDiff ? 'hidden' : 'contents'}>{view.body}</div>
            {pageDiff && <div className="flex min-h-0 flex-col">{pageDiff}</div>}
            <StatusRegion className="mt-2.5 shrink-0" lines={view.afterBody} />
          </div>
        </div>
      </div>;
    }

    /* The Versions panel, and in Read the tray, dock at the view's right
       edge, from its top to its bottom, outside the page's centered column.
       Opening one only adds a sibling, so the reader keeps its place in the
       tree and its scroll. Edit's bar has no tray button, as the editor
       boards draw it, so the tray waits for Read. In
       Edit, Cmd-S, or Ctrl-S off macOS, saves wherever focus is in the page,
       the Versions panel included; the editor's own binding takes it first.
       A dialog or a menu the page opens owns its keys, as it does the
       workspace's, so Cmd-S there saves nothing. A button a mouse clicks in
       Edit keeps focus, which App.jsx's blur after a mouse click would drop
       to the document's body, out of reach of Cmd-S. A click on text that
       takes no focus, such as the save text, focuses the page itself, for
       the same reason. The workspace's own Cmd-S saves the edit when focus
       is on the body anyway. */
    return <div role="presentation" className="flex h-full min-h-0 w-full min-w-0 flex-1 outline-none" tabIndex={edit ? -1 : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})} onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}>
    <article ref={article} className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      {/* Z from anywhere in the page bubbles to this wrapper, which only catches it. */}
      <div role="presentation" className="contents" onKeyDown={event => {
        if (onRemind && !remindDisabled && event.key.toLowerCase() === 'z' && !event.shiftKey && !event.altKey
          && !event.metaKey && !event.ctrlKey && acceptsFactoryShortcut(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          remind();
        }
      }}>
      {files.confirmModal}
      {edit ? editColumn(edit) : readColumn()}
      </div>
    </article>
    {versionsOpen && <VersionsPanel pageId={summary.page_id} headVersion={summary.head_version} connected={connected}
      readOnlyReason={files.readOnlyReason} agent={agent || null} writerSessionId={summary.writer_session_id}
      editBase={edit?.baseVersion}
      onCompare={(before, after) => setDiff({ pageId: summary.page_id, before, after })}
      onRestored={retry} onFileRefused={retry} />}
    {/* The Tray button sits in the header, which scrolls with the reader, so
        focus goes back to it without scrolling the reader to the top. */}
    {!edit && history && history.pageId === summary.page_id && visible &&
      <HistoricalPage key={history.pageId + ':' + history.version} pageId={history.pageId}
        version={history.version} title={summary.title} onClose={() => setHistory(null)} />}
    {popover}
    {!edit && tray.open && <TrayPanel tray={tray} path={summary.path}
      onOpenThread={id => {
        tray.close();
        showThread(id);
      }}
      onClose={() => {
        tray.close();
        trayButton?.focus({ preventScroll: true });
      }} />}
    </div>;
  }
  /* The session reads the page once, so the page's reads after a save, which
     the list's stream starts, never touch the editor. When another edit of the
     page starts in the window, this one finishes: its save goes out as a
     closing save, and the page goes back to the reader even when that save
     failed, since the other edit restores the draft it kept. Focus stays
     with the other edit. */
  return editing
    ? <PageEditSession page={editing.page} headVersion={summary.head_version} agent={agent || null}
      writerSessionId={summary.writer_session_id} connected={connected} visible={visible} focusOnOpen={editing.focus}
      initialLine={editing.line} handle={editHandle} onBodyShown={() => setDiff(null)} onFinished={outcome => showReader(outcome, editing.page)}>
      {layout}</PageEditSession>
    : layout(null);
}
