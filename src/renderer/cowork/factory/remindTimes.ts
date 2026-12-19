export type RemindPreset = 'laterToday' | 'tomorrow' | 'monday' | 'inAWeek';

export const libraryRemindTimes: readonly RemindPreset[] = ['laterToday', 'tomorrow', 'monday', 'inAWeek'];

/* Calendar arithmetic keeps 09:00 local fixed across month boundaries and clock changes. */
export function remindTime(preset: RemindPreset, now: Date): Date | null {
  const days = {
    laterToday: 0,
    tomorrow: 1,
    monday: (8 - now.getDay()) % 7 || (now.getHours() < 9 ? 0 : 7),
    inAWeek: 7,
  };
  const until = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days[preset], preset === 'laterToday' ? 18 : 9);
  return until > now ? until : null;
}

export function remindTimeHint(preset: RemindPreset, until: Date, locale: string): string {
  const options: Intl.DateTimeFormatOptions = { hour: 'numeric' };
  if (preset === 'tomorrow' || preset === 'inAWeek') options.weekday = 'short';
  if (preset === 'monday' || preset === 'inAWeek') {
    options.month = 'short';
    options.day = 'numeric';
  }
  return new Intl.DateTimeFormat(locale, options).format(until);
}

export function customRemindTime(date: string, time: string, now: number): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const until = new Date(`${date}T${time}`);
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  /* Date normalizes nonexistent local times (such as 02:30 on a spring-forward day).
     Only submit the wall-clock date and time the user actually entered. */
  if (until.getFullYear() !== year || until.getMonth() + 1 !== month || until.getDate() !== day
    || until.getHours() !== hour || until.getMinutes() !== minute) return null;
  if (until.getTime() > now) return until;
  /* When the clock moves back, Date picks the first occurrence of a repeated
     time. Offer its second occurrence if that is the one still ahead. */
  const tomorrow = new Date(until);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const offsetChange = tomorrow.getTimezoneOffset() - until.getTimezoneOffset();
  if (offsetChange <= 0) return null;
  const repeated = new Date(until.getTime() + offsetChange * 60_000);
  return repeated.getHours() === hour && repeated.getMinutes() === minute && repeated.getDate() === day
    && repeated.getTime() > now ? repeated : null;
}
