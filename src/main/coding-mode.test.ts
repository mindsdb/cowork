import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./server-process', () => ({
  getServerPort: () => 26866,
}));
vi.mock('./server-auth', () => ({
  authHeader: () => ({}),
}));

const findOnPathMock = vi.hoisted(() => vi.fn());
vi.mock('./uv-paths', () => ({
  findOnPath: findOnPathMock,
}));

import { detectClaudeCode, revealMindsApiKey, revealMindsBaseUrl } from './coding-mode';

describe('detectClaudeCode', () => {
  beforeEach(() => findOnPathMock.mockReset());

  it('reports installed with the resolved path when found', async () => {
    findOnPathMock.mockResolvedValue('/usr/local/bin/claude');
    await expect(detectClaudeCode()).resolves.toEqual({
      installed: true,
      path: '/usr/local/bin/claude',
    });
  });

  it('reports not installed when absent from PATH', async () => {
    findOnPathMock.mockResolvedValue(null);
    await expect(detectClaudeCode()).resolves.toEqual({ installed: false, path: null });
  });
});

describe('revealMindsApiKey', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  it('returns the turn key pinned to the mounted organization, not the login token', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ value: 'mdb_turn' }) });
    await expect(revealMindsApiKey()).resolves.toEqual({ key: 'mdb_turn', reason: null });
    expect((globalThis.fetch as any).mock.calls).toHaveLength(1);
    expect((globalThis.fetch as any).mock.calls[0][0]).toBe('http://127.0.0.1:26866/api/v1/runtime-credential/minds/inference-key');
  });

  it('reads reveal-key only from an older server without the turn-key route', async () => {
    (globalThis.fetch as any)
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ value: 'mdb_test_token' }) });
    await expect(revealMindsApiKey()).resolves.toEqual({ key: 'mdb_test_token', reason: null });
    expect((globalThis.fetch as any).mock.calls[1][0]).toBe('http://127.0.0.1:26866/api/v1/settings/reveal-key/minds');
  });

  it('passes on the server reason when the organization has no turn key yet', async () => {
    const detail = 'The MindsHub credential for this organization is not available. Reconnect and try again.';
    (globalThis.fetch as any).mockResolvedValue({ ok: false, status: 409, json: async () => ({ detail: { code: 'turn_key_unavailable', message: detail } }) });
    await expect(revealMindsApiKey()).resolves.toEqual({ key: null, reason: detail });
    expect((globalThis.fetch as any).mock.calls).toHaveLength(1);
  });

  it('returns null when the server has no key set', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ value: '' }) });
    await expect(revealMindsApiKey()).resolves.toEqual({ key: null, reason: null });
  });

  it('returns null when the request fails', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false });
    await expect(revealMindsApiKey()).resolves.toEqual({ key: null, reason: null });
  });

  it('returns null when the request throws (server unreachable)', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(revealMindsApiKey()).resolves.toEqual({ key: null, reason: null });
  });
});

describe('revealMindsBaseUrl', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  it('finds the minds_url entry in the settings list', async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => ([
        { key: 'minds_api_key', value: 'mdb_test_token' },
        { key: 'minds_url', value: 'https://api.staging.mindshub.ai' },
      ]),
    });
    await expect(revealMindsBaseUrl()).resolves.toBe('https://api.staging.mindshub.ai');
  });

  it('returns null when minds_url is missing from the settings list', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, json: async () => ([{ key: 'minds_api_key', value: 'mdb_x' }]) });
    await expect(revealMindsBaseUrl()).resolves.toBeNull();
  });

  it('returns null when the response is not a list', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: true, json: async () => ({ minds_url: 'https://api.mindshub.ai' }) });
    await expect(revealMindsBaseUrl()).resolves.toBeNull();
  });

  it('returns null when the request fails', async () => {
    (globalThis.fetch as any).mockResolvedValue({ ok: false });
    await expect(revealMindsBaseUrl()).resolves.toBeNull();
  });

  it('returns null when the request throws (server unreachable)', async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(revealMindsBaseUrl()).resolves.toBeNull();
  });
});
