import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AIM_FIRST_MS, AIM_REST_MS } from '../../shared/voice-aim';
import { planFlight, pointAt } from './flight';

/*
 * The action orb (voice-aim.ts, the owner's design): the bear orb stays home; a smaller orb in its look comes out of
 * it, flies to what a voice step is about to touch (main waits out the flight, so the step happens as it lands),
 * shows what the step does there (data-action: click, double, type, scroll, drag, look, think, ask, done, stuck), and
 * after the last step rests, then flies back and merges into the bear orb with a ripple. A stop hides it at once.
 * Anton's preview flight (a widget's target) uses it too: the bear orb no longer leaves home.
 * Reduced motion: it jumps, and its stages hold still colours.
 */

/** How long the bear orb's ripple lasts when the action orb merges back. */
export const MERGE_MS = 380;
/** Where it waits, thinking, while it hasn't left: beside the bear orb, up and to its side. */
export const BESIDE = { x: -38, y: -30 };

/**
 * @param {{x: number, y: number}} home - the bear orb's centre
 * @param {() => boolean} reducedMotion
 */
export function useActionOrb(home, reducedMotion) {
  const [orb, setOrb] = useState(null);
  const [merging, setMerging] = useState(false);
  const homeRef = useRef(home);
  useEffect(() => { homeRef.current = home; }, [home]);
  const at = useRef(null);
  const frame = useRef(0);
  const rest = useRef(null);
  const mergeTimer = useRef(null);
  // Out beside the bear orb only to think (it never flew to a target).
  const beside = useRef(false);
  const stop = () => { cancelAnimationFrame(frame.current); clearTimeout(rest.current); };

  // To `to` over `ms` (the flight's own length when null), along the widget's curve; then `landed`.
  const fly = useCallback((to, ms, shown, landed) => {
    stop();
    const from = at.current ?? homeRef.current;
    const still = reducedMotion();
    const plan = planFlight(from, to, still);
    if (ms !== null && !still) plan.duration = ms / 1000;
    const started = performance.now();
    const step = (now) => {
      const f = plan.duration === 0 ? 1 : Math.min(1, (now - started) / (plan.duration * 1000));
      const p = pointAt(plan, f);
      at.current = p;
      setOrb((o) => ({ ...(o || {}), ...shown, x: p.x, y: p.y, flying: f < 1 }));
      if (f < 1) frame.current = requestAnimationFrame(step);
      else landed?.();
    };
    frame.current = requestAnimationFrame(step);
  }, [reducedMotion]);

  const merge = useCallback(() => {
    at.current = null;
    beside.current = false;
    setOrb(null);
    if (reducedMotion()) return;
    setMerging(true);
    clearTimeout(mergeTimer.current);
    mergeTimer.current = setTimeout(() => setMerging(false), MERGE_MS);
  }, [reducedMotion]);

  const goHome = useCallback(() => {
    if (!at.current) return;
    fly(homeRef.current, AIM_FIRST_MS, { stage: 'home', label: '' }, merge);
  }, [fly, merge]);

  /** main's `aim`: to (x, y) over `ms`, showing `stage` on landing; with no point, `stage` where it is. */
  const aim = useCallback((event) => {
    const shown = { label: event.label || '', dir: event.dir || null, from: event.from || null };
    if (typeof event.x !== 'number' || typeof event.y !== 'number') {
      // Thinking with the orb home: it comes out beside the bear orb, and goes back in when the thinking is over.
      if (event.stage === 'clear') {
        if (beside.current) { beside.current = false; merge(); return; }
        setOrb((o) => (o && o.stage === 'think' ? { ...o, stage: 'aim' } : o));
        return;
      }
      if (!at.current && event.stage === 'think') {
        beside.current = true;
        const p = { x: homeRef.current.x + BESIDE.x, y: homeRef.current.y + BESIDE.y };
        fly(p, reducedMotion() ? 0 : 240, { ...shown, stage: 'think' });
        return;
      }
      if (at.current) { clearTimeout(rest.current); setOrb((o) => (o ? { ...o, stage: event.stage } : o)); }
      return;
    }
    beside.current = false;
    fly({ x: event.x, y: event.y }, typeof event.ms === 'number' ? event.ms : null, { ...shown, stage: 'aim' },
      () => setOrb((o) => (o ? { ...o, stage: event.stage } : o)));
  }, [fly, merge, reducedMotion]);

  /** main's `aim_end`: how the steps ended, shown where it is; then home after a rest. A stop: gone at once. */
  const end = useCallback((how) => {
    if (how === 'stopped') { stop(); at.current = null; setOrb(null); return; }
    if (!at.current) return;
    setOrb((o) => (o ? { ...o, stage: how } : o));
    clearTimeout(rest.current);
    rest.current = setTimeout(goHome, AIM_REST_MS);
  }, [goHome]);

  /** Anton's preview: out to a widget's target with its label, or back home (null). */
  const preview = useCallback((target) => {
    if (target) fly({ x: target.x, y: target.y }, null, { stage: 'aim', label: target.label || '', dir: null, from: null });
    else goHome();
  }, [fly, goHome]);

  useEffect(() => () => { stop(); clearTimeout(mergeTimer.current); }, []);
  return useMemo(() => ({ orb, merging, aim, end, preview }), [orb, merging, aim, end, preview]);
}

/** The action orb, over everything in the widget's window (click-through). */
export function ActionOrb({ orb }) {
  if (!orb) return null;
  return (
    <div className="cw-action" style={{ left: orb.x, top: orb.y }} data-action={orb.stage} data-dir={orb.dir || undefined} data-flying={orb.flying ? 'true' : undefined} aria-hidden="true">
      <span className="cw-action-orb"><span className="cw-action-fill" /></span>
      {orb.label && <span className="cw-preview-label cw-action-label">{orb.label}</span>}
    </div>
  );
}
