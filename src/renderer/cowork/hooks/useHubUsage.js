import { PLATFORM_UI } from '../../lib/deployment';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchHubUsage } from '../api';
import { isAppVisible, subscribeAppVisibility } from '../code/useAppVisible';
import { planOf } from '../lib/subscriptionPlan';
import { setUsagePlanTier } from '../lib/usagePlanTier';

/* The signed-in account's usage: the free allowance, paid balance, auto top
   up.

   Same shape and the same failure philosophy as useHubWorkspaces: `reachable`
   false is the resting state, so every surface renders exactly as it did before
   this existed until the sidecar definitely says otherwise. Polled while signed
   in so a warning appears (and clears after a top up) without a restart; the
   sidecar caches the read for 30s, so a poll costs it nothing most of the time. */

export const HUB_USAGE_POLL_MS = 30_000;

const DARK = Object.freeze({ reachable: false });
/* No account yet (signed out, or the sign-in still resolving at boot): no read
   has been asked for, so a surface must not take it for a failed one. */
const NO_ACCOUNT = Object.freeze({ reachable: false, noAccount: true });

/**
 * `usage` is null until the first read answers, then the view or DARK. The
 * distinction matters: "not fetched yet" must not read as "failed" (no error
 * card during boot) nor as "healthy" (no clearing of a closed bar).
 */
export function useHubUsage(accountUser, { pollMs = HUB_USAGE_POLL_MS } = {}) {
  const [usage, setUsage] = useState(null);
  const generation = useRef(0);
  const sub = accountUser?.sub ?? null;

  // `{ fresh: true }` asks past the sidecar's cache: a turn that just ended
  // spent allowance a cached read doesn't show yet. Polls and focus don't,
  // so they stay free. Context consumers may pass an event; only a literal
  // `fresh: true` counts.
  const refresh = useCallback(async (opts) => {
    const mine = generation.current;
    if (!PLATFORM_UI || !sub) {
      setUsage(PLATFORM_UI ? NO_ACCOUNT : DARK);
      return;
    }
    const payload = await fetchHubUsage({ refresh: opts?.fresh === true });
    if (generation.current !== mine) return;
    setUsage((prev) => {
      // Keep the last good read through a blip, so a warning doesn't flicker
      // off and on when one poll fails.
      const next = payload?.reachable ? payload : prev?.reachable ? prev : DARK;
      // Same answer as last time: keep the same object so consumers (every
      // Composer, the whole ChatView tree) don't re-render every 30s.
      return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [sub]);

  useEffect(() => {
    generation.current += 1;
    refresh();
    if (!PLATFORM_UI || !sub) return undefined;
    // Coming back from the console after a top up should clear the bar at
    // once, not on the next tick.
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    // Nothing to warn about while nobody is looking; focus refreshes anyway.
    // isAppVisible, not document.visibilityState: on macOS Electron the
    // document reads visible while the window is minimized. Subscribing is
    // what starts the window signal, which nothing else attaches outside
    // Code Mode.
    const tick = () => { if (isAppVisible()) refresh(); };
    const unsubscribeVisibility = subscribeAppVisibility(tick);
    const timer = pollMs ? setInterval(tick, pollMs) : null;
    return () => {
      window.removeEventListener('focus', onFocus);
      unsubscribeVisibility();
      if (timer) clearInterval(timer);
    };
  }, [refresh, sub, pollMs]);

  // Analytics stamps the plan tier this read names over the realm roles.
  useEffect(() => { setUsagePlanTier(planOf(usage)?.tier ?? null); }, [usage]);

  return { usage, refresh };
}
