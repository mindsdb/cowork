import { diagnostic } from '../../shared/diagnostics';
import { FACTORY_NOTIFIER_CURSOR_PATH, factoryStateQuery } from '../../shared/factory-contract';
import {
  isFactoryNotificationEvent, isFactoryNotificationSnapshot,
  type FactoryNotificationEvent, type FactoryNotificationSnapshot,
} from '../../shared/factory-notifications';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { isLoopbackUrl } from '../http-get';

export interface FactoryNotifierTarget {
  origin: string;
  storeKey: string;
  generation: string;
  headers: Record<string, string>;
}

export type ReadPreviousFactoryEvents = (visit: (event: FactoryNotificationEvent) => void) => Promise<void>;

interface NotifierStreamOptions {
  target(): FactoryNotifierTarget | null;
  onSnapshot(snapshot: FactoryNotificationSnapshot, after: number): void;
  onEvent(event: FactoryNotificationEvent, readBefore: ReadPreviousFactoryEvents, projectLabel: () => Promise<string | undefined>): void | Promise<void>;
  refreshForEvent?(event: FactoryNotificationEvent, snapshot: FactoryNotificationSnapshot): boolean;
  onReset?(): void;
  fetch?: typeof fetch;
  retryMs?: number;
}

interface Cursor {
  epoch: number;
  last_notified_seq: number;
}

function cursor(value: unknown): Cursor {
  if (value && typeof value === 'object' && 'epoch' in value && 'last_notified_seq' in value
    && typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch >= 0
    && typeof value.last_notified_seq === 'number' && Number.isSafeInteger(value.last_notified_seq) && value.last_notified_seq >= 0) {
    return { epoch: value.epoch, last_notified_seq: value.last_notified_seq };
  }
  throw new Error('Invalid Factory notifier cursor');
}

/* The Factory sidecar sends UTF-8 SSE, including retry lines, comment heartbeats
   and snapshot invalidations without an event id. Only a blank line commits a
   frame: a broken connection can end midway through any field or code point. */
/* A quiet event checkpoints only every CHECKPOINT_BATCH events: a tool step's tool.used comes at every step of a turn, and
   a Codex tab's model_request.observed comes at the start and the end of every model request. */
export const quietEvents = new Set(['tool.used', 'usage.request', 'model_request.observed', 'turn.started', 'model.changed', 'effort.changed']);
const CHECKPOINT_BATCH = 64;

async function* frames(response: Response, signal: AbortSignal, needsCheckpoint = () => false) {
  if (!response.body || response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream') {
    throw new Error('Expected the Factory event stream');
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let buffer = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (!signal.aborted) {
      const read = reader.read();
      if (needsCheckpoint()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const idle = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 100); });
        const ready = await Promise.race([read, idle]).finally(() => clearTimeout(timer));
        if (ready === null) yield { kind: 'checkpoint', id: '', data: '' };
      }
      const chunk = await read;
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end: RegExpExecArray | null;
      while ((end = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, end.index).split(/\r?\n/);
        buffer = buffer.slice(end.index + end[0].length);
        let kind = '';
        let id = '';
        const data: string[] = [];
        for (const line of lines) {
          const colon = line.indexOf(':');
          if (colon < 1) continue;
          const value = line.slice(colon + 1).replace(/^ /, '');
          switch (line.slice(0, colon)) {
            case 'id': id = value; break;
            case 'event': kind = value; break;
            case 'data': data.push(value); break;
          }
        }
        if (kind) yield { kind, id, data: data.join('\n') };
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

export function startFactoryNotifierStream(options: NotifierStreamOptions) {
  let controller: AbortController | undefined;
  let writeController: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let following: Promise<void> = Promise.resolve();
  let drain: (() => Promise<void>) | undefined;
  let failureCount = 0;
  let stage = 'cursor_read';
  let store: string | undefined;
  let projectedEpoch: number | undefined;
  /* If the PUT's reply is lost, retry it before reading the next event. Keep
     this receipt through a sidecar restart, only for the same store/epoch. */
  let processed: Cursor | null = null;
  let checkpointPending = false;
  let processedStore: string | undefined;

  async function follow(target: FactoryNotifierTarget, signal: AbortSignal, writeSignal: AbortSignal) {
    function checkTarget(finishingWrite = false) {
      const current = options.target();
      if (!(stopped && finishingWrite && controller?.signal === signal)) signal.throwIfAborted();
      if (current?.storeKey !== target.storeKey || current.generation !== target.generation || current.origin !== target.origin) {
        throw new Error('Factory store changed');
      }
    }

    async function request(path: string, put?: Cursor, streamSignal = signal) {
      checkTarget(Boolean(put));
      const authorization = target.headers.Authorization;
      const proof = target.headers[WINDOW_PROOF_HEADER];
      if (!isLoopbackUrl(target.origin) || new URL(target.origin).origin !== target.origin
        || !target.origin.startsWith('http://') || !authorization || !proof) throw new Error('Factory sidecar unavailable');
      const streaming = path.startsWith('/api/v1/factory/stream?');
      const headers: Record<string, string> = { Authorization: authorization, Accept: streaming ? 'text/event-stream' : 'application/json' };
      if (put) {
        headers['Content-Type'] = 'application/json';
        headers[WINDOW_PROOF_HEADER] = proof;
        headers[FACTORY_SIGNED_IN_HEADER] = '1';
      }
      const response = await (options.fetch ?? fetch)(target.origin + path, {
        method: put ? 'PUT' : 'GET', headers, redirect: 'error',
        signal: streaming ? streamSignal : AbortSignal.any([put ? writeSignal : streamSignal, AbortSignal.timeout(10_000)]),
        body: put ? JSON.stringify(put) : undefined,
      });
      checkTarget(Boolean(put));
      return response;
    }

    async function readSnapshot() {
      stage = 'snapshot';
      /* A notification names its work item, a dropped one too, which the
         lean state leaves out unless asked. */
      const response = await request('/api/v1/factory/state' + factoryStateQuery(['dropped']));
      if (!response.ok) throw new Error('Factory snapshot unavailable');
      const snapshot: unknown = await response.json();
      checkTarget();
      if (!isFactoryNotificationSnapshot(snapshot)) throw new Error('Invalid Factory snapshot');
      return snapshot;
    }

    async function save(position: Cursor) {
      stage = 'cursor_write';
      const response = await request(FACTORY_NOTIFIER_CURSOR_PATH, position);
      if (!response.ok) throw new Error('Could not persist Factory cursor');
      const receipt = cursor(await response.json());
      checkTarget(true);
      if (receipt.epoch !== position.epoch || receipt.last_notified_seq < position.last_notified_seq) {
        throw new Error('Factory cursor write was not acknowledged');
      }
      if (processed?.epoch === receipt.epoch && processed.last_notified_seq <= receipt.last_notified_seq) checkpointPending = false;
      failureCount = 0;
      return receipt;
    }

    // Install the new writer before awaiting the reconnect handshake. A quit
    // here still owns the previous delivery, even if its first PUT failed.
    drain = async () => {
      if (checkpointPending && processed && processedStore === target.storeKey) await save(processed);
    };
    stage = 'cursor_read';
    const response = await request(FACTORY_NOTIFIER_CURSOR_PATH);
    if (!response.ok) throw new Error('Factory cursor unavailable');
    const body: unknown = await response.json();
    const saved = body === null ? null : cursor(body);
    let snapshot = await readSnapshot();
    if (projectedEpoch !== undefined && projectedEpoch !== snapshot.epoch) options.onReset?.();
    projectedEpoch = snapshot.epoch;
    let position: Cursor;
    if (saved?.epoch !== snapshot.epoch || saved.last_notified_seq > snapshot.as_of_seq) {
      /* A transient failure of the very first write must not move the
         baseline over asks that arrived while the write was retried. */
      if (!processed || processed.epoch !== snapshot.epoch || processed.last_notified_seq > snapshot.as_of_seq) {
        processed = { epoch: snapshot.epoch, last_notified_seq: snapshot.as_of_seq };
      }
      position = await save(processed);
    } else if (processed?.epoch === saved.epoch && processed.last_notified_seq > saved.last_notified_seq
      && processed.last_notified_seq <= snapshot.as_of_seq) {
      position = await save(processed);
    } else {
      position = saved;
    }
    checkTarget();
    processed = position;
    options.onSnapshot(snapshot, position.last_notified_seq);
    stage = 'subscribe';
    const stream = await request('/api/v1/factory/stream?after=' + encodeURIComponent(position.epoch + ':' + position.last_notified_seq));
    /* A stale cursor, a disconnected sidecar, and EOF all restart with a new
       snapshot. Its epoch tells us whether to resume or silently rebaseline. */
    if (!stream.ok) throw new Error('Factory stream unavailable');
    async function updateSnapshot() {
      const latest = await readSnapshot();
      if (latest.epoch !== position.epoch) throw new Error('Factory stream epoch changed');
      snapshot = latest;
      options.onSnapshot(snapshot, position.last_notified_seq);
    }
    function parseEvent(data: string, id: string): FactoryNotificationEvent {
      const event: unknown = JSON.parse(data);
      if (!isFactoryNotificationEvent(event) || id !== position.epoch + ':' + event.seq) {
        throw new Error('Invalid Factory event');
      }
      return event;
    }

    /* A cold restart can find the snapshot ahead of the stored delivery
       cursor. A failing CI frame alone cannot tell whether only the list of
       failing checks changed. Read history only if the consumer needs that
       distinction, stopping at the frame already present on the live stream. */
    async function readBefore(seq: number, visit: (event: FactoryNotificationEvent) => void) {
      const idle = new AbortController();
      const deadline = AbortSignal.any([signal, idle.signal]);
      /* Limit time without progress. A healthy long history need not finish
         in one timeout, and a restored stream cannot leave the read hanging. */
      const timeout = setTimeout(() => idle.abort(), 30_000);
      try {
        const history = await request('/api/v1/factory/stream?after=' + encodeURIComponent(position.epoch + ':0'), undefined, deadline);
        if (!history.ok) throw new Error('Factory history unavailable');
        for await (const frame of frames(history, deadline)) {
          checkTarget();
          if (frame.kind !== 'factory-event') continue;
          const earlier = parseEvent(frame.data, frame.id);
          if (earlier.seq >= seq) return;
          timeout.refresh();
          visit(earlier);
        }
        throw new Error('Factory history ended before the current event');
      } finally {
        clearTimeout(timeout);
        idle.abort();
      }
    }

    async function projectLabel(event: FactoryNotificationEvent): Promise<string | undefined> {
      if (event.work_item_id || snapshot.sessions.some(row => row.session_id === event.session_id && row.work_item_id)) return;
      // ProjectResponse.display_label is the sidecar's visible label (including
      // the organization prefix). Use the same authenticated, store-bound GET
      // as the Factory reads, only when a coordinator actually needs its title.
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(1_000)]);
        const response = await request('/api/v1/projects/', undefined, deadline);
        if (!response.ok) return;
        const rows: unknown = await response.json();
        checkTarget();
        const row: unknown = Array.isArray(rows) ? rows.find(row => row?.id === event.project_id) : null;
        if (row && typeof row === 'object') {
          if ('display_label' in row && typeof row.display_label === 'string' && row.display_label) return row.display_label;
          if ('display_name' in row && typeof row.display_name === 'string' && row.display_name) return row.display_name;
          if ('name' in row && typeof row.name === 'string') return row.name || undefined;
        }
      } catch {
        // A failed label read may fall back to the project ID. A switched
        // store must abort the event instead of showing the old store's ask.
        checkTarget();
      }
    }

    let durable = position.last_notified_seq;
    const pending = () => position.last_notified_seq > durable;
    async function flush() {
      if (!pending()) return;
      position = await save(position);
      durable = position.last_notified_seq;
    }
    for await (const frame of frames(stream, signal, pending)) {
      checkTarget();
      stage = 'event';
      if (frame.kind === 'checkpoint') {
        await flush();
      } else if (frame.kind === 'factory-state-changed') {
        await updateSnapshot();
      } else if (frame.kind === 'factory-event') {
        const event = parseEvent(frame.data, frame.id);
        if (event.seq <= position.last_notified_seq) continue;
        /* The event contains a bounded preview. Its projection identifies the
           exact opening and whether it is still waiting for the user. */
        if (event.seq > snapshot.as_of_seq && (event.kind === 'ask.opened' || options.refreshForEvent?.(event, snapshot))) {
          await updateSnapshot();
          if (event.seq > snapshot.as_of_seq) throw new Error('Factory snapshot predates event');
        }
        await options.onEvent(event, visit => readBefore(event.seq, visit), () => projectLabel(event));
        checkTarget(true);
        processed = { epoch: position.epoch, last_notified_seq: event.seq };
        checkpointPending = true;
        position = processed;
        if (!quietEvents.has(event.kind) || position.last_notified_seq - durable >= CHECKPOINT_BATCH) await flush();
      }
    }
    await flush();
    if (!signal.aborted) {
      stage = 'stream_ended';
      throw new Error('Factory event stream ended');
    }
  }

  function refresh() {
    if (stopped) return;
    clearTimeout(retry);
    controller?.abort();
    writeController?.abort();
    controller = undefined;
    drain = undefined;
    const target = options.target();
    if (target?.storeKey !== store) {
      if (store !== undefined) options.onReset?.();
      store = target?.storeKey;
      projectedEpoch = undefined;
      failureCount = 0;
    }
    if (!target) return;
    if (processedStore !== target.storeKey) {
      processedStore = target.storeKey;
      processed = null;
      checkpointPending = false;
    }
    const current = new AbortController();
    controller = current;
    writeController = new AbortController();
    following = follow(target, current.signal, writeController.signal).catch(() => {
      if (controller !== current || stopped) return;
      if (failureCount++ === 0) diagnostic('main.factory', 'WARNING', 'factory_notification_stream_retry_' + stage);
    }).finally(() => {
      current.abort();
      if (!stopped && controller === current) retry = setTimeout(refresh,
        Math.min(30_000, (options.retryMs ?? 1_000) * 2 ** Math.min(5, Math.max(0, failureCount - 1))));
    });
  }

  refresh();
  return {
    refresh,
    async stop() {
      stopped = true;
      clearTimeout(retry);
      controller?.abort();
      await following;
      // Stop reads immediately, but keep the sidecar alive to acknowledge a
      // delivered banner or the last partial batch of quiet events.
      try { await drain?.(); }
      catch { diagnostic('main.factory', 'WARNING', 'factory_notification_cursor_drain_failed'); }
    },
  };
}
