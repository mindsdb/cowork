/*
 * The records of one box's text sends to a session that still show after
 * their typing: Working (`read`) and the two that wait on the user
 * (SEND_RECORD_RETRY_STATES). A `written` record waits for its prompt and
 * shows nothing of its own yet, and an `answered` one gives way to its
 * reply, which the box shows as it shows any reply. The hook reads the
 * session's records list, and reads it again on each `send_record.changed`
 * frame for the session.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SendBox, SendRecordRow, SendRecordState } from '../../../../shared/factory-contract';
import { followFactoryEvents } from '../followFactoryEvents';
import { listSendRecords } from './sendRecords';

export const SEND_RECORD_CHANGED = 'send_record.changed';

/* The record states a box draws a line for. */
export const SHOWN_RECORD_STATES: ReadonlySet<SendRecordState> = new Set(['read', 'needs_attention', 'finished_unanswered']);

export interface SendRecordsView {
  records: readonly SendRecordRow[];
  /* When the last list read landed, or null before one did. */
  loadedAt: number | null;
  /* False while the stream reconnects, so the records may be behind. */
  live: boolean;
  /* Reads the list again, as after an action whose event may come later. */
  reread: () => void;
}

interface Listing {
  key: string;
  records: readonly SendRecordRow[];
  loadedAt: number;
}

export function useSendRecords(sessionId: string | null, box: SendBox): SendRecordsView {
  const key = JSON.stringify([sessionId, box]);
  const [listing, setListing] = useState<Listing | null>(null);
  const [live, setLive] = useState(true);
  const reading = useRef<() => void>(() => {});

  useEffect(() => {
    if (!sessionId) return undefined;
    const controller = new AbortController();
    let busy = false;
    let dirty = false;
    /* One read at a time, so an older answer never lands after a newer one. */
    async function read() {
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        do {
          dirty = false;
          try {
            const rows = await listSendRecords(sessionId!, controller.signal);
            if (controller.signal.aborted) return;
            setListing({ key, records: rows.filter(row => row.box === box && SHOWN_RECORD_STATES.has(row.state)), loadedAt: Date.now() });
          } catch {
            /* The records shown stay until a read answers. */
            if (controller.signal.aborted) return;
          }
        } while (dirty);
      } finally {
        busy = false;
      }
    }
    reading.current = () => { void read(); };
    const stop = followFactoryEvents({
      kinds: new Set([SEND_RECORD_CHANGED]),
      read: () => { void read(); },
      onFrame: frame => { if (frame.sessionId === null || frame.sessionId === sessionId) void read(); },
      onLive: setLive,
    });
    return () => {
      controller.abort();
      stop();
      reading.current = () => {};
      setLive(true);
    };
  }, [key, sessionId, box]);

  const reread = useCallback(() => reading.current(), []);
  const current = listing?.key === key ? listing : null;
  return { records: current?.records ?? [], loadedAt: current?.loadedAt ?? null, live, reread };
}
