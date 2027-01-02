import { describe, expect, it } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { agentsList } from '../agents/agentsModel';
import { MalformedBody } from '../health/parseHelpers';
import type { RuleItem } from '../asks/types';
import { agent, ask, DRAFT_PR, fourGroups, KEPT_QUESTION, keptAsk, minutesAgo, NOW, queuedStart, snapshot, trustAndPermission, workItem, workItemUuid } from './inboxFixtures';
import { reviewCountLabel, sideBarTime, sideBarTimePart, stateLabel } from './inboxLabels';
import {
  namesDroppedItem, parseStartedRows, withReadParts, withStartedRows,
  agentPageAsks, agentWorks, buildEntries, heldStops, stopKey, canMoveWorkItem, canRemindWorkItem, countUpdates, entrySignature, isOpenSlotChange, isOpenStandardChange, isOpenWorkItem,
  parseAnswerHistory, parseInboxSnapshot, parseKeptAsk, parseLinearWrite, sideBarGroups,
  terminalPrompts, waitingAsks, type InboxAgent, type InboxEntry, type WorkItemsTab,
} from './inboxModel';
import { workItemsList } from './workItemFilters';

const titles = (entries: { item: { title: string } }[]) => entries.map(entry => entry.item.title);
/* A Work items pill's rows with no chip set, group by group. */
const pillRows = (entries: InboxEntry[], tab: WorkItemsTab) => workItemsList(entries, tab, [], NOW).groups.flatMap(group => group.rows);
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
    answered.sessions[0] = agent('a1', workItemUuid(1));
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
      expect(shown.sort()).toEqual([workItemUuid(1), workItemUuid(2), workItemUuid(3), workItemUuid(4)]);
      expect(pillRows(entries, 'open').map(entry => entry.item.id).sort()).toEqual([workItemUuid(1), workItemUuid(2), workItemUuid(3), workItemUuid(4)]);
    }
  });

  /* Plan signs off and hands off to Build, as the sidecar's snapshots show it
     (ENG-5639): Plan works, then waits on its sign-off; the person signs off
     and Starts Build, so for a moment no agent runs and no ask is open while
     Build's go waits for its launch; then Build launches. */
  it('keeps a work item In progress through a hand-off, from the answer until the next agent launches', () => {
    const id = workItemUuid(1);
    const plan = (fields: Partial<InboxAgent>) => agent('plan-1', id, { name: 'Plan', flow_agent: 'start_work', ...fields });
    const idlePlan = plan({ state: 'idle', group: 'idle', line_code: 'idle', state_since: minutesAgo(3) });
    const frame = (sessions: InboxAgent[], handoff: boolean, openAsks = [] as ReturnType<typeof ask>[]) => snapshot({
      work_items: [workItem(1, { session_ids: sessions.map(row => row.session_id), handoff_under_way: handoff })],
      sessions, open_asks: openAsks,
    });
    const frames = [
      frame([plan({ state_since: minutesAgo(5) })], false),
      frame([idlePlan], false, [ask('sign-off', { kind: 'sign_off', session_id: 'plan-1', work_item_id: id })]),
      frame([idlePlan], true),
      frame([idlePlan], true),
      frame([idlePlan, agent('build-1', id, { state: 'starting', line_code: 'starting', state_since: minutesAgo(0) })], false),
    ];
    const entries = frames.map(shown => buildEntries(shown)[0]);
    expect(entries.map(entry => entry.standing)).toEqual(['in_progress', 'needs_you', 'in_progress', 'in_progress', 'in_progress']);
    for (const shown of frames) expect(sideBarGroups(buildEntries(shown)).idle).toEqual([]);
    /* While the hand-off waits, the row keeps its place and time. */
    expect(entrySignature(entries[3])).toEqual(entrySignature(entries[2]));
    expect(entries[2].since).toEqual(idlePlan.state_since);
  });

  it('moves a work item to Idle once no agent of it runs, no ask is open and no hand-off is on its way', () => {
    const id = workItemUuid(1);
    const idle = agent('plan-1', id, { state: 'idle', group: 'idle', line_code: 'idle' });
    const entry = buildEntries(snapshot({ work_items: [workItem(1, { session_ids: ['plan-1'] })], sessions: [idle] }))[0];
    expect(entry.standing).toEqual('idle');
  });

  it("stands a Draft In progress while its first Start is on its way, and under To-dos otherwise", () => {
    const standing = (handoff: boolean) => buildEntries(snapshot({
      work_items: [workItem(1, { state: 'draft', flow_step: null, handoff_under_way: handoff })],
    }))[0].standing;
    expect([standing(true), standing(false)]).toEqual(['in_progress', 'todos']);
  });

  it('keeps an open ask ahead of a hand-off on its way', () => {
    const id = workItemUuid(1);
    const entry = buildEntries(snapshot({
      work_items: [workItem(1, { handoff_under_way: true })],
      open_asks: [ask('next', { kind: 'next_agent', work_item_id: id })],
    }))[0];
    expect(entry.standing).toEqual('needs_you');
  });

  it('stands a work item whose next Start waits by itself with its agents, and under Needs you once the Start needs the user', () => {
    const id = workItemUuid(1);
    const entryOf = (fields: Parameters<typeof queuedStart>[0], build: Partial<InboxAgent> = {}) => buildEntries(snapshot({
      work_items: [workItem(1, { done_stage_session: 'build', session_ids: ['build'] })], sessions: [agent('build', id, build)],
      open_asks: [ask('next', { kind: 'next_agent', session_id: 'build', work_item_id: id, queued_start: queuedStart(fields) })],
    }))[0];
    const waits = entryOf({});
    expect([waits.standing, waits.asks.length, waitingAsks(waits)]).toEqual(['in_progress', 1, []]);
    expect(entryOf({ waits_on: 'ready', holder: null }, { state: 'idle', group: 'idle' }).standing).toBe('idle');
    const needs = entryOf({ waits_on: 'cut', needs_you: true });
    expect([needs.standing, waitingAsks(needs).length]).toEqual(['needs_you', 1]);
    expect(entrySignature(needs)).not.toBe(entrySignature(waits));
  });

  it('reads the queue an ask carries, and none for one this window can’t read, so the ask waits on the user', () => {
    const read = (queued: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [
      { ...ask('next', { kind: 'next_agent', opened_seq: 3 }), queued_start: queued }] }).open_asks[0].queued_start;
    expect(read(queuedStart())).toEqual(queuedStart());
    expect([read(null), read({ ...queuedStart(), waits_on: 'a_later_wait' })]).toEqual([null, null]);
  });

  it.each(['rule_proposal', 'memory_change', 'work_item_change'])(
    'keeps an entry whose only open card is a %s card out of Needs you', kind => {
      const cards = fourGroups();
      /* A's ask was answered, so its agent works again. */
      cards.sessions[0] = agent('a1', workItemUuid(1));
      cards.open_asks = [ask('card', { kind: kind as never, work_item_id: workItemUuid(2) })];
      const groups = sideBarGroups(buildEntries(cards));
      expect(titles(groups.needs_you)).toEqual([]);
      expect(titles(groups.in_progress)).toEqual(['B runs', 'A asks']);
    });

  it("puts a work item under Needs you for its agent's request to end, while the agent's row stays where the sidecar puts it", () => {
    const closing = fourGroups();
    closing.open_asks.push(ask('close-b', { kind: 'session_close', session_id: 'b1', summary: 'End Build?' }));
    const entries = buildEntries(closing);
    expect(titles(sideBarGroups(entries).needs_you)).toEqual(['A asks', 'B runs']);
    expect(entries.find(entry => entry.item.id === workItemUuid(2))?.asks.map(open => open.ask_id)).toEqual(['close-b']);
    /* The request holds no agent: the sidecar keeps b1 Working, and the Agents
       list reads its row's group. */
    const list = agentsList(closing.sessions, { work_item_id: null, harness: null });
    expect(list.groups.working.map(row => row.session_id)).toEqual(['b1']);
    expect(list.groups.needs_you.map(row => row.session_id)).toEqual(['a1']);
  });

  it("adds no entry for a Code mode task's ask, in a project or on a bare folder", () => {
    const code = snapshot({
      work_items: [workItem(1, { title: 'alpha work', project_id: 'alpha', session_ids: ['w1'] })],
      sessions: [agent('w1', workItemUuid(1)), agent('code-task', null, { harness: 'codex_engine' })],
      open_asks: [ask('code-ask', { session_id: 'code-task', project_id: 'alpha' }), ask('folder-ask', { session_id: 'folder-task' })],
    });
    const entries = buildEntries(code);
    expect(entries.map(entry => entry.item.title)).toEqual(['alpha work']);
    expect(entries[0].asks).toEqual([]);
    expect(sideBarGroups(entries).needs_you).toEqual([]);
  });

  it('lists a work item whose agent waits at the trust prompt under Needs you, above a newer ask, each with its own time', () => {
    const needsYou = sideBarGroups(buildEntries(trustAndPermission())).needs_you;
    expect(needsYou.map(entry => entry.item.id)).toEqual([workItemUuid(13), workItemUuid(14)]);
    expect(needsYou.map(entry => [entry.since, waitAgent(entry), entry.prompt?.session_id ?? null])).toEqual([
      [minutesAgo(5), 'trust-13', 'trust-13'], [minutesAgo(2), null, null],
    ]);
    expect(needsYou.map(entry => sideBarTime(inbox, entry, NOW, 'en'))).toEqual(['waiting in its terminal 5 min', 'waiting 2 min']);
    expect(needsYou.map(entry => stateLabel(inbox, entry, NOW, 'en'))).toEqual(['Needs you · 5 min', 'Needs you · 2 min']);
    /* The side bar's part draws a wait in a terminal and a wait on an ask alike; the row's line says where. Its hover
       is the wait's full date and time. */
    expect(needsYou.map(entry => sideBarTimePart(inbox, entry, NOW, 'en'))).toEqual([
      { kind: 'waiting', value: '5 min', title: expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 11:55\sAM$/) },
      { kind: 'waiting', value: '2 min', title: expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 11:58\sAM$/) },
    ]);
  });

  it("gives each side bar group its time part, and a to-do, which no part's kind fits, its words", () => {
    const groups = sideBarGroups(buildEntries(fourGroups()));
    const [needs, running, idle, todo] = [groups.needs_you[0], groups.in_progress[0], groups.idle[0], groups.todos[0]];
    expect(sideBarTimePart(inbox, needs, NOW, 'en')).toMatchObject({ kind: 'waiting' });
    expect(sideBarTimePart(inbox, running, NOW, 'en')).toMatchObject({ kind: 'running' });
    expect(sideBarTimePart(inbox, idle, NOW, 'en')).toMatchObject({ kind: 'idle' });
    expect(sideBarTimePart(inbox, todo, NOW, 'en')).toEqual({
      words: expect.stringMatching(/^added today, 2:00\sAM$/), title: expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 2:00\sAM$/),
    });
    expect(sideBarTimePart(inbox, { ...running, standing: 'done' }, NOW, 'en')).toBeNull();
  });

  it('keeps a work item under Needs you while another of its agents works, and moves it on once the wait ends', () => {
    const both = trustAndPermission();
    both.work_items[0] = workItem(13, { session_ids: ['trust-13', 'build-13'] });
    both.sessions.push(agent('build-13', workItemUuid(13), { state_since: minutesAgo(25) }));
    const [waiting] = buildEntries(both);
    expect([waiting.standing, waiting.since, waiting.prompt?.session_id]).toEqual(['needs_you', minutesAgo(5), 'trust-13']);
    /* The user trusted the folder, and the agent works. */
    both.sessions[0] = agent('trust-13', workItemUuid(13), { state_since: minutesAgo(0) });
    const [running] = buildEntries(both);
    expect([running.standing, running.wait, running.prompt]).toEqual(['in_progress', null, null]);
    expect(sideBarTime(inbox, running, NOW, 'en')).toBe('running 25 min');
    expect(stateLabel(inbox, running, NOW, 'en')).toBe('In progress · 25 min');
    /* A stopped agent waits on no one, even one the trust prompt stopped. */
    both.sessions = both.sessions.map(row => row.work_item_id !== workItemUuid(13) ? row : agent(row.session_id, workItemUuid(13), {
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
    both.sessions.push(agent('trust-14', workItemUuid(14), {
      state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(9),
    }));
    const needsYou = sideBarGroups(buildEntries(both)).needs_you;
    expect(needsYou.map(entry => entry.item.id)).toEqual([workItemUuid(14), workItemUuid(13)]);
    expect([needsYou[0].since, waitAgent(needsYou[0]), needsYou[0].prompt]).toEqual([minutesAgo(9), 'trust-14', null]);
    expect(sideBarTime(inbox, needsYou[0], NOW, 'en')).toBe('waiting 9 min');
  });

  it('takes the time of an entry with an open ask and a newer terminal wait from its oldest ask', () => {
    const both = trustAndPermission();
    both.work_items[1] = workItem(14, { session_ids: ['build-14', 'trust-14'] });
    both.sessions.push(agent('trust-14', workItemUuid(14), {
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
      sessions: [agent('build-13', workItemUuid(13), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3) }),
        agent('review-12', workItemUuid(12), { name: 'Review', flow_agent: 'review', state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(5) })],
      open_asks: [ask('ask-12', { session_id: 'review-12', opened_at: minutesAgo(5) })],
    });
    const entries = buildEntries(mixed);
    const thirteen = entries.find(entry => entry.item.id === workItemUuid(13))!;
    expect([thirteen.standing, thirteen.asks.length, thirteen.since, waitAgent(thirteen), thirteen.prompt?.session_id])
      .toEqual(['needs_you', 0, minutesAgo(5), 'review-12', 'build-13']);
    /* Must stay: the ask counts toward 12, whose agent it is. */
    expect(entries.find(entry => entry.item.id === workItemUuid(12))?.asks.map(open => open.ask_id)).toEqual(['ask-12']);
  });

  it("counts a launched agent the work item's session_ids leaves out", () => {
    const launched = snapshot({
      work_items: [workItem(23, { session_ids: [] })],
      sessions: [agent('trust-23', workItemUuid(23), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(4) })],
    });
    const [entry] = buildEntries(launched);
    expect([entry.standing, entry.since, entry.prompt?.session_id]).toEqual(['needs_you', minutesAgo(4), 'trust-23']);
  });

  it("puts the work item of an agent whose ask counts toward another work item under Needs you, waiting in its terminal", () => {
    const elsewhere = snapshot({
      work_items: [workItem(15, { session_ids: ['review-15'] }), workItem(16)],
      sessions: [agent('review-15', workItemUuid(15), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(4) })],
      open_asks: [ask('ask-16', { session_id: 'review-15', work_item_id: workItemUuid(16), opened_at: minutesAgo(3) })],
    });
    const needsYou = sideBarGroups(buildEntries(elsewhere)).needs_you;
    expect(needsYou.map(entry => [entry.item.id, entry.asks.length, waitAgent(entry), entry.prompt])).toEqual([
      [workItemUuid(15), 0, 'review-15', null], [workItemUuid(16), 1, null, null],
    ]);
    expect(needsYou.map(entry => sideBarTime(inbox, entry, NOW, 'en'))).toEqual(['waiting in its terminal 4 min', 'waiting 3 min']);
  });

  it('lists a longer wait in a terminal above a newer ask on an older work item', () => {
    const waits = snapshot({
      work_items: [workItem(19, { session_ids: ['b19'] }), workItem(20, { session_ids: ['t20'] })],
      sessions: [agent('b19', workItemUuid(19), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(2) }),
        agent('t20', workItemUuid(20), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(6) })],
      open_asks: [ask('ask-19', { session_id: 'b19', opened_at: minutesAgo(2) })],
    });
    expect(sideBarGroups(buildEntries(waits)).needs_you.map(entry => entry.item.id)).toEqual([workItemUuid(20), workItemUuid(19)]);
  });

  it('times a work item with two agents at prompts in their terminals from the one that began waiting first', () => {
    const two = snapshot({
      work_items: [workItem(17, { session_ids: ['t-new', 't-old'] })],
      sessions: [agent('t-new', workItemUuid(17), { state: 'waiting_on_approval', group: 'needs_you', line_code: 'waiting_on_approval', state_since: minutesAgo(3) }),
        agent('t-old', workItemUuid(17), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(7) })],
    });
    const [entry] = buildEntries(two);
    expect([entry.since, waitAgent(entry), entry.prompt?.session_id]).toEqual([minutesAgo(7), 't-old', 't-old']);
  });

  it('counts a held Needs you row as changed when another ask, opened at the same time, becomes its oldest', () => {
    const tied = (asks: [string, number][]) => snapshot({
      work_items: [workItem(18, { session_ids: ['b18'] })],
      sessions: [agent('b18', workItemUuid(18), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' })],
      open_asks: asks.map(([id, seq]) => ask(id, { session_id: 'b18', opened_at: minutesAgo(3), opened_seq: seq })),
    });
    /* The oldest ask was answered, and a third opened at the same time: the count and the time stay, the line's heading changes. */
    expect(countUpdates(buildEntries(tied([['first', 1], ['second', 2]])), buildEntries(tied([['second', 2], ['third', 3]])))).toBe(1);
  });

  it('lists two asks opened at the same time in the order they opened, whatever order their work items were created in', () => {
    const tied = snapshot({
      work_items: [workItem(21, { session_ids: ['b21'] }), workItem(22, { session_ids: ['b22'] })],
      sessions: [agent('b21', workItemUuid(21), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' }),
        agent('b22', workItemUuid(22), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you' })],
      open_asks: [ask('ask-21', { session_id: 'b21', opened_at: minutesAgo(3), opened_seq: 8 }),
        ask('ask-22', { session_id: 'b22', opened_at: minutesAgo(3), opened_seq: 7 })],
    });
    expect(sideBarGroups(buildEntries(tied)).needs_you.map(entry => entry.item.id)).toEqual([workItemUuid(22), workItemUuid(21)]);
  });

  it("keeps a work item In progress while its Codex tab's trust step shows, as the Agents list groups it working", () => {
    const entries = buildEntries(snapshot({
      work_items: [workItem(1, { session_ids: ['c1'] })],
      sessions: [agent('c1', workItemUuid(1), { harness: 'codex_tab', state: 'starting', group: 'working', line_code: 'starting', trust_step: true })],
    }));
    expect(entries[0]).toMatchObject({ standing: 'in_progress', wait: null, prompt: null });
  });

  it('lists waits that began at the same time in one order, whatever order the snapshot holds them in', () => {
    const together = snapshot({
      work_items: [workItem(1, { session_ids: ['b1'] }), workItem(2, { session_ids: ['t2'] }), workItem(3, { session_ids: ['b3'] })],
      sessions: [agent('b1', workItemUuid(1), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(3) }),
        agent('t2', workItemUuid(2), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3) }),
        agent('b3', workItemUuid(3), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(3) })],
      open_asks: [ask('a1', { session_id: 'b1', opened_at: minutesAgo(3), opened_seq: 8 }),
        ask('a3', { session_id: 'b3', opened_at: minutesAgo(3), opened_seq: 7 })],
    });
    const order = (s: typeof together) => sideBarGroups(buildEntries(s)).needs_you.map(entry => entry.item.id);
    expect(order(together)).toEqual([workItemUuid(3), workItemUuid(1), workItemUuid(2)]);
    expect(order({ ...together, work_items: [...together.work_items].reverse() })).toEqual([workItemUuid(3), workItemUuid(1), workItemUuid(2)]);
  });

  it('puts an open to-do under To-dos whatever its state', () => {
    const todo = snapshot({ work_items: [workItem(1, { item_type: 'todo', state: 'in_progress' })] });
    expect(buildEntries(todo)[0].standing).toBe('todos');
  });

  it('shows three agents on one work item as one entry that lists all three', () => {
    const three = snapshot({
      work_items: [workItem(1, { session_ids: ['s1', 's2', 's3'] })],
      sessions: [agent('s1', workItemUuid(1)), agent('s2', workItemUuid(1), { state: 'idle', group: 'idle' }), agent('s3', workItemUuid(1), { state: 'stopped', group: 'stopped' })],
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
      sessions: [agent('r3', workItemUuid(3)), agent('r4', workItemUuid(4))],
      open_asks: [ask('n', { work_item_id: workItemUuid(1), opened_at: minutesAgo(1) }), ask('o', { work_item_id: workItemUuid(2), opened_at: minutesAgo(5) })],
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

  /* Where every other key ties, an item's creation time decides, then its
     ID. Item 2 is created before item 1, so an order by ID alone fails each
     case, and items 3 and 4 share a creation time. */
  const tiedItems = (fields: Parameters<typeof workItem>[1] = {}) => [
    workItem(2, { ...fields, title: 'older', created_at: minutesAgo(20) }),
    workItem(1, { ...fields, title: 'newer', created_at: minutesAgo(10) }),
    workItem(3, { ...fields, title: 'same time, lower ID', created_at: minutesAgo(30) }),
    workItem(4, { ...fields, title: 'same time, higher ID', created_at: minutesAgo(30) }),
  ];

  it('lists To-dos and the Work items tabs that tie on priority and due date oldest created first, then by ID, whatever the snapshot order', () => {
    const items = tiedItems({ state: 'draft', priority: 2, due: '2026-12-05' });
    for (const workItems of [items, [...items].reverse()]) {
      const entries = buildEntries(snapshot({ work_items: workItems }));
      const oldestFirst = ['same time, lower ID', 'same time, higher ID', 'older', 'newer'];
      expect(titles(sideBarGroups(entries).todos)).toEqual(oldestFirst);
      expect(titles(pillRows(entries, 'open'))).toEqual(oldestFirst);
    }
  });

  it('lists In progress and Idle items that tie on their latest change newest created first, then by ID, whatever the snapshot order', () => {
    const items = tiedItems({ changed_seq: 7 });
    const running = [1, 2, 3, 4].map(n => agent('r' + n, workItemUuid(n)));
    for (const workItems of [items, [...items].reverse()]) {
      const newestFirst = ['newer', 'older', 'same time, higher ID', 'same time, lower ID'];
      expect(titles(sideBarGroups(buildEntries(snapshot({ work_items: workItems }))).idle)).toEqual(newestFirst);
      expect(titles(sideBarGroups(buildEntries(snapshot({ work_items: workItems, sessions: running }))).in_progress)).toEqual(newestFirst);
    }
  });

  it('lists Needs you waits that tie on their start and opening oldest created first, then by ID, whatever the snapshot order', () => {
    const items = tiedItems();
    const waiting = [1, 2, 3, 4].map(n => agent('t' + n, workItemUuid(n), {
      state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3),
    }));
    for (const workItems of [items, [...items].reverse()]) {
      expect(titles(sideBarGroups(buildEntries(snapshot({ work_items: workItems, sessions: waiting }))).needs_you))
        .toEqual(['same time, lower ID', 'same time, higher ID', 'older', 'newer']);
    }
  });

  it('times each group from when the entry entered it', () => {
    const [asking, running, idle, todo] = buildEntries(fourGroups());
    expect(asking.since).toBe(minutesAgo(2));
    expect(running.since).toBe(minutesAgo(31));
    expect(idle.since).toBe(minutesAgo(90));
    expect(todo.since).toBe(workItem(4).created_at);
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
    const entries = buildEntries(closed);
    expect(titles(pillRows(entries, 'open'))).toEqual(['A asks', 'B runs', 'C stopped', 'D to-do']);
    expect(titles(pillRows(entries, 'done'))).toEqual(['done']);
    expect(titles(pillRows(entries, 'dropped'))).toEqual(['dropped', 'combined']);
    expect(pillRows(entries, 'all')).toHaveLength(7);
    expect(titles(sideBarGroups(buildEntries(closed)).in_progress)).not.toContain('done');
  });
});

describe('New and reminded entries', () => {
  const later = new Date(NOW + 3_600_000).toISOString();

  it("reads each unread entry's line code and params, an unknown code as none, and a malformed entry as an error", () => {
    const parsed = parseInboxSnapshot({ epoch: 1, as_of_seq: 9, unread: [
      { entry_key: workItemUuid(1), last_read_seq: 2, marked_seq: 7, unread_reason: 'ask.permission.command',
        unread_params: { agent: 'build', target: 'npm test', number: null, mood: 'calm' } },
      { entry_key: workItemUuid(2), last_read_seq: 0, marked_seq: 8, unread_reason: 'robot.waved', unread_params: { agent: 'mascot' } },
      { entry_key: workItemUuid(3), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.draft_pr',
        unread_params: { agent: 'build', target: 'jdoe/login', repo: 'mindsdb/cowork' } },
      { entry_key: workItemUuid(4), last_read_seq: 0, marked_seq: 9, unread_reason: 'trust_pending',
        unread_params: { agent: 'build', target: 'docs', folder: '/Users/me/code/cowork/docs', inside: 'mindsdb/cowork' } },
      { entry_key: workItemUuid(5), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.skill_stop', unread_params: { agent: 'build', step: 'Design' } },
      { entry_key: workItemUuid(6), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.skill_stop', unread_params: { agent: 'build', step: null } },
      { entry_key: workItemUuid(7), last_read_seq: 0, marked_seq: 9, unread_reason: 'stopped_by', unread_params: { agent: 'build', stopped_by: 'u2' } },
    ] });
    expect(parsed.unread).toEqual([
      { entry_key: workItemUuid(1), last_read_seq: 2, marked_seq: 7, unread_reason: 'ask.permission.command',
        unread_params: { agent: 'build', target: 'npm test' } },
      { entry_key: workItemUuid(2), last_read_seq: 0, marked_seq: 8, unread_reason: null, unread_params: {} },
      { entry_key: workItemUuid(3), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.draft_pr',
        unread_params: { agent: 'build', target: 'jdoe/login', repo: 'mindsdb/cowork' } },
      { entry_key: workItemUuid(4), last_read_seq: 0, marked_seq: 9, unread_reason: 'trust_pending',
        unread_params: { agent: 'build', target: 'docs', folder: '/Users/me/code/cowork/docs', inside: 'mindsdb/cowork' } },
      { entry_key: workItemUuid(5), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.skill_stop', unread_params: { agent: 'build', step: 'Design' } },
      { entry_key: workItemUuid(6), last_read_seq: 0, marked_seq: 9, unread_reason: 'ask.skill_stop', unread_params: { agent: 'build' } },
      { entry_key: workItemUuid(7), last_read_seq: 0, marked_seq: 9, unread_reason: 'stopped_by', unread_params: { agent: 'build', stopped_by: 'u2' } },
    ]);
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 9 }).unread).toEqual([]);
    expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 9, unread: [{ entry_key: workItemUuid(1), last_read_seq: -1, marked_seq: 2 }] }))
      .toThrow(MalformedBody);
  });

  it('gives a New entry its line and leaves the others without one', () => {
    const data = fourGroups();
    data.unread = [{ entry_key: workItemUuid(2), last_read_seq: 1, marked_seq: 5, unread_reason: 'pr.merged', unread_params: { number: 812 } }];
    const entries = buildEntries(data, NOW);
    expect(entries.find(entry => entry.item.id === workItemUuid(2))?.newLine).toEqual({ code: 'pr.merged', params: { number: 812 } });
    expect(entries.filter(entry => entry.newLine !== null)).toHaveLength(1);
  });

  it('takes a reminded work item off the side bar and the Open tab until its time, and keeps it on All', () => {
    const data = fourGroups();
    data.work_items[1] = { ...data.work_items[1], snoozed_until: later };
    const reminded = buildEntries(data, NOW);
    expect(reminded.find(entry => entry.item.id === workItemUuid(2))?.remindedUntil).toBe(later);
    expect(titles(sideBarGroups(reminded).in_progress)).toEqual([]);
    expect(titles(pillRows(reminded, 'open'))).not.toContain('B runs');
    expect(titles(pillRows(reminded, 'all'))).toContain('B runs');
    const due = buildEntries(data, NOW + 3_600_000);
    expect(due.find(entry => entry.item.id === workItemUuid(2))?.remindedUntil).toBeNull();
    expect(titles(sideBarGroups(due).in_progress)).toEqual(['B runs']);
  });
});

describe('the snapshot', () => {
  it("reads a Send back's mark on its redo, and one this build can't read as absent, so the redo waits on the user", () => {
    const redo = (sentBack: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('redo', {
      kind: 'next_agent', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: sentBack as 'starts' },
    })] }).open_asks[0].handoff?.sent_back;
    expect([redo('starts'), redo('waits'), redo(null), redo(undefined), redo('later'), redo(1)]).toEqual(['starts', 'waits', null, null, null, null]);
  });

  it("reads a Send back's time on its redo, and one this build can't read as absent, so the note card names no time", () => {
    const redo = (at: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('redo', {
      kind: 'next_agent', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: 'waits',
        sent_back_at: at as string },
    })] }).open_asks[0].handoff?.sent_back_at;
    expect([redo('2026-12-21T15:14:00Z'), redo(null), redo(undefined), redo('soon'), redo(7)])
      .toEqual(['2026-12-21T15:14:00Z', null, null, null, null]);
  });

  it("reads a sign-off's next start line heads with its next agent alone, and heads it can't read as none", () => {
    const heads = { claude_code: 'Build on work item 1a2b3c4d.', codex_tab: 'Build on work item 1a2b3c4d. Read it.' };
    const then = (value: Record<string, unknown>) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('sign', {
      kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
        then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: null, ...value } as never },
    })] }).open_asks[0].handoff?.then;
    expect(then({ next_start_line_heads: heads })?.next_start_line_heads).toEqual(heads);
    expect(then({})?.next_start_line_heads).toBeNull();
    expect(then({ next_start_line_heads: { claude_code: 7 } })?.next_start_line_heads).toBeNull();
    expect(then({ next_start_line_heads: { cursor: 'Build.' } })?.next_start_line_heads).toBeNull();
    expect(then({ next_start_line_heads: ['Build.'] })?.next_start_line_heads).toBeNull();
    expect(then({ next_agent: null, goes_on: 'draft_pr', next_start_line_heads: heads })?.next_start_line_heads).toBeNull();
  });

  it("reads the folder a refused go left on its reopened ask, and one this build can't read as none", () => {
    const folder = (value: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('redo', {
      kind: 'next_agent', launch_failure_reason: 'extra_folder_unavailable', launch_failure_folder: value as string,
    })] }).open_asks[0].launch_failure_folder;
    expect([folder('/Users/me/work/fixtures'), folder(null), folder(''), folder(7), folder(undefined)])
      .toEqual(['/Users/me/work/fixtures', null, null, null, undefined]);
  });

  it('reads the open state a dropped work item left, and rejects any other', () => {
    const state = { epoch: 1, as_of_seq: 3 };
    const dropped = { ...workItem(1), state: 'dropped', closed_reason: 'dropped' };
    const read = (value: unknown) => parseInboxSnapshot({ ...state, work_items: [{ ...dropped, dropped_from: value }] }).work_items[0].dropped_from;
    expect([read('draft'), read('in_progress'), read(null), read(undefined)]).toEqual(['draft', 'in_progress', null, undefined]);
    for (const value of ['done', 'dropped', 1]) expect(() => read(value)).toThrow(MalformedBody);
  });

  it('reads optional measurement fields from a snapshot and rejects malformed values', () => {
    const state = { epoch: 1, as_of_seq: 3 };
    const item = workItem(1);
    const plan = ask('plan', { kind: 'plan_review' });
    expect(parseInboxSnapshot({ ...state, work_items: [item] }).work_items[0].took_hours).toBeUndefined();
    expect(parseInboxSnapshot({ ...state, open_asks: [plan] }).open_asks[0].estimate_text).toBeUndefined();
    for (const field of ['took_hours', 'first_estimate_high_hours']) {
      for (const value of ['3', -1]) {
        expect(() => parseInboxSnapshot({ ...state, work_items: [{ ...item, [field]: value }] })).toThrow(MalformedBody);
      }
    }
    expect(() => parseInboxSnapshot({ ...state, open_asks: [{ ...plan, estimate_text: 3 }] })).toThrow(MalformedBody);
  });

  it('reads a permission\'s choices, drops one it cannot name, and refuses a warning or a hidden reason it does not know', () => {
    const state = { epoch: 1, as_of_seq: 3 };
    const rule = { decision: 'allow_rule', keeps: ['python3 *'], warning: 'any_code' };
    const grant = { type: 'command', command: 'python3 x.py', paths: [], hosts: [], arguments: [], patch: null, program: null, withheld: null,
      choices: [rule, { decision: 'allow_everything', keeps: [], warning: null }] };
    /* The body as the sidecar sends it, with a choice and a warning this window may not know. */
    const permission = { ...ask('permission', { kind: 'permission' }), grant };
    const read = (changed: object) => parseInboxSnapshot({ ...state, open_asks: [{ ...permission, grant: { ...grant, ...changed } }] });
    expect(read({}).open_asks[0].grant?.choices).toEqual([rule]);
    expect(read({ withheld: 'credential', program: 'mysql' }).open_asks[0].grant).toMatchObject({ withheld: 'credential', program: 'mysql' });
    expect(() => read({ choices: [{ ...rule, warning: 'some_code' }] })).toThrow(MalformedBody);
    expect(() => read({ withheld: 'secret' })).toThrow(MalformedBody);
  });

  it('reads a sidecar without work_items as no work items, and a malformed part as an error', () => {
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [], sessions: [] }).work_items).toEqual([]);
    expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: [{ id: workItemUuid(1) }] })).toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ as_of_seq: 3 })).toThrow(MalformedBody);
    const unknownGroup = { epoch: 1, as_of_seq: 3, sessions: [{ ...agent('s1', null), group: 'sleeping' }] };
    expect(() => parseInboxSnapshot(unknownGroup)).toThrow(MalformedBody);
  });

  it("reads the latest page an agent's session wrote, none from a sidecar older than the field, and a malformed page as an error", () => {
    const page = { page_id: 'page-7', title: 'Retry limits in our other jobs' };
    const read = (latest: unknown) => {
      const row: Record<string, unknown> = { ...agent('a1', null, { harness: 'anton' }) };
      if (latest === undefined) delete row.latest_page;
      else row.latest_page = latest;
      return parseInboxSnapshot({ epoch: 1, as_of_seq: 3, sessions: [row] }).sessions[0].latest_page;
    };
    expect(read(page)).toEqual(page);
    expect(read(null)).toBeNull();
    expect(read(undefined)).toBeNull();
    for (const malformed of [
      { title: 'No id' }, { page_id: '', title: 'Empty id' }, { page_id: 'page-7' }, { page_id: 'page-7', title: '' },
      { page_id: 'page-7', title: 7 }, 'page-7',
    ]) {
      expect(() => read(malformed), JSON.stringify(malformed)).toThrow(MalformedBody);
    }
  });

  it("reads what starts an Idle agent's next turn on its own, and nothing from a sidecar that doesn't say", () => {
    const { pending_wakeups: _wakeups, text_on_its_way: _text, ...bare } = agent('a1', workItemUuid(1), { group: 'idle', state: 'idle' });
    const read = (fields: Record<string, unknown>) => parseInboxSnapshot({
      epoch: 1, as_of_seq: 3, sessions: [{ ...bare, ...fields }], work_items: [workItem(1)],
    }).sessions[0];
    expect(read({})).toMatchObject({ pending_wakeups: 0, text_on_its_way: false });
    expect(read({ pending_wakeups: 2, text_on_its_way: true })).toMatchObject({ pending_wakeups: 2, text_on_its_way: true });
    expect([read({}), read({ pending_wakeups: 1 }), read({ text_on_its_way: true })].map(agentWorks)).toEqual([false, true, true]);
  });

  it("reads the part an agent builds and a failed part's reason, and none where the sidecar sends none", () => {
    const row = (label: unknown): Record<string, unknown> => ({ ...agent('a1', workItemUuid(1)), part_label: label });
    const part = (failure: unknown) => ({ label: 'c', behavior: 'Log each retry', repository_ids: [], low_hours: 1, high_hours: 2,
      session_id: 'a1', branch: null, ticket_ref: null, state: 'failed', agent_step: null, failure });
    const read = (label: unknown, failure: unknown) => parseInboxSnapshot({
      epoch: 1, as_of_seq: 3, sessions: [row(label)], work_items: [{ ...workItem(1), parts: [part(failure)] }],
    });
    const snapshot = read('c', '2 tests fail on a 503');
    expect(snapshot.sessions[0].part_label).toBe('c');
    expect(snapshot.work_items[0].parts[0].failure).toBe('2 tests fail on a 503');
    expect(read(null, null).sessions[0].part_label).toBeNull();
    expect(read(null, null).work_items[0].parts[0].failure).toBeNull();
    expect(() => read(7, null)).toThrow(MalformedBody);
    expect(() => read(null, 7)).toThrow(MalformedBody);
  });

  it('reads where a sub-session came from and what it reported, and neither on any other agent', () => {
    const read = (fields: Record<string, unknown>) => parseInboxSnapshot({
      epoch: 1, as_of_seq: 3, sessions: [{ ...agent('s1', null), ...fields }],
    }).sessions[0];
    const link = { parent_session_id: 'b1', root_agent: 'build', numbers: [1, 2], fork_of: null, may_write: true };
    const sent = { asked_at: '2026-12-29T19:00:00Z', to: 'findings', arrived_at: null };
    expect(read({ sub_session: link, sub_session_report: { ...sent, mail_id: null } })).toMatchObject({ sub_session: link, sub_session_report: sent });
    expect(read({})).not.toHaveProperty('sub_session');
    expect(read({})).not.toHaveProperty('sub_session_report');
    for (const wrong of [{ numbers: [] }, { numbers: [0] }, { root_agent: 'sub_session' }, { may_write: null }]) {
      expect(() => read({ sub_session: { ...link, ...wrong } })).toThrow(MalformedBody);
    }
    expect(() => read({ sub_session_report: { ...sent, to: 'nobody' } })).toThrow(MalformedBody);
  });

  it('drops a session whose start failed once another start takes its number', () => {
    const start = (id: string, minute: number, fields: Partial<InboxAgent>) => ({
      ...agent(id, workItemUuid(1)), flow_agent: 'sub_session', launched_at: `2026-12-29T19:0${minute}:00Z`,
      sub_session: { parent_session_id: 'b1', root_agent: 'build', numbers: [1, 2], fork_of: null, may_write: true }, ...fields,
    });
    const failed = { state: 'failed', group: 'stopped', conversation_count: 0 } as const;
    const shown = (...sessions: unknown[]) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, sessions }).sessions.map(row => row.session_id);
    expect(shown(start('first', 1, failed))).toEqual(['first']);
    expect(shown(start('first', 1, failed), start('second', 2, failed))).toEqual(['second']);
    expect(shown(start('first', 1, failed), start('second', 2, {}))).toEqual(['second']);
    /* It failed after it had started, so its work is its own. */
    expect(shown(start('first', 1, { ...failed, conversation_count: 1 }), start('second', 2, {}))).toEqual(['first', 'second']);
  });

  it('reads the stops approved in the attempts an agent continues, and none where the sidecar sends none', () => {
    const read = (stops: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, sessions: [
      { ...agent('s1', null), approved_stops: stops },
    ] }).sessions[0].approved_stops;
    expect(read(['design', 'risks'])).toEqual(['design', 'risks']);
    expect(read([])).toEqual([]);
    expect(read(null)).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
    expect(() => read('design')).toThrow(MalformedBody);
    expect(() => read([7])).toThrow(MalformedBody);
  });

  it('reads the folder a Claude Code agent waits to trust, none from an older sidecar or of a kind this build does not know', () => {
    const folder = {
      kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
    };
    const read = (args: Record<string, unknown>) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, sessions: [
      { ...agent('s1', null, { state: 'waiting_on_trust', line_code: 'waiting_on_trust' }), line_args: args },
    ] }).sessions[0].line_args;
    expect(read({ trust_folder: folder, more_folders: 2 })).toMatchObject({ trust_folder: folder, more_folders: 2 });
    expect(read({ trust_folder: folder })).toMatchObject({ trust_folder: folder, more_folders: 0 });
    /* A folder inside a repository names the checkout's path and the name
       the sidecar gives it; a folder outside one has neither at all. */
    const inside = { ...folder, answerable: false, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork' };
    expect(read({ trust_folder: inside }).trust_folder).toEqual(inside);
    expect(read({ trust_folder: folder }).trust_folder).not.toHaveProperty('inside');
    expect(read({ trust_folder: folder }).trust_folder).not.toHaveProperty('inside_name');
    expect(read({})).toMatchObject({ trust_folder: null, more_folders: 0 });
    expect(read({ trust_folder: { ...folder, kind: 'library' }, more_folders: 1 }).trust_folder).toBeNull();
    for (const malformed of [
      { ...folder, answerable: 'yes' }, { ...folder, name: 7 }, { ...folder, inside: 7 }, { ...inside, inside_name: 7 }, 'mindsdb/anton',
    ]) {
      expect(() => read({ trust_folder: malformed }), JSON.stringify(malformed)).toThrow(MalformedBody);
    }
    expect(() => read({ trust_folder: folder, more_folders: -1 })).toThrow(MalformedBody);
  });

  it('reads whether the Project\'s trust question answers any folder the agent waits on, false when the sidecar leaves it out', () => {
    const read = (args: Record<string, unknown>) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, sessions: [
      { ...agent('s1', null, { state: 'waiting_on_trust', line_code: 'waiting_on_trust' }), line_args: args },
    ] }).sessions[0].line_args.answerable_any;
    expect([read({ answerable_any: true }), read({ answerable_any: false }), read({}), read({ answerable_any: null })]).toEqual([true, false, false, false]);
    expect(() => read({ answerable_any: 'yes' })).toThrow(MalformedBody);
  });

  it('reads the optional hand-off reference from older and current snapshots and rejects a malformed reference', () => {
    const read = (close_handoff: unknown) => parseInboxSnapshot({ epoch: 1, as_of_seq: 30, work_items: [{ ...workItem(1), close_handoff }] })
      .work_items[0].close_handoff;
    const handoff = { session_id: 'plan', sign_off_seq: 20, next_agent: 'build', handoff_seq: 30 };
    expect(read(undefined)).toBeUndefined();
    expect(read(null)).toBeNull();
    expect(read(handoff)).toEqual(handoff);
    expect(read({ ...handoff, handoff_seq: null })).toEqual({ ...handoff, handoff_seq: null });
    for (const invalid of [{ sign_off_seq: 0 }, { handoff_seq: 0 }, { handoff_seq: undefined }, { next_agent: 'unknown' }, { session_id: '' }]) {
      expect(() => read({ ...handoff, ...invalid })).toThrow(MalformedBody);
    }
  });

  it('reads a work item that carries no number, by its ID alone', () => {
    const item = workItem(1);
    expect(item).not.toHaveProperty('number');
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: [item] }).work_items).toEqual([item]);
  });

  /* The coordinator's suggestion rides on the work item and the to-do. */
  it("reads a work item's and a to-do's suggestion, null for none, and a suggestion it can't read as none", () => {
    const suggestion = {
      work_kind: 'small_fix', model: null, depth: 'lean', reason: 'One flaky test.', coordinator_name: 'coord-auth', stored_at: '2026-12-15T14:00:00Z',
    };
    const NO_PICK = { repositories: null, repositories_from: null };
    const items = [workItem(1, { suggestion: suggestion as never }), workItem(2, { item_type: 'todo', suggestion: { ...suggestion, depth: 'thorough' } as never }),
      workItem(3, { suggestion: null })];
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: items }).work_items.map(item => item.suggestion))
      .toEqual([{ ...suggestion, ...NO_PICK }, { ...suggestion, depth: 'thorough', ...NO_PICK }, null]);
    /* A newer sidecar's depth costs the suggestion, not the Inbox. */
    const newer = workItem(4, { suggestion: { ...suggestion, depth: 'deep' } as never });
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: [newer] }).work_items.map(item => item.suggestion)).toEqual([null]);
  });

  it("keeps each agent row's harness it knows, the user's own Codex included, and reads another as none", () => {
    const harnesses = ['claude_code', 'codex_engine', 'codex_tab', 'anton', 'a_newer_harness'];
    const body = { epoch: 1, as_of_seq: 3, sessions: harnesses.map(harness => agent(harness, null, { harness: harness as never })) };
    expect(parseInboxSnapshot(body).sessions.map(row => row.harness)).toEqual(['claude_code', 'codex_engine', 'codex_tab', 'anton', null]);
  });

  it("reads an ask's proposal, and a proposal out of the contract's shape as an error", () => {
    const proposal = {
      flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Build work item 00000012.', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha',
    };
    const body = (fields: object) => ({ epoch: 1, as_of_seq: 3, open_asks: [ask('next', { kind: 'next_agent', proposal: { ...proposal, ...fields } as never })] });
    expect(parseInboxSnapshot(body({})).open_asks[0].proposal).toEqual(proposal);
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('plain')] }).open_asks[0].proposal).toBeNull();
    expect(() => parseInboxSnapshot(body({ start_line: undefined }))).toThrow(MalformedBody);
    expect(() => parseInboxSnapshot(body({ proposed_by_session_id: undefined }))).toThrow(MalformedBody);
  });

  /* The sidecar sends the reason as free text: the window keeps the reasons
     its cards name, a kind change and Anton's refusals, and reads any other
     as `other`, so the ask still reads as reopened. */
  it.each([
    ['a launch failure', 'spawn_failed', 'spawn_failed'],
    ['a permission change', 'permission_changed', 'permission_changed'],
    ['a kind change', 'work_kind_changed', 'work_kind_changed'],
    ['Anton’s refusal', 'anton_too_old', 'anton_too_old'],
    ['a reason this build doesn’t know', 'a_later_builds_reason', 'other'],
    ['the repositories changed', 'repositories_changed', 'repositories_changed'],
    ['another reason this build doesn’t know', 'mode_changed', 'other'],
    ['no reason', null, null],
  ])("reads an ask's launch_failure_reason for %s", (_label, sent, read) => {
    const body = { epoch: 1, as_of_seq: 3, open_asks: [ask('next', { kind: 'next_agent', launch_failure_reason: sent as never })] };
    expect(parseInboxSnapshot(body).open_asks[0].launch_failure_reason).toBe(read);
  });

  it("leaves out a launch_failure_reason the sidecar leaves out, and refuses one that isn't text", () => {
    expect(parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('plain')] }).open_asks[0]).not.toHaveProperty('launch_failure_reason');
    const body = { epoch: 1, as_of_seq: 3, open_asks: [ask('next', { kind: 'next_agent', launch_failure_reason: 7 as never })] };
    expect(() => parseInboxSnapshot(body)).toThrow(MalformedBody);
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

  describe("a coordinator's change card", () => {
    const row = {
      action: 'set_priority', work_item_id: workItemUuid(12), value: 2, reason: 'It blocks the release.', selected: true,
      title: 'Fix the flaky login test', target_id: null, target_title: null, before: null, outcome: null, refusal: null, undo: false,
    } as const;
    const change = (fields: object = {}) => ask('change-1', { kind: 'work_item_change', changes: [row], ...fields });
    const read = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [change(fields)] }).open_asks[0];

    it('reads each row by its action, and an answered card in recent_change_cards with its Undo rows', () => {
      const split = { ...row, action: 'split' as const, value: 3 };
      expect(read({ changes: [row, split] }).changes).toEqual([row, { ...split, before: null }]);
      const answered = change({ state: 'answered', undo_available: [0],
        changes: [{ ...row, outcome: 'applied', undo: true, before: 3 }] });
      const recent = parseInboxSnapshot({ ...fourGroups(), recent_change_cards: [answered] }).recent_change_cards ?? [];
      expect(recent.map(card => [card.undo_available, card.changes?.[0].before])).toEqual([[[0], 3]]);
    });

    it('reads a refusal this build does not know as none, so the card words a plain reason', () => {
      expect(read({ changes: [{ ...row, outcome: 'refused', refusal: 'pr_merged' }] }).changes?.[0].refusal).toBeNull();
    });

    it.each([
      { undo_available: [1] }, { changes: [{ ...row, action: 'rename' }] }, { changes: [{ ...row, value: 7 }] },
      { changes: [{ ...row, action: 'set_kind', value: 'chat' }] }, { changes: [{ ...row, action: 'combine', target_id: null }] },
      { changes: [{ ...row, outcome: 'done' }] }, { changes: [{ ...row, reason: null }] },
    ])('rejects a change card out of shape (%j)', fields => {
      expect(() => read(fields)).toThrow(MalformedBody);
    });

    it('takes only answered change cards as recent ones', () => {
      expect(() => parseInboxSnapshot({ ...fourGroups(), recent_change_cards: [change()] })).toThrow(MalformedBody);
      expect(() => parseInboxSnapshot({ ...fourGroups(), recent_change_cards: [ask('q', { state: 'answered' })] })).toThrow(MalformedBody);
    });
  });

  describe("a Linear ask's write", () => {
    const ticket = { kind: 'ticket', team: 'ENG', priority: 2, title: 'Fix the flaky login test', description: '' } as const;
    const parts = { kind: 'sub_issues', team: 'ENG', priority: 2, parent: 'ENG-12',
      parts: [{ label: 'a', title: 'Wait for the cookie', description: 'For up to 5 seconds.' }] } as const;
    const update = { kind: 'update', team: 'ENG', issue: 'ENG-12', changes: [
      { label: 'status', before: 'Todo', after: 'In Review' },
      { label: 'description', before: 'Waits 500 ms.', after: '' },
      { label: 'relation', action: 'add', type: 'blocks', left: 'ENG-12', right: 'ENG-13' },
    ] } as const;
    const [status, , relation] = update.changes;

    it.each([
      ticket, { ...ticket, story_version: 3 }, { ...ticket, story_version: 3, replaces_story: true },
      { ...ticket, team_name: 'Engineering', published: { title: 'Fix the login test', description: 'CI fails.' } },
      parts, { ...parts, team_name: 'Engineering' }, update, { ...update, team_name: 'Engineering' },
    ])('reads the whole change it approves (%j)', write => {
      expect(parseLinearWrite(write)).toEqual(write);
      const open = { ...ask('linear', { kind: 'reaches_people' }), linear_write: write };
      expect(parseInboxSnapshot({ ...fourGroups(), open_asks: [open] }).open_asks[0].linear_write).toEqual(write);
    });

    it("leaves out the team's name, the User story's version and the approved text that the sidecar leaves out", () => {
      for (const write of [ticket, { ...ticket, team_name: null, story_version: null, published: null }]) {
        const read = parseLinearWrite(write);
        expect(read).not.toHaveProperty('story_version');
        expect(read).not.toHaveProperty('team_name');
        expect(read).not.toHaveProperty('published');
      }
      expect(parseLinearWrite(null)).toBeUndefined();
    });

    /* The card would offer a write it can't show. */
    it.each([
      { ...ticket, kind: 'comment' }, { ...ticket, team: '' }, { ...ticket, team_name: 7 }, { ...ticket, title: '' }, { ...ticket, description: null },
      { ...ticket, priority: 5 }, { ...ticket, story_version: '3' }, { ...ticket, replaces_story: 'true' }, { ...ticket, published: 'CI fails.' }, { ...ticket, published: { title: 'Fix the login test' } },
      { ...parts, priority: undefined }, { ...parts, parent: undefined }, { ...parts, parts: [] }, { ...parts, parts: [{ ...parts.parts[0], label: '' }] },
      { ...update, issue: null }, { ...update, changes: [] }, { ...update, changes: [{ ...status, label: 'assignee' }] },
      { ...update, changes: [{ ...status, after: undefined }] },
      { ...update, changes: [{ label: 'relation', before: '', after: 'ENG-12 blocks ENG-13' }] },
      { ...update, changes: [{ ...relation, action: 'replace' }] }, { ...update, changes: [{ ...relation, type: 'blocked_by' }] },
      { ...update, changes: [{ ...relation, right: '' }] },
    ])('rejects a write out of shape (%j)', write => {
      expect(() => parseLinearWrite(write)).toThrow(MalformedBody);
    });
  });

  it("reads the coordinator's notes for Plan as it wrote them, also with no suggestion, and none from an older sidecar", () => {
    const read = (notes: unknown) => parseInboxSnapshot({ ...fourGroups(), work_items: [{ ...workItem(1), suggestion: null, coordinator_notes: notes }] })
      .work_items[0].coordinator_notes;
    const notes = '- The test waits on a fixed port.\n- Ask about the timeout.';
    expect([read(notes), read(null), read(undefined)]).toEqual([notes, null, undefined]);
    for (const value of [3, [notes]]) expect(() => read(value), String(value)).toThrow(MalformedBody);
  });

  it("reads the version of the User story that holds the signed plan, and none before a sign-off or from an older sidecar", () => {
    const read = (signed: unknown) => parseInboxSnapshot({ ...fourGroups(), work_items: [{ ...workItem(1), signed_story_version: signed }] })
      .work_items[0].signed_story_version;
    expect([read(3), read(null), read(undefined)]).toEqual([3, null, undefined]);
    for (const value of ['3', 1.5, -1]) expect(() => read(value), String(value)).toThrow(MalformedBody);
  });

  it("reads whether a work item's Linear ticket can still be created, and rejects a work item that doesn't say", () => {
    const read = (takesTicket: unknown) => parseInboxSnapshot({ ...fourGroups(), work_items: [{ ...workItem(1), takes_linear_ticket: takesTicket }] })
      .work_items[0].takes_linear_ticket;
    expect([read(true), read(false)]).toEqual([true, false]);
    for (const value of [undefined, null, 'true', 1]) expect(() => read(value), String(value)).toThrow(MalformedBody);
  });

  it('reads whether a hand-off on a work item is on its way, reads none from a sidecar that predates it, and rejects one out of shape', () => {
    const read = (handoff: unknown) => parseInboxSnapshot({ ...fourGroups(), work_items: [{ ...workItem(1), handoff_under_way: handoff }] })
      .work_items[0].handoff_under_way;
    expect([read(true), read(false), read(undefined)]).toEqual([true, false, false]);
    for (const value of [null, 'true', 1]) expect(() => read(value), String(value)).toThrow(MalformedBody);
  });

  it("reads the Sign off that counts for a work item's current Plan, or none, and rejects a work item that doesn't say", () => {
    const read = (signOff: unknown) => parseInboxSnapshot({ ...fourGroups(), work_items: [{ ...workItem(1), start_sign_off: signOff }] })
      .work_items[0].start_sign_off;
    expect(read({ session_id: 'plan-2', linear_ticket_due: true })).toEqual({ session_id: 'plan-2', linear_ticket_due: true });
    expect(read(null)).toBeNull();
    for (const value of [undefined, 'plan-2', { session_id: 'plan-2' }, { session_id: '', linear_ticket_due: false },
      { session_id: 'plan-2', linear_ticket_due: 'true' }]) {
      expect(() => read(value), JSON.stringify(value)).toThrow(MalformedBody);
    }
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

  it('reads the ask that holds a queued ask, none from a sidecar that names no holder, and rejects a holder out of shape', () => {
    const read = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...ask('held', { queue_blocked: true }), ...fields }] })
      .open_asks[0].queue_blocked_by;
    expect(read({ queue_blocked_by: 'holder' })).toBe('holder');
    expect(read({ queue_blocked_by: null })).toBeNull();
    expect(read({})).toBeUndefined();
    expect(() => read({ queue_blocked_by: 7 })).toThrow(MalformedBody);
  });

  it('reads the hosted Claude Auto mark independently of the engine setting', () => {
    const next = ask('gate', { kind: 'next_agent' });
    const read = (fields: object) => parseInboxSnapshot({ ...fourGroups(), open_asks: [
      { ...next, permission: { engine_mode: 'workspace', skips_asks: true }, ...fields },
    ] }).open_asks[0];
    for (const mark of [true, false, null]) {
      expect(read({ claude_mindshub_skips_asks: mark })).toMatchObject({
        claude_mindshub_skips_asks: mark, permission: { engine_mode: 'workspace', skips_asks: true },
      });
    }
    expect(read({}).claude_mindshub_skips_asks).toBeUndefined();
    expect(() => read({ claude_mindshub_skips_asks: 'false' })).toThrow(MalformedBody);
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
      agent('conv-1', workItemUuid(1), { harness: 'anton', state: 'done', group: 'ended', line_code: 'chat_deleted' }),
      { ...agent('later', workItemUuid(2)), harness: 'a_newer_harness' },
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
    latest.open_asks.push(ask('new', { work_item_id: workItemUuid(2) }));
    latest.work_items = latest.work_items.filter(item => item.id !== workItemUuid(4));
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

it('leaves an outside edit of a standard off every work item, since Settings shows it under the standard’s row', () => {
  const standard = ask('std1', { kind: 'memory_change', memory_change: {
    slot: 'coding', scope: 'standards', external_version_id: '4', diff: '', initial_snapshot: false,
  } });
  const entries = buildEntries(parseInboxSnapshot({ epoch: 1, as_of_seq: 38, open_asks: [standard], work_items: [workItem(1), workItem(2)] }));
  expect(entries.map(row => row.hasOutsideEdit)).toEqual([false, false]);
});

it('tells an open outside edit of a standard from one of a memory slot', () => {
  const change = { external_version_id: '4', diff: '', initial_snapshot: false };
  const slot = ask('mem1', { kind: 'memory_change', memory_change: { ...change, slot: 'rules', scope: 'global' } });
  const standard = ask('std1', { kind: 'memory_change', memory_change: { ...change, slot: 'review', scope: 'standards' } });
  const answered = { ...standard, state: 'answered' as const };
  expect([slot, standard, answered].map(isOpenSlotChange)).toEqual([true, false, false]);
  expect([slot, standard, answered].map(isOpenStandardChange)).toEqual([false, true, false]);
});

it('takes an outside edit of a standard, and only a standard in the standards scope', () => {
  const change = { slot: 'coding', scope: 'standards', external_version_id: '4', diff: '+line', initial_snapshot: false };
  const store = (memory_change: object) => ({ epoch: 1, as_of_seq: 38, open_asks: [{ ...ask('std1', { kind: 'memory_change' }), memory_change }] });
  expect(parseInboxSnapshot(store(change)).open_asks[0].memory_change).toEqual(change);
  for (const bad of [{ ...change, slot: 'rules' }, { ...change, scope: 'global' }, { ...change, scope: 'repository' }, { ...change, slot: 'style' }]) {
    expect(() => parseInboxSnapshot(store(bad))).toThrow(MalformedBody);
  }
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

/* The sidecar's RuleItem validator lets only a repository fact name a
   repository, needs both of its repository fields, and keeps a fact in
   lessons, so an item that breaks any of these is out of the contract. */
it.each([
  ['a fact with no repository', { scope: 'repository', slot: 'lessons', repo_name: 'svc' }],
  ["a fact with no repository's name", { scope: 'repository', slot: 'lessons', repo: 'github.com/example-org/svc' }],
  ['a fact outside lessons', { scope: 'repository', slot: 'rules', repo: 'github.com/example-org/svc', repo_name: 'svc' }],
  ['a project rule that names a repository', { scope: 'project', slot: 'rules', repo: 'github.com/example-org/svc' }],
  ["a global lesson that names a repository's name", { scope: 'global', slot: 'lessons', repo_name: 'svc' }],
])('refuses a rule card holding %s', (_label, fields) => {
  const item = { text: 'Run make test.', rule_kind: null, quote: null, quote_turn_id: null, replaces: null, learned_by_anton: false, ...fields };
  expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [ask('rule-1', { kind: 'rule_proposal',
    rules: [item as unknown as RuleItem] })] })).toThrow(MalformedBody);
});

it('counts the rules, lessons and repository facts its open rule cards hold apart, and words each count', () => {
  const rule: RuleItem = { slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', quote: 'use a limit', quote_turn_id: 't1',
    scope: 'project', replaces: null, learned_by_anton: false };
  const fact: RuleItem = { ...rule, slot: 'lessons', text: 'Run make test.', rule_kind: null, quote: null, quote_turn_id: null,
    scope: 'repository', repo: 'github.com/example-org/svc', repo_name: 'svc', command: 'make test', evidence_seq: 5 };
  const card = (id: string, rules: RuleItem[]) => ask(id, { kind: 'rule_proposal', work_item_id: workItemUuid(1), rules });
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
  const checkout = (repo: string, tier_key: string | null) =>
    ({ resource_id: 'res-' + repo, repo, base_branch: 'main', branch_created_at: null, tier_key });
  const change = ask('mem-1', { kind: 'memory_change', project_id: 'p1', memory_change: {
    slot: 'lessons', scope: 'repository', repo: 'github.com/example-org/svc', external_version_id: '3', diff: '+a line',
    initial_snapshot: false,
  } });
  const entries = buildEntries(parseInboxSnapshot({ epoch: 1, as_of_seq: 90, open_asks: [change], work_items: [
    workItem(1, { repositories: [checkout('example-org/svc', 'github.com/example-org/svc')] }),
    workItem(2, { project_id: 'p2', repositories: [checkout('example-org/svc', 'github.com/example-org/svc')] }),
    workItem(3, { repositories: [checkout('example-org/billing', 'github.com/example-org/billing')] }),
    workItem(4, { project_id: 'p3', repositories: [checkout('other-org/example-org/svc', 'github.com/other-org/example-org/svc')] }),
    // The sidecar lowercases the key, so a remote with capitals still matches its card.
    workItem(5, { project_id: 'p4', repositories: [checkout('Example-Org/Svc', 'github.com/example-org/svc')] }),
    // The same path on another host is another repository.
    workItem(6, { project_id: 'p5', repositories: [checkout('example-org/svc', 'gitlab.example.com/example-org/svc')] }),
    // A checkout whose remote names no tier matches no card.
    workItem(7, { repositories: [checkout('example-org/svc', null)] }),
  ] }));
  expect(entries.map(row => row.hasOutsideEdit)).toEqual([true, true, false, false, true, false, false]);
});

it("reads a checkout's tier key, a sidecar's that sends none as none, and one that is no text as an error", () => {
  const row = { resource_id: 'res-1', repo: 'Example-Org/Svc', base_branch: 'main', branch_created_at: null };
  const read = (fields: object) => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, work_items: [
    { ...workItem(1), repositories: [{ ...row, ...fields }] },
  ] }).work_items[0].repositories?.[0].tier_key;
  expect(read({ tier_key: 'github.com/example-org/svc' })).toBe('github.com/example-org/svc');
  expect(read({ tier_key: null })).toBeNull();
  expect(read({})).toBeNull();
  expect(() => read({ tier_key: 7 })).toThrow(MalformedBody);
});

describe('a kept card', () => {
  const PLAN = { shows: 'plan', plan: '1. Add the export\n2. Test it', plan_truncated: true } as const;
  const DRAFT = { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'jdoe/export', base: 'staging', title: 'Add the CSV export' } } as const;
  const LINEAR = { shows: 'linear_write', linear_kind: 'ticket', summary: 'Create the ticket "Export fails on empty rows"' } as const;
  const askAgainOnly = { actions: ['ask_again', 'dismiss'] as const, answer_max_chars: null };
  const read = (kept: object, fields: object = {}) =>
    parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...keptAsk('kept-1'), kept: { ...KEPT_QUESTION, ...kept }, ...fields }] }).open_asks[0];

  it.each([
    ['a question it can answer', {}],
    ['a plan', { shown: PLAN, original_kind: 'plan_review', ...askAgainOnly }],
    ['a draft PR request', { shown: DRAFT, original_kind: 'reaches_people', cut: 'quit', ...askAgainOnly }],
    ['a Linear request', { shown: LINEAR, original_kind: 'reaches_people', cut: 'timeout', ...askAgainOnly }],
    ['a sent answer that may have reached the agent', { ...askAgainOnly, answer_may_have_reached: true }],
    ["a Sent card's hold", { send_hold: 'needs_you' }],
  ])('reads %s', (_name, kept) => {
    expect(read(kept).kept).toEqual({ ...KEPT_QUESTION, ...kept });
  });

  it.each<[string, object]>([
    ['a kind of copy this build does not know', { shown: { shows: 'page', page: 'x' } }],
    ['a cut this build does not know', { cut: 'crash' }],
    ['an action this build does not know', { actions: ['approve', 'dismiss'] }],
    ['no Dismiss', { actions: ['ask_again'] }],
    ['Answer on a plan', { shown: PLAN, actions: ['answer', 'ask_again', 'dismiss'] }],
    ['Answer with no bound', { answer_max_chars: null }],
    ['a bound of 0', { answer_max_chars: 0 }],
    ['no questions', { shown: { shows: 'questions', questions: [] } }],
    ['an original id past the bound', { kept_from: 'a'.repeat(257) }],
    ['an empty original id', { kept_from: '' }],
    ['an open time that is no time', { original_opened_at: 'yesterday' }],
    ['no may-have-reached flag', { answer_may_have_reached: undefined }],
    ['a hold this build does not know', { send_hold: 'sleeping' }],
    ['a draft PR with no title', { shown: { shows: 'draft_pr', draft_pr: { repo: 'r', head: 'h', base: 'b' } } }],
  ])('refuses the snapshot for %s', (_name, kept) => {
    expect(() => read(kept)).toThrow(MalformedBody);
  });

  it('refuses a kept card with no copy, another ask with a copy, and a kept card that carries an ask of its own', () => {
    expect(() => parseInboxSnapshot({ ...fourGroups(), open_asks: [{ ...keptAsk('kept-1'), kept: undefined }] })).toThrow(MalformedBody);
    expect(() => parseInboxSnapshot({ ...fourGroups(), open_asks: [ask('q', { kind: 'question', kept: KEPT_QUESTION })] })).toThrow(MalformedBody);
    expect(() => read({}, { plan: 'Ship it' })).toThrow(MalformedBody);
    expect(() => read({}, { questions: KEPT_QUESTION.shown.shows === 'questions' ? KEPT_QUESTION.shown.questions : [] })).toThrow(MalformedBody);
    expect(() => read({}, { draft_pr: DRAFT_PR })).toThrow(MalformedBody);
  });

  it('reads the same copy through parseKeptAsk alone', () => {
    expect(parseKeptAsk(KEPT_QUESTION)).toEqual(KEPT_QUESTION);
    expect(() => parseKeptAsk(null)).toThrow(MalformedBody);
  });

  it('moves its work item nowhere, and waits among its cut-off requests, oldest first', () => {
    const body = fourGroups();
    const before = buildEntries(body).find(row => row.item.id === workItemUuid(2))!;
    const on = { session_id: 'b1', work_item_id: workItemUuid(2) };
    const kept = [keptAsk('kept-2', {}, { ...on, opened_at: minutesAgo(5) }), keptAsk('kept-1', {}, { ...on, opened_at: minutesAgo(25) })];
    body.open_asks = [...body.open_asks, ...kept];
    const entry = buildEntries(body).find(row => row.item.id === workItemUuid(2))!;
    expect(titles(sideBarGroups(buildEntries(body)).needs_you)).toEqual(['A asks']);
    expect({ ...entry, cutOff: [] }).toEqual(before);
    expect(entry.cutOff.map(row => row.ask_id)).toEqual(['kept-1', 'kept-2']);
    expect(entrySignature(entry)).toBe(entrySignature(before));
  });
});

describe('an agent that waits for a reply', () => {
  const wait = { question: 'Fix it here too?', cut: false, turn_index: 3, since: minutesAgo(34) };
  const idle = agent('b1', workItemUuid(2), { group: 'idle', state: 'idle', state_since: minutesAgo(35), reply_wait: wait });
  const entryWith = (row: InboxAgent, open_asks: ReturnType<typeof ask>[] = []) =>
    buildEntries(snapshot({ work_items: [workItem(2, { session_ids: ['b1'] })], sessions: [row], open_asks }))[0];

  it('puts its work item under Needs you since the wait began, beside no ask', () => {
    const entry = entryWith(idle);
    expect(entry).toMatchObject({ standing: 'needs_you', since: wait.since, asks: [], prompt: null, wait: { kind: 'reply' } });
    expect(sideBarTime(inbox, entry, NOW, 'en')).toBe('waiting 34 min');
    expect(entryWith({ ...idle, reply_wait: undefined }).standing).toBe('idle');
    /* The next question is another wait, so the lists tell them apart. */
    expect(entrySignature(entry)).not.toBe(entrySignature(entryWith({ ...idle, reply_wait: { ...wait, turn_index: 4 } })));
  });

  it('waits with an ask from whichever began first', () => {
    const on = { session_id: 'b1', work_item_id: workItemUuid(2) };
    expect(entryWith(idle, [ask('later', { ...on, opened_at: minutesAgo(2) })]).wait?.kind).toBe('reply');
    expect(entryWith(idle, [ask('earlier', { ...on, opened_at: minutesAgo(50) })]).wait?.kind).toBe('ask');
  });

  it("moves no work item for a session's question, whose own page shows it", () => {
    expect(entryWith({ ...idle, flow_agent: 'sub_session' }).standing).not.toBe('needs_you');
  });

  it('reads from the sidecar as it is, and is absent from one that sends none', () => {
    const read = (reply: object) => parseInboxSnapshot({ ...fourGroups(), sessions: [{ ...idle, ...reply }] }).sessions[0].reply_wait;
    expect(read({ reply_wait: wait })).toEqual(wait);
    expect(read({ reply_wait: { ...wait, turn_index: null, cut: true } })).toEqual({ ...wait, turn_index: null, cut: true });
    expect(read({ reply_wait: undefined })).toBeUndefined();
    expect(() => read({ reply_wait: { ...wait, cut: 'yes' } })).toThrow(MalformedBody);
  });
});

describe("the asks only a Claude Code or Codex tab agent's Terminal shows", () => {
  const build = agent('b1', workItemUuid(2));
  const scope = { projectId: 'p1', workItemId: workItemUuid(2), epoch: 1, agent: (id: string) => (id === 'b1' ? build : undefined) };
  const own = (askId: string, fields: Parameters<typeof ask>[1] = {}) =>
    ask(askId, { session_id: 'b1', work_item_id: workItemUuid(2), storeEpoch: 1, ...fields });
  const ids = (asks: ReturnType<typeof ask>[]) => terminalPrompts(asks, scope).map(row => row.ask_id);
  /* A Codex tab's ask as the sidecar opens it from Codex's hooks. */
  const codex = (askId: string, fields: Parameters<typeof ask>[1] = {}) => own(askId, { harness: 'codex_tab', source: 'hook', ...fields });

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

  it("takes a Codex tab's permission while the Inbox holds it and once it is tab-only, and its Plan mode question, but not its agent question", () => {
    const curl = { type: 'command', command: 'curl -sI https://api.github.com', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] };
    expect(ids([
      codex('held', { grant: curl, answerable_in: ['inbox'], expiry_effect: 'tab_dialog', expires_at: minutesAgo(-0.5) }),
      codex('tab-only', { grant: curl, answerable_in: ['tab'] }),
      codex('mcp-tool', { grant: null, summary: 'mcp__linear__get_issue', answerable_in: ['tab'] }),
      codex('plan-mode', { kind: 'question', summary: 'request_user_input', questions: [], answerable_in: ['tab'] }),
      codex('inbox-question', { kind: 'question', answerable_in: ['inbox', 'tab'] }),
      codex('agent-question', { kind: 'question', answerable_in: ['tab'], source: 'mcp', expiry_effect: 'no_answer' }),
      codex('sign-off', { kind: 'sign_off', answerable_in: ['tab'] }),
    ])).toEqual(['held', 'tab-only', 'mcp-tool', 'plan-mode']);
  });

  it("takes each question and plan the agent's hook opened, which the Inbox may answer too", () => {
    expect(ids([
      own('hook-question', { kind: 'question', source: 'hook', harness: 'claude_code', answerable_in: ['inbox', 'tab'] }),
      own('hook-plan', { kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, plan: 'Retry', answerable_in: ['inbox', 'tab'] }),
      own('hook-plan-restarted', { kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, plan: 'Retry', answerable_in: ['tab'] }),
      own('sidecar-plan', { kind: 'plan_review', source: 'sidecar', answerable_in: ['inbox', 'tab'],
        handoff: { kind: 'plan', flow_agent: 'build', report_written: false } }),
    ])).toEqual(['hook-question', 'hook-plan', 'hook-plan-restarted']);
  });

  it("leaves out another store's, another project's, another work item's and another harness's asks", () => {
    expect(ids([
      own('older-store', { storeEpoch: 0 }),
      own('other-project', { project_id: 'p2' }),
      own('other-item', { work_item_id: workItemUuid(3) }),
      own('engine', { harness: 'codex_engine' }),
      own('anton', { harness: 'anton' }),
      codex('codex-older-store', { storeEpoch: 0 }),
      codex('codex-other-item', { work_item_id: workItemUuid(3) }),
      own('kept'),
    ])).toEqual(['kept']);
  });

  it("reads the harness from the agent's row when the ask names none", () => {
    const rowHarness = (harness: InboxAgent['harness']) =>
      ({ ...scope, agent: (id: string) => (id === 'b1' ? { ...build, harness } : undefined) });
    expect(terminalPrompts([own('permission')], rowHarness('codex_tab')).map(row => row.ask_id)).toEqual(['permission']);
    expect(terminalPrompts([own('permission')], rowHarness('codex_engine'))).toEqual([]);
    expect(terminalPrompts([own('permission')], rowHarness('anton'))).toEqual([]);
  });
});

describe("the asks an agent's page shows above its Terminal", () => {
  const build = agent('b1', workItemUuid(2));
  const scope = { projectId: 'p1', workItemId: workItemUuid(2), epoch: 1, sessionId: 'b1', agent: build, showsPrompts: true, hostedClaude: true };
  const own = (askId: string, fields: Parameters<typeof ask>[1] = {}) =>
    ask(askId, { session_id: 'b1', work_item_id: workItemUuid(2), storeEpoch: 1, opened_seq: 1, ...fields });
  const handoff = { kind: 'sign_off' as const, flow_agent: 'build' as const, report_written: true };
  const asks = [
    own('sign-off', { kind: 'sign_off', handoff }),
    own('permission'),
    own('agent-question', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer' }),
    own('page-question', { kind: 'question', page_id: 'pg_1' }),
    own('inbox-question', { kind: 'question', answerable_in: ['inbox', 'tab'] }),
    own('people', { kind: 'reaches_people' }),
    own('draft-pr', { kind: 'reaches_people', draft_pr: DRAFT_PR }),
    own('answered-draft-pr', { kind: 'reaches_people', draft_pr: DRAFT_PR, state: 'answered', decision: 'deny' }),
    own('other-agent', { session_id: 'b2' }),
    own('other-agent-draft-pr', { session_id: 'b2', kind: 'reaches_people', draft_pr: DRAFT_PR }),
    own('kept', { kind: 'kept_ask', kept: KEPT_QUESTION, answerable_in: ['inbox'] }),
    own('dismissed-kept', { kind: 'kept_ask', kept: KEPT_QUESTION, answerable_in: ['inbox'], state: 'withdrawn' }),
  ];

  it('puts its terminal prompts first, then its hand-offs, its own questions, its open draft PR asks and its open kept cards', () => {
    const { prompts, cards } = agentPageAsks(asks, scope);
    expect(prompts.map(row => row.ask_id)).toEqual(['permission']);
    expect(cards.map(row => row.ask_id)).toEqual(['permission', 'sign-off', 'agent-question', 'page-question', 'draft-pr', 'kept']);
  });

  it("shows no terminal prompt or agent question on a page that shows no hosted agent's Terminal", () => {
    const { prompts, cards } = agentPageAsks(asks, { ...scope, showsPrompts: false, hostedClaude: false });
    expect(prompts).toEqual([]);
    expect(cards.map(row => row.ask_id)).toEqual(['sign-off', 'page-question', 'draft-pr', 'kept']);
  });

  it("shows a Codex tab agent's held and tab-only permissions and its Plan mode question above its Terminal, but not its agent question", () => {
    const codexAgent = { ...build, harness: 'codex_tab' as const };
    const curl = { type: 'command' as const, command: 'curl -sI https://api.github.com', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] };
    const codex = (askId: string, fields: Parameters<typeof ask>[1] = {}) => own(askId, { harness: 'codex_tab', source: 'hook', ...fields });
    const { prompts, cards } = agentPageAsks([
      own('sign-off', { kind: 'sign_off', handoff }),
      codex('held', { grant: curl, answerable_in: ['inbox'], expiry_effect: 'tab_dialog', expires_at: minutesAgo(-0.5) }),
      codex('tab-only', { grant: curl, answerable_in: ['tab'] }),
      codex('plan-mode', { kind: 'question', summary: 'request_user_input', questions: [], answerable_in: ['tab'] }),
      codex('agent-question', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer' }),
      codex('other-agent', { session_id: 'b2', grant: curl, answerable_in: ['inbox'] }),
    ], { ...scope, agent: codexAgent, showsPrompts: true, hostedClaude: false });
    expect(prompts.map(row => row.ask_id)).toEqual(['held', 'tab-only', 'plan-mode']);
    expect(cards.map(row => row.ask_id)).toEqual(['held', 'tab-only', 'plan-mode', 'sign-off']);
  });

  /* The window can draw the close and the reopen of such an ask one at a time. */
  it("keeps the next agent's hand-off between the close and the reopen that a change of repositories makes, and no longer", () => {
    const next = own('next', { kind: 'next_agent', handoff: { ...handoff, kind: 'next' }, opened_seq: 12 });
    const closed = { ...next, state: 'withdrawn' as const, withdrawal_reason: 'repositories_changed' };
    const reopened = { ...next, opened_seq: 13 };
    const shown = (...rows: Parameters<typeof agentPageAsks>[0]) => agentPageAsks(rows, scope).cards;
    expect(shown(closed)).toEqual([closed]);
    expect(shown(closed, reopened)).toEqual([reopened]);
    expect(shown(closed, { ...reopened, state: 'answered' })).toEqual([]);
    expect(shown({ ...closed, withdrawal_reason: 'work_item_closed' })).toEqual([]);
  });

  it('keeps only open sign-offs of this agent, work item and project, even without a hand-off', () => {
    const signOff = own('waiting', { kind: 'sign_off', source: 'hook', handoff: null });
    const { cards, prompts } = agentPageAsks([
      signOff,
      { ...signOff, ask_id: 'closed', state: 'answered' },
      { ...signOff, ask_id: 'other-session', session_id: 'b2' },
      { ...signOff, ask_id: 'other-item', work_item_id: workItemUuid(3) },
      { ...signOff, ask_id: 'other-project', project_id: 'p2' },
    ], scope);
    expect(cards).toEqual([signOff]);
    expect(prompts).toEqual([]);
  });

  it("shows its own hook question and plan above its Terminal, answerable there or in the Inbox", () => {
    const hook = [own('hook-question', { kind: 'question', source: 'hook', harness: 'claude_code', answerable_in: ['inbox', 'tab'] }),
      own('hook-plan', { kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, plan: 'Retry', answerable_in: ['inbox', 'tab'] })];
    expect(agentPageAsks(hook, scope).prompts.map(row => row.ask_id)).toEqual(['hook-question', 'hook-plan']);
  });

  it("shows no terminal prompt before the agent's row arrives", () => {
    expect(agentPageAsks(asks, { ...scope, agent: undefined }).prompts).toEqual([]);
  });
});

describe('a page of the answers route', () => {
  const sentBack = ask('sent-back', { kind: 'sign_off', state: 'answered', decision: 'send_back', opened_seq: 9, closed_at: minutesAgo(5),
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, note: 'Name the audience first.' } });
  const started = { ...ask('started', { kind: 'next_agent', state: 'answered', decision: 'start', opened_seq: 8, closed_at: minutesAgo(9) }),
    go_pick: { flow_agent: 'build', harness: 'codex_engine', launch_mode: null, model: 'gpt-6.1', effort: 'high', ultracode: false,
      mode: 'manual', permission_mode: null } };
  /* The sidecar's cursor, which the desktop sends back as it came. */
  const cursor = '1797159389123456_8';

  it("reads each closed ask with its Send back note, its Start's pick and the next page's cursor", () => {
    const page = parseAnswerHistory({ asks: [sentBack, started], next_before: cursor });
    expect(page.next_before).toBe(cursor);
    expect(page.asks[0].handoff?.note).toBe('Name the audience first.');
    expect(page.asks[0].closed_at).toBe(sentBack.closed_at);
    expect(page.asks[0].go_pick).toBeNull();
    expect(page.asks[1].go_pick).toEqual({ harness: 'codex_engine', launch_mode: null, model: 'gpt-6.1', effort: 'high' });
    expect(parseAnswerHistory({ asks: [], next_before: null })).toEqual({ asks: [], next_before: null });
  });

  it('refuses an open ask, one with no close time, a note that is not text, a pick out of shape and a cursor that is not text', () => {
    expect(() => parseAnswerHistory({ asks: [{ ...ask('open'), closed_at: minutesAgo(1) }], next_before: null })).toThrow(MalformedBody);
    expect(() => parseAnswerHistory({ asks: [{ ...sentBack, closed_at: null }], next_before: null })).toThrow(MalformedBody);
    expect(() => parseAnswerHistory({ asks: [{ ...sentBack, handoff: { ...sentBack.handoff, note: 3 } }], next_before: null }))
      .toThrow(MalformedBody);
    expect(() => parseAnswerHistory({ asks: [{ ...started, go_pick: { harness: 'gemini' } }], next_before: null })).toThrow(MalformedBody);
    expect(() => parseAnswerHistory({ asks: [sentBack], next_before: 8 })).toThrow(MalformedBody);
    expect(() => parseAnswerHistory({ asks: [sentBack], next_before: '' })).toThrow(MalformedBody);
  });
});

it.each(['done', 'dropped'] as const)('keeps a %s item and new asks visible through an idle turn until its agent ends', state => {
  const item = workItem(12, { state, closed_reason: state, session_ids: ['writer'] });
  const session = agent('writer', item.id, { state: 'idle', group: 'idle' });
  const data = snapshot({ work_items: [item], sessions: [session], open_asks: [ask('permission', { session_id: 'writer' })] });
  const [entry] = buildEntries(data);
  expect(pillRows([entry], 'open')).toEqual([entry]);
  expect(pillRows([entry], state)).toEqual([]);
  expect(sideBarGroups([entry]).in_progress).toEqual([entry]);
  expect(entry.standing).toBe('in_progress');
  expect(entry.asks.map(row => row.ask_id)).toEqual(['permission']);
  expect(stateLabel(inbox, entry, NOW, 'en')).toMatch(/1 agent still running/i);
  const [ended] = buildEntries({ ...data, sessions: [{ ...session, group: 'ended', state: 'done' }] });
  expect(pillRows([ended], 'open')).toEqual([]);
  expect(sideBarGroups([ended]).in_progress).toEqual([]);
  expect(pillRows([ended], state)).toEqual([ended]);
});

describe('canMoveWorkItem', () => {
  it.each([
    ['work_item', 'draft', false, true],
    ['work_item', 'in_progress', true, true],
    ['work_item', 'done', false, false],
    ['work_item', 'dropped', false, false],
    ['work_item', 'combined', false, false],
    ['todo', 'draft', true, true],
    ['todo', 'done', false, false],
    ['todo', 'dropped', false, false],
  ] as const)('lets a %s in %s close (%s) and drop (%s)', (item_type, state, done, drop) => {
    const item = workItem(30, { item_type, state });
    expect(canMoveWorkItem(item, 'done')).toBe(done);
    expect(canMoveWorkItem(item, 'drop')).toBe(drop);
  });
});

describe('isOpenWorkItem', () => {
  it('counts a Draft and an item in progress as open, and Remind me later takes just those', () => {
    const states = ['draft', 'in_progress', 'done', 'dropped', 'combined'] as const;
    expect(states.map(state => isOpenWorkItem({ state }))).toEqual([true, true, false, false, false]);
    expect(states.map(state => canRemindWorkItem({ state }))).toEqual([true, true, false, false, false]);
  });
});

it('lets no agent the window is stopping keep a closed item under In progress, and keeps those the user kept', () => {
  const item = workItem(12, { state: 'done', closed_reason: 'done', session_ids: ['writer', 'reviewer'] });
  const data = snapshot({ work_items: [item], sessions: [agent('writer', item.id, { launch_seq: 3 }), agent('reviewer', item.id, { name: 'Review', launch_seq: 4 })] });
  const [kept] = buildEntries(data, Date.now(), new Set([stopKey('writer', 3)]));
  expect(kept.standing).toBe('in_progress');
  expect(kept.retained.map(row => row.session_id)).toEqual(['reviewer']);
  expect(stateLabel(inbox, kept, NOW, 'en')).toMatch(/1 agent still running/i);
  const [moved] = buildEntries(data, Date.now(), new Set([stopKey('writer', 3), stopKey('reviewer', 4)]));
  expect(moved.retained).toEqual([]);
  expect(moved.standing).toBe('done');
  /* A held row redraws when a Stop changes how many agents still run. */
  const [both] = buildEntries(data);
  expect(both.standing).toBe('in_progress');
  expect(entrySignature(both)).not.toBe(entrySignature(kept));
});

describe('heldStops', () => {
  const item = workItem(12, { state: 'done', closed_reason: 'done', session_ids: ['writer', 'reviewer'] });
  const writer = (fields: Partial<InboxAgent> = {}) => agent('writer', item.id, { launch_seq: 3, ...fields });
  const reviewer = agent('reviewer', item.id, { name: 'Review', launch_seq: 4 });
  const asked = new Set([stopKey('writer', 3), stopKey('reviewer', 4)]);
  const noMoves = new Map<string, unknown>();

  it('keeps every Stop while each launch is stopping on a closed work item, and gives back the same set', () => {
    const data = snapshot({ work_items: [item], sessions: [writer({ line_code: 'stopping_wrap_up' }), reviewer] });
    expect(heldStops(data, asked, noMoves)).toBe(asked);
  });

  it.each(['stop_wrap_up_unfinished', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_draft',
    'stop_wrap_up_waits_outside', 'stop_wrap_up_typed_not_sent'] as const)('drops the Stop of a launch whose line reads %s, and keeps the others', line_code => {
    const data = snapshot({ work_items: [item], sessions: [writer({ line_code }), reviewer] });
    const held = heldStops(data, asked, noMoves);
    expect([...held]).toEqual([stopKey('reviewer', 4)]);
    /* The launch counts as running again, so the done item stays under In progress. */
    const [entry] = buildEntries(data, Date.now(), held);
    expect(entry.standing).toBe('in_progress');
    expect(entry.retained.map(row => row.session_id)).toEqual(['writer']);
  });

  it("drops every Stop of a work item that is open again, and keeps another launch's Stop of the same agent", () => {
    const reopened = { ...item, state: 'in_progress' as const, closed_reason: null };
    const other = workItem(13, { state: 'done', closed_reason: 'done', session_ids: ['other'] });
    const data = snapshot({ work_items: [reopened, other], sessions: [writer(), reviewer, agent('other', other.id, { launch_seq: 9 })] });
    expect([...heldStops(data, new Set([...asked, stopKey('other', 9), stopKey('writer', 2)]), noMoves)])
      .toEqual([stopKey('other', 9), stopKey('writer', 2)]);
  });

  it('keeps the Stops of a work item the window moves until the snapshot shows it open with no move over it', () => {
    /* A Reopen's move shows the closed item open from the click: the Stops hold, so a failed Reopen puts the item back out of In progress. */
    const closedData = snapshot({ work_items: [item], sessions: [writer(), reviewer] });
    expect(heldStops(closedData, asked, new Map([[item.id, 'reopen']]))).toBe(asked);
    /* A Close's move over an item the snapshot still shows open: the Stops hold too. */
    const openData = snapshot({ work_items: [{ ...item, state: 'in_progress', closed_reason: null }], sessions: [writer(), reviewer] });
    expect(heldStops(openData, asked, new Map([[item.id, 'close']]))).toBe(asked);
    expect(heldStops(openData, asked, noMoves).size).toBe(0);
  });
});

/* A lean read leaves dropped work items and repositories out (followPart). */
describe('the parts a lean read leaves out', () => {
  const repo = { resource_id: 'r1', repo: 'repo-a', base_branch: 'main', branch_created_at: null, tier_key: 'repo-a' };
  const dropped = workItem(2, { title: 'Dropped', state: 'dropped', closed_reason: 'dropped' });

  it("names a dropped work item an agent's row points at, or one the snapshot doesn't hold, and stays so once it comes", () => {
    const lean = snapshot({ work_items: [workItem(1)], left_out: ['repositories', 'dropped'] });
    expect(namesDroppedItem(lean, [agent('a1', workItemUuid(1))])).toBe(false);
    expect(namesDroppedItem(lean, [agent('a2', workItemUuid(2))])).toBe(true);
    expect(namesDroppedItem({ ...lean, work_items: [workItem(1), dropped], left_out: ['repositories'] }, [agent('a2', workItemUuid(2))])).toBe(true);
    expect(namesDroppedItem(lean, [agent('a3', null)])).toBe(false);
    expect(namesDroppedItem(null, [agent('a2', workItemUuid(2))])).toBe(false);
  });

  it('gives a held snapshot the parts a later read sent, and keeps its own rows', () => {
    const held = snapshot({ work_items: [{ ...workItem(1, { title: 'Held title' }), repositories: null }], left_out: ['repositories', 'dropped'] });
    expect(withReadParts(held, held)).toBe(held);
    const latest = snapshot({ work_items: [workItem(1, { title: 'New title', repositories: [repo] }), dropped], left_out: [] });
    const merged = withReadParts(held, latest);
    expect(merged.left_out).toEqual([]);
    expect(merged.work_items.map(item => [item.title, item.repositories])).toEqual([['Held title', [repo]], ['Dropped', dropped.repositories]]);
    expect(withReadParts(held, { ...latest, left_out: ['dropped'] }).work_items.map(item => item.title)).toEqual(['Held title']);
  });
});

/* A Start's answer brings its new row before the next read of the state
   (StartedRows), and a read from before the create keeps it. */
describe("a Start's rows from its answer", () => {
  const read = snapshot({ epoch: 7, as_of_seq: 10, work_items: [workItem(1)], open_asks: [ask('a1', { work_item_id: workItemUuid(1) })] });
  const started = {
    epoch: 7, as_of_seq: 12, work_items: [{ ...workItem(2, { title: 'Started' }), repositories: null }],
    open_asks: [ask('a2', { work_item_id: workItemUuid(2) })],
  };

  it('reads the rows the answer carries', () => {
    const body = JSON.parse(JSON.stringify(started));
    const read = parseInboxSnapshot({ epoch: 7, as_of_seq: 12, work_items: body.work_items, open_asks: body.open_asks });
    expect(parseStartedRows(body)).toEqual({ epoch: 7, as_of_seq: 12, work_items: read.work_items, open_asks: read.open_asks });
    expect(parseStartedRows(body).work_items.map(item => [item.title, item.repositories])).toEqual([['Started', null]]);
    expect(() => parseStartedRows({ ...started, epoch: 'seven' })).toThrow();
  });

  it('joins the rows to a read from before them, once each, and to no read at or past them or of another store', () => {
    const shown = withStartedRows(read, [started]);
    expect(shown.work_items.map(item => item.title)).toEqual([workItem(1).title, 'Started']);
    expect(shown.open_asks.map(row => row.ask_id)).toEqual(['a1', 'a2']);
    expect(shown.as_of_seq).toBe(10);
    expect(withStartedRows(shown, [started])).toBe(shown);
    expect(withStartedRows({ ...read, as_of_seq: 12 }, [started])).toEqual({ ...read, as_of_seq: 12 });
    expect(withStartedRows({ ...read, epoch: 8 }, [started])).toEqual({ ...read, epoch: 8 });
  });

  /* A started row is lean, so a read that held every repository no longer
     does once the row joins it, and a view that follows them reads again. */
  it('marks the repositories left out when a joined row brings none', () => {
    expect(read.left_out).toEqual([]);
    expect(withStartedRows(read, [started]).left_out).toEqual(['repositories']);
    expect(withStartedRows({ ...read, left_out: ['repositories', 'dropped'] }, [started]).left_out).toEqual(['repositories', 'dropped']);
    const full = { ...started, work_items: [{ ...started.work_items[0], repositories: [] }] };
    expect(withStartedRows(read, [full]).left_out).toEqual([]);
  });
});
