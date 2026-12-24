import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useBlobImage } from './useBlobImage';

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

it('releases a local file on replacement and never reuses its revoked URL', async () => {
  const file = new File(['image'], 'file.png');
  let finish!: (blob: Blob) => void;
  const load = vi.fn(() => new Promise<Blob>((resolve) => { finish = resolve; }));
  const { result, rerender, unmount } = renderHook(
    (source: Blob | string) => useBlobImage(source, load),
    { initialProps: file as Blob | string },
  );
  expect(result.current.src).toBe('blob:first');
  expect(load).not.toHaveBeenCalled();
  rerender('pending.png');
  expect(result.current).toEqual({ src: '', failed: false });
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:first');
  rerender(file);
  await act(async () => { finish(new Blob(['late'])); });
  expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
  expect(result.current.src).toBe('blob:second');
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:second');
});

it('reloads the same path with a new loader and discards a stale failure', async () => {
  let fail!: (reason: Error) => void;
  const pending = () => new Promise<Blob>((_, reject) => { fail = reject; });
  const { result, rerender } = renderHook(
    (load: () => Promise<Blob>) => useBlobImage('chart.png', load),
    { initialProps: pending },
  );
  rerender(async () => new Blob(['new']));
  await waitFor(() => expect(result.current.src).toBe('blob:first'));
  await act(async () => { fail(new Error('old request')); });
  expect(result.current).toEqual({ src: 'blob:first', failed: false });
});
