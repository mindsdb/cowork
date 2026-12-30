import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererReady } from './renderer-ready';

function windowContents(loading = true) {
  return Object.assign(new EventEmitter(), {
    isLoading: () => loading,
    isDestroyed: vi.fn(() => false),
  });
}

afterEach(() => { vi.useRealTimers(); });

it.each([false, true])('waits for the replacement window when the first loaded = %s', async (loaded) => {
  vi.useFakeTimers();
  const boot = createRendererReady();
  const done = vi.fn();
  void boot.ready.then(done);
  const first = windowContents();
  boot.watch(first);
  if (loaded) first.emit('did-finish-load');
  first.isDestroyed.mockReturnValue(true);
  const replacement = windowContents();
  boot.watch(replacement);
  await vi.advanceTimersByTimeAsync(2000);
  expect(done).not.toHaveBeenCalled();

  replacement.emit('did-finish-load');
  await vi.advanceTimersByTimeAsync(1500);
  expect(done).toHaveBeenCalledOnce();
});

it('allows an already loaded renderer to settle and ignores later windows', async () => {
  vi.useFakeTimers();
  const boot = createRendererReady();
  const done = vi.fn();
  void boot.ready.then(done);
  boot.watch(windowContents(false));
  await vi.advanceTimersByTimeAsync(1499);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toHaveBeenCalledOnce();
  const next = windowContents();
  boot.watch(next);
  expect(next.listenerCount('did-finish-load')).toBe(0);
});
