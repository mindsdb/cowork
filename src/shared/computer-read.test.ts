import { describe, expect, it } from 'vitest';
import { chatRead, LIST } from '../../tests/helpers/chat-read';
import { fitItems, mergeItems, toDivider, READ_TOTAL_CHARS, screenItems, untilMet, untilOf, type ReadItem } from './computer-read';

describe('read: a list as items (computer-api.1 simple mode)', () => {
  it('reads the rows on screen as items in screen order: author, time, text, and date dividers of their own', () => {
    expect(screenItems(chatRead(4), LIST, '2026-12-23')).toEqual([
      { author: 'Dana Example', time: '9:30 AM', text: 'Nice jump in signups' },
      { text: '', divider: 'Today' },
      { author: 'Report Bot', time: '9:00 AM', text: 'Daily stats for Dec 23: signups 155, revenue $5,020' },
      { author: 'Dana Example', time: '9:12 AM', text: 'Best day this month' },
    ]);
  });

  it('a virtualized list read a screen at a time, scrolling up: merged by the rows the screens share, until Yesterday', () => {
    let read: ReadItem[] = [];
    const passes: number[] = [];
    for (const from of [4, 2, 0]) {
      const merged = mergeItems(read, screenItems(chatRead(from), LIST, '2026-12-23'), 'up');
      read = merged.items;
      passes.push(merged.added);
      if (untilMet(read, { divider: 'yesterday' })) break;
    }
    expect(passes).toEqual([4, 2]);
    expect(read.map((i) => i.divider ?? i.text.slice(0, 23))).toEqual(['Yesterday', 'Daily stats for Dec 22:', 'Nice jump in signups', 'Today', 'Daily stats for Dec 23:', 'Best day this month']);
  });

  it('scrolling down merges the same way; a screen that did not move adds nothing', () => {
    const first = screenItems(chatRead(0), LIST, '2026-12-23');
    const next = mergeItems(first, screenItems(chatRead(3), LIST, '2026-12-23'), 'down');
    expect(next.added).toBe(3);
    expect(next.items).toHaveLength(7);
    expect(mergeItems(next.items, screenItems(chatRead(3), LIST, '2026-12-23'), 'down').added).toBe(0);
  });

  it('ends at the divider asked for: up, from it down; down, up to it (the live run read two rows of the day before)', () => {
    const items = mergeItems(screenItems(chatRead(1), LIST, '2026-12-23'), screenItems(chatRead(4), LIST, '2026-12-23'), 'down').items;
    expect(toDivider(items, 'yesterday', 'up').map((i) => i.divider ?? i.text.slice(0, 11))).toEqual(['Yesterday', 'Daily stats', 'Nice jump i', 'Today', 'Daily stats', 'Best day th']);
    expect(toDivider(items, 'Today', 'down').at(-1)).toEqual({ text: '', divider: 'Today' });
    expect(toDivider(items, 'Sunday', 'up')).toEqual(items);
  });

  it('until: a divider by its words, a count of messages; only one of the three shapes', () => {
    const items = screenItems(chatRead(4), LIST, '2026-12-23');
    expect(untilMet(items, { divider: 'TODAY' })).toBe(true);
    expect(untilMet(items, { count: 3 })).toBe(true);
    expect(untilMet(items, { count: 4 })).toBe(false);
    expect(untilMet(items, { edge: true })).toBe(false);
    expect(untilOf({ divider: 'Yesterday' })).toEqual({ divider: 'Yesterday' });
    expect(untilOf({ count: 5000 })).toEqual({ count: 200 });
    expect(untilOf({ edge: true })).toEqual({ edge: true });
    expect(untilOf({ divider: 'Today', count: 2 })).toBeNull();
    expect(untilOf({ edge: 'top' })).toBeNull();
  });

  it('keeps what was read first when it is too much to send, still top to bottom', () => {
    const many: ReadItem[] = Array.from({ length: 100 }, (_, i) => ({ text: `${String(i).padStart(3, '0')} ${'x'.repeat(490)}` }));
    const up = fitItems(many, 'up');
    expect(up.cut).toBe(true);
    expect(up.items.at(-1)!.text.startsWith('099')).toBe(true);
    expect(up.items.reduce((n, i) => n + i.text.length, 0)).toBeLessThanOrEqual(READ_TOTAL_CHARS);
    expect(fitItems(many, 'down').items[0]!.text.startsWith('000')).toBe(true);
    expect(fitItems(many.slice(0, 3), 'here')).toEqual({ items: many.slice(0, 3), cut: false });
  });
});
