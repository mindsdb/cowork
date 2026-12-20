import Keycloak from 'keycloak-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  holdForLoginUrl,
  holdSignInReturnOnLogin,
  prepareSignInReturn,
  rememberSignInReturnPath,
  signInRedirectUri,
} from './signInReturn';

const NOW = 1_000_000;
const HOUR = 60 * 60 * 1000;

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
    data,
  };
}

function at(url: string) {
  window.history.replaceState(null, '', url);
  return window.location;
}

const loginUrl = (state: string, redirectUri = signInRedirectUri()) =>
  `https://auth.example/realms/mindsdb/protocol/openid-connect/auth?client_id=public-client&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
const callback = (state: string) => `#state=${state}&session_state=s&code=xyz`;

/** A tab loads `path` and keycloak-js's login-required redirect builds its URL. */
function startSignIn(path: string, state: string, store: ReturnType<typeof memoryStore>, now = NOW) {
  prepareSignInReturn(at(path), store, now);
  holdForLoginUrl(loginUrl(state), window.location, store, now);
}

describe('signInRedirectUri', () => {
  it('is the site root whatever page is open', () => {
    const loc = { protocol: 'https:', host: 'cowork.mindshub.ai', pathname: '/c/123', search: '?x=1', hash: '#h' };
    expect(signInRedirectUri(loc)).toBe('https://cowork.mindshub.ai/');
  });
});

describe('prepareSignInReturn', () => {
  let store: ReturnType<typeof memoryStore>;
  beforeEach(() => { store = memoryStore(); rememberSignInReturnPath('/'); });
  afterEach(() => { at('/'); });

  it('returns a deep link to its page after the Keycloak round trip', () => {
    startSignIn('/c/123', 'abc', store);
    // Keycloak sends the browser back to the root with the callback fragment.
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW + 5_000);
    expect(window.location.pathname).toBe('/c/123');
    // keycloak-js still finds its callback in the address bar.
    expect(window.location.hash).toBe(callback('abc'));
    expect(store.data.size).toBe(0);
  });

  it('gives two tabs signing in at once their own pages back', () => {
    startSignIn('/c/1', 'tab-one', store);
    startSignIn('/c/2', 'tab-two', store);
    prepareSignInReturn(at(`/${callback('tab-one')}`), store, NOW);
    expect(window.location.pathname).toBe('/c/1');
    prepareSignInReturn(at(`/${callback('tab-two')}`), store, NOW);
    expect(window.location.pathname).toBe('/c/2');
  });

  it('returns a sign-in finished in a new tab, such as from a password-reset link', () => {
    startSignIn('/c/123', 'abc', store);
    // The reset link opens a fresh tab, which shares only localStorage.
    rememberSignInReturnPath('/');
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW + 15 * 60 * 1000);
    expect(window.location.pathname).toBe('/c/123');
  });

  it('applies a held page once only', () => {
    startSignIn('/projects/7', 'abc', store);
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW);
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW);
    expect(window.location.pathname).toBe('/');
  });

  it('stays on the root when nothing was held for this state', () => {
    startSignIn('/c/123', 'abc', store);
    prepareSignInReturn(at(`/${callback('other')}`), store, NOW);
    expect(window.location.pathname).toBe('/');
    expect(window.location.hash).toBe(callback('other'));
  });

  it('holds nothing for a sign-in started on the root', () => {
    startSignIn('/', 'abc', store);
    expect(store.data.size).toBe(0);
  });

  it('holds nothing for a login URL that does not return to the root', () => {
    prepareSignInReturn(at('/c/123'), store, NOW);
    holdForLoginUrl(loginUrl('abc', `${window.location.origin}/silent-check.html`), window.location, store, NOW);
    expect(store.data.size).toBe(0);
  });

  it('keeps a held page for an hour, as keycloak-js keeps its callback state', () => {
    startSignIn('/c/123', 'abc', store);
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW + 30 * 60 * 1000);
    expect(window.location.pathname).toBe('/c/123');
  });

  it('ignores and drops held pages older than an hour', () => {
    startSignIn('/c/123', 'abc', store);
    startSignIn('/c/456', 'stale', store);
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW + HOUR + 1);
    expect(window.location.pathname).toBe('/');
    expect(store.data.size).toBe(0);
  });

  it('also restores after a Keycloak error callback', () => {
    startSignIn('/c/9', 'abc', store);
    prepareSignInReturn(at('/#error=access_denied&state=abc'), store, NOW);
    expect(window.location.pathname).toBe('/c/9');
  });

  it('never restores a path that could leave the site', () => {
    // The URL parser drops tabs and newlines, so `/\t/evil.example` reads as `//evil.example`.
    for (const path of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', '/\t/evil.example', '/\n/evil.example']) {
      store.setItem('anton.signInReturn.abc', JSON.stringify({ path, at: NOW }));
      const loc = at(`/${callback('abc')}`);
      const replace = vi.spyOn(window.history, 'replaceState');
      try {
        prepareSignInReturn(loc, store, NOW);
        expect(replace, path).not.toHaveBeenCalled();
      } finally {
        replace.mockRestore();
      }
    }
  });

  it('a sign-in started later in the session returns to the page open then', () => {
    prepareSignInReturn(at('/'), store, NOW);
    rememberSignInReturnPath('/scheduled/4');
    holdForLoginUrl(loginUrl('abc'), window.location, store, NOW);
    prepareSignInReturn(at(`/${callback('abc')}`), store, NOW);
    expect(window.location.pathname).toBe('/scheduled/4');
  });
});

describe('holdSignInReturnOnLogin with the installed keycloak-js', () => {
  afterEach(() => {
    at('/');
    window.localStorage.clear();
  });

  it('holds the page under the state keycloak-js puts in its login URL', async () => {
    const client = new Keycloak({ url: 'https://auth.example', realm: 'mindsdb', clientId: 'public-client' });
    holdSignInReturnOnLogin(client);
    let sentTo: URL | null = null;
    await client.init({
      checkLoginIframe: false,
      pkceMethod: false,
      adapter: {
        login: async (opts) => { sentTo = new URL(await client.createLoginUrl(opts)); },
        logout: async () => {},
        register: async () => {},
        accountManagement: async () => {},
        redirectUri: (opts) => opts?.redirectUri ?? window.location.href,
      },
    });
    prepareSignInReturn(at('/c/123'), window.localStorage);
    await client.login({ redirectUri: signInRedirectUri() });

    const state = (sentTo as URL | null)?.searchParams.get('state');
    expect(state).toBeTruthy();
    prepareSignInReturn(at(`/${callback(state!)}`), window.localStorage);
    expect(window.location.pathname).toBe('/c/123');
  });
});
