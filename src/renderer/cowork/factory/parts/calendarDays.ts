/*
 * The day arithmetic of the Due calendar (DueCalendar.tsx), on local
 * calendar days written as a due date is ("2026-12-04"). Each step builds
 * its Date from the year, month and day, never by adding milliseconds, so a
 * clock change can't move a day.
 */
import { calendarDate } from '../inbox/inboxLabels';

/* A local day such as "2026-12-04". */
export type CalendarDay = string;

/* The Due calendar's shortcuts that name a day: In a week is seven days
   ahead, as Remind me later's `inAWeek` is (remindTime in remindTimes.ts). */
export type DueShortcut = 'today' | 'tomorrow' | 'inAWeek';
const SHORTCUT_DAYS: Readonly<Record<DueShortcut, number>> = { today: 0, tomorrow: 1, inAWeek: 7 };

/* One cell of the month grid: a day, and whether it belongs to the month
   the grid shows or fills the first or last week from the month beside it. */
export interface MonthCell {
  day: CalendarDay;
  inMonth: boolean;
}

/* Regions whose week starts on a day other than Monday, from CLDR 48's
   weekData, for an engine whose Intl.Locale has no week info. Every other
   region starts on Monday. */
const SUNDAY_REGIONS = new Set(('AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN IS JM JP KE KH KR LA MH MM MO MT MX MZ'
  + ' NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM US VE VI WS YE ZA ZW').split(' '));
const SATURDAY_REGIONS = new Set('AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY'.split(' '));
const FRIDAY_REGIONS = new Set(['MV']);

/* Intl.Locale's week info: `getWeekInfo()` in current engines, the
   `weekInfo` getter in earlier ones. `firstDay` runs 1 (Monday) to 7
   (Sunday). */
type WeekInfoLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };

/* `day` as a local Date at its midnight. */
export function calendarDayDate(day: CalendarDay): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

function dayOf(date: Date): CalendarDay {
  return calendarDate(date.getTime());
}

/* Whether `value` is a real local day written as YYYY-MM-DD. */
export function isCalendarDay(value: unknown): value is CalendarDay {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayOf(calendarDayDate(value)) === value;
}

/* The locale this computer formats dates in, whose region says where the
   user is. */
export function systemLocale(): string {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/* `locale` with the region of `system` when `locale` names none and both
   speak the same language: an English UI on a UK Mac reads as en-GB, and a
   Spanish UI in Mexico as es-MX. A UI language with its own region, or one
   the system doesn't speak, stays as it is. */
export function regionalLocale(locale: string, system: string): string {
  try {
    const ui = new Intl.Locale(locale);
    const os = new Intl.Locale(system);
    if (ui.region || !os.region || os.language !== ui.language) return locale;
    return new Intl.Locale(ui.baseName, { region: os.region }).toString();
  } catch {
    return locale;
  }
}

/* The day of the week `locale` starts its weeks on, as Date.getDay counts
   it: 0 for Sunday to 6 for Saturday. */
export function weekStart(locale: string): number {
  let intl: WeekInfoLocale;
  try {
    intl = new Intl.Locale(locale);
  } catch {
    return 1;
  }
  const first = (intl.getWeekInfo?.() ?? intl.weekInfo)?.firstDay;
  if (typeof first === 'number' && Number.isInteger(first) && first >= 1 && first <= 7) return first % 7;
  const region = intl.maximize().region ?? '';
  if (SUNDAY_REGIONS.has(region)) return 0;
  if (SATURDAY_REGIONS.has(region)) return 6;
  return FRIDAY_REGIONS.has(region) ? 5 : 1;
}

export function addDays(day: CalendarDay, count: number): CalendarDay {
  const date = calendarDayDate(day);
  return dayOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() + count));
}

/* The same day `count` months away, or that month's last day when it is
   shorter: a month after January 31 is February's last day. */
export function addMonths(day: CalendarDay, count: number): CalendarDay {
  const date = calendarDayDate(day);
  const last = new Date(date.getFullYear(), date.getMonth() + count + 1, 0).getDate();
  return dayOf(new Date(date.getFullYear(), date.getMonth() + count, Math.min(date.getDate(), last)));
}

/* The first and last day of `day`'s week, for a week that starts on
   `firstDay` (weekStart). */
export function startOfWeek(day: CalendarDay, firstDay: number): CalendarDay {
  return addDays(day, -((calendarDayDate(day).getDay() - firstDay + 7) % 7));
}

export function endOfWeek(day: CalendarDay, firstDay: number): CalendarDay {
  return addDays(startOfWeek(day, firstDay), 6);
}

/* The weeks of `day`'s month, each seven days from `firstDay`. The first and
   last week take their other days from the months beside it. */
export function monthWeeks(day: CalendarDay, firstDay: number): MonthCell[][] {
  const date = calendarDayDate(day);
  const year = date.getFullYear();
  const month = date.getMonth();
  const lead = (new Date(year, month, 1).getDay() - firstDay + 7) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) => Array.from({ length: 7 }, (_, index) => {
    const cell = new Date(year, month, 1 - lead + week * 7 + index);
    return { day: dayOf(cell), inMonth: cell.getMonth() === month };
  }));
}

/* The seven days of one week from `firstDay`, for the weekday headings. */
export function weekdays(firstDay: number): Date[] {
  /* 4 January 2026 is a Sunday. */
  return Array.from({ length: 7 }, (_, index) => new Date(2026, 0, 4 + ((firstDay + index) % 7)));
}

/* The day a shortcut names, counted from today on the user's clock. */
export function shortcutDay(shortcut: DueShortcut, now: number): CalendarDay {
  return addDays(calendarDate(now), SHORTCUT_DAYS[shortcut]);
}

/* Where a key on the days moves from `day`: a day or a week with the
   arrows, the week's first or last day with Home or End, and a month with
   PageUp or PageDown. Null for any other key. */
export function keyMove(key: string, day: CalendarDay, firstDay: number): CalendarDay | null {
  switch (key) {
    case 'ArrowLeft': return addDays(day, -1);
    case 'ArrowRight': return addDays(day, 1);
    case 'ArrowUp': return addDays(day, -7);
    case 'ArrowDown': return addDays(day, 7);
    case 'Home': return startOfWeek(day, firstDay);
    case 'End': return endOfWeek(day, firstDay);
    case 'PageUp': return addMonths(day, -1);
    case 'PageDown': return addMonths(day, 1);
    default: return null;
  }
}
