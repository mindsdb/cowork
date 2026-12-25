import { describe, expect, it } from 'vitest';
import { cardFromSearch, settleFit } from './ArtifactWidget';

describe('cardFromSearch', () => {
  it('reads the card main put in the query, and nothing else', () => {
    const q = `?card=${encodeURIComponent(JSON.stringify({ title: 'Launch summary', artifact: { path: '/w/summary.html', mtime: 3, evil: 1 } }))}`;
    expect(cardFromSearch(q)).toEqual({ title: 'Launch summary', artifact: { path: '/w/summary.html', mtime: 3 } });
    expect(cardFromSearch('?card=not-json')).toBeNull();
    expect(cardFromSearch(`?card=${encodeURIComponent(JSON.stringify({ title: 'x', artifact: {} }))}`)).toBeNull();
    expect(cardFromSearch('')).toBeNull();
  });
});

describe('the window fitting its page', () => {
  it('a height that flips back and forth settles on the larger, once, and stops asking', () => {
    const asked: { height: number; at: number }[] = [];
    expect(settleFit(asked, 610, 0)).toBe(610);
    expect(settleFit(asked, 640, 16)).toBe(640);
    expect(settleFit(asked, 610, 32)).toBeNull();
    expect(settleFit(asked, 640, 48)).toBeNull();
    expect(settleFit(asked, 610, 64)).toBeNull();
  });
  it('a page that grows is fitted each time; a change a while later is fitted again', () => {
    const asked: { height: number; at: number }[] = [];
    expect([300, 400, 500].map((h, i) => settleFit(asked, h, i * 100))).toEqual([300, 400, 500]);
    expect(settleFit(asked, 300, 5000)).toBe(300);
  });
});
