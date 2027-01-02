import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, homeDir: '/Users/me' } };
});

import { changeLocale, sharedTranslator } from '../../../lib/i18n';
import {
  answerTimeLabel, calendarDate, closedLabel, dateTitle, dayHeading, dayLabel, dayTitle, dueDayLabel, newLineText, progressLabel, remindedWhen, stateLabel, stepLabel, type Translate,
} from './inboxLabels';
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

/* Tuesday 15 December 2026, at 9:30 PM local time. */
const TUESDAY_EVENING = new Date(2026, 11, 15, 21, 30).getTime();

/* An ISO time from a local date and time, so the tests hold in any timezone. */
function localTime(year: number, month: number, day: number, hour = 12, minute = 0): string {
  return new Date(year, month, day, hour, minute).toISOString();
}

describe('answerTimeLabel', () => {
  it('reads the clock alone today, the weekday alone within the week, then the date, each short enough for 64px', () => {
    expect(answerTimeLabel(localTime(2026, 11, 15, 10, 52), TUESDAY_EVENING, 'en')).toMatch(/^10:52\sAM$/);
    expect(answerTimeLabel(localTime(2026, 11, 14, 9, 2), TUESDAY_EVENING, 'en')).toBe('Mon');
    expect(answerTimeLabel(localTime(2026, 11, 9, 9, 2), TUESDAY_EVENING, 'en')).toBe('Wed');
    expect(answerTimeLabel(localTime(2026, 11, 8, 9, 2), TUESDAY_EVENING, 'en')).toBe('Dec 8');
    // Newer ICU data writes the two-digit year as ’25, Node 22's as 25.
    expect(answerTimeLabel(localTime(2025, 10, 30, 9, 2), TUESDAY_EVENING, 'en')).toMatch(/^Nov 30, ’?25$/);
  });
});

describe('dayLabel', () => {
  it('reads a time on the same calendar day as "today" and its clock time, morning or evening', () => {
    expect(dayLabel(localTime(2026, 11, 15, 0, 1), TUESDAY_EVENING, 'en')).toMatch(/^today, 12:01\sAM$/);
    expect(dayLabel(localTime(2026, 11, 15, 9, 2), TUESDAY_EVENING, 'en')).toMatch(/^today, 9:02\sAM$/);
    expect(dayLabel(localTime(2026, 11, 15, 21, 2), TUESDAY_EVENING, 'en')).toMatch(/^today, 9:02\sPM$/);
    // A later time the same day, as a skewed clock writes, is still today.
    expect(dayLabel(localTime(2026, 11, 15, 21, 45), TUESDAY_EVENING, 'en')).toMatch(/^today, 9:45\sPM$/);
  });

  it.each([
    [1, 'Mon, Dec 14'],
    [2, 'Sun, Dec 13'],
    [3, 'Sat, Dec 12'],
    [4, 'Fri, Dec 11'],
    [5, 'Thu, Dec 10'],
    [6, 'Wed, Dec 9'],
  ] as const)('reads %i calendar days back as the weekday and the date, %s', (daysBack, label) => {
    expect(dayLabel(localTime(2026, 11, 15 - daysBack, 21, 2), TUESDAY_EVENING, 'en')).toBe(label);
  });

  it('counts calendar days on the clock, not 24-hour spans', () => {
    // Six days back at an earlier hour is more than six 24-hour spans ago, and keeps its weekday.
    expect(dayLabel(localTime(2026, 11, 9, 9, 2), TUESDAY_EVENING, 'en')).toBe('Wed, Dec 9');
    // A minute before midnight is yesterday, seen two minutes later.
    expect(dayLabel(localTime(2026, 11, 14, 23, 59), new Date(2026, 11, 15, 0, 1).getTime(), 'en')).toBe('Mon, Dec 14');
    // Seven days back at a later hour is under seven 24-hour spans ago, and reads the date alone.
    expect(dayLabel(localTime(2026, 11, 8, 23, 59), TUESDAY_EVENING, 'en')).toBe('Dec 8');
  });

  it('counts calendar days across a clock change, where one day is 23 hours long', () => {
    // New York moves its clocks forward on Sunday 8 March 2026, so Saturday
    // evening to Monday morning is under two 24-hour spans.
    const zone = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const mondayMorning = new Date(2026, 2, 9, 0, 30).getTime();
      expect(dayLabel(localTime(2026, 2, 7, 23, 45), mondayMorning, 'en')).toBe('Sat, Mar 7');
      expect(dayLabel(localTime(2026, 2, 8, 0, 15), mondayMorning, 'en')).toBe('Sun, Mar 8');
      expect(dayLabel(localTime(2026, 2, 3, 0, 15), mondayMorning, 'en')).toBe('Tue, Mar 3');
      expect(dayLabel(localTime(2026, 2, 2, 23, 45), mondayMorning, 'en')).toBe('Mar 2');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('reads seven days back and older days of this year as the month and day', () => {
    expect(dayLabel(localTime(2026, 11, 8, 21, 2), TUESDAY_EVENING, 'en')).toBe('Dec 8');
    expect(dayLabel(localTime(2026, 11, 5), TUESDAY_EVENING, 'en')).toBe('Dec 5');
    expect(dayLabel(localTime(2026, 0, 2), TUESDAY_EVENING, 'en')).toBe('Jan 2');
  });

  it('adds the year to a day of another year, in the weekday form across New Year too', () => {
    expect(dayLabel(localTime(2025, 11, 5), TUESDAY_EVENING, 'en')).toBe('Dec 5, 2025');
    expect(dayLabel(localTime(2026, 11, 30, 21, 2), new Date(2027, 0, 2, 10).getTime(), 'en')).toBe('Wed, Dec 30, 2026');
  });

  it('reads a time on a later day than now, as a skewed clock writes, as its date and never a weekday', () => {
    expect(dayLabel(localTime(2026, 11, 16, 0, 10), TUESDAY_EVENING, 'en')).toBe('Dec 16');
    expect(dayLabel(localTime(2026, 11, 18), TUESDAY_EVENING, 'en')).toBe('Dec 18');
    expect(dayLabel(localTime(2027, 0, 3), TUESDAY_EVENING, 'en')).toBe('Jan 3, 2027');
  });

  it('writes the weekday, the month and the year in the given language', () => {
    // ICU versions differ on the abbreviation's period, so match either.
    expect(dayLabel(localTime(2026, 11, 12, 21, 2), TUESDAY_EVENING, 'de')).toMatch(/^Sa\.?, 12\. Dez\.?$/);
    expect(dayLabel(localTime(2026, 11, 5), TUESDAY_EVENING, 'de')).toMatch(/^5\. Dez\.?$/);
    expect(dayLabel(localTime(2025, 11, 5), TUESDAY_EVENING, 'de')).toMatch(/^5\. Dez\.? 2025$/);
  });

  it('words today in the given language, whatever language the app is in', async () => {
    const evening = localTime(2026, 11, 15, 21, 2);
    await changeLocale('de');
    try {
      expect(dayLabel(evening, TUESDAY_EVENING, 'en')).toMatch(/^today, 9:02\sPM$/);
    } finally {
      await changeLocale('en');
    }
    // The switch to German left its catalog loaded.
    expect(dayLabel(evening, TUESDAY_EVENING, 'de')).toBe('heute, 21:02');
  });
});

/* WI-Linear-a-Activity: an Activity day's heading names its weekday however
   far back it is, where dayLabel drops it past six days. */
describe('dayHeading', () => {
  it('names the weekday one, six, seven and more days back', () => {
    expect(dayHeading(localTime(2026, 11, 14, 21, 2), TUESDAY_EVENING, 'en')).toBe('Mon, Dec 14');
    expect(dayHeading(localTime(2026, 11, 9, 9, 2), TUESDAY_EVENING, 'en')).toBe('Wed, Dec 9');
    expect(dayHeading(localTime(2026, 11, 8, 23, 59), TUESDAY_EVENING, 'en')).toBe('Tue, Dec 8');
    expect(dayHeading(localTime(2026, 10, 30), TUESDAY_EVENING, 'en')).toBe('Mon, Nov 30');
    /* dayLabel, which other dates share, still drops it there. */
    expect(dayLabel(localTime(2026, 11, 8, 23, 59), TUESDAY_EVENING, 'en')).toBe('Dec 8');
  });

  it('adds the year in another year than now, and writes the words in the given language', () => {
    expect(dayHeading(localTime(2025, 11, 5), TUESDAY_EVENING, 'en')).toBe('Fri, Dec 5, 2025');
    expect(dayHeading(localTime(2026, 11, 30, 21, 2), new Date(2027, 0, 2, 10).getTime(), 'en')).toBe('Wed, Dec 30, 2026');
    // ICU versions differ on the abbreviation's period, so match either.
    expect(dayHeading(localTime(2026, 11, 5), TUESDAY_EVENING, 'de')).toMatch(/^Sa\.?, 5\. Dez\.?$/);
  });
});

describe('dateTitle and dayTitle', () => {
  const evening = localTime(2026, 11, 12, 21, 2);

  it('writes the full date and time for a hover, in the given language', () => {
    // ICU versions differ on the word that joins the date and the time, so match a comma too.
    expect(dateTitle(evening, 'en')).toMatch(/^Saturday, December 12, 2026(?:,| at) 9:02\sPM$/);
    expect(dateTitle(evening, 'de')).toMatch(/^Samstag, 12\. Dezember 2026(?:,| um) 21:02$/);
  });

  it("writes a day heading's full date with no time, in the given language", () => {
    expect(dayTitle(evening, 'en')).toBe('Saturday, December 12, 2026');
    expect(dayTitle(evening, 'de')).toBe('Samstag, 12. Dezember 2026');
  });

  it('reads a time that does not parse as Invalid Date rather than throwing', () => {
    expect(dateTitle('not a time', 'en')).toBe('Invalid Date');
    expect(dayTitle('not a time', 'en')).toBe('Invalid Date');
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

describe('newLineText', () => {
  const inbox = sharedTranslator('factoryInbox');

  it.each([
    [{ code: 'ask.permission.command', params: { agent: 'build', target: 'npm test' } }, 'Build asks to run npm test'],
    [{ code: 'ask.permission.command', params: { agent: 'build' } }, 'Build asks for permission'],
    [{ code: 'ask.next_agent', params: { agent: 'build', other_agent: 'review' } }, 'Build is done. Review is next.'],
    [{ code: 'ask.next_agent_final', params: { agent: 'review' } }, 'Review is done'],
    [{ code: 'ask.next_agent_ended', params: { agent: 'build' } }, 'Build ended without a hand-off'],
    [{ code: 'ask.next_agent_ended', params: {} }, 'An agent ended without a hand-off'],
    [{ code: 'ask.next_agent_sent_back', params: { agent: 'start_work' } }, 'Plan is revising'],
    [{ code: 'ask.next_agent_sent_back', params: {} }, 'An agent is revising'],
    [{ code: 'trust_pending', params: { agent: 'build' } }, 'Answer the trust prompt in Build’s terminal'],
    [{ code: 'trust_pending', params: {} }, 'Answer the trust prompt in its terminal'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'mindsdb/anton' } }, 'Build needs you to trust mindsdb/anton'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'mindsdb/anton', count: 2 } }, 'Build needs you to trust mindsdb/anton and 2 more folders'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'mindsdb/anton', count: 1 } }, 'Build needs you to trust mindsdb/anton and 1 more folder'],
    [{ code: 'trust_pending', params: { target: 'mindsdb/anton' } }, 'An agent needs you to trust mindsdb/anton'],
    /* A folder the Project's question can't answer reads as its path, and
       one inside a repository names it, as the agent's row does. */
    [{ code: 'trust_pending', params: { agent: 'build', target: 'notes', folder: '/Users/me/notes' } }, 'Build needs you to trust ~/notes'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'notes', folder: '/Users/me/notes', count: 1 } },
      'Build needs you to trust ~/notes and 1 more folder'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'docs', folder: '/Users/me/code/cowork/docs', inside: 'mindsdb/cowork' } },
      'Build needs you to trust ~/code/cowork/docs, inside mindsdb/cowork'],
    [{ code: 'trust_pending', params: { agent: 'build', target: 'docs', folder: '/Users/me/code/cowork/docs', inside: 'mindsdb/cowork', count: 2 } },
      'Build needs you to trust ~/code/cowork/docs, inside mindsdb/cowork, and 2 more folders'],
    [{ code: 'trust_pending', params: { folder: '/opt/shared/docs', inside: 'shared' } }, 'An agent needs you to trust /opt/shared/docs, inside shared'],
    [{ code: 'ask.reaches_people', params: { agent: 'answer' } }, 'Answer asks to reach other people'],
    [{ code: 'ask.draft_pr', params: { agent: 'build', target: 'jdoe/ENG-123-login-flake', repo: 'mindsdb/cowork' } },
      'Build asks to push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork'],
    [{ code: 'ask.draft_pr', params: { agent: 'build' } }, 'Build asks to reach other people'],
    [{ code: 'ask.linear_ticket', params: { agent: 'start_work' } }, 'Plan asks to create this work item’s Linear ticket'],
    [{ code: 'ask.linear_sub_issues', params: { agent: 'build', target: 'ENG-12' } }, 'Build asks to create ENG-12’s sub-issues in Linear'],
    [{ code: 'ask.linear_update', params: { agent: 'review', target: 'ENG-12' } }, 'Review asks to update ENG-12 in Linear'],
    [{ code: 'ask.linear_sub_issues', params: { agent: 'build' } }, 'Build asks to reach other people'],
    [{ code: 'ask.linear_update', params: { agent: 'review' } }, 'Review asks to reach other people'],
    [{ code: 'report.findings', params: { agent: 'debug', summary: 'The retry loop never backs off' } }, 'New finding: The retry loop never backs off'],
    [{ code: 'report.plan', params: { agent: 'build', summary: '  ' } }, 'New plan'],
    [{ code: 'pr.merged', params: { number: 812 } }, 'PR #812 merged'],
    [{ code: 'ci.failing', params: { number: 812, checks: ['unit', 'lint'] } }, 'CI failing: unit, lint'],
    [{ code: 'ci.failing', params: { number: 812, checks: [] } }, 'CI failing'],
    [{ code: 'ci.failing', params: { number: 812, checks: ['unit', 'lint', 'e2e'] } }, 'CI failing: unit, lint, e2e'],
    [{ code: 'part.done', params: { part: 'B' } }, 'Part B done'],
    [{ code: 'failed', params: {} }, 'An agent failed'],
    [{ code: 'mail.stopped', params: { agent: 'review', count: 1 } }, 'Review: 1 message held until it resumes'],
    [{ code: 'mail.permission_class', params: { agent: 'review', count: 3 } }, 'Review: 3 messages held · a rule blocked the wake'],
    [{ code: 'mail.loop_stopped', params: { agent: 'build', other_agent: 'review', count: 6 } },
      'Build and Review messaged each other 6 times in a row, so their messages stopped'],
    [{ code: 'mail.loop_stopped', params: { agent: 'build', count: 1 } },
      'Build and another agent messaged each other 1 time in a row, so their messages stopped'],
    /* A work item can have several sessions, so the line says which. */
    [{ code: 'waiting', params: { agent: 'sub_session', agent_number: 3 } }, 'Session 3 needs you'],
    [{ code: 'waiting', params: { agent: 'sub_session' } }, 'Session needs you'],
    [{ code: 'mail.loop_stopped', params: { agent: 'build', other_agent: 'sub_session', other_agent_number: 2, count: 6 } },
      'Build and Session 2 messaged each other 6 times in a row, so their messages stopped'],
    [{ code: 'reminder_due', params: {} }, 'Your reminder came due'],
    [{ code: 'ask.skill_stop', params: { agent: 'start_work', step: 'Design' } }, 'Plan needs your approval to continue past Design'],
    [{ code: 'ask.skill_stop', params: { agent: 'start_work', step: null } }, 'Plan needs your approval to continue this step'],
    [{ code: 'ask.skill_stop', params: { agent: 'start_work' } }, 'Plan needs your approval to continue this step'],
  ] as const)('reads %o as %s', (line, words) => {
    expect(newLineText(inbox, line)).toBe(words);
  });

  it('names who stopped an agent once MindsHub gives the name', () => {
    const line = { code: 'stopped_by', params: { agent: 'build', stopped_by: 'u2' } } as const;
    expect(newLineText(inbox, line)).toBe('Build was stopped by a teammate');
    expect(newLineText(inbox, line, 'Cam Ortiz')).toBe('Build was stopped by Cam Ortiz');
  });

  it("lists the failing checks in the language's own way", async () => {
    await changeLocale('ja');
    try {
      const checks = new Intl.ListFormat('ja', { type: 'unit', style: 'short' }).format(['unit', 'lint']);
      expect(checks).not.toBe('unit, lint');
      expect(newLineText(inbox, { code: 'ci.failing', params: { number: 812, checks: ['unit', 'lint'] } })).toContain(checks);
    } finally {
      await changeLocale('en');
    }
  });

  it("words a draft PR ask in the window's language", async () => {
    await changeLocale('de');
    try {
      expect(newLineText(inbox, { code: 'ask.draft_pr', params: { agent: 'build', target: 'jdoe/login', repo: 'mindsdb/cowork' } }))
        .toBe('Umsetzung möchte jdoe/login pushen und auf mindsdb/cowork einen PR-Entwurf öffnen');
    } finally {
      await changeLocale('en');
    }
  });

  it('never reads a permission ask as "asks: run"', () => {
    const line = newLineText(inbox, { code: 'ask.permission.command', params: { agent: 'build', target: 'run' } });
    expect(line).toBe('Build asks to run run');
    expect(line).not.toMatch(/asks:/);
  });

  it('shows no line for a code this build does not know, or for one that lacks its value', () => {
    expect(newLineText(inbox, { code: null, params: { agent: 'build' } })).toBeNull();
    expect(newLineText(inbox, { code: 'pr.opened', params: {} })).toBeNull();
    expect(newLineText(inbox, { code: 'mail.stopped', params: { agent: 'build' } })).toBeNull();
  });
});

describe('remindedWhen', () => {
  const inbox = sharedTranslator('factoryInbox');

  it('names today and tomorrow, then the day, and the minutes only off the hour', () => {
    expect(remindedWhen(inbox, new Date(2026, 11, 4, 18).toISOString(), NOW, 'en')).toMatch(/^Today, 6\sPM$/);
    expect(remindedWhen(inbox, new Date(2026, 11, 5, 9, 30).toISOString(), NOW, 'en')).toMatch(/^Tomorrow, 9:30\sAM$/);
    expect(remindedWhen(inbox, new Date(2026, 11, 7, 9).toISOString(), NOW, 'en')).toMatch(/^Mon, Dec 7, 9\sAM$/);
  });
});

describe('stepLabel', () => {
  const inbox = sharedTranslator('factoryInbox') as Translate;
  const label = (fields: Partial<InboxWorkItem>) => stepLabel(inbox, buildEntries(snapshot({ work_items: [workItem(1, fields)] }))[0]);

  it('names the agent and its step', () => {
    expect(label({ flow_step: 'build', agent_step: 'code' })).toBe('Build · Code');
    expect(label({ flow_step: 'build', agent_step: null })).toBe('Build');
  });

  it('shows the choice while the last step is still Create the ticket', () => {
    const plan = { flow_step: 'start_work', agent_step: 'create_ticket' } as const;
    expect(label(plan)).toBe('Plan · Create the ticket');
    const skipped = { ...plan, no_ticket_at: new Date(NOW).toISOString(), no_ticket_by: 'owner' };
    expect(label(skipped)).toBe('Plan · No ticket');
    expect(label({ ...skipped, sources: [{ provider: 'linear', ref: 'NW-22', url: 'https://linear.app/northwind/issue/NW-22' }] })).toBe('Plan');
  });

  it("reads a step named as its agent once, as Answer's one step", () => {
    expect(label({ work_kind: 'general', flow_step: 'answer', agent_step: 'answer' })).toBe('Answer');
  });

  it("says a done work item's last agent is signed off, whatever step it reported last", () => {
    expect(label({ state: 'done', flow_step: 'review', agent_step: null, closed_reason: 'done' })).toBe('Review · Signed off');
    expect(label({ state: 'done', flow_step: 'review', agent_step: 'fix_plan', closed_reason: 'done' })).toBe('Review · Signed off');
    expect(label({ work_kind: 'general', state: 'done', flow_step: 'answer', agent_step: 'answer', closed_reason: 'done' }))
      .toBe('Answer · Signed off');
  });

  it('keeps the reported step on a work item marked done before its last step, which nobody signed off', () => {
    expect(label({ state: 'done', flow_step: 'build', agent_step: 'code', closed_reason: 'done' })).toBe('Build · Code');
    expect(label({ state: 'done', flow_step: 'build', agent_step: null, closed_reason: 'done' })).toBe('Build');
    /* Plan is a kindless work item's only step until it picks the kind. */
    expect(label({ work_kind: null, state: 'done', flow_step: 'start_work', agent_step: null, closed_reason: 'done' })).toBe('Plan');
  });
});

describe('progressLabel', () => {
  const inbox = sharedTranslator('factoryInbox');
  const label = (fields: Partial<InboxWorkItem>) => progressLabel(inbox, buildEntries(snapshot({ work_items: [workItem(12, fields)] }))[0]);

  it("never reads Picks: a stored picks step reads as the agent's first step", () => {
    expect(label({ work_kind: 'feature', flow_step: 'build', agent_step: 'picks' })).toBe('Build · Build plan');
    expect(label({ work_kind: 'debug', flow_step: 'review', agent_step: 'picks' })).toBe('Review · Verify');
    expect(label({ work_kind: 'feature', flow_step: 'build', agent_step: 'code' })).toBe('Build · Code');
  });
});
