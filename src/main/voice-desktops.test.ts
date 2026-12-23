import { describe, expect, it } from 'vitest';
import { createDesktopRegistry } from './voice-desktops';

describe('the registry of desktops Cowork made', () => {
  it('records, keeps on disk, owns only its own, and forgets ones that are gone', () => {
    let file = '';
    const reg = createDesktopRegistry({ now: () => 5, read: () => file, write: (t) => { file = t; } });
    reg.add(6871, 'q3');
    expect(reg.owns(6871)).toBe(true);
    expect(reg.owns(12)).toBe(false);
    expect(reg.forGroup('q3')).toEqual({ space: 6871, at: 5, group: 'q3' });
    const again = createDesktopRegistry({ now: () => 9, read: () => file, write: (t) => { file = t; } });
    expect([...again.ids()]).toEqual([6871]);
    again.keepOnly(new Set([12]));
    expect(again.list()).toEqual([]);
    expect(JSON.parse(file)).toEqual({ made: [] });
  });
  it('reads a broken or foreign file as empty', () => {
    expect(createDesktopRegistry({ now: () => 1, read: () => 'nope', write: () => {} }).list()).toEqual([]);
    expect(createDesktopRegistry({ now: () => 1, read: () => JSON.stringify({ made: [{ space: -1 }, { space: 'x' }, { space: 7, at: 2 }] }), write: () => {} }).list()).toEqual([{ space: 7, at: 2 }]);
  });
});
