// Messages taken out of a chat's queue before they ran: removed by the
// person, or dropped by a Stop. A surface that queued one in the background
// (a deck's Export copy) hears it here, since no turn will ever report it.

const listeners = new Set();

/**
 * Calls `listener({ taskId, texts })` for each drop until the returned
 * function is called.
 *
 * @param {(drop: { taskId: string, texts: string[] }) => void} listener
 */
export function onQueueDropped(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Called by the queue's owner with the chat and the items it dropped.
 *
 * @param {string | null | undefined} taskId
 * @param {Array<{ text?: unknown }> | null | undefined} items
 */
export function reportQueueDropped(taskId, items) {
  const texts = (items || []).map((item) => item?.text).filter((text) => typeof text === 'string');
  if (!taskId || texts.length === 0) return;
  for (const listener of [...listeners]) {
    try { listener({ taskId: String(taskId), texts }); } catch { /* one listener can't stop the rest */ }
  }
}
