import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  captureSignUpRequest,
  finishSignUpRequest,
  restoreCarriedSignUpHandoff,
  signUpEntry,
  signUpRequested,
  withSignUpEntry,
} from './signUpRequest';
import { peekConsoleHandoff } from '../cowork/lib/consoleHandoff';

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

const at = 1_000_000;
const siteHandoff = JSON.stringify({ entrySource: 'site', modeId: 'slides', campaign: 'spring', at });

afterEach(() => { vi.restoreAllMocks(); });

describe('captureSignUpRequest', () => {
  it('holds signup=1 and strips only signup from the address bar', () => {
    const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    const store = memoryStore();
    captureSignUpRequest({ pathname: '/', search: '?keep=1&signup=1', hash: '' }, store, at);
    expect(replace).toHaveBeenCalledWith(window.history.state, '', '/?keep=1');
    expect(signUpRequested(store, at)).toBe(true);
  });

  it('strips any other value without holding a request', () => {
    const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    const store = memoryStore();
    captureSignUpRequest({ pathname: '/', search: '?signup=yes', hash: '' }, store, at);
    expect(replace).toHaveBeenCalledWith(window.history.state, '', '/');
    expect(signUpRequested(store, at)).toBe(false);
  });

  it('forgets a request older than a sign-up round trip', () => {
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    const store = memoryStore();
    captureSignUpRequest({ pathname: '/', search: '?signup=1', hash: '' }, store, at);
    expect(signUpRequested(store, at + 11 * 60 * 1000)).toBe(false);
  });
});

describe('finishSignUpRequest', () => {
  it('opens sign-up and carries only a website handoff', () => {
    const store = memoryStore();
    const carry = memoryStore();
    store.setItem('anton.consoleHandoff', siteHandoff);
    const register = vi.fn();
    finishSignUpRequest({ authenticated: false, register }, 'https://c.test/', store, carry, at);
    expect(register).toHaveBeenCalledWith({ redirectUri: 'https://c.test/' });
    expect(JSON.parse(carry.getItem('anton.signUpHandoff')!).handoff).toBe(siteHandoff);

    const consoleCarry = memoryStore();
    store.setItem('anton.consoleHandoff', JSON.stringify({ entrySource: 'console', at }));
    finishSignUpRequest({ authenticated: false, register }, 'https://c.test/', store, consoleCarry, at);
    expect(consoleCarry.getItem('anton.signUpHandoff')).toBeNull();
  });

  it('does nothing for someone signed in, and ends the request', () => {
    const store = memoryStore();
    store.setItem('anton.signUpRequested', JSON.stringify({ at }));
    const register = vi.fn();
    finishSignUpRequest({ authenticated: true, register }, 'https://c.test/', store, memoryStore(), at);
    expect(register).not.toHaveBeenCalled();
    expect(signUpRequested(store, at)).toBe(false);
  });
});

describe('the sign-up entry', () => {
  const registerUrl = 'https://auth.test/realms/r/protocol/openid-connect/registrations?client_id=public-client&redirect_uri=https%3A%2F%2Fc.test%2F';

  it('names the website handoff\'s use case, start and campaign', () => {
    const handoff = JSON.stringify({ entrySource: 'site', modeId: 'slides', start: 'make', landing: 'slides-autopilot', campaign: 'spring.launch~2', content: 'ad-1', at });
    expect(signUpEntry(handoff)).toBe('usecase=slides&start=make&campaign=spring.launch~2');
    expect(signUpEntry(siteHandoff)).toBe('usecase=slides&campaign=spring');
    expect(signUpEntry(JSON.stringify({ entrySource: 'site', modeId: 'slides', start: null, campaign: null, at }))).toBe('usecase=slides');
  });

  it('is absent for any other handoff', () => {
    expect(signUpEntry(null)).toBeNull();
    expect(signUpEntry('{nope')).toBeNull();
    expect(signUpEntry(JSON.stringify({ entrySource: 'console', modeId: 'slides', at }))).toBeNull();
    expect(signUpEntry(JSON.stringify({ entrySource: 'site', modeId: '', at }))).toBeNull();
  });

  it('rides as one encoded parameter and leaves the redirect URI alone', () => {
    const url = new URL(withSignUpEntry(registerUrl, 'usecase=slides&start=make'));
    expect(url.searchParams.get('signup_entry')).toBe('usecase=slides&start=make');
    expect(url.searchParams.get('redirect_uri')).toBe('https://c.test/');
    expect(withSignUpEntry(registerUrl, null)).toBe(registerUrl);
  });

  it('is added to the sign-up keycloak-js builds', async () => {
    const store = memoryStore();
    store.setItem('anton.consoleHandoff', JSON.stringify({ entrySource: 'site', modeId: 'slides', start: 'make', campaign: 'spring', at }));
    const register = vi.fn();
    const createRegisterUrl = vi.fn(async () => registerUrl);
    const assign = vi.fn();
    finishSignUpRequest({ authenticated: false, register, createRegisterUrl }, 'https://c.test/', store, memoryStore(), at, assign);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(createRegisterUrl).toHaveBeenCalledWith({ redirectUri: 'https://c.test/' });
    expect(new URL(assign.mock.calls[0][0]).searchParams.get('signup_entry')).toBe('usecase=slides&start=make&campaign=spring');
    expect(register).not.toHaveBeenCalled();
  });

  it('falls back to a plain sign-up when the URL can\'t be built', async () => {
    const store = memoryStore();
    store.setItem('anton.consoleHandoff', siteHandoff);
    const register = vi.fn();
    const assign = vi.fn();
    finishSignUpRequest(
      { authenticated: false, register, createRegisterUrl: vi.fn(async () => { throw new Error('no crypto'); }) },
      'https://c.test/', store, memoryStore(), at, assign,
    );
    await vi.waitFor(() => expect(register).toHaveBeenCalledWith({ redirectUri: 'https://c.test/' }));
    expect(assign).not.toHaveBeenCalled();
  });

  it('sends nothing extra without a website handoff', () => {
    const register = vi.fn();
    const createRegisterUrl = vi.fn(async () => registerUrl);
    finishSignUpRequest({ authenticated: false, register, createRegisterUrl }, 'https://c.test/', memoryStore(), memoryStore(), at);
    expect(createRegisterUrl).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledWith({ redirectUri: 'https://c.test/' });
  });
});

describe('restoreCarriedSignUpHandoff', () => {
  const carried = (when: number) => JSON.stringify({ handoff: siteHandoff, at: when });

  it('gives a new tab the carried handoff, restamped, once', () => {
    const store = memoryStore();
    const carry = memoryStore();
    carry.setItem('anton.signUpHandoff', carried(at));
    restoreCarriedSignUpHandoff(true, store, carry, at + 30 * 60 * 1000);
    expect(JSON.parse(store.getItem('anton.consoleHandoff')!)).toMatchObject({ campaign: 'spring', at: at + 30 * 60 * 1000 });
    expect(carry.getItem('anton.signUpHandoff')).toBeNull();
  });

  it("keeps the tab's own handoff and still ends the carry", () => {
    const store = memoryStore();
    const carry = memoryStore();
    const own = JSON.stringify({ entrySource: 'site', modeId: 'slides', campaign: 'own', at });
    store.setItem('anton.consoleHandoff', own);
    carry.setItem('anton.signUpHandoff', carried(at));
    restoreCarriedSignUpHandoff(true, store, carry, at);
    expect(store.getItem('anton.consoleHandoff')).toBe(own);
    expect(carry.getItem('anton.signUpHandoff')).toBeNull();
  });

  it("replaces the tab's own handoff once it has expired", () => {
    const store = memoryStore();
    const carry = memoryStore();
    const now = at + 11 * 60 * 1000;
    store.setItem('anton.consoleHandoff', JSON.stringify({ entrySource: 'site', modeId: 'slides', campaign: 'own', at }));
    carry.setItem('anton.signUpHandoff', carried(at));
    restoreCarriedSignUpHandoff(true, store, carry, now);
    expect(JSON.parse(store.getItem('anton.consoleHandoff')!)).toMatchObject({ campaign: 'spring', at: now });
    expect(peekConsoleHandoff(store as unknown as Storage, now)).toMatchObject({ entrySource: 'site', campaign: 'spring' });
  });

  it('ignores an expired carry and any load that is not a Keycloak return', () => {
    const store = memoryStore();
    const carry = memoryStore();
    carry.setItem('anton.signUpHandoff', carried(at));
    restoreCarriedSignUpHandoff(false, store, carry, at);
    expect(carry.getItem('anton.signUpHandoff')).not.toBeNull();
    restoreCarriedSignUpHandoff(true, store, carry, at + 61 * 60 * 1000);
    expect(store.getItem('anton.consoleHandoff')).toBeNull();
    expect(carry.getItem('anton.signUpHandoff')).toBeNull();
  });
});
