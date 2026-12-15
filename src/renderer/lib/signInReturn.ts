// Keycloak accepts only exact redirect URIs, so every browser sign-in and
// sign-out returns to the site root. The page the person was on is held in
// localStorage under the login request's `state`, as keycloak-js keys its own
// callback entry, and put back in the address bar before keycloak-js reads the
// callback and before the router mounts. localStorage, because the sign-in can
// finish in another tab (a password-reset link); keyed by `state`, so tabs
// signing in at the same time each get their own page back. keycloak-js
// exchanges the code with the redirect URI it stored at login, so moving the
// address bar first does not affect the exchange.

const KEY_PREFIX = 'anton.signInReturn.';
// As long as keycloak-js keeps its own callback state.
const MAX_AGE_MS = 60 * 60 * 1000;
const MAX_PATH_LENGTH = 2048;
const STATE_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null;
type Loc = Pick<Location, 'protocol' | 'host' | 'pathname' | 'search' | 'hash'>;

const localStore = (): Store => {
  try { return window.localStorage; } catch { return null; }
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

// The page a sign-in started from this document returns to.
let pendingPath: string | null = null;

/** Return the next sign-in this document starts to `path`; the root needs nothing held. */
export function rememberSignInReturnPath(path: string): void {
  pendingPath = path !== '/' && isReturnPath(path) ? path : null;
}

function heldAt(raw: string | null): number | null {
  try {
    const at = raw === null ? null : JSON.parse(raw)?.at;
    return typeof at === 'number' ? at : null;
  } catch { return null; }
}

function dropExpired(storage: Store, now: number): void {
  try {
    if (!storage) return;
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const at = heldAt(storage.getItem(key));
      if (at === null || at > now || now - at > MAX_AGE_MS) storage.removeItem(key);
    }
  } catch {
    // Storage blocked: nothing was held either.
  }
}

/** Hold the pending page under the `state` of a login URL that returns to the root. */
export function holdForLoginUrl(loginUrl: string, loc: Loc = window.location, storage: Store = localStore(), now = Date.now()): void {
  const path = pendingPath;
  if (!path) return;
  let params: URLSearchParams;
  try { params = new URL(loginUrl).searchParams; } catch { return; }
  const state = params.get('state');
  if (!state || !STATE_PATTERN.test(state) || params.get('redirect_uri') !== signInRedirectUri(loc)) return;
  try {
    storage?.setItem(`${KEY_PREFIX}${state}`, JSON.stringify({ path, at: now }));
  } catch {
    // Without storage the person lands on the root, as on a first visit.
  }
}

/**
 * keycloak-js builds every sign-in and sign-up URL in `createLoginUrl`, which
 * also picks the `state`, so the page is held there.
 */
export function holdSignInReturnOnLogin<O>(client: { createLoginUrl: (options?: O) => Promise<string> }): void {
  const original = client.createLoginUrl;
  client.createLoginUrl = async (options?: O) => {
    const url = await original(options);
    holdForLoginUrl(url);
    return url;
  };
}

function takeSignInReturnPath(hash: string, storage: Store, now: number): string | null {
  const state = new URLSearchParams(hash.replace(/^#/, '')).get('state');
  if (!state || !STATE_PATTERN.test(state)) return null;
  const key = `${KEY_PREFIX}${state}`;
  let raw: string | null;
  try {
    raw = storage?.getItem(key) ?? null;
    storage?.removeItem(key);
  } catch { return null; }
  if (!raw) return null;
  let held: { path?: unknown; at?: unknown };
  try { held = JSON.parse(raw); } catch { return null; }
  if (!held || typeof held.at !== 'number' || held.at > now || now - held.at > MAX_AGE_MS) return null;
  return isReturnPath(held.path) ? held.path : null;
}

/**
 * Run once at page load, before Keycloak initializes. Back from Keycloak:
 * restore the page held for this callback's `state`, keeping the callback
 * fragment for keycloak-js. Otherwise: remember this page, since the
 * login-required redirect follows.
 */
export function prepareSignInReturn(loc: Loc = window.location, storage: Store = localStore(), now = Date.now()): void {
  dropExpired(storage, now);
  if (!isSignInCallback(loc.hash)) {
    rememberSignInReturnPath(loc.pathname);
    return;
  }
  rememberSignInReturnPath('/');
  const path = takeSignInReturnPath(loc.hash, storage, now);
  if (!path || loc.pathname !== '/') return;
  try {
    window.history.replaceState(window.history.state, '', `${path}${loc.search}${loc.hash}`);
  } catch {
    // The person stays on the root.
  }
}
