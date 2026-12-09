import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const start = vi.hoisted(() => ({ settles: null as Promise<void> | null }));
vi.mock('../server-process', () => ({ untilServerStartSettles: () => start.settles }));

import { waitForReapedStartToSettle } from './quit-wait';

/* Starts the wait and reports whether it has resolved yet. */
function startWaiting(): () => boolean {
  let done = false;
  void waitForReapedStartToSettle().then(() => { done = true; });
  return () => done;
}

beforeEach(() => {
  vi.useFakeTimers();
  start.settles = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('waitForReapedStartToSettle', () => {
  it('resolves at once when no start is in progress', async () => {
    const done = startWaiting();

    await vi.advanceTimersByTimeAsync(0);

    expect(done()).toBe(true);
  });

  it('waits for a start in progress, and resolves when it settles', async () => {
    let settle!: () => void;
    start.settles = new Promise<void>((resolve) => { settle = resolve; });
    const done = startWaiting();

    await vi.advanceTimersByTimeAsync(9_999);
    expect(done()).toBe(false);

    settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
  });

  it('stops waiting after 10 s for a start that never settles', async () => {
    start.settles = new Promise<void>(() => {});
    const done = startWaiting();

    await vi.advanceTimersByTimeAsync(9_999);
    expect(done()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  });
});
