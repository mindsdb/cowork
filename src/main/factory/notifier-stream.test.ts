import { afterEach, describe, expect, it, vi } from 'vitest';
import { FACTORY_NOTIFIER_CURSOR_PATH } from '../../shared/factory-contract';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { startFactoryNotifierStream, type FactoryNotifierTarget } from './notifier-stream';

const target: FactoryNotifierTarget = {
  origin: 'http://127.0.0.1:26866', storeKey: 'one', generation: 'first',
  headers: { Authorization: 'Bearer test-token', [WINDOW_PROOF_HEADER]: 'window-proof', 'X-Other-Secret': 'other' },
};
const at = '2026-12-04T15:04:05.678Z';
const cleanup: (() => void)[] = [];
afterEach(() => { for (const stop of cleanup.splice(0)) stop(); });

function event(seq: number, kind = 'turn.end') {
  return { seq, kind, project_id: 'project', work_item_id: 'item', session_id: 'agent', at, data: {} };
}
function frame(epoch: number, seq: number, kind?: string) {
  return 'id: ' + epoch + ':' + seq + '\nevent: factory-event\ndata: ' + JSON.stringify(event(seq, kind)) + '\n\n';
}
function wait(check: () => void) {
  return vi.waitFor(check, { timeout: 4_000, interval: 5 });
}

function sidecar() {
  const db = {
    cursor: null as {epoch: number; last_notified_seq: number} | null,
    snapshot: { epoch: 101, as_of_seq: 2, open_asks: [], sessions: [], work_items: [] },
  };
  const requests: { url: URL; method: string; headers: Headers; redirect: RequestRedirect | undefined }[] = [];
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const fault = {
    refuseNextPut: false,
    beforeWrite: null as ((signal: AbortSignal) => Promise<void>) | null,
    onSubscribe: null as (() => Response | null) | null,
    readCursor: null as (() => Promise<Response>) | null,
  };
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ url, method: init.method ?? 'GET', headers: new Headers(init.headers), redirect: init.redirect });
    if (url.pathname === FACTORY_NOTIFIER_CURSOR_PATH) {
      if (init.method === 'PUT') {
        if (fault.refuseNextPut) {
          fault.refuseNextPut = false;
          return new Response(null, { status: 503 });
        }
        await fault.beforeWrite?.(init.signal!);
        db.cursor = JSON.parse(String(init.body));
      } else if (fault.readCursor) return fault.readCursor();
      return Response.json(db.cursor);
    }
    /* Notifications name dropped work items too, which the lean state leaves out. */
    if (url.pathname === '/api/v1/factory/state') return url.search === '?include=dropped' ? Response.json(db.snapshot) : new Response(null, { status: 400 });
    if (url.pathname === '/api/v1/projects/') return Response.json([
      { id: 'project', name: 'team', display_name: 'Team Docs', display_label: 'org-Team Docs' },
      { id: 'another', display_label: 'Other team' },
    ]);
    if (url.pathname !== '/api/v1/factory/stream') throw new Error('Unexpected request: ' + url.pathname);
    const refusal = fault.onSubscribe?.();
    if (refusal) return refusal;
    const body = new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  };
  let current: FactoryNotifierTarget | null = target;
  const onEvent = vi.fn();
  const onSnapshot = vi.fn();
  const onReset = vi.fn();
  function start() {
    const subscription = startFactoryNotifierStream({
      fetch, target: () => current, retryMs: 5, onEvent, onSnapshot, onReset,
    });
    cleanup.push(subscription.stop);
    return subscription;
  }
  function emit(text: string) {
    streams[streams.length - 1].enqueue(new TextEncoder().encode(text));
  }
  function setTarget(next: FactoryNotifierTarget | null) { current = next; }
  function afters() { return requests.filter(call => call.url.pathname.endsWith('/stream')).map(call => call.url.searchParams.get('after')); }
  return { db, requests, streams, fault, start, emit, afters, setTarget, onEvent, onSnapshot, onReset };
}

describe('Factory desktop notification delivery', () => {
  it('resolves the visible coordinator project label from the active sidecar with a read-only request', async () => {
    const server = sidecar();
    const label = vi.fn();
    server.onEvent.mockImplementation(async (_event, _history, projectLabel) => label(await projectLabel()));
    server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    server.db.snapshot.as_of_seq = 3;
    const ask = { ...event(3, 'ask.opened'), work_item_id: null };
    server.emit('id: 101:3\nevent: factory-event\ndata: ' + JSON.stringify(ask) + '\n\n');
    await wait(() => expect(label).toHaveBeenCalledWith('org-Team Docs'));
    const request = server.requests.find(call => call.url.pathname === '/api/v1/projects/');
    expect(request?.headers.get('Authorization')).toBe('Bearer test-token');
    expect(request?.headers.has(WINDOW_PROOF_HEADER)).toBe(false);
    expect(request?.redirect).toBe('error');
    server.emit(frame(101, 4));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(4));
    expect(label).toHaveBeenLastCalledWith(undefined);
    expect(server.requests.filter(call => call.url.pathname === '/api/v1/projects/')).toHaveLength(1);
  });

  it('silently seeds the cursor, keeps frame order, and reads the projection before delivering a new ask', async () => {
    const server = sidecar();
    const stream = server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    expect(server.db.cursor).toEqual({ epoch: 101, last_notified_seq: 2 });
    expect(server.onEvent).not.toHaveBeenCalled();
    const received: string[] = [];
    server.onSnapshot.mockImplementation(value => received.push('snapshot:' + value.as_of_seq));
    server.onEvent.mockImplementation(value => received.push('event:' + value.seq));
    server.db.snapshot.as_of_seq = 3;
    const split = frame(101, 3, 'ask.opened').replaceAll('\n', '\r\n');
    server.emit('retry: 1000\r\n\r\n: heartbeat\r\n\r\n' + split.slice(0, -3));
    server.emit(split.slice(-3));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(3));
    server.db.snapshot.as_of_seq = 5;
    server.emit('event: factory-state-changed\ndata: {}\n\n' + frame(101, 3) + frame(101, 4) + frame(101, 5));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(5));
    expect(received).toEqual(['snapshot:3', 'event:3', 'snapshot:5', 'event:4', 'event:5']);
    expect(server.afters()).toEqual(['101:2']);
    for (const call of server.requests) {
      expect(call.redirect).toBe('error');
      expect(call.url.origin).toBe(target.origin);
      expect(call.headers.get('Authorization')).toBe('Bearer test-token');
      expect(call.headers.get(WINDOW_PROOF_HEADER)).toBe(call.method === 'PUT' ? 'window-proof' : null);
      expect(call.headers.get(FACTORY_SIGNED_IN_HEADER)).toBe(call.method === 'PUT' ? '1' : null);
      expect(call.headers.has('X-Other-Secret')).toBe(false);
    }
    stream.stop();
  });

  it('resumes at the durable sequence after a drop, a sidecar restart, and a fresh desktop start', async () => {
    const server = sidecar();
    server.db.cursor = { epoch: 101, last_notified_seq: 1 };
    const first = server.start();
    await wait(() => expect(server.afters()).toEqual(['101:1']));
    server.emit(frame(101, 2));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(2));
    server.streams[0].close();
    server.db.snapshot.as_of_seq = 3;
    await wait(() => expect(server.afters()).toEqual(['101:1', '101:2']));
    server.emit(frame(101, 3));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(3));
    server.setTarget({ ...target, generation: 'restarted' });
    first.refresh();
    await wait(() => expect(server.afters().at(-1)).toBe('101:3'));
    first.stop();
    server.start();
    await wait(() => expect(server.afters()).toEqual(['101:1', '101:2', '101:3', '101:3']));
    expect(server.onEvent.mock.calls.map(([value]) => value.seq)).toEqual([2, 3]);
  });

  it('retries the cursor write without redisplaying an event when its PUT failed', async () => {
    const server = sidecar();
    server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    server.fault.refuseNextPut = true;
    server.db.snapshot.as_of_seq = 3;
    server.emit(frame(101, 3));
    await wait(() => expect(server.streams).toHaveLength(2));
    expect(server.db.cursor?.last_notified_seq).toBe(3);
    expect(server.afters()).toEqual(['101:2', '101:3']);
    expect(server.onEvent).toHaveBeenCalledTimes(1);
  });

  it('finishes a delivered ask checkpoint before an orderly quit and resumes past it', async () => {
    const server = sidecar();
    server.db.cursor = { epoch: 101, last_notified_seq: 2 };
    const first = server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    let release!: () => void;
    let saving: AbortSignal | undefined;
    server.fault.beforeWrite = signal => new Promise(resolve => { saving = signal; release = resolve; });
    server.db.snapshot.as_of_seq = 3;
    server.emit(frame(101, 3, 'ask.opened'));
    await wait(() => expect(saving).toBeDefined());
    const quit = first.stop();
    expect(saving!.aborted).toBe(false);
    release();
    await quit;
    expect(server.db.cursor.last_notified_seq).toBe(3);
    server.start();
    await wait(() => expect(server.afters()).toEqual(['101:2', '101:3']));
    expect(server.onEvent).toHaveBeenCalledOnce();
  });

  it('saves a delivered receipt when quit interrupts the reconnect after a refused PUT', async () => {
    const server = sidecar();
    server.db.cursor = { epoch: 101, last_notified_seq: 2 };
    const first = server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    server.db.snapshot.as_of_seq = 3;
    server.fault.refuseNextPut = true;
    let resume!: (value: Response) => void;
    server.fault.readCursor = () => new Promise(resolve => { resume = resolve; });
    server.emit(frame(101, 3, 'ask.opened'));
    await wait(() => expect(resume).toBeDefined());
    const quit = first.stop();
    resume(Response.json(server.db.cursor));
    await quit;
    expect(server.db.cursor.last_notified_seq).toBe(3);
    server.fault.readCursor = null;
    server.start();
    await wait(() => expect(server.afters()).toEqual(['101:2', '101:3']));
    expect(server.onEvent).toHaveBeenCalledOnce();
  });

  it('coalesces quiet frames, tool steps among them, and checkpoints the final partial batch at quit', async () => {
    const server = sidecar();
    const first = server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    server.db.snapshot.as_of_seq = 102;
    server.emit(Array.from({ length: 100 }, (_, i) => frame(101, i + 3, i % 2 ? 'usage.request' : 'tool.used')).join(''));
    await wait(() => expect(server.onEvent).toHaveBeenCalledTimes(100));
    await first.stop();
    expect(server.db.cursor?.last_notified_seq).toBe(102);
    expect(server.requests.filter(request => request.method === 'PUT')).toHaveLength(3);
  });

  /* A Codex tab streams a model_request.observed at the start and the end of
     each model request; a tool.requested opens an ask, so it saves at once. */
  it('batches a Codex tab’s model requests and saves at once for its tool.requested', async () => {
    const server = sidecar();
    const first = server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    const puts = () => server.requests.filter(request => request.method === 'PUT');
    expect(puts()).toHaveLength(1);
    server.emit(Array.from({ length: 10 }, (_, i) => frame(101, i + 3, 'model_request.observed')).join(''));
    await wait(() => expect(server.onEvent).toHaveBeenCalledTimes(10));
    expect(puts()).toHaveLength(1);
    server.emit(frame(101, 13, 'tool.requested'));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(13));
    expect(puts()).toHaveLength(2);
    await first.stop();
    expect(puts()).toHaveLength(2);
  });

  it('does not move the first-start baseline over events that arrive while its first PUT is retried', async () => {
    const server = sidecar();
    server.fault.refuseNextPut = true;
    let reads = 0;
    server.fault.readCursor = async () => {
      if (++reads === 2) server.db.snapshot.as_of_seq = 3;
      return Response.json(server.db.cursor);
    };
    server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    expect(server.afters()).toEqual(['101:2']);
    server.emit(frame(101, 3));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(3));
    expect(server.onEvent).toHaveBeenCalledOnce();
  });

  it('recovers a stale cursor by silently adopting the restored snapshot and only delivers new events', async () => {
    const server = sidecar();
    server.db.cursor = { epoch: 101, last_notified_seq: 2 };
    server.fault.onSubscribe = () => {
      server.fault.onSubscribe = null;
      server.db.snapshot = { ...server.db.snapshot, epoch: 200, as_of_seq: 1 };
      return Response.json({ error: 'cursor_stale' }, { status: 409 });
    };
    server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    expect(server.onEvent).not.toHaveBeenCalled();
    expect(server.onReset).toHaveBeenCalledOnce();
    expect(server.afters()).toEqual(['101:2', '200:1']);
    expect(server.db.cursor).toEqual({ epoch: 200, last_notified_seq: 1 });
    server.db.snapshot.as_of_seq = 2;
    server.emit(frame(200, 2));
    await wait(() => expect(server.db.cursor?.last_notified_seq).toBe(2));
    expect(server.onEvent).toHaveBeenCalledOnce();
  });

  it.each([
    'id: 101:3\nevent: factory-event\ndata: broken JSON\n\n',
    'id: 102:3\nevent: factory-event\ndata: ' + JSON.stringify(event(3)) + '\n\n',
    'id: 101:3\nevent: factory-event\ndata: {"seq":3}\n\n',
  ])('resumes from the last good event after a malformed frame', async malformed => {
    const server = sidecar();
    server.start();
    await wait(() => expect(server.streams).toHaveLength(1));
    server.emit(malformed + frame(101, 4));
    await wait(() => expect(server.streams).toHaveLength(2));
    expect(server.onEvent).not.toHaveBeenCalled();
    expect(server.afters()).toEqual(['101:2', '101:2']);
  });

  it('stays dormant without a local target and discards a stale callback after a store switch', async () => {
    const server = sidecar();
    server.setTarget(null);
    const subscription = server.start();
    expect(server.requests).toHaveLength(0);
    server.setTarget({ ...target, origin: 'https://outside.example' });
    subscription.refresh();
    expect(server.requests).toHaveLength(0);
    let droppedRead!: (response: Response) => void;
    server.fault.readCursor = () => new Promise(resolve => { droppedRead = resolve; });
    server.setTarget(target);
    subscription.refresh();
    expect(server.requests).toHaveLength(1);
    server.fault.readCursor = null;
    server.setTarget({ ...target, storeKey: 'two', generation: 'second' });
    subscription.refresh();
    await wait(() => expect(server.streams).toHaveLength(1));
    droppedRead(Response.json({ epoch: 101, last_notified_seq: 1 }));
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(server.afters()).toEqual(['101:2']);
    expect(server.onSnapshot).toHaveBeenCalledOnce();
    subscription.stop();
    expect(server.onEvent).not.toHaveBeenCalled();
  });
});
