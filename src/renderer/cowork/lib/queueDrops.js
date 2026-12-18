// Messages taken out of a chat's queue before they ran as their own turn:
// removed by the person, dropped by a Stop or a deleted chat, or taken into
// the running turn ("Add to task"). A surface that queued one in the
// background (a deck's Export copy) hears it here, since no turn of its own
// will ever report it. The queue's owner also says which messages it still
// holds, so that surface can tell a message waiting here from one sent.

const listeners = new Set();
let readQueued = () => [];

/**
 * Calls `listener({ taskId, texts, taken })` for each drop until the returned
 * function is called. `taken` means the running turn took the messages.
 *
 * @param {(drop: { taskId: string, texts: string[], taken: boolean }) => void} listener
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
 * @param {{ taken?: boolean }} [how]
 */
export function reportQueueDropped(taskId, items, { taken = false } = {}) {
  const texts = (items || []).map((item) => item?.text).filter((text) => typeof text === 'string');
  if (!taskId || texts.length === 0) return;
  for (const listener of [...listeners]) {
    try { listener({ taskId: String(taskId), texts, taken }); } catch { /* one listener can't stop the rest */ }
  }
}

/**
 * The queue's owner names what it holds; returns the function that stops it.
 *
 * @param {() => unknown[]} reader the texts of every queued message
 */
export function provideQueuedTexts(reader) {
  readQueued = reader;
  return () => { if (readQueued === reader) readQueued = () => []; };
}

/** Whether this page's queue still holds a message with this text. @param {string} text */
export function isQueuedHere(text) {
  try { return readQueued().includes(text); } catch { return false; }
}
