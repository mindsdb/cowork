/* The wait the sidecar's start makes for the home's one-time pass, and its
 * limit: a pass that never settles, as one blocked on a dead network mount
 * inside the home, must not hold the start, or a quit behind it, for good. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);

import { HOME_PASS_WAIT_LIMIT_MS, holdForHomePass, homePassIsHeld, untilHomePassFinishes } from './home-pass-gate';

const LET_GO = 'home_pass_gate_let_the_start_go_on_before_the_home_pass_finished';
const letGo = () => diagnostics.diagnostic.mock.calls.filter(([, level, event]) => level === 'WARNING' && event === LET_GO);

describe('holdForHomePass', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    diagnostics.diagnostic.mockClear();
  });
  afterEach(() => {
    holdForHomePass(Promise.resolve());
    vi.useRealTimers();
  });

  it('lets the start go on, with a warning, once a pass that never settles has run past the limit', async () => {
    let done = false;
    holdForHomePass(new Promise<void>(() => {}));
    void untilHomePassFinishes().then(() => {
      done = true;
    });

    await vi.advanceTimersByTimeAsync(HOME_PASS_WAIT_LIMIT_MS - 1);
    expect([done, homePassIsHeld(), letGo()]).toEqual([false, true, []]);

    await vi.advanceTimersByTimeAsync(1);
    expect([done, homePassIsHeld(), letGo()]).toEqual([true, false, [expect.anything()]]);
  });

  it('lets the start go on as soon as the pass settles, with no warning and no timer left', async () => {
    let finish: () => void = () => {};
    holdForHomePass(new Promise<void>((resolve) => {
      finish = resolve;
    }));
    expect(homePassIsHeld()).toBe(true);

    finish();
    await untilHomePassFinishes();

    expect(homePassIsHeld()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(HOME_PASS_WAIT_LIMIT_MS);
    expect(letGo()).toEqual([]);
  });

  it('still requires a successful tool check after the home walk times out', async () => {
    const check = vi.fn(async () => { throw new Error('tool cleanup failed'); });
    holdForHomePass(new Promise<void>(() => {}), 50, check);
    await vi.advanceTimersByTimeAsync(50);
    await expect(untilHomePassFinishes()).rejects.toThrow('tool cleanup failed');
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('is not held by an earlier pass once a later hold replaces it', async () => {
    holdForHomePass(new Promise<void>(() => {}));
    holdForHomePass(Promise.resolve());
    await untilHomePassFinishes();

    expect(homePassIsHeld()).toBe(false);
  });
});
