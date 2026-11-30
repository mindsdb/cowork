import { useEffect, useRef } from 'react';
import { isAppVisible, subscribeAppVisibility } from '../code/useAppVisible';
import { providerValueToType } from '../lib/settingsTransform';

/* The waits before each re-fetch of an empty model list: 2s, 5s, 10s and 20s,
   then every 30s for as long as the list stays empty. */
export const MODEL_LIST_RETRY_DELAYS_MS = Object.freeze([2_000, 5_000, 10_000, 20_000]);
export const MODEL_LIST_RETRY_EVERY_MS = 30_000;

export function modelListRetryDelay(attempt) {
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
export function mindsHubConfigured({ platformUi, hostedMindsHub, health }) {
  if (!platformUi) return false;
  if (hostedMindsHub) return true;
  return health?.config_ready === true && providerValueToType(health?.provider) === 'minds-cloud';
}

/**
 * Re-fetches a model list while `waiting` is true: on the backoff above while
 * the app is visible, and at once when the window regains focus or the app
 * becomes visible again. One timer per wait; `waiting` turning false or an
 * unmount cancels it.
 *
 * `refresh` is App's availability refresher (createAvailabilityRefresher in
 * lib/modelRefresh), which settles every call: its createTrailingThrottle
 * catches a failed run, and a failed fetch changes nothing. So a timer calls it
 * without waiting, and a request that hangs never stops the next attempt.
 */
export function useModelListRetry({ waiting, refresh }) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!waiting) return undefined;
    let timer = null;
    let attempt = 0;
    const retry = () => {
      attempt += 1;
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
    };
  }, [waiting]);
}
