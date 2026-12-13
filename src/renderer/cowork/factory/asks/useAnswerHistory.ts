import { useCallback, useEffect, useMemo, useState } from 'react';
import { FACTORY_ANSWERS_PATH } from '../../../../shared/factory-contract';
import { underBase } from '../contractRoute';
import { readFactoryRoute } from '../factoryRead';
import { parseAnswerHistory, type AnswerHistoryPage } from '../inbox/inboxModel';
import { askProjectionKey, type FactoryAsk } from './types';

/** Whose answers History lists: one agent's, or every agent's on one work item. */
export type AnswerHistoryScope = { sessionId: string; workItemId?: never } | { workItemId: string; sessionId?: never };

export interface AnswerHistory {
  /** The closed asks, newest close first. */
  answers: FactoryAsk[];
  /** `loading` until the first page answers; `failed` when it couldn't load. */
  status: 'loading' | 'ready' | 'failed';
  /** Whether the sidecar holds older answers than the ones loaded. */
  more: boolean;
  loadingMore: boolean;
  showMore: () => void;
  retry: () => void;
}

/** When the ask closed: its close event's time, its answer's, or else when it opened. */
export function closedAt(ask: FactoryAsk): string {
  return ask.closed_at ?? ask.answered_at ?? ask.opened_at;
}

function newestClosedFirst(a: FactoryAsk, b: FactoryAsk): number {
  return Date.parse(closedAt(b)) - Date.parse(closedAt(a)) || (b.opened_seq ?? 0) - (a.opened_seq ?? 0);
}

function readPage(scope: AnswerHistoryScope, before: number | null, signal: AbortSignal): Promise<AnswerHistoryPage> {
  const query = new URLSearchParams(scope.sessionId !== undefined ? { session_id: scope.sessionId } : { work_item_id: scope.workItemId });
  if (before !== null) query.set('before', String(before));
  return readFactoryRoute(underBase(FACTORY_ANSWERS_PATH) + '?' + query.toString(), signal).then(read => {
    /* The paired sidecar always serves the route (EXPECTED_FACTORY_API_VERSION). */
    if (read.kind !== 'body') throw new Error('The sidecar serves no answers route.');
    return parseAnswerHistory(read.body);
  });
}

/* The loaded pages, with each later read of the first page laid over them, by
   each ask's opening. */
function merge(head: FactoryAsk[], rest: FactoryAsk[]): FactoryAsk[] {
  const keys = new Set(head.map(askProjectionKey));
  return [...head, ...rest.filter(ask => !keys.has(askProjectionKey(ask)))];
}

/**
 * The scope's closed asks from the answers route, with the asks this window
 * saw close since (`closedHere`, from the stream). Each change to those reads
 * the first page again, since the sidecar's copy carries what the stream
 * doesn't, such as a Send back's note and a Start's pick. Older pages load
 * with showMore and stay through those reads.
 */
export function useAnswerHistory(scope: AnswerHistoryScope, closedHere: readonly FactoryAsk[]): AnswerHistory {
  const scopeKey = JSON.stringify(scope);
  const [loaded, setLoaded] = useState<{ scopeKey: string; asks: FactoryAsk[]; nextBefore: number | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const closedKey = JSON.stringify(closedHere.map(askProjectionKey).sort());
  const current = loaded?.scopeKey === scopeKey ? loaded : null;

  useEffect(() => {
    const request = new AbortController();
    readPage(JSON.parse(scopeKey) as AnswerHistoryScope, null, request.signal).then(page => {
      setFailed(false);
      setLoaded(previous => {
        if (previous?.scopeKey !== scopeKey) return { scopeKey, asks: page.asks, nextBefore: page.next_before };
        /* A later page already loaded keeps its cursor. */
        const olderLoaded = previous.asks.length > page.asks.length;
        return { scopeKey, asks: merge(page.asks, previous.asks), nextBefore: olderLoaded ? previous.nextBefore : page.next_before };
      });
    }, () => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [scopeKey, closedKey, attempt]);

  const showMore = useCallback(() => {
    if (!current || current.nextBefore === null || loadingMore) return;
    setLoadingMore(true);
    const before = current.nextBefore;
    readPage(JSON.parse(scopeKey) as AnswerHistoryScope, before, new AbortController().signal).then(page => {
      setLoaded(previous => previous?.scopeKey === scopeKey
        ? { scopeKey, asks: merge(previous.asks, page.asks), nextBefore: page.next_before } : previous);
    }, () => setFailed(true)).finally(() => setLoadingMore(false));
  }, [current, loadingMore, scopeKey]);

  const answers = useMemo(() => {
    const listed = merge(current?.asks ?? [], closedHere.filter(ask => ask.state !== 'open'));
    return listed.sort(newestClosedFirst);
  }, [current, closedHere]);

  return {
    answers,
    status: current ? 'ready' : failed ? 'failed' : 'loading',
    more: current?.nextBefore != null,
    loadingMore,
    showMore,
    retry: () => { setFailed(false); setAttempt(value => value + 1); },
  };
}
