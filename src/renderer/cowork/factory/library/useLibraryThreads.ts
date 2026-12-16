import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { factoryTray } from '../../../platform/host';
import { listThreads, writeThread, type ReaderThreads } from './threadModel';
import { useTrayList, type LibraryTray } from './useLibraryTray';

const THREAD_CHANGED = 'cowork:library-thread-changed';

/** A successful change refreshes every pane showing this page. Send events
 * also refresh its replies, including answers received while the page is open. */
export function useLibraryThreads(pageId: string, headVersion: number, connected: boolean, changed: number,
  tray: LibraryTray, writerName: string | null, coordinatorName: string | null, confirmReplace: () => Promise<boolean>) {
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
  const list = useTrayList(pageId, listThreads, connected, changed, elsewhere, String(headVersion));
  async function act(perform: (signal: AbortSignal) => Promise<boolean>) {
    const signal = pageAccess.current?.signal;
    if (!signal || signal.aborted || !connected) return false;
    try {
      return await perform(signal);
    } catch {
      return false;
    } finally {
      if (!signal.aborted) {
        window.dispatchEvent(new CustomEvent(THREAD_CHANGED, { detail: pageId }));
        tray.sends.reload();
      }
    }
  }
  const threads: ReaderThreads | undefined = list.data ? {
    rows: list.data, writerName, coordinatorName,
    create: (anchor, text, requestId) => act(async signal => {
      if (anchor.page_id !== pageId) return false;
      await writeThread(pageId, undefined, { anchor, text, request_id: requestId }, signal);
      return true;
    }),
    change: (thread, action, version, anchor) => act(async signal => {
      if (thread.page_id !== pageId) return false;
      await writeThread(pageId, thread.thread_id, { action, version, revision: thread.revision, anchor }, signal);
      return true;
    }),
    reply: (thread, to, text, version, line, requestId) => act(async () => {
      if (thread.page_id !== pageId || thread.state !== 'open') return false;
      const outcome = await factoryTray.send({ pageId, notes: [], to, sendAnyway: false,
        harness: to === 'writer' ? tray.writerHarness : tray.coordinatorHarness,
        threadReply: { thread_id: thread.thread_id, revision: thread.revision, version, line, to, text, request_id: requestId },
      });
      return outcome.kind === 'typed' || outcome.kind === 'queued' || outcome.kind === 'proposed'
        || outcome.kind === 'attention' || outcome.kind === 'already_dispatched';
    }),
    transfer: sendId => act(async () => {
      const outcome = await tray.retry(sendId, true);
      return !!outcome && ['typed', 'queued', 'attention', 'already_transferred', 'already_dispatched'].includes(outcome.kind);
    }),
    reopenWriter: sendId => act(async () => {
      const outcome = await tray.reopen(sendId, confirmReplace);
      return !!outcome && ['typed', 'queued', 'attention', 'reopened', 'composer', 'already_retried', 'already_dispatched'].includes(outcome.kind);
    }),
  } : undefined;
  return { threads, failed: list.failed, reload: list.reload };
}
