import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadArtifactFiles = vi.hoisted(() => vi.fn());
vi.mock('../../lib/artifactBundle', () => ({ loadArtifactFiles }));

import { MULTI_FILE_MIN_INTERVAL_MS, useArtifactMultiFile } from './useArtifactMultiFile';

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

  it('asks once for the same artifact across new objects', () => {
    loadArtifactFiles.mockResolvedValue({ multi_file: false });
    const { rerender } = renderHook(({ a }) => useArtifactMultiFile(a, '1'), { initialProps: { a: deck } });
    rerender({ a: { ...deck } });
    expect(loadArtifactFiles).toHaveBeenCalledTimes(1);
  });

  // An agent writing a page changes its mtime many times a second.
  it('asks again for a new version at most once per interval, the last of a burst winning', async () => {
    vi.useFakeTimers();
    try {
      loadArtifactFiles.mockResolvedValue({ multi_file: true });
      const { result, rerender } = renderHook(({ v }) => useArtifactMultiFile(deck, v), { initialProps: { v: 1 } });
      await act(async () => {});
      expect(result.current).toBe(true);

      for (let v = 2; v <= 20; v += 1) rerender({ v });
      expect(loadArtifactFiles).toHaveBeenCalledTimes(1);
      // The previous answer holds meanwhile.
      expect(result.current).toBe(true);

      await act(async () => { vi.advanceTimersByTime(MULTI_FILE_MIN_INTERVAL_MS); });
      expect(loadArtifactFiles).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
