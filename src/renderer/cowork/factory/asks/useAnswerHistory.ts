import { useCallback, useEffect, useMemo, useState } from 'react';
import { FACTORY_ANSWERS_PATH, type AnswerHistoryQuery } from '../../../../shared/factory-contract';
import { underBase } from '../contractRoute';
import { readFactoryRoute } from '../factoryRead';
import { parseAnswerHistory, type AnswerHistoryPage } from '../inbox/inboxModel';
import { askProjectionKey, keptOriginalIds, type FactoryAsk } from './types';

/** Whose answers History lists: one agent's, or every agent's on one work item. */
export type AnswerHistoryScope = { sessionId: string; workItemId?: never } | { workItemId: string; sessionId?: never };

export interface AnswerHistory {
  /** The closed asks, newest close first. */
  answers: FactoryAsk[];
  /** `idle` with no scope, which reads nothing; `loading` until the first
   * page answers; `failed` when it couldn't load. */
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** Whether the sidecar holds older answers than the ones loaded. */
  more: boolean;
  loadingMore: boolean;
  /** Whether the last Show more couldn't load its page. The next Show more clears it. */
  moreFailed: boolean;
  showMore: () => void;
  retry: () => void;
}

/* The pages read for one scope, named by its two ids, and the cursor of the
   page after them. */
interface LoadedAnswers {
  sessionId: string | undefined;
  workItemId: string | undefined;
  asks: FactoryAsk[];
  nextBefore: string | null;
}

/* Whether the loaded pages are the scope's that the two ids name. */
function holds(pages: LoadedAnswers | null, sessionId: string | undefined, workItemId: string | undefined): pages is LoadedAnswers {
  return pages !== null && pages.sessionId === sessionId && pages.workItemId === workItemId;
}

/** When the ask closed: its close event's time, its answer's, or else when it opened. */
export function closedAt(ask: FactoryAsk): string {
  return ask.closed_at ?? ask.answered_at ?? ask.opened_at;
}

function newestClosedFirst(a: FactoryAsk, b: FactoryAsk): number {
  return Date.parse(closedAt(b)) - Date.parse(closedAt(a)) || (b.opened_seq ?? 0) - (a.opened_seq ?? 0);
}

/* The scope its two ids name, so the reads depend on the ids alone. */
function scopeOf(sessionId: string | undefined, workItemId: string | undefined): AnswerHistoryScope | null {
  if (sessionId !== undefined) return { sessionId };
  return workItemId !== undefined ? { workItemId } : null;
}

function readPage(scope: AnswerHistoryScope, before: string | null, signal: AbortSignal): Promise<AnswerHistoryPage> {
  const query: [keyof AnswerHistoryQuery, string][] = [scope.sessionId !== undefined ? ['session_id', scope.sessionId] : ['work_item_id', scope.workItemId]];
  if (before !== null) query.push(['before', before]);
  return readFactoryRoute(underBase(FACTORY_ANSWERS_PATH) + '?' + new URLSearchParams(query).toString(), signal).then(read => {
    /* The paired sidecar always serves the route: its factory-api-110 marker covers it. */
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
 * saw close since, from `windowAsks`: the scope's asks in the window, open
 * and closed. Each change to the closed ones reads the first page again,
 * since the sidecar's copy carries what the stream doesn't, such as a Send
 * back's note and a Start's pick. So does each new `storeRead`, the store's
 * count of the snapshot reads that follow a change with no event of its own
 * (useFactoryAsks' `fileRead`), since the sidecar can change an ask that
 * already closed that way: an allowed draft PR gets its `failure` after the
 * push or the PR fails. Older pages load with showMore and stay through
 * those reads. A null scope reads nothing.
 */
export function useAnswerHistory(scope: AnswerHistoryScope | null, windowAsks: readonly FactoryAsk[], storeRead?: number): AnswerHistory {
  const sessionId = scope?.sessionId;
  const workItemId = scope?.workItemId;
  const idle = sessionId === undefined && workItemId === undefined;
  const [loaded, setLoaded] = useState<LoadedAnswers | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const closedHere = useMemo(() => windowAsks.filter(ask => ask.state !== 'open'), [windowAsks]);
  const closedKey = JSON.stringify(closedHere.map(askProjectionKey).sort());
  const current = holds(loaded, sessionId, workItemId) ? loaded : null;

  useEffect(() => {
    const read = scopeOf(sessionId, workItemId);
    if (!read) return;
    const request = new AbortController();
    readPage(read, null, request.signal).then(page => {
      setFailed(false);
      setLoaded(previous => {
        if (!holds(previous, sessionId, workItemId)) return { sessionId, workItemId, asks: page.asks, nextBefore: page.next_before };
        /* A later page already loaded keeps its cursor. */
        const olderLoaded = previous.asks.length > page.asks.length;
        return { ...previous, asks: merge(page.asks, previous.asks), nextBefore: olderLoaded ? previous.nextBefore : page.next_before };
      });
    }, () => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [sessionId, workItemId, closedKey, attempt, storeRead]);

  const showMore = useCallback(() => {
    const read = scopeOf(sessionId, workItemId);
    if (!read || !current || current.nextBefore === null || loadingMore) return;
    setLoadingMore(true);
    setMoreFailed(false);
    readPage(read, current.nextBefore, new AbortController().signal).then(page => {
      setLoaded(previous => holds(previous, sessionId, workItemId)
        ? { ...previous, asks: merge(previous.asks, page.asks), nextBefore: page.next_before } : previous);
    }, () => setMoreFailed(true)).finally(() => setLoadingMore(false));
  }, [current, loadingMore, sessionId, workItemId]);

  const answers = useMemo(() => {
    if (idle) return [];
    const listed = merge(current?.asks ?? [], closedHere);
    /* A Start that reopens after a failed launch keeps its ask with a newer
       opening, so a closed copy of an older opening is no longer an answer,
       here or in the sidecar's records. */
    const newest = new Map<string, number>();
    for (const ask of [...windowAsks, ...listed]) newest.set(ask.ask_id, Math.max(newest.get(ask.ask_id) ?? 0, ask.opened_seq ?? 0));
    /* An ask that a kept card copies is no answer: the card shows it, and
       History lists the card once it closes. */
    const copied = keptOriginalIds([...windowAsks, ...listed]);
    return listed.filter(ask => (ask.opened_seq ?? 0) >= (newest.get(ask.ask_id) ?? 0) && !copied.has(ask.ask_id)).sort(newestClosedFirst);
  }, [idle, current, closedHere, windowAsks]);

  return {
    answers,
    status: idle ? 'idle' : current ? 'ready' : failed ? 'failed' : 'loading',
    more: current?.nextBefore != null,
    loadingMore,
    moreFailed,
    showMore,
    retry: () => { setFailed(false); setAttempt(value => value + 1); },
  };
}
