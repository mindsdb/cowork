import { describe, expect, it } from 'vitest';
import { changeLocale, sharedTranslator } from '../../../lib/i18n';
import { calendarDate, closedLabel, dueDayLabel, newLineText, remindedWhen, stateLabel, stepLabel, type Translate } from './inboxLabels';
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

describe('newLineText', () => {
  const inbox = sharedTranslator('factoryInbox');

  it.each([
    [{ code: 'ask.permission.command', params: { agent: 'build', target: 'npm test' } }, 'Build asks to run npm test'],
    [{ code: 'ask.permission.command', params: { agent: 'build' } }, 'Build asks for permission'],
    [{ code: 'ask.next_agent', params: { agent: 'build', other_agent: 'review' } }, 'Build is done. Review is next.'],
    [{ code: 'ask.next_agent_final', params: { agent: 'review' } }, 'Review is done'],
    [{ code: 'ask.next_agent_ended', params: { agent: 'build' } }, 'Build ended without a hand-off'],
    [{ code: 'ask.next_agent_ended', params: {} }, 'An agent ended without a hand-off'],
    [{ code: 'trust_pending', params: { agent: 'build' } }, 'Answer the trust prompt in Build’s terminal'],
    [{ code: 'trust_pending', params: {} }, 'Answer the trust prompt in its terminal'],
    [{ code: 'ask.reaches_people', params: { agent: 'answer' } }, 'Answer asks to reach other people'],
    [{ code: 'ask.draft_pr', params: { agent: 'build', target: 'jdoe/ENG-123-login-flake', repo: 'mindsdb/cowork' } },
      'Build asks to push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork'],
    [{ code: 'ask.draft_pr', params: { agent: 'build' } }, 'Build asks to reach other people'],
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
    [{ code: 'reminder_due', params: {} }, 'Your reminder came due'],
  ] as const)('reads %o as %s', (line, words) => {
    expect(newLineText(inbox, line)).toBe(words);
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

  it("reads a step named as its agent once, as Answer's one step", () => {
    expect(label({ work_kind: 'general', flow_step: 'answer', agent_step: 'answer' })).toBe('Answer');
  });

  it("says a done work item's last agent is signed off, whatever step it reported last", () => {
    expect(label({ state: 'done', flow_step: 'review', agent_step: null, closed_reason: 'done' })).toBe('Review · Signed off');
    expect(label({ state: 'done', flow_step: 'review', agent_step: 'fix_plan', closed_reason: 'done' })).toBe('Review · Signed off');
  });
});
