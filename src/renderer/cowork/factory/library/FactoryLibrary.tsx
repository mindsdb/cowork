import type { LinkPlace } from './LibraryReader';
import {
  useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties,
  type MouseEvent, type ReactElement, type ReactNode, type Ref,
} from 'react';
import { Archive, Check, ChevronRight, Folder, ListTodo } from 'lucide-react';
import { Dialog } from '@base-ui/react/dialog';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { CollectionState } from '../../components/collection';
import { ItemActivator } from '../../components/collection/itemParts';
import Ico from '../../components/Icons';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Icon } from '../../components/ui/Icon';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import Modal, { ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import Select from '../../components/ui/Select';
import { Tabs, TabPanel } from '../../components/ui/Tabs';
import { useToastManager } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useInboxEntries } from '../inbox/inboxSnapshot';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import {
  DenseRow, FilterBar, FilterMenu, GroupBar, LibraryKindChip, PillsRow, ViewPill, standingDot, useFilterMenu, useGroupFolds,
  type FilterSet, type GroupBarProps, type GroupFolds,
} from '../parts';
import { BookGlyph, SlidersGlyph } from '../parts/glyphs';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { libraryRemindTimes, RemindLaterMenu } from '../RemindLaterMenu';
import { useLibraryActions } from './useLibraryActions';
import { usePageSelection } from './usePageSelection';
import { projectLabel } from '../projects/typedShell';
import type { PaneProject } from '../projects/FactoryProjectsPane';
import { AddToLibrary } from './AddToLibrary';
import {
  defaultPreferences, deleteArchivedPage, groups, isDeletable, isFolderTreePage, LibraryHttpError, pageGroup, readListedPage, readPage,
  restoreFromTrash, type LibraryGroup, type PageDetail, type PageSummary, workItemOptionLabels,
} from './pages';
import { folderCount, folderTreeRows, type FolderTreeRow } from './libraryFolderTree';
import { ARCHIVED_ORDER, groupLibraryPages, LISTED_ORDER, REMINDED_ORDER, type LibraryPageGroup } from './libraryGroups';
import './library-list.css';
import { focusLibraryHeading } from './focusLibraryHeading';
import { LibraryPage, type OpenLibraryTab } from './LibraryPage';
import { libraryMarkdownAddress } from '../../components/markdown/markdownReader';
import { copyText } from '../../lib/clipboard';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { LoadError } from './LoadError';
import { UploadLinearDialog } from './UploadLinearDialog';
import { usePageLinearSupported } from './linearUpload';
import { LinearSyncChip } from './LinearSyncChip';
import { linearSyncStatus } from './linearSyncStatus';
import { RowActions } from './RowActions';
import { StaleBar } from '../StaleBar';
import {
  FileRestoreLine, MISSING_LINES_UP_TO, MissingFileLine, MissingFilesLine, showsFileOutcome, useFileRestore, useFocusFallback,
  type FileRestoreOutcome, WatcherStoppedNotice,
} from './PageFileLines';
import { updatePageItems } from './updatePageAction';
import { useLibraryMarks, useLibraryPreferences } from './useLibraryView';
import { useLibraryRequests, type LibraryRequests } from './libraryRequests';
import { useLibraryPages, type Placement } from './useLibraryPages';
import {
  DRAW_EVERY_ROW_UP_TO, ESTIMATED_ROW_PX, ESTIMATED_TWO_LINE_ROW_PX, LibraryRows, type LibraryRowsHandle, type RowProps,
} from './LibraryRows';

interface LibraryProps {
  projects: PaneProject[];
  onOpenPage?: OpenLibraryTab;
  onRemoved?: (id: string) => void;
  requests?: LibraryRequests;
  initialProjectId?: string | null;
  /** Opens the list filtered to this work item's pages, as a restored tab's route names it. */
  initialWorkItemId?: string;
  serverOnline: boolean;
  /** Opens Factory's search, which "/" on the list opens. */
  onOpenSearch?: () => void;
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
    return <section><h1 className="sr-only">{t('title')}</h1><div className="px-[22px] pt-3">
      {error || !props.serverOnline ? <LoadError retry={props.serverOnline ? retry : undefined} /> : <span role="status">{t('loading')}</span>}
    </div></section>;
  }
  return <>
    {error && props.serverOnline && <div className="px-[22px] pt-3"><LoadError retry={retry} /></div>}
    <FactoryLibrary {...props} projects={projects} />
  </>;
}

/** The parent keys each Library to the active account and organization. */
export function FactoryLibrary({ projects, initialProjectId, initialWorkItemId, serverOnline, onOpenPage, onRemoved, onOpenSearch, requests: supplied }: LibraryProps) {
  const { t } = useTranslation('factoryLibrary');
  const requests = useLibraryRequests('standalone', supplied);
  const [selection, setSelection] = useState(initialProjectId);
  const project = projects.find(row => row.id && row.id === selection) ?? projects.find(row => row.id);
  const options = projects.flatMap(row => row.id ? [{ value: row.id, label: projectLabel(row) || row.name }] : []);
  return <ProjectLibrary key={project?.id ?? ''} projectId={project?.id ?? null}
    onOpenPage={onOpenPage} onRemoved={onRemoved} onOpenSearch={onOpenSearch} projectName={projectLabel(project) ?? ''} serverOnline={serverOnline} requests={requests}
    workItemId={project?.id === initialProjectId ? initialWorkItemId : undefined}
    projectSelector={options.length > 1 && <Select ariaLabel={t('project')} variant="quiet"
      value={project?.id ?? ''} options={options} onValueChange={setSelection} />}
    addToLibrary={<AddToLibrary project={project?.id ? { id: project.id } : null} serverOnline={serverOnline} />} />;
}

interface ProjectLibraryProps {
  onOpenPage?: OpenLibraryTab;
  onRemoved?: (id: string) => void;
  /* Opens Factory's search, which "/" on the list opens. */
  onOpenSearch?: () => void;
  workspacePage?: {
    detail: PageDetail;
    line?: number;
    heading?: string;
    fallbackHeading?: string;
    /* A tray send whose thread the page opens in view. */
    sendId?: string;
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

/* The place of a row's "⋯", its last element. A row with no menu keeps it
   empty, so every row's chip and time stay in one column. */
const NO_ROW_MENU = <span className="factory-library-row__menu" />;

/* A page whose file belongs to the person names its path on the row's
   gray second line, under its title, unless the row shows a question. */
function folderPath(page: PageSummary): string | null {
  return page.file_origin === 'folder' ? page.path : null;
}

/* A row's height before the list measures it: taller for a row with a gray
   second line, an answer's question or a folder page's path, as
   ProjectLibrary's secondLine draws one. */
function estimateRowPx(page: PageSummary): number {
  return page.asked || folderPath(page) !== null ? ESTIMATED_TWO_LINE_ROW_PX : ESTIMATED_ROW_PX;
}

/* A folder group row's height before the list measures it: one line. A
   page in the folder group names no path, since its folders above say where
   it is. */
function estimateTreeRowPx(): number {
  return ESTIMATED_ROW_PX;
}

const pageKey = (page: PageSummary) => page.page_id;
const treeRowKey = (row: FolderTreeRow) => row.key;
const treeRowPage = (row: FolderTreeRow) => (row.kind === 'page' ? row.page.page_id : null);

/* The row that stands in for the rest of a level's files. Drawn, as the list
   scrolls it into view, it reads the level's next part; a part that a newer
   read overtook leaves the row in place with a new read, which asks again. */
function MoreRow({ row, loadMore, label, ...props }: RowProps & {
  row: Extract<FolderTreeRow, { kind: 'more' }>; loadMore: (dir: string) => Promise<void>; label: string;
}) {
  const { dir, level } = row;
  useEffect(() => { void loadMore(dir); }, [loadMore, dir, level.read, level.next]);
  return <div role="listitem" {...props} aria-busy="true" className="factory-library-tree__more"
    style={{ '--library-depth': row.depth } as CSSProperties}>{label}</div>;
}

/* A pill's count in the locale's digits and grouping: "4,507". */
function countLabel(count: number): string {
  return count.toLocaleString(currentLocale());
}

/* How many of the pages each kind pill holds, in one pass. */
function countByGroup(pages: readonly PageSummary[]): Record<LibraryGroup, number> {
  const counts: Record<LibraryGroup, number> = { findings: 0, plans: 0, answers: 0, projectNotes: 0, sources: 0, images: 0 };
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

/* No rows to select, and no rows to draw, the same array on every render. */
const NO_PAGE_IDS: string[] = [];
const NO_PAGES: PageSummary[] = [];
const NO_TREE_ROWS: FolderTreeRow[] = [];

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

/* A folded folder, a later part, or another pill can hide a reminder
   target. Ask only for those paths. Leave room for the stream and the
   list's own reads among Chromium's six connections to the sidecar. */
const MAX_REMINDER_READS = 4;
async function readMissingReminderPages(original: readonly PageSummary[], listing: readonly PageSummary[], signal: AbortSignal) {
  const listed = new Set(listing.map(page => page.page_id));
  const missing = original.filter(page => isFolderTreePage(page) && !listed.has(page.page_id));
  const found: PageSummary[] = [];
  for (let start = 0; start < missing.length; start += MAX_REMINDER_READS) {
    signal.throwIfAborted();
    const batch = missing.slice(start, start + MAX_REMINDER_READS);
    const rows = await Promise.all(batch.map(page => readListedPage(page, signal)));
    for (const row of rows) if (row) found.push(row);
  }
  return found;
}

/* How long the Undo of an archive stays: twice a toast's default,
   so a keyboard or screen reader user can reach it. */
const UNDO_TIMEOUT_MS = 10_000;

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

/* An archive or a restore that failed, with Retry while it can run. */
function MoveErrorLine({ page, to, canRetry, onRetry }: MoveErrorLineProps) {
  const { t } = useTranslation('factoryLibrary');
  return <LoadError message={t(to === 'trashed' ? 'archived.moveFailed' : 'archived.restoreFailed', { title: page.title })}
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

/* How a Delete for good failed. A 404 isn't one: the sidecar no longer holds
   the page, as after a Delete whose answer was lost, so the page counts as
   deleted. `failed`: a failure a later try can fix, such as a request that
   timed out or a sidecar that was away, and a delete that kept the page's
   file but couldn't reach it (409 `page_file_unwritable`). `file_unwritable`:
   the sidecar couldn't remove the page's file, as when it is a link or its
   folder refuses writes, and kept the page archived (409
   `page_file_unwritable`); a later try can succeed. `file_kept`: the delete
   said it removes the file, and the sidecar now keeps it, as after the
   person changed it since the list was read, so it deleted nothing (409
   `page_file_kept`). A Retry would say the same again, and the list read
   that follows has the next dialog say the file stays. `not_archived`: the
   page is listed again, as after a Restore in another window (409
   `not_archived`). `refused`: any other 409, which the sidecar would answer
   again. */
type DeleteFailureKind = 'failed' | 'file_unwritable' | 'file_kept' | 'not_archived' | 'refused';

interface DeleteFailure {
  page: PageSummary;
  kind: DeleteFailureKind;
}

/* Each failure's words, and whether Retry can fix it. */
const DELETE_FAILURE_LINES: Readonly<Record<DeleteFailureKind, { message: string; retryable: boolean }>> = {
  failed: { message: 'archived.deleteFailed', retryable: true },
  file_unwritable: { message: 'archived.deleteFileFailed', retryable: true },
  file_kept: { message: 'archived.deleteFileKept', retryable: false },
  not_archived: { message: 'archived.deleteFailed', retryable: false },
  refused: { message: 'archived.deleteFailed', retryable: false },
};

/* `scope` is what the dialog said the delete does to the page's file. */
function deleteFailureKind(error: unknown, scope: DeleteScope): DeleteFailureKind {
  if (!(error instanceof LibraryHttpError)) return 'failed';
  if (error.code === 'page_file_unwritable') return scope === 'page_keeps_file' ? 'failed' : 'file_unwritable';
  if (error.code === 'page_file_kept') return 'file_kept';
  if (error.code === 'not_archived') return 'not_archived';
  return error.status === 409 ? 'refused' : 'failed';
}

interface DeleteFailureLineProps {
  failure: DeleteFailure;
  /* False while the sidecar is unreachable or a Delete of the page runs. */
  canRetry: boolean;
  onRetry: (page: PageSummary) => void;
  onDismiss: (page: PageSummary) => void;
}

/* A Delete that failed, named for its page, with Retry while a later try can
   fix it and can run, and Dismiss. */
function DeleteFailureLine({ failure: { page, kind }, canRetry, onRetry, onDismiss }: DeleteFailureLineProps) {
  const { t } = useTranslation('factoryLibrary');
  const { message, retryable } = DELETE_FAILURE_LINES[kind];
  const dismiss = t('shell:ui.toast.dismiss');
  return <Alert role="alert" variant="danger" actions={<>
    {retryable && canRetry && <Button size="sm" variant="subtle" aria-label={t('retry') + ' · ' + page.title}
      onClick={() => onRetry(page)}>{t('retry')}</Button>}
    <Button size="sm" variant="subtle" aria-label={dismiss + ' · ' + page.title} onClick={() => onDismiss(page)}>{dismiss}</Button>
  </>}>{t(message, { title: page.title })}</Alert>;
}

/* What Delete for good removes, which the dialog's body says and the
   delete sends back as `keep_file`: the page, its versions and its file, or
   only the page and its versions while the file is the person's, which then
   stays in the folder. The list read says which for each archived page
   (`delete_keeps_file`). */
type DeleteScope = 'page_and_file' | 'page_keeps_file';

const DELETE_BODIES: Readonly<Record<DeleteScope, string>> = {
  page_and_file: 'archived.deleteBody',
  page_keeps_file: 'archived.deleteKeepsFile',
};

function deleteScope(page: PageSummary): DeleteScope {
  return page.delete_keeps_file ? 'page_keeps_file' : 'page_and_file';
}

interface DeleteConfirmProps {
  page: PageSummary;
  onCancel: () => void;
  onDelete: (page: PageSummary) => void;
}

/* Asks before Delete removes an archived page for good. A delete that leaves
   the file shows the file's path. The body is the dialog's description, so a
   screen reader says which page goes and which file stays. */
function DeleteConfirm({ page, onCancel, onDelete }: DeleteConfirmProps) {
  const { t } = useTranslation('factoryLibrary');
  const titleId = useId();
  const scope = deleteScope(page);
  return <Modal open onClose={onCancel} size="sm" width="min(480px, 92vw)" labelledBy={titleId}>
    <ModalHeader id={titleId} title={t('archived.deleteTitle')} onClose={onCancel} />
    <ModalBody>
      <Dialog.Description render={<div className="grid grid-cols-1 gap-[10px]" />}>
        <p className="m-0 truncate font-body font-semibold text-ink">{page.title}</p>
        <p className="m-0 font-body text-ink-2">{t(DELETE_BODIES[scope])}</p>
        {scope === 'page_keeps_file' && <p className="m-0 break-words font-mono text-[11.5px] text-ink-3">{page.path}</p>}
      </Dialog.Description>
    </ModalBody>
    <ModalFooter>
      <Button variant="subtle" onClick={onCancel}>{t('archived.cancel')}</Button>
      <Button variant="danger-solid" onClick={() => onDelete(page)}>{t('archived.delete')}</Button>
    </ModalFooter>
  </Modal>;
}

/* A check mark for the display menu's picked choice, and an empty slot of
   the same width for the others. */
const PICKED = <Icon of={Check} size={14} />;
const NOT_PICKED = <span aria-hidden="true" className="inline-block w-3.5" />;

/* The icon a row draws before its title. */
function rowIcon(page: PageSummary) {
  return page.kind === 'image' ? LIBRARY_KIND_ICONS.images : BookGlyph;
}

/* What a group's bar shows: a work item's name, its state dot and its link,
   or the project's name and folder with no link. */
type GroupBarLook = Pick<GroupBarProps, 'name' | 'state' | 'icon' | 'link'>;

/* The folder group: the project's own Library folder under its own bar,
   named by the folder, after the project's group. */
interface FolderGroup {
  name: string;
  /* The folder's files of the shown kind in the shown read state, and all of
     that kind. */
  shown: number;
  total: number;
  rows: readonly FolderTreeRow[];
  row: (row: FolderTreeRow, props: RowProps) => ReactElement;
}

/* The folder group's key among the list's folds. A work item's group is
   `item:<id>` and the project's `project`, so it meets neither. */
const FOLDER_GROUP = 'folder';

interface LibraryGroupsProps {
  groups: readonly LibraryPageGroup[];
  folder: FolderGroup | null;
  /* Which groups are folded. The list keeps them, so a folded group's rows
     leave its selection. */
  folds: GroupFolds<string>;
  bar: (group: LibraryPageGroup) => GroupBarLook;
  row: (page: PageSummary, row: RowProps) => ReactElement;
  /* Whether each group draws only its rows in view, as the unfolded groups
     hold more than DRAW_EVERY_ROW_UP_TO rows. */
  windowed: boolean;
  onMouseDownCapture: (event: MouseEvent<HTMLElement>) => void;
  /* The element that scrolls the list, which each group's rows window in. */
  scroller: HTMLElement | null;
  ref?: Ref<LibraryRowsHandle>;
}

/* The list's groups, each under a bar that folds it, and the folder group
   last. Each group's rows are a LibraryRows, so a long list draws each
   group's rows in view only. The folder group draws its folders, pages and
   parts as one LibraryRows, however many folders are open. Revealing a page
   asks the group that draws it; a folded group draws no row, so it reveals
   none. */
function LibraryGroups({ groups: shown, folder, folds, bar, row, windowed, onMouseDownCapture, scroller, ref }: LibraryGroupsProps) {
  const ids = useId();
  const groupRows = useRef(new Map<string, LibraryRowsHandle>());
  useImperativeHandle(ref, () => ({
    reveal: (pageId, then) => [...groupRows.current.values()].some(rows => rows.reveal(pageId, then)),
  }), []);
  const folderFolded = folds.isFolded(FOLDER_GROUP);
  const folderRegion = `${ids}-${FOLDER_GROUP}`;
  return <div role="presentation" className="factory-library__groups flex min-w-0 flex-col" onMouseDownCapture={onMouseDownCapture}>
    {shown.map(group => {
      const folded = folds.isFolded(group.key);
      const region = `${ids}-${group.key}`;
      const look = bar(group);
      return <section key={group.key} aria-label={look.name}>
        <GroupBar {...look} shown={group.pages.length} total={group.total} folded={folded}
          onToggle={() => folds.toggle(group.key)} controls={region} />
        <LibraryRows id={region} hidden={folded} items={folded ? NO_PAGES : group.pages} keyOf={pageKey} pageIdOf={pageKey}
          windowed={windowed} scroller={scroller} renderRow={row} estimateRowPx={estimateRowPx}
          ref={(rows: LibraryRowsHandle | null) => {
            if (rows) groupRows.current.set(group.key, rows);
            else groupRows.current.delete(group.key);
          }} />
      </section>;
    })}
    {folder && <section key={FOLDER_GROUP} aria-label={folder.name} className="factory-library-tree">
      <GroupBar name={folder.name} icon={Folder} shown={folder.shown} total={folder.total} folded={folderFolded}
        onToggle={() => folds.toggle(FOLDER_GROUP)} controls={folderRegion} />
      <LibraryRows id={folderRegion} hidden={folderFolded} items={folderFolded ? NO_TREE_ROWS : folder.rows} keyOf={treeRowKey}
        pageIdOf={treeRowPage} windowed={windowed} scroller={scroller} renderRow={folder.row} estimateRowPx={estimateTreeRowPx}
        ref={(rows: LibraryRowsHandle | null) => {
          if (rows) groupRows.current.set(FOLDER_GROUP, rows);
          else groupRows.current.delete(FOLDER_GROUP);
        }} />
    </section>}
  </div>;
}

export function ProjectLibrary({ projectId, projectName, workItemId, serverOnline, projectSelector, requests, addToLibrary, onOpenPage, onRemoved, onOpenSearch, workspacePage }: ProjectLibraryProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: tReader } = useTranslation('factory');
  const listen = serverOnline && (workspacePage?.active ?? true);
  const prefs = useLibraryPreferences(projectId, listen, requests.preferences);
  /* A route that names a work item sets the work item filter once its preferences load, as a pick in the filter would. */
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
  const imagesPicked = filter === 'images';
  /* The folder group reads the picked pill's kind of file. A page the
     workspace hosts reads its own kind, whichever pill is saved. */
  const readsImages = workspacePage ? workspacePage.detail.kind === 'image' : imagesPicked;
  const pendingOpen = useRef<{ id: string; epoch: number | undefined } | null>(null);
  /* The pages the standalone Library opened, the shown one last. Each holds
     the version its page first showed, which the page's line about a saved
     version counts from, once the page's first read answers. */
  const [history, setHistory] = useState<{
    id: string; openedVersion?: number; unlisted?: PageSummary; epoch?: number; scrollTop?: number; place?: LinkPlace;
  }[]>([]);
  const [linked, setLinked] = useState<{ detail: PageDetail; listRead?: number; fileRead?: number; epoch?: number } | null>(null);
  const list = useRef<HTMLElement>(null);
  /* The element that scrolls the list, as state, so the list draws its rows
     in the same frame as the element mounts. */
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const rows = useRef<LibraryRowsHandle>(null);
  const focusedRow = useFocusFallback(() => focusLibraryHeading(list.current));
  const returnFocusId = useRef<string | null>(null);
  const location = history.at(-1);
  const { pages, listing, trash, waiting, tree, folder, treePages, moving, move, retrySync, retryOf, written, trayChanges, epoch, loading, error, stale, loadedAt, retry, invalidate, watcherStopped, fileRead, listRead } =
    useLibraryPages(projectId, listen, location?.unlisted?.project_id, readsImages ? 'image' : 'source');
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const waitingView = waitingOpen && !trashOpen;
  /* The reminders view lists every waiting page, read or not. */
  const showsUnreadOnly = unreadOnly && !waitingView;
  /* An image is never unread, so "Show: unread only" is off while Images is
     picked. The other pills' counts still follow it. */
  const rowsUnreadOnly = showsUnreadOnly && !imagesPicked;
  const moveFocus = useRef<MoveFocus | null>(null);
  const shownTab = trashOpen ? 'archived' : filter;
  const view = shownTab + (waitingView ? ':reminders' : '');
  const actions = useLibraryActions(requests, projectId, epoch, invalidate, ([pageId]) => {
    moveFocus.current = pageId ? { to: 'row', pageId } : { to: 'heading' };
  }, chooseReminderAgain, listen ? workspacePage?.navigation ?? location?.id ?? view : null);
  const [picker, setPicker] = useState<{
    pages: readonly PageSummary[]; anchor: HTMLElement | null; epoch?: number; source: 'page' | 'selection' | 'retry';
  } | null>(null);
  const listPages = waitingView ? waiting : pages;
  /* All holds only pages with text. The main list omits images already,
     but Reminders returns both kinds together. */
  const allPages = useMemo(() => waitingView ? waiting.filter(page => page.kind !== 'image') : pages, [waitingView, waiting, pages]);
  /* A page Delete removed leaves the list at once, before the list read that drops it. */
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set());
  const archived = useMemo(() => trash.filter(page => !deleted.has(page.page_id)), [trash, deleted]);
  /* The work item filter, which the groups and every pill's count follow,
     Archived's too. */
  const inFilter = useCallback((page: PageSummary) => !itemId || page.work_item_id === itemId, [itemId]);
  /* The read-state pick, which the listed pages follow. Archived pages have no read state. */
  const inReadState = useCallback((page: PageSummary) => !showsUnreadOnly || !page.read_at, [showsUnreadOnly]);
  /* The kind pills count what the filter and the read-state pick let into the
     list. Each list below changes only with its inputs, so a pill switch
     filters the pages once and counts nothing again. */
  const countedPages = useMemo(() => listPages.filter(page => inFilter(page) && inReadState(page)), [listPages, inFilter, inReadState]);
  const pillCounts = useMemo(() => countByGroup(countedPages), [countedPages]);
  const archivedCount = useMemo(() => archived.filter(inFilter).length, [archived, inFilter]);
  const inPill = useMemo(() => trashOpen ? archived : filter === 'all' ? allPages : listPages.filter(page => pageGroup(page.kind) === filter),
    [trashOpen, archived, allPages, listPages, filter]);
  const pageGroups = useMemo(() => groupLibraryPages(inPill, page => inFilter(page) && (trashOpen || inReadState(page)),
    trashOpen ? ARCHIVED_ORDER : waitingView ? REMINDED_ORDER : LISTED_ORDER), [inPill, inFilter, inReadState, trashOpen, waitingView]);
  /* The folder group shows its notes in All and Sources and its images in
     Images, while no work item is picked, since its pages have none, and
     never in Archived or the reminders. Its counts add to those pills before
     any folder opens, and hold while a switch between notes and images reads
     the folder again. */
  const countedFolder = itemId || waitingView ? null : folder;
  const folderNotes = countedFolder ? folderCount(countedFolder, 'source', showsUnreadOnly) : 0;
  const folderImages = countedFolder ? folderCount(countedFolder, 'image', showsUnreadOnly) : 0;
  const folderShown = imagesPicked ? folderImages : folderNotes;
  const folderHolds: Partial<Record<LibraryGroup, number>> = { sources: folderNotes, images: folderImages };
  const folderShows = !trashOpen && folderShown > 0 && (filter === 'all' || filter === 'sources' || imagesPicked);
  /* False while the folder's loaded rows are of the other kind, or none yet. */
  const treeLoaded = tree.levels.has('');
  /* Offline, no read can bring the rows a change of kind waits for, as after
     "Show all pages" from Images, so the bar stands alone with its count. */
  const folderRows = useMemo(() => {
    if (!folderShows) return null;
    if (!treeLoaded && !serverOnline) return NO_TREE_ROWS;
    return folderTreeRows({
      kind: tree.kind, levels: tree.levels, open: tree.open, unreadOnly: rowsUnreadOnly, shows: page => tree.shown.has(page.page_id),
    });
  }, [folderShows, treeLoaded, serverOnline, tree, rowsUnreadOnly]);
  /* Whether the page is in the Library folder and of a kind whose rows the
     folder group doesn't hold now, so a row it lacks says nothing about it. */
  const outsideTree = (page: PageSummary) => isFolderTreePage(page) && (page.kind !== tree.kind || !treeLoaded);
  /* Every page the groups hold, folded or not, which the list counts as shown. */
  const visible = useMemo(() => pageGroups.flatMap(group => group.pages), [pageGroups]);
  /* The folder group's pages in its open folders, in the order it draws them. */
  const folderPages = useMemo(() => (folderRows ?? []).flatMap(row => (row.kind === 'page' ? [row.page] : [])), [folderRows]);
  const listedItemTitles = useMemo(() => workItemTitles([...listPages, ...trash]), [listPages, trash]);
  /* A fold lasts until the pill or the view changes. */
  const folds = useGroupFolds<string>(view);
  /* The rows on screen. A folded group's rows leave the selection, and a
     Shift-click range, Z and the bulk actions never reach them. The folds
     can be a new object on every render, so the list keys on which groups
     are folded, one "1" or "0" per group. */
  const foldMask = pageGroups.map(group => (folds.isFolded(group.key) ? '1' : '0')).join('');
  const folderFolded = folds.isFolded(FOLDER_GROUP);
  /* The folder group's loaded pages in open folders count as on screen, so
     selection, a Shift-click range and the bulk actions reach them; a folder
     row is never one of them. */
  const onScreen = useMemo(() => [
    ...foldMask.includes('1') ? pageGroups.flatMap((group, index) => (foldMask[index] === '1' ? [] : group.pages)) : visible,
    ...folderFolded ? [] : folderPages,
  ], [pageGroups, visible, foldMask, folderFolded, folderPages]);
  /* A long list draws only the rows in view, in every group alike. */
  const windowed = onScreen.length + (folderFolded ? 0 : (folderRows?.length ?? 0) - folderPages.length) > DRAW_EVERY_ROW_UP_TO;
  const onScreenIds = useMemo(() => onScreen.map(page => page.page_id), [onScreen]);
  const selection = usePageSelection(trashOpen ? NO_PAGE_IDS : onScreenIds, epoch);
  const selectedPages = useMemo(() => onScreen.filter(page => selection.selected.has(page.page_id)), [onScreen, selection.selected]);
  /* An image has no read state to mark. */
  const markablePages = selectedPages.filter(page => page.kind !== 'image');
  const filterMenu = useFilterMenu();
  /* The archived page whose Delete dialog is open, the deletes still
     running, and the deletes that failed. */
  const uploadSupported = usePageLinearSupported(listen);
  const [uploadPage, setUploadPage] = useState<PageSummary | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<PageSummary | null>(null);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set());
  const [deleteErrors, setDeleteErrors] = useState<ReadonlyMap<string, DeleteFailure>>(() => new Map());
  /* A Delete's failure line goes once its page leaves Archived: restored,
     as after a Delete refused with `not_archived`, or gone. */
  const archivedIds = new Set(trash.map(page => page.page_id));
  const settledFailures = [...deleteErrors.keys()].filter(id => !archivedIds.has(id));
  if (settledFailures.length) {
    setDeleteErrors(rows => {
      const next = new Map(rows);
      for (const id of settledFailures) next.delete(id);
      return next;
    });
  }
  /* The removed row took away the button focus returned to. */
  useLayoutEffect(() => {
    if (deleted.size && document.activeElement === document.body) focusLibraryHeading(list.current);
  }, [deleted]);
  /* A failed Delete closed its dialog while the row's Delete, where focus
     returns, was off. Focus moves to the heading when it fell to the body. */
  const headingIfLost = useRef(false);
  useLayoutEffect(() => {
    if (!headingIfLost.current) return;
    headingIfLost.current = false;
    if (document.activeElement === document.body) focusLibraryHeading(list.current);
  }, [deleteErrors]);
  const entries = useInboxEntries();
  const standings = useMemo(() => new Map(entries.map(entry => [entry.item.id, entry.standing])), [entries]);
  const openWorkItem = useWorkItemOpener();
  function triggerFor(page: PageSummary) {
    return list.current?.querySelector<HTMLButtonElement>(`[data-page-id="${CSS.escape(page.page_id)}"] [data-page-menu] button`) ?? null;
  }
  function applySelection(action: 'mark_read' | 'trash') {
    actions.run(action, action === 'mark_read' ? markablePages : selectedPages);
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
    if (!serverOnline) return false;
    const checked = await readMissingReminderPages(original, listing, signal);
    if (signal.aborted) return false;
    const targets = currentReminderTargets(original, [...listing, ...checked]);
    if (!targets.length) return false;
    setPicker({
      pages: targets, anchor: triggerFor(targets[0]) ?? list.current, epoch, source: 'retry',
    });
    return true;
  }
  /* A refresh can push a verified folder page out of the loaded part.
     Keep it unless a newer row shows a change or a move to Archived. */
  const pickerPages = picker?.source === 'selection' ? currentReminderTargets(picker.pages, selectedPages)
    : picker?.source === 'retry' ? currentReminderTargets(picker.pages, [...picker.pages.filter(isFolderTreePage), ...listing])
      .filter(page => !archivedIds.has(page.page_id)) : picker?.pages;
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
    /* A page opened from its row takes the version its first read showed,
       never the row's: the row of a file Cowork hadn't read says version 0
       while that read took version 1. */
    setHistory(entries => {
      const shown = entries.at(-1);
      return shown?.id === detail.page_id && shown.openedVersion === undefined
        ? [...entries.slice(0, -1), { ...shown, openedVersion: detail.version }] : entries;
    });
    const open = pendingOpen.current;
    const newVisit = markedVisit.current?.navigation !== navigation || markedVisit.current?.readVisit !== readVisit;
    if ((open?.id === detail.page_id && open.epoch === epoch) || (active && workspaceId === detail.page_id && newVisit)) {
      markedVisit.current = { navigation, readVisit };
      pendingOpen.current = null;
      mark({ pageId: detail.page_id, projectId: detail.project_id, title: detail.title, version: detail.version });
    }
  }, [epoch, mark, active, navigation, readVisit, workspaceId]);
  const selectedId = workspaceId ?? location?.id;
  const listed = pages.find(page => page.page_id === selectedId) ?? waiting.find(page => page.page_id === selectedId)
    ?? treePages.find(page => page.page_id === selectedId);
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
    /* A sync that finds nothing new sends no event, so the page can know a later time than its row. */
    if (selected?.linear_sync) invalidate();
  }
  /* Archives or restores a page. An archive offers Undo, named for its page
     as the row buttons are. A failed move puts the page back and leaves a
     line with Retry. */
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
          title: t('archived.restoreFailed', { title: page.title }), type: 'danger', timeout: 0,
          actionProps: { children: t('retry'), 'aria-label': t('retry') + ' · ' + page.title, onClick: () => {
            toasts.close(failed);
            void restoreClosedPage();
          } },
        });
      }
    }
    const toast = toasts.add({
      title: t('archived.moved'),
      timeout: UNDO_TIMEOUT_MS,
      actionProps: {
        children: t('archived.undo'), 'aria-label': t('archived.undo') + ' · ' + page.title,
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
      onOpenPage({ id: page.page_id, title: page.title, projectId: page.project_id, ...(page.work_item_id && { workItemId: page.work_item_id }),
        ...(page.work_item_title && { workItemTitle: page.work_item_title }) });
      return;
    }
    returnFocusId.current = page.page_id;
    pendingOpen.current = { id: page.page_id, epoch };
    setLinked(null);
    /* A folder page stays open while its folder is folded, or the next read
       leaves it out of the loaded rows: the page keeps its row from here. */
    setHistory([{ id: page.page_id, epoch, ...isFolderTreePage(page) && { unlisted: page } }]);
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
    function showLinkedPage(detail: PageDetail, previousScrollTop: number, place: LinkPlace) {
      if (!location || detail.page_id === location.id) return;
      const inList = [pages, waiting, treePages].some(rows => rows.some(row => row.page_id === detail.page_id));
      // Keep a header for Back when the target is private or belongs to another
      // project. Returning to it fetches its current body.
      const unlisted = inList ? undefined : { ...detail, body_markdown: undefined };
      pendingOpen.current = { id: detail.page_id, epoch };
      if (inList) returnFocusId.current = detail.page_id;
      const priorVisit = history.find(entry => entry.epoch === epoch && entry.id === detail.page_id);
      setHistory([
        ...history.slice(0, -1),
        { ...location, place: undefined, scrollTop: previousScrollTop },
        { id: detail.page_id, openedVersion: priorVisit?.openedVersion ?? detail.version, epoch, unlisted, place },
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
      listedPages={selected.project_id === projectId ? listing : undefined}
      written={written[selected.page_id]} trayChanged={trayChanges[selected.page_id] ?? 0} openedVersion={location?.epoch === epoch ? location?.openedVersion : undefined}
      line={workspacePage?.line ?? location?.place?.line} heading={workspacePage?.heading ?? location?.place?.heading}
      fallbackHeading={workspacePage?.fallbackHeading ?? location?.place?.fallbackHeading} sendId={workspacePage?.sendId ?? location?.place?.sendId}
      navigation={workspacePage?.navigation} onOpenPage={onOpenPage} navigationActive={workspacePage?.focused} visible={workspacePage?.active}
      initialScrollTop={workspacePage?.initialScrollTop ?? (location?.epoch === epoch ? location?.scrollTop : undefined)}
      onScrollPosition={workspacePage?.onScrollPosition} onMissing={workspacePage?.onRemoved}
      refreshRead={refreshRead} folderName={selected.project_id !== projectId || error ? null : folder?.folder_name} onList={workspacePage ? undefined : showList}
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
  /* A page whose file is missing: in the main list, and in the folder
     group's loaded folders. */
  const missing = [...pages, ...treePages].filter(page => page.file_missing);
  const missingIds = new Set(missing.map(page => page.page_id));
  const outcomes = [...files.outcomes.values()].filter(ended =>
    showsFileOutcome(ended.outcome, missingIds.has(ended.page.page_id) || outsideTree(ended.page)));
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
     and a scroll past them for each of thousands of pages. While the Library
     folder is away, its files of the kind the group shows that the list
     hasn't loaded are missing too, so one line counts them all. Images have a
     count of their own. */
  function missingLines(images: boolean) {
    const kept = missing.filter(page => (page.kind === 'image') === images);
    const count = folder?.away && (tree.kind === 'image') === images
      ? kept.filter(page => !isFolderTreePage(page)).length + folderCount(folder, tree.kind, false) : kept.length;
    if (count > MISSING_LINES_UP_TO || (folder?.away && count > 0)) {
      return [<MissingFilesLine key={images ? 'images' : 'pages'} count={count} images={images} />];
    }
    return kept.map(page => <MissingFileLine key={page.page_id}
      title={page.title} named
      restore={page.head_version > 0
        ? { onClick: () => restoreListedFile(page), disabled: !serverOnline || files.busy.has(page.page_id) } : undefined}
      onRemove={isDeletable(page.kind) ? () => movePageFromList(page, 'trashed') : undefined}
      removeDisabled={!serverOnline || moving.has(page.page_id)} />);
  }
  const missingFiles = [...missingLines(false), ...missingLines(true)];
  /* Every work item a page names, archived pages too (listedItemTitles), so a
     work item keeps one name on its bar, in the filter and in its chip, in
     every pill. */
  let itemTitles = listedItemTitles;
  /* The saved pick is always an option, so its chip names it by its short ID
     while no loaded page gives it a title, never by its full ID. */
  if (itemId && !itemTitles.has(itemId)) {
    const picked = listing.find(page => page.work_item_id === itemId);
    itemTitles = new Map(itemTitles).set(itemId, picked?.work_item_title ?? null);
  }
  const items = workItemOptionLabels(itemTitles);
  const itemName = (id: string) => items.get(id) || shortWorkItemId(id);
  /* The filter's options: the work items in the shown pill, each with the
     count of its pages there that the read-state pick lets in, and the saved
     pick. */
  const itemCounts = new Map<string, number>();
  for (const page of inPill) {
    if (!page.work_item_id) continue;
    const counted = trashOpen || inReadState(page) ? 1 : 0;
    itemCounts.set(page.work_item_id, (itemCounts.get(page.work_item_id) ?? 0) + counted);
  }
  if (itemId && !itemCounts.has(itemId)) itemCounts.set(itemId, 0);
  const disableFilters = !serverOnline || !prefs.ready;
  /* While picks can't save, only the saved kind pill opens: it is the one
     shown, or the one Archived goes back to, which saves nothing. */
  const kindPillDisabled = (value: LibraryGroup | 'all') => disableFilters && value !== filter;
  function pickWorkItem(value: string | null) {
    if (disableFilters) return;
    selection.clear();
    prefs.change({ work_item_id: value });
  }
  /* The one filter holds one work item: a check replaces the saved pick, and
     a check of the picked one clears it. */
  const filters: FilterSet = {
    properties: [{
      id: 'workItem', label: t('workItem'), icon: ListTodo, kind: 'values', selected: itemId ? [itemId] : [],
      options: Array.from(itemCounts, ([value, count]) => ({ value, label: itemName(value), count })),
    }],
    onToggleValue: (_property, value) => pickWorkItem(value === itemId ? null : value),
    onSetFlag: () => {},
    onRemove: () => pickWorkItem(null),
    onClear: () => pickWorkItem(null),
  };
  const tab = trashOpen ? t('archived.tab') : t('kinds.' + filter);
  let noMatch = t('noTabMatch', { tab });
  if (!trashOpen && rowsUnreadOnly && listPages.every(page => page.read_at) && !folder?.unread) noMatch = t('noUnread');
  else if (itemId) noMatch = t(!trashOpen && rowsUnreadOnly ? 'noUnreadWorkItemMatch' : 'noWorkItemMatch', { tab, item: itemName(itemId) });
  else if (!trashOpen && rowsUnreadOnly) noMatch = t('noUnreadInTab', { tab });
  else if (waitingView && imagesPicked) noMatch = t('images.noReminders');
  function showAllPages() {
    selection.clear();
    setWaitingOpen(false);
    if (serverOnline) prefs.change(defaultPreferences);
    else setShowCachedPages(true);
  }
  function showTab(value: string) {
    // From Archived, the saved pill opens even while picks can't save, since going back saves nothing.
    if (value !== 'archived' && value !== filter && disableFilters) return;
    selection.clear();
    setTrashOpen(value === 'archived');
    if (value !== 'archived' && value !== filter) prefs.change({ kind_tab: value as LibraryGroup | 'all' });
  }
  const readState = waitingOpen ? 'reminders' : unreadOnly && !imagesPicked ? 'only' : 'first';
  function pickReadState(value: 'first' | 'only' | 'reminders') {
    selection.clear();
    setWaitingOpen(value === 'reminders');
    // Under Images the saved pick stays as it is for the other pills.
    if (value !== 'reminders' && !imagesPicked && (value === 'only') !== unreadOnly) prefs.change({ unread_only: value === 'only' });
  }
  const readStates = [
    { value: 'first', label: t('unreadFirst'), disabled: disableFilters && unreadOnly && !imagesPicked },
    { value: 'only', label: t('unreadOnly'), disabled: imagesPicked || (disableFilters && !unreadOnly) },
    { value: 'reminders', label: t('reminders.action'), disabled: false },
  ] as const;
  const displayItems: MenuItem[] = readStates.flatMap(choice => [
    ...choice.value === 'reminders' ? [{ id: 'reminders-separator', separator: true }] : [],
    {
      id: choice.value, label: choice.label, disabled: choice.disabled,
      icon: readState === choice.value ? PICKED : NOT_PICKED,
      aria: { role: 'menuitemradio', 'aria-checked': readState === choice.value },
      onClick: () => pickReadState(choice.value),
    },
  ]);
  const readStateLabel = readStates.find(choice => choice.value === readState)!.label;
  /* Archived pages have no read state, so the display choices are off there. */
  const displayDisabled = trashOpen || (disableFilters && epoch === undefined);
  const displayButton = <Menu ariaLabel={t('display')} items={displayItems} align="end" trigger={
    <Button icon variant="subtle" size="sm" toggle aria-label={t('displayLabel', { value: readStateLabel })}
      data-active={!trashOpen && readState !== 'first' ? '' : undefined} disabled={displayDisabled}>
      <Icon of={SlidersGlyph} size={16} className="factory-pills-row__icon" />
    </Button>} />;

  function dropDeleteFailure(id: string) {
    setDeleteErrors(rows => {
      const next = new Map(rows);
      next.delete(id);
      return next;
    });
  }
  /* Deletes an archived page for good, once its dialog is confirmed, and
     sends what the dialog said about the page's file. The row leaves the
     list once the sidecar answers, or answers 404 for a page it no longer
     holds; a failure leaves a line, whose Retry sends the same. */
  async function deletePage(page: PageSummary) {
    const signal = requests.signal;
    const id = page.page_id;
    const scope = deleteScope(page);
    setConfirmDelete(null);
    dropDeleteFailure(id);
    setDeleting(rows => new Set(rows).add(id));
    try {
      await deleteArchivedPage(id, { keep_file: scope === 'page_keeps_file' }, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof LibraryHttpError && error.status === 404)) {
        headingIfLost.current = true;
        setDeleteErrors(rows => new Map(rows).set(id, { page, kind: deleteFailureKind(error, scope) }));
        invalidate();
        return;
      }
    } finally {
      setDeleting(rows => { const next = new Set(rows); next.delete(id); return next; });
    }
    setDeleted(rows => new Set(rows).add(id));
    invalidate();
  }
  const deleteLines = [...deleteErrors.values()].map(failure => <DeleteFailureLine key={failure.page.page_id}
    failure={failure} canRetry={serverOnline && !deleting.has(failure.page.page_id)} onRetry={page => void deletePage(page)}
    onDismiss={page => { focusLibraryHeading(list.current); dropDeleteFailure(page.page_id); }} />);

  /* A work item's bar carries its state dot from the Inbox and opens its
     page; the project's bar carries a folder and opens nothing. */
  function groupBar(group: LibraryPageGroup): GroupBarLook {
    const id = group.workItemId;
    if (id === null) return { name: group.pages[0].project_name || projectName, icon: Folder };
    const name = itemName(id);
    const standing = standings.get(id);
    return {
      name, state: standing && standingDot(standing),
      link: openWorkItem ? { onOpen: () => openWorkItem(id, itemTitles.get(id) ?? null), label: t('groups.openWorkItem', { title: name }) } : undefined,
    };
  }

  /* A row's gray second line shows an answer's question or, if it has
     none, the path of the person's file. estimateRowPx gives the same rows
     their taller estimate. */
  function secondLine(page: PageSummary): string | null {
    return page.asked ? t('asked', { request: page.asked }) : folderPath(page);
  }

  /* A folder's name and count, as its button is named. */
  function folderLabel(name: string, count: number): string {
    if (imagesPicked) return t('folders.imagesLabel', { name, count });
    return t(rowsUnreadOnly ? 'folders.unreadLabel' : 'folders.label', { name, count });
  }

  /* A row of the folder group: a folder that opens and folds in place, a
     page as the other groups draw it, indented under its folder, or a row
     that loads. */
  function treeRow(row: FolderTreeRow, props: RowProps): ReactElement {
    const depth = { '--library-depth': row.depth } as CSSProperties;
    if (row.kind === 'page') return listedRow(row.page, props, row.depth);
    if (row.kind === 'more') return <MoreRow key={row.key} {...props} row={row} loadMore={tree.loadMore}
      label={t(imagesPicked ? 'folders.loadingMoreImages' : 'folders.loadingMore')} />;
    if (row.kind === 'opening') {
      return <div key={row.key} role="listitem" {...props} aria-busy="true" className="factory-library-tree__more" style={depth}>{t('loading')}</div>;
    }
    const { node, open } = row;
    const count = folderCount(node, tree.kind, rowsUnreadOnly);
    return <DenseRow key={row.key} role="listitem" {...props} className="factory-library-row factory-library-tree__folder" style={depth}
      data-open={open || undefined}
      lead={<>
        <span className="factory-library-row__select" />
        <span className="factory-library-row__unread" />
        <Icon of={ChevronRight} size={14} className="factory-library-tree__caret" />
      </>}
      name={<button type="button" className="factory-library-tree__name" data-item-activator="" aria-expanded={open}
        aria-label={folderLabel(node.name, count)}
        onClick={() => (open ? tree.closeFolder(node.path) : tree.openFolder(node.path))}>
        <Icon of={Folder} size={14} className="factory-library-tree__icon" />
        <span className="factory-library-tree__label">{node.name}</span>
      </button>}
      time={<span className="factory-library-tree__count" aria-hidden="true">{countLabel(count)}</span>}
      trailing={NO_ROW_MENU} />;
  }

  function listedRow(page: PageSummary, row: RowProps, depth?: number) {
    const group = pageGroup(page.kind)!;
    /* An image is never unread, though a reminder that falls due clears its
       `read_at` as any page's, and it holds no text to upload. */
    const image = page.kind === 'image';
    const unread = !image && !page.read_at;
    const deletable = isDeletable(page.kind);
    const updates = updatePageItems(page, t);
    const writeDisabled = !serverOnline || moving.has(page.page_id) || actions.busy;
    const selected = selection.selected.has(page.page_id);
    // In E-Actions' order: Remind, the updates, Mark unread, Copy address, then Archive.
    const rowActions: MenuItem[] = [
      { id: 'remind', label: t('reminders.action'), hint: 'Z', disabled: writeDisabled,
        onClick: () => remind([page], triggerFor(page)) },
      ...updates,
      ...page.read_at && !image ? [{ id: 'mark-unread', label: t('markUnread'),
        disabled: !serverOnline || busy.has(page.page_id), onClick: () => markUnread(page) }] : [],
      { id: 'copy-address', label: tReader('reader.copyAddress'), onClick: () => void copyAddress(page) },
      ...uploadSupported && !image && !page.is_findings_document ? [{ id: 'upload-linear', label: t('linearUpload.action'), disabled: writeDisabled,
        onClick: () => setUploadPage(page) }] : [],
      ...deletable ? [{ id: 'archive-separator', separator: true }, {
        id: 'archive', label: t('archived.move'), danger: true, disabled: writeDisabled,
        onClick: () => movePageFromList(page, 'trashed'),
      }] : [],
    ];
    const retry = retryOf(page.page_id);
    const sync = page.linear_sync && linearSyncStatus({
      kind: page.is_findings_document ? 'findings' : 'page', sync: page.linear_sync, ...retry, blocked: stale,
    });
    /* A page in the folder group names no path: its folders above say where it is. */
    const inTree = depth !== undefined;
    const second = inTree ? (page.asked ? t('asked', { request: page.asked }) : null) : secondLine(page);
    return <DenseRow key={page.page_id} role="listitem" {...row} tabIndex={-1}
      style={inTree ? { '--library-depth': depth } as CSSProperties : undefined}
      className={cn('factory-library-row', second && 'factory-library-row--two', waitingView && 'factory-library-row--reminder',
        inTree && 'factory-library-tree__page')}
      data-unread={unread || undefined} data-selected={selected || undefined}
      onClickCapture={event => selection.click(event, page.page_id)}
      lead={<>
        <span className="factory-library-row__select">
          <Checkbox size="sm" checked={selected} onCheckedChange={() => selection.toggle(page.page_id)}
            aria-label={t('bulk.select', { title: page.title })} />
        </span>
        <span className="factory-library-row__unread">
          {unread && <span role="img" aria-label={t('unread')} className="factory-library-row__dot" />}
        </span>
        <Icon of={rowIcon(page)} size={14} className="factory-library-row__book" />
      </>}
      name={<span className="factory-library-row__text">
        <ItemActivator onActivate={() => openPage(page)} className="factory-library-row__title">{page.title}</ItemActivator>
        {second && <span className="factory-library-row__second">{second}</span>}
      </span>}
      context={(waitingView || sync) && <span className="factory-library-row__actions">
        {waitingView && <Button size="xs" variant="subtle" disabled={!serverOnline || actions.busy}
          aria-label={t('reminders.now') + ' · ' + page.title}
          onClick={() => { moveFocus.current = { to: 'heading' }; actions.run('remind_now', [page]); }}>{t('reminders.now')}</Button>}
        {/* A badge with nothing to do opens the page, as the row under it does. While this row's retry runs, it
            ignores a click, or the second press of a double click would open the page. */}
        {sync && <LinearSyncChip place="row" title={page.title} status={sync}
          onAct={click => (click === 'review' ? setUploadPage(page) : void retrySync(page))}
          onOpen={retry.busy ? undefined : () => openPage(page)} />}
      </span>}
      chips={[<LibraryKindChip key="kind" group={group} />]}
      time={waitingView && page.remind_later
        ? <time dateTime={page.remind_later.until}>{t('reminders.until', { time: new Date(page.remind_later.until)
            .toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }) })}</time>
        : <time dateTime={page.updated_at} title={dateTitle(page.updated_at, currentLocale())}>{dayLabel(page.updated_at, Date.now(), currentLocale())}</time>}
      trailing={<span data-page-menu="" className="factory-library-row__menu">
        <RowActions label={t('pageActions') + ' · ' + page.title} items={rowActions} />
      </span>} />;
  }

  /* An archived row doesn't open its page, since the sidecar answers 404 for
     an archived page. It offers Restore and Delete before its kind. A page
     the window shows archived before a list read does carries no word on its
     file yet (`delete_keeps_file`), so its Delete waits for that read. */
  function archivedRow(page: PageSummary, row: RowProps) {
    const group = pageGroup(page.kind)!;
    const busyRow = !serverOnline || moving.has(page.page_id) || deleting.has(page.page_id);
    const readArchived = page.trashed_at !== null;
    const archivedAt = page.trashed_at ?? new Date().toISOString();
    const second = secondLine(page);
    return <DenseRow key={page.page_id} role="listitem" {...row}
      className={cn('factory-library-row', second && 'factory-library-row--two')}
      lead={<>
        <span className="factory-library-row__unread" />
        <Icon of={rowIcon(page)} size={14} className="factory-library-row__book" />
      </>}
      name={<span className="factory-library-row__text">
        <span className="factory-library-row__title">{page.title}</span>
        {second && <span className="factory-library-row__second">{second}</span>}
      </span>}
      context={<span className="factory-library-row__actions">
        <Button size="xs" disabled={busyRow} aria-label={t('archived.restore') + ' · ' + page.title}
          onClick={() => movePageFromList(page, 'listed')}>{t('archived.restore')}</Button>
        <Button size="xs" variant="danger" disabled={busyRow || !readArchived} aria-label={t('archived.delete') + ' · ' + page.title}
          onClick={() => setConfirmDelete(page)}>{t('archived.delete')}</Button>
      </span>}
      chips={[<LibraryKindChip key="kind" group={group} />]}
      time={<time dateTime={archivedAt} title={dateTitle(archivedAt, currentLocale())}>{dayLabel(archivedAt, Date.now(), currentLocale())}</time>}
      trailing={NO_ROW_MENU} />;
  }

  /* Whether a page the shown pill would list waits for a reminder: an image
     in Images, and any other page in the other pills. */
  const someWait = waiting.some(page => (page.kind === 'image') === imagesPicked);
  const emptyState = trashOpen ? { title: t('archived.emptyTitle'), description: t('archived.emptyDescription'), icon: <Icon of={Archive} size={20} /> }
    : waitingView ? { title: t('reminders.empty'), icon: Ico.doc(20) }
    : someWait ? { title: t(imagesPicked ? 'images.allWaiting' : 'reminders.allWaiting'), icon: Ico.doc(20),
      action: { label: t('reminders.view'), onClick: () => setWaitingOpen(true) } }
    : imagesPicked ? { title: t('images.emptyTitle'), description: t('images.emptyDescription'), icon: <Icon of={LIBRARY_KIND_ICONS.images} size={20} /> }
    : { title: t('emptyTitle'), description: t('emptyDescription'), icon: Ico.doc(20) };
  /* What the view holds before its filters: the folder's images in Images,
     and every page with text in the other pills. */
  let held = listPages.length + (folder?.total ?? 0);
  if (trashOpen) held = archived.length;
  else if (waitingView) held = imagesPicked ? waiting.length : allPages.length;
  else if (imagesPicked) held = folder?.images ?? 0;
  const notices = <>
    {watcherStopped && <WatcherStoppedNotice stopped={watcherStopped} />}
    {markErrors}
    {actionError}
    {moveLines}
    {deleteLines}
    {fileLines}
    {prefs.error && <LoadError message={t('preferencesError')} retry={serverOnline ? prefs.retry : undefined} />}
    {stale && loadedAt !== null && <StaleBar>{t('staleAsOf', {
      time: new Date(loadedAt).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' }) })}</StaleBar>}
    {/* As the canvas draws it: under the pills, right above the list it names a page of. */}
    {!trashOpen && !waitingView && missingFiles}
  </>;
  // The page's shortcuts bubble here from the rows and controls; the section has no name, so it adds no landmark.
  return <section ref={list} role="presentation" className="factory-library relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
    data-selecting={selectedPages.length > 0 || undefined}
    onFocusCapture={event => {
      focusedRow.current = event.target.closest('[data-page-id]');
    }}
    onKeyDown={event => {
      if (picker || event.metaKey || event.ctrlKey || event.altKey || !acceptsFactoryShortcut(event.nativeEvent)) return;
      if (event.key === '/' && onOpenSearch) {
        event.preventDefault();
        onOpenSearch();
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
        const targets = selectedPages.length ? selectedPages : onScreen.filter(page => page.page_id === id);
        if (!targets.length || trashOpen) return;
        event.preventDefault();
        event.stopPropagation();
        remind(targets, event.target, selectedPages.length ? 'selection' : 'page');
      }
    }}>
    {pickerMenu}
    {uploadPage && <UploadLinearDialog key={uploadPage.page_id} page={uploadPage} onClose={() => setUploadPage(null)}
      onLinked={() => { setUploadPage(null); openPage(uploadPage); }} />}
    {confirmDelete && <DeleteConfirm page={confirmDelete} onCancel={() => setConfirmDelete(null)} onDelete={page => void deletePage(page)} />}
    <h1 className="sr-only">{t('title')}</h1>
    <Tabs value={shownTab} onValueChange={value => showTab(String(value))} className="flex min-h-0 flex-1 flex-col">
      <PillsRow label={t('title')} actions={<>
        <FilterMenu menu={filterMenu} disabled={disableFilters} {...filters} />
        {displayButton}
        <span className="factory-library__divider" aria-hidden="true" />
        {projectSelector}
        {addToLibrary}
      </>}>
        <ViewPill value="all" count={countLabel(countedPages.length - pillCounts.images + folderNotes)} disabled={kindPillDisabled('all')}>{t('kinds.all')}</ViewPill>
        {groups.map(group => <ViewPill key={group} value={group} disabled={kindPillDisabled(group)}
          count={countLabel(pillCounts[group] + (folderHolds[group] ?? 0))}>{t('kinds.' + group)}</ViewPill>)}
        <ViewPill value="archived" count={countLabel(archivedCount)}>{t('archived.tab')}</ViewPill>
      </PillsRow>
      {itemId && <FilterBar menu={filterMenu} disabled={disableFilters} {...filters} />}
      <TabPanel bare ref={setScroller} value={shownTab} className={'min-h-0 flex-1 overflow-y-auto ' + (selectedPages.length ? 'pb-24' : 'pb-9')}>
        <div className="factory-library__notices">{notices}</div>
        {/* ST-Lists fades the rows under the stale bar until Cowork reconnects. */}
        <div className={stale ? 'opacity-[.55]' : undefined}>
          {error ? <div className="px-[22px]"><LoadError retry={serverOnline ? retry : undefined} /></div> : <CollectionState
            loading={loading || Boolean(!trashOpen && projectId && serverOnline && !prefs.ready && !prefs.error)} skeleton="group"
            total={held} shown={visible.length + (folderRows ? folderShown : 0)} empty={emptyState}
            noMatchTitle={noMatch} onClear={showAllPages} clearLabel={t('showAll')}>
            <LibraryGroups ref={rows} groups={pageGroups} folds={folds} bar={groupBar} scroller={scroller} windowed={windowed}
              folder={folderRows && folder ? {
                name: folder.folder_name || projectName, shown: folderShown, total: folderCount(folder, tree.kind, false),
                rows: folderRows, row: treeRow,
              } : null}
              row={trashOpen ? archivedRow : listedRow} onMouseDownCapture={selection.rememberAnchor} />
          </CollectionState>}
        </div>
      </TabPanel>
    </Tabs>
    {selectedPages.length > 0 && <div role="toolbar" aria-label={t('bulk.selected', { count: selectedPages.length })}
      className="absolute bottom-[26px] left-1/2 flex w-max max-w-full -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-solid border-line bg-surface py-2 pl-3.5 pr-2 shadow-sh-popup">
      <span aria-live="polite" className="mr-1.5 text-[13px] text-ink">{t('bulk.selected', { count: selectedPages.length })}</span>
      {markablePages.length > 0 && <Button size="sm" disabled={!serverOnline || actions.busy}
        onClick={() => applySelection('mark_read')}>{t('bulk.markRead')}</Button>}
      <Button size="sm" disabled={!serverOnline || actions.busy}
        onClick={event => remind(selectedPages, event.currentTarget, 'selection')}>{t('reminders.action')}</Button>
      <Button size="sm" variant="danger" disabled={!serverOnline || actions.busy} onClick={() => applySelection('trash')}>{t('archived.move')}</Button>
    </div>}
  </section>;
}
