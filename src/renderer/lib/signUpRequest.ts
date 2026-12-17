// The website's sign-up buttons open Cowork's root with `?signup=1`, next to
// their `?from=site…` attribution, since Keycloak accepts only the exact root
// as a return address. Keycloak's sign-up page ends any session the browser
// already has, so the visitor is first checked for one without a prompt
// (check-sso): someone already signed in lands normally, anyone else is sent
// on to sign up.
//
// The attribution is held in sessionStorage (consoleHandoff.js), which a new
// tab can't read. Keycloak's email verification link opens one, and finishes
// the sign-up there, so the attribution is also carried in localStorage for
// that one return.
//
// The verification link can also open in another browser, which holds
// neither copy. So the sign-up request names what the visitor came for in one
// extra parameter, `signup_entry`, which Keycloak keeps on the new account and
// hands back in the token (holdAccountEntry in consoleHandoff.js reads it).
//
// Only the website link that asked for this sign-up is carried or named: the
// request records which handoff came with it, and that handoff must still be
// within a round trip. A plain `?signup=1` names nothing, even when an
// earlier link's handoff is still in the tab.

import { HANDOFF_MAX_AGE_MS } from '../cowork/lib/consoleHandoff';

const REQUEST_KEY = 'anton.signUpRequested';
const HANDOFF_KEY = 'anton.consoleHandoff';
const CARRIED_HANDOFF_KEY = 'anton.signUpHandoff';
// A sign-up round trip, the same as the handoff's own limit.
const REQUEST_MAX_AGE_MS = HANDOFF_MAX_AGE_MS;
// Long enough to find the verification email.
const CARRY_MAX_AGE_MS = 60 * 60 * 1000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
type Loc = Pick<Location, 'pathname' | 'search' | 'hash'>;

const sessionStore = (): Store => {
  try { return window.sessionStorage; } catch { return null; }
};
const localStore = (): Store => {
  try { return window.localStorage; } catch { return null; }
};

const readAt = (raw: string | null): number | null => {
  if (!raw) return null;
  try {
    const at = JSON.parse(raw)?.at;
    return typeof at === 'number' ? at : null;
  } catch { return null; }
};

/** The handoff a website link brought with this `signup=1` (its `signUp`
    mark, set by captureConsoleHandoff from the same URL), unmarked so no later
    request can claim it; null for any other handoff. */
function claimLinkHandoff(storage: Store): number | null {
  try {
    const raw = storage?.getItem(HANDOFF_KEY);
    const handoff = raw ? JSON.parse(raw) : null;
    if (handoff?.entrySource !== 'site' || handoff.signUp !== true || typeof handoff.at !== 'number') return null;
    storage?.setItem(HANDOFF_KEY, JSON.stringify({ ...handoff, signUp: false }));
    return handoff.at;
  } catch { return null; }
}

/** Hold a `signup=1` request and strip `signup` from the address bar. Run
    after captureConsoleHandoff, which reads the same URL. */
export function captureSignUpRequest(loc: Loc = window.location, storage: Store = sessionStore(), now = Date.now()): void {
  let params: URLSearchParams;
  try { params = new URLSearchParams(loc.search); } catch { return; }
  if (!params.has('signup')) return;
  const requested = params.get('signup') === '1';
  params.delete('signup');
  const query = params.toString();
  try {
    window.history.replaceState(window.history.state, '', `${loc.pathname}${query ? `?${query}` : ''}${loc.hash}`);
  } catch {
    // The address bar keeps `signup`; the request is still held once.
  }
  if (!requested) return;
  const handoffAt = claimLinkHandoff(storage);
  try {
    storage?.setItem(REQUEST_KEY, JSON.stringify({ at: now, handoffAt }));
  } catch {
    // Without storage the visitor signs in as on any visit.
  }
}

/** Whether a sign-up request from this tab is still waiting. */
export function signUpRequested(storage: Store = sessionStore(), now = Date.now()): boolean {
  let at: number | null;
  try { at = readAt(storage?.getItem(REQUEST_KEY) ?? null); } catch { return false; }
  return at !== null && now - at <= REQUEST_MAX_AGE_MS;
}

/** The handoff stamp this tab's sign-up request came with, or null. */
function requestHandoffAt(storage: Store): number | null {
  try {
    const at = JSON.parse(storage?.getItem(REQUEST_KEY) ?? 'null')?.handoffAt;
    return typeof at === 'number' ? at : null;
  } catch { return null; }
}

function clearSignUpRequest(storage: Store): void {
  try {
    storage?.removeItem(REQUEST_KEY);
  } catch {
    // The request expires on its own.
  }
}

type SignUpClient = {
  authenticated?: boolean;
  register: (options?: { redirectUri?: string }) => unknown;
  createRegisterUrl?: (options?: { redirectUri?: string }) => Promise<string>;
};

// The registration request's extra parameter. Keycloak's listener
// (SignupEntryEventListenerProvider in mindsdb/auth) reads exactly this name and
// packing, and stores nothing it can't parse.
export const SIGN_UP_ENTRY_PARAM = 'signup_entry';

/**
 * A website handoff's use case, start and campaign, packed as
 * `usecase=…&start=…&campaign=…`; null for any other handoff. Packed because a
 * campaign may hold `.` or `~`, so a plain separator would be ambiguous.
 */
export function signUpEntry(rawHandoff: string | null): string | null {
  let handoff: Record<string, unknown> | null;
  try { handoff = rawHandoff ? JSON.parse(rawHandoff) : null; } catch { return null; }
  if (handoff?.entrySource !== 'site' || typeof handoff.modeId !== 'string' || !handoff.modeId) return null;
  const pairs: [string, unknown][] = [['usecase', handoff.modeId], ['start', handoff.start], ['campaign', handoff.campaign]];
  return pairs
    .filter((pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1] !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
}

/** `url` with the sign-up entry added, or unchanged without one. */
export function withSignUpEntry(url: string, entry: string | null): string {
  if (!entry) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${SIGN_UP_ENTRY_PARAM}=${encodeURIComponent(entry)}`;
}

/**
 * Keycloak's answer to the silent check. Signed in: land normally. Not signed
 * in: carry the website's attribution, then open sign-up.
 */
export function finishSignUpRequest(
  client: SignUpClient,
  redirectUri: string,
  storage: Store = sessionStore(),
  carry: Store = localStore(),
  now = Date.now(),
  assign: (url: string) => void = (url) => window.location.assign(url),
): void {
  const handoffAt = requestHandoffAt(storage);
  clearSignUpRequest(storage);
  if (client.authenticated) return;
  let entry: string | null = null;
  try {
    const handoff = storage?.getItem(HANDOFF_KEY) ?? null;
    const parsed = handoff ? JSON.parse(handoff) : null;
    if (
      parsed?.entrySource === 'site' && handoffAt !== null && parsed.at === handoffAt
      && now - handoffAt <= HANDOFF_MAX_AGE_MS
    ) {
      carry?.setItem(CARRIED_HANDOFF_KEY, JSON.stringify({ handoff, at: now }));
      entry = signUpEntry(handoff);
    }
  } catch {
    // A new tab then opens Home without the website's attribution.
  }
  if (!entry || !client.createRegisterUrl) {
    void client.register({ redirectUri });
    return;
  }
  // keycloak-js has no option for an extra parameter, so the URL it builds
  // (which also stores the sign-in's state) gets one added.
  void client.createRegisterUrl({ redirectUri }).then(
    (url) => assign(withSignUpEntry(url, entry)),
    () => client.register({ redirectUri }),
  );
}

/**
 * Run at page load, before the handoff is read. On a return from Keycloak, a
 * tab without a live copy of the website's attribution (none, or one expired
 * since landing) takes the carried copy. Any return ends the carry, so it
 * applies at most once.
 */
export function restoreCarriedSignUpHandoff(
  isCallback: boolean,
  storage: Store = sessionStore(),
  carry: Store = localStore(),
  now = Date.now(),
): void {
  if (!isCallback) return;
  let raw: string | null;
  try {
    raw = carry?.getItem(CARRIED_HANDOFF_KEY) ?? null;
    carry?.removeItem(CARRIED_HANDOFF_KEY);
  } catch { return; }
  const at = readAt(raw);
  if (raw === null || at === null || now - at > CARRY_MAX_AGE_MS) return;
  try {
    const own = readAt(storage?.getItem(HANDOFF_KEY) ?? null);
    if (own !== null && now - own <= HANDOFF_MAX_AGE_MS) return;
    const handoff = JSON.parse(JSON.parse(raw).handoff);
    // Restamped, so the handoff's own round-trip limit starts now.
    storage?.setItem(HANDOFF_KEY, JSON.stringify({ ...handoff, at: now }));
  } catch {
    // Unreadable or blocked: Home opens without the attribution.
  }
}
