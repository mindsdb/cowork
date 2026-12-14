// fetchArtifactsStrict rejects whenever it can't read a list, so its callers
// never take a failure for an empty list: the liveness store would mark every
// artifact card deleted, and an Anton agent's row would drop its links.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: {
    isWeb: false,
    isElectron: false,
    getApiOrigin: () => 'http://127.0.0.1:26866',
    getAccessToken: vi.fn(async () => null),
  },
}));
vi.mock('./lib/analytics', () => ({ setAntonInstallId: vi.fn() }));

import { fetchArtifactsStrict } from './api';

const answer = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

let originalFetch;
beforeEach(() => { originalFetch = global.fetch; });
afterEach(() => { global.fetch = originalFetch; });

describe('fetchArtifactsStrict', () => {
  it("answers the project's list", async () => {
    const card = { id: '1'.padStart(32, '0'), path: '/general/.anton/artifacts/1/index.html', title: 'Sync dashboard' };
    global.fetch = vi.fn(async () => answer([card]));
    await expect(fetchArtifactsStrict({ projectId: 'p1' })).resolves.toEqual([card]);
    expect(String(global.fetch.mock.calls[0][0])).toMatch(/\/artifacts\/\?project_id=p1$/);
  });

  it('answers an empty list the server sends', async () => {
    global.fetch = vi.fn(async () => answer([]));
    await expect(fetchArtifactsStrict()).resolves.toEqual([]);
  });

  it.each([
    ['an error envelope', { detail: 'Internal error' }],
    ['no body', null],
  ])('rejects a 200 that holds %s rather than a list', async (_name, body) => {
    global.fetch = vi.fn(async () => answer(body));
    await expect(fetchArtifactsStrict({ projectId: 'p1' })).rejects.toThrow('answered no list');
  });

  it('rejects a failed request', async () => {
    global.fetch = vi.fn(async () => answer({ detail: 'unavailable' }, 503));
    await expect(fetchArtifactsStrict({ projectId: 'p1' })).rejects.toThrow();
  });
});
