// Keeps the task list (the sidebar's recents, the rail's hover list, the
// phone menu's chats) current with work done in another window or on another
// device (ENG-5491). The list is only ever refreshed in the background: what
// is loaded shows at once and the fresh list replaces it when it lands, so
// nothing waits or spins.
//
// The app asks for a refresh whenever someone is about to look at the list
// (the window comes back, the rail's list is hovered, the phone menu opens)
// and when a turn starts or ends somewhere else. Those come in bursts, so the
// refresher sends at most one request at a time, and none within `minGapMs`
// of the last one unless forced.

export const TASK_LIST_REFRESH_GAP_MS = 8_000;

/**
 * A `refresh({ force })` that runs `load` (which fetches the list and applies
 * it) at most once at a time and at most once per `minGapMs`. It returns the
 * running load's promise, or null when it skipped. `load` failing is
 * swallowed: the list stays as it was, and the next look asks again.
 */
export function createTaskListRefresher<T>(
  load: () => T | Promise<T>,
  { minGapMs = TASK_LIST_REFRESH_GAP_MS, now = () => Date.now() } = {},
) {
  let last = -Infinity;
  let pending: Promise<Awaited<T> | void> | null = null;
  return function refresh({ force = false } = {}) {
    if (pending) return pending;
    if (!force && now() - last < minGapMs) return null;
    last = now();
    // Started now, not on a later tick: on hover every millisecond counts.
    let run: Promise<Awaited<T>>;
    try { run = Promise.resolve(load()); } catch (err) { run = Promise.reject(err); }
    pending = run
      .catch(() => {})
      .finally(() => { pending = null; });
    return pending;
  };
}

/** The conversations in `nextIds` that were not in `prevIds`: turns started elsewhere. */
export function startedCids(prevIds: Iterable<string>, nextIds: Iterable<string>) {
  const prev = new Set(prevIds);
  return [...new Set(nextIds)].filter((cid) => !prev.has(cid));
}
