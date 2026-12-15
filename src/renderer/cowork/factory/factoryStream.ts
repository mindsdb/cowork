/*
 * One `GET /api/v1/factory/stream` per window, shared by the views that
 * follow the factory store: the Inbox (inbox/useFactoryInbox.ts) and the ask
 * cards (asks/useFactoryAsks.ts). Each view opens a FactoryStream from its
 * own cursor and uses it as it would an EventSource.
 *
 * A view joins the open stream when that stream is on the view's epoch and
 * hasn't passed the view's cursor, and then gets only the frames after its
 * cursor. Otherwise it gets a stream of its own, so no view ever misses a
 * frame. When the shared stream fails, every view on it gets `onerror` and
 * reconnects from its own cursor, as it would from its own EventSource.
 */
import { BASE } from '../api';

/* Event kinds that read no Inbox snapshot again (useFactoryAsks): a model
   request's telemetry, which changes only an agent's costs, and a tray
   send's change, which a Library page follows from its own stream
   (useLibraryPages) and the window's open sends follow from this one
   (openTraySends.ts, through followFactoryEvents), and a text send
   record's change, which Chat and the coordinator's panel follow
   (useSendRecords, through followFactoryEvents), and a comment on a to-do,
   which changes no Inbox field and which the to-do's page follows (TodoPage,
   through followFactoryEvents). The stream itself hands every frame to each
   view that listens. A view that shows costs follows the telemetry through
   useFactoryAsks' followUsage. */
export const IGNORED_FRAME_KINDS: ReadonlySet<string> = new Set([
  'usage.request', 'tray_send.changed', 'send_record.changed', 'work_item.comment_added',
]);

type FrameListener = (event: MessageEvent<string>) => void;
type FrameKind = 'factory-event' | 'factory-state-changed';
const FRAME_KINDS: readonly FrameKind[] = ['factory-event', 'factory-state-changed'];

function frameSeq(event: MessageEvent<string>): number | undefined {
  try {
    const seq: unknown = JSON.parse(event.data)?.seq;
    return typeof seq === 'number' && Number.isSafeInteger(seq) ? seq : undefined;
  } catch {
    return undefined;
  }
}

/** The parts of an EventSource a factory view uses. */
export class FactoryStream {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly listeners: Record<FrameKind, Set<FrameListener>> = {
    'factory-event': new Set(), 'factory-state-changed': new Set(),
  };

  constructor(private readonly hub: StreamHub, readonly after: number) {}

  addEventListener(kind: FrameKind, listener: FrameListener): void {
    this.listeners[kind].add(listener);
  }

  close(): void {
    this.hub.detach(this);
  }

  /* A frame without a readable seq still reaches the view, which decides
     what a malformed frame means. */
  deliver(kind: FrameKind, event: MessageEvent<string>): void {
    if (kind === 'factory-event') {
      const seq = frameSeq(event);
      if (seq !== undefined && seq <= this.after) return;
    }
    for (const listener of this.listeners[kind]) listener(event);
  }
}

class StreamHub {
  private readonly source: EventSource;
  private readonly views = new Set<FactoryStream>();
  private opened = false;
  private failed = false;
  /* The newest seq the stream has carried; a view whose cursor is older
     would miss the frames in between, so it can't join. */
  private newest: number;

  constructor(readonly epoch: number, after: number) {
    this.newest = after;
    this.source = new EventSource(BASE + '/factory/stream?after=' + encodeURIComponent(epoch + ':' + after));
    this.source.onopen = () => {
      this.opened = true;
      for (const view of [...this.views]) view.onopen?.();
    };
    this.source.onerror = () => this.fail();
    for (const kind of FRAME_KINDS) {
      this.source.addEventListener(kind, event => {
        const message = event as MessageEvent<string>;
        const seq = kind === 'factory-event' ? frameSeq(message) : undefined;
        if (seq !== undefined) this.newest = Math.max(this.newest, seq);
        for (const view of [...this.views]) view.deliver(kind, message);
      });
    }
  }

  get empty(): boolean {
    return this.views.size === 0;
  }

  accepts(epoch: number, after: number): boolean {
    return !this.failed && epoch === this.epoch && after >= this.newest;
  }

  attach(after: number): FactoryStream {
    const view = new FactoryStream(this, after);
    this.views.add(view);
    /* The view sets its handlers after this returns. */
    if (this.opened) queueMicrotask(() => { if (this.views.has(view)) view.onopen?.(); });
    return view;
  }

  detach(view: FactoryStream): void {
    if (!this.views.delete(view) || !this.empty) return;
    this.source.close();
    if (shared === this) shared = null;
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.source.close();
    if (shared === this) shared = null;
    for (const view of [...this.views]) view.onerror?.();
  }
}

let shared: StreamHub | null = null;

/** Follow the store's events after `epoch:after`, sharing the window's stream when it can. */
export function openFactoryStream(epoch: number, after: number): FactoryStream {
  if (shared?.accepts(epoch, after)) return shared.attach(after);
  const hub = new StreamHub(epoch, after);
  if (!shared || shared.empty) shared = hub;
  return hub.attach(after);
}
