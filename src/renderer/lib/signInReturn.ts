// Keycloak accepts only exact redirect URIs, so every browser sign-in and
// sign-out returns to the site root. The page the person was on is held in
// sessionStorage for the round trip and put back in the address bar before
// keycloak-js reads the callback and before the router mounts. keycloak-js
// exchanges the code with the redirect URI it stored at login, so moving the
// address bar first does not affect the exchange.

const STORAGE_KEY = 'anton.signInReturnPath';
// Long enough for a sign-in round trip, short enough that an abandoned one
// does not move a much later visit.
const MAX_AGE_MS = 10 * 60 * 1000;
const MAX_PATH_LENGTH = 2048;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
type Loc = Pick<Location, 'protocol' | 'host' | 'pathname' | 'search' | 'hash'>;

const sessionStore = (): Store => {
  try { return window.sessionStorage; } catch { return null; }
};

/** The one redirect URI browser sign-in and sign-out use: the site root. */
export function signInRedirectUri(loc: Loc = window.location): string {
  return `${loc.protocol}//${loc.host}/`;
}

const PROBE_ORIGIN = 'https://return-path.invalid';

/** A same-site absolute path; anything else could leave the site. Parsed the
 * way the address bar parses it, so a tab or backslash can't name a host. */
function isReturnPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH || !path.startsWith('/')) return false;
  try {
    return new URL(path, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

/** A Keycloak callback fragment: `state` plus `code` or `error`. */
export function isSignInCallback(hash: string): boolean {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  return params.has('state') && (params.has('code') || params.has('error'));
}

/** Hold `path` for the next sign-in; the root needs nothing held. */
export function rememberSignInReturnPath(path: string, storage: Store = sessionStore(), now = Date.now()): void {
  try {
    if (path === '/' || !isReturnPath(path)) storage?.removeItem(STORAGE_KEY);
    else storage?.setItem(STORAGE_KEY, JSON.stringify({ path, at: now }));
  } catch {
    // Without storage the person lands on the root, as on a first visit.
  }
}

function takeSignInReturnPath(storage: Store, now: number): string | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(STORAGE_KEY) ?? null;
    storage?.removeItem(STORAGE_KEY);
  } catch { return null; }
  if (!raw) return null;
  let held: { path?: unknown; at?: unknown };
  try { held = JSON.parse(raw); } catch { return null; }
  if (!held || typeof held.at !== 'number' || now - held.at > MAX_AGE_MS) return null;
  return isReturnPath(held.path) ? held.path : null;
}

/**
 * Run once at page load, before Keycloak initializes. Back from Keycloak:
 * restore the held page, keeping the callback fragment for keycloak-js.
 * Otherwise: hold this page, since the login-required redirect follows.
 */
export function prepareSignInReturn(loc: Loc = window.location, storage: Store = sessionStore(), now = Date.now()): void {
  if (!isSignInCallback(loc.hash)) {
    rememberSignInReturnPath(loc.pathname, storage, now);
    return;
  }
  const path = takeSignInReturnPath(storage, now);
  if (!path || loc.pathname !== '/') return;
  try {
    window.history.replaceState(window.history.state, '', `${path}${loc.search}${loc.hash}`);
  } catch {
    // The person stays on the root.
  }
}
