import { describe, expect, it } from 'vitest';
import { calendarDate, closedLabel, dueDayLabel, stateLabel, type Translate } from './inboxLabels';
import { agent, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxWorkItem } from './inboxModel';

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

describe('closedLabel', () => {
  const named: Translate = (key, vars) => key === 'lifecycle.closedRunning' ? `Done · ${vars?.count} still running` : key;
  const entry = (fields: Partial<InboxWorkItem>) => buildEntries(snapshot({ work_items: [workItem(9, fields)] }))[0];

  it('names a to-do that Mark done ended, in its label and in its state', () => {
    const done = entry({ item_type: 'todo', state: 'done', closed_reason: 'done' });
    expect(closedLabel(named, done)).toBe('state.markedDone');
    expect(stateLabel(named, done, Date.now(), 'en')).toBe('state.markedDone');
  });

  it('says nothing of a done work item, a dropped to-do or a Draft to-do', () => {
    for (const fields of [
      { state: 'done', closed_reason: 'done' },
      { item_type: 'todo', state: 'dropped', closed_reason: 'dropped' },
      { item_type: 'todo', state: 'draft' },
    ] as const) expect(closedLabel(named, entry(fields))).toBeNull();
    expect(stateLabel(named, entry({ state: 'done', closed_reason: 'done' }), Date.now(), 'en')).toBe('state.done');
  });

  it("puts a closed work item's running agents first", () => {
    const state = snapshot({
      work_items: [workItem(9, { state: 'done', closed_reason: 'done', session_ids: ['build-9'] })],
      sessions: [agent('build-9', workItemUuid(9))],
    });
    expect(closedLabel(named, buildEntries(state)[0])).toBe('Done · 1 still running');
  });
});
