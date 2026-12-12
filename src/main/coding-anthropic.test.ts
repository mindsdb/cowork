import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicTerminalClient } from './coding-anthropic';
import type { DesktopIdentity } from './jwt';

const base = 'http://127.0.0.1:9876/api/v1/coding/anthropic';
const proof = { Authorization: 'Bearer test-desktop', 'X-Cowork-Window-Proof': 'test-window' };
const ORG: DesktopIdentity = { accountId: 'account', activeOrganizationId: 'org' };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function deletes(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE');
}

describe('the desktop Anthropic proxy client', () => {
  it('dims a transient failure only after the same account and sidecar were allowed', async () => {
    let owner: DesktopIdentity = { accountId: 'account-a', activeOrganizationId: 'org-a' };
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(Response.json({ state: 'allowed' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error());
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => owner);
    expect((await client.grant()).state).toBe('hidden');
    expect((await client.grant()).state).toBe('allowed');
    expect((await client.grant()).state).toBe('retrying');
    owner = { accountId: 'account-a', activeOrganizationId: 'personal' };
    expect((await client.grant()).state).toBe('hidden');
  });

  it('keeps the same identity read again as a new object, and compares its fields', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ state: 'allowed' }))
      .mockRejectedValueOnce(new Error());
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ({ accountId: 'account', activeOrganizationId: 'org' }));
    expect((await client.grant()).state).toBe('allowed');
    expect((await client.grant()).state).toBe('retrying');
  });

  it.each(['wrong_org', 'wrong_key_org'] as const)('passes a definite %s answer on, and dims no later failure', async (state) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ state: 'allowed' }))
      .mockResolvedValueOnce(Response.json({ state }))
      .mockRejectedValueOnce(new Error());
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
    expect((await client.grant()).state).toBe('allowed');
    expect(await client.grant()).toEqual({ state });
    expect((await client.grant()).state).toBe('hidden');
  });

  it('uses a separate owner for each tab, keeps the bearer in main, and revokes that owner once', async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ token: 'test-session-capability' });
      if (url.includes('session_id=')) return Response.json({ state: 'allowed', revoked: true, unknown: false });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
    const first = await client.mint('saved-task');
    await client.mint('saved-task');
    const owners = fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string));
    expect(owners[0]).toEqual({ taskId: 'saved-task', sessionId: expect.any(String) });
    expect(owners[0].sessionId).not.toBe(owners[1].sessionId);
    expect(first.baseUrl).toBe(base);
    expect(await first.access()).toBe('revoked');
    await first.revoke();
    await first.revoke();
    expect(deletes(fetch)).toHaveLength(1);
    expect(fetch).toHaveBeenLastCalledWith(base + '/tokens/' + owners[0].sessionId, expect.objectContaining({
      method: 'DELETE', headers: proof, redirect: 'error',
    }));
  });
});

describe("one tab's access", () => {
  function tabClient(read: () => Promise<Response>, port: () => number | null = () => 9876) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ token: 'test-session-capability' });
      if (url.includes('session_id=')) return read();
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetch);
    return { client: anthropicTerminalClient(port, () => proof, () => ORG), fetch };
  }

  it.each([
    ['the read throws', () => Promise.reject(new Error('offline'))],
    ['the sidecar answers 503', async () => new Response(null, { status: 503 })],
  ])('stays active when %s, so an outage never ends the tab', async (_label, read) => {
    const { client, fetch } = tabClient(read);
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('active');
    expect(fetch.mock.calls.some(([url]) => String(url).includes('session_id='))).toBe(true);
  });

  it('says the sidecar restarted when it holds no record of the tab, though it also reports the token revoked', async () => {
    const { client } = tabClient(async () => Response.json({ state: 'allowed', revoked: true, unknown: true }));
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('restarted');
  });

  it('keeps an access-ended answer for a revoked tab that the sidecar still knows', async () => {
    const { client } = tabClient(async () => Response.json({ state: 'hidden', revoked: true, unknown: false }));
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('revoked');
  });

  it('says the sidecar restarted once the desktop started another sidecar, without asking the new one', async () => {
    let port = 9876;
    const { client, fetch } = tabClient(async () => Response.json({ state: 'allowed', revoked: false, unknown: false }), () => port);
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('active');
    port = 9877;
    const reads = fetch.mock.calls.length;
    expect(await lease.access()).toBe('restarted');
    expect(fetch.mock.calls.length).toBe(reads);
  });
});

describe('revoking a tab', () => {
  it('finishes closing only when a retried DELETE confirms revocation', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: 'session-one' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
    const lease = await client.mint('saved');
    let closed = false;
    const close = lease.revoke().then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(999);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await close;
    expect(closed).toBe(true);
    expect(fetch.mock.calls[1][0]).toBe(fetch.mock.calls[2][0]);
  });

  it.each([401, 403, 409, 429])('stops at a %i answer, which a retry would not change', async (status) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: 'session-one' }))
      .mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
    const lease = await client.mint('saved');
    await lease.revoke();
    expect(deletes(fetch)).toHaveLength(1);
  });

  it('gives up after a bounded number of tries while the sidecar keeps failing', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ token: 'session-one' }))
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
    const lease = await client.mint('saved');
    let closed = false;
    const close = lease.revoke().then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    await close;
    expect(closed).toBe(true);
    expect(deletes(fetch)).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deletes(fetch)).toHaveLength(6);
  });
});

it('revokes a mint that finishes after an organization switch and hands no capability to the launch', async () => {
  let identity: DesktopIdentity = ORG;
  let reply!: (value: Response) => void;
  const fetch = vi.fn().mockReturnValueOnce(new Promise<Response>((resolve) => { reply = resolve; }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  const client = anthropicTerminalClient(() => 9876, () => proof, () => identity);
  const mint = client.mint('saved');
  identity = { accountId: 'account', activeOrganizationId: 'personal' };
  reply(Response.json({ token: 'test-capability' }));
  await expect(mint).rejects.toThrow('no usable token');
  expect(fetch.mock.calls.at(-1)?.[1].method).toBe('DELETE');
});
