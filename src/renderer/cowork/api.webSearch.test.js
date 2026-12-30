// Settings > Web search's Test (ENG-6076): the fields as cowork-server's
// /settings/test-web-search reads them.
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../platform/host', () => ({
  host: { getApiOrigin: () => 'https://cowork.example.test', getAccessToken: vi.fn(async () => null), isWeb: true },
}));
import { testWebSearch } from './api';

afterEach(() => { vi.restoreAllMocks(); });

const sent = async (fields) => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify({ ok: true, error: null, ms: 200 }), { status: 200, headers: { 'Content-Type': 'application/json' } },
  ));
  const answer = await testWebSearch(fields);
  const [url, init] = fetch.mock.calls[0];
  return { url: String(url), body: JSON.parse(init.body), answer };
};

it('posts the provider, URL and key, and returns the answer', async () => {
  const { url, body, answer } = await sent({ provider: 'exa', baseUrl: 'https://s.example', apiKey: '***' });
  expect(url).toBe('https://cowork.example.test/api/v1/settings/test-web-search');
  expect(body).toEqual({ provider: 'exa', baseUrl: 'https://s.example', apiKey: '***' });
  expect(answer).toEqual({ ok: true, error: null, ms: 200 });
});

it("sends an empty URL as empty (the provider's own endpoint), and a missing one as null (the stored one)", async () => {
  expect((await sent({ provider: 'exa', baseUrl: '', apiKey: 'k' })).body.baseUrl).toBe('');
  vi.restoreAllMocks();
  expect((await sent({ provider: 'brave', apiKey: 'k' })).body.baseUrl).toBeNull();
});
