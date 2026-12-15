import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { BASE } from '../../api';
import { REPORT_WRITTEN_KIND } from '../../../../shared/factory-contract';
import {
  LibraryHttpError,
  listPagesWithTrash,
  moveToTrash,
  PAGE_ACTOR_KINDS,
  readCursor,
  restoreFromTrash,
  type FactoryCursor,
  type PageActorKind,
  type PageList,
  type PageSummary,
  type WrittenVersion,
} from './pages';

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

function isVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function isActorKind(value: unknown): value is PageActorKind {
  return PAGE_ACTOR_KINDS.some(kind => kind === value);
}

/* The page and version a `report.written` frame's data names, or null when it
   names none, as an event saved before events carried versions doesn't. A
   missing `concurrent_actor`, as an older sidecar sends, or one this window
   doesn't know, reads as null, so the page says only that two saves raced. */
function writtenVersion(data: unknown): { pageId: string; written: WrittenVersion } | null {
  if (typeof data !== 'object' || data === null) return null;
  const {
    page_id: pageId, version, concurrent_with: raced, concurrent_actor: actor, actor_name: actorName,
  } = data as Record<string, unknown>;
  if (typeof pageId !== 'string' || !isVersion(version) || !(raced == null || isVersion(raced))) return null;
  return {
    pageId,
    written: {
      version, concurrent_with: raced ?? null, concurrent_actor: isActorKind(actor) ? actor : null,
      actor_name: typeof actorName === 'string' && actorName ? actorName : null,
    },
  };
}

/* The page a `tray_send.changed` frame's data names, or null. */
function trayPage(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { page_id: pageId } = data as Record<string, unknown>;
  return typeof pageId === 'string' ? pageId : null;
}

/** The caller keys this component by store and project. A transient disconnect
 * retains its rows and cursor; changing the store discards both immediately. */
export function useLibraryPages(projectId: string | null, online: boolean, linkedProjectId?: string) {
  const [listing, setListing] = useState<(PageList & { epoch: number; read: number; fileRead: number; loadedAt: number }) | null>(null);
  // The number of list reads started, which numbers each read.
  const reads = useRef(0);
  const [moves, setMoves] = useState<ReadonlyMap<string, HeldMove>>(() => new Map());
  const [connection, setConnection] = useState<Connection>('connecting');
  // The newest version saved to each page since this list opened.
  const [written, setWritten] = useState<Record<string, WrittenVersion>>({});
  // How many tray sends from each page changed since this list opened, so a
  // page's tray reads its notes and sends again.
  const [trayChanges, setTrayChanges] = useState<Record<string, number>>({});
  const [generation, retry] = useReducer(n => n + 1, 0);
  const refreshCurrent = useRef<(() => void) | null>(null);
  const invalidate = useCallback(() => refreshCurrent.current?.(), []);
  const linkedProject = useRef(linkedProjectId);
  useLayoutEffect(() => { linkedProject.current = linkedProjectId; }, [linkedProjectId]);
  const cursor = useRef<FactoryCursor | null>(null);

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
          const pageList = await listPagesWithTrash(id, signal);
          if (signal.aborted) return;
          setListing({ ...pageList, epoch, read, fileRead, loadedAt: Date.now() });
        } while (dirty);
      } catch (error) { disconnect(error); }
      finally { reading = false; }
    }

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
            const saved = frame.kind === REPORT_WRITTEN_KIND ? writtenVersion(frame.data) : null;
            if (saved) {
              setWritten(rows => (rows[saved.pageId]?.version ?? 0) >= saved.written.version
                ? rows : { ...rows, [saved.pageId]: saved.written });
            }
            if (frame.kind === REPORT_WRITTEN_KIND || frame.kind === 'work_item.changed' || frame.kind === 'library.watcher_stopped') {
              void refresh(after.epoch);
            }
            if (['compacted', 'conversation.started', 'session.ended', 'session.started', 'adapter.degraded'].includes(frame.kind)) {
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
      setConnection('connecting');
    };
  }, [projectId, online, generation]);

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

  const placed = useMemo(() => {
    const listed: PageSummary[] = [];
    const trash: PageSummary[] = [];
    const waiting: PageSummary[] = [];
    for (const page of listing?.pages ?? []) {
      const held = moves.get(page.page_id);
      const holds = held && (held.after === null || listing!.read < held.after);
      if ((holds ? held.to : page.trashed_at ? 'trashed' : 'listed') === 'trashed') trash.push(page);
      else if (page.remind_later) waiting.push(page);
      else listed.push(page.trashed_at ? { ...page, trashed_at: null } : page);
    }
    const moving: ReadonlySet<string> = new Set([...moves].flatMap(([pageId, held]) => held.after === null ? [pageId] : []));
    return { listed, trash, waiting, moving };
  }, [listing, moves]);
  const read = useMemo(() => (listing?.pages ?? []).filter(page => !page.trashed_at), [listing]);

  return {
    /* The listed pages, which the kind tabs count and show. */
    pages: placed.listed,
    watcherStopped: listing?.watcher_stopped ?? null,
    /* The listed pages as the last list read gave them, without the moves
       still held. It changes only when a list read lands, never for a move
       the window shows first. */
    listing: read,
    trash: placed.trash,
    waiting: placed.waiting,
    /* The pages whose archive or restore is still running. */
    moving: placed.moving,
    move,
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
