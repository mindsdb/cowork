// One realtime WebSocket per tab to cowork-server. It carries only its own
// service frames (hello, ping/pong); every other frame goes to onMessage
// listeners as is. The socket opens with the first listener and closes with
// the last. Once disabled or stopped, it retries only on reconnect() or when a
// new first listener arrives after the last one left.
import { authFetch } from '../cowork/api';
import { subscribeOrganizationChanges } from '../cowork/lib/organizationChanges';
import { host } from '../platform/host';

export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'disabled' | 'stopped';
export type RealtimeFrame = string | ArrayBuffer;
type Outgoing = string | ArrayBuffer | ArrayBufferView;

export interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: Outgoing): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeDeps {
  mintTicket(): Promise<Response>;
  /** The server's health capabilities, or null when they could not be read. */
  readCapabilities(): Promise<string[] | null>;
  socketUrl(ticket: string): string;
  openSocket(url: string): SocketLike;
  random(): number;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  isOnline(): boolean;
  onOnline(fn: () => void): () => void;
}

export interface RealtimeConnection {
  onMessage(listener: (frame: RealtimeFrame) => void): () => void;
  onStatus(listener: (status: RealtimeStatus) => void): () => void;
  send(data: Outgoing): boolean;
  status(): RealtimeStatus;
  /** Drop the socket and start over with a fresh capability check. */
  reconnect(): void;
}

export const CAPABILITY = 'websocket';
export const HEARTBEAT_IDLE_MS = 25_000;
export const HEARTBEAT_ANSWER_MS = 10_000;
export const HELLO_TIMEOUT_MS = HEARTBEAT_IDLE_MS + HEARTBEAT_ANSWER_MS;
export const BACKOFF_MIN_MS = 500;
export const BACKOFF_MAX_MS = 30_000;
export const BACKOFF_AFTER_LIMIT_MS = 10_000;
export const STABLE_AFTER_MS = 30_000;
const HEARTBEAT_MIN_MS = 5_000;
const HEARTBEAT_MAX_MS = 120_000;
const MAX_SERVICE_FRAME_CHARS = 4096;
const SOCKET_OPEN = 1;
const PING = JSON.stringify({ type: 'ping' });
const SERVICE_TYPES = new Set(['hello', 'pong']);

interface ServiceMessage {
  type: string;
  heartbeat_s?: unknown;
}

function serviceMessage(text: string): ServiceMessage | null {
  if (text.length > MAX_SERVICE_FRAME_CHARS) return null;
  try {
    const message: unknown = JSON.parse(text);
    if (message && typeof message === 'object' && typeof (message as { type?: unknown }).type === 'string') {
      return SERVICE_TYPES.has((message as ServiceMessage).type) ? (message as ServiceMessage) : null;
    }
  } catch {
    // Not JSON: a feature frame.
  }
  return null;
}

export function createRealtimeConnection(deps: RealtimeDeps): RealtimeConnection {
  const messageListeners = new Set<(frame: RealtimeFrame) => void>();
  const statusListeners = new Set<(status: RealtimeStatus) => void>();
  let current: RealtimeStatus = 'idle';
  let socket: SocketLike | null = null;
  // Bumped by every attempt and teardown, so callbacks of an older attempt do nothing.
  let generation = 0;
  let attempts = 0;
  let refusalsInRow = 0;
  let capabilityChecked = false;
  // When the current socket got hello; null before hello.
  let openedAt: number | null = null;
  // The server names it in hello; the constant is the fallback.
  let heartbeatIdleMs = HEARTBEAT_IDLE_MS;
  let retryTimer: unknown = null;
  let idleTimer: unknown = null;
  let answerTimer: unknown = null;
  let helloTimer: unknown = null;
  let stopWaitingOnline: (() => void) | null = null;

  const wanted = () => messageListeners.size > 0;

  function setStatus(next: RealtimeStatus): void {
    if (current === next) return;
    current = next;
    statusListeners.forEach((listener) => {
      try {
        listener(next);
      } catch (error) {
        console.error('realtime status listener threw', error);
      }
    });
  }

  function emitMessage(frame: RealtimeFrame): void {
    messageListeners.forEach((listener) => {
      try {
        listener(frame);
      } catch (error) {
        console.error('realtime message listener threw', error);
      }
    });
  }

  function clearTimers(): void {
    for (const handle of [retryTimer, idleTimer, answerTimer, helloTimer]) if (handle !== null) deps.clearTimer(handle);
    retryTimer = idleTimer = answerTimer = helloTimer = null;
    stopWaitingOnline?.();
    stopWaitingOnline = null;
  }

  function dropSocket(code: number): void {
    const old = socket;
    socket = null;
    if (!old) return;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try {
      old.close(code);
    } catch {
      // Already closing.
    }
  }

  function teardown(): void {
    generation += 1;
    clearTimers();
    dropSocket(1000);
  }

  function scheduleRetry(minimumMs = 0): void {
    if (!wanted()) return;
    setStatus('reconnecting');
    if (!deps.isOnline()) {
      stopWaitingOnline = deps.onOnline(() => {
        stopWaitingOnline?.();
        stopWaitingOnline = null;
        void attempt();
      });
      return;
    }
    const ceiling = Math.max(BACKOFF_MIN_MS, Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempts));
    const delay = Math.max(minimumMs, Math.round(BACKOFF_MIN_MS + deps.random() * (ceiling - BACKOFF_MIN_MS)));
    attempts += 1;
    retryTimer = deps.setTimer(() => {
      retryTimer = null;
      void attempt();
    }, delay);
  }

  function armHeartbeat(): void {
    for (const handle of [idleTimer, answerTimer]) if (handle !== null) deps.clearTimer(handle);
    answerTimer = null;
    idleTimer = deps.setTimer(() => {
      idleTimer = null;
      if (!socket) return;
      try {
        socket.send(PING);
      } catch {
        // The close event follows.
      }
      answerTimer = deps.setTimer(() => {
        answerTimer = null;
        // No frame for the idle time plus HEARTBEAT_ANSWER_MS: the path is dead,
        // and the browser may take minutes to notice on its own.
        generation += 1;
        dropSocket(4000);
        clearTimers();
        handleClose(1006);
      }, HEARTBEAT_ANSWER_MS);
    }, heartbeatIdleMs);
  }

  // Every way a socket ends goes through here, so the 30-second reset applies to all.
  function handleClose(code: number): void {
    if (openedAt !== null && deps.now() - openedAt >= STABLE_AFTER_MS) attempts = 0;
    const hadHello = openedAt !== null;
    openedAt = null;
    if (code !== 4403) refusalsInRow = 0;
    // Before hello a 4401 would loop on fresh tickets without a pause.
    if (code === 4401 && hadHello) {
      setStatus('reconnecting');
      void attempt();
    } else if (code === 4403) {
      refusalsInRow += 1;
      if (refusalsInRow >= 2) {
        setStatus('stopped');
      } else {
        setStatus('reconnecting');
        void attempt();
      }
    } else if (code === 4429) {
      scheduleRetry(BACKOFF_AFTER_LIMIT_MS);
    } else {
      scheduleRetry();
    }
  }

  function openSocket(ticket: string, mine: number): void {
    let opened: SocketLike;
    try {
      opened = deps.openSocket(deps.socketUrl(ticket));
    } catch {
      // new WebSocket() throws synchronously on a bad URL, a blocked port or a CSP refusal.
      scheduleRetry();
      return;
    }
    opened.binaryType = 'arraybuffer';
    socket = opened;
    openedAt = null;
    // A socket that never sends hello (e.g. a stuck ticket check) must not hang in connecting.
    helloTimer = deps.setTimer(() => {
      helloTimer = null;
      generation += 1;
      dropSocket(4000);
      clearTimers();
      handleClose(1006);
    }, HELLO_TIMEOUT_MS);
    opened.onmessage = (event) => {
      if (mine !== generation) return;
      const data = event.data;
      if (typeof data === 'string') {
        const service = serviceMessage(data);
        if (openedAt === null) {
          if (service?.type === 'hello') {
            openedAt = deps.now();
            // A socket got through: earlier refusals are no longer "in a row".
            refusalsInRow = 0;
            const seconds = service.heartbeat_s;
            heartbeatIdleMs =
              typeof seconds === 'number' && seconds > 0
                ? Math.min(HEARTBEAT_MAX_MS, Math.max(HEARTBEAT_MIN_MS, seconds * 1000))
                : HEARTBEAT_IDLE_MS;
            if (helloTimer !== null) deps.clearTimer(helloTimer);
            helloTimer = null;
            setStatus('open');
            armHeartbeat();
          }
          return;
        }
        armHeartbeat();
        if (service !== null) return;
        emitMessage(data);
      } else if (openedAt !== null && data instanceof ArrayBuffer) {
        armHeartbeat();
        emitMessage(data);
      }
    };
    opened.onclose = (event) => {
      if (mine !== generation) return;
      socket = null;
      clearTimers();
      handleClose(event.code);
    };
    opened.onerror = () => {
      // A close event always follows; handleClose decides.
    };
  }

  async function attempt(): Promise<void> {
    if (!wanted()) return;
    const mine = ++generation;
    if (current !== 'reconnecting') setStatus('connecting');
    if (!capabilityChecked) {
      const capabilities = await deps.readCapabilities().catch(() => null);
      if (mine !== generation) return;
      if (capabilities === null) return scheduleRetry();
      if (!capabilities.includes(CAPABILITY)) return setStatus('disabled');
      capabilityChecked = true;
    }
    let response: Response;
    try {
      response = await deps.mintTicket();
    } catch {
      if (mine === generation) scheduleRetry();
      return;
    }
    if (mine !== generation) return;
    if (response.status === 401 || response.status === 403) {
      // The app's own sign-in flow restores the session, not this module.
      setStatus('stopped');
      return;
    }
    if (response.status === 404) {
      // Switched off (rollback), or a replica without the route during a rollout.
      const capabilities = await deps.readCapabilities().catch(() => null);
      if (mine !== generation) return;
      if (capabilities !== null && !capabilities.includes(CAPABILITY)) return setStatus('disabled');
      return scheduleRetry();
    }
    if (!response.ok) return scheduleRetry();
    let ticket: unknown;
    try {
      ticket = ((await response.json()) as { ticket?: unknown }).ticket;
    } catch {
      ticket = undefined;
    }
    if (mine !== generation) return;
    if (typeof ticket !== 'string' || !ticket) return scheduleRetry();
    openSocket(ticket, mine);
  }

  return {
    onMessage(listener) {
      messageListeners.add(listener);
      if (messageListeners.size === 1) {
        if (current === 'disabled' || current === 'stopped') {
          // A new first listener gets one fresh try: the server may have been switched
          // back on, or the user signed in again, since the earlier verdict.
          capabilityChecked = false;
          void attempt();
        } else if (current === 'idle') {
          void attempt();
        }
      }
      return () => {
        if (!messageListeners.delete(listener) || messageListeners.size > 0) return;
        teardown();
        attempts = 0;
        refusalsInRow = 0;
        if (current !== 'disabled' && current !== 'stopped') setStatus('idle');
      };
    },
    onStatus(listener) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    send(data) {
      if (!socket || current !== 'open' || socket.readyState !== SOCKET_OPEN) return false;
      socket.send(data);
      return true;
    },
    status: () => current,
    reconnect() {
      teardown();
      attempts = 0;
      refusalsInRow = 0;
      capabilityChecked = false;
      if (!wanted()) {
        setStatus('idle');
        return;
      }
      // Listeners remain: go straight to the new attempt without passing through idle.
      if (current === 'open') setStatus('reconnecting');
      void attempt();
    },
  };
}

function browserDeps(): RealtimeDeps {
  const apiOrigin = () => host.getApiOrigin();
  return {
    mintTicket: () => authFetch(`${apiOrigin()}/api/v1/ws/tickets`, { method: 'POST' }),
    async readCapabilities() {
      try {
        const response = await authFetch(`${apiOrigin()}/api/v1/health/`);
        if (!response.ok) return null;
        const body = (await response.json()) as { capabilities?: unknown };
        return Array.isArray(body.capabilities) ? body.capabilities.filter((c): c is string => typeof c === 'string') : [];
      } catch {
        return null;
      }
    },
    socketUrl: (ticket) => `${apiOrigin().replace(/^http/, 'ws')}/api/v1/ws?ticket=${encodeURIComponent(ticket)}`,
    openSocket: (url) => new WebSocket(url) as unknown as SocketLike,
    random: Math.random,
    now: Date.now,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    isOnline: () => navigator.onLine !== false,
    onOnline(fn) {
      window.addEventListener('online', fn);
      return () => window.removeEventListener('online', fn);
    },
  };
}

let shared: RealtimeConnection | null = null;

export function getRealtimeConnection(): RealtimeConnection {
  if (!shared) {
    const connection = createRealtimeConnection(browserDeps());
    // Desktop switches organization in place; web reloads the page instead.
    subscribeOrganizationChanges(() => connection.reconnect());
    shared = connection;
  }
  return shared;
}
