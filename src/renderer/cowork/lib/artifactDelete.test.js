import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => []);
vi.mock('../api', () => ({
  unpublishArtifact: vi.fn(async (path) => { calls.push(['unpublish', path]); return { status: 'ok' }; }),
}));
vi.mock('./artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(async () => { calls.push(['delete']); }),
}));
vi.mock('./artifactShareAnalytics', () => ({
  reportWithdrawal: vi.fn((artifact, { entry, before, leftLive }) => { calls.push(['report', entry, leftLive, before]); }),
  shareSnapshot: (artifact) => ({ snapshotOf: artifact.id }),
}));

import { deleteArtifactWithPage } from './artifactDelete';
import { deleteArtifactAndSync } from './artifactsStore';

const ARTIFACT = { id: 'a1', path: '/p/a1/doc.cdoc.json' };
const BEFORE = { access: 'public' };

beforeEach(() => {
  calls.length = 0;
  vi.mocked(deleteArtifactAndSync).mockImplementation(async () => { calls.push(['delete']); });
});

describe('deleteArtifactWithPage', () => {
  it('on desktop unpublishes the given page before the delete', async () => {
    const out = await deleteArtifactWithPage(ARTIFACT, {
      orgMode: false, published: true, unpublishPath: '/p/a1/doc.html', entry: 'viewer_delete', before: BEFORE,
    });
    expect(calls).toEqual([['unpublish', '/p/a1/doc.html'], ['report', 'viewer_delete', false, BEFORE], ['delete']]);
    expect(out).toEqual({ leftLive: '' });
  });

  it('takes the path, share state and snapshot from the card by default', async () => {
    await deleteArtifactWithPage({ ...ARTIFACT, publishedUrl: 'https://view.example/a1' }, { orgMode: false, entry: 'list_delete' });
    expect(calls).toEqual([['unpublish', ARTIFACT.path], ['report', 'list_delete', false, { snapshotOf: 'a1' }], ['delete']]);
  });

  it('in org mode leaves the takedown to the server and reports it once the delete succeeds', async () => {
    await deleteArtifactWithPage(ARTIFACT, { orgMode: true, published: true, entry: 'rail_delete', before: BEFORE });
    expect(calls).toEqual([['delete'], ['report', 'rail_delete', undefined, BEFORE]]);
  });

  it('reports no withdrawal for an artifact that was never shared', async () => {
    await deleteArtifactWithPage(ARTIFACT, { orgMode: false, entry: 'viewer_delete' });
    expect(calls).toEqual([['delete']]);
  });

  it('reports nothing when the delete fails', async () => {
    vi.mocked(deleteArtifactAndSync).mockRejectedValueOnce(new Error('nope'));
    await expect(deleteArtifactWithPage(ARTIFACT, {
      orgMode: true, published: true, entry: 'viewer_delete', before: BEFORE,
    })).rejects.toThrow('nope');
    expect(calls).toEqual([]);
  });
});
