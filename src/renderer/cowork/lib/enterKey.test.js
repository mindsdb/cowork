import { describe, expect, it } from 'vitest';
import { plainEnterSends, typesOnTouchKeyboard } from './enterKey';

const win = (coarse) => ({ matchMedia: (query) => ({ matches: coarse && query === '(pointer: coarse)' }) });

describe('what a plain Enter does (ENG-5266)', () => {
  it('makes a new line on a touch keyboard', () => {
    expect(typesOnTouchKeyboard(win(true))).toBe(true);
    expect(plainEnterSends(win(true))).toBe(false);
  });

  it('sends with a mouse or trackpad, whatever the window width', () => {
    expect(plainEnterSends(win(false))).toBe(true);
  });

  it('sends where media queries are missing or throw', () => {
    expect(plainEnterSends({})).toBe(true);
    expect(plainEnterSends({ matchMedia: () => { throw new Error('no'); } })).toBe(true);
  });
});
