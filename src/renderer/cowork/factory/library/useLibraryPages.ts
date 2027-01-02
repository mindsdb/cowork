import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { BASE } from '../../api';
import { LIBRARY_FOLDER_LEVEL_MAX, LIBRARY_FOLDER_LEVEL_PART, REPORT_WRITTEN_KIND } from '../../../../shared/factory-contract';
import { parseReportWritten } from '../asks/types';
import { folderCount } from './libraryFolderTree';
import { retryFindingsSync } from '../workItems';
import { ACTION_FAILURE_MS, pageLinearApi, uploadProblem, type UploadProblem } from './linearUpload';
import { useDraftPruning } from './useDraftPruning';
import {
  LibraryHttpError,
  isFolderTreePage,
  listPagesWithTrash,
  moveToTrash,
  readCursor,
  readFolderLevel,
  restoreFromTrash,
  type FactoryCursor,
  type FolderLevel,
  type ListedFileKind,
  type PageList,
  type PageSummary,
  type WrittenVersion,
} from './pages';
import { findingsProblem } from './useFindingsSync';

type Connection = 'connecting' | 'live' | 'disconnected' | 'unavailable';

/* Where a page sits: in its kind's pill, or in Archived. */
export type Placement = 'listed' | 'trashed';

/* An archive or a restore that the list shows before the sidecar's list
   does. `after` is null while the request runs. Once it ends, the move holds
   until a list read that started after it lands: the read numbered `after`
   or later. */
interface HeldMove {
  to: Placement;
  after: number | null;
}

/* A Linear sync that a page's row retried. Like a move, an answered retry
   holds until the list read numbered `after` or later lands. A retry that
   failed holds its reason until `until`. */
type HeldRetry =
  | { state: 'running' }
  | { state: 'answered'; after: number }
  | { state: 'failed'; problem: UploadProblem; until: number };

/* What a row's retry adds to the sync state that the list read gave. */
interface RowRetry {
  busy: boolean;
  failure: UploadProblem | null;
}

/* One level of the project's own Library folder as the list holds it: the
   kind of file its reads asked for, the newest read's counts and folders,
   every file of that kind loaded so far in the level's order, and the part
   that follows them. `read` numbers the list read the level's first part
   came with, so a later part joins it only while no newer read has replaced
   it. */
export interface LoadedLevel {
  kind: ListedFileKind;
  level: FolderLevel;
  pages: readonly PageSummary[];
  next: string | null;
  read: number;
}

/* The list as its last read gave it: the main list, and each loaded level of
   the project's own Library folder by its path, '' for the folder's root. */
interface Listing extends PageList {
  epoch: number;
  read: number;
  fileRead: number;
  loadedAt: number;
  levels: ReadonlyMap<string, LoadedLevel>;
}

const NO_LEVELS: ReadonlyMap<string, LoadedLevel> = new Map();

/* What a level's read says whichever kind it asked for: the notes and the
   images at any depth below, the folder's name, and whether it is there. */
export type FolderCounts = Pick<FolderLevel, 'folder_name' | 'total' | 'unread' | 'images' | 'away'>;

/* The folders of the project's own Library folder the list has open, for each
   kind of file it shows: a folder of notes and a folder of images fold on
   their own. */
type OpenFolders = Readonly<Record<ListedFileKind, ReadonlySet<string>>>;
const ALL_FOLDED: OpenFolders = { source: new Set(), image: new Set() };

/* How many of a level's own files a refresh reads again: every row the list
   has loaded of the kind it reads, at least a part and at most
   LIBRARY_FOLDER_LEVEL_MAX, in one read with no cursor, so a row that moved
   since never leaves a gap. */
function refreshLimit(loaded: LoadedLevel | undefined, kind: ListedFileKind): number {
  const rows = loaded?.kind === kind ? loaded.pages.length : 0;
  return Math.min(LIBRARY_FOLDER_LEVEL_MAX, Math.max(LIBRARY_FOLDER_LEVEL_PART, rows));
}

/* Whether `now` still holds the rows a next part read after `loaded` follows. */
function sameLevel(now: LoadedLevel, loaded: LoadedLevel): boolean {
  return now.kind === loaded.kind && now.read === loaded.read && now.next === loaded.next;
}

/* Whether `dir` is `folder` or lies inside it. */
function within(dir: string, folder: string): boolean {
  return dir === folder || dir.startsWith(folder + '/');
}

/* The page a `tray_send.changed` frame's data names, or null. */
function trayPage(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { page_id: pageId } = data as Record<string, unknown>;
  return typeof pageId === 'string' ? pageId : null;
}

/** The caller keys this component by store and project. A transient disconnect
 * retains its rows and cursor; changing the store discards both immediately.
 * `kind` picks the files the folder group reads: its notes, or its images. A
 * change of kind reads the list again, and until that read lands the folder
 * group has no level to show. */
export function useLibraryPages(
  projectId: string | null, online: boolean, linkedProjectId?: string, kind: ListedFileKind = 'source',
) {
  const [listing, setListing] = useState<Listing | null>(null);
  /* The last list, for the reads that size a refresh or follow a part. */
  const lastListing = useRef<Listing | null>(null);
  useLayoutEffect(() => { lastListing.current = listing; }, [listing]);
  /* The kind the folder group shows, for the reads: an answer of another
     kind comes too late. */
  const kindNow = useRef(kind);
  /* Every folder starts folded. A refresh reads each open one of its kind
     again. */
  const [open, setOpen] = useState(ALL_FOLDED);
  const openNow = useRef(open);
  /* Reads an opened folder's first part, and a level's next part, while the
     list's stream is connected. */
  const readOpened = useRef<((dir: string) => void) | null>(null);
  const readNext = useRef<((dir: string) => Promise<void>) | null>(null);
  // The number of list reads started, which numbers each read.
  const reads = useRef(0);
  const [moves, setMoves] = useState<ReadonlyMap<string, HeldMove>>(() => new Map());
  /* The retries by page, kept here because a row leaves the document as the
     list scrolls, while a retry can take minutes. */
  const [retries, setRetries] = useState<ReadonlyMap<string, HeldRetry>>(() => new Map());
  /* The pages whose retry waits for its answer, so a second click sends none. */
  const retrying = useRef(new Set<string>());
  const [connection, setConnection] = useState<Connection>('connecting');
  // The newest version saved to each page since this list opened.
  const [written, setWritten] = useState<Record<string, WrittenVersion>>({});
  // How many tray sends from each page changed since this list opened, so a
  // page's tray reads its notes and sends again.
  const [trayChanges, setTrayChanges] = useState<Record<string, number>>({});
  const [generation, retry] = useReducer(n => n + 1, 0);
  const refreshCurrent = useRef<(() => void) | null>(null);
  const invalidate = useCallback(() => refreshCurrent.current?.(), []);
  useLayoutEffect(() => {
    if (kindNow.current === kind) return;
    kindNow.current = kind;
    invalidate();
  }, [kind, invalidate]);
  const linkedProject = useRef(linkedProjectId);
  useLayoutEffect(() => { linkedProject.current = linkedProjectId; }, [linkedProjectId]);
  const cursor = useRef<FactoryCursor | null>(null);

  /* Folds the shown kind's folders, and every folder inside them, and forgets
     their rows. */
  const closeFolders = useCallback((dirs: readonly string[]) => {
    const shown = kindNow.current;
    const closes = (dir: string) => dirs.some(folder => within(dir, folder));
    const opened = [...openNow.current[shown]];
    if (!opened.some(closes)) return;
    openNow.current = { ...openNow.current, [shown]: new Set(opened.filter(dir => !closes(dir))) };
    const folded = openNow.current;
    startTransition(() => {
      setOpen(folded);
      setListing(previous => previous && {
        ...previous, levels: new Map([...previous.levels].filter(([dir, level]) => dir === '' || level.kind !== shown || !closes(dir))),
      });
    });
  }, []);
  const openFolder = useCallback((dir: string) => {
    const shown = kindNow.current;
    if (openNow.current[shown].has(dir)) return;
    openNow.current = { ...openNow.current, [shown]: new Set(openNow.current[shown]).add(dir) };
    const opened = openNow.current;
    startTransition(() => setOpen(opened));
    readOpened.current?.(dir);
  }, []);
  const closeFolder = useCallback((dir: string) => closeFolders([dir]), [closeFolders]);
  const loadMore = useCallback((dir: string) => readNext.current?.(dir) ?? Promise.resolve(), []);

  useEffect(() => {
    if (!projectId || !online) return;
    const id = projectId;
    const controller = new AbortController();
    const { signal } = controller;
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let dirty = false;
    let filesChanged = false;
    let fileRead = 0;

    function disconnect(error?: unknown) {
      if (signal.aborted) return;
      controller.abort();
      source?.close();
      if (error instanceof LibraryHttpError && error.status >= 400 && error.status < 500
        && error.status !== 408 && error.status !== 429) {
        setListing(null);
        setConnection('unavailable');
        return;
      }
      setConnection('disconnected');
      timer = setTimeout(retry, 1000);
    }

    // An event during a read requires another read even if the in-flight
    // response returns later. Sequential reads prevent an older list winning.
    async function refresh(epoch: number, recheckFiles = false) {
      if (signal.aborted) return;
      filesChanged ||= recheckFiles;
      if (reading) { dirty = true; return; }
      reading = true;
      try {
        do {
          dirty = false;
          const read = ++reads.current;
          /* A watcher notification can change the open file's state without producing
             a version. Ordinary list reads, such as marking a page read, do not. */
          if (filesChanged) fileRead = read;
          filesChanged = false;
          /* The main list, the folder's root and each open folder, read
             together and shown together under one read number. */
          const readKind = kindNow.current;
          const dirs = ['', ...openNow.current[readKind]];
          const loaded = lastListing.current?.levels;
          const [pageList, ...levels] = await Promise.all([
            listPagesWithTrash(id, signal),
            ...dirs.map(dir => readFolderLevel(id, dir, readKind, { limit: refreshLimit(loaded?.get(dir), readKind) }, signal)),
          ]);
          if (signal.aborted) return;
          /* The folder group changed its kind while this read ran: read the
             kind it shows now. */
          if (readKind !== kindNow.current) { dirty = true; continue; }
          const fresh = new Map(dirs.map((dir, index): [string, LoadedLevel] => {
            const level = levels[index];
            return [dir, { kind: readKind, level, pages: level.pages, next: level.next, read }];
          }));
          /* A folder that holds no page of the kind any more, as after its
             files moved away, folds. */
          const emptied = dirs.filter(dir => dir && folderCount(fresh.get(dir)!.level, readKind, false) === 0);
          if (emptied.length) closeFolders(emptied);
          setListing(previous => {
            const kept = new Map<string, LoadedLevel>();
            const opens = openNow.current[readKind];
            for (const [dir, level] of fresh) if (dir === '' || opens.has(dir)) kept.set(dir, level);
            /* A folder opened while this read ran keeps the part its own read brought. */
            for (const dir of opens) {
              const opened = previous?.levels.get(dir);
              if (!kept.has(dir) && opened?.kind === readKind) kept.set(dir, opened);
            }
            return { ...pageList, epoch, read, fileRead, loadedAt: Date.now(), levels: kept };
          });
        } while (dirty);
      } catch (error) { disconnect(error); }
      finally { reading = false; }
    }

    /* An opened folder's first part, shown as soon as it lands, until the
       next refresh reads the folder with the rest. */
    /* An opened folder's rows arrive as a transition: they fill the view at
       once, and React draws them in slices that leave the window answering,
       while the folder's row already shows it opening. A refresh that lands
       first and reads the folder keeps its own rows. An answer that lands
       after the folder group changed its kind is dropped. */
    readOpened.current = dir => {
      const readKind = kindNow.current;
      void readFolderLevel(id, dir, readKind, { limit: LIBRARY_FOLDER_LEVEL_PART }, signal).then(level => {
        if (signal.aborted || readKind !== kindNow.current || !openNow.current[readKind].has(dir)) return;
        startTransition(() => setListing(previous => !previous || previous.levels.get(dir)?.kind === readKind ? previous : {
          ...previous, levels: new Map(previous.levels).set(dir, {
            kind: readKind, level, pages: level.pages, next: level.next, read: previous.read,
          }),
        }));
      }, disconnect);
    };
    /* A level's next part joins the rows loaded before it, unless a newer
       read replaced them meanwhile: the list's last row then asks again. A
       part that lands after the folder group changed its kind is dropped, and
       `following` keeps the two kinds' reads of one folder apart. */
    const following = new Set<string>();
    readNext.current = async dir => {
      const loaded = lastListing.current?.levels.get(dir);
      const readKind = kindNow.current;
      const reading = readKind + ':' + dir;
      if (!loaded?.next || loaded.kind !== readKind || following.has(reading)) return;
      following.add(reading);
      let overtaken = false;
      try {
        const part = await readFolderLevel(id, dir, readKind, { after: loaded.next }, signal);
        if (signal.aborted || readKind !== kindNow.current) return;
        const now = lastListing.current?.levels.get(dir);
        overtaken = !now || !sameLevel(now, loaded);
        setListing(previous => {
          const current = previous?.levels.get(dir);
          if (!previous || !current || !sameLevel(current, loaded)) return previous;
          const seen = new Set(current.pages.map(page => page.page_id));
          const pages = [...current.pages, ...part.pages.filter(page => !seen.has(page.page_id))];
          return { ...previous, levels: new Map(previous.levels).set(dir, { ...current, level: part, pages, next: part.next }) };
        });
      } catch (error) { disconnect(error); }
      finally { following.delete(reading); }
      /* A refresh that landed meanwhile replaced the rows this part follows,
         and the row that asked for it asked again while this read ran: read
         the part that follows the new rows. */
      if (overtaken && !signal.aborted && (dir === '' || openNow.current[readKind].has(dir))) void readNext.current?.(dir);
    };

    async function connect() {
      try {
        const snapshot = await readCursor(signal);
        if (signal.aborted) return;
        const previous = cursor.current;
        if (!previous || previous.epoch !== snapshot.epoch || previous.as_of_seq > snapshot.as_of_seq) {
          cursor.current = snapshot;
        }
        const after = cursor.current!;
        // Keep cached rows stale until this list succeeds and its stream opens.
        // The cursor precedes the list, so writes during the read are replayed.
        refreshCurrent.current = () => { void refresh(after.epoch); };
        await refresh(after.epoch, true);
        if (signal.aborted) return;
        source = new EventSource(BASE + '/factory/stream?after=' + encodeURIComponent(after.epoch + ':' + after.as_of_seq));
        source.onopen = () => {
          if (signal.aborted) return;
          setConnection('live');
          /* An unsequenced file change between the list read and subscription
             cannot be replayed from the event cursor. */
          void refresh(after.epoch, true);
        };
        source.onerror = () => disconnect();
        source.addEventListener('factory-state-changed', () => void refresh(after.epoch, true));
        source.addEventListener('factory-event', message => {
          if (signal.aborted || !source) return;
          try {
            const frame = JSON.parse((message as MessageEvent<string>).data);
            if (!Number.isSafeInteger(frame.seq) || typeof frame.kind !== 'string') throw new Error('Invalid Factory event');
            if (frame.seq <= after.as_of_seq) return;
            after.as_of_seq = frame.seq;
            if (frame.project_id !== id && (!linkedProject.current || frame.project_id !== linkedProject.current)) return;
            /* The version a save made, which the page it names shows. A
               frame whose fields don't match ReportWritten names none, and
               one stored before events carried versions names no version.
               Either still reads the list again, as its kind says a page
               changed. */
            const saved = parseReportWritten(frame);
            if (saved?.version != null) {
              const { page_id: pageId, version, concurrent_with, concurrent_actor, actor_name } = saved;
              const written: WrittenVersion = { version, concurrent_with, concurrent_actor, actor_name };
              setWritten(rows => (rows[pageId]?.version ?? 0) >= version ? rows : { ...rows, [pageId]: written });
            }
            if (frame.kind === REPORT_WRITTEN_KIND || frame.kind === 'work_item.changed') {
              void refresh(after.epoch);
            }
            if (frame.kind === 'library.watcher_stopped'
              || ['compacted', 'conversation.started', 'session.ended', 'session.started', 'adapter.degraded'].includes(frame.kind)) {
              void refresh(after.epoch, true);
            }
            const trayPageId = frame.kind === 'tray_send.changed' ? trayPage(frame.data) : null;
            if (trayPageId) setTrayChanges(rows => ({ ...rows, [trayPageId]: (rows[trayPageId] ?? 0) + 1 }));
          } catch { cursor.current = null; disconnect(); }
        });
      } catch (error) { disconnect(error); }
    }
    void connect();
    return () => {
      controller.abort();
      source?.close();
      clearTimeout(timer);
      refreshCurrent.current = null;
      readOpened.current = null;
      readNext.current = null;
      setConnection('connecting');
    };
  }, [projectId, online, generation, closeFolders]);


  /* Sends the move and shows the page in its new place at once. A failed
     request puts the page back where it was and rejects. A 404 says the page
     is already where the move puts it, as after a Delete whose answer was
     lost or an Undo of a page already restored, or that it is gone for good.
     The page stays in its new place until the next list read says which. */
  const move = useCallback(async (pageId: string, to: Placement) => {
    const pending: HeldMove = { to, after: null };
    setMoves(rows => new Map(rows).set(pageId, pending));
    function hold(placement: Placement) {
      const after = reads.current + 1;
      setMoves(rows => rows.get(pageId) === pending ? new Map(rows).set(pageId, { to: placement, after }) : rows);
      invalidate();
    }
    try {
      await (to === 'trashed' ? moveToTrash(pageId) : restoreFromTrash(pageId));
    } catch (error) {
      if (!(error instanceof LibraryHttpError && error.status === 404)) {
        hold(to === 'trashed' ? 'listed' : 'trashed');
        throw error;
      }
    }
    hold(to);
  }, [invalidate]);

  /* Asks the sidecar to sync a page with Linear again. A work item's findings
     document syncs through its work item. */
  const retrySync = useCallback(async (page: PageSummary) => {
    const pageId = page.page_id;
    if (retrying.current.has(pageId)) return;
    retrying.current.add(pageId);
    const hold = (held: HeldRetry) => setRetries(rows => new Map(rows).set(pageId, held));
    hold({ state: 'running' });
    const itemId = page.is_findings_document ? page.work_item_id : null;
    try {
      await (itemId ? retryFindingsSync(itemId) : pageLinearApi.retry(pageId));
      hold({ state: 'answered', after: reads.current + 1 });
    } catch (error) {
      hold({ state: 'failed', problem: itemId ? findingsProblem(error) : uploadProblem(error, 'reader'), until: Date.now() + ACTION_FAILURE_MS });
    }
    retrying.current.delete(pageId);
    invalidate();
  }, [invalidate]);
  /* Drops each failure once its time is over. */
  useEffect(() => {
    const ends = [...retries.values()].flatMap(held => (held.state === 'failed' ? [held.until] : []));
    if (!ends.length) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setRetries(rows => new Map([...rows].filter(([, held]) => held.state !== 'failed' || held.until > now)));
    }, Math.min(...ends) - Date.now());
    return () => clearTimeout(timer);
  }, [retries]);
  const retryOf = (pageId: string): RowRetry => {
    const held = retries.get(pageId);
    return {
      busy: held?.state === 'running' || (held?.state === 'answered' && (listing?.read ?? 0) < held.after),
      failure: held?.state === 'failed' ? held.problem : null,
    };
  };

  /* The loaded levels of the kind the folder group shows. */
  const levels = useMemo(() => new Map([...listing?.levels ?? NO_LEVELS].filter(([, level]) => level.kind === kind)), [listing, kind]);
  /* Every file of that kind the list has loaded from the project's own
     Library folder, level by level. */
  const loadedTree = useMemo(() => [...levels.values()].flatMap(level => level.pages), [levels]);
  const placed = useMemo(() => {
    const listed: PageSummary[] = [];
    const trash: PageSummary[] = [];
    const waiting: PageSummary[] = [];
    const tree: PageSummary[] = [];
    const held = new Map([...moves].filter(([, move]) => move.after === null || !listing || listing.read < move.after));
    const placement = (page: PageSummary): Placement => held.get(page.page_id)?.to ?? (page.trashed_at ? 'trashed' : 'listed');
    for (const page of listing?.pages ?? []) {
      if (placement(page) === 'trashed') trash.push(page);
      else if (page.remind_later) waiting.push(page);
      /* A folder page that a restore puts back shows in its folder once the
         next read brings it there. */
      else if (!isFolderTreePage({ ...page, trashed_at: null })) listed.push(page.trashed_at ? { ...page, trashed_at: null } : page);
    }
    /* A folder page shows in Archived as soon as its archive starts. */
    for (const page of loadedTree) (placement(page) === 'trashed' ? trash : tree).push(page);
    const moving: ReadonlySet<string> = new Set([...held].flatMap(([pageId, move]) => move.after === null ? [pageId] : []));
    return { listed, trash, waiting, tree, moving, held };
  }, [listing, loadedTree, moves]);
  const read = useMemo(() => [...(listing?.pages ?? []).filter(page => !page.trashed_at), ...loadedTree], [listing, loadedTree]);
  const tree = useMemo(() => ({
    kind, levels, open: open[kind], openFolder, closeFolder, loadMore,
    /* The loaded folder pages the folders show: none archived. */
    shown: new Set(placed.tree.map(page => page.page_id)) as ReadonlySet<string>,
  }), [kind, levels, open, openFolder, closeFolder, loadMore, placed.tree]);
  /* The root's last read, whichever kind it asked for, so the counts hold
     through a change of kind, while `tree.levels` has no root. */
  const folder: FolderCounts | null = listing?.levels.get('')?.level ?? null;
  /* Restore hides a folder note from Archived before a read puts it in
     the tree. Prune from the raw response and keep each move's draft
     until the first read started after the move. Both kinds count notes. */
  useDraftPruning(projectId, listing?.read, [listing?.pages ?? [], loadedTree], (folder?.total ?? 0) > 0, placed.held);

  return {
    /* The listed pages, which the kind tabs count and show. */
    pages: placed.listed,
    watcherStopped: listing?.watcher_stopped ?? null,
    /* The listed pages as the last list read gave them, the folder pages it
       loaded included, without the moves still held. It changes only when a
       list read lands or the folder group changes its kind, never for a move
       the window shows first. */
    listing: read,
    /* The project's own Library folder: the kind of file it shows, each
       loaded level of that kind by its path, '' for the root, the open
       folders, and the folder pages the list shows. */
    tree,
    /* The Library folder's counts, null before its root's first read. */
    folder,
    /* The folder pages the list has loaded and shows in their folders. */
    treePages: placed.tree,
    trash: placed.trash,
    waiting: placed.waiting,
    /* The pages whose archive or restore is still running. */
    moving: placed.moving,
    move,
    retrySync,
    retryOf,
    written,
    trayChanges,
    epoch: listing?.epoch,
    listRead: listing?.read,
    fileRead: listing?.fileRead,
    loading: Boolean(projectId) && online && connection === 'connecting' && listing === null,
    error: Boolean(projectId) && listing === null && (!online || connection === 'disconnected' || connection === 'unavailable'),
    stale: listing !== null && (!online || connection !== 'live'),
    /* When the last list read landed: the time a stale list shows. */
    loadedAt: listing?.loadedAt ?? null,
    retry,
    invalidate,
  };
}
