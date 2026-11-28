/*
 * A hand-over that comes back by itself (POST /sessions/{id}/control with
 * wait_for). While the person holds the browser, the host reads the page
 * every WATCH_TICK_MS in its isolated world (no debugger) and hands it back
 * exactly as Done does once four things hold:
 *
 *   - what the hand-over waits for happened: the element is checked, the
 *     field has a value (only whether it has one, read in the page as the
 *     web pod's handbackElement reads it, a secret field's included; the
 *     value is never read out), or the page changed (another address, or
 *     its element list differs by at least max(3, 20%) of its role and name
 *     pairs), and
 *   - the person used the browser since the hand-over, and has not for
 *     WATCH_IDLE_MS, so a box they are about to untick or a form they are
 *     still filling isn't taken from under them, and
 *   - the page read the same on two reads in a row: it settled, and
 *   - a look into the page's frames through the debugger, made once all of
 *     the above hold and just before it hands back, reads the page as that
 *     tick did and finds no frame that may hold a payment or a secret field.
 *
 * An element that is gone because the page moved on counts as done: the
 * person ticked the box and went on themselves. Nothing counts as done while
 * the page lists a secret field (a password, one-time code or card field), a
 * frame whose page.json `secret` isn't false (marked secret, on a payment
 * provider's host, or one the host couldn't look into), or carries an
 * `unlisted_secret_frame` that isn't false: the person may be part way
 * through a sign-in or a checkout, so the browser stays with them until
 * their Done, or a page that lists none of these. A frame still loading its
 * page holds no field yet, and page.json judges it by the address its owner
 * names (pageAnswer): one off the payment hosts reads false, so the browser
 * may come back while it loads, as on the web pod; the agent's next read
 * marks it once a card field loads in it. A first document the page wrote
 * into, as one a frame keeps when its page answered with no content (204),
 * is no page still loading: the read reads it as any other document, the
 * debugger's look reads it through the frame's element in the world of the
 * frame that holds it, a closed shadow root the page wrote onto its body
 * included, and its `secret` is left out where that look can't reach it,
 * so the browser stays with the person when the page wrote a card field
 * there, and comes back by itself when it wrote only a search box. The
 * every-second read
 * looks into no frame, so it marks secret only what the page's own world
 * finds; the look before the hand-back (`handsBack`) reads each frame in its
 * own world, another site's and a closed shadow root's included, and the
 * frames the page doesn't list, as anton's page read does. It holds the
 * debugger only for that look, which ends before the hand-back, and the
 * person's Done ends it at once (BrowserSessions.readWatched), so the
 * agent's next step never finds it held.
 */

import type { PageSnapshot, WaitFor } from '../shared/browser-contract';
import { type HandbackElement, isPaymentAddress } from './browser-page-script';

export const WATCH_TICK_MS = 1_000;
export const WATCH_IDLE_MS = 3_000;

/* The pairs a page's elements are named by, as a multiset. */
function namesOf(page: PageSnapshot): Map<string, number> {
  const names = new Map<string, number>();
  for (const el of page.elements) {
    const key = `${el.role}\u0000${el.name}`;
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  return names;
}

/** Whether the page moved on from `before`: another address, or an element list that differs materially. */
export function pageChanged(before: PageSnapshot, now: PageSnapshot): boolean {
  if (before.url !== now.url) return true;
  const a = namesOf(before);
  const b = namesOf(now);
  let differ = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) differ += Math.abs((a.get(key) ?? 0) - (b.get(key) ?? 0));
  const size = Math.max(before.elements.length, now.elements.length);
  return differ >= Math.max(3, Math.ceil(size * 0.2));
}

/** One read of a watched hand-over's page: the page, and for an element
    wait that element's state, read in the page (TabView.handbackElement),
    null once it left the page. */
export interface WatchRead {
  page: PageSnapshot;
  element: HandbackElement | null;
}

/* Whether a read the page's world made alone, looking into no frame, finds
   what keeps the browser with the person: a secret field, a frame marked
   secret or on a payment provider's host, or a frame the page doesn't list
   that may hold a payment. A frame it couldn't look into is left to the
   look (holdsHandOver). */
function marksSecret(page: PageSnapshot): boolean {
  return page.elements.some((el) => el.value_hidden)
    || page.frames.some((frame) => frame.secret === true || isPaymentAddress(frame.url))
    || page.unlisted_secret_frame === true;
}

/* Whether a page keeps a watched hand-over with the person, as control.json
   says: it lists a secret field, or a frame whose `secret` isn't false
   (marked secret, on a payment provider's host, or one the host couldn't
   look into), or its `unlisted_secret_frame` isn't false. */
function holdsHandOver(page: PageSnapshot): boolean {
  return marksSecret(page) || page.frames.some((frame) => frame.secret !== false) || page.unlisted_secret_frame !== false;
}

/* Whether what the hand-over waits for happened on `now`, against the page
   it was handed over on, whatever the page lists. */
function happened(waitFor: WaitFor, before: PageSnapshot | null, now: WatchRead): boolean {
  if ('page' in waitFor) return before !== null && pageChanged(before, now.page);
  if (!now.element) return before !== null && before.url !== now.page.url;
  return waitFor.state === 'checked' ? now.element.checked : now.element.filled;
}

/** Whether what the hand-over waits for happened on `now`, against the page
    it was handed over on. Never while `now` keeps the hand-over with the
    person (holdsHandOver). */
export function waitForMet(waitFor: WaitFor, before: PageSnapshot | null, now: WatchRead): boolean {
  return !holdsHandOver(now.page) && happened(waitFor, before, now);
}

/** What a read of the page is compared by for settling: never a field's value, only whether it has one. */
export function pageKey(read: WatchRead): string {
  return JSON.stringify([
    read.page.url,
    read.page.elements.map((e) => [e.id, e.role, e.name, e.checked ?? null, Boolean(e.value)]),
    read.element,
  ]);
}

export interface HandOverWatch {
  waitFor: WaitFor;
  /** The control record's seq the watch belongs to. */
  seq: number;
  handedAt: number;
  /** The page as it was handed over; null until the first read lands. */
  before: PageSnapshot | null;
  /** The last read's key, to tell a settled page. */
  lastKey: string | null;
}

/**
 * One tick's verdict on a read that looked into no frame: whether the
 * hand-over may come back once a look into the page's frames agrees
 * (`handsBack`). Updates the watch's baseline and last key.
 */
export function watchTick(watch: HandOverWatch, read: WatchRead, { now, lastPersonInputAt }: { now: number; lastPersonInputAt: number }): boolean {
  const key = pageKey(read);
  const settled = watch.lastKey === key;
  watch.lastKey = key;
  if (watch.before === null) {
    watch.before = read.page;
    return false;
  }
  if (!settled) return false;
  if (lastPersonInputAt <= watch.handedAt || now - lastPersonInputAt < WATCH_IDLE_MS) return false;
  return !marksSecret(read.page) && happened(watch.waitFor, watch.before, read);
}

/** Whether the read a tick's yes (watchTick) is followed by, which looks
    into the page's frames, hands the browser back: it reads the page as
    that tick did, and what the hand-over waits for is met on it
    (waitForMet). */
export function handsBack(watch: HandOverWatch, looked: WatchRead): boolean {
  return watch.before !== null && pageKey(looked) === watch.lastKey && waitForMet(watch.waitFor, watch.before, looked);
}
