import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadArtifactFiles = vi.hoisted(() => vi.fn());
vi.mock('../../lib/artifactBundle', () => ({ loadArtifactFiles }));

import { useArtifactMultiFile } from './useArtifactMultiFile';

const deck = { id: 'a1', ext: '.html', path: '/p/deck/index.html', draftUrl: '/api/v1/artifacts/drafts/p/a1/index.html' };

beforeEach(() => {
  loadArtifactFiles.mockReset();
});

describe('useArtifactMultiFile', () => {
  it("is the server's multi_file, once it answers", async () => {
    loadArtifactFiles.mockResolvedValue({ multi_file: true, files: [], total_bytes: 0 });
    const { result } = renderHook(() => useArtifactMultiFile(deck, '1'));
    expect(result.current).toBe(false);

    await act(async () => {});
    expect(result.current).toBe(true);
  });

  it('is false on a server without the route, and on a failure', async () => {
    loadArtifactFiles.mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(({ v }) => useArtifactMultiFile(deck, v), { initialProps: { v: '1' } });
    await act(async () => {});
    expect(result.current).toBe(false);

    loadArtifactFiles.mockRejectedValueOnce(new Error('boom'));
    rerender({ v: '2' });
    await act(async () => {});
    expect(result.current).toBe(false);
  });

  it('asks nothing for anything but an HTML artifact', () => {
    renderHook(() => useArtifactMultiFile({ id: 'a1', path: '/p/model.xlsx' }));
    expect(loadArtifactFiles).not.toHaveBeenCalled();
  });

  it('asks once for the same artifact across new objects, and again for a new version', async () => {
    loadArtifactFiles.mockResolvedValue({ multi_file: false });
    const { rerender } = renderHook(({ a, v }) => useArtifactMultiFile(a, v), { initialProps: { a: deck, v: '1' } });
    rerender({ a: { ...deck }, v: '1' });
    expect(loadArtifactFiles).toHaveBeenCalledTimes(1);

    rerender({ a: { ...deck }, v: '2' });
    expect(loadArtifactFiles).toHaveBeenCalledTimes(2);
    await act(async () => {});
  });
});
