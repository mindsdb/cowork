import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addDays, addMonths, endOfWeek, isCalendarDay, keyMove, monthWeeks, regionalLocale, shortcutDay, startOfWeek, weekdays, weekStart,
  type MonthCell,
} from './calendarDays';

afterEach(() => vi.unstubAllEnvs());

/* Runs `check` on an engine whose Intl.Locale has no week info. */
function withoutWeekInfo(check: () => void) {
  const prototype = Intl.Locale.prototype;
  const saved = (['getWeekInfo', 'weekInfo'] as const).map(name => [name, Object.getOwnPropertyDescriptor(prototype, name)] as const);
  for (const [name] of saved) Object.defineProperty(prototype, name, { configurable: true, value: undefined });
  try {
    check();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else Reflect.deleteProperty(prototype, name);
    }
  }
}

describe('weekStart', () => {
  const LOCALES = { en: 0, de: 1, es: 1, fr: 1, it: 1, ja: 0, ko: 0, 'pt-BR': 0, 'zh-CN': 1, 'en-GB': 1, 'ar-EG': 6, 'dv-MV': 5 };

  it("takes the locale's first day from Intl, as Date.getDay counts it", () => {
    for (const [locale, day] of Object.entries(LOCALES)) expect([locale, weekStart(locale)]).toEqual([locale, day]);
  });

  it("falls back to the region's convention where Intl.Locale has no week info", () => {
    withoutWeekInfo(() => {
      const english = new Intl.Locale('en') as Intl.Locale & { getWeekInfo?: unknown; weekInfo?: unknown };
      expect([english.getWeekInfo, english.weekInfo]).toEqual([undefined, undefined]);
      for (const [locale, day] of Object.entries(LOCALES)) expect([locale, weekStart(locale)]).toEqual([locale, day]);
    });
  });

  it('starts on Monday for a locale Intl cannot read', () => {
    expect(weekStart('not a locale!')).toBe(1);
  });
});

describe('regionalLocale', () => {
  it("takes the system's region for a UI language with none, when the system speaks that language", () => {
    expect(regionalLocale('en', 'en-GB')).toBe('en-GB');
    expect(weekStart(regionalLocale('en', 'en-GB'))).toBe(1);
    expect(regionalLocale('es', 'es-MX')).toBe('es-MX');
    expect(weekStart(regionalLocale('es', 'es-MX'))).toBe(0);
  });

  it("keeps a UI language's own region, and one the system doesn't speak or names no region for", () => {
    expect(regionalLocale('pt-BR', 'pt-PT')).toBe('pt-BR');
    expect(regionalLocale('de', 'en-US')).toBe('de');
    expect(weekStart(regionalLocale('de', 'en-US'))).toBe(1);
    expect(regionalLocale('en', 'en')).toBe('en');
    expect(regionalLocale('not a locale!', 'en-GB')).toBe('not a locale!');
    expect(regionalLocale('en', 'not a locale!')).toBe('en');
  });
});

describe('the month grid', () => {
  it("lays December 2026 out from Sunday or from Monday, filling the first and last week from the months beside it", () => {
    const days = (week: MonthCell[]) => week.map(cell => cell.day);
    const inMonth = (week: MonthCell[]) => week.map(cell => cell.inMonth);
    const fromSunday = monthWeeks('2026-12-16', 0);
    expect(fromSunday).toHaveLength(5);
    expect(days(fromSunday[0])).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(inMonth(fromSunday[0])).toEqual([false, false, true, true, true, true, true]);
    expect(days(fromSunday[4])).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(inMonth(fromSunday[4])).toEqual([true, true, true, true, true, false, false]);
    const fromMonday = monthWeeks('2026-12-16', 1);
    expect(days(fromMonday[0])).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    expect(days(fromMonday[4])).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    expect(fromMonday.flat().filter(cell => cell.inMonth)).toHaveLength(31);
    expect(fromMonday.flat().map(cell => cell.day)).toEqual(Array.from({ length: 35 }, (_, index) => addDays('2026-11-30', index)));
  });

  it('fits a February that starts on the first day in four weeks, and a 31-day month that starts late in six', () => {
    const february = monthWeeks('2026-02-10', 0);
    expect(february).toHaveLength(4);
    expect(february.flat().every(cell => cell.inMonth)).toBe(true);
    expect(february[0][0].day).toBe('2026-02-01');
    /* 1 August 2026 is a Saturday. */
    const august = monthWeeks('2026-08-20', 0);
    expect(august).toHaveLength(6);
    expect(august[5].map(cell => cell.day)).toEqual(['2026-08-30', '2026-08-31', '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05']);
  });

  it('names the weekday headings from the first day', () => {
    expect(weekdays(0).map(day => day.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(weekdays(1).map(day => day.getDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(weekdays(6).map(day => day.getDay())).toEqual([6, 0, 1, 2, 3, 4, 5]);
  });
});

describe('moving between days', () => {
  it('crosses month and year ends, and keeps a month move inside the shorter month', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
  });

  it('counts whole days across a clock change at midnight', () => {
    /* Chile turns its clocks back from midnight on 5 April 2026, so 4 April
       has 25 hours, and forward at midnight on 6 September, which has no
       00:00. */
    vi.stubEnv('TZ', 'America/Santiago');
    expect(addDays('2026-04-04', 1)).toBe('2026-04-05');
    expect(addDays('2026-09-05', 1)).toBe('2026-09-06');
    expect(addDays('2026-09-07', -1)).toBe('2026-09-06');
    const september = monthWeeks('2026-09-01', 1).flat();
    expect(september.filter(cell => cell.inMonth)).toHaveLength(30);
    expect(new Set(september.map(cell => cell.day)).size).toBe(september.length);
  });

  it("finds the week's first and last day from the locale's first day", () => {
    /* 16 December 2026 is a Wednesday. */
    expect([startOfWeek('2026-12-16', 0), endOfWeek('2026-12-16', 0)]).toEqual(['2026-12-13', '2026-12-19']);
    expect([startOfWeek('2026-12-16', 1), endOfWeek('2026-12-16', 1)]).toEqual(['2026-12-14', '2026-12-20']);
    expect([startOfWeek('2026-12-13', 1), endOfWeek('2026-12-13', 1)]).toEqual(['2026-12-07', '2026-12-13']);
  });

  it('moves a day, a week, to the week ends or a month for each key, and nowhere for any other key', () => {
    const from = '2026-12-16';
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].map(key => keyMove(key, from, 1)))
      .toEqual(['2026-12-15', '2026-12-17', '2026-12-09', '2026-12-23', '2026-12-14', '2026-12-20', '2026-11-16', '2027-01-16']);
    expect(keyMove('Enter', from, 1)).toBeNull();
    expect(keyMove('d', from, 1)).toBeNull();
  });
});

describe('due days', () => {
  it('names Today, Tomorrow and seven days ahead for In a week, on the local clock', () => {
    const now = new Date(2026, 11, 31, 22).getTime();
    expect((['today', 'tomorrow', 'inAWeek'] as const).map(shortcut => shortcutDay(shortcut, now)))
      .toEqual(['2026-12-31', '2027-01-01', '2027-01-07']);
    vi.stubEnv('TZ', 'America/Los_Angeles');
    /* 06:00 UTC on 5 December is still 4 December in Los Angeles. */
    expect(shortcutDay('today', Date.parse('2026-12-05T06:00:00Z'))).toBe('2026-12-04');
  });

  it('takes only a real day written as YYYY-MM-DD', () => {
    expect(['2026-02-28', '2024-02-29'].every(isCalendarDay)).toBe(true);
    expect([null, '', '2026-02-29', '2026-2-28', '2026-13-01', '2026-12-04T00:00'].some(isCalendarDay)).toBe(false);
  });
});
