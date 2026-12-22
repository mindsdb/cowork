import { describe, expect, it } from 'vitest';
import { ownerPidsOf, worldChanges } from '../live/lib/guard.mjs';

const w = (id: number, pid: number, spaces: number[], on: boolean) => ({ id, pid, spaces, on });

describe('the live case guard', () => {
  const before = { spaces: [1, 6, 6870], windows: [w(10, 500, [1], true), w(11, 500, [], false), w(20, 900, [6870], true)] };
  const owner = ownerPidsOf(before, new Set([900]));
  it('passes when only the app under test and new harness processes changed', () => {
    const after = { spaces: [1, 6, 6870], windows: [...before.windows.slice(0, 2), w(20, 900, [6], true), w(30, 777, [6870], true)] };
    expect(worldChanges(before, after, owner)).toEqual([]);
  });
  it('fails on a new Space, an unhidden or moved window of the person, or a new window of theirs', () => {
    const after = { spaces: [1, 6, 6870, 6930], windows: [w(10, 500, [6930], true), w(11, 500, [6870], true), w(12, 500, [6870], true), before.windows[2]] };
    expect(worldChanges(before, after, owner)).toEqual([
      'a new Space appeared (6930)', 'window 10 of pid 500 changed Space', 'window 11 of pid 500 appeared', 'a new window of pid 500',
    ]);
  });
});
