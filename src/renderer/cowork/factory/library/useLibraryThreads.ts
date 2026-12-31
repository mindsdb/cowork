import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { LibraryHttpError } from './pages';
import { factoryTray } from '../../../platform/host';
import { THREAD_CHANGED, listThreads, writeThread, type ReaderThreads, type ReplyResult, type ThreadWriteResult } from './threadModel';
import { resolveAnchor } from './anchorResolver';
import { hasOpenPageEdit } from './PageEditor';
import { readRenderedSource } from './renderedSource';
import { storeForSend, useTrayList, type LibraryTray, type StoreFailure } from './useLibraryTray';

const STORE_REPLIES: Record<StoreFailure, ReplyResult> = {
  pageClash: 'page_clash', pageNewer: 'page_newer', pageUnsaved: 'page_unsaved',
};

/** A successful change refreshes every pane showing this page. Send events
 * also refresh its replies, including answers received while the page is open. */
export function useLibraryThreads(pageId: string, headVersion: number, connected: boolean, changed: number,
  tray: LibraryTray, writerName: string | null, coordinatorName: string | null, confirmReplace: (title: string) => Promise<boolean>) {
  const [elsewhere, refresh] = useReducer((n: number) => n + 1, 0);
  const pageAccess = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    pageAccess.current = controller;
    return () => controller.abort();
  }, [pageId, connected]);
  useEffect(() => {
    const listen = (event: Event) => { if ((event as CustomEvent<string>).detail === pageId) refresh(); };
    window.addEventListener(THREAD_CHANGED, listen);
    return () => window.removeEventListener(THREAD_CHANGED, listen);
  }, [pageId]);
  /* Where each reply this window sent named its passage. A reply whose
     receipt was lost goes again with the same place, whatever saved since. */
  const places = useRef(new Map<string, { version: number; line: number }>());
  const list = useTrayList(pageId, listThreads, connected, changed, elsewhere, String(headVersion));
  async function act<T>(perform: () => Promise<T>, failed: T): Promise<T> {
    const signal = pageAccess.current?.signal;
    if (!signal || signal.aborted || !connected) return failed;
    try {
      return await perform();
    } catch {
      return failed;
    } finally {
      /* The user may have reopened the page since issuing this write.
         Invalidate it when the write settles. */
      window.dispatchEvent(new CustomEvent(THREAD_CHANGED, { detail: pageId }));
      if (!signal.aborted) tray.sends.reload();
    }
  }
  const threads: ReaderThreads | undefined = list.data ? {
    rows: list.data, writerName, coordinatorName, coordinatorOff: tray.coordinatorOff,
    coordinatorReplacing: tray.coordinatorReplacing, startingCoordinator: tray.startingCoordinator,
    create: (anchor, text, requestId) => act<ThreadWriteResult>(async () => {
      if (anchor.page_id !== pageId) return 'rejected';
      try {
        await writeThread(pageId, undefined, { anchor, text, request_id: requestId });
        return 'accepted';
      } catch (error) {
        if (error instanceof LibraryHttpError && error.status >= 400 && error.status < 500) return 'rejected';
        throw error;
      }
    }, 'unknown'),
    change: (thread, action, version, anchor) => act(async () => {
      if (thread.page_id !== pageId) return false;
      await writeThread(pageId, thread.thread_id, { action, version, revision: thread.revision, anchor });
      return true;
    }, false),
    move: (thread, version, line) => act(async () => {
      if (thread.page_id !== pageId) return false;
      await writeThread(pageId, thread.thread_id, { action: 'move', version, revision: thread.revision, line });
      return true;
    }, false),
    reply: (thread, to, text, version, line, requestId, explicit) => act<ReplyResult>(async () => {
      if (thread.page_id !== pageId || thread.state !== 'open') return 'rejected';
      /* The reply names the passage on the version that holds the user's
         words, so an open edit of the page saves first. */
      let place = places.current.get(requestId) ?? { version, line };
      const stored = !places.current.has(requestId) && hasOpenPageEdit(pageId) ? await storeForSend(pageId) : null;
      if (typeof stored === 'string') return STORE_REPLIES[stored];
      if (stored && stored.version > version) {
        const { rendered } = readRenderedSource(stored.body, { attachmentName: stored.attachmentName });
        const found = resolveAnchor({ ...thread.anchor, block_line: line }, rendered);
        if (!('line' in found) || !('start' in found)) return 'rejected';
        place = { version: stored.version, line: found.line };
      }
      places.current.set(requestId, place);
      /* A reply to a coordinator that isn't running starts it, and then
         waits in its queue until it's ready. A Replace card past its offer
         holds it. */
      if (to === 'coordinator' && tray.coordinatorReplacing) return 'replacing';
      if (to === 'coordinator' && tray.coordinatorOff) {
        const bring = await tray.startCoordinator();
        if (bring !== 'ready') return bring === 'failed' ? 'not_started' : bring;
      }
      const outcome = await factoryTray.send({ pageId, notes: [], to, sendAnyway: false,
        harness: to === 'writer' ? tray.writerHarness : tray.coordinatorHarness,
        threadReply: { thread_id: thread.thread_id, revision: thread.revision, ...place, to, text, request_id: requestId, to_explicit: explicit },
      });
      if (outcome.kind === 'returned') return outcome.sendId === null ? 'rejected' : 'returned';
      return outcome.kind === 'typed' || outcome.kind === 'queued' || outcome.kind === 'proposed'
        || outcome.kind === 'attention' || outcome.kind === 'already_dispatched' ? 'accepted' : 'unknown';
    }, 'unknown'),
    canTransfer: tray.canTransfer,
    transfer: sendId => act(async () => {
      const outcome = await tray.retry(sendId, true);
      if (outcome?.kind === 'returned') return outcome.sendId === sendId;
      return !!outcome && ['typed', 'queued', 'attention', 'already_transferred', 'already_dispatched'].includes(outcome.kind);
    }, false),
    reopenWriter: sendId => act(async () => {
      const outcome = await tray.reopen(sendId, confirmReplace);
      if (outcome?.kind === 'returned') return outcome.sendId === sendId;
      return !!outcome && ['typed', 'queued', 'attention', 'reopened', 'transcript_missing', 'composer', 'cancelled', 'already_retried', 'already_dispatched'].includes(outcome.kind);
    }, false),
  } : undefined;
  return { threads, failed: list.failed, reload: list.reload };
}
