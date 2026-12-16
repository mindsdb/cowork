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
// the start is one of the use case's examples (taskModes.js `arrivals`), that
// example is also placed in the box, ready to run, and opened in the gallery.
//
// The URL names a sample, a use case or a start the app owns, by id and never
// carries prompt text. It has to be captured before the Keycloak redirect, because
// web-main.tsx's redirectUri is the site root and the query string does
// not survive login. It is then consumed once by HomeView. Nothing here sends
// a message: a sample is only placed in the composer, the own-work start only
// opens the own-work mode, and the user still presses Send.
import { TASK_MODES, OWN_WORK_MODE } from '../components/taskmodes/taskModes';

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
export const SITE_STARTS = ['make', 'improve', 'document', 'analyze', 'automate', 'dashboard'];
// The landing page, campaign and ad content are the website's own names. They
// are recorded as analytics properties and never shown, and anything that is
// not a short slug is dropped.
const SITE_SLUG = /^[A-Za-z0-9_~.-]{1,64}$/;
const siteSlug = (value) => (typeof value === 'string' && SITE_SLUG.test(value) ? value : null);
const siteStart = (value) => (SITE_STARTS.includes(value) ? value : null);
const findUseCase = (modeId) => TASK_MODES.find((m) => m.id === modeId) ?? null;

/** Where a website arrival's use case opens: beside Home in the Use Case
    Gallery where the gallery is offered, or on Home alone where it is not (a
    phone), with the use case selected in the box either way. */
export const SITE_OPENS_GALLERY = 'gallery';
export const SITE_OPENS_HOME = 'home';
export const siteArrivalOpens = ({ galleryOffered }) => (galleryOffered ? SITE_OPENS_GALLERY : SITE_OPENS_HOME);

// Sample ids are derived from their labels so the catalog needs no second key.
// Renaming a label the console links to changes its id; the console's links are
// pinned in consoleHandoff.test.js so that shows up as a failing test.
export const sampleId = (label) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function findSample(modeId, id) {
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
export const isUntouchedSample = (text) => {
  const trimmed = (text || '').trim();
  return (
    Boolean(trimmed) &&
    (RETIRED_PROMPTS.includes(trimmed) ||
      [...TASK_MODES, OWN_WORK_MODE].some((m) => m.samples.some((s) => s.prompt === trimmed)))
  );
};

const sessionStore = () => {
  try { return window.sessionStorage; } catch { return null; }
};

const stripParams = (loc, params, keys) => {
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
function siteHandoff(params) {
  const mode = findUseCase(params.get('usecase'));
  if (!mode) return null;
  return {
    entrySource: SITE_ENTRY_SOURCE,
    modeId: mode.id,
    start: siteStart(params.get('start')),
    landing: siteSlug(params.get('landing')),
    campaign: siteSlug(params.get('campaign')),
    content: siteSlug(params.get('content')),
    at: Date.now(),
  };
}

/** Read the handoff params, stash them, and strip them from the address bar.
    Only a known mode/sample pair is kept; anything else degrades to an empty
    composer rather than being stored. A website link with an unknown use case
    is not stored at all, and replaces any handoff still waiting. */
export function captureConsoleHandoff(loc = window.location, storage = sessionStore()) {
  let params;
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
  const start = STARTS.includes(params.get('start')) ? params.get('start') : null;
  const placement = PLACEMENTS.includes(params.get('placement')) ? params.get('placement') : null;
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

function readHandoff(storage, now) {
  let raw;
  try { raw = storage?.getItem(STORAGE_KEY) ?? null; } catch { return null; }
  if (!raw) return null;
  let handoff;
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
      recorded: handoff.recorded === true,
    };
  }
  if (handoff.entrySource !== CONSOLE_ENTRY_SOURCE) return null;
  const match = handoff.modeId ? findSample(handoff.modeId, handoff.sampleId) : null;
  // A sample wins over a start: the link asked for a specific example.
  const start = !match && STARTS.includes(handoff.start) ? handoff.start : null;
  const placement = PLACEMENTS.includes(handoff.placement) ? handoff.placement : null;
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
export function siteArrivalProps(handoff) {
  if (handoff?.entrySource !== SITE_ENTRY_SOURCE || !handoff.mode) return null;
  const { start, landing, campaign, content } = handoff;
  return { useCase: handoff.mode.id, start, landing, campaign, content };
}

/** Whether a website link with a use case is waiting to be taken. */
export const siteLinkWaiting = (storage = sessionStore(), now = Date.now()) => {
  const handoff = peekConsoleHandoff(storage, now);
  return handoff?.entrySource === SITE_ENTRY_SOURCE && Boolean(handoff.mode);
};

/** The pending handoff, left in place. Home reads it to record an arrival it
    cannot apply yet, because the composer is not usable. */
export function peekConsoleHandoff(storage = sessionStore(), now = Date.now()) {
  return readHandoff(storage, now);
}

/** Note that the pending handoff's arrival has been recorded, so taking it
    later does not record it a second time. */
export function markConsoleHandoffRecorded(storage = sessionStore()) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return;
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...JSON.parse(raw), recorded: true }));
  } catch {}
}

/** Return the pending handoff and forget it, so it applies exactly once. */
export function takeConsoleHandoff(storage = sessionStore(), now = Date.now()) {
  const handoff = readHandoff(storage, now);
  try { storage?.removeItem(STORAGE_KEY); } catch { return null; }
  return handoff;
}
