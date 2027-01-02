import { describe, expect, it, vi } from 'vitest';

/* Settings tests mock the api module wholesale, often without BASE. Settings
   imports this module through its Work pane, so it must load without reading
   BASE; a read fails only the request that needs it. */
vi.mock('../../api', () => ({ authFetch: vi.fn() }));

describe('branchPrefix', () => {
  it('loads under an api mock with no BASE, and only its requests fail', async () => {
    const { readBranchPrefix, saveBranchPrefix } = await import('./branchPrefix');
    await expect(readBranchPrefix()).rejects.toThrow(/BASE/);
    await expect(saveBranchPrefix('jdoe')).resolves.toEqual({ ok: false, error: 'failed' });
  });
});
