/*
 * One hosted agent's chat history, for its Chat (HostedAgentChat.tsx). It
 * reads SESSION_EVENTS_PATH's pages until `more` is false, then follows the
 * window's shared stream (factoryStream.ts) from the last page's
 * `<epoch>:<as_of_seq>`, so nothing between the two is missed or doubled.
 *
 * On any stream error it closes the stream, reads the pages again from the
 * seq it holds, and opens the stream again, waiting longer after each
 * failure in a row, until a stream opens. A page from another epoch, or one
 * whose store ends before that seq, means the store was replaced, as by a
 * restore, so the history is dropped and read again from seq 0. A records
 * delete reads it again from seq 0 too: one this window sent
 * (records/recordsDeletes.ts), or the row's records_deleted turning true.
 *
 * A 404 shows the Chat as unavailable. While it follows, it then listens to
 * the stream from where the window's last snapshot read the store, and
 * reads again on the first frame of its own session's, as when the sidecar
 * learns of a session after its Chat opened.
 *
 * It reads only while `active`, and follows, with the stream and its reads
 * again after a failure, only while the app shows too (useAppVisible). A
 * Chat that opens while the app reads hidden still reads its history once,
 * so its first page never waits on the app's visibility. It keeps the
 * history it holds while hidden, and reads from its seq when shown again.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SessionEvent } from '../../../../shared/factory-contract';
import { useAppVisible } from '../../code/useAppVisible';
import { readFactoryRoute } from '../factoryRead';
import { openFactoryStream, type FactoryStream } from '../factoryStream';
import { deletesSession, onRecordsDelete } from '../records/recordsDeletes';
import { parseSessionEventsPage, readSessionFrame, sessionEventsRoute } from './sessionEvents';

/* The wait before the first read again after a failure, doubled after each
   failure in a row up to the most. */
export const SESSION_EVENTS_RETRY_MS = 1_000;
export const SESSION_EVENTS_RETRY_MAX_MS = 30_000;

export interface SessionEventsState {
  /* The session's chat events, in seq order. */
  readonly events: readonly SessionEvent[];
  /* A read answered since the history was last dropped, so `events` is the
     session's history, empty or not. */
  readonly loaded: boolean;
  /* The last read or the stream failed, and the history is read again. */
  readonly error: boolean;
  /* The route answered 404: the sidecar serves no such route, or holds no
     such session of the signed-in owner's. Never an empty chat. */
  readonly unavailable: boolean;
  /* When the held history was last known to be current, in ms since the
     epoch; null before the first read. */
  readonly syncedAt: number | null;
}

export interface SessionEvents extends SessionEventsState {
  /* Reads again now, as after a failure. */
  readonly retry: () => void;
}

/* Where a read of the store stood: its epoch, and its last seq then. The
   window's Inbox snapshot carries both. */
export interface StorePosition {
  readonly epoch: number;
  readonly as_of_seq: number;
}

const UNREAD: SessionEventsState = { events: [], loaded: false, error: false, unavailable: false, syncedAt: null };

/* The history one Chat holds, and its reads and stream. */
class SessionEventsFeed {
  private readonly held = new Map<number, SessionEvent>();
  /* The seq the held history covers: the last page's as_of_seq, then each
     frame's seq the stream carried. */
  private cursor = 0;
  private epoch: number | null = null;
  /* The Chat shows, so the feed reads. */
  private reading = false;
  /* The app shows too, so the feed follows: the stream, and its reads again after a failure. */
  private following = false;
  /* The reads and streams that failed since a stream last opened. */
  private failures = 0;
  /* The row's records_deleted as last known; null before the row loads. */
  private recordsDeleted: boolean | null = null;
  /* Where the window last read the store, which the feed listens from after
     a 404. Within one epoch it only moves forward, so a frame that made the
     feed read again never makes it read twice. */
  private position: { epoch: number; seq: number } | null = null;
  private reads: AbortController | null = null;
  private stream: FactoryStream | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private state: SessionEventsState = UNREAD;
  private readonly listeners = new Set<() => void>();

  constructor(readonly sessionId: string) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly snapshot = () => this.state;

  readonly retry = () => {
    if (!this.reading) return;
    this.failures = 0;
    void this.sync();
  };

  /* Starts reading, and following when `follow`. Without following it reads
     only a history it hasn't loaded, once. The hook's effect calls start()
     and stop() in turn. */
  start(follow: boolean): void {
    this.reading = true;
    this.following = follow;
    if (follow || !this.state.loaded) void this.sync();
  }

  stop(): void {
    this.reading = false;
    this.following = false;
    this.halt();
  }

  /* Drops the held history and, while reading, reads it again from seq 0. */
  reload(): void {
    this.halt();
    this.held.clear();
    this.cursor = 0;
    this.epoch = null;
    this.failures = 0;
    this.publish(UNREAD);
    if (this.reading) void this.sync();
  }

  /* Reloads when the row's flag turns true. The first known value only
     records it, and null, before the row loads, says nothing. */
  noteRecordsDeleted(deleted: boolean | null): void {
    if (deleted === null) return;
    const before = this.recordsDeleted;
    this.recordsDeleted = deleted;
    if (before === false && deleted) this.reload();
  }

  /* Records where the window's newest snapshot read the store. A 404 that
     came before the window's first read of the store listens from it now. */
  notePosition(epoch: number, seq: number): void {
    const first = this.position === null;
    if (this.position?.epoch === epoch) this.heard(epoch, seq);
    else this.position = { epoch, seq };
    if (first && this.state.unavailable && this.reads === null && this.stream === null) this.listen();
  }

  /* Moves the position forward to `seq`, within `epoch` only. */
  private heard(epoch: number, seq: number): void {
    if (this.position?.epoch === epoch) this.position = { epoch, seq: Math.max(this.position.seq, seq) };
  }

  private publish(next: SessionEventsState): void {
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  private events(): SessionEvent[] {
    return [...this.held.values()].sort((left, right) => left.seq - right.seq);
  }

  /* Ends the read out, the stream and the read again after a failure. */
  private halt(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.reads?.abort();
    this.reads = null;
    this.closeStream();
  }

  private closeStream(): void {
    this.stream?.close();
    this.stream = null;
  }

  private async sync(): Promise<void> {
    this.halt();
    const reads = new AbortController();
    this.reads = reads;
    try {
      const epoch = await this.readPages(reads);
      if (epoch === null) return;
      this.reads = null;
      this.publish({ events: this.events(), loaded: true, error: false, unavailable: false, syncedAt: Date.now() });
      if (this.following) this.openStream(epoch);
    } catch {
      if (this.reads !== reads) return;
      this.reads = null;
      this.fail();
    }
  }

  /* Reads the pages after the held seq until `more` is false, and answers
     the store's epoch; null once `reads` was replaced or the route is missing. */
  private async readPages(reads: AbortController): Promise<number | null> {
    let after = this.cursor;
    for (;;) {
      const read = await readFactoryRoute(sessionEventsRoute(this.sessionId, after), reads.signal);
      if (this.reads !== reads) return null;
      if (read.kind === 'missing') {
        this.reads = null;
        this.publish({ ...UNREAD, unavailable: true });
        this.listen();
        return null;
      }
      const page = parseSessionEventsPage(read.body);
      if (this.epoch !== null && (page.epoch !== this.epoch || page.as_of_seq < this.cursor)) {
        /* Another store, as after a restore: what this view holds is gone or renumbered. */
        this.held.clear();
        this.cursor = 0;
        this.epoch = page.epoch;
        after = 0;
        continue;
      }
      this.epoch = page.epoch;
      for (const event of page.items) this.held.set(event.seq, event);
      if (!page.more) {
        this.cursor = Math.max(this.cursor, page.as_of_seq);
        return page.epoch;
      }
      after = page.items[page.items.length - 1].seq;
    }
  }

  /* Opens the stream from `epoch:after`. A closed stream hears nothing more
     from the hub, so a handler here always speaks for the stream the feed
     holds. A stream that opens ends the failures in a row. */
  private attach(epoch: number, after: number): FactoryStream {
    const stream = openFactoryStream(epoch, after);
    this.stream = stream;
    stream.onopen = () => { this.failures = 0; };
    stream.onerror = () => this.fail();
    return stream;
  }

  private openStream(epoch: number): void {
    const stream = this.attach(epoch, this.cursor);
    stream.addEventListener('factory-event', message => {
      const frame = readSessionFrame(message.data, this.sessionId);
      if (frame.kind === 'malformed') {
        this.fail();
        return;
      }
      if (frame.kind === 'other') {
        if (frame.seq !== null) this.cursor = Math.max(this.cursor, frame.seq);
        return;
      }
      this.held.set(frame.event.seq, frame.event);
      this.cursor = Math.max(this.cursor, frame.event.seq);
      this.publish({ ...this.state, events: this.events() });
    });
  }

  /* After a 404, while following, waits on the stream from the window's last
     read of the store for a frame of this session's, of any kind, and then
     reads again. With no read of the store yet, it waits for the first
     (notePosition). A frame it can't read names no session, so it waits on. */
  private listen(): void {
    const position = this.position;
    if (!this.following || position === null) return;
    const stream = this.attach(position.epoch, position.seq);
    stream.addEventListener('factory-event', message => {
      const frame = readSessionFrame(message.data, this.sessionId);
      if (frame.kind === 'malformed') return;
      const seq = frame.kind === 'event' ? frame.event.seq : frame.seq;
      if (seq !== null) this.heard(position.epoch, seq);
      if (frame.kind === 'event' || frame.own) void this.sync();
    });
  }

  /* Only a read or the stream fails, and halt() ends both, so this runs
     only while reading. It reads again only while following. */
  private fail(): void {
    this.closeStream();
    /* A history the stream kept current was current until now. */
    const syncedAt = this.state.loaded && !this.state.error ? Date.now() : this.state.syncedAt;
    this.publish({ ...this.state, error: true, syncedAt });
    if (!this.following) return;
    const wait = Math.min(SESSION_EVENTS_RETRY_MS * 2 ** this.failures, SESSION_EVENTS_RETRY_MAX_MS);
    this.failures += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.sync();
    }, wait);
  }
}

export interface SessionEventsOptions {
  /* The Chat is the page's visible section. */
  active: boolean;
  /* The agent row's records_deleted; null before the row loads. */
  recordsDeleted: boolean | null;
  /* Where the window's last snapshot read the store; null before it loads. */
  store: StorePosition | null;
}

/** `sessionId`'s chat history, read while `active`, and followed while the app shows too. */
export function useSessionEvents(sessionId: string, { active, recordsDeleted, store }: SessionEventsOptions): SessionEvents {
  const [feed, setFeed] = useState(() => new SessionEventsFeed(sessionId));
  if (feed.sessionId !== sessionId) setFeed(new SessionEventsFeed(sessionId));
  const visible = useAppVisible();
  useEffect(() => {
    if (!active) return;
    feed.start(visible);
    return () => feed.stop();
  }, [feed, active, visible]);
  useEffect(() => { feed.noteRecordsDeleted(recordsDeleted); }, [feed, recordsDeleted]);
  const storeEpoch = store?.epoch ?? null;
  const storeSeq = store?.as_of_seq ?? null;
  useEffect(() => {
    if (storeEpoch !== null && storeSeq !== null) feed.notePosition(storeEpoch, storeSeq);
  }, [feed, storeEpoch, storeSeq]);
  useEffect(() => onRecordsDelete(scope => {
    if (deletesSession(scope, feed.sessionId)) feed.reload();
  }), [feed]);
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot);
  return { ...state, retry: feed.retry };
}
