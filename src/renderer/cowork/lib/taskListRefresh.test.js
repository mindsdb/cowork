import { describe, expect, it, vi } from 'vitest';
import { createTaskListRefresher, startedCids } from './taskListRefresh';

describe('createTaskListRefresher (ENG-5491)', () => {
  it('runs one load at a time: a call while one runs shares it', async () => {
    let finish;
    const load = vi.fn(() => new Promise((r) => { finish = r; }));
    const refresh = createTaskListRefresher(load, { minGapMs: 0 });
    const a = refresh();
    const b = refresh({ force: true });
    expect(b).toBe(a);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await a;
  });

  it('skips a call within the gap, unless forced', async () => {
    let t = 1000;
    const load = vi.fn(async () => {});
    const refresh = createTaskListRefresher(load, { minGapMs: 8000, now: () => t });
    await refresh();
    t += 3000;
    expect(refresh()).toBeNull();
    await refresh({ force: true });
    expect(load).toHaveBeenCalledTimes(2);
    t += 9000;
    await refresh();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps going after a failed load', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const refresh = createTaskListRefresher(load, { minGapMs: 0 });
    await expect(refresh()).resolves.toBeUndefined();
    await refresh();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('startedCids', () => {
  it('lists the conversations that newly appear', () => {
    expect(startedCids(new Set(['a']), ['a', 'b', 'b', 'c'])).toEqual(['b', 'c']);
    expect(startedCids([], [])).toEqual([]);
  });
});
