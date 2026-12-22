import { useCallback, useEffect, useRef, useState, useInsertionEffect } from 'react';
import i18n from '../../lib/i18n';
import {
  codingApi,
  openCodingEventStream,
  type CodingEvent,
  type CodingSession,
  type DiffFile,
  type GitState,
} from './api';
import { isActiveStatus } from './presentation';
import { isAppVisible, subscribeAppVisibility } from './useAppVisible';


export interface LatestEvent {
  latest: CodingEvent;
  latestWithText?: CodingEvent;
}

export type LatestEvents = Partial<Record<CodingEvent['type'], LatestEvent>>;

interface Timeline {
  events: CodingEvent[];
  latest: LatestEvents;
}

const EMPTY_TIMELINE: Timeline = { events: [], latest: {} };


function sameSessionPayload(left: CodingSession | null, right: CodingSession): boolean {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}


// Completion markers carry no text (only deltas do), so readers that need the
// newest wording of a type look at latestWithText rather than latest.
function hasText(event: CodingEvent): boolean {
  return event.text.trim().length > 0;
}

function latestTextBefore(events: CodingEvent[], event: CodingEvent): CodingEvent | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const candidate = events[index];
    if (candidate.type === event.type && candidate.seq < event.seq && hasText(candidate)) return candidate;
  }
  return undefined;
}

export function indexLatestEvents(
  incoming: Iterable<CodingEvent>,
  previous: LatestEvents = {},
  retained: CodingEvent[] = [],
): LatestEvents {
  const next = { ...previous };
  for (const event of incoming) {
    const current = next[event.type];
    const older = current !== undefined && event.seq < current.latest.seq;
    const replacesText = current?.latestWithText?.seq === event.seq;
    if (older && !replacesText) continue;
    next[event.type] = {
      latest: older ? current.latest : event,
      latestWithText: hasText(event) ? event
        : replacesText ? latestTextBefore(retained, event)
        : current?.latestWithText,
    };
  }
  return next;
}


const RECONCILE_TICK_MS = 2_500;
const MAX_RECONCILE_MS = 30_000;

// A connected stream already delivers every event, so polling then is only a
// slow safety net. Without one, poll at the tick, backing off while the
// backend keeps failing; the first retry stays at the tick so a blip clears fast.
export function reconcileDelayMs(streamHealthy: boolean, failures: number): number {
  if (streamHealthy) return MAX_RECONCILE_MS;
  return Math.min(RECONCILE_TICK_MS * 2 ** Math.max(0, failures - 1), MAX_RECONCILE_MS);
}


export function useCodingSession(sessionId: string | null, active = true, { includeReview = true } = {}) {
  const [session, setSession] = useState<CodingSession | null>(null);
  const [timeline, setTimeline] = useState<Timeline>(EMPTY_TIMELINE);
  const [git, setGit] = useState<GitState | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [diff, setDiff] = useState<DiffFile[]>([]);
  const [loading, setLoading] = useState(Boolean(sessionId && active));
  const [error, setError] = useState('');
  const cursor = useRef(0);
  const pendingEvents = useRef<Map<number, CodingEvent>>(new Map());
  const liveFlushTimer = useRef<number | null>(null);
  const reviewScheduleTimer = useRef<number | null>(null);
  const requestedReviewId = useRef<string | null>(null);
  const reviewInFlight = useRef<Promise<void> | null>(null);
  const loadedSessionId = useRef<string | null>(null);
  const activeSessionId = useRef(sessionId);
  useInsertionEffect(() => {
    activeSessionId.current = sessionId;
  });

  const applySession = useCallback((value: CodingSession) => {
    setSession((current) => sameSessionPayload(current, value) ? current : value);
  }, []);

  const flushEvents = useCallback((id: string) => {
    if (activeSessionId.current !== id) return;
    const ordered = [...pendingEvents.current.values()].sort((left, right) => left.seq - right.seq);
    pendingEvents.current.clear();
    if (!ordered.length) return;
    setTimeline((current) => {
      const bySequence = new Map(current.events.map((event) => [event.seq, event]));
      for (const event of ordered) bySequence.set(event.seq, event);
      const events = [...bySequence.values()].sort((left, right) => left.seq - right.seq).slice(-6_000);
      return { events, latest: indexLatestEvents(ordered, current.latest, events) };
    });
  }, []);

  const ingestEvents = useCallback((id: string, incoming: CodingEvent[], nextSeq = 0, immediate = false) => {
    if (activeSessionId.current !== id) return;
    for (const event of incoming) pendingEvents.current.set(event.seq, event);
    const lastSeq = incoming.reduce((highest, event) => Math.max(highest, event.seq), 0);
    cursor.current = Math.max(cursor.current, lastSeq, nextSeq);
    if (immediate) {
      if (liveFlushTimer.current != null) window.clearTimeout(liveFlushTimer.current);
      liveFlushTimer.current = null;
      flushEvents(id);
      return;
    }
    if (liveFlushTimer.current != null) return;
    // Codex can emit several small deltas in one display frame. All transport
    // paths feed this same ordered buffer, so reconciliation can never render
    // a later frame ahead of an earlier live frame.
    liveFlushTimer.current = window.setTimeout(() => {
      liveFlushTimer.current = null;
      flushEvents(id);
    }, 16);
  }, [flushEvents]);

  const refreshReview = useCallback(async (id: string) => {
    if (!includeReview) return;
    requestedReviewId.current = id;
    if (reviewInFlight.current) return reviewInFlight.current;
    const run = async () => {
      while (requestedReviewId.current) {
        const requestedId = requestedReviewId.current;
        requestedReviewId.current = null;
        const [gitResult, diffResult] = await Promise.allSettled([
          codingApi.git(requestedId),
          codingApi.diff(requestedId),
        ]);
        if (activeSessionId.current !== requestedId) continue;
        if (gitResult.status === 'fulfilled') setGit(gitResult.value);
        if (diffResult.status === 'fulfilled') {
          setDiff(diffResult.value.files);
          setReviewError('');
        } else {
          // Keep the last list. The server refuses a read while files are
          // still changing, and refuses actions on an outdated list.
          setReviewError(diffResult.reason instanceof Error ? diffResult.reason.message : i18n.t('session.refreshFailed', { ns: 'code' }));
        }
      }
    };
    reviewInFlight.current = run().finally(() => { reviewInFlight.current = null; });
    return reviewInFlight.current;
  }, [includeReview]);

  const scheduleReview = useCallback((id: string) => {
    if (!includeReview) return;
    requestedReviewId.current = id;
    if (reviewScheduleTimer.current != null) return;
    reviewScheduleTimer.current = window.setTimeout(() => {
      reviewScheduleTimer.current = null;
      void refreshReview(id);
    }, 150);
  }, [includeReview, refreshReview]);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    const [sessionResult, eventResult] = await Promise.allSettled([
      codingApi.session(sessionId),
      codingApi.events(sessionId, cursor.current),
    ]);
    if (activeSessionId.current !== sessionId) return;
    if (sessionResult.status === 'fulfilled') applySession(sessionResult.value);
    if (eventResult.status === 'fulfilled') {
      ingestEvents(sessionId, eventResult.value.items, eventResult.value.next_seq, true);
    }
    if (sessionResult.status === 'rejected' && eventResult.status === 'rejected') {
      setError(sessionResult.reason instanceof Error ? sessionResult.reason.message : i18n.t('session.refreshFailed', { ns: 'code' }));
    } else {
      setError('');
    }
    // Git inspection is supplementary review data. Never hold task actions,
    // approvals, or the composer hostage to a potentially expensive worktree
    // scan; update it progressively instead.
    void refreshReview(sessionId);
  }, [applySession, ingestEvents, refreshReview, sessionId]);

  useEffect(() => {
    if (loadedSessionId.current !== sessionId) {
      loadedSessionId.current = sessionId;
      setSession(null);
      setTimeline(EMPTY_TIMELINE);
      setGit(null);
      setReviewError('');
      setDiff([]);
      setError('');
      cursor.current = 0;
      pendingEvents.current.clear();
      requestedReviewId.current = null;
    }
    if (!active || !sessionId) {
      setLoading(false);
      return undefined;
    }

    let alive = true;
    let historyLoaded = false;
    let stopStream: (() => void) | null = null;
    let streamHealthy = false;
    const closeStream = () => {
      stopStream?.();
      stopStream = null;
      streamHealthy = false;
    };
    const openStream = () => {
      closeStream();
      if (!historyLoaded || !isAppVisible()) return;
      stopStream = openCodingEventStream(
        sessionId,
        cursor.current,
        (event) => {
          if (!alive) return;
          setError('');
          ingestEvents(sessionId, [event]);
          /* An answer from outside this view, such as the Factory Inbox, arrives
             as a user_message. Read the task again so its question card closes. */
          if (event.type === 'session' || event.type === 'approval' || event.type === 'error' || event.type === 'command_result'
            || event.type === 'user_message') {
            codingApi.session(sessionId).then((value) => { if (alive) applySession(value); }).catch(() => {});
          }
          if (event.type === 'file_change' || event.type === 'diff' || event.type === 'session') {
            scheduleReview(sessionId);
          }
        },
        () => {
          streamHealthy = false;
          if (alive) setError(i18n.t('session.liveDisconnected', { ns: 'code' }));
        },
        // EventSource reconnects from the URL's original cursor, so a reopen
        // replays rather than skips; ingest dedupes by seq.
        () => { streamHealthy = true; },
      );
    };
    setLoading(true);
    codingApi.session(sessionId).then((value) => {
      if (!alive) return;
      applySession(value);
      setError('');
    }).catch((reason) => {
      if (alive) {
        setSession(null);
        setError(reason instanceof Error ? reason.message : i18n.t('session.loadFailed', { ns: 'code' }));
      }
    }).finally(() => {
      if (alive) setLoading(false);
    });

    // A hidden reader retains its transcript. Resume after the last received
    // event so returning to a tab keeps its composer and reading position.
    const history = cursor.current ? codingApi.events(sessionId, cursor.current) : codingApi.events(sessionId);
    history.then((page) => {
      if (!alive) return;
      ingestEvents(sessionId, page.items, page.next_seq, true);
    }).catch(() => {
      if (alive) setError(i18n.t('session.historyReconnecting', { ns: 'code' }));
    }).finally(() => {
      if (!alive) return;
      historyLoaded = true;
      openStream();
    });
    // Review data is useful as soon as it is available, but it is never a
    // prerequisite for restoring the conversation or accepting input.
    void refreshReview(sessionId);

    let failures = 0;
    // Counted in ticks, not wall time, so timer jitter never skips a due poll.
    let ticksSinceReconcile = 0;
    const reconcile = () => {
      if (!isAppVisible()) return;
      ticksSinceReconcile = 0;
      Promise.allSettled([
        codingApi.session(sessionId),
        codingApi.events(sessionId, cursor.current),
      ]).then(([sessionResult, eventResult]) => {
        if (!alive) return;
        if (sessionResult.status === 'fulfilled') applySession(sessionResult.value);
        if (eventResult.status === 'fulfilled') {
          const page = eventResult.value;
          ingestEvents(sessionId, page.items, page.next_seq, true);
          if (page.items.some((event) => event.type === 'file_change' || event.type === 'diff' || event.type === 'session')) {
            scheduleReview(sessionId);
          }
        }
        if (sessionResult.status === 'fulfilled' || eventResult.status === 'fulfilled') {
          failures = 0;
          setError('');
        } else {
          failures += 1;
          // Both reads failed: the backend is unreachable or answering errors.
          // Say so instead of leaving the last known state on screen as if it
          // were live.
          const reason = sessionResult.reason;
          setError(reason instanceof Error && reason.message ? reason.message : i18n.t('session.refreshFailed', { ns: 'code' }));
        }
      });
    };
    const onVisibilityChange = () => {
      if (!isAppVisible()) closeStream();
      else if (!stopStream) openStream();
      reconcile();
    };
    const reconcileTimer = window.setInterval(() => {
      ticksSinceReconcile += 1;
      if (ticksSinceReconcile * RECONCILE_TICK_MS >= reconcileDelayMs(streamHealthy, failures)) reconcile();
    }, RECONCILE_TICK_MS);
    const unsubscribeVisibility = subscribeAppVisibility(onVisibilityChange);
    return () => {
      alive = false;
      window.clearInterval(reconcileTimer);
      unsubscribeVisibility();
      if (liveFlushTimer.current != null) {
        window.clearTimeout(liveFlushTimer.current);
        liveFlushTimer.current = null;
      }
      if (reviewScheduleTimer.current != null) {
        window.clearTimeout(reviewScheduleTimer.current);
        reviewScheduleTimer.current = null;
      }
      flushEvents(sessionId);
      closeStream();
    };
  }, [active, applySession, flushEvents, ingestEvents, refreshReview, scheduleReview, sessionId]);

  // A running turn edits files between reads, so a failed one is expected and
  // the next edit or the turn's end reads again.
  const visibleReviewError = session && isActiveStatus(session.status) ? '' : reviewError;
  return { session, events: timeline.events, latestEvents: timeline.latest, git, diff, loading, error, reviewError: visibleReviewError, refresh, refreshReview };
}
