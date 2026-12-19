import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchPublishable, saveSkill, unpublishArtifact } from './api';

/* These routes are declared with a trailing slash on the server. Asked
   without it, the server redirects and the request is sent twice. */
describe('collection routes are asked with their trailing slash', () => {
  afterEach(() => vi.unstubAllGlobals());

  const calls = () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return () => fetchMock.mock.calls.map(([url, init]) => `${init?.method || 'GET'} ${new URL(url, 'http://x').pathname}`);
  };

  it('lists, creates and removes on the slashed path', async () => {
    const sent = calls();
    await fetchPublishable();
    await saveSkill({ label: 'digest' });
    await unpublishArtifact('/p/report.html');
    expect(sent()).toEqual(['GET /api/v1/publish/', 'POST /api/v1/skills/', 'DELETE /api/v1/publish/']);
  });
});
