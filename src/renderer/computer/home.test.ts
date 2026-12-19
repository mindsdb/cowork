import { describe, expect, it } from 'vitest';
import { clampHome, defaultHome, homeKey, isDrag, placement, readHome, writeHome } from './home';

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
}

describe('the orb\'s home', () => {
  it('sits in the bottom-right corner, 5 px in', () => {
    expect(defaultHome(1512, 900)).toEqual({ x: 1512 - 5 - 26, y: 900 - 5 - 26 });
  });

  it('is kept on the visible area', () => {
    expect(clampHome({ x: -100, y: 5000 }, 1000, 800)).toEqual({ x: 31, y: 769 });
  });

  it('tells a click from a drag at 4 px', () => {
    expect(isDrag(2, 3)).toBe(false);
    expect(isDrag(3, 3)).toBe(true);
  });

  it('remembers a dragged home per display size, and survives broken storage', () => {
    const storage = memoryStorage();
    writeHome(storage, 1000, 800, { x: 200.4, y: 100.6 });
    expect(readHome(storage, 1000, 800)).toEqual({ x: 200, y: 101 });
    expect(readHome(storage, 1920, 1080)).toEqual(defaultHome(1920, 1080));
    storage.setItem(homeKey(1000, 800), '{nope');
    expect(readHome(storage, 1000, 800)).toEqual(defaultHome(1000, 800));
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readHome(throwing, 1000, 800)).toEqual(defaultHome(1000, 800));
    expect(() => writeHome(throwing, 1000, 800, { x: 1, y: 1 })).not.toThrow();
  });

  it('opens the pill and cards toward the side with room', () => {
    expect(placement({ x: 950, y: 750 }, 1000, 800)).toEqual({ orbLeft: false, cardsBelow: false, style: { right: 24, bottom: 24 } });
    expect(placement({ x: 40, y: 40 }, 1000, 800)).toEqual({ orbLeft: true, cardsBelow: true, style: { left: 14, top: 14 } });
  });
});
