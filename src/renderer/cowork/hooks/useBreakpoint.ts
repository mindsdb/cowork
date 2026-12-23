import { useSyncExternalStore } from 'react';
import { BROWSER_PANE_INLINE_MIN, PHONE_MAX, TABLET_MAX } from '../lib/breakpoints';
import { host } from '../../platform/host';

function getSnapshot() {
  return typeof window !== 'undefined' ? window.innerWidth : 1200;
}

function subscribe(callback: () => void) {
  window.addEventListener('resize', callback, { passive: true });
  return () => window.removeEventListener('resize', callback);
}

/* isMobile → phone band (MobileShell). isNarrow → phone OR tablet band
   (sidebar is not fully docked). paneFloats → a right-hand panel floats over
   the content instead of taking a column: on the web only, since the desktop
   app docks at every width it allows. Thresholds come from the shared scale
   in lib/breakpoints.ts so JS and CSS switch at the same widths. */
export function useWindowWidth(): number {
  return useSyncExternalStore(subscribe, getSnapshot, () => 1200);
}

export function useBreakpoint(): { isMobile: boolean; isNarrow: boolean; paneFloats: boolean } {
  const width = useWindowWidth();
  return {
    isMobile: width < PHONE_MAX,
    isNarrow: width < TABLET_MAX,
    paneFloats: host.isWeb && width < BROWSER_PANE_INLINE_MIN,
  };
}
