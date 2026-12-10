import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { CollectionState, FilterRow, ListItem, PageHeader, SearchInput } from '../../components/collection';
import Ico from '../../components/Icons';
import OverflowMenu from '../../components/OverflowMenu';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import type { MenuItem } from '../../components/ui/Menu';
import Select from '../../components/ui/Select';
import { Tab, TabList, TabPanel, Tabs } from '../../components/ui/Tabs';
import { useToastManager } from '../../components/ui/Toast';
import { useNow } from '../inbox/useNow';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { libraryRemindTimes, RemindLaterMenu } from '../RemindLaterMenu';
import { useLibraryActions } from './useLibraryActions';
import { usePageSelection } from './usePageSelection';
import { projectLabel } from '../projects/typedShell';
import type { PaneProject } from '../projects/FactoryProjectsPane';
import { AddToLibrary } from './AddToLibrary';
import {
  defaultPreferences, groups, isDeletable, LibraryHttpError, pageGroup, pageWorkItemLabel, readPage, restoreFromTrash, TRASH_RETENTION_DAYS, type LibraryGroup,
  type PageDetail, type PageSummary, workItemOptionLabels,
} from './pages';
import { focusLibraryHeading, LibraryPage, type OpenLibraryTab } from './LibraryPage';
import { libraryMarkdownAddress } from '../../components/markdown/markdownReader';
import { copyText } from '../../lib/clipboard';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { LoadError } from './LoadError';
import { StaleBar } from '../StaleBar';
import {
  FileRestoreLine, MISSING_LINES_UP_TO, MissingFileLine, MissingFilesLine, showsFileOutcome, useFileRestore, useFocusFallback,
  type FileRestoreOutcome, WatcherStoppedNotice,
} from './PageFileLines';
import { pruneDrafts } from './pageDraft';
import { updatePageItems } from './updatePageAction';
import { useLibraryMarks, useLibraryPreferences, useLibrarySearch } from './useLibraryView';
import { useLibraryRequests, type LibraryRequests } from './libraryRequests';
import { useLibraryPages, type Placement } from './useLibraryPages';
import { LibraryRows, type LibraryRowsHandle } from './LibraryRows';

interface LibraryProps {
  projects: PaneProject[];
  onOpenPage?: OpenLibraryTab;
  onRemoved?: (id: string) => void;
  requests?: LibraryRequests;
  initialProjectId?: string | null;
  /** Opens the list filtered to this work item's pages, as the side bar's "Show all" does. */
  initialWorkItemId?: string;
  serverOnline: boolean;
}

interface WindowProps extends Omit<LibraryProps, 'projects'> {
  loadProjects: (signal: AbortSignal) => Promise<PaneProject[]>;
}

/** Key the entire window to the active store. Keep its last successful project
 * list during reconnects so its selected project's page cache stays mounted. */
export function FactoryLibraryWindow({ loadProjects, ...props }: WindowProps) {
  const { t } = useTranslation('factoryLibrary');
  const [projects, setProjects] = useState<PaneProject[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, retry] = useReducer(n => n + 1, 0);
  useEffect(() => {
    window.addEventListener('anton:projects-changed', retry);
    return () => window.removeEventListener('anton:projects-changed', retry);
  }, []);
  useEffect(() => {
    if (!props.serverOnline) return;
    const controller = new AbortController();
    loadProjects(AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then(rows => {
      if (!controller.signal.aborted) { setProjects(rows); setError(false); }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [loadProjects, props.serverOnline, attempt]);

  if (projects === null) {
    return <section><PageHeader title={t('title')} /><div className="px-8">
      {error || !props.serverOnline ? <LoadError retry={props.serverOnline ? retry : undefined} /> : <span role="status">{t('loading')}</span>}
    </div></section>;
  }
  return <>
    {error && props.serverOnline && <div className="px-8 pt-4"><LoadError retry={retry} /></div>}
    <FactoryLibrary {...props} projects={projects} />
  </>;
}

/** The parent keys each Library to the active account and organization. */
export function FactoryLibrary({ projects, initialProjectId, initialWorkItemId, serverOnline, onOpenPage, onRemoved, requests: supplied }: LibraryProps) {
  const { t } = useTranslation('factoryLibrary');
  const requests = useLibraryRequests('standalone', supplied);
  const [selection, setSelection] = useState(initialProjectId);
  const project = projects.find(row => row.id && row.id === selection) ?? projects.find(row => row.id);
  const options = projects.flatMap(row => row.id ? [{ value: row.id, label: projectLabel(row) || row.name }] : []);
  return <ProjectLibrary key={project?.id ?? ''} projectId={project?.id ?? null}
    onOpenPage={onOpenPage} onRemoved={onRemoved} projectName={projectLabel(project) ?? ''} serverOnline={serverOnline} requests={requests}
    workItemId={project?.id === initialProjectId ? initialWorkItemId : undefined}
    projectSelector={options.length > 1 && <Select ariaLabel={t('project')} variant="quiet"
      value={project?.id ?? ''} options={options} onValueChange={setSelection} />}
    addToLibrary={<AddToLibrary project={project?.id ? { id: project.id } : null} serverOnline={serverOnline} />} />;
}

interface ProjectLibraryProps {
  onOpenPage?: OpenLibraryTab;
  onRemoved?: (id: string) => void;
  workspacePage?: {
    detail: PageDetail;
    line?: number;
    heading?: string;
    fallbackHeading?: string;
    navigation?: object;
    readVisit?: number;
    active: boolean;
    focused: boolean;
    onList: (projectId?: string) => void;
    onRemoved: (id: string) => void;
    onListingEpoch: (epoch: number) => void;
    initialScrollTop?: number;
    onScrollPosition?: (top: number) => void;
  };
  projectId: string | null;
  projectName: string;
  /** A work item whose pages the list shows on open, through the work item filter. */
  workItemId?: string;
  serverOnline: boolean;
  projectSelector: ReactNode;
  requests: LibraryRequests;
  addToLibrary: ReactNode;
}

const allWorkItems = '__all_work_items__';

function dayLabel(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const locale = currentLocale();
  if (date.toDateString() === new Date().toDateString()) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'day');
  }
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/* A page the listing found in the project's Library folder names its file
   where a row names its work item. */
function folderPath(page: PageSummary): string | null {
  return page.file_origin === 'folder' ? page.path : null;
}

/* A tab's count in the locale's digits and grouping: "4,507". */
function countLabel(count: number): string {
  return count.toLocaleString(currentLocale());
}

/* How many of the pages each kind tab holds, in one pass. */
function countByGroup(pages: readonly PageSummary[]): Record<LibraryGroup, number> {
  const counts: Record<LibraryGroup, number> = { findings: 0, plans: 0, answers: 0, projectNotes: 0, sources: 0 };
  for (const page of pages) {
    const group = pageGroup(page.kind);
    if (group) counts[group] += 1;
  }
  return counts;
}

/* The work items the list's pages belong to, each with the title its pages
   carry for it, or null for none. */
function workItemTitles(pages: readonly PageSummary[]): ReadonlyMap<string, string | null> {
  const titles = new Map<string, string | null>();
  for (const page of pages) {
    if (page.work_item_id) titles.set(page.work_item_id, page.work_item_title);
  }
  return titles;
}

/* No rows to select, the same array on every render. */
const NO_PAGE_IDS: string[] = [];

/* Focuses a listed page's row, drawing it first when the list has scrolled it
   away, or the heading when the list doesn't show the page. */
function focusRow(rows: LibraryRowsHandle | null, list: HTMLElement | null, pageId: string) {
  const shown = rows?.reveal(pageId, row => {
    const opener = row?.querySelector<HTMLButtonElement>('[data-item-activator]');
    if (opener) opener.focus();
    else focusLibraryHeading(list);
  });
  if (!shown) focusLibraryHeading(list);
}

/** A list update may remove a target or replace its reminder while the picker is open. */
function currentReminderTargets(original: readonly PageSummary[], candidates: readonly PageSummary[]) {
  const current = new Map(candidates.map(page => [page.page_id, page]));
  return original.flatMap(before => {
    const page = current.get(before.page_id);
    return page && page.project_id === before.project_id && page.remind_later?.until === before.remind_later?.until ? [page] : [];
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/* How long the Undo of a move to the Trash stays: twice a toast's default,
   so a keyboard or screen reader user can reach it. */
const UNDO_TIMEOUT_MS = 10_000;

/* Whole days until the sidecar removes a page in the Trash for good. A part
   of a day counts as a day, so the last day reads "1 day left". A page past
   its purge time waits for the sidecar's next purge (`purge_trash_hourly` in
   cowork-server's cowork/factory/library_purge.py), so it reads as its
   last day too. A page whose move the sidecar's list doesn't show yet has no
   purge time, and has the whole stay left. `now` can be up to 30 seconds old
   (useNow's refresh), so a page moved since then reads the whole stay, not
   one day more. */
function trashDaysLeft(purgeAt: string | null, now: number): number | null {
  if (purgeAt === null) return TRASH_RETENTION_DAYS;
  const at = Date.parse(purgeAt);
  if (!Number.isFinite(at)) return null;
  return Math.min(TRASH_RETENTION_DAYS, Math.max(1, Math.ceil((at - now) / DAY_MS)));
}

/* When a page moved to the Trash, for the Trash's order. A move the
   sidecar's list doesn't show yet is the newest. */
function trashedTime(page: PageSummary): number {
  if (page.trashed_at === null) return Number.MAX_SAFE_INTEGER;
  const at = Date.parse(page.trashed_at);
  return Number.isFinite(at) ? at : 0;
}

/* Where focus goes once a move changes the list. A move takes away the row,
   line or toast whose button started it: focus moves to the heading, or
   after Undo to the page's row when the shown tab holds it. A failed move
   puts the page back, which takes away the row Undo moved focus to:
   `headingIfLost` moves focus to the heading only when it fell to the body. */
type MoveFocus = { to: 'heading' } | { to: 'row'; pageId: string } | { to: 'headingIfLost' };

interface MoveErrorLineProps {
  page: PageSummary;
  to: Placement;
  /* False while the sidecar is unreachable or a move of the page runs. */
  canRetry: boolean;
  onRetry: (page: PageSummary, to: Placement) => void;
}

/* A move to or from the Trash that failed, with Retry while it can run. */
function MoveErrorLine({ page, to, canRetry, onRetry }: MoveErrorLineProps) {
  const { t } = useTranslation('factoryLibrary');
  return <LoadError message={t(to === 'trashed' ? 'trash.moveFailed' : 'trash.restoreFailed', { title: page.title })}
    retryLabel={t('retry') + ' · ' + page.title} retry={canRetry ? () => onRetry(page, to) : undefined} />;
}

interface ListedFileRestoreLineProps {
  page: PageSummary;
  outcome: FileRestoreOutcome;
  /* False while the sidecar is unreachable or a Restore file of the page runs. */
  canRetry: boolean;
  onRetry: (page: PageSummary) => void;
  onDismiss: () => void;
}

/* How a Restore file from the list ended, named for its page, with Retry
   while it can run. */
function ListedFileRestoreLine({ page, outcome, canRetry, onRetry, onDismiss }: ListedFileRestoreLineProps) {
  return <FileRestoreLine outcome={outcome} title={page.title} named
    retry={canRetry ? () => onRetry(page) : undefined} onDismiss={onDismiss} />;
}

/* A row's kind, in the singular, as a muted badge after its title. It doesn't
   shrink, so a long title truncates before it. */
function KindBadge({ group }: { group: LibraryGroup }) {
  const { t } = useTranslation('factoryLibrary');
  return <Badge variant="muted" size="sm" className="shrink-0">{t('kind.' + group)}</Badge>;
}

interface TrashListProps {
  pages: PageSummary[];
  loading: boolean;
  serverOnline: boolean;
  moving: ReadonlySet<string>;
  onRestore: (page: PageSummary) => void;
  scroller: HTMLElement | null;
}

/* The pages in the Trash, the newest move first, each with its days left and
   Restore. A row doesn't open its page: the sidecar answers 404 for a page in
   the Trash. */
function TrashList({ pages, loading, serverOnline, moving, onRestore, scroller }: TrashListProps) {
  const { t } = useTranslation('factoryLibrary');
  const now = useNow();
  const newestFirst = useMemo(() => [...pages].sort((a, b) => trashedTime(b) - trashedTime(a)), [pages]);
  return <CollectionState loading={loading} skeleton="group" total={pages.length} shown={pages.length}
    empty={{ title: t('trash.emptyTitle'), description: t('trash.emptyDescription'), icon: Ico.trash(20) }}>
    <LibraryRows aria-label={t('trash.tab')} pages={newestFirst} scroller={scroller} renderRow={(page, row) => {
      const days = trashDaysLeft(page.purge_at, now);
      const group = pageGroup(page.kind);
      return <ListItem key={page.page_id} {...row} leading={Ico.doc(16)} title={page.title}
        badges={group && <KindBadge group={group} />} description={folderPath(page) ?? pageWorkItemLabel(page)}
        meta={days !== null && <span>{t('trash.daysLeft', { count: days })}</span>}
        actions={<Button variant="subtle" size="sm" disabled={!serverOnline || moving.has(page.page_id)}
          aria-label={t('trash.restore') + ' · ' + page.title} onClick={() => onRestore(page)}>
          {t('trash.restore')}</Button>} />;
    }} />
  </CollectionState>;
}

export function ProjectLibrary({ projectId, projectName, workItemId, serverOnline, projectSelector, requests, addToLibrary, onOpenPage, onRemoved, workspacePage }: ProjectLibraryProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const listen = serverOnline && (workspacePage?.active ?? true);
  const prefs = useLibraryPreferences(projectId, listen, requests.preferences);
  /* "Show all" sets the work item filter once its preferences load, as a pick in the filter would. */
  const filteredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!workItemId || !prefs.ready || filteredFor.current === workItemId) return;
    filteredFor.current = workItemId;
    if (prefs.picks.work_item_id !== workItemId) prefs.change({ work_item_id: workItemId });
  }, [workItemId, prefs]);
  const [showCachedPages, setShowCachedPages] = useState(false);
  if (serverOnline && showCachedPages) setShowCachedPages(false);
  const picks = !serverOnline && showCachedPages ? defaultPreferences : prefs.picks;
  const { kind_tab: filter, work_item_id: itemId, unread_only: unreadOnly } = picks;
  const [query, setQuery] = useState('');
  const searchText = query.trim();
  const pendingOpen = useRef<{ id: string; epoch: number | undefined } | null>(null);
  const [history, setHistory] = useState<{
    id: string; openedVersion: number; unlisted?: PageSummary; epoch?: number; scrollTop?: number;
  }[]>([]);
  const [linked, setLinked] = useState<{ detail: PageDetail; listRead?: number; fileRead?: number; epoch?: number } | null>(null);
  const list = useRef<HTMLElement>(null);
  /* The element that scrolls the list, as state, so the list draws its rows
     in the same frame as the element mounts. */
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const rows = useRef<LibraryRowsHandle>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const focusedRow = useFocusFallback(() => focusLibraryHeading(list.current));
  const returnFocusId = useRef<string | null>(null);
  const location = history.at(-1);
  const { pages, listing, trash, waiting, moving, move, written, trayChanges, epoch, loading, error, stale, loadedAt, retry, invalidate, watcherStopped, fileRead, listRead } =
    useLibraryPages(projectId, listen, location?.unlisted?.project_id);
  /* Each read of the project's whole list, the Trash and the reminded pages
     included, proves gone a page it no longer holds, and that page's stored
     draft goes. The tabs, the search and the filters never narrow it. */
  useEffect(() => {
    if (projectId === null || listRead === undefined) return;
    pruneDrafts(projectId, new Set([...pages, ...trash, ...waiting].map(page => page.page_id)));
  }, [projectId, listRead, pages, trash, waiting]);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const waitingView = waitingOpen && !trashOpen;
  const searchPicks = waitingView ? { ...picks, unread_only: false } : picks;
  const search = useLibrarySearch(projectId, searchText, listing, serverOnline, searchPicks, waitingView);
  const moveFocus = useRef<MoveFocus | null>(null);
  const actions = useLibraryActions(requests, projectId, epoch, invalidate, ([pageId]) => {
    moveFocus.current = pageId ? { to: 'row', pageId } : { to: 'heading' };
  }, chooseReminderAgain);
  const [picker, setPicker] = useState<{
    pages: readonly PageSummary[]; anchor: HTMLElement | null; epoch?: number; source: 'page' | 'selection' | 'retry';
  } | null>(null);
  const listPages = waitingView ? waiting : pages;
  const unreadShown = searchPicks.unread_only;
  const searchIds = search.ids;
  /* The kind tabs count what the read-state pick lets into the list; the
     Trash tab counts the whole Trash. Each list below changes only with its
     inputs, so a tab switch filters the pages once and counts nothing again. */
  const countedPages = useMemo(() => unreadShown ? listPages.filter(page => !page.read_at) : listPages, [listPages, unreadShown]);
  const tabCounts = useMemo(() => countByGroup(countedPages), [countedPages]);
  const visible = useMemo(() => listPages.filter(page =>
    (filter === 'all' || pageGroup(page.kind) === filter)
    && (!itemId || page.work_item_id === itemId)
    && (!unreadShown || !page.read_at)
    && (!searchText || searchIds?.has(page.page_id))
  ).sort((a, b) => waitingView
    ? Date.parse(a.remind_later!.until) - Date.parse(b.remind_later!.until)
    : Number(Boolean(a.read_at)) - Number(Boolean(b.read_at))), [listPages, filter, itemId, unreadShown, searchText, searchIds, waitingView]);
  const visibleIds = useMemo(() => visible.map(page => page.page_id), [visible]);
  const listedItemTitles = useMemo(() => workItemTitles(listPages), [listPages]);
  const selection = usePageSelection(trashOpen ? NO_PAGE_IDS : visibleIds, epoch);
  const selectedPages = useMemo(() => visible.filter(page => selection.selected.has(page.page_id)), [visible, selection.selected]);
  function triggerFor(page: PageSummary) {
    return list.current?.querySelector<HTMLButtonElement>(`[data-page-id="${CSS.escape(page.page_id)}"] [data-page-menu] button`) ?? null;
  }
  function applySelection(action: 'mark_read' | 'trash') {
    actions.run(action, selectedPages);
    selection.clear();
    focusLibraryHeading(list.current);
  }
  function remind(targets: readonly PageSummary[], anchor: HTMLElement | null, source: 'page' | 'selection' = 'page') {
    if (listen && epoch !== undefined && !actions.busy && targets.length) setPicker({ pages: targets, anchor, epoch, source });
  }
  async function chooseReminderAgain(original: readonly PageSummary[], signal: AbortSignal) {
    const first = original[0];
    // A linked reader can belong to a different project, outside this list's live cache.
    if (first && original.length === 1 && first.project_id !== projectId) {
      const page = await readPage(first.page_id, signal, first.project_id);
      if (signal.aborted || !page || page.remind_later?.until !== first.remind_later?.until) return false;
      setPicker({ pages: [page], anchor: list.current, epoch, source: 'page' });
      return true;
    }
    const targets = currentReminderTargets(original, listing);
    if (!serverOnline || !targets.length) return false;
    setPicker({ pages: targets, anchor: triggerFor(targets[0]) ?? list.current, epoch, source: 'retry' });
    return true;
  }
  const pickerPages = picker?.source === 'selection' ? currentReminderTargets(picker.pages, selectedPages)
    : picker?.source === 'retry' ? currentReminderTargets(picker.pages, listing) : picker?.pages;
  if (picker && (!pickerPages?.length || picker.epoch !== epoch || !listen)) setPicker(null);
  const pickerMenu = picker && <RemindLaterMenu choices={libraryRemindTimes} anchor={picker.anchor}
    onClose={() => setPicker(null)} onPick={date => {
      if (pickerPages?.length) actions.run('remind', pickerPages, date);
      setPicker(null);
      selection.clear();
      if (workspacePage) workspacePage.onList(workspacePage.detail.project_id);
      else if (location) showList();
      moveFocus.current = { to: 'heading' };
    }} />;
  const actionError = actions.errors.map(error => <LoadError key={error.id} message={error.message}
    actionText={error.retryLabel} retry={serverOnline && !actions.busy ? error.retry : undefined} />);

  const { mark, busy, failed } = useLibraryMarks(requests, invalidate, epoch);
  const toasts = useToastManager();
  const files = useFileRestore(invalidate);
  const [moveErrors, setMoveErrors] = useState<ReadonlyMap<string, { page: PageSummary; to: Placement }>>(
    () => new Map());
  /* What had focus when the list's last Restore file started: a missing-file
     line's button, or the Retry of a failed one. Once that line is gone, focus
     moves to the heading. */
  const restoredFromRef = useFocusFallback(() => focusLibraryHeading(list.current));
  const onListingEpoch = workspacePage?.onListingEpoch;
  useLayoutEffect(() => { if (epoch !== undefined) onListingEpoch?.(epoch); }, [epoch, onListingEpoch]);
  const markedVisit = useRef<{ navigation?: object | string; readVisit?: number } | null>(null);
  const workspaceId = workspacePage?.detail.page_id;
  const trashed = workspaceId && trash.some(row => row.page_id === workspaceId && row.trashed_at);
  const removeTrashed = workspacePage?.onRemoved;
  useEffect(() => {
    if (workspaceId && trashed) removeTrashed?.(workspaceId);
  }, [removeTrashed, workspaceId, trashed]);
  const active = Boolean(workspacePage?.active && serverOnline);
  const navigation = workspacePage?.navigation ?? workspaceId;
  const readVisit = workspacePage?.readVisit;
  useLayoutEffect(() => {
    if (!active) markedVisit.current = null;
  }, [active]);
  const onDisplayed = useCallback((detail: PageDetail) => {
    const open = pendingOpen.current;
    const newVisit = markedVisit.current?.navigation !== navigation || markedVisit.current?.readVisit !== readVisit;
    if ((open?.id === detail.page_id && open.epoch === epoch) || (active && workspaceId === detail.page_id && newVisit)) {
      markedVisit.current = { navigation, readVisit };
      pendingOpen.current = null;
      mark({ pageId: detail.page_id, projectId: detail.project_id, title: detail.title, version: detail.version });
    }
  }, [epoch, mark, active, navigation, readVisit, workspaceId]);
  const selectedId = workspaceId ?? location?.id;
  const listed = pages.find(page => page.page_id === selectedId) ?? waiting.find(page => page.page_id === selectedId);
  const selected = listed ?? workspacePage?.detail ?? (location?.epoch === epoch ? location?.unlisted : undefined);
  if (location && !selected) setHistory([]);
  useLayoutEffect(() => {
    if (selected || returnFocusId.current === null) return;
    focusRow(rows.current, list.current, returnFocusId.current);
    returnFocusId.current = null;
  }, [selected]);
  useLayoutEffect(() => {
    const target = moveFocus.current;
    if (!target) return;
    moveFocus.current = null;
    if (target.to === 'headingIfLost') {
      if (document.activeElement === document.body) focusLibraryHeading(list.current);
      return;
    }
    if (target.to === 'row') focusRow(rows.current, list.current, target.pageId);
    else focusLibraryHeading(list.current);
  }, [pages]);
  function markUnread(page: PageSummary) {
    pendingOpen.current = null;
    mark({ pageId: page.page_id, projectId: page.project_id, title: page.title, version: null });
  }
  async function copyAddress(page: PageSummary) {
    if (await copyText(libraryMarkdownAddress(page.page_id, page.title))) return;
    toasts.add({ title: tReader('reader.copyFailed'), type: 'danger' });
  }
  function showList() {
    if (workspacePage) { workspacePage.onList(); return; }
    pendingOpen.current = null;
    setHistory([]);
    setLinked(null);
  }
  /* Moves a page to or from the Trash. A move to the Trash offers Undo, named
     for its page as the row buttons are. A failed move puts the page back and
     leaves a line with Retry. */
  async function movePage(page: PageSummary, to: Placement) {
    const scope = requests.signal;
    setMoveErrors(rows => {
      const next = new Map(rows);
      next.delete(page.page_id);
      return next;
    });
    try {
      await move(page.page_id, to);
    } catch {
      moveFocus.current = { to: 'headingIfLost' };
      setMoveErrors(rows => new Map(rows).set(page.page_id, { page, to }));
      return;
    }
    if (to !== 'trashed' || scope.aborted) return;
    (workspacePage?.onRemoved ?? onRemoved)?.(page.page_id);

    // A standalone page has already unmounted when the user clicks Undo.
    // Its restore and any Retry belong to the account-scoped toast.
    async function restoreClosedPage() {
      if (scope.aborted) return;
      try {
        await restoreFromTrash(page.page_id, scope);
      } catch (error) {
        if (scope.aborted || (error instanceof LibraryHttpError && error.status === 404)) return;
        const failed = toasts.add({
          title: t('trash.restoreFailed', { title: page.title }), type: 'danger', timeout: 0,
          actionProps: { children: t('retry'), 'aria-label': t('retry') + ' · ' + page.title, onClick: () => {
            toasts.close(failed);
            void restoreClosedPage();
          } },
        });
      }
    }
    const toast = toasts.add({
      title: t('trash.moved'),
      timeout: UNDO_TIMEOUT_MS,
      actionProps: {
        children: t('trash.undo'), 'aria-label': t('trash.undo') + ' · ' + page.title,
        onClick: () => {
          toasts.close(toast);
          if (scope.aborted) return;
          if (workspacePage) { void restoreClosedPage(); return; }
          moveFocus.current = { to: 'row', pageId: page.page_id };
          void movePage(page, 'listed');
        },
      },
    });
  }
  /* Moves a page whose button the move takes away, and focus to the heading. */
  function movePageFromList(page: PageSummary, to: Placement) {
    moveFocus.current = { to: 'heading' };
    void movePage(page, to);
  }
  /* Opens a listed page. Focus returns to its row when the list shows again. */
  function openPage(page: PageSummary) {
    if (onOpenPage) {
      onOpenPage({ id: page.page_id, title: page.title, projectId: page.project_id }, false);
      return;
    }
    returnFocusId.current = page.page_id;
    pendingOpen.current = { id: page.page_id, epoch };
    setLinked(null);
    setHistory([{ id: page.page_id, openedVersion: page.head_version, epoch }]);
  }
  /* A file that now holds what Cowork can't keep isn't missing, so its line
     leaves the list. While the list still shows, the page opens instead: it
     says why there, and its Restore file asks before it writes over the file. */
  function restoreListedFile(page: PageSummary) {
    restoredFromRef.current = document.activeElement;
    void files.restore(page).then(result => {
      if (result === 'file_state_changed' && list.current) openPage(page);
    });
  }
  const markErrors = [...failed.values()].filter(action => selected
    ? action.projectId === selected.project_id && action.pageId === selected.page_id
    : action.projectId === projectId
  ).map(action => <LoadError key={action.pageId}
    message={t('readStateError', { title: action.title })}
    retryLabel={t('retry') + ' · ' + action.title}
    retry={serverOnline && !busy.has(action.pageId) ? () => mark(action) : undefined} />);
  if (selected) {
    const failedMove = moveErrors.get(selected.page_id);
    const opened = linked && linked.epoch === epoch && linked.detail.page_id === selected.page_id
      ? linked.detail : workspacePage?.detail;
    // A direct visit already read its page just before starting this listing.
    // The stream's open and every following watcher event recheck the file.
    const observedRead = listed ? fileRead : listRead;
    const openedRead = listed ? linked?.fileRead : linked?.listRead;
    const firstDirectRead = workspacePage && observedRead === 1 && (listed || !pageGroup(selected.kind));
    const movingDirectPage = workspacePage && (trashed || moving.has(selected.page_id));
    const refreshRead = firstDirectRead || movingDirectPage || (opened && observedRead === openedRead) ? undefined : observedRead;
    function showLinkedPage(detail: PageDetail, previousScrollTop: number) {
      if (!location || detail.page_id === location.id) return;
      const inList = pages.some(row => row.page_id === detail.page_id) || waiting.some(row => row.page_id === detail.page_id);
      // Keep a header for Back when the target is private or belongs to another
      // project. Returning to it fetches its current body.
      const unlisted = inList ? undefined : { ...detail, body_markdown: undefined };
      pendingOpen.current = { id: detail.page_id, epoch };
      if (inList) returnFocusId.current = detail.page_id;
      const priorVisit = history.find(entry => entry.epoch === epoch && entry.id === detail.page_id);
      setHistory([
        ...history.slice(0, -1),
        { ...location, scrollTop: previousScrollTop },
        { id: detail.page_id, openedVersion: priorVisit?.openedVersion ?? detail.version, epoch, unlisted },
      ]);
      setLinked({ detail, epoch, listRead, fileRead });
    }
    function goBack() {
      const previous = history.at(-2)!;
      pendingOpen.current = { id: previous.id, epoch };
      if (!previous.unlisted) returnFocusId.current = previous.id;
      setLinked(null);
      setHistory(history.slice(0, -1));
    }
    return <>{pickerMenu}<LibraryPage key={workspacePage ? 'direct' : epoch} summary={selected} listed={Boolean(listed)} connected={!stale} opened={opened}
      written={written[selected.page_id]} trayChanged={trayChanges[selected.page_id] ?? 0} openedVersion={location?.epoch === epoch ? location?.openedVersion : undefined}
      line={workspacePage?.line} heading={workspacePage?.heading} fallbackHeading={workspacePage?.fallbackHeading} navigation={workspacePage?.navigation} onOpenPage={onOpenPage} navigationActive={workspacePage?.focused} visible={workspacePage?.active}
      initialScrollTop={workspacePage?.initialScrollTop ?? (location?.epoch === epoch ? location?.scrollTop : undefined)}
      onScrollPosition={workspacePage?.onScrollPosition} onMissing={workspacePage?.onRemoved}
      refreshRead={refreshRead} onList={showList}
      watcherStopped={selected.project_id === projectId && epoch !== undefined ? watcherStopped : undefined}
      onBack={history.length > 1 ? goBack : undefined} onLinkedPage={showLinkedPage}
      onDisplayed={onDisplayed} markDisabled={!serverOnline || busy.has(selected.page_id)}
      onMarkUnread={markUnread} markError={<>{markErrors}{actionError}{failedMove && <MoveErrorLine page={failedMove.page} to={failedMove.to}
        canRetry={serverOnline && !moving.has(selected.page_id)} onRetry={movePage} />}</>}
      onRemind={pageGroup(selected.kind) ? (page, anchor) => remind([page], anchor) : undefined}
      remindDisabled={!listen || epoch === undefined || actions.busy}
      onMoveToTrash={page => { if (!workspacePage) showList(); void movePage(page, 'trashed'); }}
      trashDisabled={!serverOnline || moving.has(selected.page_id)} onFileRestored={invalidate} /></>;
  }
  const moveLines = [...moveErrors.values()].map(({ page, to }) => <MoveErrorLine key={page.page_id}
    page={page} to={to} canRetry={serverOnline && !moving.has(page.page_id)} onRetry={movePageFromList} />);
  const missing = pages.filter(page => page.file_missing);
  const missingIds = new Set(missing.map(page => page.page_id));
  const outcomes = [...files.outcomes.values()].filter(ended =>
    showsFileOutcome(ended.outcome, missingIds.has(ended.page.page_id)));
  /* An outcome that stops showing goes, so a file that goes missing again
     later shows no old failure. */
  for (const ended of files.outcomes.values()) {
    if (!outcomes.includes(ended)) files.dismiss(ended.page.page_id);
  }
  const fileLines = outcomes.map(({ page, outcome }) => <ListedFileRestoreLine key={page.page_id}
    page={page} outcome={outcome} canRetry={serverOnline && !files.busy.has(page.page_id)}
    onRetry={restoreListedFile}
    onDismiss={() => { focusLibraryHeading(list.current); files.dismiss(page.page_id); }} />);
  /* Past MISSING_LINES_UP_TO, as when a folder of pages moves away, one line
     counts the missing files, so the list doesn't draw a line, two buttons
     and a scroll past them for each of thousands of pages. */
  const missingFiles = missing.length > MISSING_LINES_UP_TO ? [<MissingFilesLine key="count" count={missing.length} />]
    : missing.map(page => <MissingFileLine key={page.page_id}
      title={page.title} named restoreDisabled={!serverOnline || files.busy.has(page.page_id)}
      onRestoreFile={() => restoreListedFile(page)}
      onRemove={isDeletable(page.kind) ? () => movePageFromList(page, 'trashed') : undefined}
      removeDisabled={!serverOnline || moving.has(page.page_id)} />);
  let itemTitles = listedItemTitles;
  /* The saved pick is always an option, so the closed selector names it by its
     short ID while no loaded page gives it a title, never by its full ID. */
  if (itemId && !itemTitles.has(itemId)) {
    const picked = listing.find(page => page.work_item_id === itemId) ?? trash.find(page => page.work_item_id === itemId);
    itemTitles = new Map(itemTitles).set(itemId, picked?.work_item_title ?? null);
  }
  const items = workItemOptionLabels(itemTitles);
  const options = [{ value: allWorkItems, label: t('allWorkItems') },
    ...Array.from(items, ([value, label]) => ({ value, label }))];
  const tab = t('kinds.' + filter);
  let noMatch = t('noTabMatch', { tab });
  if (search.offline) noMatch = t('searchOffline');
  else if (searchPicks.unread_only && listPages.every(page => page.read_at)) noMatch = t('noUnread');
  else if (searchText && (itemId || searchPicks.unread_only)) {
    const filters = [tab, itemId && (items.get(itemId) || shortWorkItemId(itemId)), searchPicks.unread_only && t('unread')].filter(Boolean).join(' · ');
    noMatch = t('noFilteredSearchMatch', { query: searchText, filters });
  } else if (searchText) noMatch = t('noSearchMatch', { tab, query: searchText });
  else if (itemId) noMatch = t(searchPicks.unread_only ? 'noUnreadWorkItemMatch' : 'noWorkItemMatch', { tab, item: items.get(itemId) || shortWorkItemId(itemId) });
  else if (searchPicks.unread_only) noMatch = t('noUnreadInTab', { tab });
  function showAllPages() {
    selection.clear();
    setQuery('');
    setWaitingOpen(false);
    if (serverOnline) prefs.change(defaultPreferences);
    else setShowCachedPages(true);
  }
  const disableFilters = !serverOnline || !prefs.ready;
  const shownTab = trashOpen ? 'trash' : filter;
  // From the Trash, the saved tab stays open to a click, since going back saves nothing.
  const kindTabDisabled = (value: LibraryGroup | 'all') => disableFilters && !(trashOpen && value === filter);
  function showTab(value: string) {
    selection.clear();
    setTrashOpen(value === 'trash');
    if (value !== 'trash' && value !== filter) prefs.change({ kind_tab: value as LibraryGroup | 'all' });
  }
  /* The Trash lists every page in it, so search and the filters, which
     change nothing there, are off while it shows. */
  const filtersOff = disableFilters || trashOpen;
  // The page's shortcuts bubble here from the rows and controls; the section has no name, so it adds no landmark.
  return <section ref={list} role="presentation" className="relative mx-auto flex h-full min-h-0 w-full min-w-0 max-w-6xl flex-1 flex-col"
    onFocusCapture={event => {
      focusedRow.current = event.target.closest('[data-page-id]');
    }}
    onKeyDown={event => {
      if (picker || event.metaKey || event.ctrlKey || event.altKey || !acceptsFactoryShortcut(event.nativeEvent)) return;
      if (event.key === '/' && !trashOpen) {
        event.preventDefault();
        searchField.current?.focus();
        return;
      }
      if (event.shiftKey) return;
      if (event.key === 'Escape' && selection.ids.length) {
        event.preventDefault();
        selection.clear();
        focusLibraryHeading(list.current);
      }
      if (event.key.toLowerCase() === 'z' && serverOnline && !actions.busy && event.target instanceof HTMLElement) {
        const id = event.target.closest<HTMLElement>('[data-page-id]')?.dataset.pageId;
        const targets = selectedPages.length ? selectedPages : visible.filter(page => page.page_id === id);
        if (!targets.length || trashOpen) return;
        event.preventDefault();
        event.stopPropagation();
        remind(targets, event.target, selectedPages.length ? 'selection' : 'page');
      }
    }}>
    {pickerMenu}
    <div ref={setScroller} className={'min-h-0 flex-1 overflow-y-auto ' + (selectedPages.length ? 'pb-24' : 'pb-9')}>
    <PageHeader title={t('title')} actions={<div className="flex items-center gap-2">{projectSelector}{addToLibrary}</div>} />
    <FilterRow
      search={<SearchInput value={query} onChange={value => { selection.clear(); setQuery(value); }} placeholder={t('search')} inputRef={searchField} shortcut={trashOpen ? null : '/'}
        disabled={trashOpen} />}
      filter={<Select ariaLabel={t('workItem')} variant="quiet" disabled={filtersOff}
        value={itemId ?? allWorkItems} options={options}
        onValueChange={(value: string) => { selection.clear(); prefs.change({ work_item_id: value === allWorkItems ? null : value }); }} />}
      sort={<Select ariaLabel={t('readState')} variant="quiet" disabled={trashOpen || (disableFilters && epoch === undefined)}
        value={waitingOpen ? 'reminders' : unreadOnly ? 'only' : 'first'}
        options={[{ value: 'first', label: t('unreadFirst'), disabled: disableFilters && unreadOnly },
          { value: 'only', label: t('unreadOnly'), disabled: disableFilters && !unreadOnly },
          { value: 'reminders', label: t('reminders.action') }]}
        onValueChange={(value: string) => {
          selection.clear();
          setWaitingOpen(value === 'reminders');
          if (value !== 'reminders' && (value === 'only') !== unreadOnly) prefs.change({ unread_only: value === 'only' });
        }} />} />
    <div className="px-8 grid gap-3">
      {watcherStopped && <WatcherStoppedNotice stopped={watcherStopped} />}
      {markErrors}
      {actionError}
      {moveLines}
      {fileLines}
      {prefs.error && <LoadError message={t('preferencesError')} retry={serverOnline ? prefs.retry : undefined} />}
      {stale && loadedAt !== null && <StaleBar>{t('staleAsOf', {
        time: new Date(loadedAt).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' }) })}</StaleBar>}
      <Tabs value={shownTab} onValueChange={showTab}>
        <TabList aria-label={t('title')} className="overflow-x-auto">
          <Tab value="all" disabled={kindTabDisabled('all')}>{t('kinds.all')} {countLabel(countedPages.length)}</Tab>
          {groups.map(group => <Tab key={group} value={group} disabled={kindTabDisabled(group)}>
            {t('kinds.' + group)} {countLabel(tabCounts[group])}
          </Tab>)}
          <Tab value="trash">{t('trash.tab')} {countLabel(trash.length)}</Tab>
        </TabList>
        <TabPanel key={shownTab} value={shownTab}>
          {/* As the canvas draws it: under the tabs, right above the list it names a page of. */}
          {!trashOpen && !waitingView && missingFiles.length > 0 && <div className="mb-3 grid gap-2">{missingFiles}</div>}
          {/* ST-Lists fades the rows under the stale bar until Cowork reconnects. */}
          <div className={stale ? 'opacity-[.55]' : undefined}>
          {trashOpen ? (error ? <LoadError retry={serverOnline ? retry : undefined} />
            : <TrashList pages={trash} loading={loading} serverOnline={serverOnline} moving={moving} scroller={scroller}
              onRestore={page => movePageFromList(page, 'listed')} />)
          : error || search.error ? <LoadError retry={serverOnline ? (error ? retry : search.retry) : undefined} /> : <CollectionState
            loading={loading || search.loading || Boolean(projectId && serverOnline && !prefs.ready && !prefs.error)} skeleton="group"
            total={listPages.length} shown={visible.length}
            empty={waitingView ? { title: t('reminders.empty'), icon: Ico.doc(20) }
              : waiting.length ? { title: t('reminders.allWaiting'), icon: Ico.doc(20),
                action: { label: t('reminders.view'), onClick: () => setWaitingOpen(true) } }
              : { title: t('emptyTitle'), description: t('emptyDescription'), icon: Ico.doc(20) }}
            noMatchTitle={noMatch} onClear={showAllPages} clearLabel={t('showAll')}>
            <LibraryRows ref={rows} aria-label={t('title')} onMouseDownCapture={selection.rememberAnchor} pages={visible}
              scroller={scroller} renderRow={(page, row) => {
              const group = pageGroup(page.kind)!;
              const role = page.writer_flow_agent && t('writers.' + page.writer_flow_agent);
              const answerer = role || page.writer_name || page.writer_session_id;
              const projectContext = group === 'projectNotes' ? page.project_name || projectName : null;
              const item = pageWorkItemLabel(page);
              const answeredAt = page.answered_at === undefined ? page.updated_at : page.answered_at;
              const day = answeredAt && new Date(answeredAt).toLocaleDateString(currentLocale(), { weekday: 'short' });
              const metadata = folderPath(page) ?? [projectContext, item].filter(Boolean).join(' · ');
              const deletable = isDeletable(page.kind);
              const updates = updatePageItems(page, t);
              const writeDisabled = !serverOnline || moving.has(page.page_id) || actions.busy;
              // In E-Actions' order: Remind, the updates, Mark unread, Copy address, then Trash.
              const rowActions: MenuItem[] = [
                { id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: writeDisabled,
                  onClick: () => remind([page], triggerFor(page)) },
                ...updates,
                ...page.read_at ? [{ id: 'mark-unread', label: t('markUnread'),
                  disabled: !serverOnline || busy.has(page.page_id), onClick: () => markUnread(page) }] : [],
                { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: () => void copyAddress(page) },
                ...deletable ? [{ id: 'trash-separator', separator: true }, {
                  id: 'move-to-trash', label: t('trash.move'), danger: true, disabled: writeDisabled,
                  onClick: () => movePageFromList(page, 'trashed'),
                }] : [],
              ];
              return <ListItem key={page.page_id} {...row} tabIndex={-1}
                select={{ checked: selection.selected.has(page.page_id), label: t('bulk.select', { title: page.title }),
                  onChange: () => selection.toggle(page.page_id) }}
                selected={selection.selected.has(page.page_id)} onClickCapture={event => selection.click(event, page.page_id)}
                leading={page.read_at ? <span aria-hidden="true" /> :
                <span role="img" aria-label={t('unread')} className="h-2 w-2 rounded-full bg-accent" />}
                title={page.read_at ? <span className="text-ink-2">{page.title}</span> : page.title}
                badges={<KindBadge group={group} />}
                actions={<>
                  {waitingView && <Button size="sm" variant="subtle" disabled={!serverOnline || actions.busy}
                    aria-label={t('reminders.now') + ' · ' + page.title}
                    onClick={() => { moveFocus.current = { to: 'heading' }; actions.run('remind_now', [page]); }}>{t('reminders.now')}</Button>}
                  <span data-page-menu=""><OverflowMenu size="sm" label={t('pageActions') + ' · ' + page.title}
                    items={rowActions} /></span>
                </>}
                description={page.asked
                  ? <>{t('asked', { request: page.asked })}{answerer && day && <> · {t('answeredOn', { writer: answerer, day })}</>}</>
                  : metadata}
                meta={waitingView && page.remind_later
                  ? <time dateTime={page.remind_later.until}>{t('reminders.until', { time: new Date(page.remind_later.until)
                      .toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }) })}</time>
                  : <time dateTime={page.updated_at}>{dayLabel(page.updated_at)}</time>}
                onActivate={() => openPage(page)} />;
            }} />
          </CollectionState>}
          </div>
        </TabPanel>
      </Tabs>
    </div>
    </div>
    {selectedPages.length > 0 && <div role="toolbar" aria-label={t('bulk.selected', { count: selectedPages.length })}
      className="absolute bottom-[26px] left-1/2 flex w-max max-w-full -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-solid border-line bg-surface py-2 pl-3.5 pr-2 shadow-sh-popup">
      <span aria-live="polite" className="mr-1.5 text-[13px] text-ink">{t('bulk.selected', { count: selectedPages.length })}</span>
      <Button size="sm" disabled={!serverOnline || actions.busy} onClick={() => applySelection('mark_read')}>{t('bulk.markRead')}</Button>
      <Button size="sm" disabled={!serverOnline || actions.busy}
        onClick={event => remind(selectedPages, event.currentTarget, 'selection')}>{t('reminders.action')}</Button>
      <Button size="sm" variant="danger" disabled={!serverOnline || actions.busy} onClick={() => applySelection('trash')}>{t('trash.move')}</Button>
    </div>}
  </section>;
}
