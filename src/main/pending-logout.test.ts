import { afterEach, describe, expect, it, vi } from 'vitest';

import fs from 'node:fs';
import path from 'node:path';

import {
  endSessionOrHold,
  holdPendingLogout,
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
  it('counts a 204 as ended and removes the hold taken before the attempt', async () => {
    const store = memoryStore([LIVE]);
    await expect(endSessionOrHold(LIVE, request({ status: 204 }), store)).resolves.toMatchObject({ outcome: 'ended', held: false });
    expect(store.tokens).toEqual([]);
  });

  it('counts invalid_grant as ended: the token can no longer be used', async () => {
    const store = memoryStore([LIVE]);
    await expect(endSessionOrHold(LIVE, request({ status: 400, body: { error: 'invalid_grant' } }), store)).resolves.toMatchObject({ outcome: 'ended' });
    expect(store.tokens).toEqual([]);
  });

  it('counts only 204 as success: a followed redirect lands on the 200 logout page', async () => {
    const store = memoryStore();
    await expect(endSessionOrHold(LIVE, request({ status: 200 }), store)).resolves.toMatchObject({ outcome: 'retry', status: 200, held: true });
    expect(store.tokens).toEqual([LIVE]);
  });

  it.each<[string, Reply]>([
    ['a timeout', 'hang'],
    ['a network error', 'network'],
    ['a server error', { status: 503 }],
    ['another client error', { status: 400, body: { error: 'invalid_client' } }],
  ])('holds the token after %s', async (_label, reply) => {
    const store = memoryStore();
    await expect(endSessionOrHold(LIVE, request(reply), store)).resolves.toMatchObject({ outcome: 'retry', held: true });
    expect(store.tokens).toEqual([LIVE]);
  });

  it('never throws when the token cannot be held either, and says so', async () => {
    const store = { ...memoryStore(), add: async () => { throw new Error('no keychain'); } };
    await expect(endSessionOrHold(LIVE, request('network'), store)).resolves.toMatchObject({ outcome: 'retry', status: null, held: false });
  });
});

describe('holdPendingLogout', () => {
  it('holds the token, and reports false instead of throwing when nothing can hold it', async () => {
    const store = memoryStore();
    await expect(holdPendingLogout(LIVE, store)).resolves.toBe(true);
    expect(store.tokens).toEqual([LIVE]);
    const broken = { ...memoryStore(), add: async () => { throw new Error('no keychain'); } };
    await expect(holdPendingLogout(LIVE, broken)).resolves.toBe(false);
  });
});

describe('retryPendingLogouts', () => {
  it('sends each held token and forgets the ones Keycloak confirms', async () => {
    const store = memoryStore([LIVE, LIVE_2]);
    const req = request({ status: 204 }, { status: 503 });
    await retryPendingLogouts(req, store, { now: () => NOW });
    expect(req.sent).toEqual([LIVE, LIVE_2]);
    expect(store.tokens).toEqual([LIVE_2]);
  });

  it('keeps retrying while Keycloak stays unreachable, then stops once it confirms', async () => {
    const store = memoryStore([LIVE]);
    await retryPendingLogouts(request('network'), store, { now: () => NOW });
    await retryPendingLogouts(request('network'), store, { now: () => NOW });
    expect(store.tokens).toEqual([LIVE]);
    await retryPendingLogouts(request({ status: 204 }), store, { now: () => NOW });
    expect(store.tokens).toEqual([]);
  });

  it('still sends an expired token: Keycloak ends the session without checking exp', async () => {
    const store = memoryStore([EXPIRED]);
    const req = request({ status: 204 });
    await retryPendingLogouts(req, store, { now: () => NOW });
    expect(req.sent).toEqual([EXPIRED]);
    expect(store.tokens).toEqual([]);
  });

  it('gives up on an expired token only after a send Keycloak did not confirm', async () => {
    const store = memoryStore([EXPIRED, LIVE]);
    const req = request({ status: 503 });
    const results: unknown[] = [];
    await retryPendingLogouts(req, store, { now: () => NOW, onResult: (r) => results.push(r) });
    expect(req.sent).toEqual([EXPIRED, LIVE]);
    expect(store.tokens).toEqual([LIVE]);
    expect(results).toEqual([
      { outcome: 'retry', status: 503, kept: false },
      { outcome: 'retry', status: 503, kept: true },
    ]);
  });

  it('drops, unsent, a held token from the session a new sign-in rejoined', async () => {
    // Same sid: the SSO cookie put the new sign-in back in the old session.
    const rejoined = token({ sid: 'a', exp: NOW / 1000 + 7200, jti: 'new' });
    const store = memoryStore([LIVE, LIVE_2]);
    const req = request({ status: 204 });
    await retryPendingLogouts(req, store, { now: () => NOW, currentRefreshToken: () => rejoined });
    expect(req.sent).toEqual([LIVE_2]);
    expect(store.tokens).toEqual([]);
  });

  it('leaves alone the token whose sign-out is still under way', async () => {
    const store = memoryStore([LIVE]);
    const req = request({ status: 204 });
    await retryPendingLogouts(req, store, { now: () => NOW, currentRefreshToken: () => LIVE });
    expect(req.sent).toEqual([]);
    expect(store.tokens).toEqual([LIVE]);
  });

  it('runs one pass at a time', async () => {
    const store = memoryStore([LIVE]);
    const req = request({ status: 204 });
    await Promise.all([retryPendingLogouts(req, store, { now: () => NOW }), retryPendingLogouts(req, store, { now: () => NOW })]);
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

describe('app.ts', () => {
  it('starts the held sign-out retries at launch, after the stored session loads', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'app.ts'), 'utf-8');
    const loaded = source.indexOf('await initTokenStore();');
    expect(loaded).toBeGreaterThan(-1);
    expect(source.search(/^\s*startPendingKeycloakLogoutRetries\(\);/m)).toBeGreaterThan(loaded);
  });
});
