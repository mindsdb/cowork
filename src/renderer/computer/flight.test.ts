import { describe, expect, it } from 'vitest';
import { easeInOut, planFlight, pointAt } from './flight';

describe('the flight to a target', () => {
  it('lifts the control point by min(d * 0.22, 110)', () => {
    expect(planFlight({ x: 0, y: 100 }, { x: 100, y: 100 }).control).toEqual({ x: 50, y: 100 - 22 });
    expect(planFlight({ x: 0, y: 500 }, { x: 2000, y: 500 }).control).toEqual({ x: 1000, y: 390 });
  });

  it('takes d / 900 seconds, clamped to 0.55 to 1.2', () => {
    expect(planFlight({ x: 0, y: 0 }, { x: 90, y: 0 }).duration).toBe(0.55);
    expect(planFlight({ x: 0, y: 0 }, { x: 900, y: 0 }).duration).toBe(1);
    expect(planFlight({ x: 0, y: 0 }, { x: 5000, y: 0 }).duration).toBe(1.2);
  });

  it('jumps with reduced motion', () => {
    const plan = planFlight({ x: 0, y: 0 }, { x: 500, y: 300 }, true);
    expect(plan.duration).toBe(0);
    expect(pointAt(plan, 0)).toEqual({ x: 500, y: 300 });
  });

  it('starts and ends on its points, eased', () => {
    const plan = planFlight({ x: 0, y: 0 }, { x: 400, y: 0 });
    expect(pointAt(plan, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAt(plan, 1)).toEqual({ x: 400, y: 0 });
    expect(pointAt(plan, 0.5).y).toBeLessThan(0);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(0.1)).toBeLessThan(0.1);
  });
});
