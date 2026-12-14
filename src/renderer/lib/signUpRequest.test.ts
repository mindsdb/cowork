import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  captureSignUpRequest,
  finishSignUpRequest,
  restoreCarriedSignUpHandoff,
  signUpRequested,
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
