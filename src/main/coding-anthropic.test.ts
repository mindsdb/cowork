import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicTerminalClient, applyMindsHubEnvironment, mindsHubConfigEnvironment } from './coding-anthropic';
import type { DesktopIdentity } from './jwt';

const base = 'http://127.0.0.1:9876/api/v1/coding/anthropic';
const proof = { Authorization: 'Bearer test-desktop', 'X-Cowork-Window-Proof': 'test-window' };
const ORG: DesktopIdentity = { accountId: 'account', activeOrganizationId: 'org' };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function deletes(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE');
}

it('injects only the minted provider capability into the Factory shell while keeping the terminal renderer and effort settings', () => {
  const env: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: 'personal-token', ANTHROPIC_BASE_URL: 'https://outside.example.invalid',
    ANTHROPIC_MODEL: 'personal-override', OPENAI_API_KEY: 'personal-openai', CLAUDE_CODE_USE_VERTEX: '1',
    CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1', CLAUDE_CODE_EFFORT_LEVEL: 'high', NO_PROXY: 'local.example.invalid' };
  applyMindsHubEnvironment(env, { token: 'session-only', baseUrl: base, revoke: async () => {}, access: async () => 'active' }, '/account/p1', true);
  expect(env).toEqual({ ANTHROPIC_AUTH_TOKEN: 'session-only', ANTHROPIC_BASE_URL: base, CLAUDE_CONFIG_DIR: '/account/p1',
    CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1', CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1', CLAUDE_CODE_EFFORT_LEVEL: 'high',
    NO_PROXY: 'local.example.invalid,127.0.0.1,localhost', no_proxy: 'local.example.invalid,127.0.0.1,localhost' });
});

/* The Library folder check reads a hosted tab's config folders from the
   variables its launch keeps, before any lease. */
it("keeps the variables a Factory tab's MindsHub launch keeps, with the project's config folder, and changes nothing it was given", () => {
  const env = { HOME: '/Users/me', PATH: '/usr/bin', CODEX_HOME: '/Users/me/codex-home', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude',
    CLAUDE_CODE_PLUGIN_CACHE_DIR: '/Users/me/notes/plugins', CLAUDE_CODE_EFFORT_LEVEL: 'high', anthropic_api_key: 'personal-key' };
  const given = { ...env };
  expect(mindsHubConfigEnvironment(env, '/account/p1')).toEqual({
    HOME: '/Users/me', PATH: '/usr/bin', CODEX_HOME: '/Users/me/codex-home', CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CONFIG_DIR: '/account/p1',
  });
  expect(env).toEqual(given);
  const applied: Record<string, string> = { ...env };
  applyMindsHubEnvironment(applied, { token: 'session-only', baseUrl: base, revoke: async () => {}, access: async () => 'active' }, '/account/p1', true);
  expect(applied).toMatchObject(mindsHubConfigEnvironment(env, '/account/p1'));
  expect(applied).not.toHaveProperty('CLAUDE_CODE_PLUGIN_CACHE_DIR');
});

describe('the desktop Anthropic proxy client', () => {
  it('uses a separate owner for each tab, keeps the bearer in main, and revokes that owner once', async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ token: 'test-session-capability' });
      if (!init?.method && url.includes('/tokens/')) return Response.json({ revoked: true, unknown: false });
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
    expect(fetch).toHaveBeenLastCalledWith(base + '/tokens/' + owners[0].sessionId + '?standalone=true', expect.objectContaining({
      method: 'DELETE', headers: proof, redirect: 'error',
    }));
  });
});

describe("one tab's access", () => {
  function tabClient(read: () => Promise<Response>, port: () => number | null = () => 9876) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ token: 'test-session-capability' });
      if (!init?.method && url.includes('/tokens/')) return read();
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
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/tokens/'))).toBe(true);
  });

  it('says the sidecar restarted when it holds no record of the tab, though it also reports the token revoked', async () => {
    const { client } = tabClient(async () => Response.json({ revoked: true, unknown: true }));
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('restarted');
  });

  it('keeps an access-ended answer for a revoked tab that the sidecar still knows', async () => {
    const { client } = tabClient(async () => Response.json({ revoked: true, unknown: false }));
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('revoked');
  });

  it('says the sidecar restarted once the desktop started another sidecar, without asking the new one', async () => {
    let port = 9876;
    const { client, fetch } = tabClient(async () => Response.json({ revoked: false, unknown: false }), () => port);
    const lease = await client.mint('saved');
    expect(await lease.access()).toBe('active');
    port = 9877;
    const reads = fetch.mock.calls.length;
    expect(await lease.access()).toBe('restarted');
    expect(fetch.mock.calls.length).toBe(reads);
  });
});

it.each([
  [null, 'signedOut'], ['account', 'organizationKeyUnavailable'],
])('identifies the credential action on a saved Code mint for account %s', async (accountId, code) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    error: { type: 'permission_error', message: 'The credential is unavailable.' },
  }, { status: 403 })));
  const client = anthropicTerminalClient(() => 9876, () => proof, () => ({ ...ORG, accountId }));
  await expect(client.mint('saved')).rejects.toMatchObject({ code });
});

it('exposes the missing-credential reason from a refused Factory mint', async () => {
  const fetch = vi.fn(async () => Response.json({ error: { message: 'MindsHub is not connected.' } }, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  const client = anthropicTerminalClient(() => 9876, () => proof, () => ORG);
  await expect(client.mint('factory-session', 'factory-session')).rejects.toThrow('MindsHub is not connected.');
  expect(fetch).toHaveBeenCalledOnce();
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

it('conditionally revokes the original inference digest on a replacement sidecar', async () => {
  let proofHeader = proof;
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ token: 'session-only' }) : new Response(null, { status: 412 }));
  vi.stubGlobal('fetch', fetch);
  const client = anthropicTerminalClient(() => 9876, () => proofHeader, () => ORG);
  const session = 'f0c4782f-892f-4d0d-b1e5-17f8f756f416';
  const token = await client.mint(session, session);
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ taskId: session, sessionId: session });
  proofHeader = { ...proof, Authorization: 'Bearer second-sidecar' };
  await token.revoke();
  const digest = createHash('sha256').update('session-only').digest('hex');
  expect(fetch).toHaveBeenLastCalledWith(base + '/tokens/' + session, expect.objectContaining({
    method: 'DELETE', headers: { ...proofHeader, 'If-Match': '"' + digest + '"' },
  }));
});
