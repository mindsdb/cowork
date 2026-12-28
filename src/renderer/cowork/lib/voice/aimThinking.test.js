import { describe, expect, it, vi } from 'vitest';
import { createAimThinking } from './aimThinking';

describe("the action orb's think", () => {
  it('thinks while a call runs and clears when it comes back, once for overlapping calls, even on a failure', async () => {
    const aimStage = vi.fn();
    const thinking = createAimThinking(aimStage);
    let finish;
    const slow = thinking(() => new Promise((r) => { finish = r; }));
    const failing = thinking(async () => { throw new Error('boom'); });
    const a = slow('x');
    expect(aimStage.mock.calls).toEqual([['think']]);
    await expect(failing()).rejects.toThrow('boom');
    expect(aimStage.mock.calls).toEqual([['think']]);
    finish('picked');
    await expect(a).resolves.toBe('picked');
    expect(aimStage.mock.calls).toEqual([['think'], ['clear']]);
  });
  it('an orb that cannot be told is no reason to fail', async () => {
    const thinking = createAimThinking(() => { throw new Error('old shell'); });
    await expect(thinking(async () => 1)()).resolves.toBe(1);
  });
});
