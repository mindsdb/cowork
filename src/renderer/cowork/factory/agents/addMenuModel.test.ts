import { describe, expect, it } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import type { AskProposal, FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries, type InboxAgent, type InboxWorkItem } from '../inbox/inboxModel';
import { addEntries, offersAdd } from './addMenuModel';

const ID = workItemUuid(12);

function entry(fields: Partial<InboxWorkItem>, sessions: InboxAgent[], openAsks: FactoryAsk[] = []) {
  return buildEntries(snapshot({
    work_items: [workItem(12, { session_ids: sessions.map(row => row.session_id), ...fields })], sessions, open_asks: openAsks,
  }))[0];
}

const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
const idleBuild = agent('build', ID, { group: 'idle', state: 'idle' });
const workingBuild = agent('build', ID);
const doneBuild = agent('build', ID, { group: 'ended', state: 'done' });

let seq = 0;
function event(kind: string, data: Record<string, unknown>): WorkItemEvent {
  seq += 1;
  return { seq, kind, at: minutesAgo(60 - seq), session_id: 'build', work_item_id: ID, harness: 'claude_code', source: 'window', data };
}
/* Build's Sign off, answered. */
const signedOff = [event('ask.opened', { ask_id: 'so-1', kind: 'sign_off' }), event('ask.answered', { ask_id: 'so-1', decision: 'sign_off' })];

/* Build's open hand-off ask that proposes `flowAgent`, as the sidecar's
   "Review is next" card carries it. */
function handoff(flowAgent: 'review' | 'build'): FactoryAsk {
  const proposal: AskProposal = { harness: 'claude_code', effort: 'high', flow_agent: flowAgent, launch_mode: 'own_login', model: null,
    ultracode: false, start_line: 'Review the PR.', proposed_by_session_id: null, proposed_by_name: null };
  return ask('next-1', { kind: 'next_agent', session_id: 'build', work_item_id: ID, proposal,
    handoff: { kind: 'next', flow_agent: 'build', report_written: true, redo_of: null } } as Partial<FactoryAsk>);
}

describe('offersAdd', () => {
  it('offers the "+" on a work item in progress on a step of its flow with an agent on that step', () => {
    expect(offersAdd(entry({}, [startWork, idleBuild]))).toBe(true);
    expect(offersAdd(entry({}, [startWork, doneBuild]))).toBe(true);
  });

  it('offers no "+" on a Draft, a done, dropped or combined work item, a to-do, or one with no current agent', () => {
    for (const state of ['draft', 'done', 'dropped'] as const) expect(offersAdd(entry({ state }, [startWork, idleBuild]))).toBe(false);
    expect(offersAdd(entry({ combined_into: workItemUuid(13), state: 'dropped' }, [startWork, idleBuild]))).toBe(false);
    expect(offersAdd(entry({ item_type: 'todo' }, [startWork, idleBuild]))).toBe(false);
    expect(offersAdd(entry({ flow_step: null }, [startWork, idleBuild]))).toBe(false);
    expect(offersAdd(entry({}, [startWork]))).toBe(false);
    /* Debug is no step of a small fix's flow. */
    expect(offersAdd(entry({ flow_step: 'debug' }, [startWork, idleBuild]))).toBe(false);
  });
});

describe('addEntries', () => {
  it('offers the next step and the current one again, and no other agent', () => {
    const entries = addEntries(entry({}, [startWork, idleBuild]), signedOff);
    expect(entries.map(item => [item.kind, item.agent])).toEqual([['next', 'review'], ['again', 'build']]);
  });

  it("keeps the next step off until the current one is signed off, as the work item page's Start does", () => {
    expect(addEntries(entry({}, [startWork, idleBuild]), [])[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'off' }));
    expect(addEntries(entry({}, [startWork, workingBuild]), signedOff)[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'off' }));
    expect(addEntries(entry({}, [startWork, idleBuild]), signedOff)[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'on' }));
    expect(addEntries(entry({}, [startWork, doneBuild]), [])[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'on' }));
  });

  it("turns the next step on while Build's hand-off already proposes it, before the history loads", () => {
    const waiting = entry({}, [startWork, idleBuild], [handoff('review')]);
    expect(addEntries(waiting, 'loading')[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'on' }));
    /* A hand-off that proposes another agent leaves it to the history. */
    expect(addEntries(entry({}, [startWork, idleBuild], [handoff('build')]), 'loading')[0])
      .toEqual(expect.objectContaining({ kind: 'next', state: 'checking' }));
  });

  it("leaves the next step on when the history didn't load, for the route's refusal to say why", () => {
    expect(addEntries(entry({}, [startWork, idleBuild]), 'failed')[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'on' }));
  });

  it('ends the current agent first while it has not ended, and not once it has', () => {
    const again = (sessions: InboxAgent[]) => addEntries(entry({}, sessions), []).find(item => item.kind === 'again');
    expect(again([startWork, workingBuild])).toEqual(expect.objectContaining({ ends: expect.objectContaining({ session_id: 'build' }) }));
    expect(again([startWork, idleBuild])).toEqual(expect.objectContaining({ ends: expect.objectContaining({ session_id: 'build' }) }));
    expect(again([startWork, doneBuild])).toEqual(expect.objectContaining({ ends: null }));
  });

  it("offers only a run again on its flow's last step, and Answer after a general work item's Start work", () => {
    const review = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle' });
    expect(addEntries(entry({ flow_step: 'review' }, [startWork, doneBuild, review]), []).map(item => [item.kind, item.agent]))
      .toEqual([['again', 'review']]);
    const general = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'idle', state: 'idle' });
    expect(addEntries(entry({ work_kind: 'general', flow_step: 'start_work' }, [general]), []).map(item => [item.kind, item.agent]))
      .toEqual([['next', 'answer'], ['again', 'start_work']]);
  });

  it('offers nothing where the bar offers no "+"', () => {
    expect(addEntries(entry({ state: 'done' }, [startWork, doneBuild]), [])).toEqual([]);
  });
});
