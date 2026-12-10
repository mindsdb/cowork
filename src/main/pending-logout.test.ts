import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  endSessionOrHold,
  retryPendingLogouts,
  startPendingLogoutRetries,
  type LogoutRequest,
  type PendingLogoutStore,
} from './pending-logout';

const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const token = (payload: Record<string, unknown>) => `${b64url({ alg: 'none' })}.${b64url(payload)}.sig`;
const NOW = 1_800_000_000_000;
const LIVE = token({ sid: 'a', exp: NOW / 1000 + 3600 });
const LIVE_2 = token({ sid: 'b', exp: NOW / 1000 + 3600 });
const EXPIRED = token({ sid: 'c', exp: NOW / 1000 - 1 });

function memoryStore(initial: string[] = []): PendingLogoutStore & { tokens: string[] } {
  const tokens = [...initial];
  return {
    tokens,
    list: async () => [...tokens],
    add: async (t) => { if (!tokens.includes(t)) tokens.push(t); },
    remove: async (t) => { const i = tokens.indexOf(t); if (i >= 0) tokens.splice(i, 1); },
  };
}

type Reply = { status: number; body?: unknown } | 'network' | 'hang';

function request(...replies: Reply[]): LogoutRequest & { sent: string[] } {
  const sent: string[] = [];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    sent.push(new URLSearchParams(String(init?.body)).get('refresh_token') ?? '');
    const reply = replies.length > 1 ? replies.shift()! : replies[0];
    if (reply === 'network') throw new TypeError('fetch failed');
    if (reply === 'hang') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return { status: reply.status, json: async () => reply.body ?? {} } as Response;
  });
  return { logoutUrl: 'https://auth.test/logout', clientId: 'anton-desktop', fetch: fetchImpl as unknown as typeof fetch, timeoutMs: 20, sent };
}

describe('endSessionOrHold', () => {
  it('counts a 204 as ended and holds nothing', async () => {
    const store = memoryStore();
    await expect(endSessionOrHold(LIVE, request({ status: 204 }), store)).resolves.toBe('ended');
    expect(store.tokens).toEqual([]);
  });

  it('counts invalid_grant as ended: the token can no longer be used', async () => {
    const store = memoryStore();
    await expect(endSessionOrHold(LIVE, request({ status: 400, body: { error: 'invalid_grant' } }), store)).resolves.toBe('ended');
    expect(store.tokens).toEqual([]);
  });

  it.each<[string, Reply]>([
    ['a timeout', 'hang'],
    ['a network error', 'network'],
    ['a server error', { status: 503 }],
    ['another client error', { status: 400, body: { error: 'invalid_client' } }],
  ])('holds the token after %s', async (_label, reply) => {
    const store = memoryStore();
    await expect(endSessionOrHold(LIVE, request(reply), store)).resolves.toBe('retry');
    expect(store.tokens).toEqual([LIVE]);
  });

  it('never throws when the token cannot be held either', async () => {
    const store = { ...memoryStore(), add: async () => { throw new Error('no keychain'); } };
    await expect(endSessionOrHold(LIVE, request('network'), store)).resolves.toBe('retry');
  });
});

describe('retryPendingLogouts', () => {
  it('sends each held token and forgets the ones Keycloak confirms', async () => {
    const store = memoryStore([LIVE, LIVE_2]);
    const req = request({ status: 204 }, { status: 503 });
    await retryPendingLogouts(req, store, () => NOW);
    expect(req.sent).toEqual([LIVE, LIVE_2]);
    expect(store.tokens).toEqual([LIVE_2]);
  });

  it('keeps retrying while Keycloak stays unreachable, then stops once it confirms', async () => {
    const store = memoryStore([LIVE]);
    await retryPendingLogouts(request('network'), store, () => NOW);
    await retryPendingLogouts(request('network'), store, () => NOW);
    expect(store.tokens).toEqual([LIVE]);
    await retryPendingLogouts(request({ status: 204 }), store, () => NOW);
    expect(store.tokens).toEqual([]);
  });

  it('drops an expired token without sending it', async () => {
    const store = memoryStore([EXPIRED]);
    const req = request({ status: 503 });
    await retryPendingLogouts(req, store, () => NOW);
    expect(req.sent).toEqual([]);
    expect(store.tokens).toEqual([]);
  });

  it('runs one pass at a time', async () => {
    const store = memoryStore([LIVE]);
    const req = request({ status: 204 });
    await Promise.all([retryPendingLogouts(req, store, () => NOW), retryPendingLogouts(req, store, () => NOW)]);
    expect(req.sent).toEqual([LIVE]);
  });
});

describe('startPendingLogoutRetries', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('retries at launch and again on the interval', async () => {
    vi.useFakeTimers();
    const store = memoryStore([LIVE]);
    const req = request('network');
    const stop = startPendingLogoutRetries(() => req, store, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(req.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(req.sent).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(req.sent).toHaveLength(2);
  });
});
