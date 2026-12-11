import { describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { agentsList } from '../agents/agentsModel';
import { MalformedBody } from '../health/parseHelpers';
import type { RuleItem } from '../asks/types';
import { agent, ask, fourGroups, minutesAgo, NOW, snapshot, trustAndPermission, workItem } from './inboxFixtures';
import { reviewCountLabel, sideBarTime, stateLabel } from './inboxLabels';
import {
  agentPageAsks, buildEntries, countUpdates, parseInboxSnapshot, sideBarGroups, terminalPrompts, workItemsTabs, type InboxEntry,
} from './inboxModel';

const titles = (entries: { item: { title: string } }[]) => entries.map(entry => entry.item.title);
/* The agent whose wait sets an entry's time, or null when an ask or nothing does. */
const waitAgent = (entry: InboxEntry) => (entry.wait?.kind === 'agent' ? entry.wait.agent.session_id : null);
const inbox = sharedTranslator('factoryInbox');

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

  it.each(['rule_proposal', 'memory_change', 'work_item_change'])(
    'keeps an entry whose only open card is a %s card out of Needs you', kind => {
      const cards = fourGroups();
      /* A's ask was answered, so its agent works again. */
      cards.sessions[0] = agent('a1', 'wi_1');
      cards.open_asks = [ask('card', { kind: kind as never, work_item_id: 'wi_2' })];
      const groups = sideBarGroups(buildEntries(cards));
      expect(titles(groups.needs_you)).toEqual([]);
      expect(titles(groups.in_progress)).toEqual(['B runs', 'A asks']);
    });

  it("puts a work item under Needs you for its agent's request to end, while the agent's row stays where the sidecar puts it", () => {
    const closing = fourGroups();
    closing.open_asks.push(ask('close-b', { kind: 'session_close', session_id: 'b1', summary: 'End Build?' }));
    const entries = buildEntries(closing);
    expect(titles(sideBarGroups(entries).needs_you)).toEqual(['A asks', 'B runs']);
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

  it('lists a work item whose agent waits at the trust prompt under Needs you, above a newer ask, each with its own time', () => {
    const needsYou = sideBarGroups(buildEntries(trustAndPermission())).needs_you;
    expect(needsYou.map(entry => entry.item.number)).toEqual([13, 14]);
    expect(needsYou.map(entry => [entry.since, waitAgent(entry), entry.prompt?.session_id ?? null])).toEqual([
      [minutesAgo(5), 'trust-13', 'trust-13'], [minutesAgo(2), null, null],
    ]);
    expect(needsYou.map(entry => sideBarTime(inbox, entry, NOW, 'en'))).toEqual(['waiting in its terminal 5 min', 'waiting 2 min']);
    expect(needsYou.map(entry => stateLabel(inbox, entry, NOW, 'en'))).toEqual(['Needs you · 5 min', 'Needs you · 2 min']);
  });

  it('keeps a work item under Needs you while another of its agents works, and moves it on once the wait ends', () => {
    const both = trustAndPermission();
    both.work_items[0] = workItem(13, { session_ids: ['trust-13', 'build-13'] });
    both.sessions.push(agent('build-13', 'wi_13', { state_since: minutesAgo(25) }));
    const [waiting] = buildEntries(both);
    expect([waiting.standing, waiting.since, waiting.prompt?.session_id]).toEqual(['needs_you', minutesAgo(5), 'trust-13']);
    /* The user trusted the folder, and the agent works. */
    both.sessions[0] = agent('trust-13', 'wi_13', { state_since: minutesAgo(0) });
    const [running] = buildEntries(both);
    expect([running.standing, running.wait, running.prompt]).toEqual(['in_progress', null, null]);
    expect(sideBarTime(inbox, running, NOW, 'en')).toBe('running 25 min');
    expect(stateLabel(inbox, running, NOW, 'en')).toBe('In progress · 25 min');
    /* A stopped agent waits on no one, even one the trust prompt stopped. */
    both.sessions = both.sessions.map(row => row.work_item_id !== 'wi_13' ? row : agent(row.session_id, 'wi_13', {
      state: 'stopped', group: 'stopped', line_code: 'trust_not_accepted', state_since: minutesAgo(0),
    }));
    expect(buildEntries(both).map(entry => [entry.standing, entry.prompt])).toEqual([['idle', null], ['needs_you', null]]);
  });

  it('counts a held Needs you row as changed when the terminal prompt its line names changes', () => {
    const held = buildEntries(trustAndPermission());
    const approval = trustAndPermission();
    approval.sessions[0] = { ...approval.sessions[0], state: 'waiting_on_approval', line_code: 'waiting_on_approval' };
    expect(countUpdates(held, buildEntries(approval))).toBe(1);
  });

  it('takes the time and place of an entry with an open ask and an older terminal wait from the older wait, keeping the plain label', () => {
    const both = trustAndPermission();
    both.work_items[1] = workItem(14, { session_ids: ['build-14', 'trust-14'] });
    both.sessions.push(agent('trust-14', 'wi_14', {
      state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(9),
    }));
    const needsYou = sideBarGroups(buildEntries(both)).needs_you;
    expect(needsYou.map(entry => entry.item.number)).toEqual([14, 13]);
    expect([needsYou[0].since, waitAgent(needsYou[0]), needsYou[0].prompt]).toEqual([minutesAgo(9), 'trust-14', null]);
    expect(sideBarTime(inbox, needsYou[0], NOW, 'en')).toBe('waiting 9 min');
  });

  it('takes the time of an entry with an open ask and a newer terminal wait from its oldest ask', () => {
    const both = trustAndPermission();
    both.work_items[1] = workItem(14, { session_ids: ['build-14', 'trust-14'] });
    both.sessions.push(agent('trust-14', 'wi_14', {
      state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(1),
    }));
    const [, entry] = buildEntries(both);
    expect([entry.since, entry.wait?.kind, waitAgent(entry)]).toEqual([minutesAgo(2), 'ask', null]);
  });

  it("times an entry from its ask, not from its asking agent's earlier entry into its state", () => {
    const asking = trustAndPermission();
    asking.sessions[1] = { ...asking.sessions[1], state_since: minutesAgo(8) };
    const [, entry] = buildEntries(asking);
    expect([entry.since, entry.wait?.kind]).toEqual([minutesAgo(2), 'ask']);
  });

  it("names the trust prompt of a work item whose joined agent has waited longer on another work item's ask", () => {
    const mixed = snapshot({
      work_items: [workItem(12, { session_ids: [] }), workItem(13, { session_ids: ['build-13', 'review-12'] })],
      sessions: [agent('build-13', 'wi_13', { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3) }),
        agent('review-12', 'wi_12', { name: 'Review', flow_agent: 'review', state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(5) })],
      open_asks: [ask('ask-12', { session_id: 'review-12', opened_at: minutesAgo(5) })],
    });
    const entries = buildEntries(mixed);
    const thirteen = entries.find(entry => entry.item.number === 13)!;
    expect([thirteen.standing, thirteen.asks.length, thirteen.since, waitAgent(thirteen), thirteen.prompt?.session_id])
      .toEqual(['needs_you', 0, minutesAgo(5), 'review-12', 'build-13']);
    /* Must stay: the ask counts toward 12, whose agent it is. */
    expect(entries.find(entry => entry.item.number === 12)?.asks.map(open => open.ask_id)).toEqual(['ask-12']);
  });

  it("counts a launched agent the work item's session_ids leaves out", () => {
    const launched = snapshot({
      work_items: [workItem(23, { session_ids: [] })],
      sessions: [agent('trust-23', 'wi_23', { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(4) })],
    });
    const [entry] = buildEntries(launched);
    expect([entry.standing, entry.since, entry.prompt?.session_id]).toEqual(['needs_you', minutesAgo(4), 'trust-23']);
  });

  it("puts the work item of an agent whose ask counts toward another work item under Needs you, waiting in its terminal", () => {
    const elsewhere = snapshot({
      work_items: [workItem(15, { session_ids: ['review-15'] }), workItem(16)],
      sessions: [agent('review-15', 'wi_15', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(4) })],
      open_asks: [ask('ask-16', { session_id: 'review-15', work_item_id: 'wi_16', opened_at: minutesAgo(3) })],
    });
    const needsYou = sideBarGroups(buildEntries(elsewhere)).needs_you;
    expect(needsYou.map(entry => [entry.item.number, entry.asks.length, waitAgent(entry), entry.prompt])).toEqual([
      [15, 0, 'review-15', null], [16, 1, null, null],
    ]);
    expect(needsYou.map(entry => sideBarTime(inbox, entry, NOW, 'en'))).toEqual(['waiting in its terminal 4 min', 'waiting 3 min']);
  });

  it('lists a longer wait in a terminal above a newer ask on a lower-numbered work item', () => {
    const waits = snapshot({
      work_items: [workItem(19, { session_ids: ['b19'] }), workItem(20, { session_ids: ['t20'] })],
      sessions: [agent('b19', 'wi_19', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(2) }),
        agent('t20', 'wi_20', { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(6) })],
      open_asks: [ask('ask-19', { session_id: 'b19', opened_at: minutesAgo(2) })],
    });
    expect(sideBarGroups(buildEntries(waits)).needs_you.map(entry => entry.item.number)).toEqual([20, 19]);
  });

  it('times a work item with two agents at prompts in their terminals from the one that began waiting first', () => {
    const two = snapshot({
      work_items: [workItem(17, { session_ids: ['t-new', 't-old'] })],
      sessions: [agent('t-new', 'wi_17', { state: 'waiting_on_approval', group: 'needs_you', line_code: 'waiting_on_approval', state_since: minutesAgo(3) }),
        agent('t-old', 'wi_17', { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(7) })],
    });
    const [entry] = buildEntries(two);
    expect([entry.since, waitAgent(entry), entry.prompt?.session_id]).toEqual([minutesAgo(7), 't-old', 't-old']);
  });

  it('counts a held Needs you row as changed when another ask, opened at the same time, becomes its oldest', () => {
    const tied = (asks: [string, number][]) => snapshot({
      work_items: [workItem(18, { session_ids: ['b18'] })],
      sessions: [agent('b18', 'wi_18', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' })],
      open_asks: asks.map(([id, seq]) => ask(id, { session_id: 'b18', opened_at: minutesAgo(3), opened_seq: seq })),
    });
    /* The oldest ask was answered, and a third opened at the same time: the count and the time stay, the line's heading changes. */
    expect(countUpdates(buildEntries(tied([['first', 1], ['second', 2]])), buildEntries(tied([['second', 2], ['third', 3]])))).toBe(1);
  });

  it('lists two asks opened at the same time in the order they opened, whatever their work item numbers', () => {
    const tied = snapshot({
      work_items: [workItem(21, { session_ids: ['b21'] }), workItem(22, { session_ids: ['b22'] })],
      sessions: [agent('b21', 'wi_21', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' }),
        agent('b22', 'wi_22', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' })],
      open_asks: [ask('ask-21', { session_id: 'b21', opened_at: minutesAgo(3), opened_seq: 8 }),
        ask('ask-22', { session_id: 'b22', opened_at: minutesAgo(3), opened_seq: 7 })],
    });
    expect(sideBarGroups(buildEntries(tied)).needs_you.map(entry => entry.item.number)).toEqual([22, 21]);
  });

  it("keeps a work item In progress while its Codex tab's trust step shows, as the Agents list groups it working", () => {
    const entries = buildEntries(snapshot({
      work_items: [workItem(1, { session_ids: ['c1'] })],
      sessions: [agent('c1', 'wi_1', { harness: 'codex_tab', state: 'starting', group: 'working', line_code: 'starting', trust_step: true })],
    }));
    expect(entries[0]).toMatchObject({ standing: 'in_progress', wait: null, prompt: null });
  });

  it('lists waits that began at the same time in one order, whatever order the snapshot holds them in', () => {
    const together = snapshot({
      work_items: [workItem(1, { session_ids: ['b1'] }), workItem(2, { session_ids: ['t2'] }), workItem(3, { session_ids: ['b3'] })],
      sessions: [agent('b1', 'wi_1', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(3) }),
        agent('t2', 'wi_2', { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3) }),
        agent('b3', 'wi_3', { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(3) })],
      open_asks: [ask('a1', { session_id: 'b1', opened_at: minutesAgo(3), opened_seq: 8 }),
        ask('a3', { session_id: 'b3', opened_at: minutesAgo(3), opened_seq: 7 })],
    });
    const order = (s: typeof together) => sideBarGroups(buildEntries(s)).needs_you.map(entry => entry.item.number);
    expect(order(together)).toEqual([3, 1, 2]);
    expect(order({ ...together, work_items: [...together.work_items].reverse() })).toEqual([3, 1, 2]);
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
  expect(entries[0]).toMatchObject({ standing: 'idle', reviewCounts: { rules: 0, lessons: 0, facts: 0 }, asks: [] });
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
  expect(parsed.open_asks[1].memory_change).toMatchObject({ scope: 'repository', repo: 'github.com/example-org/svc' });
  expect(() => parseInboxSnapshot({ ...store, open_asks: [ask('rule-2', { kind: 'rule_proposal',
    rules: [{ ...fact, evidence_seq: 'fifty-six' } as unknown as RuleItem] })] })).toThrow(MalformedBody);
  expect(() => parseInboxSnapshot({ ...store, open_asks: [ask('rule-3', { kind: 'rule_proposal',
    rules: [{ ...fact, scope: 'team' } as unknown as RuleItem] })] })).toThrow(MalformedBody);
});

it('counts the rules, lessons and repository facts its open rule cards hold apart, and words each count', () => {
  const rule: RuleItem = { slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', quote: 'use a limit', quote_turn_id: 't1',
    scope: 'project', replaces: null, learned_by_anton: false };
  const fact: RuleItem = { ...rule, slot: 'lessons', text: 'Run make test.', rule_kind: null, quote: null, quote_turn_id: null,
    scope: 'repository', repo: 'github.com/example-org/svc', repo_name: 'svc', command: 'make test', evidence_seq: 5 };
  const card = (id: string, rules: RuleItem[]) => ask(id, { kind: 'rule_proposal', work_item_id: 'wi_1', rules });
  const counts = (rules: RuleItem[][]) => {
    const [entry] = buildEntries(parseInboxSnapshot({ epoch: 1, as_of_seq: 9,
      open_asks: rules.map((items, i) => card('rule-' + i, items)), work_items: [workItem(1)] }));
    const { rules: r, lessons: l, facts: f } = entry.reviewCounts;
    return [r, l, f, reviewCountLabel(inbox, entry)];
  };
  const lesson: RuleItem = { ...rule, slot: 'lessons', text: 'The suite needs Docker.', rule_kind: null };
  expect(counts([[fact]])).toEqual([0, 0, 1, '1 fact to review']);
  expect(counts([[rule, fact], [rule]])).toEqual([2, 0, 1, '2 rules and 1 fact to review']);
  expect(counts([[rule]])).toEqual([1, 0, 0, '1 rule to review']);
  // A lesson is counted as a lesson, not as a rule.
  expect(counts([[lesson]])).toEqual([0, 1, 0, '1 lesson to review']);
  expect(counts([[rule, lesson, fact]])).toEqual([1, 1, 1, '1 rule, 1 lesson, and 1 fact to review']);
  expect(counts([])).toEqual([0, 0, 0, null]);
});

it("shows a repository's outside edit on every open work item with a checkout of it, in any project", () => {
  const checkout = (repo: string) => ({ resource_id: 'res-' + repo, repo, base_branch: 'main', branch_created_at: null });
  const change = ask('mem-1', { kind: 'memory_change', project_id: 'p1', memory_change: {
    slot: 'lessons', scope: 'repository', repo: 'github.com/example-org/svc', external_version_id: '3', diff: '+a line',
    initial_snapshot: false,
  } });
  const entries = buildEntries(parseInboxSnapshot({ epoch: 1, as_of_seq: 90, open_asks: [change], work_items: [
    workItem(1, { repositories: [checkout('example-org/svc')] }),
    workItem(2, { project_id: 'p2', repositories: [checkout('example-org/svc')] }),
    workItem(3, { repositories: [checkout('example-org/billing')] }),
    workItem(4, { project_id: 'p3', repositories: [checkout('other-org/example-org/svc')] }),
  ] }));
  expect(entries.map(row => row.hasOutsideEdit)).toEqual([true, true, false, false]);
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
