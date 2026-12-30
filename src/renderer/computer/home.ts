/*
 * Where the widget's orb lives when it isn't flying: the bottom-right corner
 * of the work area, 5 px in, or wherever the person dragged it, remembered per
 * display size on this device. The pill and the answer card open on the side
 * that has room.
 */

import type { Point } from './flight';

export const HOME_MARGIN = 5;
export const ORB = 52;
/** A press that moves less than this is a click, not a drag. */
export const DRAG_THRESHOLD = 4;

const half = ORB / 2;

export function defaultHome(width: number, height: number): Point {
  return { x: width - HOME_MARGIN - half, y: height - HOME_MARGIN - half };
}

/** The orb's centre kept wholly on the visible area. */
export function clampHome(p: Point, width: number, height: number): Point {
  const lo = HOME_MARGIN + half;
  return {
    x: Math.min(Math.max(p.x, lo), Math.max(lo, width - lo)),
    y: Math.min(Math.max(p.y, lo), Math.max(lo, height - lo)),
  };
}

export function isDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD;
}

export const homeKey = (width: number, height: number) => `cowork.computer.home.${Math.round(width)}x${Math.round(height)}`;

type Store = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** The saved home for a display of this size, clamped; the default when none is saved or storage fails. */
export function readHome(storage: Store, width: number, height: number): Point {
  try {
    const raw = storage?.getItem(homeKey(width, height));
    const p = raw ? JSON.parse(raw) as Partial<Point> : null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return clampHome({ x: p.x!, y: p.y! }, width, height);
  } catch { /* unreadable: the default */ }
  return defaultHome(width, height);
}

export function writeHome(storage: Store, width: number, height: number, p: Point): void {
  try {
    storage?.setItem(homeKey(width, height), JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) }));
  } catch { /* private storage: it is forgotten at the next launch */ }
}

export interface Placement {
  /** The orb sits left of the pill (it is in the left half). */
  orbLeft: boolean;
  /** The cards open below the orb (it is in the top half). */
  cardsBelow: boolean;
  /** Where the shell is anchored, in CSS pixels. */
  style: { left?: number; right?: number; top?: number; bottom?: number };
}

/** Anchors the shell at the orb, opening toward the side with room. */
export function placement(home: Point, width: number, height: number): Placement {
  const orbLeft = home.x < width / 2;
  const cardsBelow = home.y < height / 2;
  const style: Placement['style'] = {};
  if (orbLeft) style.left = home.x - half;
  else style.right = width - home.x - half;
  if (cardsBelow) style.top = home.y - half;
  else style.bottom = height - home.y - half;
  return { orbLeft, cardsBelow, style };
}
