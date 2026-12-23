import { afterEach, describe, expect, it, vi } from 'vitest';

const diagnostic = vi.hoisted(() => vi.fn());
vi.mock('../shared/diagnostics', () => ({ diagnostic }));

import { SLOW_STEP_MS, logIfSlow } from './slow-step';

/** A clock that reads `start`, then `start + took`. */
const clock = (took: number) => {
  const reads = [1000, 1000 + took];
  return () => reads.shift() ?? 0;
};

afterEach(() => diagnostic.mockClear());

describe('logIfSlow', () => {
  it('logs a slow step with how long it took, and returns its result', async () => {
    await expect(logIfSlow('sign_in_slow_step', async () => 'done', clock(SLOW_STEP_MS))).resolves.toBe('done');
    expect(diagnostic).toHaveBeenCalledWith('main.slow-step', 'WARNING', 'sign_in_slow_step', { duration_ms: SLOW_STEP_MS });
  });

  it('says nothing about a quick step', async () => {
    await logIfSlow('sign_in_slow_step', async () => 'done', clock(SLOW_STEP_MS - 1));
    expect(diagnostic).not.toHaveBeenCalled();
  });

  it('logs a slow step that failed, and lets the failure through', async () => {
    const failing = async () => { throw new Error('no server'); };
    await expect(logIfSlow('sign_in_slow_step', failing, clock(120_000))).rejects.toThrow('no server');
    expect(diagnostic).toHaveBeenCalledWith('main.slow-step', 'WARNING', 'sign_in_slow_step', { duration_ms: 120_000 });
  });
});
