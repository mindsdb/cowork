import { describe, expect, it, vi } from 'vitest';
import { createAskBeforeStore } from './computer-ask-before';

describe('the Ask before switches, kept by main', () => {
  it('start at deleting and sending, keep a change, and survive a bad file', () => {
    let saved = '';
    const io = { readFileSync: vi.fn(() => { if (!saved) throw new Error('ENOENT'); return saved; }), writeFileSync: vi.fn((_f, text) => { saved = String(text); }) };
    const store = createAskBeforeStore('/x/computer-ask-before.json', io as never);
    expect(store.get()).toEqual({ delete: true, buy: false, send: true });
    store.set({ delete: true, buy: true, send: false });
    expect(JSON.parse(saved)).toEqual({ delete: true, buy: true, send: false });
    expect(createAskBeforeStore('/x/computer-ask-before.json', io as never).get()).toEqual({ delete: true, buy: true, send: false });
    saved = '{not json';
    expect(createAskBeforeStore('/x/f', io as never).get()).toEqual({ delete: true, buy: false, send: true });
  });
});
