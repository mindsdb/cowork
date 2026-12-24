/*
 * Messages that go away on their own (ENG-5770 owner feedback): the widget's
 * action legend and notices, and the voice card's detail. A message shows
 * for a while and then fades; a newer one replaces it at once, and so does
 * the state it describes changing, because each message is keyed by what it
 * says and the state it belongs to. A question that waits for an answer
 * (the confirm pill) never fades: it isn't one of these.
 */
import { useEffect, useState } from 'react';

/** How long each kind of message shows, in ms. */
export const FADE_MS = {
  /** What it is doing now ("Clicking New Meeting"). */
  status: 4_000,
  /** An error, a failure's reason, a notice. */
  notice: 6_000,
  /** What a read found (who wrote and the gist), said out loud too. */
  read: 8_000,
};
/** The fade-out at the end of a message's time (none with reduced motion: it just goes). */
export const FADE_OUT_MS = 300;
const READ_MS_PER_CHAR = 60;
const LONGEST_MS = 15_000;

/** How long a longer text shows: at least `least`, more for more to read, at most 15 s. */
export function readingMs(text: string, least = FADE_MS.notice) {
  return Math.min(LONGEST_MS, Math.max(least, String(text || '').length * READ_MS_PER_CHAR));
}

/**
 * Whether the message keyed `key` still shows: from when `key` first shows
 * until `ms` later. Another key starts over; an empty key shows nothing.
 */
export function useFade(key: string | number | null | undefined, ms: number) {
  const [seen, setSeen] = useState(key);
  const [faded, setFaded] = useState(false);
  // A new message (or the same words for a new state) starts its own time.
  if (key !== seen) {
    setSeen(key);
    setFaded(false);
  }
  useEffect(() => {
    if (!key || !ms) return undefined;
    const timer = setTimeout(() => setFaded(true), ms);
    return () => clearTimeout(timer);
  }, [key, ms]);
  return Boolean(key) && key === seen && !faded;
}

/** The style that fades a message out over its last FADE_OUT_MS (the CSS skips it with reduced motion). */
export function fadeStyle(ms: number) {
  return { '--fade-delay': `${Math.max(0, ms - FADE_OUT_MS)}ms`, '--fade-ms': `${FADE_OUT_MS}ms` };
}
