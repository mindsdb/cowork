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
  // Held until the page goes. A page kept in the back/forward cache keeps its
  // lock, but another page's query evicts it (Chromium's weblocks-contention),
  // so it can't come back and send what that page then counts as lost.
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
  for (const text of texts) if (watched.has(text)) noteWhy(text, taken ? 'taken' : 'dropped');
  for (const listener of [...listeners]) {
    try { listener({ taskId: String(taskId), texts, taken }); } catch { /* one listener can't stop the rest */ }
  }
}

const watched = new Set();
let heldHere = [];
/** When each watched message left this page's queue (sent, dropped or taken). @type {Record<string, number>} */
let leftHere = {};
/**
 * Why it left, when not to run as its own turn: `dropped` (removed, a Stop,
 * a deleted chat), `taken` (into the running turn) or `not_sent` (the chat
 * couldn't send it). Stored, so a viewer opened later, here or in another
 * tab, settles the copy: the viewer is usually closed when this happens.
 * @type {Record<string, 'dropped' | 'taken' | 'not_sent'>}
 */
let whyHere = {};
/** A reason reported just before the message leaves the queue. */
const pendingWhy = new Map();

/** @param {string} text @param {'dropped' | 'taken' | 'not_sent'} why */
function noteWhy(text, why) {
  if (heldHere.includes(text)) {
    pendingWhy.set(text, why);
    return;
  }
  if (!leftHere[text]) leftHere = { ...leftHere, [text]: Date.now() };
  whyHere = { ...whyHere, [text]: why };
  storeHere();
  for (const listener of [...heldListeners]) listener();
}

/**
 * Called by the queue's owner when a message it took from the queue to send
 * didn't run. @param {unknown} text
 */
export function reportQueueNotSent(text) {
  if (typeof text === 'string' && watched.has(text)) noteWhy(text, 'not_sent');
}

function storeHere() {
  // Departures a day old are long past any copy still waiting on them.
  const since = Date.now() - HELD_KEEP_MS;
  for (const text of Object.keys(leftHere)) {
    if (leftHere[text] >= since) continue;
    const { [text]: _old, ...rest } = leftHere;
    const { [text]: _oldWhy, ...restWhy } = whyHere;
    leftHere = rest;
    whyHere = restWhy;
  }
  try {
    if (heldHere.length || Object.keys(leftHere).length) {
      window.localStorage.setItem(`${HELD_KEY_PREFIX}${PAGE_ID}`, JSON.stringify({
        at: Date.now(), texts: heldHere, left: leftHere, why: whyHere,
      }));
    } else {
      window.localStorage.removeItem(`${HELD_KEY_PREFIX}${PAGE_ID}`);
    }
  } catch { /* storage full or blocked: other pages see nothing held */ }
}

/** @param {string} page */
function storedBy(page) {
  try {
    return JSON.parse(window.localStorage.getItem(`${HELD_KEY_PREFIX}${page}`) || 'null');
  } catch {
    return null;
  }
}

/** Follow a message this page is about to queue in the background. @param {string} text */
export function watchQueued(text) {
  watched.add(text);
  // A new copy of the same request: an earlier one's departure is not its own.
  pendingWhy.delete(text);
  if (leftHere[text] || whyHere[text]) {
    const { [text]: _earlier, ...rest } = leftHere;
    const { [text]: _earlierWhy, ...restWhy } = whyHere;
    leftHere = rest;
    whyHere = restWhy;
    storeHere();
  }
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
  const at = Date.now();
  const left = { ...leftHere };
  const why = { ...whyHere };
  for (const text of heldHere) {
    if (held.includes(text)) continue;
    left[text] = at;
    // Left with a reason reported just before, else it was sent.
    if (pendingWhy.has(text)) why[text] = /** @type {any} */ (pendingWhy.get(text));
    else delete why[text];
    pendingWhy.delete(text);
  }
  for (const text of held) {
    delete left[text];
    delete why[text];
  }
  heldHere = held;
  leftHere = left;
  whyHere = why;
  storeHere();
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
  const stored = storedBy(page);
  return Array.isArray(stored?.texts) && stored.texts.includes(text);
}

/**
 * Why `text` left the queue of the page `page` without running as its own
 * turn, or '' (still there, sent, or never queued).
 *
 * @param {string | undefined} page @param {string} text
 * @returns {'' | 'dropped' | 'taken' | 'not_sent'}
 */
export function leftQueueWhy(page, text) {
  if (!page) return '';
  const why = page === PAGE_ID ? whyHere[text] : storedBy(page)?.why?.[text];
  return why === 'dropped' || why === 'taken' || why === 'not_sent' ? why : '';
}

/**
 * When `text` last left the queue of the page `page`, or 0 if it never sat
 * there (sent at once) or that page didn't say.
 *
 * @param {string | undefined} page @param {string} text
 */
export function leftQueueAt(page, text) {
  if (!page) return 0;
  if (page === PAGE_ID) return leftHere[text] || 0;
  return Number(storedBy(page)?.left?.[text]) || 0;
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

// Lists left by pages long gone: older than a day, and only once the browser
// says their page is closed, so a page that has queued a copy for a day keeps it.
void (async () => {
  try {
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (!key?.startsWith(HELD_KEY_PREFIX)) continue;
      const page = key.slice(HELD_KEY_PREFIX.length);
      const at = Number(storedBy(page)?.at) || 0;
      if (Date.now() - at > HELD_KEEP_MS && (await pageAlive(page)) !== true) window.localStorage.removeItem(key);
    }
  } catch { /* nothing to tidy */ }
})();
