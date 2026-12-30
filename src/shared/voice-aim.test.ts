import { describe, expect, it } from 'vitest';
import { AIM_CHAIN_MAX_MS, AIM_CHAIN_MIN_MS, AIM_FIRST_MS, aimFlightMs, aimOf } from './voice-aim';

// The action orb: what each step shows, where it goes, and how long it flies.
describe('the action orb for a step', () => {
  const at = { x: 10, y: 20 };
  it('names the stage for each kind of step, at its point', () => {
    expect(aimOf({ kind: 'element.press' }, at)).toEqual({ stage: 'click', point: at });
    expect(aimOf({ kind: 'pointer.click', args: { count: 2 } }, at)?.stage).toBe('double');
    expect(aimOf({ kind: 'pointer.double_click' }, at)?.stage).toBe('double');
    expect(aimOf({ kind: 'pointer.hover' }, at)?.stage).toBe('aim');
    expect(aimOf({ kind: 'element.type' }, at)?.stage).toBe('type');
    expect(aimOf({ kind: 'pointer.scroll', args: { dy: -3 } }, at)).toEqual({ stage: 'scroll', point: at, dir: 'up' });
    expect(aimOf({ kind: 'pointer.scroll', args: { direction: 'left' } }, at)?.dir).toBe('left');
    expect(aimOf({ kind: 'pointer.drag', args: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } } }, null)).toEqual({ stage: 'drag', point: { x: 3, y: 4 }, from: { x: 1, y: 2 } });
    expect(aimOf({ kind: 'read.screen' }, null)).toEqual({ stage: 'look', point: null });
  });
  it("prefers the step's own point; typing with no element goes to the focused field; nowhere to go is null", () => {
    expect(aimOf({ kind: 'element.press', target: { point: { x: 5, y: 6 } } }, at)?.point).toEqual({ x: 5, y: 6 });
    expect(aimOf({ kind: 'key.type' }, null, { x: 7, y: 8 })).toEqual({ stage: 'type', point: { x: 7, y: 8 } });
    expect(aimOf({ kind: 'element.press' }, null)).toBeNull();
    expect(aimOf({ kind: 'key.press' }, at)).toBeNull();
    expect(aimOf({ kind: 'window.minimize' }, at)).toBeNull();
  });
  it('flies out of the bear orb in 550 ms, then by the distance (250-550 ms); not at all when it is there', () => {
    expect(aimFlightMs(null, at)).toBe(AIM_FIRST_MS);
    expect(aimFlightMs(at, { x: 11, y: 21 })).toBe(0);
    expect(aimFlightMs(at, { x: 60, y: 20 })).toBe(AIM_CHAIN_MIN_MS);
    expect(aimFlightMs(at, { x: 3000, y: 20 })).toBe(AIM_CHAIN_MAX_MS);
  });
});
