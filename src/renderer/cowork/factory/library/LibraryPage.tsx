import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject,
} from 'react';
import { Info } from 'lucide-react';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import Kbd from '../../components/ui/Kbd';
import { Tabs, TabPanel } from '../../components/ui/Tabs';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import Ico from '../../components/Icons';
import OverflowMenu from '../../components/OverflowMenu';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from '../../components/markdown/markdownReader';
import { KEEPS_CLICK_FOCUS } from '../../lib/clickFocus';
import { copyText } from '../../lib/clipboard';
import { Icon } from '../../components/ui/Icon';
import { PageHeader } from '../../components/collection';
import { LibraryKindChip, PillsRow, ViewPill } from '../parts';
import { WorkspaceBarMenu } from '../workspace/WorkspaceBarMenu';
import {
  isDeletable, pageGroup, readFailure, readPage, readRelativeLinkPage, refusedLinkPageId, type PageDetail, type PageSummary,
  type ReadFailure, type WrittenVersion,
} from './pages';
import { FirstReadRefusedLine, MissingFileLine, usePageFileLines, WatcherStoppedNotice } from './PageFileLines';
import { LibraryImageContext } from './pageImages';
import { LibraryReader, readerTopLine, type LibraryPageText } from './LibraryReader';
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
import { useConfirm } from '../../components/ConfirmModal';
import { useLibraryThreads } from './useLibraryThreads';
import { usePageEditFocus } from './pageEditFocus';
import type { ReaderTray } from './trayReader';
import { trayAgentName } from './trayModel';
import { TrayCardBody } from './TrayPanel';
import { clockTime } from './versionLabels';
import { useAgentResume } from '../resume/AgentResume';
import { useLibraryTray } from './useLibraryTray';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { updatePageItems } from './updatePageAction';
import { blockLabelLines, labelBlocks, type BlockLabel } from '../inbox/workItemView';
import { acceptsFactoryShortcut, dialogOwnsFactoryKeys } from '../keys/factoryKeys';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { useElementWidthOf } from '../../hooks/useElementWidth';
import './library-page.css';

export function focusLibraryHeading(container: HTMLElement | null) {
  const heading = container?.querySelector('h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function usePage(pageId: string, refreshRead?: number, summary?: PageSummary, opened?: PageDetail, onMissing?: (id: string) => void, visible = true) {
  const missing = useRef(onMissing);
  useLayoutEffect(() => { missing.current = onMissing; }, [onMissing]);
  const projectId = summary?.project_id;
  const headVersion = summary?.head_version;
  const fileLink = summary?.file_link ?? false;
  const fileMissing = summary?.file_missing ?? false;
  const [page, setPage] = useState<PageDetail | null>(opened ?? null);
  /* Why the last read failed, or null after a read that answered the page. */
  const [failure, setFailure] = useState<ReadFailure | null>(null);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [location, setLocation] = useState({ pageId, opened });
  if (location.pageId !== pageId || location.opened !== opened) {
    setLocation({ pageId, opened });
    setPage(opened ?? null);
    setFailure(null);
  }
  const [attempt, requestAgain] = useReducer(n => n + 1, 0);
  const readSinceOpen = useRef<PageDetail | undefined>(undefined);
  const active = opened?.is_findings_document || page?.is_findings_document ? visible : true;
  useEffect(() => {
    /* Use the linked page's initial read until a newer head or a file state
       invalidates it. A link that later disappears needs a fresh read too.
       A list row of a file Cowork hadn't read says version 0, which the
       read that took version 1 is already newer than. */
    if (!active) return;
    if (opened && !opened.is_findings_document && opened !== readSinceOpen.current && opened.version >= (headVersion ?? 0)
      && (opened.file_state === 'link') === fileLink && (opened.file_state === 'missing') === fileMissing
      && refreshRead === undefined && !attempt) return;
    readSinceOpen.current = opened;
    const controller = new AbortController();
    readPage(pageId, controller.signal, projectId).then(result => {
      if (!controller.signal.aborted) {
        setPage(result);
        if (result) setLoadedAt(Date.now());
        setFailure(result ? null : { kind: 'notFound' });
        if (!result) missing.current?.(pageId);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setFailure(readFailure(cause));
    });
    return () => controller.abort();
  }, [pageId, projectId, headVersion, fileLink, fileMissing, attempt, opened, refreshRead, active]);
  const retry = useCallback(() => {
    setFailure(null);
    requestAgain();
  }, []);
  return { page, failure, retry, loadedAt };
}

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
   choosing the version to open. With `opensInPlace`, the page opens its
   edit by itself (see the effect at the end). */
function useEditOpening(
  pageId: string, page: PageDetail | null, retry: () => void, readOnlyReason: string | null,
  focusOnOpen: RefObject<boolean>, openEditor: (current: PageDetail, focus: boolean, claim: object) => void,
  editing: { page: PageDetail; claim: object } | null, opensInPlace = false,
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
  /* A page that opens in place opens in Edit once it has loaded, with no
     press and without focus, so the user types into it with one click and
     focus stays where it is. It never opens on a read-only file, and never
     takes the edit from another view that has it open or is about to open
     it: the draft look above, or an Edit pressed elsewhere. It looks at each
     render, so it opens once that edit has closed and the page draws again. */
  useEffect(() => {
    if (!opensInPlace || !page || editing || readOnlyReason !== null || pageEditInUse(page.page_id)) return;
    const wait = editWait.begin(page.page_id);
    void pageToEdit(page, retry, wait.controller.signal).then(current => {
      settleEditWait(wait, current, holdsPageEditClaim(page.page_id, wait.claim), false);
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

type WorkItemDescriptionProps = DescriptionProps & (
  | {
    inPlace?: false;
    /* Draws the Description inside a card of the host's. The card's head
       shows `editLink`, which opens and closes the same edit as the
       caption's link. */
    frame?: (parts: DescriptionFrame) => ReactNode;
  }
  | {
    /* Shows the note as a document open for typing, as the work item's
       Overview does: the editor opens once the note has loaded, without
       focus, so a click anywhere in it places the caret. It has no caption,
       no Edit or Done and no format toolbar, and draws no card. A change
       saves after IN_PLACE_IDLE_MS, and a newer version takes the editor's
       place by itself while nothing is unsaved (PageEditSession's
       followsNewer). A read-only file stays in Read, with its line. */
    inPlace: true;
    frame?: never;
  }
);

interface DescriptionProps {
  notesPageId: string;
  fileRead?: number;
  onOpenPage?: OpenLibraryTab;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /** False for a to-do, which runs no agents: its edit line names the user alone. */
  agentsEdit?: boolean;
  /* Labels the reader draws at the start of the blocks agents added, such
     as "Build, 12 min ago:", in the Markdown (labelBlocks) or before a
     block that has no place for one (blockLabelLines). */
  blockLabels?: readonly BlockLabel[];
  /* In Edit, the editor fills the height its container gives it, as the
     work item page's left half does. Read keeps its own height. */
  fill?: boolean;
  /* Opens the Versions panel each time it moves above 0, as the work item
     page's More menu asks, on mount too; 0 opens nothing. */
  versionsRequest?: number;
}

/* What a host's card around the Description draws: the head line's Edit or
   Done link, the Description itself, and whether it is in Edit. */
export interface DescriptionFrame {
  editLink: ReactNode;
  body: ReactNode;
  editing: boolean;
}

/* How long after the last change an in-place Description saves itself.
   Nothing on it saves by hand, no Done and no switch back to Read, so the
   pause that ends a line saves it, and the Library and the agents read the
   line a moment after the user stops typing, not two minutes later. */
const IN_PLACE_IDLE_MS = 1500;

export function WorkItemDescription(props: WorkItemDescriptionProps) {
  return <Description key={props.notesPageId} {...props} />;
}

/* The work item's note uses the Library's editor, file warnings, and
   Versions panel. The window keys the edit by note, so a new version can
   refresh its History without replacing the user's draft. */
function Description({
  notesPageId: pageId, fileRead, onOpenPage, navigationActive = true, visible = true, connected = true, agentsEdit = true, blockLabels,
  fill = false, frame, inPlace = false, versionsRequest = 0,
}: WorkItemDescriptionProps) {
  const { t } = useTranslation('factoryLibrary');
  const { page, failure, retry } = usePage(pageId, fileRead);
  const pageBody = page?.body_markdown;
  const labeledBody = useMemo(() => pageBody === undefined || !blockLabels ? null : labelBlocks(pageBody, blockLabels), [pageBody, blockLabels]);
  const lineLabels = useMemo(() => pageBody === undefined || !blockLabels ? null : blockLabelLines(pageBody, blockLabels), [pageBody, blockLabels]);
  /* The note's images, read as the Library reader reads a page's, so an
     image pasted or dropped into the description shows. */
  const pageImages = usePageImages(pageId, page?.path, pageBody ?? '', page?.version);
  const box = useRef<HTMLElement>(null);
  const headingId = useId();
  const links = useRef<AbortController | null>(null);
  const [linkError, setLinkError] = useState<'pageNotFound' | 'pageLoadFailed' | null>(null);
  useLayoutEffect(() => () => links.current?.abort(), [navigationActive]);
  async function openNoteLink(href: string) {
    if (!page || !onOpenPage) return;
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
  const [editing, setEditing] = useState<{ page: PageDetail; focus: boolean; claim: object } | null>(null);
  const [versions, setVersions] = useState(false);
  const [versionsAsked, setVersionsAsked] = useState(0);
  if (versionsRequest !== versionsAsked) {
    setVersionsAsked(versionsRequest);
    if (versionsRequest > 0) setVersions(true);
  }
  const [diff, setDiff] = useState<{ before: number; after: number } | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const headLink = useRef<HTMLButtonElement>(null);
  const editHandle = useRef<PageEditHandle>(null);
  /* The link whose Done closed the edit, which takes focus back in Read:
     the caption's or the card head's. */
  const returnFocus = useRef<'caption' | 'head' | null>(null);
  /* An in-place Description opens its editor by itself, a restored draft's
     too, so it never takes focus from the terminal beside it. */
  const focusOnOpen = useRef(navigationActive && !inPlace);
  useLayoutEffect(() => { focusOnOpen.current = navigationActive && !inPlace; }, [navigationActive, inPlace]);
  useLayoutEffect(() => {
    const back = returnFocus.current;
    if (!editing && back) {
      returnFocus.current = null;
      if (focusOnOpen.current) (back === 'head' ? headLink : editButton).current?.focus();
    }
  }, [editing]);

  function openEditor(current: PageDetail, focus: boolean, claim: object) {
    setDiff(null);
    setEditing({ page: current, focus, claim });
  }
  /* An in-place Description opens its edit only while it shows, and leaves
     it to the views that show meanwhile. It opens nothing after a failed
     read until a read answers: an opening behind this window's own save
     reads the page again, and a read that keeps failing would read again
     at each render. */
  const startEditing = useEditOpening(pageId, page, retry, files.readOnlyReason, focusOnOpen, openEditor, editing,
    inPlace && visible && !failure);
  function showReader() {
    setEditing(null);
    setDiff(null);
    retry();
  }
  async function done(edit: Pick<PageEditHandle, 'save'>, back: 'caption' | 'head') {
    const outcome = await edit.save();
    if (outcome.state.kind !== 'clean' && outcome.state.kind !== 'saved') return;
    returnFocus.current = back;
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
    const head = Math.max(page?.version ?? 0, edit?.baseVersion ?? 0);
    /* A filled editor needs every box from here to it to be a flex column
       that takes the height left, as the Library page's own editor does. Its
       box keeps 8rem, so a short Description's editor in a page that is one
       column, where the card is as tall as its contents, is still a box to
       write in. */
    const fills = fill && edit !== null;
    /* In a host's card the caption sits 10px under the text and under the
       editor alike, as the Edit board draws it. */
    const captionGap = frame ? 'gap-2.5' : 'gap-1.5';
    return <div role="presentation" className={fills ? 'flex min-h-0 min-w-0 flex-1 flex-col gap-3' : 'flex min-w-0 flex-col gap-3'}
      onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})}>
      <div className={(fills ? 'flex min-h-0 min-w-0 flex-1 flex-col ' : 'grid min-w-0 flex-1 content-start ') + captionGap}>
        <div role="presentation" className={fills ? 'flex min-h-0 flex-1 flex-col' : undefined} onClick={edit ? undefined : clickBox}>
          <section ref={box} tabIndex={-1} aria-labelledby={headingId}
            className={(fills ? 'flex min-h-0 flex-1 flex-col ' : 'grid ')
              + 'min-w-0 gap-2 rounded-sm font-body text-[13px] leading-[1.5] text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
              + (inPlace ? ' library-in-place' : '')}>
            {files.confirmModal}
            <h2 id={headingId} className="sr-only">{t('description')}</h2>
            {files.lines}
            {linkError && <LoadError message={t('reader.' + linkError, { ns: 'factory' })} />}
            {failure && <LoadError message={t('pageLoadError')} retry={retry} />}
            {/* In place, the save line sits under the text, so a save after each
                pause never moves the line the user types in. */}
            {edit ? <>
              {!inPlace && edit.statusText}
              <StatusRegion lines={edit.notices} linesClassName="grid gap-2" />
              {/* In place, the editor grows with the text, so the side around it
                  scrolls the whole document as one, with the cards under it. */}
              <div className={diff ? 'hidden' : fills ? 'flex min-h-32 flex-1 flex-col' : inPlace ? 'flex min-h-32 flex-col' : 'flex min-h-32 max-h-[60vh] flex-col'}>{edit.body}</div>
              {inPlace && edit.statusText}
              <StatusRegion lines={edit.afterBody} />
            </> : !diff && (page
              ? onOpenPage ? <LibraryImageContext.Provider value={pageImages}>
                <MarkdownContent text={labeledBody ?? page.body_markdown} reader readerPageId={pageId} onLibraryLink={openNoteLink}
                  lineLabels={lineLabels} />
              </LibraryImageContext.Provider>
                : <p className="m-0 whitespace-pre-wrap break-words select-text">{page.body_markdown}</p>
              : !failure && <span role="status">{t('loading')}</span>)}
            {diff && <VersionDiff pageId={pageId} {...diff} agent={null} writerSessionId={null}
              editBase={edit?.baseVersion} onClose={() => setDiff(null)} />}
          </section>
        </div>
        {!inPlace && (page || edit) && <div className="flex flex-wrap items-baseline gap-x-1 font-body text-xs text-ink-3">
          <span>{t(agentsEdit ? 'descriptionEdit.shared' : 'descriptionEdit.yours')} ·</span>
          <Button variant="link" ref={editButton} disabled={!edit && !!files.readOnlyReason}
            onClick={() => edit ? void done(edit, 'caption') : page && void startEditing(page)}>
            {t(edit ? 'descriptionEdit.done' : 'descriptionEdit.edit')}</Button>
          <span aria-hidden="true">·</span>
          <Button variant="link" aria-expanded={versions} onClick={() => setVersions(!versions)}>
            {t('descriptionEdit.versions')}</Button>
        </div>}
      </div>
      {versions && <VersionsPanel pageId={pageId} headVersion={head} connected={connected}
        readOnlyReason={files.readOnlyReason} agent={null} writerSessionId={null} editBase={edit?.baseVersion}
        onCompare={(before, after) => setDiff({ before, after })} onRestored={retry} onFileRefused={retry} />}
    </div>;
  }
  const body = editing ? <PageEditSession page={editing.page} headVersion={page?.version ?? editing.page.version}
    agent={null} writerSessionId={null} connected={connected} focusOnOpen={editing.focus} visible={visible} takesImages="note"
    idleMs={inPlace ? IN_PLACE_IDLE_MS : undefined} followsNewer={inPlace}
    handle={editHandle} onBodyShown={() => setDiff(null)} onFinished={showReader}>{layout}</PageEditSession> : layout(null);
  if (!frame) return body;
  /* The host's card draws in Read and in Edit alike, so switching keeps it
     mounted. Its link reads the one edit state the caption's link reads. */
  const editLink = <Button variant="link" ref={headLink} className="factory-panel-card__action"
    disabled={!editing && (!page || !!files.readOnlyReason)}
    onClick={() => editing ? editHandle.current && void done(editHandle.current, 'head') : page && void startEditing(page)}>
    {t(editing ? 'descriptionEdit.done' : 'descriptionEdit.headEdit')}</Button>;
  return frame({ editLink, body, editing: editing !== null });
}

/* The page's two views: the page's text, and every version of it. */
type PageView = 'page' | 'activity';

/* The pane width under which the right panel starts closed: there it takes
   half the pane (library-page.css), which leaves the text too little room. */
const NARROW_PANE = 720;

interface LibraryPageProps {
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
  /* The way back to the Library's list, and to the page before a linked
     one, for a host outside the workspace, whose pane bar carries both
     there. The page draws them as a crumb row above its title. */
  onList?: () => void;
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
  /* Archives the shown page. Without it, the page offers no Archive or
     Remove from the Library. */
  onMoveToTrash?: (page: PageSummary) => void;
  trashDisabled?: boolean;
  /* Reads the Library list again after a Restore file the sidecar answered.
     A refused one changes nothing the list's stream would announce. */
  onFileRestored?: () => void;
}

export function LibraryPage({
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
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);
  const article = useRef<HTMLElement>(null);
  /* The More menu's wrapper, whose button the reminder picker opens under.
     Read and Edit each draw their own, so the page holds the one shown. */
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const loadTarget = useLinkTarget(summary.page_id, summary.project_id, navigationActive, listedPages);
  const focusOnOpen = useRef(navigationActive);
  useLayoutEffect(() => { focusOnOpen.current = navigationActive; }, [navigationActive]);
  useLayoutEffect(() => {
    if (focusOnOpen.current) focusLibraryHeading(article.current);
  }, [summary.page_id]);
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
  /* The thread to bring into view. Once it was shown, a switch between Read
     and Edit, which draws the threads anew, takes no focus to it again. */
  const [threadTarget, setThreadTarget] = useState<{ pageId: string; sendId: string; seq: number; shown: boolean } | null>(null);
  if (history && history.pageId !== summary.page_id) setHistory(null);
  if (threadTarget && threadTarget.pageId !== summary.page_id) setThreadTarget(null);
  const [diff, setDiff] = useState<{ pageId: string; before: number; after: number } | null>(null);
  // A diff belongs to the page it opened on, so leaving that page closes it.
  if (diff && diff.pageId !== summary.page_id) setDiff(null);
  /* Brings a send's thread on this page into view, over the page's diff. */
  function showThread(id: string) {
    setDiff(null);
    setThreadTarget(previous => ({ pageId: summary.page_id, sendId: id, seq: (previous?.seq ?? 0) + 1, shown: false }));
  }
  const threadShown = useCallback(() => {
    setThreadTarget(target => target && { ...target, shown: true });
  }, []);
  /* Whether the user types in an edit of the page, here or in another pane. */
  const typing = usePageEditFocus(summary.page_id);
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

  function showLinkedPage({ detail }: LibraryPageText & { detail: PageDetail }, previousScrollTop: number) {
    onLinkedPage(detail, previousScrollTop);
  }
  async function copyAddress() {
    const copied = await copyText(libraryMarkdownAddress(summary.page_id, summary.title));
    setCopyFailedFor(copied ? null : summary.page_id);
  }
  // The list also refreshes when a work item is renamed without a new report version.
  const agent = agentNameOf(t, inbox?.sessions ?? [], {
    sessionId: summary.writer_session_id, name: summary.writer_name ?? '', flowAgent: summary.writer_flow_agent, projectId: summary.project_id,
  }) || summary.writer_session_id;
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
  /* The page's box, which fills its pane. Read and Edit each draw it anew,
     so the callback ref keeps the box that shows, and its width follows that
     box. The pane is narrow under NARROW_PANE. A width of 0 says nothing:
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
  const { requestResume, popover } = useAgentResume();
  const tray = useLibraryTray({
    requestResume,
    pageId: initial.page_id, projectId: initial.project_id, connected, changed: trayChanged, snapshot: inbox, onStalePage: retry,
    writerContext: page?.writer_context,
    pageWriter: { sessionId: summary.writer_session_id, label: agent || null },
    panelOpen, onShowPanel: () => setChosenPanel(true),
  });
  const [confirm, confirmation] = useConfirm();
  const writerName = tray.writer.kind === 'writer' ? trayAgentName(tReader, inbox, tray.writer.sessionId, tray.writer.name) : null;
  const coordinatorName = tray.coordinator.kind === 'writer' || tray.coordinatorOff ? t('writers.coordinator') : null;
  const threadList = useLibraryThreads(summary.page_id, headVersion, connected, trayChanged, tray,
    writerName, coordinatorName, title => confirm({ title, destructive: true }));
  /* A thread that carries a send shows as its card under Sent, so the list
     here holds only the threads no send carries. */
  const comments = threadList.threads?.rows.filter(thread => thread.send_ids.length === 0) ?? [];
  function openMarginThread(id: string) {
    showView('page');
    showThread(id);
  }
  const versionList = useVersionList(summary.page_id, headVersion, connected);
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
  const files = usePageFileLines({
    page, connected, removeDisabled: trashDisabled,
    onRemove: moveToTrash && (() => moveToTrash(editing ? editHandle.current?.save() : undefined)),
    onRestored: () => {
      retry();
      onFileRestored?.();
    },
    /* In Edit, focus goes to the editor, where the keys type. */
    focusHeading: () => {
      if (editing) focusEditorBox();
      else focusLibraryHeading(article.current);
    },
  });
  /* The line a refused first read shows. A first read that finds no file
     (`page_file_missing`) shows the missing-file line, with no Restore file,
     since the page has no version to write back. */
  const firstReadLine = firstReadRefused === 'missing'
    ? <MissingFileLine title={summary.title} onRemove={moveToTrash && (() => moveToTrash())} removeDisabled={trashDisabled} />
    : firstReadRefused && <FirstReadRefusedLine state={firstReadRefused} />;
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
  /* In Read, the page's lines scroll with the text inside the reader's
     column. While the page loads, or a version diff replaces the reader,
     they sit in the same column above them. */
  const headerInReader = !!page && !(shownDiff && view === 'page');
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
      /* The active editor retakes focus when the workspace bar loses it. */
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
  /* The tray the reader and the editor attach to the page. Threads place on
     the text only while it shows the head: a newer list row means a read of
     the page is on its way. The row of a file Cowork hadn't read says
     version 0, which no read is older than. */
  function pageTray(shown: PageDetail, uncovered: boolean): ReaderTray {
    return {
      ...tray.reader, threads: threadList.threads, holdsOrphans: typing,
      threadTarget: threadTarget?.shown ? null : threadTarget, onThreadShown: threadShown,
      canPlaceThreads: !error && shown.version >= summary.head_version && uncovered && visible,
      onToggle: togglePanel, onOpenVersion: version => setHistory({ pageId: shown.page_id, version }),
    };
  }

  /* The page in Read (`edit` null) or in Edit, as R8-Reader-Linear-v3
     draws it: the title row, the Page and Activity pills, then the view, all
     on the main column's 22px edge, and the right panel beside them. The
     "⋯" menu sits in the pane bar after the breadcrumb (WorkspaceBarMenu).
     Read draws the page's lines above its text, in the status region, and
     Edit draws its save state, its lines, the editor in the reader's place,
     and the lines about the last save after it. */
  function layout(edit: PageEditView | null): ReactNode {
    const viewSwitch = <span ref={switchHolder} className="contents">
      <ToggleGroup size="md" itemPadding="3px 10px" aria-label={t('edit.view')} value={edit ? 'edit' : 'read'}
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
    const moreMenu = <span ref={setMenu}><OverflowMenu size="sm" icon={Ico.more(14)} items={[
      ...updatePageItems(summary, t),
      ...onRemind ? [{ id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: remindDisabled, onClick: remind }] : [],
      { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: copyAddress },
      ...moveToTrash ? [
        { id: 'trash-separator', separator: true },
        { id: 'move-to-trash', label: t('archived.move'), danger: true, disabled: trashDisabled, onClick: () => moveToTrash(edit?.save()) },
      ] : [],
    ]} /></span>;
    const watcherNotice = stopped && <WatcherStoppedNotice stopped={stopped} />;
    const copyFailed = copyFailedFor === summary.page_id
      && <Alert role="alert" variant="danger">{tReader('reader.copyFailed')}</Alert>;
    const pageDiff = shownDiff && <VersionDiff pageId={shownDiff.pageId} before={shownDiff.before} after={shownDiff.after}
      agent={agent || null} writerSessionId={summary.writer_session_id} editBase={edit?.baseVersion} onClose={() => {
        focusActivity.current = view === 'activity';
        setDiff(null);
      }} />;
    /* A diff shows in the view that is open: in Page, in the text's place,
       and in Activity, in the list's. Only Read opens one in Page, from the
       line about a saved version, so Edit's Page view never holds a diff. */
    const diffInPage = view === 'page' ? pageDiff : null;
    const panelLabel = t('pageView.panel');

    /* Save shows in Edit while the draft holds a change no save carried, a
       failed save's included, and stays, disabled, while a save is on its
       way. It runs the save Cmd-S runs. Focus goes to the editor first, as
       the button leaves once the save lands, so typing and Cmd-S go on. */
    const saveButton = edit?.mark && <Button size="sm" variant="primary" disabled={edit.mark === 'saving'}
      aria-keyshortcuts={usesMacShortcuts() ? 'Meta+S' : 'Control+S'}
      onClick={() => {
        focusEditorBox();
        void edit.save();
      }}>
      {t('edit.save')}<Kbd aria-hidden="true">{shortcut('S')}</Kbd>
    </Button>;

    const editingOlderVersion = edit?.mark && versionList.versions?.some(version =>
      version.version === linearHead && version.actor.provider === 'linear') ? edit.baseVersion : undefined;

    /* The title, which wraps when it is longer than its room, then the kind,
       and Mark unread, Save and the switch at the row's end. */
    const titleRow = <div className="library-page-title">
      <span className="library-page-title__lead">
        <h1 className="library-page-title__name" title={summary.title}>{summary.title}</h1>
        {group && <LibraryKindChip group={group} />}
      </span>
      <span className="library-page-title__end">
        <Button size="sm" onClick={() => onMarkUnread(summary)} disabled={markDisabled || !summary.read_at}>{t('markUnread')}</Button>
        {saveButton}
        {viewSwitch}
        <WorkspaceBarMenu>{moreMenu}</WorkspaceBarMenu>
      </span>
    </div>;

    function readColumn(): ReactNode {
      const statusLines: StatusLine[] = race ? [{
        key: `${summary.page_id}:race:${race.first}:${race.second}`,
        line: versionAlert(t('versions.raced', { first: race.first, second: race.second }), { before: race.first, after: race.second }),
      }] : saved ? [{
        key: `${summary.page_id}:saved:${saved.version}`,
        line: versionAlert(versionLine(saved), raced === null ? null : { before: raced, after: saved.version }),
      }] : [];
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
              attachmentName={page.kind === 'source' ? page.attachment?.name : undefined} loadPage={loadTarget}
              initialScrollTop={returned ? returned.top : initialScrollTop} onScrollPosition={reportScroll}
              loadRelativePage={async (path, fromPageId) => {
                if (page.page_id !== fromPageId) return null;
                const target = relativePageTarget(page.path, path);
                return target ? loadTarget(target) : null;
              }}
              line={returned ? null : line} heading={returned ? null : heading} fallbackHeading={returned ? null : fallbackHeading}
              navigation={navigation}
              navigationActive={navigationActive} visible={visible}
              onOpenPage={onOpenPage ? ({ detail }, fragment) => onOpenPage({
                id: detail.page_id, title: detail.title, projectId: detail.project_id, ...fragment,
              }, detail) : undefined}
              onOpenRefusedPage={onOpenPage ? (id, fragment) => {
                /* A page with no version yet is a file a listing found, so
                   the shown project's list names its title and project when
                   the link stays in that project. */
                const row = listedPages?.find(listedPage => listedPage.page_id === id);
                onOpenPage({ id, ...(row && { title: row.title, projectId: row.project_id }), ...fragment });
              } : undefined}
              onOpenThread={showThread} onDisplayPage={showLinkedPage} />
              : !error && <p role="status" className="library-reader-column">{t('loading')}</p>}
          </div>
          {diffInPage && <div className="flex min-h-0 flex-1 px-[22px] pb-4">{diffInPage}</div>}
        </div>
      </>;
    }

    /* The editor's column takes Read's text column, so the text keeps its
       place as the page switches between Read and Edit, and the outline of
       the editor's headings sits beside it where Read's does. The editor
       fills its height, down to 20px over its bottom, and the lines about
       the last save follow it. */
    function editColumn(editView: PageEditView): ReactNode {
      const pageLines = watcherNotice || files.lines || copyFailed || error;
      const outline = editView.outline;
      return <div className="library-reader-layout">
        {/* The 2 px top and the body's 12 px margin put the editor's box 14 px
            into the column, where Read's text starts (R8-Editor-Wide-v2). */}
        {/* A text with no heading has no outline, so the box takes the
            outline's room too, as Read's text does. */}
        <div className="library-page-edit flex min-h-0 flex-col pt-0.5 pb-5"
          data-outline={outline && outline.headings.length === 0 ? 'none' : undefined}>
          <div className="shrink-0">{editView.statusText}</div>
          {pageLines && <div className="mt-3 grid shrink-0 gap-2 select-text">
            {watcherNotice}
            {files.lines}
            {copyFailed}
            {error && <LoadError message={t('pageLoadError')} retry={retry} />}
          </div>}
          <StatusRegion className="mt-3 shrink-0" linesClassName="grid gap-2" lines={editView.notices} />
          <div className="mt-3 flex min-h-0 flex-1 flex-col select-text">
            {editView.body}
            <StatusRegion className="mt-2.5 shrink-0" lines={editView.afterBody} />
          </div>
        </div>
        {outline && <PageOutline current={outline.current === null ? null : String(outline.current)}
          entries={outline.headings.map(heading => ({ key: String(heading.line), level: heading.level, label: heading.label, line: heading.line }))}
          onJump={entry => outline.reveal(entry.line)} />}
      </div>;
    }

    /* The right panel shows beside the main column, from the view's top to
       its bottom, so opening or closing it keeps the reader in its place in
       the tree and its scroll. Its Comments and notes card holds the tray,
       in Read and in Edit. In Edit, Cmd-S,
       or Ctrl-S off macOS, saves wherever focus is in the page, the panel
       included; the editor's own binding takes it first. A dialog or a menu
       the page opens owns its keys, as it does the workspace's, so Cmd-S
       there saves nothing. A button a mouse clicks in Edit keeps focus,
       which App.jsx's blur after a mouse click would drop to the document's
       body, out of reach of Cmd-S. A click on text that takes no focus,
       such as the save text, focuses the page itself, for the same reason.
       The workspace's own Cmd-S saves the edit when focus is on the body
       anyway. */
    return <div ref={setPageBox} role="presentation" className="library-page" tabIndex={edit ? -1 : undefined}
      {...(edit ? { [KEEPS_CLICK_FOCUS]: '' } : {})} onKeyDown={edit ? event => saveEditShortcut(event, edit) : undefined}>
    <article ref={article} className="library-page__col">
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
      {/* The crumb's own 6 px inline padding puts its text on the 22 px edge. */}
      {onList && <PageHeader crumbs={[{ label: t('title'), onClick: onList }]} onBack={onBack} className="pl-4" />}
      <Tabs className="library-page__views" value={view} onValueChange={value => showView(value as PageView)}>
        {titleRow}
        {canonicalItem ? <FindingsSyncLine key={canonicalItem} itemId={canonicalItem} sync={sync} connected={connected}
          editBase={editingOlderVersion} /> : <PageLinearSync page={summary} sync={upload} connected={connected}
          editBase={editingOlderVersion} />}
        {/* Mark unread's and Archive's failures, under the title row that
            Read and Edit share. */}
        <div className="library-page-lines select-text">{markError}</div>
        <PillsRow label={t('pageView.views')} actions={<Button ref={panelToggle} icon variant="subtle" size="sm" toggle
          aria-expanded={panelOpen} aria-controls={panelOpen ? panelId : undefined} aria-label={panelLabel} title={panelLabel} onClick={togglePanel}>
          <Icon of={Info} size={16} className="factory-pills-row__icon" />
        </Button>}>
          <ViewPill value="page">{t('pageView.page')}</ViewPill>
          <ViewPill value="activity">{t('pageView.activity')}</ViewPill>
        </PillsRow>
        {/* Page stays mounted while Activity shows, so the reader keeps its scroll. */}
        <TabPanel bare value="page" keepMounted className="library-page__main" data-panel={panelOpen ? 'open' : 'closed'}>
          {clash.notice}
          {edit && !edit.mark && clash.annotations.length > 0 && <div className="library-findings-clash__editor">
            {clash.annotations.map(annotation => <div key={annotation.from}>{annotation.render(null)}</div>)}
          </div>}
          {edit ? editColumn(edit) : readColumn()}
        </TabPanel>
        <TabPanel bare ref={activityView} value="activity" className="library-page__main library-page__activity">
          {view === 'activity' && (pageDiff
            ? <div className="flex min-h-0 flex-1 flex-col">{pageDiff}</div>
            : <VersionHistory pageId={summary.page_id} headVersion={headVersion} list={versionList} connected={connected}
              readOnlyReason={files.readOnlyReason} agent={agent || null} writerSessionId={summary.writer_session_id}
              editBase={edit?.baseVersion} restoreFocus={activityView}
              onCompare={(before, after) => setDiff({ pageId: summary.page_id, before, after })}
              onOpen={edit ? undefined : version => setHistory({ pageId: summary.page_id, version })}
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
        noteCount: tray.noteCount + (threadList.threads?.rows.length ?? 0),
        /* Open the thread shows the send in the text and keeps the panel
           open, so the user can go on to the next send. */
        tray: <>
          {threadList.failed && <LoadError message={t('margin.loadFailed')} retry={threadList.reload} />}
          {comments.length > 0 && <ul className="library-props__threads">
            {comments.map(thread => <li key={thread.thread_id}>
              <Button variant="link" className="library-props__link" onClick={() => openMarginThread(thread.thread_id)}
                aria-label={tReader('tray.sent.openThread') + ' · ' + thread.anchor.quote}>{thread.anchor.quote}</Button>
            </li>)}
          </ul>}
          <TrayCardBody key={summary.page_id} tray={tray} path={summary.path} project={summary.project_name || summary.project_id}
            showUserAddedNotice={page !== null && !page.is_findings_document}
            workItem={summary.work_item_title || summary.work_item_id} onOpenThread={openMarginThread} />
        </>,
      }} />}
    {history && history.pageId === summary.page_id && visible &&
      <HistoricalPage key={history.pageId + ':' + history.version} pageId={history.pageId}
        version={history.version} title={summary.title} onClose={() => setHistory(null)} />}
    {confirmation}
    {popover}
    </div>;
  }
  /* The session reads the page once, so the page's reads after a save, which
     the list's stream starts, never touch the editor. When another edit of the
     page starts in the window, this one finishes: its save goes out as a
     closing save, and the page goes back to the reader even when that save
     failed, since the other edit restores the draft it kept. Focus stays
     with the other edit. A Library page's editor draws the page in its live
     preview; a work item's description keeps showing its Markdown. */
  return editing
    ? <PageEditSession page={editing.page} headVersion={headVersion} agent={agent || null}
      writerSessionId={summary.writer_session_id} connected={connected} visible={visible} focusOnOpen={editing.focus}
      initialLine={editing.line} takesImages="page" livePreview tray={pageTray(page ?? editing.page, diff === null)} latest={page} handle={editHandle} onBodyShown={() => setDiff(null)} onFinished={outcome => showReader(outcome, editing.page)}>
      {layout}</PageEditSession>
    : layout(null);
}
