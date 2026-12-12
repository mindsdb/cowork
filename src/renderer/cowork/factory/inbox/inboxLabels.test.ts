import { describe, expect, it } from 'vitest';
import { calendarDate, dueDayLabel, type Translate } from './inboxLabels';

/* Friday 4 December 2026, at noon local time. */
const NOW = new Date(2026, 11, 4, 12).getTime();
const words: Record<string, string> = { 'row.dueToday': 'today' };
const t: Translate = key => words[key] ?? key;

describe('dueDayLabel', () => {
  it.each([
    ['2026-12-04', 'today'],
    ['2026-12-05', 'Sat'],
    ['2026-12-10', 'Thu'],
    ['2026-12-11', 'Dec 11'],
    ['2026-12-03', 'Dec 3'],
    ['2027-01-02', 'Jan 2'],
  ])('reads %s as %s', (due, label) => {
    expect(dueDayLabel(t, due, NOW, 'en')).toBe(label);
  });

  it('counts calendar days, so a time late or early in the day reads the same', () => {
    expect(dueDayLabel(t, '2026-12-05', new Date(2026, 11, 4, 23, 59).getTime(), 'en')).toBe('Sat');
    expect(dueDayLabel(t, '2026-12-04', new Date(2026, 11, 4, 0, 1).getTime(), 'en')).toBe('today');
  });

  it('writes the weekday and the month in the given language', () => {
    // ICU versions differ on the abbreviation's period, so match either.
    expect(dueDayLabel(t, '2026-12-05', NOW, 'de')).toMatch(/^Sa\.?$/);
    expect(dueDayLabel(t, '2026-12-18', NOW, 'de')).toMatch(/^18\. Dez\.?$/);
  });
});

describe('calendarDate', () => {
  it('writes the local date as a due date is written', () => {
    expect(calendarDate(NOW)).toBe('2026-12-04');
  });
});
