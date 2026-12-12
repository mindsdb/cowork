import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prepareSignInReturn, rememberSignInReturnPath, signInRedirectUri } from './signInReturn';

const NOW = 1_000_000;
const callback = '#state=abc&session_state=s&code=xyz';

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    data,
  };
}

function at(url: string) {
  window.history.replaceState(null, '', url);
  return window.location;
}

describe('signInRedirectUri', () => {
  it('is the site root whatever page is open', () => {
    const loc = { protocol: 'https:', host: 'cowork.mindshub.ai', pathname: '/c/123', search: '?x=1', hash: '#h' };
    expect(signInRedirectUri(loc)).toBe('https://cowork.mindshub.ai/');
  });
});

describe('prepareSignInReturn', () => {
  let store: ReturnType<typeof memoryStore>;
  beforeEach(() => { store = memoryStore(); });
  afterEach(() => { at('/'); });

  it('returns a deep link to its page after the Keycloak round trip', () => {
    prepareSignInReturn(at('/c/123'), store, NOW);
    // Keycloak sends the browser back to the root with the callback fragment.
    prepareSignInReturn(at(`/${callback}`), store, NOW + 5_000);
    expect(window.location.pathname).toBe('/c/123');
    // keycloak-js still finds its callback in the address bar.
    expect(window.location.hash).toBe(callback);
    expect(store.data.size).toBe(0);
  });

  it('applies a held page once only', () => {
    prepareSignInReturn(at('/projects/7'), store, NOW);
    prepareSignInReturn(at(`/${callback}`), store, NOW);
    prepareSignInReturn(at(`/${callback}`), store, NOW);
    expect(window.location.pathname).toBe('/');
  });

  it('stays on the root when nothing was held', () => {
    prepareSignInReturn(at(`/${callback}`), store, NOW);
    expect(window.location.pathname).toBe('/');
    expect(window.location.hash).toBe(callback);
  });

  it('forgets the held page when the next load is the root', () => {
    prepareSignInReturn(at('/c/123'), store, NOW);
    prepareSignInReturn(at('/'), store, NOW);
    prepareSignInReturn(at(`/${callback}`), store, NOW);
    expect(window.location.pathname).toBe('/');
  });

  it('ignores a held page older than ten minutes', () => {
    prepareSignInReturn(at('/c/123'), store, NOW);
    prepareSignInReturn(at(`/${callback}`), store, NOW + 10 * 60 * 1000 + 1);
    expect(window.location.pathname).toBe('/');
  });

  it('also restores after a Keycloak error callback', () => {
    prepareSignInReturn(at('/c/9'), store, NOW);
    prepareSignInReturn(at('/#error=access_denied&state=abc'), store, NOW);
    expect(window.location.pathname).toBe('/c/9');
  });

  it('never restores a path that could leave the site', () => {
    // The URL parser drops tabs and newlines, so `/\t/evil.example` reads as `//evil.example`.
    for (const path of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', '/\t/evil.example', '/\n/evil.example']) {
      store.setItem('anton.signInReturnPath', JSON.stringify({ path, at: NOW }));
      const loc = at(`/${callback}`);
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
    rememberSignInReturnPath('/scheduled/4', store, NOW);
    prepareSignInReturn(at(`/${callback}`), store, NOW);
    expect(window.location.pathname).toBe('/scheduled/4');
  });
});
