// Hand-written types for consoleHandoff.js, same pattern as analytics.d.ts.
// Every export of the module is declared; declare new ones here.

/**
 * Stash a console link's `?from=console&mode=…&sample=…`, or a website link's
 * `?from=site&usecase=…`, in sessionStorage and
 * strip those params from the address bar, before the Keycloak redirect drops
 * the query string. Never throws.
 */
export function captureConsoleHandoff(
  loc?: Pick<Location, 'search' | 'pathname' | 'hash'>,
  storage?: Storage | null,
): void;

export const CONSOLE_ENTRY_SOURCE: 'console';
export const SITE_ENTRY_SOURCE: 'site';
/** The one start a console link may ask for. */
export const OWN_WORK_START: 'own-work';
/** The console's landing after a fresh web sign-in; not a click. */
export const SIGN_IN_PLACEMENT: 'sign-in';
/** Where in the console a link may say it was clicked. */
export const PLACEMENTS: string[];
/** What a website visitor came to do with the use case. */
export const SITE_STARTS: string[];

export const SITE_OPENS_GALLERY: 'gallery';
export const SITE_OPENS_HOME: 'home';
/** Where a website arrival's use case opens: the gallery where offered, else Home. */
export function siteArrivalOpens(opts: { galleryOffered?: boolean }): 'gallery' | 'home';

/** A sample's id, derived from its label. */
export function sampleId(label: string): string;

/** A sample prompt of a task mode, from taskModes.js. */
export interface TaskModeSample {
  /** The short list text; the sample's id is derived from it. */
  label: string;
  /** What is placed in the composer. */
  prompt: string;
  [key: string]: unknown;
}

/** A task mode (use case), from taskModes.js. */
export interface TaskMode {
  id: string;
  samples: TaskModeSample[];
  [key: string]: unknown;
}

/** The mode and its sample with that id, or null when either is unknown. */
export function findSample(
  modeId: string | null | undefined,
  id: string | null | undefined,
): { mode: TaskMode; sample: TaskModeSample } | null;

/** Text earlier builds placed in the composer and no longer offer. */
export const RETIRED_PROMPTS: string[];

/** Whether `text` is a sample prompt exactly as placed, never edited. */
export function isUntouchedSample(text: string | null | undefined): boolean;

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

/** A website handoff's values for analytics, or null for any other handoff. */
export function siteArrivalProps(handoff: ConsoleHandoff | null | undefined): {
  useCase: string;
  start: string | null;
  landing: string | null;
  campaign: string | null;
  content: string | null;
  via: 'link' | 'account' | undefined;
} | null;

/** Whether a website link with a use case is waiting to be taken. */
export function siteLinkWaiting(storage?: Storage | null, now?: number): boolean;

/** Note that the pending handoff's arrival has been recorded. */
export function markConsoleHandoffRecorded(storage?: Storage | null): void;

/** Return the pending handoff and forget it, so it applies exactly once. */
export function takeConsoleHandoff(storage?: Storage | null, now?: number): ConsoleHandoff | null;

/** How long a held handoff stays usable: a login round trip. */
export const HANDOFF_MAX_AGE_MS: number;

/** The pending handoff, left in place, or null when there is none. */
export function peekConsoleHandoff(storage?: Storage | null, now?: number): ConsoleHandoff | null;

export const LINK_VIA: 'link';
export const ACCOUNT_VIA: 'account';

/** The `signup_entry` claim's use case, start and campaign, each checked; null
    when missing, malformed or naming a use case Cowork doesn't have. */
export function parseAccountEntry(claim: unknown): { modeId: string; start: string | null; campaign: string | null } | null;

/** Hold the token's sign-up entry for Home on the account's first visit in
    this browser, when no website link is waiting. Never throws. */
export function holdAccountEntry(accessToken: string | undefined, storage?: Storage | null, now?: number): void;

/** The held sign-up entry as a website arrival, forgotten once taken; null
    unless it was held for `account` (by default the account signed in). */
export function takeAccountEntry(storage?: Storage | null, now?: number, account?: string | null): ConsoleHandoff | null;

export function __resetAccountEntriesForTests(): void;
