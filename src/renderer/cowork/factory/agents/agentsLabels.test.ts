import { agentWork } from '../inbox/stageState';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { agent, ask, keptAsk, minutesAgo, NOW } from '../inbox/inboxFixtures';
import { LINE_CODES, TOOLS_CAUSES, WRAP_UP_CAUSES, type InboxAgent, type SessionCost } from '../inbox/inboxModel';
import { agentChip, STOP_LINES } from '../inbox/agentControl';
import type { AskKind } from '../asks/types';
import {
  agentTitle, costAlone, costCell, harnessLabel, lineTone, pickHover, pickLine, rowLabel, rowLine, rowStateTime,
  stateLine, stepText, terminalPromptLine, toolsLine, trustWaitFolder, watchLine, workItemLabel, writtenPage, type RowLineContext,
} from './agentsLabels';
import type { ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';

const t = sharedTranslator('factoryAgents');
const inbox = sharedTranslator('factoryInbox');
const clock = (at: string) => new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(Date.parse(at));
/* A time earlier on NOW's day, as dayLabel writes it: "today, 11:30 AM". */
const today = (at: string) => `today, ${clock(at)}`;

/* An agent at a usage limit since 20 minutes ago, whose last news came then,
   with the reset the sidecar sends in line_args.until. */
const atLimit = (until: string | null, fields: Partial<InboxAgent> = {}) => agent('w1', '00000001-0000-4000-8000-000000000001', {
  state: 'limit_reached', line_code: 'limit_reached', state_since: minutesAgo(20), last_signal_at: minutesAgo(20),
  line_args: {
    exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until, cause: null, trust_folder: null, more_folders: 0, answerable_any: false,
  }, ...fields,
});
const RESET_TONIGHT = '2026-12-04T23:30:00Z';

const ALL_WATCH_CODES: InboxAgent['watch_codes'] = ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'];

describe('agentTitle', () => {
  it('names an agent by its kind, never by its handle', () => {
    expect(agentTitle(t, { name: 'start-work-3f9a1c2e', flow_agent: 'start_work' })).toBe('Plan');
    expect(agentTitle(t, { name: 'pr-review-3f9a1c2e', flow_agent: 'pr_review' })).toBe('PR review');
    /* A letter after the short ID marks another open launch of the same kind
       on the same work item, not a part, so the title adds none. */
    expect(agentTitle(t, { name: 'build-3f9a1c2e-b', flow_agent: 'build' })).toBe('Build');
    expect(agentTitle(t, { name: 'build-3f9a1c2e-27', flow_agent: 'build' })).toBe('Build');
  });

  it("reads the Inbox's label whatever namespace the caller's translator belongs to", () => {
    expect(agentTitle(sharedTranslator('factory'), { name: 'review-4', flow_agent: 'review' })).toBe('Review');
  });

  it('keeps the handle for a kind this build has no label for', () => {
    expect(agentTitle(t, { name: 'triage-4', flow_agent: 'triage' })).toBe('triage-4');
  });

  it('names a session by its number on the work item, from its handle where the row has no tree', () => {
    const tree = { parent_session_id: 'build', root_agent: 'build' as const, numbers: [1, 4], fork_of: null, may_write: true };
    expect(agentTitle(t, { name: 'session-3f9a1c2e-4', flow_agent: 'sub_session', sub_session: tree })).toBe('Session 4');
    expect(agentTitle(t, { name: 'session-3f9a1c2e-12', flow_agent: 'sub_session' })).toBe('Session 12');
    /* A name the server had to make free (sub_session_name) keeps the session's number. */
    expect(agentTitle(t, { name: 'session-3f9a1c2e-12-2', flow_agent: 'sub_session' })).toBe('Session 12');
    expect(agentTitle(t, { name: 'odd', flow_agent: 'sub_session' })).toBe('Session');
  });
});

describe('workItemLabel', () => {
  it('names a work item by its title, and one the snapshot doesn’t list by whose it is and its short ID', () => {
    expect(workItemLabel(t, { id: '00000001-0000-4000-8000-000000000001', title: 'Fix the flaky login test' }, true, false)).toBe('Fix the flaky login test');
    expect(workItemLabel(t, { id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', title: null }, true, false)).toBe('Another account’s work item · 3f9a1c2e');
  });

  it('adds the short ID to a title another option shares', () => {
    expect(workItemLabel(t, { id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', title: 'Fix login' }, true, true)).toBe('Fix login · 3f9a1c2e');
  });

  it('names the saved work item neutrally, with its short ID, before the snapshot loads', () => {
    expect(workItemLabel(t, { id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', title: null }, false, false)).toBe('Saved work item · 3f9a1c2e');
  });
});

describe('harnessLabel and pickLine', () => {
  it('names each harness in the filter as the harness menu does, and Claude Code with no path', () => {
    expect(harnessLabel(t, 'anton')).toBe('Anton');
    expect(harnessLabel(t, 'claude_code')).toBe('Claude');
    expect(harnessLabel(t, 'codex_engine')).toBe('Codex · MindsHub');
    expect(harnessLabel(t, 'codex_tab')).toBe('Codex · your sign-in');
    expect(harnessLabel(t, 'gemini_tab')).toBe('gemini_tab');
  });

  it("names an Anton agent's model and never an effort, though its chat picked one", () => {
    const anton = (pick: InboxAgent['pick']) => agent('a1', '00000001-0000-4000-8000-000000000001', { harness: 'anton', flow_agent: 'answer', pick });
    expect(pickLine(t, anton({ model: 'claude-sonnet-5-5', effort: null }), undefined)).toBe('Anton · Sonnet 5.5');
    expect(pickLine(t, anton({ model: 'claude-sonnet-5-5', effort: 'medium' }), undefined)).toBe('Anton · Sonnet 5.5');
    /* A chat reset to Model Router holds no model, and the row names none. */
    expect(pickLine(t, anton({ model: null, effort: null }), undefined)).toBe('Anton');
  });

  it.each([
    ['mindshub', 'Claude · MindsHub · Opus 5.5 · High'],
    ['own_login', 'Claude · your sign-in · Opus 5.5 · High'],
    [null, 'Claude · Opus 5.5 · High'],
    [undefined, 'Claude · Opus 5.5 · High'],
  ] as const)('names the Claude path of a Claude Code agent on %s, and no path where its row names none', (launchMode, line) => {
    const row = agent('b1', '00000001-0000-4000-8000-000000000001', { pick: { launch_mode: launchMode, model: 'claude-opus-5-5', effort: 'high' } });
    expect(pickLine(t, row, undefined)).toBe(line);
  });

  it('names a Codex agent by its path, whatever launch path its row carries', () => {
    const codex = (harness: InboxAgent['harness']) =>
      agent('c1', null, { harness, pick: { launch_mode: 'own_login', model: 'gpt-6-1-sol', effort: 'high' }, permission_mode: null });
    expect(pickLine(t, codex('codex_engine'), undefined)).toMatch(/^Codex · MindsHub · /);
    expect(pickLine(t, codex('codex_tab'), undefined)).toMatch(/^Codex · your sign-in · /);
  });

  it("names an Anton agent's MindsHub model as Cowork's composer does, and an id its catalog doesn't list as before", () => {
    /* A composer catalog: names from MindsHub's labels for the ids an Anton
       chat picks (displayModelLabel). */
    const catalog = [{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
    const anton = (model: string) => agent('a1', '00000001-0000-4000-8000-000000000001', { harness: 'anton', flow_agent: 'answer', pick: { model, effort: 'high' } });
    expect(pickLine(t, anton('gpt-sol-6-1'), catalog)).toBe('Anton · GPT-6.1 Sol');
    expect(pickLine(t, anton('sonnet-5-5'), catalog)).toBe('Anton · Sonnet 5.5');
    expect(pickLine(t, anton('gpt-sol-7-0'), catalog)).toBe('Anton · GPT Sol 7 0');
  });
});

describe('pickHover', () => {
  const row = (fields: Partial<InboxAgent>) => agent('b1', '00000001-0000-4000-8000-000000000001', fields);
  const claude = (pick: Partial<NonNullable<InboxAgent['pick']>>) => row({ pick: { model: 'claude-opus-5-5', effort: 'xhigh', ...pick } });

  it('names the effort of a Claude Code agent, and Ultracode while it runs it', () => {
    expect(pickHover(t, claude({}))).toBe('Effort: Xhigh');
    expect(pickHover(t, claude({ ultracode: false }))).toBe('Effort: Xhigh');
    expect(pickHover(t, claude({ ultracode: true }))).toBe('Effort: Xhigh · Ultracode');
    expect(pickHover(t, claude({ effort: null, ultracode: true }))).toBe('Ultracode');
  });

  it('adds the access of a Codex agent on MindsHub, and names no access for any other harness', () => {
    const codex = (harness: InboxAgent['harness'], permission_mode: string | null) =>
      row({ harness, pick: { model: 'gpt-6-1-sol', effort: 'high' }, permission_mode });
    expect(pickHover(t, codex('codex_engine', 'full_access'))).toBe('Effort: High · Full access');
    expect(pickHover(t, codex('codex_engine', null))).toBe('Effort: High');
    expect(pickHover(t, codex('codex_engine', 'a_newer_mode'))).toBe('Effort: High');
    expect(pickHover(t, codex('codex_tab', 'full_access'))).toBe('Effort: High');
    expect(pickHover(t, row({ permission_mode: 'full_access' }))).toBe('Effort: High');
  });

  it('names no Ultracode for a harness other than Claude Code', () => {
    for (const harness of ['codex_engine', 'codex_tab'] as const) {
      expect(pickHover(t, row({ harness, pick: { model: 'gpt-6-1-sol', effort: 'high', ultracode: true } })), harness).toBe('Effort: High');
    }
  });

  it('is null where the label has nothing more to say: an Anton agent, and an agent with no effort or no pick', () => {
    expect(pickHover(t, row({ harness: 'anton', pick: { model: 'claude-sonnet-5-5', effort: 'medium', ultracode: true }, permission_mode: 'full_access' }))).toBeNull();
    expect(pickHover(t, claude({ effort: null }))).toBeNull();
    expect(pickHover(t, row({ pick: null }))).toBeNull();
  });
});

describe('stateLine for an agent whose chat was deleted', () => {
  const deleted = agent('a1', '00000001-0000-4000-8000-000000000001', {
    harness: 'anton', flow_agent: 'answer', group: 'ended', state: 'done', line_code: 'chat_deleted', state_since: minutesAgo(30),
  });

  it('says so in plain ink, beside how long ago it ended', () => {
    expect(stateLine(t, inbox, deleted, NOW)).toBe('Its chat was deleted');
    expect(lineTone('chat_deleted')).toBe('plain');
    expect(rowStateTime(inbox, deleted, 'done', NOW, 'en')).toMatchObject({ word: 'Done', time: '30 min' });
  });
});

describe('stateLine for an agent whose transcript is gone', () => {
  /* As cowork-server marks an Ended row after a tray Reopen found its
     transcript gone: done, with no action. */
  const gone = agent('a1', '00000001-0000-4000-8000-000000000001', {
    group: 'ended', state: 'done', line_code: 'transcript_missing', action_code: null,
  });

  it("says an Ended row with no action can't reopen, and offers no new start it doesn't show", () => {
    const line = stateLine(t, inbox, gone, NOW);
    expect(line).toBe('Build’s transcript is gone, so it can’t reopen.');
    expect(line).not.toContain('Start a new agent');
  });

  it('keeps the new start on a row that offers one', () => {
    expect(stateLine(t, inbox, { ...gone, action_code: 'resume' }, NOW))
      .toBe('The transcript is gone. Start a new agent on this work item and step.');
    expect(stateLine(t, inbox, { ...gone, state: 'stopped', group: 'stopped' }, NOW))
      .toBe('The transcript is gone. Start a new agent on this work item and step.');
  });
});

describe('stateLine for an Anton agent whose turn was cut off', () => {
  /* As cowork-server's session_state.py ends a cut turn: the row is
     interrupted, in the stopped group, with the turn_cut line. */
  const cut = agent('a1', '00000001-0000-4000-8000-000000000001', {
    harness: 'anton', flow_agent: 'answer', group: 'stopped', state: 'interrupted', line_code: 'turn_cut', state_since: minutesAgo(5),
  });

  it('says the turn was cut off and how to go on, in plain ink', () => {
    expect(stateLine(t, inbox, cut, NOW)).toBe('Its turn was cut off before it finished. Send a message to continue.');
    expect(lineTone('turn_cut')).toBe('plain');
  });
});

describe('stateLine for an agent whose quit cut its step', () => {
  const cut = (fields: Partial<InboxAgent>) => agent('s1', '00000001-0000-4000-8000-000000000001', {
    line_code: 'interrupted_step', action_code: 'resume', state_since: minutesAgo(5), ...fields,
  });

  it('asks to continue once the restored agent reads Idle, and says it was interrupted while it reads Interrupted', () => {
    expect(stateLine(t, inbox, cut({ group: 'idle', state: 'idle' }), NOW)).toBe('It was mid-turn. Continue?');
    expect(stateLine(t, inbox, cut({ group: 'stopped', state: 'interrupted' }), NOW))
      .toBe('Interrupted when Cowork closed, in the middle of a step');
  });
});

describe('stateLine for a Codex tab', () => {
  const tab = agent('c1', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab' });

  it('says a failed model request may be retried, on a row that stays Working', () => {
    expect(stateLine(t, inbox, { ...tab, line_code: 'model_request_failed' }, NOW)).toBe('Model request failed, Codex may retry');
  });

  it("gives an ended agent no line of its own, since its row's word says Done", () => {
    const ended: InboxAgent = { ...tab, group: 'ended', state: 'done', state_since: minutesAgo(5) };
    expect(stateLine(t, inbox, { ...ended, line_code: 'ended_by_user' }, NOW)).toBeNull();
    expect(stateLine(t, inbox, { ...ended, line_code: 'done' }, NOW)).toBeNull();
    expect(rowStateTime(inbox, ended, 'done', NOW, 'en')).toMatchObject({ word: 'Done', time: '5 min' });
  });
});

describe('watchLine', () => {
  it('says Codex doesn’t trust Cowork’s hooks yet on a Codex tab that reports only telemetry', () => {
    const tab = agent('c1', '00000001-0000-4000-8000-000000000001', {
      harness: 'codex_tab', watch_level: 'telemetry', watch_cause: 'no_hooks', watch_codes: ALL_WATCH_CODES,
      watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, tab)).toBe('Asks show in its terminal: Codex doesn’t trust Cowork’s hooks yet; trust them in /hooks'
      + ' · chat view and cost unavailable');
  });

  it('keeps the /hooks clause off every other row', () => {
    const codex = (fields: Partial<InboxAgent>) => agent('c2', '00000001-0000-4000-8000-000000000001', {
      harness: 'codex_tab', watch_codes: ALL_WATCH_CODES, watch_action_code: 'open_terminal', ...fields,
    });
    expect(watchLine(t, codex({ state: 'starting', line_code: 'starting', watch_level: 'none' })))
      .toBe('Asks show in its terminal · chat view and cost unavailable');
    expect(watchLine(t, codex({ watch_level: 'none', watch_cause: 'sidecar_restarted' })))
      .toBe('Asks show in its terminal: Cowork restarted while it ran · chat view and cost unavailable');
    expect(watchLine(t, codex({ group: 'ended', state: 'done', line_code: 'done', watch_level: 'telemetry', watch_cause: 'no_hooks' })))
      .toBe('chat view and cost unavailable');
    const claude = agent('h2', '00000001-0000-4000-8000-000000000001', {
      watch_level: 'agent_list', watch_cause: 'no_hooks', watch_codes: ['asks_in_terminal', 'chat_unavailable'],
      watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, claude)).toBe('Asks show in its terminal: Cowork’s hooks don’t reach it · chat view unavailable');
  });

  it.each(['managed_hooks_only', 'all_hooks_off'] as const)('explains %s while telemetry still measures cost', cause => {
    const blocked = agent('w2', '00000001-0000-4000-8000-000000000001', {
      watch_level: 'agent_list', watch_cause: cause, watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, blocked)).toBe(
      'Asks show in its terminal: managed settings block Cowork’s hooks · chat view unavailable');
  });

  it('names the cause of a listed agent whose hooks never arrive', () => {
    const hookless = agent('h1', '00000001-0000-4000-8000-000000000001', {
      watch_level: 'agent_list', watch_cause: 'no_hooks', watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, hookless)).toBe(
      'Asks show in its terminal: Cowork’s hooks don’t reach it · chat view unavailable');
  });

  it('names no cause when the sidecar sends none, as for an agent before its first hook', () => {
    const unseen = agent('s1', '00000001-0000-4000-8000-000000000001', {
      state: 'starting', line_code: 'starting', watch_level: 'none', watch_cause: null, watch_codes: ALL_WATCH_CODES,
      watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, unseen)).toBe('Asks show in its terminal · chat view and cost unavailable');
  });

  it('leaves the asks clause out for an ended agent, which asks nothing', () => {
    const ended = agent('e1', '00000001-0000-4000-8000-000000000001', {
      group: 'ended', state: 'done', line_code: 'done', watch_level: 'agent_list', watch_cause: 'sidecar_restarted',
      watch_codes: ['asks_in_terminal', 'chat_unavailable'],
    });
    expect(watchLine(t, ended)).toBe('chat view unavailable');
  });

  it('says nothing for a row whose own line sends the user to a prompt in its terminal', () => {
    for (const line of ['waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval'] as const) {
      const prompt = agent('n1', '00000001-0000-4000-8000-000000000001', {
        group: 'needs_you', state: line, line_code: line, watch_level: 'agent_list',
        watch_codes: ['asks_in_terminal', 'chat_unavailable'], action_code: 'open_terminal', watch_action_code: 'open_terminal',
      });
      expect(watchLine(t, prompt)).toBeNull();
    }
  });

  it('says nothing at full watch', () => {
    expect(watchLine(t, agent('w1', '00000001-0000-4000-8000-000000000001'))).toBeNull();
  });
});

describe('toolsLine', () => {
  it("says an agent started without Cowork's sideload flags, and leaves its watch line as it reads", () => {
    const sideloadOff = agent('w1', '00000001-0000-4000-8000-000000000001', { tools_cause: 'sideload_flags' });
    expect(toolsLine(t, sideloadOff)).toBe('Started without Cowork’s sideload flags, so Cowork sees its terminal only');
    expect(watchLine(t, sideloadOff)).toBeNull();
    expect(stateLine(t, inbox, sideloadOff, NOW)).toBeNull();
  });

  it('says nothing for an agent that started with them', () => {
    expect(toolsLine(t, agent('w1', '00000001-0000-4000-8000-000000000001'))).toBeNull();
  });

  it.each([...TOOLS_CAUSES])('has a line for %s in the catalog', cause => {
    expect(toolsLine(t, agent('w1', '00000001-0000-4000-8000-000000000001', { tools_cause: cause }))).not.toMatch(/^tools\.causes\./);
  });
});

describe('stateLine at a usage limit', () => {
  const line = (row: InboxAgent, now = NOW) => stateLine(t, inbox, row, now);

  it('says when the limit resets, as the time alone when that is later today', () => {
    expect(line(atLimit(RESET_TONIGHT))).toBe('Hit a usage limit. Try again at 11:30 PM.');
    /* A stamp in another zone names the same instant. */
    expect(line(atLimit('2026-12-05T01:30:00+02:00'))).toBe('Hit a usage limit. Try again at 11:30 PM.');
  });

  it('adds the date when the reset falls on another day', () => {
    expect(line(atLimit('2026-12-05T23:30:00Z'))).toBe('Hit a usage limit. Try again at Dec 5, 11:30 PM.');
  });

  it('adds the date to a reset just past midnight, though it is under an hour away', () => {
    expect(line(atLimit('2026-12-05T00:30:00Z'), Date.parse('2026-12-04T23:50:00Z')))
      .toBe('Hit a usage limit. Try again at Dec 5, 12:30 AM.');
  });

  it('names no time when the sidecar knows no reset, or the reset is already past', () => {
    expect(line(atLimit(null))).toBe('Hit a usage limit. It may go on by itself at the reset.');
    expect(line(atLimit(minutesAgo(5)))).toBe('Hit a usage limit. It may go on by itself at the reset.');
  });

  describe('west of UTC', () => {
    const realTz = process.env.TZ;
    beforeEach(() => { process.env.TZ = 'America/Los_Angeles'; });
    afterEach(() => { process.env.TZ = realTz; });

    it('reads "today" on the user’s clock, not on UTC’s', () => {
      /* 3 PM and 10:30 PM on Dec 4 in Los Angeles fall on two UTC days. */
      expect(line(atLimit('2026-12-05T06:30:00Z'), Date.parse('2026-12-04T23:00:00Z')))
        .toBe('Hit a usage limit. Try again at 10:30 PM.');
    });
  });
});

describe('rowStateTime', () => {
  const ITEM = '00000001-0000-4000-8000-000000000001';
  const read = (row: InboxAgent) => rowStateTime(inbox, row, agentWork(row, null, []), NOW, 'en');

  it('says how long the agent has been in its state, with the same meaning on every row', () => {
    expect(read(agent('w1', ITEM, { state_since: new Date(NOW - 30_000).toISOString() }))).toMatchObject({ word: 'Working', time: 'just now' });
    expect(read(agent('n1', ITEM, { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(34) })))
      .toMatchObject({ word: 'Needs you', time: '34 min' });
    expect(read(agent('i1', ITEM, { group: 'idle', state: 'idle', line_code: 'idle', state_since: minutesAgo(52) })))
      .toMatchObject({ word: 'Stopped', time: '52 min' });
  });

  it('reads a stopped and an ended row as a duration under a day, like every other row', () => {
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(180) })))
      .toMatchObject({ word: 'Stopped', time: '3 h' });
    expect(read(agent('e1', ITEM, { group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(14) })))
      .toMatchObject({ word: 'Done', time: '14 min' });
  });

  it('switches from a duration to the day the state began at 24 hours', () => {
    const before = minutesAgo(24 * 60 - 1);
    const at = minutesAgo(24 * 60);
    const idle = (since: string) => agent('i1', ITEM, { group: 'idle', state: 'idle', line_code: 'idle', state_since: since });
    expect(read(idle(before)).time).toBe('23 h');
    expect(read(idle(at)).time).toBe('Thu, Dec 3');
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(3 * 24 * 60) })))
      .toMatchObject({ word: 'Stopped', time: 'Tue, Dec 1' });
  });

  it('names the full date and time the state began, for the hover', () => {
    const since = minutesAgo(34);
    expect(read(agent('n1', ITEM, { group: 'needs_you', state: 'needs_you', state_since: since })).title)
      .toBe(new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' }).format(Date.parse(since)));
  });

  it('names the chip beside its word, with Pausing and Paused for a pause', () => {
    expect(read(agent('w1', ITEM))).toMatchObject({ chip: 'working', word: 'Working' });
    expect(read(agent('w1', ITEM, { state: 'stopping', line_code: 'stopping_wrap_up', state_since: minutesAgo(2) })))
      .toMatchObject({ chip: 'pausing', word: 'Pausing', time: '2 min' });
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', state_since: minutesAgo(12) })))
      .toMatchObject({ chip: 'paused', word: 'Paused', time: '12 min' });
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped_no_note', state_since: minutesAgo(12) })))
      .toMatchObject({ chip: 'stopped', word: 'Stopped', time: '12 min' });
  });

  it("keeps a failed agent's red dot beside Stopped", () => {
    expect(read(agent('f1', ITEM, { group: 'stopped', state: 'failed', line_code: 'failed' }))).toMatchObject({ chip: 'stopped', dot: 'failed', word: 'Stopped' });
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped' }))).toMatchObject({ chip: 'stopped', dot: 'stopped' });
  });

  it("keeps the elapsed time once the user deleted the agent's records", () => {
    expect(read(agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(30), records_deleted: true })))
      .toMatchObject({ word: 'Stopped', time: '30 min' });
  });

  it('keeps the elapsed time, and its hover, for an agent at a usage limit whose last news is over an hour old', () => {
    /* An agent at a limit reads Working: it waits on no one here. */
    const since = minutesAgo(300);
    const quiet = read(atLimit(null, { state_since: since, last_signal_at: minutesAgo(75) }));
    expect(quiet).toMatchObject({ word: 'Working', time: '5 h' });
    expect(quiet.title).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' }).format(Date.parse(since)));
  });
});

/* What a row's one line says for each kind of ask. The type names every
   kind, so a new one needs its words here. */
const ASK_LINES: Record<AskKind, string> = {
  question: 'Asks you a question', plan_review: 'Its plan is ready', permission: 'Asks for your permission', sign_off: 'Asks for your sign-off',
  skill_stop: 'Asks you to approve a step', reaches_people: 'Asks before it reaches people', repository_add: 'Asks to add a repository',
  kept_ask: 'A request was cut off', work_item_change: 'Suggests a change',
  next_agent: 'Waits for your answer', rule_proposal: 'Waits for your answer', memory_change: 'Waits for your answer',
  session_close: 'Waits for your answer', coordinator_replace: 'Waits for your answer', coordinator_restart: 'Waits for your answer',
};

describe('rowLine', () => {
  const ITEM = '00000001-0000-4000-8000-000000000001';
  const CODE: RowLineContext['step'] = { kind: 'step', step: 'code' };
  const line = (row: InboxAgent, context: Partial<RowLineContext> = {}) => rowLine(t, inbox, row, {
    chip: agentChip(row, agentWork(row, null, [])), ask: undefined, step: CODE, now: NOW, locale: 'en', ...context,
  });
  const asking = (fields: Partial<InboxAgent> = {}) => agent('n1', ITEM, { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', ...fields });
  const resting = (fields: Partial<InboxAgent> = {}) => agent('i1', ITEM, { group: 'idle', state: 'idle', line_code: 'idle', ...fields });
  const stopped = (fields: Partial<InboxAgent> = {}) => agent('s1', ITEM, { group: 'stopped', state: 'stopped', line_code: 'stopped', ...fields });

  describe('for an agent that needs you', () => {
    it.each(Object.entries(ASK_LINES))('says what a %s ask asks', (kind, words) => {
      expect(line(asking(), { ask: ask('q1', { kind: kind as AskKind, session_id: 'n1' }) })).toBe(words);
    });

    it('says a kept ask was cut off, whatever it shows', () => {
      expect(line(asking(), { ask: keptAsk('k1', {}, { session_id: 'n1' }) })).toBe('A request was cut off');
    });

    it('says it waits for an answer while the snapshot holds no ask of it', () => {
      expect(line(asking())).toBe('Waits for your answer');
    });

    it('says the agent pauses or stops after the answer while a pause or a Stop waits for it', () => {
      const plan = ask('q1', { kind: 'plan_review', session_id: 'n1' });
      expect(line(asking({ line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now' }), { ask: plan })).toBe('Its plan is ready · pauses after you answer');
      expect(line(asking({ line_code: 'stop_pending_ask', action_code: 'stop_now' }), { ask: plan })).toBe('Its plan is ready · stops after you answer');
      expect(line(asking({ line_code: 'stop_wrap_up_waits_ask' }))).toBe('Waits for your answer · pauses after you answer');
    });

    it('names the prompt in its terminal before any ask', () => {
      const permission = ask('q1', { session_id: 'n1' });
      for (const [code, words] of [
        ['waiting_on_trust', 'Answer the trust prompt in its terminal'],
        ['waiting_on_setup', 'Finish Claude Code’s setup in its terminal'],
        ['waiting_on_approval', 'Approve your organization’s managed settings in its terminal'],
      ] as const) {
        expect(line(asking({ state: code, line_code: code }), { ask: permission }), code).toBe(words);
      }
    });

    it('says what it asks before that its records were deleted, and on a step the work item moved past', () => {
      const signOff = ask('q1', { kind: 'sign_off', session_id: 'n1' });
      expect(line(asking({ records_deleted: true }), { ask: signOff })).toBe('Asks for your sign-off');
      expect(line(asking(), { ask: signOff, step: { kind: 'signed_off' } })).toBe('Asks for your sign-off');
    });
  });

  it('is null for an agent that works, whose chip says it all', () => {
    expect(line(agent('w1', ITEM))).toBeNull();
    expect(line(agent('w1', ITEM), { step: null })).toBeNull();
  });

  it("says its state's own line where it has one", () => {
    expect(line(agent('w1', ITEM, { state: 'starting', line_code: 'starting' }))).toBe('Starting…');
    expect(line(agent('w1', ITEM, { state: 'stopping', line_code: 'stopping_wrap_up' }))).toBe('Writing its note');
    expect(line(stopped({ line_code: 'stopped_wrote_note' }))).toBe('Wrote its note');
    expect(line(stopped())).toBe('Stopped before a clean pause');
  });

  it("says the records were deleted in place of the failure's line, and of every other line but an ask's", () => {
    const failed = agent('f1', ITEM, {
      group: 'stopped', state: 'failed', line_code: 'failed_exit',
      line_args: {
        exit_code: 1, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false,
      },
    });
    expect(line(failed)).toBe('Failed: it exited with code 1');
    expect(line({ ...failed, records_deleted: true })).toBe('Records deleted · its findings and PRs stay');
    expect(line(stopped({ line_code: 'stopped_wrote_note', records_deleted: true }))).toBe('Records deleted · its findings and PRs stay');
    expect(line(resting({ records_deleted: true }), { step: { kind: 'signed_off' } })).toBe('Records deleted · its findings and PRs stay');
  });

  describe('at a usage limit', () => {
    const LIMIT = 'Hit a usage limit. It may go on by itself at the reset.';

    it('says the limit alone while its last news is under an hour old', () => {
      expect(line(atLimit(null))).toBe(LIMIT);
      expect(line(atLimit(null, { state_since: minutesAgo(90), last_signal_at: minutesAgo(59) }))).toBe(LIMIT);
    });

    it('leads with when it last sent anything once an hour has passed without news', () => {
      for (const minutes of [60, 61]) {
        expect(line(atLimit(null, { state_since: minutesAgo(90), last_signal_at: minutesAgo(minutes) })))
          .toBe(`No news since ${today(minutesAgo(minutes))} · ${LIMIT}`);
      }
      expect(line(atLimit(RESET_TONIGHT, { last_signal_at: minutesAgo(75) })))
        .toBe(`No news since ${today(minutesAgo(75))} · Hit a usage limit. Try again at 11:30 PM.`);
    });

    it('counts from its entry into the state when it sent nothing yet', () => {
      expect(line(atLimit(null, { state_since: minutesAgo(90), last_signal_at: null }))).toBe(`No news since ${today(minutesAgo(90))} · ${LIMIT}`);
    });

    it('says the records were deleted, with no word of its last news', () => {
      expect(line(atLimit(null, { last_signal_at: minutesAgo(90), records_deleted: true }))).toBe('Records deleted · its findings and PRs stay');
    });

    it('keeps the words about old news to the usage limit', () => {
      expect(line(agent('w1', ITEM, { last_signal_at: minutesAgo(90) }))).toBeNull();
      expect(line(agent('w1', ITEM, { state: 'limit_reached', line_code: 'stop_wrap_up_waits_limit', last_signal_at: minutesAgo(90) })))
        .toBe('Pauses when the usage limit ends');
    });
  });

  it("says Signed off for a step the work item moved past, unless the state has a line of its own", () => {
    expect(line(resting(), { chip: 'done', step: { kind: 'signed_off' } })).toBe('Signed off');
    expect(line(resting({ line_code: 'interrupted_step' }), { chip: 'done', step: { kind: 'signed_off' } })).toBe('It was mid-turn. Continue?');
  });

  it('says nothing of the Stop that ended an agent whose work was done', () => {
    expect(line(stopped(), { chip: 'done' })).toBeNull();
    expect(line(stopped(), { chip: 'done', step: { kind: 'signed_off' } })).toBe('Signed off');
    /* Any other end keeps its line. */
    expect(line(stopped({ line_code: 'stopped_then_sent' }), { chip: 'done' })).toBe('Stopped, then sent your next message');
  });

  it('says why an agent rests partway: its turn ended, or it ended early', () => {
    expect(line(resting())).toBe('Its turn ended before the step was done');
    const ended = agent('e1', ITEM, { group: 'ended', state: 'done', line_code: 'ended_by_user' });
    expect(line(ended, { chip: 'stopped' })).toBe('It ended before its work was done');
    expect(line(ended, { chip: 'done' })).toBeNull();
  });

  it('says nothing of a turn that ended on a step the work was sent back from, or with no step', () => {
    expect(line(resting(), { step: { kind: 'sent_back' } })).toBeNull();
    expect(line(resting(), { step: null })).toBeNull();
    /* The coordinator between turns names no step. */
    expect(line(resting({ flow_agent: 'coordinator' }), { step: null })).toBeNull();
  });
});

describe('stepText and rowLabel', () => {
  it("names a step in the Inbox's step words, and a step this build has no words for by its id", () => {
    expect(stepText(t, { kind: 'step', step: 'fix_plan' })).toBe('Fix plan');
    expect(stepText(t, { kind: 'step', step: 'code' })).toBe('Code');
    expect(stepText(t, { kind: 'step', step: 'squash_commits' })).toBe('Squash commits');
  });

  it("names a step by the label its skill declares before this build's own words", () => {
    expect(stepText(t, { kind: 'step', step: 'fix_plan', label: 'Agree on the fix' })).toBe('Agree on the fix');
  });

  it('reads Sent back for a step the work item went back before, and nothing for one it moved past or an agent with no step', () => {
    expect(stepText(t, { kind: 'sent_back' })).toBe('Sent back');
    expect(stepText(t, { kind: 'signed_off' })).toBeNull();
    expect(stepText(t, null)).toBeNull();
  });

  it('joins the title, the state and its time, the step, the line and the picks for a screen reader, leaving out what a row lacks', () => {
    const state = { chip: 'needs_you', dot: 'needs_you', word: 'Needs you', time: '34 min', title: '' } as const;
    expect(rowLabel({ title: 'Review', state, step: 'Fix plan', line: 'Its plan is ready', picks: 'Claude Code · Opus 5.5' }))
      .toBe('Review · Needs you · 34 min · Fix plan · Its plan is ready · Claude Code · Opus 5.5');
    expect(rowLabel({ title: 'Answer', state: { chip: 'working', dot: 'working', word: 'Working', time: '4 min', title: '' }, step: null, line: null, picks: null }))
      .toBe('Answer · Working · 4 min');
  });
});

describe('costCell', () => {
  const cost: SessionCost = {
    session_id: 'n1', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: 3_400_000, working_seconds: 2520,
    served_by: [], cost_unavailable: false,
  };
  const cell = (row: InboxAgent, entry: SessionCost = cost) => costCell(row, entry);

  it('names the cost alone, with no time beside it, so the row has one time', () => {
    const waiting = agent('n1', '00000001-0000-4000-8000-000000000001', { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(17) });
    expect(costAlone(cost)).toBe('$3.10');
    expect(cell(waiting)).toMatchObject({ kind: 'cost', line: '$3.10' });
    expect(cell(waiting, { ...cost, usd_priced: 1_330_000, working_seconds: 1080 })).toMatchObject({ kind: 'cost', line: '$1.33' });
  });

  it('says a cost Cowork can’t count is unavailable, whether its entry or its watch codes say so', () => {
    const unavailable = { ...cost, cost_unavailable: true };
    const starting = agent('w2', '00000001-0000-4000-8000-000000000001', {
      state: 'starting', line_code: 'starting', watch_level: 'none', watch_cause: null,
      watch_codes: ALL_WATCH_CODES, watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, starting)).toContain('cost unavailable');
    expect(cell(starting)).toEqual({ kind: 'unavailable' });
    /* A user with an external exporter has no measured cost while waiting on trust. */
    const trust = agent('n1', '00000001-0000-4000-8000-000000000001', {
      group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust', watch_level: 'agent_list',
      watch_cause: null, watch_codes: ['asks_in_terminal', 'chat_unavailable'], action_code: 'open_terminal', watch_action_code: 'open_terminal',
    });
    expect(watchLine(t, trust)).toBeNull();
    expect(cell(trust, unavailable)).toEqual({ kind: 'unavailable' });
  });

  it('shows no cost, nor its notes, for an agent whose records the user deleted, even a record started again', () => {
    const deleted = agent('s1', '00000001-0000-4000-8000-000000000001', { group: 'stopped', state: 'stopped', line_code: 'stopped', records_deleted: true });
    expect(cell(deleted)).toEqual({ kind: 'none' });
    expect(cell(deleted, { ...cost, usd_priced: 0, working_seconds: 0 })).toEqual({ kind: 'none' });
    expect(cell(deleted, { ...cost, cost_unavailable: true })).toEqual({ kind: 'none' });
  });
});

describe('lineTone', () => {
  it('colors a line by what the agent waits on, as the Agents boards do', () => {
    expect(lineTone('waiting_on_trust')).toBe('prompt');
    expect(lineTone('waiting_on_approval')).toBe('prompt');
    expect(lineTone('waiting_on_setup')).toBe('prompt');
    for (const code of ['starting', 'stopping_now', 'stop_force_offered', 'stop_pending_ask', 'stop_pending_limit', 'stop_codex_unconfirmed'] as const) {
      expect(lineTone(code)).toBe('progress');
    }
    for (const code of ['failed', 'failed_exit', 'trust_not_accepted', 'managed_settings_rejected'] as const) {
      expect(lineTone(code)).toBe('failure');
    }
    for (const code of ['interrupted', 'not_back', 'limit_reached', 'waiting_outside', 'wait_ended', 'stopped_then_sent', 'stopped_then_peer_message', 'archived'] as const) {
      expect(lineTone(code)).toBe('plain');
    }
    expect(lineTone(null)).toBe('plain');
  });
});

describe('the lines of a pause', () => {
  const stoppedAt = minutesAgo(30);
  const stopped = (fields: Partial<InboxAgent>) => agent('s1', '00000001-0000-4000-8000-000000000001', { group: 'stopped', state: 'stopped', state_since: stoppedAt, ...fields });
  const wrapUp = (cause: InboxAgent['line_args']['cause']) => stopped({
    line_code: 'stop_wrap_up_unfinished',
    line_args: {
      exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause, trust_folder: null, more_folders: 0, answerable_any: false,
    },
  });
  const line = (row: InboxAgent) => stateLine(t, inbox, row, NOW);

  it('says an agent wrote its note, with its day in the row\'s time alone', () => {
    const wrote = stopped({ line_code: 'stopped_wrote_note', state_since: minutesAgo(3 * 24 * 60) });
    expect(line(wrote)).toBe('Wrote its note');
    expect(rowStateTime(inbox, wrote, 'stopped', NOW, 'en')).toMatchObject({ word: 'Paused', time: 'Tue, Dec 1' });
  });

  it('says an agent stopped before it wrote its note', () => {
    expect(line(stopped({ line_code: 'stopped_no_note' }))).toBe('Stopped before it wrote its note');
  });

  it('says what kept a pause from finishing before the agent wrote its note', () => {
    expect(line(wrapUp('background_tasks')))
      .toBe('Pause not finished: it left background tasks running before writing its note');
    expect(line(wrapUp('recurring_crons')))
      .toBe('Pause not finished: it scheduled a recurring task before writing its note');
    expect(line(wrapUp('waiting_set'))).toBe('Pause not finished: it set a wait before writing its note');
    /* A cause this build doesn't name reads as null. */
    expect(line(wrapUp(null))).toBe('Pause not finished');
  });

  it("says what kept Cowork from asking the agent for its note, and names no terminal for a cause any harness can have", () => {
    expect(line(wrapUp('dialog'))).toBe('Pause not finished: a dialog in its terminal keeps Cowork from asking for its note');
    expect(line(wrapUp('no_row'))).toBe('Pause not finished: Cowork can’t find its terminal to ask for its note');
    expect(line(wrapUp('not_typed'))).toBe('Pause not finished: Cowork couldn’t ask it for its note');
    expect(line(wrapUp('not_typed'))).not.toMatch(/typed|terminal/i);
  });

  it.each([...WRAP_UP_CAUSES])('has a line for the cause %s in the catalog', cause => {
    expect(line(wrapUp(cause))).not.toMatch(/wrapUpCauses/);
  });

  it('says a pause under way stops its turn, writes its note, or what it waits on', () => {
    const working = (line_code: InboxAgent['line_code'], state: InboxAgent['state']) => agent('w1', '00000001-0000-4000-8000-000000000001', { state, line_code });
    expect(line(working('stopping_turn', 'stopping'))).toBe('Stopping its turn');
    expect(line(working('stopping_wrap_up', 'stopping'))).toBe('Writing its note');
    expect(line(working('stop_wrap_up_waits_ask', 'needs_you'))).toBe('Pauses after you answer');
    expect(line(working('stop_wrap_up_waits_limit', 'limit_reached'))).toBe('Pauses when the usage limit ends');
    expect(line(working('stop_wrap_up_waits_draft', 'idle'))).toBe('Pause waits for your unsent text in its terminal');
    expect(line(working('stop_wrap_up_typed_not_sent', 'idle')))
      .toBe('The request for its note is typed, not sent. Press Enter in its terminal, or use Stop.');
  });

  it('says an agent paused while it waits outside Cowork writes its note once its wait ends', () => {
    const waiting = agent('w1', '00000001-0000-4000-8000-000000000001', { state: 'waiting_outside', group: 'idle', line_code: 'stop_wrap_up_waits_outside' });
    expect(line(waiting)).toBe('Writes its note and pauses when its wait ends');
  });

  it('colors a pause that goes on by itself as progress, and one that waits outside, needs the user or ended as a plain line', () => {
    for (const code of [
      'stopping_turn', 'stopping_wrap_up', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_draft',
      'stop_wrap_up_typed_not_sent',
    ] as const) {
      expect(lineTone(code), code).toBe('progress');
    }
    for (const code of [
      'stop_wrap_up_waits_outside', 'stop_wrap_up_unfinished', 'stop_no_row', 'stop_dialog', 'stop_unconfirmed',
      'stopped', 'stopped_wrote_note', 'stopped_no_note',
    ] as const) {
      expect(lineTone(code), code).toBe('plain');
    }
  });
});

describe("the lines of a pause or a Stop that hasn't finished", () => {
  it('has a line in the catalog for each', () => {
    for (const line_code of STOP_LINES) {
      const text = stateLine(t, inbox, agent('w1', null, { line_code }), NOW);
      expect(text, line_code).toEqual(expect.any(String));
      expect(text, line_code).not.toMatch(/stop\.lines/);
    }
  });
});

describe('the page an Anton row names', () => {
  const page = { page_id: 'page-7', title: 'Retry limits in our other jobs' };
  const anton = (fields: Partial<InboxAgent>) => agent('a1', '00000001-0000-4000-8000-000000000001', {
    harness: 'anton', flow_agent: 'answer', latest_page: page, ...fields,
  });

  it('names the latest page its session wrote in place of a working or an idle line, which say nothing of their own', () => {
    expect(writtenPage(anton({ state: 'working', line_code: 'working' }))).toEqual(page);
    expect(writtenPage(anton({ group: 'idle', state: 'idle', line_code: 'idle' }))).toEqual(page);
    expect(stateLine(t, inbox, anton({ state: 'working', line_code: 'working' }), NOW)).toBeNull();
    expect(stateLine(t, inbox, anton({ group: 'idle', state: 'idle', line_code: 'idle' }), NOW)).toBeNull();
  });

  it('leaves every other line in its place: one that needs the user, a start, a wait, a stop, a failure or an end', () => {
    for (const code of LINE_CODES.filter(code => code !== 'working' && code !== 'idle')) {
      expect(writtenPage(anton({ line_code: code })), code).toBeNull();
    }
    expect(writtenPage(anton({ line_code: null }))).toBeNull();
  });

  it('names none while its session wrote no page, nor for another harness', () => {
    expect(writtenPage(anton({ line_code: 'working', latest_page: null }))).toBeNull();
    for (const harness of ['claude_code', 'codex_engine', 'codex_tab', null] as const) {
      expect(writtenPage(anton({ harness, line_code: 'working' })), String(harness)).toBeNull();
    }
  });
});

describe('a Claude Code agent waiting on its folder-trust prompt', () => {
  const ANTON: ClaudeTrustWaitFolder = {
    kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
  };
  /* An extra folder inside a repository, which gets no lasting trust. */
  const DOCS: ClaudeTrustWaitFolder = {
    kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
    answerable: false,
  };
  const waiting = (fields: Partial<InboxAgent> = {}, trust_folder: ClaudeTrustWaitFolder | null = ANTON, more_folders = 0) => agent(
    'n1', '00000001-0000-4000-8000-000000000001', {
      group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust', action_code: 'open_terminal', ...fields,
      line_args: {
        exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder, more_folders, answerable_any: false,
      },
    });
  const line = (row: InboxAgent) => [stateLine(t, inbox, row, NOW), terminalPromptLine(t, row)];

  it('names the first folder it waits to trust, on its row and in its Chat', () => {
    expect(line(waiting())).toEqual(['Needs you to trust mindsdb/anton', 'Needs you to trust mindsdb/anton']);
  });

  it('counts the folders it asks about after the first, in the locale’s plural', () => {
    const cowork = { ...ANTON, name: 'mindsdb/cowork-server' };
    expect(line(waiting({}, cowork, 2))).toEqual(Array(2).fill('Needs you to trust mindsdb/cowork-server and 2 more folders'));
    expect(terminalPromptLine(t, waiting({}, cowork, 1))).toBe('Needs you to trust mindsdb/cowork-server and 1 more folder');
  });

  it("names a folder the Project's question can't answer by its path, since its name is only the last part", () => {
    expect(line(waiting({}, DOCS))).toEqual(Array(2).fill('Needs you to trust /Users/me/code/cowork/docs'));
  });

  it('names the repository a folder sits inside by the name the sidecar gives it, never by its checkout path', () => {
    const docs = { ...DOCS, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' };
    expect(line(waiting({}, docs))).toEqual(Array(2).fill('Needs you to trust /Users/me/code/cowork/docs, inside mindsdb/cowork'));
    expect(terminalPromptLine(t, waiting({}, docs, 2)))
      .toBe('Needs you to trust /Users/me/code/cowork/docs, inside mindsdb/cowork, and 2 more folders');
    /* A copy with the checkout's path and no name, as the spawn receipt's, names no repository. */
    expect(terminalPromptLine(t, waiting({}, { ...DOCS, inside: '/Users/me/code/cowork' }))).toBe('Needs you to trust /Users/me/code/cowork/docs');
  });

  it("keeps today's line for a Claude Code row whose spawn named no folder, and for a Codex row", () => {
    expect(line(waiting({}, null))).toEqual(Array(2).fill('Answer the trust prompt in its terminal'));
    expect(line(waiting({ harness: 'codex_tab' }))).toEqual(Array(2).fill('Answer the trust prompt in its terminal'));
    expect(trustWaitFolder(waiting({ harness: 'codex_tab' }))).toBeNull();
  });

  it('offers the folder only while the row waits on the trust prompt', () => {
    expect(trustWaitFolder(waiting())).toEqual(ANTON);
    expect(trustWaitFolder(waiting({ state: 'waiting_on_setup', line_code: 'waiting_on_setup' }))).toBeNull();
    expect(terminalPromptLine(t, waiting({ state: 'waiting_on_setup', line_code: 'waiting_on_setup' }))).toBe('Finish Claude Code’s setup in its terminal');
    expect(trustWaitFolder(null)).toBeNull();
    expect(terminalPromptLine(t, null)).toBeNull();
  });
});
