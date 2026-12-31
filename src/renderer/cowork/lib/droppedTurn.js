// A turn whose connection dropped, as opposed to one the agent failed. The
// server keeps running the turn when the reader goes away, so the error card
// for a drop stands only until the app reaches the turn again: it reattaches
// to a turn that is still running, or loads the answer of one that finished.

// Codes the stream readers in api.js give a lost connection.
const DROPPED_STREAM_CODES = new Set(['stream_error', 'reconnect_error', 'interrupted', 'stalled']);

// How long to wait before each try to reach the turn again: a few seconds
// at first, then at most half a minute, for as long as the error is on
// screen. The turn runs on the server, so it is always worth reaching.
const RECONNECT_DELAYS_MS = [2000, 4000, 8000, 15000, 30000];

// Tries made quietly before the error shows (ENG-6107): a tab switched away
// from, or a phone that left the app, drops the connection while the turn runs
// on, and coming back is no failure. Until this many tries have missed (about
// a minute, RECONNECT_DELAYS_MS), the chat says it is getting the latest
// updates; then the error card, with its countdown and "Try now".
export const QUIET_RECONNECT_TRIES = 5;

// Tries that may find the turn not running with no ending saved yet before
// the app stops trying (ENG-6107): the stream can end a moment before the
// answer is saved, a remote turn's pod can still be flushing, and the server
// can briefly report a live turn as not running. Ten tries is about 3.5
// minutes of RECONNECT_DELAYS_MS (2 + 4 + 8 + 15 + 30 × 6 = 209 s); a turn
// still without an ending after that
// is gone, and the error stays, without the countdown.
export const UNFINISHED_TURN_TRIES = 10;

/**
 * What a recovery does at one of its checkpoints:
 *   'done'  the error is gone, or a stream here reached the turn: stop
 *   'wait'  something else holds the turn for now (a Stop, a delete, another
 *           failure's recovery): skip to the next try, never give up with
 *           the error left on screen
 *   'try'   carry on with this try
 */
export function droppedRecoveryStep({ errorShown, streamHere, busyHere }) {
  if (!errorShown || streamHere) return 'done';
  return busyHere ? 'wait' : 'try';
}

/** Whether this row is a drop still being recovered quietly: the calm status, not the error. */
export function isQuietReconnect(m) {
  return !!m?._dropped && m.role === 'error' && !!m._reconnecting && (m._tries ?? 0) < QUIET_RECONNECT_TRIES;
}

/** The wait before try number `attempt` (0-based). */
export function reconnectDelayMs(attempt) {
  return RECONNECT_DELAYS_MS[Math.min(Math.max(0, attempt), RECONNECT_DELAYS_MS.length - 1)];
}

/** True when the stream broke on the way, not when the server refused or failed the turn. */
export function isDroppedStream(event) {
  return DROPPED_STREAM_CODES.has(event?.code)
    && event?.type !== 'response.failed'
    && typeof event?.http_status !== 'number';
}

/**
 * The rows the drop that left `error` left behind (its turn's partial answer
 * and the error), gone once that turn is reached again. Another turn's drop
 * keeps its rows. They share the error's `_userMessageId`; without one, they
 * are the drop's rows after that turn's user message.
 */
export function withoutDroppedRows(messages, error) {
  const at = messages.indexOf(error);
  if (at < 0) return messages;
  const turnStart = messages.findLastIndex((m, i) => i < at && m.role === 'user');
  const ofTurn = (m, i) => (error._userMessageId
    ? m._userMessageId === error._userMessageId
    : i > turnStart && i <= at);
  return messages.filter((m, i) => !(m._dropped && (m === error || ofTurn(m, i))));
}

/** Whether a newer question was asked after the drop that left `error`. */
export function droppedTurnTakenOver(messages, error) {
  const at = messages.indexOf(error);
  return at >= 0 && messages.slice(at + 1).some((m) => m.role === 'user');
}

/** The latest error a drop left on this task, if it is still on screen. */
export function droppedError(task) {
  return task?.messages?.findLast((m) => m._dropped && m.role === 'error') ?? null;
}

/**
 * When the next try to reach the turn starts (ms since the epoch), for the
 * error's countdown; null while a try is under way. `tries` is how many tries
 * have missed so far, which keeps the first ones quiet (isQuietReconnect).
 */
export function retryAt(messages, at, tries) {
  return messages.map((m) => (m._dropped && m.role === 'error' && m._reconnecting
    ? { ...m, _retryAt: at, ...(Number.isInteger(tries) ? { _tries: tries } : {}) }
    : m));
}

/** Stop showing that the app is trying to reconnect, keeping the error. */
export function stopReconnecting(messages) {
  return messages.map((m) => (m._dropped && m.role === 'error' && m._reconnecting ? { ...m, _reconnecting: false } : m));
}

/**
 * Whether a history page holds the end of the turn whose user message is
 * `userMessageId`: its answer, or the failure the server saved for it.
 */
export function historyEndsTurn(history, userMessageId) {
  if (!userMessageId || !Array.isArray(history)) return false;
  const lastUser = history.findLastIndex((m) => m.role === 'user');
  if (lastUser < 0 || history[lastUser].id !== userMessageId) return false;
  return history.slice(lastUser + 1).some((m) => (
    m.role === 'error' || m.role === 'provider_required' || (m.role === 'assistant' && m._turnComplete)
  ));
}

// Asked by the error card's "Try now".
const RETRY_NOW_EVENT = 'cowork:retry-dropped-turn';

/** Ends every wait for a dropped turn now, so the next try starts at once. */
export function retryDroppedTurnsNow() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RETRY_NOW_EVENT));
}

// The window events that mean the app is back on the screen.
const BACK_EVENTS = ['focus', 'pageshow'];

const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * Waits `ms` before the next try, or less when the browser comes back
 * online, the app comes back to the screen (a phone unlocked, the app
 * reopened, the window focused, a page restored from the back-forward
 * cache) or the person asks to try now. While the app is in the
 * background it waits for it to come back instead: a locked phone has no
 * network to try with, and the try that matters is the one on return.
 */
export function waitToRetry(ms) {
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', done);
        for (const name of BACK_EVENTS) window.removeEventListener(name, onBack);
        window.removeEventListener(RETRY_NOW_EVENT, done);
      }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      resolve();
    };
    const onVisibility = () => { if (!pageHidden()) done(); };
    // Focus or a page restored from the back-forward cache: the app is back.
    const onBack = onVisibility;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (pageHidden()) return; done(); }, ms);
    };
    arm();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', done);
      for (const name of BACK_EVENTS) window.addEventListener(name, onBack);
      window.addEventListener(RETRY_NOW_EVENT, done);
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  });
}
