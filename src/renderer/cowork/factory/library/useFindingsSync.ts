import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { FindingsSyncState } from '../../../../shared/factory-contract';
import { useAppVisible } from '../../code/useAppVisible';
import { readFindingsSync, WorkItemRequestError } from '../workItems';
import { ACTION_FAILURE_MS, refusalFrom, UploadRefusal, uploadProblem, type UploadProblem } from './linearUpload';

export function findingsProblem(cause: unknown): UploadProblem {
  if (cause instanceof WorkItemRequestError) {
    const body = cause.body;
    const detail = body && typeof body === 'object' && 'detail' in body ? body.detail
      : body && typeof body === 'object' && 'error' in body ? body : cause.code;
    cause = refusalFrom(detail, cause.status);
  }
  const error = typeof cause === 'string' ? new UploadRefusal(cause) : cause;
  if (!(error instanceof UploadRefusal)) return { key: 'findingsSync.offline', image: null };
  if (error.code === 'connection_ambiguous') return { key: 'linearUpload.connectionAmbiguous', image: null };
  if (error.code.includes('connection')) return { key: 'linearUpload.connection', image: null };
  if (error.code === 'document_unavailable') return { key: 'findingsSync.documentUnavailable', image: null };
  if (error.code === 'destination_changed' || error.code === 'out_of_scope') return { key: 'findingsSync.destinationChanged', image: null };
  if (error.code === 'team_unknown') return { key: 'linearUpload.teamUnknown', image: null };
  return uploadProblem(error, 'reader');
}

interface Operation {
  itemId: string;
  pageId: string;
}

/* A page GET already queues a check of Linear. The reader and card only observe the
   result here. Retry is the one explicit request to run another check. */
export function useFindingsSync(itemId: string | null, pageId: string, head: number, visible: boolean, connected: boolean,
  ticket?: string, refresh?: number) {
  const appVisible = useAppVisible();
  const [result, setResult] = useState<FindingsSyncState | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const [attempt, recheck] = useReducer(n => n + 1, 0);
  const busy = pending?.itemId === itemId && pending?.pageId === pageId;
  const [failure, setFailure] = useState<{ pageId: string; problem: UploadProblem; until: number } | null>(null);
  const visit = useRef<object | null>(null);
  useLayoutEffect(() => {
    visit.current = {};
    return () => { visit.current = null; };
  }, [itemId, pageId]);

  useEffect(() => {
    if (!itemId || !visible || !appVisible || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async (first = false) => {
      try {
        const state = await readFindingsSync(itemId, controller.signal);
        if (controller.signal.aborted || state.page_id !== pageId) return;
        setResult(state);
        const now = Date.now();
        setFailure(previous => previous?.pageId === pageId && previous.until > now ? previous : null);
        if (state.state === 'local') return;
        // A worker may be finishing an open or a push without changing the page version.
        const delay = state.state === 'pending' || (first && (state.state === 'synced' || state.state === 'unavailable')) ? 2000
          : state.state === 'unavailable' ? 60_000 : 15_000;
        timer = setTimeout(load, delay);
      } catch (cause) {
        if (controller.signal.aborted) return;
        const now = Date.now();
        const problem = findingsProblem(cause);
        setFailure(previous => previous?.pageId === pageId && previous.until > now ? previous : { pageId, problem, until: 0 });
        timer = setTimeout(load, 15_000);
      }
    };
    void load(true);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [itemId, pageId, head, visible, appVisible, connected, ticket, refresh, busy, attempt]);

  async function run(action: () => Promise<FindingsSyncState>) {
    const owner = visit.current;
    if (!visible || !itemId || busy || !owner) return;
    const request = { itemId, pageId };
    setPending(request);
    setFailure(null);
    try {
      const state = await action();
      if (visit.current === owner && state.page_id === pageId) setResult(state);
    } catch (cause) {
      // Keep the action's refusal visible through the status read that follows it.
      if (visit.current === owner) setFailure({ pageId, problem: findingsProblem(cause), until: Date.now() + ACTION_FAILURE_MS });
    } finally {
      // A new head can arrive while Stop waits. Only navigation invalidates its answer.
      setPending(current => current === request ? null : current);
      // A quick retry can start and finish in the same render batch.
      if (visit.current === owner) recheck();
    }
  }
  return { state: itemId && result?.page_id === pageId ? result : null,
    failure: failure?.pageId === pageId ? failure.problem : null, busy, run };
}
