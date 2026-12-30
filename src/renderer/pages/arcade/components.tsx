// Shared chrome + primitives for the arcade onboarding screens.

import { useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import './arcade.css';

/**
 * Tracks the user's `prefers-reduced-motion` setting, live. The CSS
 * animations already gate on the media query; this is the JS-side
 * equivalent so timers/intervals (the marquee) can render their
 * final state immediately instead of animating.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** Full-screen CRT shell: P1 · centered title · ©2026 MINDSDB, INC. */
export function ArcadeShell({
  title,
  subtitle,
  children,
  hudRight = `©${new Date().getFullYear()} MINDSDB, INC.`,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  hudRight?: string;
}) {
  return (
    <div className="arc-root">
      <div className="arc-hud">
        {/* Left slot was "P1", but it collided with the macOS traffic
            lights. Now an invisible mirror of the right-side copyright —
            it reserves matching width so the title centers truly. */}
        <span className="arc-hud-copy" style={{ visibility: 'hidden' }} aria-hidden>{hudRight}</span>
        <div className="arc-hud-center">
          {title && <div className="arc-hud-title">{title}</div>}
          {subtitle && <div className="arc-hud-sub">&mdash; {subtitle} &mdash;</div>}
        </div>
        <span className="arc-hud-copy">{hudRight}</span>
      </div>
      <div className="arc-stage arc-scroll-fade">{children}</div>
    </div>
  );
}

/** Indeterminate marquee progress (single lit block sweeping). */
export function PixelMarquee({ cells = 24, style }: { cells?: number; style?: CSSProperties }) {
  const [pos, setPos] = useState(0);
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    if (reducedMotion) return; // hold a static frame instead of sweeping
    const id = setInterval(() => setPos((p) => (p + 1) % (cells + 4)), 90);
    return () => clearInterval(id);
  }, [cells, reducedMotion]);
  return (
    <div className="arc-bar" style={style} aria-hidden>
      {Array.from({ length: cells }, (_, i) => {
        // Reduced motion: a steady centered block instead of a sweep.
        const on = reducedMotion
          ? i >= Math.floor(cells / 2) - 2 && i < Math.floor(cells / 2) + 2
          : (() => { const d = pos - i; return d >= 0 && d < 4; })();
        return <div key={i} className={`arc-bar-cell ${on ? 'on' : ''}`} />;
      })}
    </div>
  );
}
