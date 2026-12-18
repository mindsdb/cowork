// Messages taken out of a chat's queue before they ran as their own turn:
// removed by the person, dropped by a Stop or a deleted chat, or taken into
// the running turn. A surface that queued one in the background (a deck's
// Export copy) hears it here, since no turn of its own will ever report it.
//
// A busy chat's queue lives in the page that queued the message, and is lost
// with it (a reload, a closed tab). So the queue's owner also says, in this
// browser's storage, which of the watched messages it still holds, and each
// page holds a lock for as long as it lives: another page can then tell a
// message still waiting in a live page from one lost with a page that is gone,
// without timers in either page.

const listeners = new Set();
const heldListeners = new Set();

/** This page load. */
export const PAGE_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const HELD_KEY_PREFIX = 'cowork.deckQueue.';
const LOCK_PREFIX = 'cowork.page.';
/** Held lists older than this belong to pages long gone. */
const HELD_KEEP_MS = 24 * 60 * 60_000;

/** @returns {any} */
const locks = () => (typeof navigator !== 'undefined' ? navigator.locks : undefined);
try {
  // Held until the page goes. A page that holds a lock is also kept out of
  // the back/forward cache, so it can't come back and send what another page
  // already counted as lost.
  void locks()?.request(`${LOCK_PREFIX}${PAGE_ID}`, () => new Promise(() => {}))?.catch?.(() => {});
} catch { /* no locks: pageAlive says it can't tell */ }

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

const watched = new Set();
let heldHere = [];

/** Follow a message this page is about to queue in the background. @param {string} text */
export function watchQueued(text) {
  watched.add(text);
}

/**
 * Called by the queue's owner on every change, with the text of every queued
 * message. Stores which watched ones it holds now.
 *
 * @param {unknown[]} texts
 */
export function queueChanged(texts) {
  const held = [...watched].filter((text) => texts.includes(text));
  if (held.length === heldHere.length && held.every((text, i) => text === heldHere[i])) return;
  heldHere = held;
  try {
    if (held.length) window.localStorage.setItem(`${HELD_KEY_PREFIX}${PAGE_ID}`, JSON.stringify({ at: Date.now(), texts: held }));
    else window.localStorage.removeItem(`${HELD_KEY_PREFIX}${PAGE_ID}`);
  } catch { /* storage full or blocked: other pages see nothing held */ }
  for (const listener of [...heldListeners]) listener();
}

/**
 * Whether the page `page` holds `text` in its queue, as it last said: for a
 * page that is gone, what it held when it went.
 *
 * @param {string | undefined} page @param {string} text
 */
export function isHeldBy(page, text) {
  if (!page) return false;
  if (page === PAGE_ID) return heldHere.includes(text);
  try {
    const stored = JSON.parse(window.localStorage.getItem(`${HELD_KEY_PREFIX}${page}`) || 'null');
    return Array.isArray(stored?.texts) && stored.texts.includes(text);
  } catch {
    return false;
  }
}

/** Calls `listener` when any page's held messages change. @param {() => void} listener */
export function subscribeHeld(listener) {
  heldListeners.add(listener);
  const onStorage = (event) => { if (!event.key || event.key.startsWith(HELD_KEY_PREFIX)) listener(); };
  window.addEventListener('storage', onStorage);
  return () => { heldListeners.delete(listener); window.removeEventListener('storage', onStorage); };
}

/**
 * Whether the page `page` is still open: true, false, or null when this
 * browser can't tell.
 *
 * @param {string} page
 * @returns {Promise<boolean | null>}
 */
export async function pageAlive(page) {
  if (page === PAGE_ID) return true;
  const api = locks();
  if (!api?.query) return null;
  try {
    const { held = [] } = await api.query();
    return held.some((lock) => lock?.name === `${LOCK_PREFIX}${page}`);
  } catch {
    return null;
  }
}

// Lists left by pages long gone.
try {
  for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
    const key = window.localStorage.key(i);
    if (!key?.startsWith(HELD_KEY_PREFIX)) continue;
    const at = Number(JSON.parse(window.localStorage.getItem(key) || 'null')?.at) || 0;
    if (Date.now() - at > HELD_KEEP_MS) window.localStorage.removeItem(key);
  }
} catch { /* nothing to tidy */ }
