/*
 * The action orb (ENG-5770, the owner's voice pointer): a small orb, the widget orb's look, that comes out of
 * the widget orb, flies to what a voice computer step is about to touch, shows what the step does there, and
 * flies back into the widget orb when the steps end. Main sends it each step's target before the step runs and
 * waits out the flight (computer-nav.ts runActions); the widget draws it (ComputerWidget.jsx). Both read the
 * stage and the flight time from here, so the step happens as the orb lands.
 */

export interface AimPoint { x: number; y: number }

/** What the orb shows: where it is going, and what the step does there. */
export type AimStage =
  | 'aim' | 'click' | 'double' | 'type' | 'scroll' | 'drag'
  | 'look' | 'think' | 'ask' | 'done' | 'stuck' | 'stopped'
  /** The thinking it showed is over (the step came back). */
  | 'clear';

export const AIM_STAGES: readonly AimStage[] = ['aim', 'click', 'double', 'type', 'scroll', 'drag', 'look', 'think', 'ask', 'done', 'stuck', 'stopped', 'clear'];

/** The first flight, out of the widget orb: the short end of the widget's own flight (flight.ts, 0.55–1.2 s). */
export const AIM_FIRST_MS = 550;
/** From one target to the next: quicker, by the distance. */
export const AIM_CHAIN_MIN_MS = 250;
export const AIM_CHAIN_MAX_MS = 550;
/** After the last step, how long the orb stays at the last target before it flies home. */
export const AIM_REST_MS = 1500;

/** How long the orb flies to `to`: out of the widget orb (no `from`), or from the last target. 0 when it's there. */
export function aimFlightMs(from: AimPoint | null, to: AimPoint): number {
  if (!from) return AIM_FIRST_MS;
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d < 4) return 0;
  return Math.round(Math.min(AIM_CHAIN_MAX_MS, Math.max(AIM_CHAIN_MIN_MS, d / 0.9 / 2)));
}

export interface AimOf {
  stage: AimStage;
  /** Where the step acts, in the helper's screen points; null when it acts where the orb is (a look). */
  point: AimPoint | null;
  /** A scroll's direction, for the fill's slide. */
  dir?: 'up' | 'down' | 'left' | 'right';
  /** A drag's grab point, for the tether. */
  from?: AimPoint;
}

interface AimAction { kind: string; args?: Record<string, unknown>; target?: Record<string, unknown> }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pointOf = (v: unknown): AimPoint | null => {
  const p = v as { x?: unknown; y?: unknown } | null | undefined;
  const x = num(p?.x);
  const y = num(p?.y);
  return x !== null && y !== null ? { x, y } : null;
};

/**
 * The orb's stage for a step, and where it acts: the step's own point, else its element's (`at`), else, for
 * typing, the field with the focus (`focused`). Null for a step with nowhere to go (a key press, a window step).
 */
export function aimOf(action: AimAction, at: AimPoint | null, focused: AimPoint | null = null): AimOf | null {
  const a = action.args ?? {};
  const point = pointOf(action.target?.point) ?? at;
  switch (action.kind) {
    case 'pointer.click': case 'element.press': case 'element.click': case 'element.toggle':
      return point ? { stage: (num(a.count) ?? 1) > 1 ? 'double' : 'click', point } : null;
    case 'pointer.double_click':
      return point ? { stage: 'double', point } : null;
    case 'pointer.move': case 'pointer.hover': case 'element.focus':
      return point ? { stage: 'aim', point } : null;
    case 'key.type': case 'element.type': case 'element.set': case 'element.clear': {
      const where = action.kind === 'key.type' ? pointOf(action.target?.point) ?? at ?? focused : point;
      return where ? { stage: 'type', point: where } : null;
    }
    case 'pointer.scroll': {
      const dy = num(a.dy);
      const dx = num(a.dx);
      const said = String(a.direction ?? '');
      const dir = said === 'up' || said === 'down' || said === 'left' || said === 'right' ? said
        : dy !== null && dy !== 0 ? (dy < 0 ? 'up' : 'down') : dx !== null && dx !== 0 ? (dx < 0 ? 'left' : 'right') : 'down';
      return point ? { stage: 'scroll', point, dir } : null;
    }
    case 'pointer.drag': case 'pointer.drag_select': {
      const from = pointOf(a.from) ?? point;
      const to = pointOf(a.to);
      return to ? { stage: 'drag', point: to, ...(from ? { from } : {}) } : null;
    }
    case 'read.window': case 'read.element': case 'read.screen':
      return { stage: 'look', point: null };
    default:
      return null;
  }
}
