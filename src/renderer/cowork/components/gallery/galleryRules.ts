type Entry = { start?: string } | null | undefined;

// When the Use Case Gallery column is offered, and how an example starts.

// How an example starts is the list's `start`, never its `needs` copy, so
// rewording that copy cannot change what a click does. 'send' runs it at once
// on its sample; 'fill' places it in the box and offers the person's own file.
// An example without a known `start` only fills the box, so it never spends
// the person's allowance unasked.
export const sendsAtOnce = (entry: Entry) => entry?.start === 'send';
export const takesOwnFile = (entry: Entry) => entry?.start === 'fill';

// What a click does, decided when it is made and shown on the button: it
// sends only an example the list says to send, and only with no files waiting
// on Home (they would ride along unseen) and a provider set up (otherwise the
// send would wait, and fire on a later return to Home with no new click).
export const startsNow = (entry: Entry, { filesAttached = false, setupNeeded = false } = {}) =>
  sendsAtOnce(entry) && !filesAttached && !setupNeeded;

/**
 * Where the column exists at all: Desktop and hosted Cowork Web. Not the
 * mobile app (no room beside Home), and not a self-hosted web build, which has
 * no MindsHub console to read the examples from.
 */
export function galleryOffered({ isWeb, platformUi, isMobileShell }: { isWeb: boolean; platformUi: boolean; isMobileShell?: boolean }) {
  if (isMobileShell) return false;
  if (isWeb && !platformUi) return false;
  return true;
}

/* The column opened by itself once, on a new account's first visit to Home,
   and remembered being folded under this key. It now opens only when asked
   (ENG-5106), so nothing reads the key; this drops it. */
const RETIRED_SETTLED_KEY = 'anton.gallery.settled';

/** Drops what the first-run opening left in storage. Safe on every start. */
export function forgetGallerySettled(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(RETIRED_SETTLED_KEY);
  } catch {
    // Storage blocked: nothing was written there either.
  }
}

/* Whether the person last left the column open or closed (ENG-5349), so it
   comes back the way they left it. '1' open, '0' closed, nothing before
   their first choice. */
export const GALLERY_OPEN_KEY = 'cowork.gallery.open';

/** The saved choice: true (open), false (closed), or null before any. */
export function readGalleryOpen(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(GALLERY_OPEN_KEY);
    return saved === '1' ? true : saved === '0' ? false : null;
  } catch {
    return null;
  }
}

export function writeGalleryOpen(open: boolean, storage = globalThis.localStorage) {
  try {
    storage?.setItem(GALLERY_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Storage blocked: the choice lasts this visit.
  }
}

/**
 * Whether Home opens the column by itself: the way the person last left it,
 * and before any choice of theirs, open on a first visit (no task yet) and
 * closed otherwise (ENG-5106's default).
 */
export const opensByItself = ({ saved = null, firstRun = false }: { saved?: boolean | null; firstRun?: boolean } = {}) => (saved ?? firstRun);

/** "About 3 minutes" style run time, or null when unknown. */
export function runMinutes(seconds?: number | null) {
  if (seconds == null) return null;
  return Math.max(1, Math.round(seconds / 60));
}

/**
 * Closing the gallery on a use case gives it back to its buttons only while
 * nothing was written or attached for it: Home's box drops it, and the
 * gallery forgets it, so the next opening starts from every use case.
 */
export const releasesUseCase = ({ draft = '', attachmentCount = 0 } = {}) => (
  !String(draft || '').trim() && !attachmentCount
);
