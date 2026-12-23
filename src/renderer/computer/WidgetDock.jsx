import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../lib/i18n';
import { dockTitle, progressShare } from '../../shared/widget-dock';
import { planFlight, pointAt } from './flight';

/*
 * The orb's dock (the owner's "put lots of love into this", widget-dock.ts): a widget minimized with its − button
 * comes into the bear orb as a glowing teal dot, along the widget's own flight curve (flight.ts), and the orb takes it
 * in with a small ripple; restoring flies the dot back out to the widget's spot, where its window unfolds. Hovering
 * the orb unfurls the list of minimized widgets: a HUD panel in the widgets' own look (teal, monospace titles,
 * bracket corners, a scan line), each a button that restores it, with a small close button beside it.
 */

/** How long the orb's ripple lasts when a dot lands in it. */
export const ABSORB_MS = 420;

/**
 * The dots in flight between a widget's spot and the orb (`home`, the orb's centre): `flyIn(from)` into the orb,
 * `flyOut(to)` out of it (resolves when it lands). With reduced motion nothing flies: an in-flight lands at once.
 */
export function useDockFlights(home, reducedMotion) {
  const [dots, setDots] = useState([]);
  const [absorbing, setAbsorbing] = useState(0);
  const homeRef = useRef(home);
  useEffect(() => { homeRef.current = home; }, [home]);
  const next = useRef(1);
  const fly = useCallback((from, to, onLand) => {
    const still = reducedMotion();
    const plan = planFlight(from, to, still);
    if (plan.duration === 0) { onLand(); return; }
    const key = next.current++;
    const started = performance.now();
    const step = (now) => {
      const f = Math.min(1, (now - started) / (plan.duration * 1000));
      const at = pointAt(plan, f);
      setDots((all) => [...all.filter((d) => d.key !== key), ...(f < 1 ? [{ key, x: at.x, y: at.y }] : [])]);
      if (f < 1) requestAnimationFrame(step);
      else onLand();
    };
    requestAnimationFrame(step);
  }, [reducedMotion]);
  const flyIn = useCallback((from) => {
    fly(from, homeRef.current, () => {
      if (reducedMotion()) return;
      setAbsorbing((n) => n + 1);
      setTimeout(() => setAbsorbing((n) => Math.max(0, n - 1)), ABSORB_MS);
    });
  }, [fly, reducedMotion]);
  const flyOut = useCallback((to) => new Promise((resolve) => { fly(homeRef.current, to, resolve); }), [fly]);
  return useMemo(() => ({ dots, absorbing: absorbing > 0, flyIn, flyOut }), [dots, absorbing, flyIn, flyOut]);
}

/** The dots in flight, over everything in the orb's window (click-through, out of every capture). */
export function DockDots({ dots }) {
  return dots.map((d) => <span key={d.key} className="cw-dock-dot" style={{ left: d.x, top: d.y }} aria-hidden="true" />);
}

/** How long the list stays after the pointer leaves the orb and the panel. */
export const DOCK_LINGER_MS = 300;

/** The panel's open state: open while the pointer is over the orb or the panel, closed DOCK_LINGER_MS after it left. */
export function useDockHover(count) {
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const enter = useCallback(() => { clearTimeout(timer.current); if (count > 0) setOpen(true); }, [count]);
  const leave = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), DOCK_LINGER_MS); }, []);
  const close = useCallback(() => { clearTimeout(timer.current); setOpen(false); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Nothing left to list: closed (and it stays closed when one comes again, until the next hover).
  if (!count && open) setOpen(false);
  return { open: open && count > 0, enter, leave, close };
}

/** The list of minimized widgets, unfurled from the orb. */
export function DockPanel({ id, items, onRestore, onClose, onEnter, onLeave, onEscape }) {
  const { t } = useTranslation('computer');
  // Escape from any of its buttons closes it (the buttons take keys; the list itself is no control).
  const escape = (e) => { if (e.key === 'Escape') onEscape(); };
  return (
    <section
      id={id}
      className="cw-dock"
      aria-label={t('dock.label', { count: items.length })}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <span className="cw-dock-corner cw-dock-corner--tl" aria-hidden="true" />
      <span className="cw-dock-corner cw-dock-corner--br" aria-hidden="true" />
      <span className="cw-dock-scan" aria-hidden="true" />
      <header className="cw-dock-head">{t('dock.title', { count: items.length })}</header>
      <ul className="cw-dock-list">
        {items.map((item, i) => {
          const title = dockTitle(item.title) || t('dock.untitled');
          return (
            <li key={item.id} className="cw-dock-item" data-status={item.status} style={{ '--i': i }}>
              <button type="button" className="cw-dock-open" onClick={() => onRestore(item)} onKeyDown={escape} aria-label={t('dock.restore', { title, status: t(`dock.status.${item.status}`) })}>
                <span className="cw-dock-dot-status" aria-hidden="true" />
                <span className="cw-dock-name">{title}</span>
                <span className="cw-dock-state" aria-hidden="true">{`// ${t(`dock.status.${item.status}`)}`}</span>
                {item.status === 'compiling' && (
                  <span className="cw-dock-bar" aria-hidden="true"><span style={{ width: `${Math.round(progressShare(item.steps) * 100)}%` }} /></span>
                )}
              </button>
              <button type="button" className="cw-dock-close" onClick={() => onClose(item)} onKeyDown={escape} aria-label={t('dock.close', { title })}>×</button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
