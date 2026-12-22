// Filters picks and pin clicks the preview frame reports. A real one comes
// from a click in the preview, so the pointer is over the preview, never over
// the comments panel, and a person does not open cards faster than the
// panel's click guard lasts. A message that breaks either rule is the page's
// own, timed to move the panel under a click or to keep it unclickable.

import { useCallback, useEffect, useRef } from 'react';

// Clicks are dropped this long after the panel's content changes size, and
// the frame gets at most one pick or pin click per this interval.
export const FRAME_SHIFT_GUARD_MS = 400;

type GateOptions = { panelSelector: string; minIntervalMs?: number };

export function useFrameEventGate({ panelSelector, minIntervalMs = FRAME_SHIFT_GUARD_MS }: GateOptions) {
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const lastRef = useRef(-Infinity);

  useEffect(() => {
    // pointerover as well: entering the preview iframe ends this document's
    // pointermoves, and only the iframe element's pointerover tells.
    const onMove = (event: PointerEvent) => { pointerRef.current = { x: event.clientX, y: event.clientY }; };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerover', onMove, true);
    return () => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerover', onMove, true);
    };
  }, []);

  return useCallback(() => {
    const at = pointerRef.current;
    const rect = document.querySelector(panelSelector)?.getBoundingClientRect();
    if (at && rect && at.x >= rect.left && at.x <= rect.right && at.y >= rect.top && at.y <= rect.bottom) {
      return false;
    }
    const now = Date.now();
    if (now - lastRef.current < minIntervalMs) return false;
    lastRef.current = now;
    return true;
  }, [panelSelector, minIntervalMs]);
}
