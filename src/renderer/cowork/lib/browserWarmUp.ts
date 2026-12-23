/* Start the web browser early. It takes a while to boot, so the chat asks
   cowork-server to warm it (POST /browse/provision) before the agent needs
   it, only in a task that already used the browser: when the task opens, and
   when the person types in it. At most once per task every two minutes,
   fire-and-forget: a failure only means the agent waits a bit longer, so it
   is never surfaced. ChatView calls it only on the web (its `warmsBrowser`). */

export const WARM_UP_INTERVAL_MS = 2 * 60_000;

// `provision` is the call to make (api.provisionBrowser). Returns
// `warm(taskId)`, true when it fired and false when debounced.
export function createBrowserWarmUp(provision: () => unknown, { intervalMs = WARM_UP_INTERVAL_MS, now = () => Date.now() } = {}) {
  const lastWarmedAt = new Map<string, number>();
  return function warm(taskId?: string | null) {
    if (!taskId) return false;
    const at = now();
    const last = lastWarmedAt.get(taskId);
    if (last !== undefined && at - last < intervalMs) return false;
    // Forget tasks whose window has passed, so the map stays small.
    for (const [id, when] of lastWarmedAt) if (at - when >= intervalMs) lastWarmedAt.delete(id);
    lastWarmedAt.set(taskId, at);
    try {
      Promise.resolve(provision()).catch(() => {});
    } catch {
      // A synchronous throw is as ignorable as a rejected promise.
    }
    return true;
  };
}

/* The web session's own warm-up: as soon as a signed-in person opens the app,
   and again when its tab comes back into view, so the pod is up before the
   first task asks for it. Only where the browser is offered to them (GET
   /browse/status answers available), debounced like a task's warm-up under
   one key. Returns a function that stops listening. */
export const SESSION_WARM_KEY = 'web-session';

export function warmBrowserForSession({
  warm, readStatus, doc = typeof document === 'undefined' ? null : document
}: {
  warm: (key: string) => void;
  readStatus: () => Promise<{ available?: boolean; enabled?: boolean } | null | undefined>;
  doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> | null;
}) {
  let offered: boolean | null = null;
  let stopped = false;
  const go = async () => {
    if (stopped || (doc && doc.visibilityState === 'hidden')) return;
    if (offered === null) {
      try {
        const status = await readStatus();
        offered = Boolean(status?.available) && status?.enabled !== false;
      } catch {
        return; // Ask again next time the tab shows.
      }
    }
    if (offered && !stopped) warm(SESSION_WARM_KEY);
  };
  void go();
  const onVisible = () => { if (doc?.visibilityState === 'visible') void go(); };
  doc?.addEventListener('visibilitychange', onVisible);
  return () => {
    stopped = true;
    doc?.removeEventListener('visibilitychange', onVisible);
  };
}
