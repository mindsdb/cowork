import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject,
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
  async function startEditing(from: PageDetail, focus = true) {
    if (!focus && editWait.waiting()) return;
    finishPageEdit(from.page_id);
    const wait = editWait.begin(from.page_id);
    const current = await pageToEdit(from, retry, wait.controller.signal);
    settleEditWait(wait, current, holdsPageEditClaim(from.page_id, wait.claim), focus);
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
      settleEditWait(wait, current, current !== null && (opensInPlace ? holdsPageEditClaim(page.page_id, wait.claim) : holdsRestorableDraft(current, wait.claim)), focusOnOpen.current);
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

/* Descriptions and Library pages save after the same pause in typing. */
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
              editBase={edit?.mark ? edit.baseVersion : undefined} onClose={() => setDiff(null)} />}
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
        readOnlyReason={files.readOnlyReason} agent={null} writerSessionId={null} editBase={edit?.mark ? edit.baseVersion : undefined}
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
  useEffect(() => { if (page) onDisplayed(page); }, [page, onDisplayed]);
  const article = useRef<HTMLElement>(null);
  /* Anchor the reminder picker to the menu in the workspace bar. */
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const loadTarget = useLinkTarget(summary.page_id, summary.project_id, navigationActive, listedPages);
  const focusOnOpen = useRef(false);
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
  /* Keep the opening version for the entire session. Later reads go through
     its newer-version checks, including while the source is showing. */
  const [editing, setEditing] = useState<{ page: PageDetail; focus: boolean; claim: object } | null>(null);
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
  function openEditor(current: PageDetail, focus: boolean, claim: object) {
    setReadRace(null);
    setYielded(null);
    setEditing({ page: current, focus, claim });
  }
  const writable = visible && !error && files.readOnlyReason === null;
  const startEditing = useEditOpening(summary.page_id, page, retry, files.readOnlyReason, focusOnOpen, openEditor, editing, writable);
  // A file can become writable again before the last paste finishes.
  // Keep the retiring editor out of the page until its draft is ready.
  const [suspended, setSuspended] = useState<object | null>(null);
  if (editing && files.readOnlyReason !== null && suspended !== editing.claim) setSuspended(editing.claim);
  const retiring = editing?.claim === suspended;
  useLayoutEffect(() => {
    if (!editing || !retiring) return;
    editHandle.current?.suspendAutoSave();
    // Leave Activity mounted while the user is looking at it.
    if (view === 'page' || files.readOnlyReason === null) finishPageEdit(editing.page.page_id);
  }, [editing, retiring, files.readOnlyReason, view]);
  useLayoutEffect(() => {
    if (!editing || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) focusLibraryHeading(article.current);
  }, [editing]);
  /* A second view of the same page shares its one writer. Take it over
     once when this pane becomes active, without taking keyboard focus. */
  const activePage = useRef<string | null>(null);
  useEffect(() => {
    if (!navigationActive || !writable || !page) {
      activePage.current = null;
      return;
    }
    // A quick switch back can reactivate the editor while its closing save
    // is still pending. Claim it again after that editor has actually left.
    if (editing || activePage.current === page.page_id) return;
    activePage.current = page.page_id;
    if (pageEditInUse(page.page_id)) void startEditing(page, false);
  });
  /* Goes back to the reader after the edit's last save, which reads the
     page again when the save landed a newer version, and names a race the
     save ran in Read. */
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
      if (!canToggle || !modifier || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'm'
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
    return {
      ...tray.reader, threads: threadList.threads, holdsOrphans: typing,
      threadTarget: threadTarget?.shown ? null : threadTarget, onThreadShown: threadShown,
      canPlaceThreads: !error && shown.version >= summary.head_version && uncovered && visible,
      onToggle: togglePanel, onOpenVersion: version => setHistory({ pageId: shown.page_id, version }),
    };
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

    const statusLines: StatusLine[] = race ? [{
      key: `${summary.page_id}:race:${race.first}:${race.second}`,
      line: versionAlert(t('versions.raced', { first: race.first, second: race.second }), { before: race.first, after: race.second }),
    }] : saved ? [{
      key: `${summary.page_id}:saved:${saved.version}`,
      line: versionAlert(versionLine(saved), raced === null ? null : { before: raced, after: saved.version }),
    }] : [];

    function readColumn(): ReactNode {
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
      return <div className="library-reader-layout">
        {/* The 2 px top and the body's 12 px margin put the editor's box 14 px
            into the column, where Read's text starts (R8-Editor-Wide-v2). */}
        {/* A text with no heading has no outline, so the box takes the
            outline's room too, as Read's text does. */}
        <div className="library-page-edit flex min-h-0 flex-col pt-0.5 pb-5"
          data-outline={outline && outline.headings.length === 0 ? 'none' : undefined}>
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
          <StatusRegion className="mt-3 shrink-0" linesClassName="grid gap-2"
            lines={!editView.mark && saved?.version === editView.baseVersion ? [...statusLines, ...editView.notices] : editView.notices} />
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
          {edit && <Button icon variant="subtle" size="sm" toggle aria-pressed={sourceMode} disabled={markdownDisabled}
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
  // Avoid mounting a reader and its actions just for the duration of a closing save.
  const loading = <p role="status" className="library-reader-column">{t('loading')}</p>;
  if (page && writable && navigationActive && !editing && yielded !== page.page_id) return loading;
  return editing
    ? <ProjectFileLinkContext.Provider value={renderFile}>
      <PageEditSession page={editing.page} agent={agent || null}
        headVersion={Math.max(headVersion, initial.head_version, written?.version ?? 0, linearHead ?? 0, versionList.versions?.[0]?.version ?? 0)}
        writerSessionId={summary.writer_session_id} connected={connected} visible={visible && view === 'page'} focusOnOpen={editing.focus}
        takesImages="page" livePreview followsNewer idleMs={IN_PLACE_IDLE_MS} sourceMode={sourceMode}
        onLibraryLink={openLink} readerPageId={summary.page_id} navigationTarget={navigationTarget} onScrollPosition={reportScroll}
        tray={pageTray(page ?? editing.page, diff === null && !history && view === 'page')} latest={page} handle={editHandle}
        onBodyShown={() => setDiff(null)} onFinished={outcome => showReader(outcome, editing.page, editing.claim)}>
        {edit => layout(retiring ? null : edit)}
      </PageEditSession>
    </ProjectFileLinkContext.Provider>
    : layout(null);
}
