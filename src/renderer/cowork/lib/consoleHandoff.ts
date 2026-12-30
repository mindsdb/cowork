// A link that opens Cowork web on a fresh composer. Two sources send one.
//
// The MindsHub console, optionally with one of the existing task-mode samples
// prefilled:
//
//   /?from=console                                   empty composer
//   /?from=console&mode=games&sample=classic-snake-game
//   /?from=console&start=own-work                    the own-work mode (the first onboarding step)
//   /?from=console&mode=games&sample=…&placement=gallery
//                                                    …and where in the console it came from
//   /?from=console&placement=sign-in                 the console's landing after a fresh sign-in
//
// The website's sign-up buttons, on the use case a landing page is
// about, and how the visitor reached it:
//
//   /?from=site&usecase=slides&start=make&landing=…&campaign=…&content=…
//
// `usecase` is a task mode id and is required; `start` is one of SITE_STARTS;
// the other three are short slugs. Home selects the use case in the box and
// opens the Use Case Gallery on it, and records the rest with the arrival. Where
// the start is one of the use case's examples (taskModes.ts `arrivals`), that
// example is also placed in the box, ready to run, and opened in the gallery.
//
// The URL names a sample, a use case or a start the app owns, by id and never
// carries prompt text. It has to be captured before the Keycloak redirect, because
// web-main.tsx's redirectUri is the site root and the query string does
// not survive login. It is then consumed once by HomeView. Nothing here sends
// a message: a sample is only placed in the composer, the own-work start only
// opens the own-work mode, and the user still presses Send.
import { TASK_MODES, OWN_WORK_MODE, type TaskMode, type TaskModeSample } from '../components/taskmodes/taskModes';
import { isFirstVisit } from './accountVisit';
import { decodeJwtPayload } from './jwtClaims';

export type { TaskMode, TaskModeSample };

/** A held handoff as it is read back. The last three are set on a website link only. */
export interface ConsoleHandoff {
  entrySource: 'console' | 'site';
  mode: TaskMode | null;
  sample: TaskModeSample | null;
  start: string | null;
  placement: string | null;
  landing?: string | null;
  campaign?: string | null;
  content?: string | null;
  /** A website arrival's route: the link itself, or the account's sign-up entry. */
  via?: 'link' | 'account';
  /** The arrival has already been recorded. */
  recorded: boolean;
}

// Array#includes takes only the element type, so it can neither check nor
// narrow a value read back from a URL or storage.
const isOneOf = (list: readonly string[], value: unknown): value is string => list.some((item) => item === value);

const STORAGE_KEY = 'anton.consoleHandoff';
export const CONSOLE_ENTRY_SOURCE = 'console';
export const SITE_ENTRY_SOURCE = 'site';
// Long enough to cover a real login round trip, short enough that a handoff
// abandoned mid-login does not prefill a composer the user opens much later.
export const HANDOFF_MAX_AGE_MS = 10 * 60 * 1000;
const HANDOFF_PARAMS = ['from', 'mode', 'sample', 'start', 'placement'];
const SITE_PARAMS = ['from', 'usecase', 'start', 'landing', 'campaign', 'content'];

// Starts a link may ask for. Anything else is dropped, so a bad link opens an
// empty composer.
export const OWN_WORK_START = 'own-work';
const STARTS = [OWN_WORK_START];

// Where in the console the link was clicked, so a task can be credited to the
// surface that led to it. `sign-in` is not a click: the console sends a fresh
// web sign-in here on its own. Only these are kept; anything else reads as
// unknown.
export const SIGN_IN_PLACEMENT = 'sign-in';
export const PLACEMENTS = ['gallery', SIGN_IN_PLACEMENT];

// What a website visitor came to do with the use case. Anything else is
// dropped and the use case still opens.
export const SITE_STARTS = ['make', 'improve', 'document', 'analyze', 'automate', 'dashboard', 'prospecting', 'marketing', 'follow-ups'];
// The landing page, campaign and ad content are the website's own names. They
// are recorded as analytics properties and never shown, and anything that is
// not a short slug is dropped.
const SITE_SLUG = /^[A-Za-z0-9_~.-]{1,64}$/;
const siteSlug = (value: unknown): string | null => (typeof value === 'string' && SITE_SLUG.test(value) ? value : null);
const siteStart = (value: unknown): string | null => (isOneOf(SITE_STARTS, value) ? value : null);
const findUseCase = (modeId: unknown): TaskMode | null => TASK_MODES.find((m) => m.id === modeId) ?? null;

// How a website arrival reached Cowork: the link itself, or the account's
// sign-up entry, read back from the token on a visit the link didn't reach.
export const LINK_VIA = 'link';
export const ACCOUNT_VIA = 'account';

/** Where a website arrival's use case opens: beside Home in the Use Case
    Gallery where the gallery is offered, or on Home alone where it is not (a
    phone), with the use case selected in the box either way. */
export const SITE_OPENS_GALLERY = 'gallery';
export const SITE_OPENS_HOME = 'home';
export const siteArrivalOpens = ({ galleryOffered }: { galleryOffered?: boolean }): 'gallery' | 'home' => (galleryOffered ? SITE_OPENS_GALLERY : SITE_OPENS_HOME);

// Sample ids are derived from their labels so the catalog needs no second key.
// Renaming a label the console links to changes its id; the console's links are
// pinned in consoleHandoff.test.js so that shows up as a failing test.
export const sampleId = (label: string): string =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The mode and its sample with that id, or null when either is unknown. */
export function findSample(modeId: unknown, id: unknown): { mode: TaskMode; sample: TaskModeSample } | null {
  const mode = TASK_MODES.find((m) => m.id === modeId);
  const sample = mode?.samples.find((s) => sampleId(s.label) === id);
  return mode && sample ? { mode, sample } : null;
}

// Text earlier builds placed in the composer and no longer offer. Drafts are
// kept in localStorage with no expiry, so a placed but unsent one can outlive
// the build that placed it. This is the own-work prompt a console link placed
// until the own-work mode replaced it; it asks Cowork to open with a question.
export const RETIRED_PROMPTS = [
  'I\'d like to start with something real from my work. Ask me one question about what I\'m working on, and give me two or three small examples to jump-start it, like a report to update, a spreadsheet to clean, or a thread to answer. Tell me I can attach a file, paste notes or a link, or connect Gmail, and say you\'ll take the first step once I answer.',
];

/** Whether *text* is a sample prompt exactly as placed, never edited. Such a
    draft is text a sample put in the composer, not the user's own, so a later
    handoff may replace it. */
export const isUntouchedSample = (text: string | null | undefined): boolean => {
  const trimmed = (text || '').trim();
  return (
    Boolean(trimmed) &&
    (RETIRED_PROMPTS.includes(trimmed) ||
      [...TASK_MODES, OWN_WORK_MODE].some((m) => m.samples.some((s) => s.prompt === trimmed)))
  );
};

const sessionStore = (): Storage | null => {
  try { return window.sessionStorage; } catch { return null; }
};

const stripParams = (loc: Pick<Location, 'pathname' | 'hash'>, params: URLSearchParams, keys: string[]): void => {
  for (const key of keys) params.delete(key);
  const query = params.toString();
  try {
    window.history.replaceState(window.history.state, '', `${loc.pathname}${query ? `?${query}` : ''}${loc.hash || ''}`);
  } catch {
    // The address bar keeps the params; the stored handoff still applies once.
  }
};

/** A website link's values, each checked; null when its use case is unknown,
    so the whole link is ignored. */
function siteHandoff(params: URLSearchParams) {
  const mode = findUseCase(params.get('usecase'));
  if (!mode) return null;
  return {
    entrySource: SITE_ENTRY_SOURCE,
    modeId: mode.id,
    start: siteStart(params.get('start')),
    landing: siteSlug(params.get('landing')),
    campaign: siteSlug(params.get('campaign')),
    content: siteSlug(params.get('content')),
    // The sign-up button's own link (`signup=1` beside it), so only that
    // sign-up request may carry this handoff (signUpRequest.ts).
    signUp: params.get('signup') === '1',
    at: Date.now(),
  };
}

/** Read the handoff params, stash them, and strip them from the address bar.
    Only a known mode/sample pair is kept; anything else degrades to an empty
    composer rather than being stored. A website link with an unknown use case
    is not stored at all, and replaces any handoff still waiting. */
export function captureConsoleHandoff(
  loc: Pick<Location, 'search' | 'pathname' | 'hash'> = window.location,
  storage: Storage | null = sessionStore(),
): void {
  let params: URLSearchParams;
  try { params = new URLSearchParams(loc.search); } catch { return; }
  const from = params.get('from');

  if (from === SITE_ENTRY_SOURCE) {
    const handoff = siteHandoff(params);
    try {
      if (handoff) storage?.setItem(STORAGE_KEY, JSON.stringify(handoff));
      else storage?.removeItem(STORAGE_KEY);
    } catch {
      // Storage blocked: the link opens a normal Home.
    }
    stripParams(loc, params, SITE_PARAMS);
    return;
  }
  if (from !== CONSOLE_ENTRY_SOURCE) return;

  const match = findSample(params.get('mode'), params.get('sample'));
  const start = isOneOf(STARTS, params.get('start')) ? params.get('start') : null;
  const placement = isOneOf(PLACEMENTS, params.get('placement')) ? params.get('placement') : null;
  const handoff = {
    entrySource: CONSOLE_ENTRY_SOURCE,
    modeId: match ? match.mode.id : null,
    sampleId: match ? sampleId(match.sample.label) : null,
    start,
    placement,
    at: Date.now(),
  };
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(handoff)); } catch {}

  stripParams(loc, params, HANDOFF_PARAMS);
}

function readHandoff(storage: Storage | null, now: number): ConsoleHandoff | null {
  let raw: string | null;
  try { raw = storage?.getItem(STORAGE_KEY) ?? null; } catch { return null; }
  if (!raw) return null;
  // Every field is checked as it is read back.
  let handoff: Record<string, unknown> | null;
  try { handoff = JSON.parse(raw); } catch { return null; }
  if (!handoff || typeof handoff.at !== 'number' || now - handoff.at > HANDOFF_MAX_AGE_MS) return null;
  if (handoff.entrySource === SITE_ENTRY_SOURCE) {
    const mode = findUseCase(handoff.modeId);
    if (!mode) return null;
    return {
      entrySource: SITE_ENTRY_SOURCE,
      mode,
      sample: null,
      start: siteStart(handoff.start),
      placement: null,
      landing: siteSlug(handoff.landing),
      campaign: siteSlug(handoff.campaign),
      content: siteSlug(handoff.content),
      via: LINK_VIA,
      recorded: handoff.recorded === true,
    };
  }
  if (handoff.entrySource !== CONSOLE_ENTRY_SOURCE) return null;
  const match = handoff.modeId ? findSample(handoff.modeId, handoff.sampleId) : null;
  // A sample wins over a start: the link asked for a specific example.
  const start = !match && isOneOf(STARTS, handoff.start) ? handoff.start : null;
  const placement = isOneOf(PLACEMENTS, handoff.placement) ? handoff.placement : null;
  return {
    entrySource: handoff.entrySource,
    mode: match?.mode ?? null,
    sample: match?.sample ?? null,
    start,
    placement,
    recorded: handoff.recorded === true,
  };
}

/** A website handoff's values for analytics (setEntryAttribution,
    trackComposerReady), or null for any other handoff. */
export function siteArrivalProps(handoff: ConsoleHandoff | null | undefined) {
  if (handoff?.entrySource !== SITE_ENTRY_SOURCE || !handoff.mode) return null;
  const { start, landing, campaign, content, via } = handoff;
  return { useCase: handoff.mode.id, start, landing, campaign, content, via };
}

/** Whether a website link with a use case is waiting to be taken. */
export const siteLinkWaiting = (storage: Storage | null = sessionStore(), now: number = Date.now()): boolean => {
  const handoff = peekConsoleHandoff(storage, now);
  return handoff?.entrySource === SITE_ENTRY_SOURCE && Boolean(handoff.mode);
};

/** The pending handoff, left in place. Home reads it to record an arrival it
    cannot apply yet, because the composer is not usable. */
export function peekConsoleHandoff(storage: Storage | null = sessionStore(), now: number = Date.now()): ConsoleHandoff | null {
  return readHandoff(storage, now);
}

/** Note that the pending handoff's arrival has been recorded, so taking it
    later does not record it a second time. */
export function markConsoleHandoffRecorded(storage: Storage | null = sessionStore()): void {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return;
    storage!.setItem(STORAGE_KEY, JSON.stringify({ ...JSON.parse(raw), recorded: true }));
  } catch {}
}

/** Return the pending handoff and forget it, so it applies exactly once. */
export function takeConsoleHandoff(storage: Storage | null = sessionStore(), now: number = Date.now()): ConsoleHandoff | null {
  const handoff = readHandoff(storage, now);
  try { storage?.removeItem(STORAGE_KEY); } catch { return null; }
  return handoff;
}

// An account created from a website sign-up keeps what the visitor came for:
// Keycloak stores the sign-up request's `signup_entry` and hands it back as a
// token claim of the same name, `usecase=…&start=…&campaign=…`. It reaches a
// browser the link never did, such as the one the email was verified in. On
// the account's first visit in a browser with no link waiting, it is held in
// the tab like a link; Home opens it only once the task list shows no task yet.
// It belongs to that account: another account signing in to the tab before
// Home takes it drops it, and Home takes it only for the account it was held for.
const ACCOUNT_ENTRY_KEY = 'anton.accountEntry';
const accountEntriesHeld = new Set<string>();
let signedInAccount: string | null = null;

function dropOtherAccountsEntry(storage: Storage | null, sub: string | null): void {
  let held: Record<string, unknown> | null | undefined;
  try { held = JSON.parse(storage?.getItem(ACCOUNT_ENTRY_KEY) ?? 'null'); } catch { held = undefined; }
  if (held !== null && held?.sub !== sub) storage?.removeItem(ACCOUNT_ENTRY_KEY);
}

/** The claim's use case, start and campaign, each checked as a link's are;
    null when it is missing, malformed or names a use case Cowork doesn't have. */
export function parseAccountEntry(claim: unknown): { modeId: string; start: string | null; campaign: string | null } | null {
  if (typeof claim !== 'string' || !claim) return null;
  let params: URLSearchParams;
  try { params = new URLSearchParams(claim); } catch { return null; }
  const mode = findUseCase(params.get('usecase'));
  if (!mode) return null;
  return { modeId: mode.id, start: siteStart(params.get('start')), campaign: siteSlug(params.get('campaign')) };
}

/** Hold the token's sign-up entry for Home, once per account per document, on
    the account's first visit in this browser. A website link waiting in the
    tab with the same values is the account's own and opens as the link. One
    with other values can't be tied to this account (another account's
    abandoned sign-up leaves one, for an hour), so the account's entry
    replaces it. Called with every token, so it also drops an entry another
    account left in the tab. Never throws. */
export function holdAccountEntry(accessToken: string | undefined, storage: Storage | null = sessionStore(), now: number = Date.now()): void {
  try {
    const claims = decodeJwtPayload(accessToken);
    const sub = typeof claims?.sub === 'string' && claims.sub ? claims.sub : null;
    signedInAccount = sub;
    dropOtherAccountsEntry(storage, sub);
    if (!sub || accountEntriesHeld.has(sub)) return;
    accountEntriesHeld.add(sub);
    if (isFirstVisit(sub) !== true) return;
    const entry = parseAccountEntry(claims!.signup_entry);
    if (!entry) return;
    const link = peekConsoleHandoff(storage, now);
    if (link?.entrySource === SITE_ENTRY_SOURCE && link.mode) {
      if (link.mode.id === entry.modeId && link.start === entry.start && link.campaign === entry.campaign) return;
      storage?.removeItem(STORAGE_KEY);
    }
    storage?.setItem(ACCOUNT_ENTRY_KEY, JSON.stringify({ ...entry, sub, at: now }));
  } catch {
    // Home opens as on any first visit.
  }
}

/** The held sign-up entry as a website arrival, and forget it, so it applies
    at most once; null when none is held, it was held for another account than
    the one signed in, or it has outlived a round trip. */
export function takeAccountEntry(
  storage: Storage | null = sessionStore(),
  now: number = Date.now(),
  account: string | null = signedInAccount,
): ConsoleHandoff | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(ACCOUNT_ENTRY_KEY) ?? null;
    storage?.removeItem(ACCOUNT_ENTRY_KEY);
  } catch { return null; }
  let held: Record<string, unknown> | null;
  try { held = JSON.parse(raw ?? 'null'); } catch { return null; }
  if (!held || !account || held.sub !== account) return null;
  if (typeof held.at !== 'number' || now - held.at > HANDOFF_MAX_AGE_MS) return null;
  const mode = findUseCase(held.modeId);
  if (!mode) return null;
  return {
    entrySource: SITE_ENTRY_SOURCE,
    mode,
    sample: null,
    start: siteStart(held.start),
    placement: null,
    landing: null,
    campaign: siteSlug(held.campaign),
    content: null,
    via: ACCOUNT_VIA,
    recorded: false,
  };
}

export function __resetAccountEntriesForTests(): void {
  accountEntriesHeld.clear();
  signedInAccount = null;
}
