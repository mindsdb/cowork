import { afterEach, expect, it, vi } from 'vitest';
import { customRemindTime, libraryRemindTimes, remindTime } from './remindTimes';

afterEach(() => vi.unstubAllEnvs());

it('offers local calendar times across month boundaries and the 18:00 cutoff', () => {
  const saturday = new Date(2026, 10, 28, 17, 59, 59);
  expect(libraryRemindTimes.map(preset => remindTime(preset, saturday))).toEqual([
    new Date(2026, 10, 28, 18), new Date(2026, 10, 29, 9), new Date(2026, 10, 30, 9), new Date(2026, 11, 5, 9),
  ]);
  expect(remindTime('laterToday', new Date(2026, 10, 28, 18))).toBeNull();
  expect(remindTime('monday', new Date(2026, 10, 30, 8, 59, 59))).toEqual(new Date(2026, 11, 7, 9));
  expect(remindTime('monday', new Date(2026, 10, 30, 9))).toEqual(new Date(2026, 11, 7, 9));
});

it('names next Monday on a Monday, whatever the hour, so only Later today names today', () => {
  const mondayMorning = new Date(2026, 11, 21, 8);
  expect(libraryRemindTimes.map(preset => remindTime(preset, mondayMorning))).toEqual([
    new Date(2026, 11, 21, 18), new Date(2026, 11, 22, 9), new Date(2026, 11, 28, 9), new Date(2026, 11, 28, 9),
  ]);
});

it('keeps both the Tomorrow and Monday rows on a Sunday, each naming Monday 9 AM', () => {
  const sunday = new Date(2026, 11, 20, 10);
  expect(remindTime('tomorrow', sunday)).toEqual(new Date(2026, 11, 21, 9));
  expect(remindTime('monday', sunday)).toEqual(new Date(2026, 11, 21, 9));
});

it('preserves 09:00 local when daylight saving starts or ends in the selected week', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  expect(remindTime('tomorrow', new Date('2026-03-07T12:00:00-08:00'))?.toISOString()).toBe('2026-03-08T16:00:00.000Z');
  expect(remindTime('inAWeek', new Date('2026-10-31T12:00:00-07:00'))?.toISOString()).toBe('2026-11-07T17:00:00.000Z');
});

it('rejects a nonexistent local time and uses the next occurrence of a repeated time', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  expect(customRemindTime('2026-03-08', '02:30', Date.parse('2026-03-01'))).toBeNull();
  expect(customRemindTime('2026-11-01', '01:30', Date.parse('2026-11-01T00:00:00-07:00'))?.toISOString())
    .toBe('2026-11-01T08:30:00.000Z');
  expect(customRemindTime('2026-11-01', '01:30', Date.parse('2026-11-01T01:45:00-07:00'))?.toISOString())
    .toBe('2026-11-01T09:30:00.000Z');
  expect(customRemindTime('2026-11-01', '01:30', Date.parse('2026-11-01T01:45:00-08:00'))).toBeNull();
});

it('rejects missing, invalid or elapsed custom times', () => {
  const now = new Date(2026, 11, 6, 13).getTime();
  for (const [date, time] of [['', '09:00'], ['2026-12-07', ''], ['2026-02-30', '09:00'], ['2026-12-06', '13:00']]) {
    expect(customRemindTime(date, time, now)).toBeNull();
  }
  expect(customRemindTime('2026-12-06', '13:02', now)).toEqual(new Date(2026, 11, 6, 13, 2));
});
