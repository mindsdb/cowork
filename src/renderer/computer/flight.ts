/*
 * The widget's flight to a target (contract /overlay preview): a quadratic
 * Bézier from where the orb is to the target, its control point lifted above
 * the chord by min(d * 0.22, 110) px, eased in and out, over
 * clamp(d / 900, 0.55, 1.2) seconds. With reduced motion the orb jumps.
 * Adapted from Freefall (https://github.com/walidboulanouar/freefall), MIT License,
 * Copyright (c) 2026 Freefall contributors.
 */

export interface Point { x: number; y: number }

export interface FlightPlan {
  from: Point;
  control: Point;
  to: Point;
  /** Seconds; 0 when the orb should jump. */
  duration: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function planFlight(from: Point, to: Point, reducedMotion = false): FlightPlan {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  const lift = Math.min(d * 0.22, 110);
  const control = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - lift };
  return { from, control, to, duration: reducedMotion || d < 1 ? 0 : clamp(d / 900, 0.55, 1.2) };
}

/** Ease in and out (cubic). */
export function easeInOut(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
}

/** The point on the flight at time fraction `t` (0..1), eased. */
export function pointAt(plan: FlightPlan, t: number): Point {
  if (plan.duration === 0) return plan.to;
  const e = easeInOut(t);
  const a = (1 - e) ** 2;
  const b = 2 * (1 - e) * e;
  const c = e ** 2;
  return {
    x: a * plan.from.x + b * plan.control.x + c * plan.to.x,
    y: a * plan.from.y + b * plan.control.y + c * plan.to.y,
  };
}
