/*
 * Follows a few event kinds of the factory's stream for a view that keeps a
 * list of its own, such as the window's open tray sends or a session's send
 * records. It reads the store's cursor, joins the window's shared stream
 * from it (openFactoryStream), and asks the view to read its list at the
 * start, each time the stream opens and each time the store changes under
 * it, so a change between the list read and the stream's first frame is
 * never missed. Each frame of the named kinds goes to `onFrame`. A failed
 * stream or cursor read tries again after RECONNECT_MS, and the view keeps
 * the list it holds meanwhile.
 */
import { openFactoryStream, type FactoryStream } from './factoryStream';
import { readCursor } from './library/pages';

export const RECONNECT_MS = 1_000;

/* The parts of an event frame these views read: its kind, and the session,
   work item and data its envelope names. */
export interface FollowedFrame {
  readonly kind: string;
  readonly sessionId: string | null;
  readonly workItemId: string | null;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface FollowFactoryEvents {
  readonly kinds: ReadonlySet<string>;
  /* Reads the view's list again. */
  readonly read: () => void;
  readonly onFrame: (frame: FollowedFrame) => void;
  /* Hears true each time the stream opens, and false when it fails, while
     the view's list may fall behind. */
  readonly onLive?: (live: boolean) => void;
}

function frameOf(message: string): FollowedFrame | null {
  try {
    const frame: unknown = JSON.parse(message);
    if (typeof frame !== 'object' || frame === null) return null;
    const { kind, session_id: sessionId, work_item_id: workItemId, data } = frame as Record<string, unknown>;
    if (typeof kind !== 'string') return null;
    return {
      kind,
      sessionId: typeof sessionId === 'string' ? sessionId : null,
      workItemId: typeof workItemId === 'string' ? workItemId : null,
      data: typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : {},
    };
  } catch {
    return null;
  }
}

/** Starts following; the returned function stops it. */
export function followFactoryEvents({ kinds, read, onFrame, onLive }: FollowFactoryEvents): () => void {
  const controller = new AbortController();
  let stream: FactoryStream | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function reconnect() {
    if (!controller.signal.aborted) onLive?.(false);
    stream?.close();
    stream = undefined;
    if (controller.signal.aborted || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, RECONNECT_MS);
  }

  async function connect() {
    let cursor;
    try {
      cursor = await readCursor(controller.signal);
    } catch {
      reconnect();
      return;
    }
    if (controller.signal.aborted) return;
    read();
    const source = openFactoryStream(cursor.epoch, cursor.as_of_seq);
    stream = source;
    source.onopen = () => {
      if (stream !== source) return;
      onLive?.(true);
      read();
    };
    source.onerror = () => { if (stream === source) reconnect(); };
    source.addEventListener('factory-state-changed', () => { if (stream === source) read(); });
    source.addEventListener('factory-event', event => {
      if (stream !== source) return;
      const frame = frameOf(event.data);
      if (frame && kinds.has(frame.kind)) onFrame(frame);
    });
  }

  void connect();
  return () => {
    controller.abort();
    clearTimeout(retry);
    retry = undefined;
    stream?.close();
    stream = undefined;
  };
}
