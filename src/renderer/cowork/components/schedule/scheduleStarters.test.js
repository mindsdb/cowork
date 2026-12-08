// Schedule ideas for the empty Scheduled Tasks page (ENG-4937).
import { describe, it, expect } from 'vitest';

import { SCHEDULE_STARTERS, scheduleStarters, starterDraft } from './scheduleStarters';
import { startingForm } from './ScheduleTaskModal';

const t = (key) => `«${key}»`;

describe('scheduleStarters', () => {
  it('offers every idea on desktop, and leaves the local-files one out on web', () => {
    expect(scheduleStarters().map((s) => s.id)).toEqual(SCHEDULE_STARTERS.map((s) => s.id));
    expect(scheduleStarters({ isWeb: true }).map((s) => s.id)).not.toContain('fileOrganization');
    expect(scheduleStarters({ isWeb: true })).toHaveLength(SCHEDULE_STARTERS.length - 1);
  });

  it('turns an idea into what New schedule starts from', () => {
    const weekly = SCHEDULE_STARTERS.find((s) => s.id === 'competitiveIntel');
    expect(starterDraft(weekly, t)).toEqual({
      title: '«scheduleStarters.competitiveIntel.title»',
      prompt: '«scheduleStarters.competitiveIntel.prompt»',
      cadence: 'weekly', time: '09:00', days: [1], weekday: 1,
    });
    const daily = SCHEDULE_STARTERS.find((s) => s.id === 'morningBriefing');
    expect(starterDraft(daily, t)).not.toHaveProperty('days');
  });
});

describe('startingForm', () => {
  const blank = { title: '', prompt: '', cadence: 'daily', time: '10:00', days: [3], weekday: 3, timezone: 'UTC' };

  it('keeps the blank form without anything to start from', () => {
    expect(startingForm(blank, null)).toBe(blank);
  });

  it('takes a chat\'s prompt alone, as before', () => {
    expect(startingForm(blank, { prompt: 'Do it', projectPath: '/p' })).toEqual({ ...blank, prompt: 'Do it' });
  });

  it('takes a whole idea, leaving the rest of the form as it was', () => {
    expect(startingForm(blank, { title: 'T', prompt: 'P', cadence: 'weekly', time: '09:00', days: [1], weekday: 1 }))
      .toEqual({ ...blank, title: 'T', prompt: 'P', cadence: 'weekly', time: '09:00', days: [1], weekday: 1 });
  });
});
