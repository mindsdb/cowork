import { describe, expect, it } from 'vitest';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, keptAsk, minutesAgo, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { MalformedBody } from '../health/parseHelpers';
import type { WorkItemPart } from '../workItems';
import { sessionOf } from '../subSessions/sessionFixtures';
import { AGENT_GROUPS, buildEntries, parseInboxSnapshot, type InboxAgent, type InboxWorkItem, type TodayTotals } from '../inbox/inboxModel';
import {
  AGENT_HARNESSES, AGENTS_VIEWS, agentsList, agentsLoad, askBySession, canDeleteRecords, countActiveAgents, totalsAreToday,
  viewCounts, viewShowsCoordinators, VIEW_GROUPS, workItemGroups, workItemOptions, workItemTitles, type AgentsFilters, type AgentsView,
  type WorkItemGroup,
} from './agentsModel';

const ALL = { work_item_id: null, harness: null };

const rows = [
  agent('coord', null, { name: 'Coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you' }),
  agent('n1', workItemUuid(1), { group: 'needs_you', state: 'needs_you', state_since: minutesAgo(2) }),
  agent('n2', workItemUuid(2), { group: 'needs_you', state: 'needs_you', state_since: minutesAgo(17) }),
  agent('w1', workItemUuid(1), { group: 'working', harness: 'codex_engine', name: 'Review' }),
  agent('i1', workItemUuid(2), { group: 'idle', state: 'idle' }),
  agent('s1', workItemUuid(3), { group: 'stopped', state: 'stopped' }),
  agent('e1', workItemUuid(3), { group: 'ended', state: 'done', state_since: minutesAgo(600) }),
  agent('e2', workItemUuid(3), { group: 'ended', state: 'done', state_since: minutesAgo(60) }),
];

const ids = (list: { session_id: string }[]) => list.map(row => row.session_id);

describe('agentsList', () => {
  it('groups every agent by its row group, the longest wait first and the latest end first', () => {
    const list = agentsList(rows, ALL);
    expect(ids(list.groups.needs_you)).toEqual(['n2', 'n1']);
    expect(ids(list.groups.working)).toEqual(['w1']);
    expect(ids(list.groups.idle)).toEqual(['i1']);
    expect(ids(list.groups.stopped)).toEqual(['s1']);
    expect(ids(list.groups.ended)).toEqual(['e2', 'e1']);
    expect(list.total).toBe(7);
    expect(list.shown).toBe(7);
  });

  it('pins the coordinator out of the groups and the filters', () => {
    const list = agentsList(rows, { work_item_id: workItemUuid(9), harness: 'codex_engine' });
    expect(ids(list.coordinators)).toEqual(['coord']);
    for (const group of Object.values(list.groups)) expect(ids(group)).not.toContain('coord');
    expect(list.total).toBe(7);
  });

  it('filters by work item and by harness, together', () => {
    expect(ids(agentsList(rows, { work_item_id: workItemUuid(1), harness: null }).groups.needs_you)).toEqual(['n1']);
    const codex = agentsList(rows, { work_item_id: null, harness: 'codex_engine' });
    expect(codex.shown).toBe(1);
    expect(ids(codex.groups.working)).toEqual(['w1']);
    expect(agentsList(rows, { work_item_id: workItemUuid(2), harness: 'codex_engine' }).shown).toBe(0);
  });

  it('offers Anton among the harness choices and lists only Anton agents under its filter', () => {
    expect(AGENT_HARNESSES).toContain('anton');
    const answer = agent('a1', workItemUuid(2), { group: 'idle', state: 'idle', harness: 'anton', flow_agent: 'answer', name: 'answer-2' });
    const anton = agentsList([...rows, answer], { work_item_id: null, harness: 'anton' });
    expect(anton.shown).toBe(1);
    expect(ids(anton.groups.idle)).toEqual(['a1']);
    expect(anton.total).toBe(8);
    expect(ids(agentsList([...rows, answer], { work_item_id: workItemUuid(2), harness: 'anton' }).groups.idle)).toEqual(['a1']);
    expect(agentsList([...rows, answer], { work_item_id: null, harness: 'claude_code' }).groups.idle.map(row => row.session_id))
      .not.toContain('a1');
  });

  it('shows no agent for a work item id it has never seen, and keeps that id among the choices', () => {
    const gone = workItemUuid(99);
    const list = agentsList(rows, { work_item_id: gone, harness: null });
    expect(list.shown).toBe(0);
    expect(list.total).toBe(7);
    const titles = workItemTitles(snapshot({ work_items: [workItem(1), workItem(2, { title: 'Add retry' })] }));
    expect(workItemOptions(rows, titles, gone)).toEqual([
      { id: workItemUuid(2), title: 'Add retry' },
      { id: workItemUuid(1), title: 'Work item 1' },
      { id: workItemUuid(3), title: null },
      { id: gone, title: null },
    ]);
  });

  it('lists the titled work items first by title, then the untitled ones by ID, whatever their IDs', () => {
    /* Sorted by title, or by ID where there is none, the saved ID would come
       before "Add retry" and the other account's between the two titles. */
    const fixLogin = 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c';
    const addRetry = 'e1f2a3b4-5c6d-4e7f-8a9b-0c1d2e3f4a5b';
    const otherAccount = 'b2c3d4e5-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
    const saved = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const agents = [agent('a1', otherAccount), agent('a2', fixLogin), agent('a3', addRetry)];
    const titles = new Map([[fixLogin, 'Fix login'], [addRetry, 'Add retry']]);
    expect(workItemOptions(agents, titles, saved)).toEqual([
      { id: addRetry, title: 'Add retry' },
      { id: fixLogin, title: 'Fix login' },
      { id: saved, title: null },
      { id: otherAccount, title: null },
    ]);
  });
});

describe('countActiveAgents', () => {
  it('counts working and needs-you agents, never the coordinator, an idle, a stopped or an ended one', () => {
    expect(countActiveAgents(rows)).toBe(3);
    expect(countActiveAgents([rows[0]])).toBe(0);
    expect(countActiveAgents([rows[4], rows[5], rows[6]])).toBe(0);
  });
});

describe('canDeleteRecords', () => {
  it('takes a stopped or ended agent, and no agent that runs, an idle one included', () => {
    const deletable = AGENT_GROUPS.filter(group => canDeleteRecords(agent('a1', workItemUuid(1), { group })));
    expect(deletable).toEqual(['stopped', 'ended']);
    /* Failed and Interrupted sit in Stopped. */
    expect(canDeleteRecords(agent('f1', workItemUuid(1), { group: 'stopped', state: 'failed', line_code: 'failed_exit' }))).toBe(true);
    expect(canDeleteRecords(agent('i1', workItemUuid(1), { group: 'idle', state: 'idle' }))).toBe(false);
  });
});

describe('the snapshot parts the Agents list reads', () => {
  /* A SessionRow as the sidecar sends it: a Claude Code agent whose managed
     settings block Cowork's hooks, waiting outside Cowork. */
  const body = {
    epoch: 1, as_of_seq: 4,
    sessions: [{
      session_id: 's1', project_id: 'p1', work_item_id: workItemUuid(1), name: 'build-1', harness: 'claude_code', flow_agent: 'build',
      pick: { model: 'claude-opus-5-5', effort: 'high' }, conversation_count: 2, background_tasks: 1, recurring_crons: 1,
      pending_wakeups: 1, permission_mode: 'acceptEdits', state: 'waiting_outside', state_since: minutesAgo(3),
      last_signal_at: minutesAgo(3), launched_at: minutesAgo(160), launch_seq: 41, trust_step: true, owes_start_line: true,
      plan_restart: { effort: 'high', ultracode: false },
      watch_level: 'agent_list', watch_cause: 'managed_hooks_only', tools_cause: 'sideload_flags',
      line_code: 'waiting_outside',
      line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI on PR #815', until: minutesAgo(-10), cause: null },
      action_code: 'open_terminal', group: 'idle', watch_codes: ['asks_in_terminal', 'chat_unavailable'],
      watch_action_code: 'open_terminal', records_deleted: true,
    }],
    session_costs: [{
      session_id: 's1', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: 3_400_000, working_seconds: 2520,
      served_by: ['claude-opus-5-5'], cost_unavailable: false,
    }],
    today: { since: minutesAgo(600), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500, agents_without_cost: 2 },
  };

  it('reads every session field, the costs and today', () => {
    const parsed = parseInboxSnapshot(body);
    expect(parsed.sessions[0]).toMatchObject({
      recurring_crons: 1, permission_mode: 'acceptEdits', conversation_count: 2, harness: 'claude_code', state: 'waiting_outside',
      line_code: 'waiting_outside', watch_cause: 'managed_hooks_only', tools_cause: 'sideload_flags', launched_at: minutesAgo(160),
      watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal',
      records_deleted: true, launch_seq: 41, trust_step: true, owes_start_line: true, plan_restart: { effort: 'high', ultracode: false },
    });
    expect(parsed.session_costs[0].usd_priced).toBe(3_100_000);
    expect(parsed.today?.working_seconds).toBe(7500);
    expect(parsed.today?.agents_without_cost).toBe(2);
  });

  /* A row whose plan_restart this build can't read starts nothing again,
     rather than fail the Inbox read or restart on picks it doesn't know. */
  it.each([
    ['an effort no Claude Code level names', { effort: 'ultra', ultracode: false }],
    ['no Ultracode', { effort: 'high' }],
    ['a flag in place of the picks', true],
    ['null', null],
  ])("reads a plan_restart with %s as none", (_case, value) => {
    const parsed = parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], plan_restart: value }] });
    expect(parsed.sessions[0].plan_restart).toBeNull();
  });

  it('reads a sidecar without the new fields as their defaults', () => {
    const older: Record<string, unknown> = { ...body.sessions[0] };
    delete older.recurring_crons;
    delete older.permission_mode;
    delete older.launched_at;
    delete older.records_deleted;
    delete older.launch_seq;
    delete older.trust_step;
    delete older.owes_start_line;
    delete older.plan_restart;
    delete older.tools_cause;
    const parsed = parseInboxSnapshot({ epoch: 1, as_of_seq: 4, sessions: [older] });
    expect(parsed.sessions[0].recurring_crons).toBe(0);
    expect(parsed.sessions[0].tools_cause).toBeNull();
    expect(parsed.sessions[0].codex_telemetry_missing).toBe(false);
    expect(parsed.sessions[0].records_deleted).toBe(false);
    expect(parsed.sessions[0].launch_seq).toBeNull();
    expect(parsed.sessions[0].trust_step).toBe(false);
    expect(parsed.sessions[0].owes_start_line).toBe(false);
    expect(parsed.sessions[0].plan_restart).toBeNull();
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 4, sessions: [{ ...older, launch_seq: null }] }).sessions[0].launch_seq).toBeNull();
    expect(parsed.sessions[0].permission_mode).toBeNull();
    expect(parsed.sessions[0].launched_at).toBeNull();
    expect(parsed.session_costs).toEqual([]);
    expect(parsed.today).toBeNull();
    /* A sidecar from before the no-cost count sends today without it. */
    const olderToday = parseInboxSnapshot({ ...body, today: { since: minutesAgo(600), usd_priced: 0, unpriced_requests: 0, working_seconds: 0 } });
    expect(olderToday.today?.agents_without_cost).toBe(0);
  });

  it("reads an Anton agent's row and its deleted chat's line", () => {
    const anton = { ...body.sessions[0], harness: 'anton', flow_agent: 'answer', state: 'done', group: 'ended', line_code: 'chat_deleted',
      pick: { model: 'claude-sonnet-5-5', effort: null }, watch_level: 'full', watch_cause: null, watch_codes: [],
      action_code: null, watch_action_code: null };
    expect(parseInboxSnapshot({ ...body, sessions: [anton] }).sessions[0]).toMatchObject({
      harness: 'anton', state: 'done', group: 'ended', line_code: 'chat_deleted',
    });
  });

  it('reads a harness, state, watch cause, tools cause or line code a newer sidecar adds as null, and leaves out a newer watch code', () => {
    const newer = {
      ...body.sessions[0], harness: 'gemini_cli', state: 'paused', watch_cause: 'hooks_paused', tools_cause: 'plugins_blocked',
      line_code: 'paused', watch_codes: ['asks_in_terminal', 'chat_unavailable', 'diff_unavailable'],
    };
    expect(parseInboxSnapshot({ ...body, sessions: [newer] }).sessions[0]).toMatchObject({
      harness: null, state: null, watch_cause: null, tools_cause: null, line_code: null, watch_codes: ['asks_in_terminal', 'chat_unavailable'],
    });
  });

  it('reads a null tools cause as null', () => {
    expect(parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], tools_cause: null }] }).sessions[0].tools_cause).toBeNull();
  });

  it('fails on a field there with the wrong type', () => {
    expect(() => parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], recurring_crons: 'two' }] }))
      .toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], launched_at: 1_700_000_000 }] }))
      .toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], launch_seq: '41' }] }))
      .toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...body, sessions: [{ ...body.sessions[0], tools_cause: true }] }))
      .toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...body, session_costs: [{ ...body.session_costs[0], usd_priced: '3.10' }] }))
      .toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...body, today: { ...body.today, agents_without_cost: 'two' } }))
      .toThrow(MalformedBody);
  });
});

describe('totalsAreToday', () => {
  const totals = (since: Date): TodayTotals => ({ since: since.toISOString(), usd_priced: 0, unpriced_requests: 0, working_seconds: 0, agents_without_cost: 0 });
  const midnight = new Date(NOW);
  midnight.setHours(0, 0, 0, 0);

  it("holds the totals for today only while they count from this Mac's last midnight", () => {
    expect(totalsAreToday(totals(midnight), NOW)).toBe(true);
    const earlier = new Date(midnight);
    earlier.setDate(earlier.getDate() - 1);
    expect(totalsAreToday(totals(earlier), NOW)).toBe(false);
    /* Once the next midnight passes, the same totals are yesterday's. */
    const tomorrow = new Date(midnight);
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(totalsAreToday(totals(midnight), tomorrow.getTime() + 60_000)).toBe(false);
  });
});

describe('the Open, Ended and All views', () => {
  /* Two in Needs you, two Working, one Idle, one Stopped and nine Ended, as the ticket's first criterion counts them. */
  const fifteen = [
    agent('coord', null, { flow_agent: 'coordinator', group: 'working' }),
    agent('n1', workItemUuid(1), { group: 'needs_you', state: 'needs_you' }),
    agent('n2', workItemUuid(2), { group: 'needs_you', state: 'needs_you' }),
    agent('w1', workItemUuid(1), { group: 'working', harness: 'codex_engine' }),
    agent('w2', workItemUuid(2), { group: 'working', harness: 'codex_engine' }),
    agent('i1', workItemUuid(1), { group: 'idle', state: 'idle' }),
    agent('s1', workItemUuid(2), { group: 'stopped', state: 'stopped' }),
    ...Array.from({ length: 9 }, (_, n) => agent('e' + n, workItemUuid(n % 2 + 1), { group: 'ended', state: 'done' })),
  ];

  it('counts each view by the rows it shows', () => {
    expect(viewCounts(agentsList(fifteen, ALL))).toEqual({ open: 6, ended: 9, all: 15 });
  });

  it('counts only the rows the filters let through, so a pill never disagrees with its rows', () => {
    expect(viewCounts(agentsList(fifteen, { work_item_id: null, harness: 'codex_engine' }))).toEqual({ open: 2, ended: 0, all: 2 });
    expect(viewCounts(agentsList(fifteen, { work_item_id: workItemUuid(1), harness: null }))).toEqual({ open: 3, ended: 5, all: 8 });
  });

  it('puts the four running groups in Open, Ended alone in Ended, and every group in All', () => {
    expect(VIEW_GROUPS.open).toEqual(['needs_you', 'working', 'idle', 'stopped']);
    expect(VIEW_GROUPS.ended).toEqual(['ended']);
    expect(VIEW_GROUPS.all).toEqual(AGENT_GROUPS);
  });

  it('shows the coordinators on Open and All only', () => {
    expect(viewShowsCoordinators('open')).toBe(true);
    expect(viewShowsCoordinators('all')).toBe(true);
    expect(viewShowsCoordinators('ended')).toBe(false);
  });
});

describe('workItemGroups', () => {
  const ended = (id: string, item: number, fields: Partial<InboxAgent> = {}) =>
    agent(id, workItemUuid(item), { group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(300), ...fields });
  const startWork = { flow_agent: 'start_work', name: 'start-work' };
  const review = { flow_agent: 'review', name: 'review' };

  /*
   * Work item 1 waits at Build's plan for 2 minutes, with an Answer beside
   * it. Work item 2 has waited at Review's fix plan for 34 minutes, and its
   * Review ran once before. Work item 3 runs its third Build. Work item 4 is
   * done. Work item 9 is one the snapshot doesn't list, and the writer has
   * no work item. Nine agents are open and seven have ended.
   */
  const sessions = [
    agent('coord', null, { name: 'Coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you' }),
    ended('sw-1', 1, startWork),
    agent('build-1', workItemUuid(1), { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(2) }),
    agent('answer-1', workItemUuid(1), { flow_agent: 'answer', name: 'answer', harness: 'anton' }),
    agent('sw-2', workItemUuid(2), { ...startWork, group: 'idle', state: 'idle', line_code: 'idle' }),
    agent('build-2', workItemUuid(2), { group: 'idle', state: 'idle', line_code: 'idle' }),
    ended('review-2a', 2, review),
    agent('review-2', workItemUuid(2), { ...review, group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(34) }),
    agent('sw-3', workItemUuid(3), { ...startWork, group: 'stopped', state: 'stopped', line_code: 'stopped' }),
    ended('build-3a', 3, { state: 'failed', line_code: 'failed', harness: 'codex_engine' }),
    ended('build-3b', 3),
    agent('build-3', workItemUuid(3), { harness: 'codex_engine' }),
    ended('sw-4', 4, startWork),
    ended('build-4', 4),
    ended('review-4', 4, review),
    agent('other-9', workItemUuid(9), { group: 'idle', state: 'idle', line_code: 'idle' }),
    agent('writer', null, { flow_agent: 'answer', name: 'answer', harness: 'anton' }),
  ];
  const fleet = snapshot({
    sessions,
    work_items: [
      workItem(1, { flow_step: 'build', agent_step: 'plan', session_ids: ['sw-1', 'build-1', 'answer-1'] }),
      workItem(2, { flow_step: 'review', agent_step: 'fix_plan', session_ids: ['sw-2', 'build-2', 'review-2a', 'review-2'] }),
      workItem(3, { flow_step: 'build', agent_step: 'code', session_ids: ['sw-3', 'build-3a', 'build-3b', 'build-3'] }),
      workItem(4, { state: 'done', flow_step: 'review', agent_step: null, session_ids: ['sw-4', 'build-4', 'review-4'] }),
    ],
  });
  const entries = buildEntries(fleet, NOW);
  const groupsIn = (view: AgentsView, filters: AgentsFilters = ALL, revealId?: string) => workItemGroups(sessions, entries, filters, view, revealId);
  const shape = (groups: WorkItemGroup[]) => groups.map(group => [group.workItemId, group.rows.map(row => row.agent.session_id)]);
  const group = (groups: WorkItemGroup[], item: number) => groups.find(candidate => candidate.workItemId === workItemUuid(item))!;
  const attemptsOf = (groups: WorkItemGroup[], item: number, sessionId: string) =>
    group(groups, item).rows.find(row => row.agent.session_id === sessionId)!.attempts.map(attempt => [attempt.agent.session_id, attempt.number]);

  it('gives each work item a group with its agents in step order, the longest wait first, and no coordinator', () => {
    expect(shape(groupsIn('open'))).toEqual([
      [workItemUuid(2), ['sw-2', 'build-2', 'review-2']],
      [workItemUuid(1), ['build-1', 'answer-1']],
      [workItemUuid(3), ['sw-3', 'build-3']],
      [workItemUuid(9), ['other-9']],
      [null, ['writer']],
    ]);
  });

  it('puts a work item the side bar leaves out after the ones it lists, in All', () => {
    expect(shape(groupsIn('all'))).toEqual([
      [workItemUuid(2), ['sw-2', 'build-2', 'review-2']],
      [workItemUuid(1), ['sw-1', 'build-1', 'answer-1']],
      [workItemUuid(3), ['sw-3', 'build-3']],
      [workItemUuid(4), ['sw-4', 'build-4', 'review-4']],
      [workItemUuid(9), ['other-9']],
      [null, ['writer']],
    ]);
  });

  it('shows one row for a step that ran more than once, with its ended sessions as attempts, newest first', () => {
    const open = groupsIn('open');
    expect(attemptsOf(open, 3, 'build-3')).toEqual([['build-3b', 2], ['build-3a', 1]]);
    expect(attemptsOf(open, 2, 'review-2')).toEqual([['review-2a', 1]]);
    expect(attemptsOf(open, 2, 'build-2')).toEqual([]);
  });

  it('heads a step with its newest ended session in Ended, and keeps the older ones as its attempts', () => {
    const groups = groupsIn('ended');
    expect(shape(groups)).toEqual([
      [workItemUuid(2), ['review-2a']],
      [workItemUuid(1), ['sw-1']],
      [workItemUuid(3), ['build-3b']],
      [workItemUuid(4), ['sw-4', 'build-4', 'review-4']],
    ]);
    expect(attemptsOf(groups, 3, 'build-3b')).toEqual([['build-3a', 1]]);
    expect(attemptsOf(groups, 2, 'review-2a')).toEqual([]);
  });

  it('counts both ways: each view holds as many agents as its pill counts', () => {
    const counts = viewCounts(agentsList(sessions, ALL));
    expect(counts).toEqual({ open: 9, ended: 7, all: 16 });
    for (const view of AGENTS_VIEWS) {
      const held = groupsIn(view).flatMap(candidate => candidate.rows)
        .flatMap(row => [row.agent, ...row.attempts.map(attempt => attempt.agent)])
        .filter(row => VIEW_GROUPS[view].includes(row.group));
      expect([view, held.length]).toEqual([view, counts[view]]);
    }
  });

  it('loses nothing: every agent the state groups show in a view is a row or an attempt there, once', () => {
    const list = agentsList(sessions, ALL);
    for (const view of AGENTS_VIEWS) {
      const before = VIEW_GROUPS[view].flatMap(state => ids(list.groups[state]));
      const after = groupsIn(view).flatMap(candidate => candidate.rows)
        .flatMap(row => [row.agent.session_id, ...row.attempts.map(attempt => attempt.agent.session_id)]);
      expect(new Set(after).size).toBe(after.length);
      expect(before.filter(id => !after.includes(id))).toEqual([]);
    }
  });

  it('never hides a live session: an older Build that still waits keeps its own row above the newer one', () => {
    const live = [
      agent('build-5a', workItemUuid(5), { group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(9) }),
      agent('build-5', workItemUuid(5)),
      ended('build-5x', 5),
    ];
    const items = buildEntries(snapshot({ sessions: live, work_items: [workItem(5, { session_ids: ['build-5x', 'build-5a', 'build-5'] })] }), NOW);
    for (const view of ['open', 'all'] as const) {
      const [only] = workItemGroups(live, items, ALL, view);
      expect(only.rows.map(row => [row.agent.session_id, row.attempts.map(attempt => attempt.agent.session_id)]))
        .toEqual([['build-5a', []], ['build-5', ['build-5x']]]);
    }
  });

  it('shows one Build row for a Build that ran twice, and the ended one as the row in Ended', () => {
    const twice = [ended('build-6a', 6), agent('build-6', workItemUuid(6))];
    const items = buildEntries(snapshot({ sessions: twice, work_items: [workItem(6, { session_ids: ['build-6a', 'build-6'] })] }), NOW);
    const [open] = workItemGroups(twice, items, ALL, 'open');
    expect(open.rows).toHaveLength(1);
    expect(open.rows[0].agent.session_id).toBe('build-6');
    expect(open.rows[0].attempts.map(attempt => [attempt.agent.session_id, attempt.number])).toEqual([['build-6a', 1]]);
    const [past] = workItemGroups(twice, items, ALL, 'ended');
    expect(past.rows.map(row => [row.agent.session_id, row.attempts])).toEqual([['build-6a', []]]);
  });

  it('filters as the pills count: a harness filter drops another harness\'s attempt and keeps the attempt\'s number', () => {
    const codex = groupsIn('open', { work_item_id: null, harness: 'codex_engine' });
    expect(shape(codex)).toEqual([[workItemUuid(3), ['build-3']]]);
    expect(attemptsOf(codex, 3, 'build-3')).toEqual([['build-3a', 1]]);
    /* Claude Code's only Build on work item 3 has ended, so Open shows no Build row and no attempt. */
    expect(shape(groupsIn('open', { work_item_id: workItemUuid(3), harness: 'claude_code' }))).toEqual([[workItemUuid(3), ['sw-3']]]);
    expect(shape(groupsIn('open', { work_item_id: workItemUuid(1), harness: null }))).toEqual([[workItemUuid(1), ['build-1', 'answer-1']]]);
  });

  it('lets a revealed agent through the filters', () => {
    expect(shape(groupsIn('open', { work_item_id: workItemUuid(1), harness: null }, 'writer')))
      .toEqual([[workItemUuid(1), ['build-1', 'answer-1']], [null, ['writer']]]);
  });

  it('gives an unlisted work item and the agents with no work item a group with no entry and no step', () => {
    const [unlisted, none] = groupsIn('open').slice(-2);
    expect([unlisted.workItemId, unlisted.entry, unlisted.rows[0].step]).toEqual([workItemUuid(9), null, null]);
    expect([none.workItemId, none.entry, none.rows[0].step]).toEqual([null, null, null]);
  });

  it('names the head\'s own step, Signed off for a step the work item left behind, and nothing for an agent outside the flow', () => {
    const steps = (view: AgentsView, item: number) => group(groupsIn(view), item).rows.map(row => [row.agent.session_id, row.step]);
    expect(steps('all', 1)).toEqual([['sw-1', { kind: 'signed_off' }], ['build-1', { kind: 'step', step: 'plan' }], ['answer-1', null]]);
    expect(steps('open', 2)).toEqual([
      ['sw-2', { kind: 'signed_off' }], ['build-2', { kind: 'signed_off' }], ['review-2', { kind: 'step', step: 'fix_plan' }],
    ]);
    /* A done work item has left every step behind. */
    expect(steps('all', 4).map(([, step]) => step)).toEqual([{ kind: 'signed_off' }, { kind: 'signed_off' }, { kind: 'signed_off' }]);
    /* Review's earlier session is no step's newest and sits at the current step, so it names none. */
    expect(steps('ended', 2)).toEqual([['review-2a', null]]);
  });

  it('names a stop the skill declares while it waits, and no step once the user approves it', () => {
    const row = agent('build-8', workItemUuid(8), { stage_steps: [
      { id: 'plan', label: null, kind: 'stop' }, { id: 'ux', label: 'Design', kind: 'stop' }, { id: 'risks', label: 'Risks', kind: 'work' },
    ] });
    const step = (agentStep: string, fields: Partial<InboxAgent> = {}, asks = snapshot().open_asks) => {
      const item = workItem(8, { flow_step: 'build', agent_step: agentStep, session_ids: ['build-8'] });
      const rows = [{ ...row, ...fields }];
      return workItemGroups(rows, buildEntries(snapshot({ sessions: rows, work_items: [item], open_asks: asks }), NOW), ALL, 'open')[0].rows[0].step;
    };
    const stop = ask('q1', { kind: 'skill_stop', skill_step_id: 'ux', session_id: 'build-8', work_item_id: workItemUuid(8) });
    expect(step('ux', { group: 'needs_you', state: 'needs_you' }, [stop])).toEqual({ kind: 'step', step: 'ux', label: 'Design' });
    for (const fields of [{}, { group: 'stopped', state: 'stopped' }] as const) {
      expect(step('ux', { ...fields, approved_stops: ['ux'] })).toBeNull();
      expect(step('ux', fields)).toEqual({ kind: 'step', step: 'ux', label: 'Design' });
    }
    expect(step('risks')).toEqual({ kind: 'step', step: 'risks', label: 'Risks' });
  });

  it('lists a general work item\'s Plan and then its Answer, and names the Answer\'s step as any other step\'s', () => {
    const rows = [
      agent('answer-5', workItemUuid(5), { flow_agent: 'answer', name: 'answer', harness: 'anton', state_since: minutesAgo(3) }),
      agent('sw-5', workItemUuid(5), { ...startWork, group: 'idle', state: 'idle', line_code: 'idle' }),
    ];
    const steps = (fields: Partial<InboxWorkItem>) => {
      const item = workItem(5, { work_kind: 'general', flow_step: 'answer', agent_step: 'answer', session_ids: ['sw-5', 'answer-5'], ...fields });
      const [only] = workItemGroups(rows, buildEntries(snapshot({ sessions: rows, work_items: [item] }), NOW), ALL, 'open');
      return only.rows.map(row => [row.agent.session_id, row.step]);
    };
    expect(steps({})).toEqual([['sw-5', { kind: 'signed_off' }], ['answer-5', { kind: 'step', step: 'answer' }]]);
    expect(steps({ state: 'done', agent_step: null })).toEqual([['sw-5', { kind: 'signed_off' }], ['answer-5', { kind: 'signed_off' }]]);
    /* A work item stored at the Picks step, which no agent has any more, names the agent's first step. */
    expect(steps({ agent_step: 'picks' }).at(-1)).toEqual(['answer-5', { kind: 'step', step: 'answer' }]);
  });

  it.each([false, true])('keeps Plan signed off while Build waits after No ticket (linked: %s)', linked => {
    const plan = agent('sw-5', workItemUuid(5), { ...startWork, group: 'idle', state: 'idle', line_code: 'idle' });
    const item = workItem(5, { flow_step: 'start_work', agent_step: 'create_ticket', session_ids: [plan.session_id],
      no_ticket_at: new Date(NOW).toISOString(), no_ticket_by: 'owner',
      sources: linked ? [{ provider: 'linear', ref: 'NW-22', url: 'https://linear.app/northwind/issue/NW-22' }] : [] });
    const entries = buildEntries(snapshot({ sessions: [plan], work_items: [item] }), NOW);
    expect(entries[0].progress.step).toBeNull();
    expect(workItemGroups([plan], entries, ALL, 'open')[0].rows[0].step).toEqual({ kind: 'signed_off' });
  });

  it("reads Sent back for a Build whose redo waits on Start from Review's hand-off, and Signed off once that redo is gone", () => {
    const rows = [agent('build-6', workItemUuid(6), { group: 'idle', state: 'idle', line_code: 'idle' }),
      agent('review-6', workItemUuid(6), { ...review, group: 'idle', state: 'idle', line_code: 'idle' })];
    const redo = ask('r1', { kind: 'next_agent', session_id: 'review-6', work_item_id: workItemUuid(6),
      proposal: { harness: 'claude_code', effort: 'high', flow_agent: 'build', launch_mode: 'own_login', model: null, ultracode: false,
        start_line: 'Build it again.', proposed_by_session_id: null, proposed_by_name: null },
      handoff: { kind: 'next', flow_agent: 'review', report_written: true, sent_back: 'waits' } });
    const buildStep = (asks: FactoryAsk[]) => {
      const item = workItem(6, { flow_step: 'review', agent_step: 'pass', session_ids: ['build-6', 'review-6'] });
      const [only] = workItemGroups(rows, buildEntries(snapshot({ sessions: rows, work_items: [item], open_asks: asks }), NOW), ALL, 'open');
      return only.rows.find(row => row.agent.session_id === 'build-6')?.step;
    };
    expect(buildStep([redo])).toEqual({ kind: 'sent_back' });
    expect(buildStep([])).toEqual({ kind: 'signed_off' });
  });

  it('reads Sent back for a Review that sent Build back, until Review runs again', () => {
    const rows = [
      agent('sw-6', workItemUuid(6), { ...startWork, group: 'idle', state: 'idle', line_code: 'idle' }),
      ended('build-6a', 6),
      agent('build-6', workItemUuid(6)),
      agent('review-6', workItemUuid(6), { ...review, group: 'idle', state: 'idle', line_code: 'idle' }),
    ];
    const steps = (fields: Partial<InboxWorkItem>) => {
      const item = workItem(6, { flow_step: 'build', agent_step: 'code', session_ids: ['sw-6', 'build-6a', 'build-6', 'review-6'], ...fields });
      const [only] = workItemGroups(rows, buildEntries(snapshot({ sessions: rows, work_items: [item] }), NOW), ALL, 'open');
      return only.rows.map(row => [row.agent.session_id, row.step]);
    };
    expect(steps({})).toEqual([
      ['sw-6', { kind: 'signed_off' }], ['build-6', { kind: 'step', step: 'code' }], ['review-6', { kind: 'sent_back' }],
    ]);
    /* A Build stored at the Picks step names Plan, its first step. */
    expect(steps({ agent_step: 'picks' })[1]).toEqual(['build-6', { kind: 'step', step: 'plan' }]);
    /* Once the work item reaches Review again, the earlier Review is at the current step and names none. */
    expect(steps({ flow_step: 'review', agent_step: 'fix_plan' }).at(-1)).toEqual(['review-6', { kind: 'step', step: 'fix_plan' }]);
    expect(steps({ state: 'done', flow_step: 'build', agent_step: null }).at(-1)).toEqual(['review-6', { kind: 'signed_off' }]);
  });

  it('gives each part of a split Build its own row: a finished part is never an earlier attempt, and attempts count without the parts', () => {
    const part = (label: string, sessionId: string, state: WorkItemPart['state'], agentStep: string | null): WorkItemPart => ({
      label, behavior: '', repository_ids: [], low_hours: 1, high_hours: 2, session_id: sessionId, branch: null, ticket_ref: null, state,
      agent_step: agentStep, failure: null,
    });
    const rows = [
      ended('build-7x', 7),
      agent('build-7', workItemUuid(7), { group: 'idle', state: 'idle', line_code: 'idle' }),
      ended('part-a', 7),
      agent('part-b', workItemUuid(7)),
    ];
    const item = workItem(7, {
      flow_step: 'build', agent_step: 'code', session_ids: ['build-7x', 'build-7', 'part-a', 'part-b'],
      parts: [part('a', 'part-a', 'done', null), part('b', 'part-b', 'running', 'code')],
    });
    const items = buildEntries(snapshot({ sessions: rows, work_items: [item] }), NOW);
    const shapeIn = (view: AgentsView) => workItemGroups(rows, items, ALL, view)[0].rows
      .map(row => [row.agent.session_id, row.attempts.map(attempt => [attempt.agent.session_id, attempt.number])]);
    expect(shapeIn('open')).toEqual([['build-7', [['build-7x', 1]]], ['part-b', []]]);
    expect(shapeIn('all')).toEqual([['build-7', [['build-7x', 1]]], ['part-a', []], ['part-b', []]]);
    expect(shapeIn('ended')).toEqual([['build-7x', []], ['part-a', []]]);
    /* Each view still holds as many agents as its pill counts. */
    const counts = viewCounts(agentsList(rows, ALL));
    for (const view of AGENTS_VIEWS) {
      const held = workItemGroups(rows, items, ALL, view).flatMap(group => group.rows)
        .flatMap(row => [row.agent, ...row.attempts.map(attempt => attempt.agent)]).filter(row => VIEW_GROUPS[view].includes(row.group));
      expect([view, held.length]).toEqual([view, counts[view]]);
    }
  });
});

describe('askBySession', () => {
  /* The ask each agent's row names, by ID, whichever order the asks come in. */
  const named = (...asks: FactoryAsk[]) => {
    const forward = Object.fromEntries([...askBySession(asks)].map(([session, first]) => [session, first.ask_id]));
    const backward = Object.fromEntries([...askBySession([...asks].reverse())].map(([session, first]) => [session, first.ask_id]));
    expect(backward).toEqual(forward);
    return forward;
  };

  it('names the ask each agent has waited on longest', () => {
    expect(named(
      ask('new', { session_id: 'n1', opened_at: minutesAgo(2) }), ask('old', { session_id: 'n1', opened_at: minutesAgo(9) }),
      ask('mid', { session_id: 'n1', opened_at: minutesAgo(5) }), ask('other', { session_id: 'w1', opened_at: minutesAgo(1) }),
    )).toEqual({ n1: 'old', w1: 'other' });
  });

  it('names an ask that holds the agent before an older one that does not', () => {
    const held = ask('held', { session_id: 'n1', opened_at: minutesAgo(2) });
    const older = { session_id: 'n1', opened_at: minutesAgo(40) };
    expect(named(ask('page', { ...older, kind: 'question', page_id: 'page-7' }), held)).toEqual({ n1: 'held' });
    expect(named(ask('ahead', { ...older, kind: 'reaches_people', source: 'sidecar' }), held)).toEqual({ n1: 'held' });
    expect(named(ask('change', { ...older, kind: 'work_item_change' }), held)).toEqual({ n1: 'held' });
  });

  it('names an ask that does not hold the agent when it has no other', () => {
    expect(named(
      ask('page', { session_id: 'n1', kind: 'question', page_id: 'page-7', opened_at: minutesAgo(3) }),
      ask('change', { session_id: 'n1', kind: 'work_item_change', opened_at: minutesAgo(8) }),
    )).toEqual({ n1: 'change' });
  });

  it('counts the wait on a kept ask from when the original opened', () => {
    const kept = keptAsk('kept', { original_opened_at: minutesAgo(30) }, { session_id: 'n1', opened_at: minutesAgo(1) });
    const change = ask('change', { session_id: 'n1', kind: 'work_item_change', opened_at: minutesAgo(10) });
    expect(named(kept, change)).toEqual({ n1: 'kept' });
    expect(named(kept, { ...change, opened_at: minutesAgo(45) })).toEqual({ n1: 'change' });
  });

  it('leaves out closed asks and asks with no agent', () => {
    expect(named(
      ask('open', { session_id: 'n1', opened_at: minutesAgo(1) }), ask('answered', { session_id: 'n1', state: 'answered', opened_at: minutesAgo(9) }),
      ask('withdrawn', { session_id: 'w1', state: 'withdrawn' }), ask('expired', { session_id: 'w1', state: 'expired' }),
      ask('nobody', { session_id: null }),
    )).toEqual({ n1: 'open' });
  });
});

describe('agentsLoad', () => {
  const load = [
    agent('coord', null, { flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you' }),
    agent('c1', workItemUuid(1), { group: 'needs_you', state: 'needs_you' }),
    agent('c2', workItemUuid(2), { group: 'needs_you', state: 'needs_you' }),
    agent('x1', workItemUuid(1), { group: 'working', harness: 'codex_engine' }),
    agent('x2', workItemUuid(2), { group: 'working', harness: 'codex_engine' }),
    agent('i1', workItemUuid(1), { group: 'idle', state: 'idle' }),
    agent('a1', workItemUuid(2), { group: 'idle', state: 'idle', harness: 'anton' }),
    agent('e1', workItemUuid(2), { group: 'ended', state: 'done' }),
  ];

  it('counts what runs and what waits, without the coordinator, as the side bar does', () => {
    const card = agentsLoad(load);
    expect(card.running).toBe(4);
    expect(card.running).toBe(countActiveAgents(load));
    expect(card.waiting).toBe(2);
  });

  it('gives Claude Code, Codex and Anton a line each, which add up to the headline', () => {
    const card = agentsLoad(load);
    expect(card.harnesses).toEqual([
      { harness: 'claude_code', running: 2, waiting: 2 },
      { harness: 'codex_engine', running: 2, waiting: 0 },
      { harness: 'anton', running: 0, waiting: 0 },
    ]);
    expect(card.harnesses.reduce((sum, line) => sum + line.running, 0)).toBe(card.running);
  });

  it('counts a working Anton agent on its own line, so the lines still add up to the headline', () => {
    const rows = [...load, agent('a2', workItemUuid(1), { group: 'needs_you', state: 'needs_you', harness: 'anton' })];
    const card = agentsLoad(rows);
    expect(card.running).toBe(5);
    expect(card.running).toBe(countActiveAgents(rows));
    expect(card.harnesses.find(line => line.harness === 'anton')).toEqual({ harness: 'anton', running: 1, waiting: 1 });
    expect(card.harnesses.reduce((sum, line) => sum + line.running, 0)).toBe(card.running);
  });

  it('lists a user\'s own Codex sign-in only while it runs an agent', () => {
    expect(agentsLoad(load).harnesses.map(line => line.harness)).not.toContain('codex_tab');
    const tab = agentsLoad([...load, agent('t1', workItemUuid(1), { group: 'working', harness: 'codex_tab' })]);
    expect(tab.harnesses.map(line => line.harness)).toEqual(['claude_code', 'codex_engine', 'codex_tab', 'anton']);
    expect(tab.harnesses.find(line => line.harness === 'codex_tab')).toEqual({ harness: 'codex_tab', running: 1, waiting: 0 });
    expect(tab.running).toBe(5);
  });

  it('keeps all three lines at none running with no agent', () => {
    expect(agentsLoad([])).toEqual({ running: 0, waiting: 0, harnesses: [
      { harness: 'claude_code', running: 0, waiting: 0 }, { harness: 'codex_engine', running: 0, waiting: 0 },
      { harness: 'anton', running: 0, waiting: 0 },
    ] });
  });
});

describe('sessions in the Agents list', () => {
  const ID = workItemUuid(1);
  const tree = (sessions: InboxAgent[], view: AgentsView) => workItemGroups(sessions, buildEntries(snapshot({
    work_items: [workItem(1, { state: 'in_progress', work_kind: 'feature', flow_step: 'build' })], sessions,
  }), NOW), ALL, view).flatMap(group => group.rows)
    .map(row => [row.agent.session_id, row.place?.level ?? 0, row.kept ?? false, row.namesParent ? row.parent?.session_id : null]);
  const plan = agent('plan', ID, { flow_agent: 'start_work', group: 'ended', state: 'done' });
  const build = agent('build', ID, { flow_agent: 'build', group: 'working', state: 'working' });

  it('nests each session under the agent it was started from', () => {
    expect(tree([build, sessionOf('build', ID, [1]), sessionOf('s1', ID, [1, 2]), sessionOf('build', ID, [3])], 'open')).toEqual([
      ['build', 0, false, null], ['s1', 1, false, null], ['s2', 2, false, null], ['s3', 1, false, null],
    ]);
  });

  it('keeps an ended agent over a session that is open, and drops it once the session ends', () => {
    expect(tree([plan, build, sessionOf('plan', ID, [1])], 'open')).toEqual([['plan', 0, true, null], ['s1', 1, false, null], ['build', 0, false, null]]);
    expect(tree([plan, build, sessionOf('plan', ID, [1], { group: 'ended', state: 'done' })], 'open')).toEqual([['build', 0, false, null]]);
  });

  it('keeps an ended session over an open one it started', () => {
    expect(tree([build, sessionOf('build', ID, [1], { group: 'ended', state: 'done' }), sessionOf('s1', ID, [1, 2])], 'open')).toEqual([
      ['build', 0, false, null], ['s1', 1, true, null], ['s2', 2, false, null],
    ]);
  });

  it('names the agent it started from past the fifth level, and when that agent is not listed', () => {
    const chain = Array.from({ length: 6 }, (_, at) => sessionOf(at === 0 ? 'build' : `s${at}`, ID, Array.from({ length: at + 1 }, (__, n) => n + 1)));
    expect(tree([build, ...chain], 'open').at(-1)).toEqual(['s6', 5, false, 's5']);
    expect(tree([build, sessionOf('build', ID, [1], { group: 'ended', state: 'done' })], 'ended')).toEqual([['s1', 0, false, 'build']]);
  });
});
