/*
 * A work item's history for its page: the item's events from the events
 * route, the tray sends made from its pages, and the comments the user wrote
 * on it while it was a to-do (workItemComments), which Activity shows as
 * past launches, stops, ends and comments. The page opens no stream of its
 * own. It follows the Inbox's (useFactoryAsks): it reads the events to their
 * end, the sends and the comments when it mounts, when the stream turns live
 * again after a drop, and when the store's epoch changes; it reads only the
 * events after the last read when a frame of a kind the events route serves
 * names the work item, the sends again when a tray send of the work item
 * changes, and the comments again when a comment is added to it. A reader
 * that needs the events alone, as an agent's page does (eventsOnly), reads
 * no sends and no comments.
 * A read for another work item or another epoch never lands. A failed read
 * keeps what the last one got, and says it failed only when it has nothing
 * to show. Either way it reads again on its own after a wait that doubles
 * up to HISTORY_RETRY_MAX_MS, since a reader such as the agent's page
 * offers no Retry, and no frame may come. A failed comments read says so
 * apart from the others (commentsFailure), with whether a later try can fix
 * it, as the to-do page's comments do; it also reads again on its own after
 * the same wait unless the sidecar refused it for good (retryable).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WORK_ITEM_EVENTS_PATH, WORK_ITEM_EVENTS_MAX_LIMIT, type TraySendRow, type WorkItemComment, type WorkItemEvent, type WorkItemEventsPage,
} from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import type { WorkItemFrameCounts } from '../asks/workItemChanges';
import { FACTORY_READ_TIMEOUT_MS, FactoryReadFailed } from '../factoryRead';
import { MalformedBody, record, text } from '../health/parseHelpers';
import { listWorkItemSends } from '../library/trayRequests';
import { retryable, workItemComments, workItemPath } from '../workItems';
import { count } from './inboxModel';

/* A string or null, as an event's optional ids are. */
function idOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : text(value);
}

function eventOf(value: unknown): WorkItemEvent {
  const row = record(value);
  const at = text(row.at);
  if (!Number.isFinite(Date.parse(at))) throw new MalformedBody();
  return {
    seq: count(row.seq), kind: text(row.kind), at, session_id: idOrNull(row.session_id), work_item_id: idOrNull(row.work_item_id),
    harness: idOrNull(row.harness), source: text(row.source), data: record(row.data),
  };
}

function eventsPageOf(value: unknown): WorkItemEventsPage {
  const body = record(value);
  if (!Array.isArray(body.items) || typeof body.more !== 'boolean') throw new MalformedBody();
  return { items: body.items.map(eventOf), as_of_seq: count(body.as_of_seq), epoch: count(body.epoch), more: body.more };
}

/* The events with a seq above `after`, read page by page to the end, and
   the store's newest seq for the next read to start from. Null when the
   store is on another epoch than `epoch` (409 `cursor_stale`, or a page
   that names another epoch): such a result is dropped. */
export async function readWorkItemEvents(workItemId: string, epoch: number, after: number, signal: AbortSignal):
  Promise<{ items: WorkItemEvent[]; as_of_seq: number } | null> {
  const items: WorkItemEvent[] = [];
  let from = after;
  for (;;) {
    /* A relative BASE, as a same-origin development proxy uses, resolves against the window. */
    const url = new URL(BASE + workItemPath(WORK_ITEM_EVENTS_PATH, workItemId), window.location.href);
    url.search = new URLSearchParams({ after: String(from), limit: String(WORK_ITEM_EVENTS_MAX_LIMIT), epoch: String(epoch) }).toString();
    const response = await authFetch(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS)]) });
    if (response.status === 409) return null;
    if (!response.ok) throw new FactoryReadFailed(String(response.status));
    const page = eventsPageOf(await response.json());
    if (page.epoch !== epoch) return null;
    items.push(...page.items);
    if (!page.more) return { items, as_of_seq: page.as_of_seq };
    const last = page.items.at(-1);
    /* `more` with no item would read the same page forever. */
    if (!last || last.seq <= from) throw new MalformedBody();
    from = last.seq;
  }
}

/* How a read failed: `retry` says whether a later try can fix it (retryable). */
export interface ReadFailure {
  retry: boolean;
}

export interface WorkItemHistory {
  /* The work item's events, oldest first: empty until `loaded`. */
  events: readonly WorkItemEvent[];
  /* An events read for this work item and epoch has succeeded, so `events`
     is the history rather than nothing read yet. It stays true while a later
     read fails, since `events` keeps what the last read got. */
  loaded: boolean;
  /* The sends made from its pages, as the sidecar lists them. */
  sends: readonly TraySendRow[];
  /* The comments on it, oldest first: those a to-do keeps once Start makes
     it a work item. Empty until a read of them lands. */
  comments: readonly WorkItemComment[];
  /* An events or sends read failed and the page has nothing from it to
     show. A failed comments read never sets it. */
  failed: boolean;
  /* The comments read failed and none has landed, so the comments' absence
     reads as a failure rather than as none: null otherwise. */
  commentsFailure: ReadFailure | null;
  retry: () => void;
}

/* What the reads for one work item and epoch (`key`) got: null before a
   read of its kind succeeded. */
interface HistoryState {
  key: string;
  events: readonly WorkItemEvent[] | null;
  sends: readonly TraySendRow[] | null;
  comments: readonly WorkItemComment[] | null;
  eventsFailed: boolean;
  sendsFailed: boolean;
  commentsFailure: ReadFailure | null;
}

const EMPTY: Omit<HistoryState, 'key'> = {
  events: null, sends: null, comments: null, eventsFailed: false, sendsFailed: false, commentsFailure: null,
};

type ReadKind = 'full' | 'after' | 'sends' | 'comments';

/* Every read a mount, a stream that turns live again, and Retry ask for. */
const EVERY_READ: readonly ReadKind[] = ['full', 'sends', 'comments'];

/* The reads an events-only reader runs. */
const EVENT_READS: ReadonlySet<ReadKind> = new Set<ReadKind>(['full', 'after']);

const NONE: readonly never[] = [];

/* The first wait before a failed read reads again, and the longest. */
export const HISTORY_RETRY_MS = 2_000;
export const HISTORY_RETRY_MAX_MS = 30_000;

/* Adds the events a read after the cursor got, in seq order, once each. */
function appendEvents(events: readonly WorkItemEvent[] | null, added: readonly WorkItemEvent[]): readonly WorkItemEvent[] {
  if (!events) return added;
  const known = new Set(events.map(event => event.seq));
  const fresh = added.filter(event => !known.has(event.seq));
  return fresh.length ? [...events, ...fresh].sort((a, b) => a.seq - b.seq) : events;
}

/* What a reader of the history reads: with `eventsOnly`, the events alone. */
export interface WorkItemHistoryReads {
  eventsOnly?: boolean;
}

/**
 * The history of `workItemId` in the store on `epoch`. `live` is the Inbox
 * stream's (InboxLoad.live), and `change` the frames that named the work
 * item (useWorkItemFrameCounts). Nothing reads before the page knows the epoch.
 */
export function useWorkItemHistory(workItemId: string, epoch: number | undefined, live: boolean, change: WorkItemFrameCounts,
  { eventsOnly = false }: WorkItemHistoryReads = {}): WorkItemHistory {
  const [state, setState] = useState<HistoryState>({ key: '', ...EMPTY });
  const request = useRef<((kinds: readonly ReadKind[]) => void) | null>(null);
  const key = epoch === undefined ? '' : JSON.stringify([workItemId, epoch]);

  useEffect(() => {
    if (epoch === undefined) return undefined;
    const storeEpoch = epoch;
    const controller = new AbortController();
    const { signal } = controller;
    const readKey = JSON.stringify([workItemId, storeEpoch]);
    const wanted = new Set<ReadKind>();
    /* The store's newest seq at the last complete events read; null before one. */
    let cursor: number | null = null;
    let running = false;
    let retryDelay = HISTORY_RETRY_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const retrying = new Set<ReadKind>();

    /* A failed read reads again later, as no frame may come to ask for it. */
    function retryLater(kind: ReadKind) {
      retrying.add(kind);
      if (retryTimer !== undefined) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        const kinds = [...retrying];
        retrying.clear();
        request.current?.(kinds);
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, HISTORY_RETRY_MAX_MS);
    }

    function land(update: (previous: HistoryState) => Partial<HistoryState>) {
      setState(previous => {
        const base = previous.key === readKey ? previous : { key: readKey, ...EMPTY };
        return { ...base, ...update(base) };
      });
    }

    async function readEvents() {
      /* A read from 0 is the whole history, which replaces what the page holds. */
      const after = wanted.has('full') || cursor === null ? 0 : cursor;
      wanted.delete('full');
      wanted.delete('after');
      try {
        const read = await readWorkItemEvents(workItemId, storeEpoch, after, signal);
        if (signal.aborted || !read) return;
        cursor = read.as_of_seq;
        retryDelay = HISTORY_RETRY_MS;
        land(previous => ({ events: after === 0 ? read.items : appendEvents(previous.events, read.items), eventsFailed: false }));
      } catch {
        if (signal.aborted) return;
        land(() => ({ eventsFailed: true }));
        retryLater(after === 0 ? 'full' : 'after');
      }
    }

    async function readSends() {
      wanted.delete('sends');
      try {
        const sends = await listWorkItemSends(workItemId, signal);
        if (signal.aborted) return;
        retryDelay = HISTORY_RETRY_MS;
        land(() => ({ sends, sendsFailed: false }));
      } catch {
        if (signal.aborted) return;
        land(() => ({ sendsFailed: true }));
        retryLater('sends');
      }
    }

    /* A failed comments read reads again on its own only when a later try
       can fix it. */
    async function readComments() {
      wanted.delete('comments');
      try {
        const comments = await workItemComments(workItemId, AbortSignal.any([signal, AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS)]));
        if (signal.aborted) return;
        retryDelay = HISTORY_RETRY_MS;
        land(() => ({ comments, commentsFailure: null }));
      } catch (cause) {
        if (signal.aborted) return;
        const retry = retryable(cause);
        land(() => ({ commentsFailure: { retry } }));
        if (retry) retryLater('comments');
      }
    }

    /* One read at a time: a read asked for while another runs follows it,
       so an events read after the cursor waits for the full read that sets
       the cursor. */
    async function run() {
      if (running) return;
      running = true;
      try {
        while (!signal.aborted && wanted.size) {
          if (wanted.has('full') || wanted.has('after')) await readEvents();
          else if (wanted.has('sends')) await readSends();
          else await readComments();
        }
      } finally {
        running = false;
      }
    }

    request.current = kinds => {
      for (const kind of kinds) if (!eventsOnly || EVENT_READS.has(kind)) wanted.add(kind);
      void run();
    };
    request.current(EVERY_READ);
    return () => {
      controller.abort();
      clearTimeout(retryTimer);
      request.current = null;
    };
  }, [workItemId, epoch, eventsOnly]);

  /* The stream came back after a drop: frames may have gone by unheard. */
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) request.current?.(EVERY_READ);
    wasLive.current = live;
  }, [live]);

  /* A count of the kinds the events route serves that moves for the same
     work item and epoch reads again; a new work item or epoch has its whole
     read already. */
  const served = change.events - change.chat;
  const seenEvents = useRef({ key, count: served });
  useEffect(() => {
    if (seenEvents.current.key === key && seenEvents.current.count !== served) request.current?.(['after']);
    seenEvents.current = { key, count: served };
  }, [key, served]);

  const seenSends = useRef({ key, count: change.sends });
  useEffect(() => {
    if (seenSends.current.key === key && seenSends.current.count !== change.sends) request.current?.(['sends']);
    seenSends.current = { key, count: change.sends };
  }, [key, change.sends]);

  const seenComments = useRef({ key, count: change.comments });
  useEffect(() => {
    if (seenComments.current.key === key && seenComments.current.count !== change.comments) request.current?.(['comments']);
    seenComments.current = { key, count: change.comments };
  }, [key, change.comments]);

  const retry = useCallback(() => request.current?.(EVERY_READ), []);
  const { events, sends, comments, eventsFailed, sendsFailed, commentsFailure } = key !== '' && state.key === key ? state : EMPTY;
  return {
    events: events ?? NONE,
    loaded: events !== null,
    sends: sends ?? NONE,
    comments: comments ?? NONE,
    failed: (eventsFailed && events === null) || (sendsFailed && sends === null),
    commentsFailure: comments === null ? commentsFailure : null,
    retry,
  };
}
