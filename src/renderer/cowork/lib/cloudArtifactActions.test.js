// A cloud card's own actions on the desktop (ENG-4938) go to the cloud and
// never to the local server.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { BASE, deleteArtifact } from '../api';
import { cloudMenuAllows, deleteCloudArtifact, stopSharingCloudArtifact } from './cloudArtifactActions';
import { toCloudArtifact } from './cloudItems';

const ID = '0123456789abcdef0123456789abcdef';
const card = toCloudArtifact({ id: ID, projectId: 'p-cloud', publishedUrl: 'https://pages/x' });

function respond(status, body) {
  return vi.fn(async () => new Response(body == null ? null : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('cloud artifact actions', () => {
  it('offers Delete and Stop sharing on a cloud card, not local-only items', () => {
    for (const id of ['open', 'preview', 'copy-url', 'publish', 'unpublish', 'delete']) {
      expect(cloudMenuAllows(card, { id })).toBe(true);
    }
    for (const id of ['reveal', 'download', 'update', 'share-live-app', 'remove-from-project']) {
      expect(cloudMenuAllows(card, { id })).toBe(false);
    }
    expect(cloudMenuAllows({ ...card, publishedUrl: '' }, { id: 'open' })).toBe(false);
    expect(cloudMenuAllows({ path: '/local.html' }, { id: 'reveal' })).toBe(true);
  });

  it('deletes in the cloud, by its org-mode route', async () => {
    const fetchMock = respond(204, null);
    vi.stubGlobal('fetch', fetchMock);
    await deleteCloudArtifact(card);
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/cloud/artifacts/${ID}?project_id=p-cloud`);
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });

  it('never deletes a cloud card on the local server, whichever caller asks', async () => {
    const fetchMock = respond(204, null);
    vi.stubGlobal('fetch', fetchMock);
    await deleteArtifact(card);
    expect(fetchMock.mock.calls[0][0].startsWith(`${BASE}/cloud/`)).toBe(true);
  });

  it('stops sharing through the cloud access route, narrowing it to its owner', async () => {
    const fetchMock = respond(200, { url: 'https://pages/x', accessMode: 'restricted' });
    vi.stubGlobal('fetch', fetchMock);
    await stopSharingCloudArtifact(card);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/cloud/artifacts/workspace/p-cloud/${ID}/access`);
    expect(init.method).toBe('PUT');
    const { access } = JSON.parse(init.body);
    expect(access.mode).toBe('restricted');
    expect(Object.entries(access).some(([k, v]) => /owner_?only/i.test(k) && v === true)).toBe(true);
  });

  it('says a cloud refusal is the cloud\'s', async () => {
    vi.stubGlobal('fetch', respond(409, { detail: { code: 'cloud_sign_in_required' } }));
    await expect(deleteCloudArtifact(card)).rejects.toMatchObject({ cloudKind: 'signedOut' });
  });
});
