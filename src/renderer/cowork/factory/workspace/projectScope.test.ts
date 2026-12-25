import { describe, expect, it } from 'vitest';
import { countOpenFactoryAsks } from '../../../../shared/factory-notifications';
import { agent, ask, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries, type InboxSnapshot } from '../inbox/inboxModel';
import type { FactoryInbox, InboxLoad } from '../inbox/useFactoryInbox';
import { openAsksByProject, scopeInbox, scopeLoad, scopeSnapshot, windowScope, withoutCoordinatorsOf } from './projectScope';

/* Cowork runs general (p1) and auth (p2). */
const runs = (id: string) => id === 'p1' || id === 'p2';

/* Two projects: general (p1) with one work item, its agent and one open ask;
   auth (p2) with one work item, its agent and two open asks. */
function twoProjects(): InboxSnapshot {
  return snapshot({
    work_items: [workItem(1), workItem(2, { project_id: 'p2' })],
    sessions: [agent('b1', workItemUuid(1)), agent('b2', workItemUuid(2), { project_id: 'p2' })],
    open_asks: [
      ask('a1', { session_id: 'b1', work_item_id: workItemUuid(1) }),
      ask('a2', { session_id: 'b2', work_item_id: workItemUuid(2), project_id: 'p2' }),
      ask('a3', { session_id: 'b2', work_item_id: workItemUuid(2), project_id: 'p2' }),
    ],
    unread: [
      { entry_key: workItemUuid(1), last_read_seq: 0, marked_seq: 1, unread_reason: null, unread_params: {} },
      { entry_key: workItemUuid(2), last_read_seq: 0, marked_seq: 1, unread_reason: null, unread_params: {} },
    ],
    session_costs: [
      { session_id: 'b1', usd_priced: 1, unpriced_requests: 0, usd_list: null, working_seconds: 1, served_by: [], cost_unavailable: false },
      { session_id: 'b2', usd_priced: 2, unpriced_requests: 0, usd_list: null, working_seconds: 2, served_by: [], cost_unavailable: false },
    ],
    recent_rule_saves: [ask('r1'), ask('r2', { project_id: 'p2' })],
  });
}

function load(snap: InboxSnapshot | null): InboxLoad {
  return { snapshot: snap, loading: false, failed: false, stale: false, retry: () => {} } as unknown as InboxLoad;
}

function inbox(snap: InboxSnapshot): FactoryInbox {
  const entries = buildEntries(snap, NOW);
  return {
    load: load(snap), entries, latest: entries, listSnapshot: snap,
    openAskCount: countOpenFactoryAsks(snap.open_asks, snap.sessions, new Set()),
  } as unknown as FactoryInbox;
}

describe("the window's project scope", () => {
  it("keeps only the project's work items, agents, asks, New marks and costs", () => {
    const auth = scopeSnapshot(twoProjects(), windowScope('p2', runs)!);
    expect(auth.work_items.map(item => item.id)).toEqual([workItemUuid(2)]);
    expect(auth.sessions.map(row => row.session_id)).toEqual(['b2']);
    expect(auth.open_asks.map(row => row.ask_id)).toEqual(['a2', 'a3']);
    expect(auth.unread.map(row => row.entry_key)).toEqual([workItemUuid(2)]);
    expect(auth.session_costs.map(row => row.session_id)).toEqual(['b2']);
    expect(auth.recent_rule_saves?.map(row => row.ask_id)).toEqual(['r2']);
  });

  it("scopes the lists' rows, held snapshot and open-ask count, and keeps the whole Inbox for the pages that show one item", () => {
    const whole = inbox(twoProjects());
    const auth = scopeInbox(whole, windowScope('p2', runs), NOW);
    expect(auth.entries.map(entry => entry.item.id)).toEqual([workItemUuid(2)]);
    expect(auth.listSnapshot?.sessions.map(row => row.session_id)).toEqual(['b2']);
    expect(auth.openAskCount).toBe(2);
    expect(auth.latest).toBe(whole.latest);
    expect(auth.load).toBe(whole.load);
  });

  it('leaves the Inbox and its load whole while no project is open', () => {
    const whole = inbox(twoProjects());
    expect(windowScope(null, runs)).toBeNull();
    expect(scopeInbox(whole, null, NOW)).toBe(whole);
    expect(scopeLoad(whole.load, null)).toBe(whole.load);
  });

  it("scopes the Agents list's load to the project, and leaves a load with no snapshot as it is", () => {
    const scoped = scopeLoad(load(twoProjects()), windowScope('p1', runs));
    expect(scoped.snapshot?.sessions.map(row => row.session_id)).toEqual(['b1']);
    const empty = load(null);
    expect(scopeLoad(empty, windowScope('p1', runs))).toBe(empty);
  });

  it("keeps the rows of a project Cowork can't run in every scope, since no pick could reach them", () => {
    const gone = snapshot({
      work_items: [workItem(1), workItem(3, { project_id: 'gone' })],
      sessions: [agent('b1', workItemUuid(1)), agent('b3', workItemUuid(3), { project_id: 'gone' })],
    });
    const auth = scopeSnapshot(gone, windowScope('p2', runs)!);
    expect(auth.work_items.map(item => item.id)).toEqual([workItemUuid(3)]);
    expect(auth.sessions.map(row => row.session_id)).toEqual(['b3']);
  });

  it('counts what needs the user in each project, for the switcher, and leaves out a project with nothing open', () => {
    const counts = openAsksByProject(twoProjects(), NOW);
    expect([...counts]).toEqual([['p1', 1], ['p2', 2]]);
    const quiet = snapshot({ sessions: [agent('b3', null, { project_id: 'p3' })] });
    expect(openAsksByProject(quiet, NOW).size).toBe(0);
    expect(openAsksByProject(null, NOW).size).toBe(0);
  });

  it("counts a coordinator that waits with no ask, at its trust prompt, as one on its project", () => {
    const trust = snapshot({ sessions: [agent('c2', null, { project_id: 'p2', flow_agent: 'coordinator', state: 'waiting_on_trust', group: 'needs_you' })] });
    expect([...openAsksByProject(trust, NOW)]).toEqual([['p2', 1]]);
  });

  it("leaves out the coordinators of the projects the window just deleted, and nothing else of theirs", () => {
    const listed = snapshot({
      work_items: [workItem(2, { project_id: 'p2' })],
      sessions: [
        agent('c1', null, { flow_agent: 'coordinator' }),
        agent('c2', null, { project_id: 'p2', flow_agent: 'coordinator' }),
        agent('b2', workItemUuid(2), { project_id: 'p2' }),
      ],
    });
    const whole = inbox(listed);
    const shown = withoutCoordinatorsOf(whole, new Set(['p2']));
    expect(shown.load.snapshot?.sessions.map(row => row.session_id)).toEqual(['c1', 'b2']);
    expect(shown.listSnapshot?.sessions.map(row => row.session_id)).toEqual(['c1', 'b2']);
    expect(shown.load.snapshot?.work_items).toBe(listed.work_items);
    // The same Inbox while nothing leaves, so no reader of it draws again.
    expect(withoutCoordinatorsOf(whole, new Set())).toBe(whole);
    expect(withoutCoordinatorsOf(shown, new Set(['p2']))).toBe(shown);
  });
});
