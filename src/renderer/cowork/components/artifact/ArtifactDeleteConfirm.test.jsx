// The delete confirm hook: what `request` was given reaches the delete, and
// the dialog closes whichever way the delete went.

import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useArtifactDeleteConfirm } from './ArtifactDeleteConfirm';

describe('useArtifactDeleteConfirm', () => {
  it('hands the requested artifact to the delete on confirm', async () => {
    const work = vi.fn(async () => {});
    const { result } = renderHook(() => useArtifactDeleteConfirm());
    const artifact = { path: '/a/index.html' };

    act(() => result.current.request(artifact));
    expect(result.current.target).toBe(artifact);
    expect(result.current.dialog(work).open).toBe(true);

    await act(() => result.current.dialog(work).onConfirm());
    expect(work).toHaveBeenCalledWith(artifact);
    expect(result.current.dialog(work).open).toBe(false);
  });

  it('hands null to the delete of a fixed artifact', async () => {
    const work = vi.fn(async () => {});
    const { result } = renderHook(() => useArtifactDeleteConfirm());

    act(() => result.current.request());
    await act(() => result.current.dialog(work).onConfirm());
    expect(work).toHaveBeenCalledWith(null);
  });

  it('closes even when the delete throws', async () => {
    const work = vi.fn(async () => { throw new Error('nope'); });
    const { result } = renderHook(() => useArtifactDeleteConfirm());

    act(() => result.current.request({ path: '/a/index.html' }));
    await act(() => expect(result.current.dialog(work).onConfirm()).rejects.toThrow('nope'));
    expect(result.current.dialog(work).open).toBe(false);
    expect(result.current.busy).toBe(false);
  });

  it('ignores a close while the delete runs', async () => {
    let finish;
    const work = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useArtifactDeleteConfirm());

    act(() => result.current.request({ path: '/a/index.html' }));
    let pending;
    act(() => { pending = result.current.dialog(work).onConfirm(); });
    expect(result.current.busy).toBe(true);
    act(() => result.current.dialog(work).onClose());
    expect(result.current.dialog(work).open).toBe(true);

    await act(async () => { finish(); await pending; });
    expect(result.current.dialog(work).open).toBe(false);
  });
});
