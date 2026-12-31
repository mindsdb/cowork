// A smooth reload of the viewer's framed preview (ENG-4227). An applied quick
// edit, its Undo, and the preview check the edit asks for reload the preview;
// done bare, the page flashes blank and repaints. This covers it instead:
//
//   covering  an overlay in the page's background fades in (COVER_MS)
//   waiting   the reload runs behind it; the new document's load (the same
//             iframeReady signal the preview check waits on) plus SETTLE_MS
//   revealing the overlay fades out (REVEAL_MS)
//
// The wait is capped at MAX_WAIT_MS, so a page that never loads is revealed
// anyway rather than left dark. With prefers-reduced-motion, or when no
// framed preview is on screen, the reload runs at once with no overlay.
// One reload at a time: a reload asked for while one runs joins it.
// Once the component is gone, before the call or while the cover fades in, the
// reload doesn't run: the caller's `unmounted` runs in its place.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useInsertionEffect } from 'react';

type Phase = 'idle' | 'covering' | 'waiting' | 'revealing';

export const COVER_MS = 180;
export const SETTLE_MS = 300;
export const REVEAL_MS = 250;
export const MAX_WAIT_MS = 4000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

export function prefersReducedMotion() {
  try {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  } catch {
    return false;
  }
}

/**
 * @param {object} opts
 * @param {boolean} opts.enabled  A framed preview is on screen (its load is observable).
 * @param {boolean} opts.iframeReady  The frame's load state; a reload sets it false first.
 * @param {() => Promise<void>} [opts.hold]  After the load, what else the cover waits
 *   for (still within MAX_WAIT_MS): the preview going back to the user's place
 *   (usePreviewView whenRestored), so the slides don't flick by in view.
 * @returns {{ phase: 'idle' | 'covering' | 'waiting' | 'revealing', reload: (trigger: () => void, unmounted?: () => void) => Promise<void> }}
 */
export function usePreviewReloadTransition({ enabled, iframeReady, hold = null }: {
  enabled: boolean;
  iframeReady: boolean;
  hold?: (() => Promise<unknown> | void) | null;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const waitersRef = useRef(new Set<() => void>());
  const runningRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);
  const enabledRef = useRef(enabled);
  useInsertionEffect(() => {
    enabledRef.current = enabled;
  });
  const holdRef = useRef(hold);
  useInsertionEffect(() => {
    holdRef.current = hold;
  });

  // Set on mount, not only cleared on unmount: StrictMode mounts twice. A
  // layout effect: a passive cleanup runs after the commit, late enough for
  // the cover's timer to run a reload in between.
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // A reload sets iframeReady false first, so the next true is the new
  // document's load (as in usePreviewCheckTarget).
  useEffect(() => {
    if (!iframeReady) return;
    const waiters = [...waitersRef.current];
    waitersRef.current.clear();
    waiters.forEach((resolve) => resolve());
  }, [iframeReady]);

  const set = (next: Phase) => { if (mountedRef.current) setPhase(next); };

  const reload = useCallback((trigger: () => void, unmounted?: () => void) => {
    // A caller may have awaited something before it asked for the reload.
    if (!mountedRef.current) {
      unmounted?.();
      return Promise.resolve();
    }
    if (!enabledRef.current || prefersReducedMotion()) {
      trigger();
      return Promise.resolve();
    }
    if (runningRef.current) return runningRef.current;
    const run = (async () => {
      try {
        set('covering');
        await sleep(COVER_MS);
        if (!mountedRef.current) {
          unmounted?.();
          return;
        }
        let onLoad!: () => void;
        const loaded = new Promise<void>((resolve) => { onLoad = resolve; waitersRef.current.add(resolve); });
        set('waiting');
        trigger();
        const settled = loaded.then(() => Promise.all([
          sleep(SETTLE_MS),
          holdRef.current ? holdRef.current() : null,
        ]));
        await Promise.race([settled, sleep(MAX_WAIT_MS)]);
        waitersRef.current.delete(onLoad);
        set('revealing');
        await sleep(REVEAL_MS);
      } finally {
        set('idle');
        runningRef.current = null;
      }
    })();
    runningRef.current = run;
    return run;
  }, []);

  return { phase, reload };
}
