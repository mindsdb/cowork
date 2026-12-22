import { useEffect, useRef, useState, useInsertionEffect } from 'react';
import { isAppVisible, subscribeAppVisibility } from '../code/useAppVisible';
import { providerValueToType } from '../lib/settingsTransform';

/* The waits before each re-fetch of a model list: 2s, 5s, 10s and 20s, then
   every 30s for as long as the wait lasts. */
export const MODEL_LIST_RETRY_DELAYS_MS = Object.freeze([2_000, 5_000, 10_000, 20_000]);
export const MODEL_LIST_RETRY_EVERY_MS = 30_000;

/* When the wait counts as failed: the list is reported unavailable when the
   ladder's last retry fires, which for a visible app is the sum of the four
   delays above (2 + 5 + 10 + 20 = 37 seconds). It counts retries, not time, so
   a hidden spell, which sends none, never makes the list read as failed. The
   30-second retries go on after it. */
export const MODEL_LIST_SETTLE_AFTER_MS = MODEL_LIST_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);

/* A return to the app fires `visibilitychange` and then `focus`, and focus
   coming back from an iframe fires `focus` too. A focus or visibility retry
   this soon after the last retry is skipped, so one return makes one request
   and spends one step of the backoff. */
export const MODEL_LIST_RETRY_MIN_GAP_MS = 2_000;

export function modelListRetryDelay(attempt: number) {
  return MODEL_LIST_RETRY_DELAYS_MS[attempt] ?? MODEL_LIST_RETRY_EVERY_MS;
}

/**
 * Whether MindsHub is configured for this person, so an empty MindsHub model
 * list means "not loaded yet" rather than "nothing to load". The hosted web app
 * always runs on MindsHub. Elsewhere `/health` decides: its `provider` is the
 * planning provider the server resolves (cowork-server's
 * `UserSettings.config_status`), and `config_ready` says the server holds a
 * credential and models for it. A build without the platform UI (the
 * operator's picker) never counts.
 */
export function mindsHubConfigured({ platformUi, hostedMindsHub, health }: {
  platformUi: boolean;
  hostedMindsHub: boolean;
  health?: { config_ready?: boolean; provider?: string } | null;
}) {
  if (!platformUi) return false;
  if (hostedMindsHub) return true;
  return health?.config_ready === true && providerValueToType(health?.provider) === 'minds-cloud';
}

/**
 * Re-fetches a model list while `waiting` is true: on the backoff above while
 * the app is visible, and at once when the window regains focus or the app
 * becomes visible again, unless a retry ran within MODEL_LIST_RETRY_MIN_GAP_MS.
 * One timer per wait; `waiting` turning false or an unmount cancels it.
 *
 * Returns `{ unavailable }`, which turns true once the ladder's last retry has
 * fired (MODEL_LIST_SETTLE_AFTER_MS into a visible wait) and false again when
 * `waiting` turns false. The retries go on either way, so the list still fills
 * in by itself.
 *
 * `refresh` is App's availability refresher (createAvailabilityRefresher in
 * lib/modelRefresh), which settles every call: its createTrailingThrottle
 * catches a failed run, and a failed fetch changes nothing. So a timer calls it
 * without waiting, and a request that hangs never stops the next attempt.
 */
export function useModelListRetry({ waiting, refresh }: { waiting: boolean; refresh: () => unknown }) {
  const refreshRef = useRef(refresh);
  useInsertionEffect(() => {
    refreshRef.current = refresh;
  });
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (!waiting) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let lastRetryAt = -Infinity;
    const retry = () => {
      attempt += 1;
      lastRetryAt = Date.now();
      if (attempt >= MODEL_LIST_RETRY_DELAYS_MS.length) setSettled(true);
      return refreshRef.current();
    };
    const stop = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const schedule = () => {
      if (timer !== null || !isAppVisible()) return;
      timer = setTimeout(() => {
        timer = null;
        retry();
        schedule();
      }, modelListRetryDelay(attempt));
    };
    const retryNow = () => {
      if (Date.now() - lastRetryAt < MODEL_LIST_RETRY_MIN_GAP_MS) {
        // A return to the app after a hidden spell still needs its timer.
        schedule();
        return;
      }
      stop();
      retry();
      schedule();
    };
    const onVisibility = () => {
      if (isAppVisible()) retryNow();
      else stop();
    };
    window.addEventListener('focus', retryNow);
    const unsubscribeVisibility = subscribeAppVisibility(onVisibility);
    schedule();
    return () => {
      window.removeEventListener('focus', retryNow);
      unsubscribeVisibility();
      stop();
      setSettled(false);
    };
  }, [waiting]);

  // `waiting` gates it too, for the render before the cleanup above resets it.
  return { unavailable: waiting && settled };
}
