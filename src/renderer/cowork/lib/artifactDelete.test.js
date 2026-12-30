import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => []);
vi.mock('../api', () => ({
  unpublishArtifact: vi.fn(async (path) => { calls.push(['unpublish', path]); return { status: 'ok' }; }),
}));
vi.mock('./artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(async () => { calls.push(['delete']); }),
}));
vi.mock('./artifactShareAnalytics', async (importOriginal) => ({
  ...(await importOriginal()),
  reportWithdrawal: vi.fn((artifact, { entry, before, leftLive }) => { calls.push(['report', entry, leftLive, before.audience]); }),
}));

import { deleteArtifactWithPage } from './artifactDelete';
import { deleteArtifactAndSync } from './artifactsStore';

const CARD = { id: 'a1', path: '/p/a1/doc.cdoc.json', publishedUrl: 'https://view.example/a1', accessMode: 'public' };

beforeEach(() => { calls.length = 0; });

describe('deleteArtifactWithPage', () => {
  it('on desktop unpublishes the card\'s path first, as the card is shared', async () => {
    const out = await deleteArtifactWithPage(CARD, { orgMode: false, entry: 'list_delete' });
    expect(calls).toEqual([['unpublish', CARD.path], ['report', 'list_delete', false, 'public'], ['delete']]);
    expect(out).toEqual({ leftLive: '' });
  });

  it('takes the share state from a preview\'s publish controller, and the page to unpublish', async () => {
    const publish = { publishedUrl: 'https://view.example/a1', accessLoaded: false };
    await deleteArtifactWithPage({ id: 'a1', path: CARD.path }, {
      orgMode: false, entry: 'viewer_delete', unpublishPath: '/p/a1/doc.html', publish,
    });
    expect(calls).toEqual([['unpublish', '/p/a1/doc.html'], ['report', 'viewer_delete', false, 'unknown'], ['delete']]);
  });

  it('in org mode leaves the takedown to the server and reports it once the delete succeeds', async () => {
    await deleteArtifactWithPage(CARD, { orgMode: true, entry: 'rail_delete' });
    expect(calls).toEqual([['delete'], ['report', 'rail_delete', undefined, 'public']]);
  });

  it('reports no withdrawal for an artifact that was never shared', async () => {
    await deleteArtifactWithPage({ id: 'a1', path: CARD.path }, { orgMode: false, entry: 'viewer_delete' });
    expect(calls).toEqual([['delete']]);
  });

  it('reports nothing when the delete fails', async () => {
    vi.mocked(deleteArtifactAndSync).mockRejectedValueOnce(new Error('nope'));
    await expect(deleteArtifactWithPage(CARD, { orgMode: true, entry: 'viewer_delete' })).rejects.toThrow('nope');
    expect(calls).toEqual([]);
  });
});
