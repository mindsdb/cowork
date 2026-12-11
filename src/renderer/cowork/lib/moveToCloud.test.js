import { afterEach, describe, it, expect, vi } from 'vitest';

const api = vi.hoisted(() => ({ moveArtifactToCloud: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import {
  MOVE_DIALOG_SKIP_KEY, moveDialogSkipped, moveErrorKey, moveToCloud, publishMovesToCloud, setMoveDialogSkipped,
} from './moveToCloud';
import { isCloudItem } from './cloudItems';

const local = { id: '0123456789abcdef0123456789abcdef', projectId: 'p-local', path: '/a/b.html', publishedUrl: 'https://pages/x' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  try { localStorage.clear(); } catch { /* none */ }
});

describe('publishing from the desktop moves to the cloud (ENG-4938)', () => {
  it('decides in one place: desktop, signed in to a reachable cloud, a local artifact', () => {
    const base = { cloudState: 'ready', orgMode: false, artifact: local, isElectron: true };
    expect(publishMovesToCloud(base)).toBe(true);
    // Without a cloud, or signed out, publishing stays the direct desktop publish.
    expect(publishMovesToCloud({ ...base, cloudState: 'unavailable' })).toBe(false);
    expect(publishMovesToCloud({ ...base, cloudState: 'signedOut' })).toBe(false);
    expect(publishMovesToCloud({ ...base, cloudState: 'unreachable' })).toBe(false);
    expect(publishMovesToCloud({ ...base, isElectron: false })).toBe(false);
    expect(publishMovesToCloud({ ...base, orgMode: true })).toBe(false);
    expect(publishMovesToCloud({ ...base, artifact: { ...local, __cloud__: true } })).toBe(false);
    expect(publishMovesToCloud({ ...base, artifact: { ...local, id: 'short' } })).toBe(false);
  });

  it('remembers "Don\'t ask again" per viewer, and survives blocked storage', () => {
    expect(moveDialogSkipped()).toBe(false);
    setMoveDialogSkipped(true);
    expect(localStorage.getItem(MOVE_DIALOG_SKIP_KEY)).toBe('1');
    expect(moveDialogSkipped()).toBe(true);
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    });
    expect(moveDialogSkipped()).toBe(false);
    expect(() => setMoveDialogSkipped(true)).not.toThrow();
  });

  it('moves, then hands back the artifact as a cloud card with its link', async () => {
    api.moveArtifactToCloud.mockResolvedValue({ cloudProjectId: 'p-cloud', artifactId: 'fedcba9876543210fedcba9876543210', slug: 'b', link: 'https://pages/x' });
    const moved = await moveToCloud(local);
    expect(api.moveArtifactToCloud).toHaveBeenCalledWith({ projectId: 'p-local', artifactId: local.id, cloudProjectId: null });
    expect(isCloudItem(moved)).toBe(true);
    expect(moved.projectId).toBe('p-cloud');
    expect(moved.publishedUrl).toBe('https://pages/x');
    expect(moved.path).toBe('cloud:p-cloud/fedcba9876543210fedcba9876543210');
  });

  it('says why a move failed', () => {
    expect(moveErrorKey({ code: 'artifact_already_in_cloud' }).key).toBe('alreadyInCloud');
    expect(moveErrorKey({ code: 'bundle_refused', message: 'Too large' })).toEqual({ key: 'bundleRefused', message: 'Too large' });
    expect(moveErrorKey({ cloudKind: 'signedOut' }).key).toBe('signIn');
    expect(moveErrorKey({ cloudKind: 'unreachable' }).key).toBe('unreachable');
    expect(moveErrorKey({ message: 'boom' })).toEqual({ key: 'failed', message: 'boom' });
  });
});

describe('cloud cards', () => {
  it('reach their draft through the pass-through', async () => {
    const { toCloudArtifact, throughCloud } = await import('./cloudItems');
    expect(throughCloud('/api/v1/artifacts/drafts/p/a')).toBe('/api/v1/cloud/artifacts/drafts/p/a');
    expect(throughCloud('/api/v1/cloud/artifacts/x')).toBe('/api/v1/cloud/artifacts/x');
    expect(throughCloud('https://pages.example/x')).toBe('https://pages.example/x');
    const card = toCloudArtifact({ id: 'a', projectId: 'p', draftUrl: '/api/v1/artifacts/drafts/p/a' });
    expect(card.draftUrl).toBe('/api/v1/cloud/artifacts/drafts/p/a');
    expect(isCloudItem(card)).toBe(true);
  });
});
