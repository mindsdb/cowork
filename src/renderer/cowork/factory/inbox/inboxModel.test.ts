import { describe, expect, it } from 'vitest';
import { agentsList } from '../agents/agentsModel';
import { MalformedBody } from '../health/parseHelpers';
import type { RuleItem } from '../asks/types';
import { agent, ask, fourGroups, minutesAgo, snapshot, workItem } from './inboxFixtures';
import {
  agentPageAsks, buildEntries, countUpdates, parseInboxSnapshot, sideBarGroups, terminalPrompts, workItemsTabs,
} from './inboxModel';

const titles = (entries: { item: { title: string } }[]) => entries.map(entry => entry.item.title);

describe('the side bar groups', () => {
  it('puts an open ask under Needs you, a running agent under In progress, a stopped one under Idle and a to-do under To-dos', () => {
    const groups = sideBarGroups(buildEntries(fourGroups()));
    expect(titles(groups.needs_you)).toEqual(['A asks']);
    expect(titles(groups.in_progress)).toEqual(['B runs']);
    expect(titles(groups.idle)).toEqual(['C stopped']);
    expect(titles(groups.todos)).toEqual(['D to-do']);
  });

  it('moves a work item to In progress once its ask is answered', () => {
    const answered = fourGroups();
    answered.open_asks = [];
    answered.sessions[0] = agent('a1', 'wi_1');
    const groups = sideBarGroups(buildEntries(answered));
    expect(groups.needs_you).toEqual([]);
    expect(titles(groups.in_progress)).toContain('A asks');
  });

  it('moves a work item from Needs you to Idle, once, when a quit withdraws its ask and interrupts its agents', () => {
    expect(titles(sideBarGroups(buildEntries(fourGroups())).needs_you)).toEqual(['A asks']);
    const reopened = fourGroups();
    reopened.sessions = reopened.sessions.map(row => row.group === 'stopped' ? row : agent(row.session_id, row.work_item_id, {
      state: 'interrupted', group: 'stopped', line_code: 'interrupted', state_since: minutesAgo(1),
    }));
    /* The withdrawn ask may still sit in the list until the next snapshot drops it. */
    for (const openAsks of [[ask('ask-a', { session_id: 'a1', state: 'withdrawn' })], []]) {
      const entries = buildEntries({ ...reopened, open_asks: openAsks });
      const groups = sideBarGroups(entries);
      expect(groups.needs_you).toEqual([]);
      expect(groups.in_progress).toEqual([]);
      expect(titles(groups.idle).sort()).toEqual(['A asks', 'B runs', 'C stopped']);
      expect(titles(groups.todos)).toEqual(['D to-do']);
      const shown = Object.values(groups).flat().map(entry => entry.item.id);
      expect(shown.sort()).toEqual(['wi_1', 'wi_2', 'wi_3', 'wi_4']);
      expect(workItemsTabs(entries).open.map(entry => entry.item.id).sort()).toEqual(['wi_1', 'wi_2', 'wi_3', 'wi_4']);
    }
  });

  it('keeps an entry whose only open card is a rule card, an outside-edit card or a change card out of Needs you', () => {
    const cards = fourGroups();
    cards.open_asks = ['rule_proposal', 'memory_change', 'work_item_change'].map(kind =>
      ask('card-' + kind, { kind: kind as never, work_item_id: 'wi_2' }));
    const groups = sideBarGroups(buildEntries(cards));
    expect(titles(groups.needs_you)).toEqual([]);
    /* A's agent still waits on its terminal, so A runs; neither card moves it. */
    expect(titles(groups.in_progress)).toEqual(['B runs', 'A asks']);
  });

  it("puts a work item under Needs you for its agent's request to end, while the agent's row stays where the sidecar puts it", () => {
    const closing = fourGroups();
    closing.open_asks = [ask('close-b', { kind: 'session_close', session_id: 'b1', summary: 'End Build?' })];
    const entries = buildEntries(closing);
    expect(titles(sideBarGroups(entries).needs_you)).toEqual(['B runs']);
    expect(entries.find(entry => entry.item.id === 'wi_2')?.asks.map(open => open.ask_id)).toEqual(['close-b']);
    /* The request holds no agent: the sidecar keeps b1 Working, and the Agents
       list reads its row's group. */
    const list = agentsList(closing.sessions, { work_item_id: null, harness: null });
    expect(list.groups.working.map(row => row.session_id)).toEqual(['b1']);
    expect(list.groups.needs_you.map(row => row.session_id)).toEqual(['a1']);
  });

  it("adds no entry for a Code mode task's ask, in a project or on a bare folder", () => {
    const code = snapshot({
      work_items: [workItem(1, { title: 'alpha work', project_id: 'alpha', session_ids: ['w1'] })],
      sessions: [agent('w1', 'wi_1'), agent('code-task', null, { harness: 'codex_engine' })],
      open_asks: [ask('code-ask', { session_id: 'code-task', project_id: 'alpha' }), ask('folder-ask', { session_id: 'folder-task' })],
    });
    const entries = buildEntries(code);
    expect(entries.map(entry => entry.item.title)).toEqual(['alpha work']);
    expect(entries[0].asks).toEqual([]);
    expect(sideBarGroups(entries).needs_you).toEqual([]);
  });

  it('marks an in-progress entry whose running agents all wait on their terminal', () => {
    const trust = snapshot({
      work_items: [workItem(1, { session_ids: ['t1'] }), workItem(2, { session_ids: ['t2', 'w2'] })],
      sessions: [agent('t1', 'wi_1', { state: 'waiting_on_trust', group: 'needs_you' }),
        agent('t2', 'wi_2', { state: 'waiting_on_trust', group: 'needs_you' }), agent('w2', 'wi_2')],
    });
    const [waiting, working] = buildEntries(trust);
    expect([waiting.standing, waiting.waitsInTerminal]).toEqual(['in_progress', true]);
    expect([working.standing, working.waitsInTerminal]).toEqual(['in_progress', false]);
  });

  it('puts an open to-do under To-dos whatever its state', () => {
    const todo = snapshot({ work_items: [workItem(1, { item_type: 'todo', state: 'in_progress' })] });
    expect(buildEntries(todo)[0].standing).toBe('todos');
  });

  it('shows three agents on one work item as one entry that lists all three', () => {
    const three = snapshot({
      work_items: [workItem(1, { session_ids: ['s1', 's2', 's3'] })],
      sessions: [agent('s1', 'wi_1'), agent('s2', 'wi_1', { state: 'idle', group: 'idle' }), agent('s3', 'wi_1', { state: 'stopped', group: 'stopped' })],
    });
    const entries = buildEntries(three);
    expect(entries).toHaveLength(1);
    expect(entries[0].agents.map(a => [a.session_id, a.state])).toEqual([['s1', 'working'], ['s2', 'idle'], ['s3', 'stopped']]);
    expect(entries[0].standing).toBe('in_progress');
  });

  it('orders Needs you by the oldest ask, In progress and Idle by the latest change, and To-dos by priority then due', () => {
    const many = snapshot({
      work_items: [
        workItem(1, { title: 'newer ask' }), workItem(2, { title: 'older ask' }),
        workItem(3, { title: 'changed first', session_ids: ['r3'], changed_seq: 10 }),
        workItem(4, { title: 'changed last', session_ids: ['r4'], changed_seq: 30 }),
        workItem(5, { title: 'no priority', state: 'draft', priority: 0 }),
        workItem(6, { title: 'low', state: 'draft', priority: 4 }),
        workItem(7, { title: 'urgent, no due', state: 'draft', priority: 1 }),
        workItem(8, { title: 'urgent, due soon', state: 'draft', priority: 1, due: '2026-12-05' }),
        workItem(9, { title: 'medium', state: 'draft', priority: 3 }),
      ],
      sessions: [agent('r3', 'wi_3'), agent('r4', 'wi_4')],
      open_asks: [ask('n', { work_item_id: 'wi_1', opened_at: minutesAgo(1) }), ask('o', { work_item_id: 'wi_2', opened_at: minutesAgo(5) })],
    });
    const groups = sideBarGroups(buildEntries(many));
    expect(titles(groups.needs_you)).toEqual(['older ask', 'newer ask']);
    expect(titles(groups.in_progress)).toEqual(['changed last', 'changed first']);
    expect(titles(groups.todos)).toEqual(['urgent, due soon', 'urgent, no due', 'medium', 'low', 'no priority']);
  });

  it('reorders To-dos when a priority changes', () => {
    const before = snapshot({ work_items: [workItem(1, { title: 'C', state: 'draft' }), workItem(2, { title: 'D', state: 'draft' })] });
    expect(titles(sideBarGroups(buildEntries(before)).todos)).toEqual(['C', 'D']);
    const after = snapshot({ work_items: [workItem(1, { title: 'C', state: 'draft' }), workItem(2, { title: 'D', state: 'draft', priority: 1 })] });
    expect(titles(sideBarGroups(buildEntries(after)).todos)).toEqual(['D', 'C']);
  });

  it('times each group from when the entry entered it', () => {
    const [asking, running, idle, todo] = buildEntries(fourGroups());
    expect(asking.since).toBe(minutesAgo(2));
    expect(running.since).toBe(minutesAgo(31));
    expect(idle.since).toBe(minutesAgo(90));
    expect(todo.since).toBe(minutesAgo(600));
  });

  it("keeps Idle since at the last agent's stop when the user edits the item", () => {
    const renamed = fourGroups();
    renamed.work_items[2] = workItem(3, { title: 'C renamed', session_ids: ['c1'], updated_at: minutesAgo(0) });
    expect(buildEntries(renamed)[2].since).toBe(minutesAgo(90));
  });
});

describe('the Work items tabs', () => {
  it('lists a done work item under Done and All but not under Open, and a dropped or combined one under Dropped or combined', () => {
    const closed = fourGroups();
    closed.work_items.push(workItem(5, { title: 'done', state: 'done' }), workItem(6, { title: 'dropped', state: 'dropped' }),
      workItem(7, { title: 'combined', state: 'combined' }));
    const tabs = workItemsTabs(buildEntries(closed));
    expect(titles(tabs.open)).toEqual(['A asks', 'B runs', 'C stopped', 'D to-do']);
    expect(titles(tabs.done)).toEqual(['done']);
    expect(titles(tabs.dropped)).toEqual(['dropped', 'combined']);
    expect(tabs.all).toHaveLength(7);
    expect(titles(sideBarGroups(buildEntries(closed)).in_progress)).not.toContain('done');
  });
});

describe('the snapshot', () => {
  it('reads a sidecar without work_items as no work items, and a malformed part as an error', () => {
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [], sessions: [] }).work_items).toEqual([]);
    expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: [{ id: 'wi_1' }] })).toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ as_of_seq: 3 })).toThrow(MalformedBody);
    const unknownGroup = { epoch: 1, as_of_seq: 3, sessions: [{ ...agent('s1', null), group: 'sleeping' }] };
    expect(() => parseInboxSnapshot(unknownGroup)).toThrow(MalformedBody);
  });

  it("keeps each agent row's harness it knows, the user's own Codex included, and reads another as none", () => {
    const harnesses = ['claude_code', 'codex_engine', 'codex_tab', 'anton', 'a_newer_harness'];
    const body = { epoch: 1, as_of_seq: 3, sessions: harnesses.map(harness => agent(harness, null, { harness: harness as never })) };
    expect(parseInboxSnapshot(body).sessions.map(row => row.harness)).toEqual(['claude_code', 'codex_engine', 'codex_tab', 'anton', null]);
  });

  it("reads an ask's proposal, and a proposal out of the contract's shape as an error", () => {
    const proposal = {
      flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Build work item 12.', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha',
    };
    const body = (fields: object) => ({ epoch: 1, as_of_seq: 3, open_asks: [ask('next', { kind: 'next_agent', proposal: { ...proposal, ...fields } as never })] });
    expect(parseInboxSnapshot(body({})).open_asks[0].proposal).toEqual(proposal);
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('plain')] }).open_asks[0].proposal).toBeNull();
    expect(() => parseInboxSnapshot(body({ start_line: undefined }))).toThrow(MalformedBody);
    expect(() => parseInboxSnapshot(body({ proposed_by_session_id: undefined }))).toThrow(MalformedBody);
  });

  it.each([
    { parts: undefined }, { parts: [null] }, { repositories: [null] }, { prs: [{}] },
    { sources: [{ ref: 'design', url: {} }] }, { origin: { url: {} } }, { combined_from: {} },
    { session_ids: [1] }, { agent_step: {} }, { project_id: null },
  ])('rejects a partial work-item body before rendering its fields (%j)', fields => {
    const body = { ...fourGroups(), work_items: [{ ...workItem(1), ...fields }] };
    expect(() => parseInboxSnapshot(body)).toThrow(MalformedBody);
  });

  const question = { text: 'Which parser?', options: [{ label: 'peg', description: null }], multi_select: false, is_other: true };
  it.each([
    { answerable_in: null }, { questions: [null] },
    { grant: { type: 'command', command: 'pnpm test', hosts: [] } },
    { questions: [{ ...question, is_other: 'false' }] }, { questions: [{ ...question, is_other: undefined }] },
    { questions: [{ ...question, multi_select: 0 }] }, { questions: [{ ...question, options: ['peg'] }] },
    { questions: [{ ...question, options: [{ label: 'peg', description: 1 }] }] }, { questions: [{ ...question, options: [{ description: null }] }] },
  ])('rejects a partial ask before rendering its card (%j)', fields => {
    const body = { ...fourGroups(), open_asks: [{ ...ask('one'), ...fields }] };
    expect(() => parseInboxSnapshot(body)).toThrow(MalformedBody);
  });

  it("reads a page question's page, line and key, and rejects a line or page field out of shape", () => {
    const page = { page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' };
    const read = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...ask('pq', { kind: 'question' }), ...page, ...fields }] })
      .open_asks[0];
    expect(read({})).toMatchObject(page);
    expect(read({ line: null, page_title: null })).toMatchObject({ line: null, page_title: null });
    for (const fields of [{ line: 0 }, { line: -1 }, { line: 1.5 }, { line: '9' }, { page_id: 7 }, { item_key: {} }, { page_title: 1 }]) {
      expect(() => read(fields), JSON.stringify(fields)).toThrow(MalformedBody);
    }
  });

  it("reads a next-agent ask's engine setting and agent folder, and either out of its shape as an error", () => {
    const parsed = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...ask('one'), ...fields }] }).open_asks[0];
    expect(parsed({ permission: { engine_mode: 'workspace', skips_asks: true }, agent_folder: { path: '/work/alpha', base_ref: 'main' } }))
      .toMatchObject({ permission: { engine_mode: 'workspace', skips_asks: true }, agent_folder: { path: '/work/alpha', base_ref: 'main' } });
    expect(parsed({ agent_folder: { path: '/work/notes', base_ref: null } }).agent_folder).toEqual({ path: '/work/notes', base_ref: null });
    expect(parsed({ agent_folder: { path: null, base_ref: null } }).agent_folder).toEqual({ path: null, base_ref: null });
    expect(parsed({ permission: null, agent_folder: null })).toMatchObject({ permission: null, agent_folder: null });
    expect(() => parsed({ agent_folder: { path: 7, base_ref: null } })).toThrow(MalformedBody);
    expect(() => parsed({ agent_folder: { path: '/work/alpha', base_ref: 7 } })).toThrow(MalformedBody);
    expect(() => parsed({ agent_folder: { path: null, base_ref: 'main' } })).toThrow(MalformedBody);
    expect(() => parsed({ agent_folder: { path: '/work/alpha' } })).toThrow(MalformedBody);
    expect(() => parsed({ agent_folder: { } })).toThrow(MalformedBody);
    expect(() => parsed({ permission: { engine_mode: 'workspace' } })).toThrow(MalformedBody);
  });

  it('carries each ask’s source, and reads a missing, malformed or unknown one as none', () => {
    const question = { text: 'Which parser?', multi_select: false, is_other: false,
      options: [{ label: 'peg', description: 'Parses in one pass' }, { label: 'lalr', description: null }] };
    const parsed = parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [
      ask('engine', { kind: 'question', source: 'engine', harness: 'codex_engine', questions: [question] }),
      ask('mcp', { source: 'mcp' }),
      { ...ask('legacy'), source: undefined },
      { ...ask('drifted'), source: 7 },
      { ...ask('newer'), source: 'a_newer_producer' },
    ], recent_expired_asks: [ask('expired', { kind: 'question', state: 'expired', source: 'mcp' })] });
    expect(parsed.open_asks.map(row => [row.ask_id, row.source])).toEqual([
      ['engine', 'engine'], ['mcp', 'mcp'], ['legacy', null], ['drifted', null], ['newer', null],
    ]);
    expect(parsed.open_asks[0].questions).toEqual([question]);
    expect(parsed.recent_expired_asks?.[0].source).toBe('mcp');
  });

  it("reads an Anton ask's chat, question and option values, and any of them out of shape as an error", () => {
    const question = { text: 'Which database?', multi_select: false, is_other: true, options: [
      { label: 'Postgres', description: 'primary', value: 'pg' }, { label: 'MySQL', description: null, value: null },
    ] };
    const read = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...ask('anton', {
      kind: 'question', source: 'anton_stream', harness: 'anton', questions: [question] }), conversation_id: 'conv-1', question_id: 'ask:1', ...fields }] })
      .open_asks[0];
    const parsed = read({});
    expect(parsed).toMatchObject({ conversation_id: 'conv-1', question_id: 'ask:1', source: 'anton_stream' });
    expect(parsed.questions[0].options).toEqual([
      { label: 'Postgres', description: 'primary', value: 'pg' }, { label: 'MySQL', description: null },
    ]);
    expect(read({ conversation_id: null, question_id: undefined })).toMatchObject({ conversation_id: null });
    for (const fields of [{ conversation_id: 7 }, { question_id: {} },
      { questions: [{ ...question, options: [{ label: 'Postgres', description: null, value: 1 }] }] }]) {
      expect(() => read(fields), JSON.stringify(fields)).toThrow(MalformedBody);
    }
  });

  it("reads an Anton agent's row with its harness, and the line for a deleted chat", () => {
    const rows = parseInboxSnapshot({ ...fourGroups(), sessions: [
      agent('conv-1', 'wi_1', { harness: 'anton', state: 'done', group: 'ended', line_code: 'chat_deleted' }),
      { ...agent('later', 'wi_2'), harness: 'a_newer_harness' },
    ] }).sessions;
    expect(rows.map(row => [row.harness, row.line_code])).toEqual([['anton', 'chat_deleted'], [null, 'working']]);
  });

  it("reads an ask's terminal reason, and a reason a newer sidecar adds as none", () => {
    const reason = (value: unknown) => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...ask('one'), terminal_reason: value }] })
      .open_asks[0].terminal_reason;
    expect(reason('still_asks')).toBe('still_asks');
    expect(reason('tab_closed')).toBeNull();
    expect(reason(null)).toBeNull();
    expect(reason(undefined)).toBeNull();
    expect(() => reason(1)).toThrow(MalformedBody);
  });

  it('counts the entries a held list would change, add or drop', () => {
    const held = buildEntries(fourGroups());
    const latest = fourGroups();
    latest.open_asks.push(ask('new', { work_item_id: 'wi_2' }));
    latest.work_items = latest.work_items.filter(item => item.id !== 'wi_4');
    latest.work_items.push(workItem(9));
    expect(countUpdates(held, buildEntries(latest))).toBe(3);
    expect(countUpdates(held, buildEntries(fourGroups()))).toBe(0);
  });

  it('counts a work item that closes, but not a change to one that was already closed', () => {
    const before = fourGroups();
    before.work_items.push(workItem(5, { title: 'E done', state: 'done' }));
    const after = fourGroups();
    after.work_items[1] = workItem(2, { title: 'B runs', session_ids: ['b1'], state: 'done' });
    after.work_items.push(workItem(5, { title: 'E done, renamed', state: 'done' }));
    expect(countUpdates(buildEntries(before), buildEntries(after))).toBe(1);
  });
});

it('joins an existing outside edit when a project gains its first open item', () => {
  const open = ask('mem1', { kind: 'memory_change', memory_change: {
    slot: 'rules', scope: 'project', external_version_id: '2', diff: '', initial_snapshot: false,
  } });
  const store = { epoch: 1, as_of_seq: 38, open_asks: [open] };
  expect(buildEntries(parseInboxSnapshot(store))).toEqual([]);
  const entries = buildEntries(parseInboxSnapshot({ ...store, work_items: [
    workItem(1), workItem(2, { project_id: 'other' }), workItem(3, { state: 'done' }),
  ] }));
  expect(entries.map(row => row.hasOutsideEdit)).toEqual([true, false, false]);
  expect(entries[0]).toMatchObject({ standing: 'idle', ruleCount: 0, asks: [] });
  expect(() => parseInboxSnapshot({ ...store, open_asks: [{ ...open,
    memory_change: { ...open.memory_change, external_version_id: '' } }] })).toThrow(MalformedBody);
});

it('reads a repository fact on a rule card and an outside edit of a repository, open or recently saved', () => {
  const fact: RuleItem = {
    slot: 'lessons', text: 'Run the tests with make test.', rule_kind: null, quote: null, quote_turn_id: null,
    scope: 'repository', repo: 'github.com/example-org/svc', repo_name: 'svc', command: 'make test', evidence_seq: 56,
    replaces: null, learned_by_anton: false,
  };
  const card = ask('rule-1', { kind: 'rule_proposal', rules: [fact] });
  const change = ask('mem-1', { kind: 'memory_change', memory_change: {
    slot: 'lessons', scope: 'repository', repo: 'github.com/example-org/svc', external_version_id: '3', diff: '+a line',
    initial_snapshot: false,
  } });
  const store = { epoch: 1, as_of_seq: 90, open_asks: [card, change], recent_rule_saves: [card], work_items: [workItem(1)] };
  const parsed = parseInboxSnapshot(store);
  expect(parsed.open_asks.map(row => row.ask_id)).toEqual(['rule-1', 'mem-1']);
  expect(parsed.recent_rule_saves).toHaveLength(1);
  expect(buildEntries(parsed)[0].hasOutsideEdit).toBe(true);
  expect(() => parseInboxSnapshot({ ...store, open_asks: [ask('rule-2', { kind: 'rule_proposal',
    rules: [{ ...fact, evidence_seq: 'fifty-six' } as unknown as RuleItem] })] })).toThrow(MalformedBody);
  expect(() => parseInboxSnapshot({ ...store, open_asks: [ask('rule-3', { kind: 'rule_proposal',
    rules: [{ ...fact, scope: 'team' } as unknown as RuleItem] })] })).toThrow(MalformedBody);
});

describe("the asks only a Claude Code agent's Terminal shows", () => {
  const build = agent('b1', 'wi_2');
  const scope = { projectId: 'p1', workItemId: 'wi_2', epoch: 1, agent: (id: string) => (id === 'b1' ? build : undefined) };
  const own = (askId: string, fields: Parameters<typeof ask>[1] = {}) =>
    ask(askId, { session_id: 'b1', work_item_id: 'wi_2', storeEpoch: 1, ...fields });
  const ids = (asks: ReturnType<typeof ask>[]) => terminalPrompts(asks, scope).map(row => row.ask_id);

  it('takes a permission ask, and a question or plan review only its Terminal can answer', () => {
    expect(ids([
      own('permission'),
      own('tab-question', { kind: 'question', answerable_in: ['tab'] }),
      own('plan', { kind: 'plan_review', answerable_in: ['tab'] }),
      own('inbox-question', { kind: 'question', answerable_in: ['inbox', 'tab'] }),
      own('agent-question', { kind: 'question', answerable_in: ['tab'], source: 'mcp', expiry_effect: 'no_answer' }),
      own('sign-off', { kind: 'sign_off', answerable_in: ['tab'] }),
    ])).toEqual(['permission', 'tab-question', 'plan']);
  });

  it("leaves out another store's, another project's, another work item's and another harness's asks", () => {
    expect(ids([
      own('older-store', { storeEpoch: 0 }),
      own('other-project', { project_id: 'p2' }),
      own('other-item', { work_item_id: 'wi_3' }),
      own('engine', { harness: 'codex_engine' }),
      own('kept'),
    ])).toEqual(['kept']);
  });

  it("reads the harness from the agent's row when the ask names none", () => {
    const codex = { ...scope, agent: (id: string) => (id === 'b1' ? { ...build, harness: 'codex_tab' as const } : undefined) };
    expect(terminalPrompts([own('permission')], codex)).toEqual([]);
  });
});

describe("the asks an agent's page shows above its Terminal", () => {
  const build = agent('b1', 'wi_2');
  const scope = { projectId: 'p1', workItemId: 'wi_2', epoch: 1, sessionId: 'b1', agent: build, terminalOnly: true };
  const own = (askId: string, fields: Parameters<typeof ask>[1] = {}) =>
    ask(askId, { session_id: 'b1', work_item_id: 'wi_2', storeEpoch: 1, opened_seq: 1, ...fields });
  const handoff = { kind: 'sign_off' as const, flow_agent: 'build' as const, report_written: true };
  const asks = [
    own('sign-off', { kind: 'sign_off', handoff }),
    own('permission'),
    own('agent-question', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer' }),
    own('page-question', { kind: 'question', page_id: 'pg_1' }),
    own('inbox-question', { kind: 'question', answerable_in: ['inbox', 'tab'] }),
    own('people', { kind: 'reaches_people' }),
    own('other-agent', { session_id: 'b2' }),
  ];

  it('puts its terminal prompts first, then its hand-offs and its own questions', () => {
    const { prompts, cards } = agentPageAsks(asks, scope);
    expect(prompts.map(row => row.ask_id)).toEqual(['permission']);
    expect(cards.map(row => row.ask_id)).toEqual(['permission', 'sign-off', 'agent-question', 'page-question']);
  });

  it("shows no terminal prompt or agent question on a page that isn't a hosted Claude Code agent's", () => {
    const { prompts, cards } = agentPageAsks(asks, { ...scope, terminalOnly: false });
    expect(prompts).toEqual([]);
    expect(cards.map(row => row.ask_id)).toEqual(['sign-off', 'page-question']);
  });

  it("shows no terminal prompt before the agent's row arrives", () => {
    expect(agentPageAsks(asks, { ...scope, agent: undefined }).prompts).toEqual([]);
  });
});
