import { describe, expect, it, vi } from 'vitest';
import { createAskBeforeStore, createSwitchStore, savedAskBefore } from './computer-ask-before';

describe('the Ask before switches, kept by main', () => {
  it('start at deleting and sending, keep a change, and survive a bad file', () => {
    let saved = '';
    const io = { readFileSync: vi.fn(() => { if (!saved) throw new Error('ENOENT'); return saved; }), writeFileSync: vi.fn((_f, text) => { saved = String(text); }) };
    const store = createAskBeforeStore('/x/computer-ask-before.json', io as never);
    expect(store.get()).toEqual({ delete: true, buy: false, send: true });
    store.set({ delete: true, buy: true, send: false });
    expect(JSON.parse(saved)).toEqual({ delete: true, buy: true, send: false, v: 2 });
    expect(createAskBeforeStore('/x/computer-ask-before.json', io as never).get()).toEqual({ delete: true, buy: true, send: false });
    saved = '{not json';
    expect(createAskBeforeStore('/x/f', io as never).get()).toEqual({ delete: true, buy: false, send: true });
  });
  it('a file from before sending asked by default (no version) reads its send switch as today\'s default; the rest kept', () => {
    // The review of #2127: an older file's send:false was only the old default, and kept the new send guards off.
    let saved = JSON.stringify({ delete: false, buy: true, send: false });
    const io = { readFileSync: vi.fn(() => saved), writeFileSync: vi.fn((_f, text) => { saved = String(text); }) };
    expect(createAskBeforeStore('/x/f', io as never).get()).toEqual({ delete: false, buy: true, send: true });
    expect(savedAskBefore({ delete: true, buy: false, send: false, v: 2 })).toEqual({ delete: true, buy: false, send: false });
    expect(savedAskBefore(null)).toEqual({ delete: true, buy: false, send: true });
    expect(savedAskBefore('junk')).toEqual({ delete: true, buy: false, send: true });
  });
  it('a switch (the orb, asking before Anton uses the screen) is off until turned on, and kept; one turned on stays on', () => {
    let saved = '';
    const io = { readFileSync: vi.fn(() => { if (!saved) throw new Error('ENOENT'); return saved; }), writeFileSync: vi.fn((_f, text) => { saved = String(text); }) };
    expect(createSwitchStore('/x/o', io as never).get()).toBe(false);
    createSwitchStore('/x/o', io as never).set(true);
    expect(createSwitchStore('/x/o', io as never).get()).toBe(true);
    expect(saved).toBe('{"on":true}');
    createSwitchStore('/x/o', io as never).set(false);
    expect(createSwitchStore('/x/o', io as never).get()).toBe(false);
    expect(saved).toBe('{"on":false}');
    // Anything else in the file (a bad one) is off.
    saved = '{not json';
    expect(createSwitchStore('/x/o', io as never).get()).toBe(false);
  });
});
