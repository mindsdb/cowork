// Keeps a block mounted while it folds closed, and starts it folded so it
// can unfold, for the `.fold` CSS (styles/globals.css). Returns whether to
// render the block and whether it is folded right now (ENG-3554).
//
// Opening: mount folded, unfold on the next frame. Closing: fold, unmount
// once the fold has run. Reduced motion skips both waits.

import { useEffect, useState } from 'react';

/** Matches --dur-layout (200ms) plus a frame of slack. */
export const FOLD_MS = 220;
/** `.fold--gentle`: 1.6 x --dur-layout plus a frame of slack. */
export const GENTLE_FOLD_MS = 340;

export function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function useFold(open: boolean, { animateOpen = true, durationMs = FOLD_MS } = {}) {
  type Phase = 'closed' | 'opening' | 'open' | 'closing';
  const [phase, setPhase] = useState<Phase>(open ? 'open' : 'closed');
  const showing = phase === 'open' || phase === 'opening';
  if (open !== showing) {
    const instant = prefersReducedMotion();
    if (open) setPhase(instant || !animateOpen ? 'open' : 'opening');
    else setPhase(instant ? 'closed' : 'closing');
  } else if (phase === 'opening' && !animateOpen) {
    setPhase('open');
  }

  useEffect(() => {
    if (phase === 'opening') {
      const raf = requestAnimationFrame(() => setPhase('open'));
      return () => cancelAnimationFrame(raf);
    }
    if (phase === 'closing') {
      const id = setTimeout(() => setPhase('closed'), durationMs);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [phase, durationMs]);

  return { mounted: phase !== 'closed', folded: phase !== 'open' };
}
