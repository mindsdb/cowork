import { useEffect, useState } from 'react';
import { host } from '../../../platform/host';

// The voice feed's cards (ENG-5836 P4): main's context store as nav `feed` serves it, read every
// FEED_POLL_MS while main has v2 on (an older main, or v2 off: nothing is read, nothing shows).
// `recent`: the cards from the last FEED_RECENT_MS, for the feed shown with no call up.

export const FEED_POLL_MS = 2500;
export const FEED_RECENT_MS = 120_000;

type FeedCard = { id: string; t: number; text: string; status?: string; kind?: string; tier?: string };

/** The cards from the last `ms`, newest last. */
export function recentCards(cards: FeedCard[], now: number, ms = FEED_RECENT_MS) {
  return (Array.isArray(cards) ? cards : []).filter((c) => typeof c?.t === 'number' && now - c.t <= ms);
}

export function useVoiceFeed({ nav = host.computerNav, pollMs = FEED_POLL_MS, now = Date.now } = {}) {
  const [cards, setCards] = useState<FeedCard[]>([]);
  // The recent ones, worked out at each read (so the feed with no call goes when they age out, without
  // re-rendering the app every read when nothing changed).
  const [recent, setRecent] = useState<FeedCard[]>([]);
  useEffect(() => {
    if (typeof nav !== 'function') return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const got = await Promise.resolve(nav('feed', {})).catch(() => null);
      if (!live) return;
      const next = got?.cards;
      if (Array.isArray(next)) {
        setCards((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        const fresh = recentCards(next, now());
        setRecent((prev) => (JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh));
      }
      timer = setTimeout(read, pollMs);
    };
    void Promise.resolve(nav('v2_state', {})).then((a) => { if (live && a?.on === true) void read(); }).catch(() => {});
    return () => { live = false; clearTimeout(timer); };
  }, [nav, pollMs, now]);
  return { cards, recent };
}
