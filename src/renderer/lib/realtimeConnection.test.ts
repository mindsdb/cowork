import { describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_AFTER_LIMIT_MS,
  HEARTBEAT_ANSWER_MS,
  HEARTBEAT_IDLE_MS,
  HELLO_TIMEOUT_MS,
  createRealtimeConnection,
  type RealtimeDeps,
  type RealtimeFrame,
  type SocketLike,
} from './realtimeConnection';

const HELLO = JSON.stringify({ type: 'hello', connection_id: 'c1', heartbeat_s: 25, max_message_bytes: 1048576 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  sent: unknown[] = [];
  closedWith: number | undefined;
  constructor(public url: string) {}
  send(data: string | ArrayBuffer | ArrayBufferView): void { this.sent.push(data); }
  close(code?: number): void { this.closedWith = code ?? 1000; }
  serverAccepts(): void { this.readyState = 1; this.onopen?.({}); this.onmessage?.({ data: HELLO }); }
  serverSends(data: unknown): void { this.onmessage?.({ data }); }
  serverCloses(code: number): void { this.readyState = 3; this.onclose?.({ code }); }
}

function ticketResponse(n: number): Response {
  return new Response(JSON.stringify({ ticket: `t${n}`, expires_in: 60 }), { status: 200 });
}

function harness(
  options: {
    capabilities?: string[] | null;
    mint?: (n: number) => Response | Promise<Response>;
    random?: () => number;
  } = {},
) {
  let now = 0;
  let nextId = 1;
  let minted = 0;
  let online = true;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  const onlineListeners = new Set<() => void>();
  const sockets: FakeSocket[] = [];
  const mintTicket = vi.fn(async () => {
    minted += 1;
    return options.mint ? options.mint(minted) : ticketResponse(minted);
  });
  const readCapabilities = vi.fn(async () => (options.capabilities === undefined ? ['websocket'] : options.capabilities));
  const deps: RealtimeDeps = {
    mintTicket,
    readCapabilities,
    socketUrl: (ticket) => `ws://api/api/v1/ws?ticket=${ticket}`,
    openSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    random: options.random ?? (() => 1),
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (handle) => {
      const index = timers.findIndex((timer) => timer.id === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    isOnline: () => online,
    onOnline: (fn) => {
      onlineListeners.add(fn);
      return () => onlineListeners.delete(fn);
    },
  };
  return {
    deps,
    mintTicket,
    readCapabilities,
    sockets,
    last: () => sockets[sockets.length - 1],
    delays: () => timers.map((timer) => timer.at - now),
    async advance(ms: number) {
      now += ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= now).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        due.fn();
        await settle();
      }
    },
    async goOnline() {
      online = true;
      [...onlineListeners].forEach((fn) => fn());
      await settle();
    },
    setOffline() { online = false; },
  };
}

async function connect(h: ReturnType<typeof harness>) {
  const connection = createRealtimeConnection(h.deps);
  const frames: RealtimeFrame[] = [];
  const statuses: string[] = [];
  connection.onStatus((status) => statuses.push(status));
  const stop = connection.onMessage((frame) => frames.push(frame));
  await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
  h.last().serverAccepts();
  return { connection, frames, statuses, stop };
}

describe('realtimeConnection', () => {
  it('stays off when the server does not advertise the capability', async () => {
    const h = harness({ capabilities: ['coding'] });
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('disabled'));
    expect(h.mintTicket).not.toHaveBeenCalled();
  });

  it('opens with a fresh ticket and is open only after hello', async () => {
    const h = harness();
    const { connection, frames, statuses } = await connect(h);
    expect(h.last().url).toBe('ws://api/api/v1/ws?ticket=t1');
    expect(h.last().binaryType).toBe('arraybuffer');
    expect(connection.status()).toBe('open');
    expect(statuses).toEqual(['connecting', 'open']);
    expect(frames).toEqual([]);
  });

  it('hands text and binary frames to listeners and swallows pong', async () => {
    const h = harness();
    const { frames } = await connect(h);
    const bytes = new Uint8Array([1, 2]).buffer;
    h.last().serverSends('{"type":"doc"}');
    h.last().serverSends(JSON.stringify({ type: 'pong' }));
    h.last().serverSends(bytes);
    expect(frames).toEqual(['{"type":"doc"}', bytes]);
  });

  it('sends only while open', async () => {
    const h = harness();
    const { connection } = await connect(h);
    expect(connection.send('x')).toBe(true);
    expect(h.last().sent).toEqual(['x']);
    h.last().serverCloses(1006);
    expect(connection.send('y')).toBe(false);
  });

  it('takes a new ticket at once when the lease ends', async () => {
    const h = harness();
    const { statuses } = await connect(h);
    h.last().serverCloses(4401);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    expect(h.last().url).toBe('ws://api/api/v1/ws?ticket=t2');
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting']);
    // No retry delay; only the new socket's hello timer is pending.
    expect(h.delays()).toEqual([HELLO_TIMEOUT_MS]);
    h.last().serverAccepts();
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting', 'open']);
  });

  it('retries one refusal and stops after the second in a row', async () => {
    const h = harness();
    const { connection, statuses } = await connect(h);
    h.last().serverCloses(4403);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting']);
    h.last().serverCloses(4403);
    await vi.waitFor(() => expect(connection.status()).toBe('stopped'));
    await h.advance(60_000);
    expect(h.sockets).toHaveLength(2);
  });

  it('stops when the ticket route refuses the user', async () => {
    const h = harness({ mint: () => new Response('{}', { status: 401 }) });
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('stopped'));
    expect(h.sockets).toHaveLength(0);
  });

  it('a new first listener tries again after a stop, once', async () => {
    const h = harness({ mint: (n) => (n === 1 ? new Response('{}', { status: 401 }) : ticketResponse(n)) });
    const connection = createRealtimeConnection(h.deps);
    const stop = connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('stopped'));
    // A second listener while one remains does not retry.
    const extra = connection.onMessage(() => {});
    await settle();
    expect(h.mintTicket).toHaveBeenCalledTimes(1);
    extra();
    stop();
    expect(connection.status()).toBe('stopped');
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    expect(h.readCapabilities).toHaveBeenCalledTimes(2);
    h.last().serverAccepts();
    expect(connection.status()).toBe('open');
  });

  it('a new first listener re-reads the capability after disabled', async () => {
    const h = harness();
    h.readCapabilities.mockResolvedValueOnce(['coding']);
    const connection = createRealtimeConnection(h.deps);
    const stop = connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('disabled'));
    stop();
    expect(connection.status()).toBe('disabled');
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    expect(h.readCapabilities).toHaveBeenCalledTimes(2);
    h.last().serverAccepts();
    expect(connection.status()).toBe('open');
  });

  it('on 404 turns off when the capability is gone and waits when it is not', async () => {
    const gone = harness({ mint: () => new Response('{}', { status: 404 }) });
    // Advertised at the first check, gone by the re-read after the 404 (a rollback).
    gone.readCapabilities.mockResolvedValueOnce(['websocket']).mockResolvedValueOnce(['coding']);
    const off = createRealtimeConnection(gone.deps);
    off.onMessage(() => {});
    await vi.waitFor(() => expect(off.status()).toBe('disabled'));
    expect(gone.mintTicket).toHaveBeenCalledTimes(1);

    const rolling = harness({ mint: () => new Response('{}', { status: 404 }) });
    const waiting = createRealtimeConnection(rolling.deps);
    waiting.onMessage(() => {});
    await vi.waitFor(() => expect(waiting.status()).toBe('reconnecting'));
    expect(rolling.delays()).toEqual([500]);
  });

  it('backs off after a drop and waits longer after 4429', async () => {
    const h = harness();
    await connect(h);
    h.last().serverCloses(1006);
    await vi.waitFor(() => expect(h.delays()).toEqual([500]));
    await h.advance(500);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    h.last().serverCloses(4429);
    await vi.waitFor(() => expect(h.delays()).toEqual([BACKOFF_AFTER_LIMIT_MS]));
  });

  it('pings after silence and gives up on a socket that does not answer', async () => {
    const h = harness();
    await connect(h);
    const first = h.last();
    await h.advance(HEARTBEAT_IDLE_MS);
    expect(first.sent).toEqual([JSON.stringify({ type: 'ping' })]);
    await h.advance(HEARTBEAT_ANSWER_MS);
    expect(first.closedWith).toBeDefined();
    await h.advance(500);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
  });

  it('does not count a refusal before an open socket toward the stop', async () => {
    const h = harness();
    const { connection } = await connect(h);
    h.last().serverCloses(4403);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    h.last().serverAccepts();
    h.last().serverCloses(4403);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(3));
    expect(connection.status()).not.toBe('stopped');
  });

  it('retries when the browser refuses to create the socket', async () => {
    const h = harness();
    const openSocket = h.deps.openSocket;
    let refuse = true;
    h.deps.openSocket = (url) => {
      if (refuse) {
        refuse = false;
        throw new DOMException('blocked', 'SecurityError');
      }
      return openSocket(url);
    };
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(connection.status()).toBe('reconnecting'));
    expect(h.delays()).toEqual([500]);
    await h.advance(500);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
  });

  it('follows the heartbeat the server names in hello', async () => {
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    h.last().readyState = 1;
    h.last().serverSends(JSON.stringify({ type: 'hello', heartbeat_s: 5 }));
    await h.advance(5_000);
    expect(h.last().sent).toEqual([JSON.stringify({ type: 'ping' })]);
  });

  it('forgets earlier failures once a socket stayed open for 30 seconds', async () => {
    const h = harness();
    await connect(h);
    h.last().serverCloses(1006);
    await h.advance(500);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    h.last().serverAccepts();
    await h.advance(20_000);
    h.last().serverSends(JSON.stringify({ type: 'pong' }));
    await h.advance(10_001);
    h.last().serverCloses(1006);
    // Without the reset the second failure would wait up to 1000 ms.
    await vi.waitFor(() => expect(h.delays()).toEqual([500]));
  });

  it('closes when the last listener leaves', async () => {
    const h = harness();
    const { connection, stop } = await connect(h);
    stop();
    expect(h.last().closedWith).toBe(1000);
    expect(connection.status()).toBe('idle');
    expect(h.delays()).toEqual([]);
  });

  it('ignores a ticket that arrives after the last listener left', async () => {
    const h = harness();
    let release: (response: Response) => void = () => {};
    h.mintTicket.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    const connection = createRealtimeConnection(h.deps);
    const stop = connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.mintTicket).toHaveBeenCalledTimes(1));
    stop();
    release(ticketResponse(1));
    await settle();
    expect(h.sockets).toHaveLength(0);
    expect(h.delays()).toEqual([]);
    expect(connection.status()).toBe('idle');
  });

  it('reconnect drops the socket and re-reads capabilities before a new ticket', async () => {
    const h = harness();
    const { connection, statuses } = await connect(h);
    const first = h.last();
    connection.reconnect();
    expect(first.closedWith).toBe(1000);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
    expect(h.readCapabilities).toHaveBeenCalledTimes(2);
    expect(h.last().url.endsWith('ticket=t2')).toBe(true);
    h.last().serverAccepts();
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting', 'open']);
  });

  it('doubles the backoff ceiling per failure up to 30 s', async () => {
    const unavailable = () => new Response('', { status: 503 });
    const ceilings: number[] = [];
    const high = harness({ mint: unavailable, random: () => 1 });
    createRealtimeConnection(high.deps).onMessage(() => {});
    for (let i = 0; i < 8; i += 1) {
      await vi.waitFor(() => expect(high.delays()).toHaveLength(1));
      const [delay] = high.delays();
      ceilings.push(delay);
      await high.advance(delay);
    }
    expect(ceilings).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);

    const low = harness({ mint: unavailable, random: () => 0 });
    createRealtimeConnection(low.deps).onMessage(() => {});
    for (let i = 0; i < 4; i += 1) {
      await vi.waitFor(() => expect(low.delays()).toEqual([500]));
      await low.advance(500);
    }
  });

  it('a ticket minted before a second reconnect never opens a socket', async () => {
    const pending: ((response: Response) => void)[] = [];
    const h = harness({ mint: () => new Promise<Response>((resolve) => pending.push(resolve)) });
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    connection.reconnect();
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    connection.reconnect();
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    pending[0](ticketResponse(1));
    pending[1](ticketResponse(2));
    await settle();
    expect(h.sockets).toHaveLength(0);
    pending[2](ticketResponse(3));
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    expect(h.last().url.endsWith('ticket=t3')).toBe(true);
    expect(h.readCapabilities).toHaveBeenCalledTimes(3);
  });

  it('clamps the heartbeat named in hello', async () => {
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    h.last().readyState = 1;
    h.last().serverSends(JSON.stringify({ type: 'hello', heartbeat_s: 0.001 }));
    expect(h.delays()).toEqual([5_000]);
  });

  it('recognises a hello longer than 512 characters', async () => {
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    h.last().serverSends(JSON.stringify({ type: 'hello', heartbeat_s: 25, pad: 'x'.repeat(1000) }));
    expect(connection.status()).toBe('open');
  });

  it('waits for the network instead of counting down offline', async () => {
    const h = harness();
    await connect(h);
    h.setOffline();
    h.last().serverCloses(1006);
    await settle();
    expect(h.delays()).toEqual([]);
    await h.goOnline();
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
  });

  it('gives up on a socket that never sends hello', async () => {
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    const first = h.last();
    first.readyState = 1;
    first.onopen?.({});
    await h.advance(HELLO_TIMEOUT_MS);
    expect(first.closedWith).toBeDefined();
    expect(h.delays()).toEqual([500]);
    await h.advance(500);
    await vi.waitFor(() => expect(h.sockets).toHaveLength(2));
  });

  it('waits before retrying a lease end that came before hello', async () => {
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onMessage(() => {});
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    h.last().serverCloses(4401);
    await vi.waitFor(() => expect(h.delays()).toContain(500));
    expect(h.sockets).toHaveLength(1);
  });

  it('survives listeners that throw', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = harness();
    const connection = createRealtimeConnection(h.deps);
    connection.onStatus((status) => {
      if (status === 'reconnecting') throw new Error('bad status listener');
    });
    const got: RealtimeFrame[] = [];
    connection.onMessage(() => {
      throw new Error('bad message listener');
    });
    connection.onMessage((frame) => got.push(frame));
    await vi.waitFor(() => expect(h.sockets).toHaveLength(1));
    h.last().serverAccepts();
    h.last().serverSends('{"type":"doc"}');
    expect(got).toEqual(['{"type":"doc"}']);
    h.last().serverCloses(1006);
    await vi.waitFor(() => expect(h.delays()).toEqual([500]));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
