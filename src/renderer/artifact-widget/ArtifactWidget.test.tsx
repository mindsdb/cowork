import { describe, expect, it } from 'vitest';
import { cardFromSearch } from './ArtifactWidget';

describe('cardFromSearch', () => {
  it('reads the card main put in the query, and nothing else', () => {
    const q = `?card=${encodeURIComponent(JSON.stringify({ title: 'Launch summary', artifact: { path: '/w/summary.html', mtime: 3, evil: 1 } }))}`;
    expect(cardFromSearch(q)).toEqual({ title: 'Launch summary', artifact: { path: '/w/summary.html', mtime: 3 } });
    expect(cardFromSearch('?card=not-json')).toBeNull();
    expect(cardFromSearch(`?card=${encodeURIComponent(JSON.stringify({ title: 'x', artifact: {} }))}`)).toBeNull();
    expect(cardFromSearch('')).toBeNull();
  });
});
