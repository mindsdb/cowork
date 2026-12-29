import { describe, expect, it } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import type { AskProposal, FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries, type InboxAgent, type InboxWorkItem } from '../inbox/inboxModel';
import { startCard } from '../inbox/workItemControlView';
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

/* Plan, idle after its Sign off, whose answer carries `marks`. */
const idlePlan = agent('plan', ID, { name: 'Start work', flow_agent: 'start_work', group: 'idle', state: 'idle' });
function planSignedOff(marks: Record<string, unknown> = {}): WorkItemEvent[] {
  return [event('ask.opened', { ask_id: 'so-plan', kind: 'sign_off' }), event('ask.answered', { ask_id: 'so-plan', decision: 'sign_off', ...marks })]
    .map(row => ({ ...row, session_id: 'plan' }));
}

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

  it('says what an off next step waits for: the sign-off, the hand-off after it, or a Start that waits for its launch', () => {
    const waits = (sessions: InboxAgent[], history: WorkItemEvent[]) => addEntries(entry({}, sessions), history)[0];
    expect(waits([startWork, workingBuild], [])).toEqual(expect.objectContaining({ state: 'off', waits: 'sign_off' }));
    /* Signed off, Build still runs while it writes its hand-off. */
    expect(waits([startWork, workingBuild], signedOff)).toEqual(expect.objectContaining({ state: 'off', waits: 'handoff' }));
    /* Signed off with its draft PR due: Build hands off itself once the PR is open. */
    const prDue = [event('ask.opened', { ask_id: 'so-2', kind: 'sign_off' }),
      event('ask.answered', { ask_id: 'so-2', decision: 'sign_off', continue_line: true })];
    expect(waits([startWork, idleBuild], prDue)).toEqual(expect.objectContaining({ state: 'off', waits: 'handoff' }));
    /* The user pressed Start on Build's next-agent ask, and the launch waits. */
    const started = [...signedOff, event('ask.opened', { ask_id: 'go-1', kind: 'next_agent' }),
      event('ask.answered', { ask_id: 'go-1', decision: 'start', pick: { flow_agent: 'review' } })];
    expect(waits([startWork, idleBuild], started)).toEqual(expect.objectContaining({ state: 'off', waits: 'start' }));
    /* An entry that is on, or still checking, waits for nothing. */
    expect(waits([startWork, idleBuild], signedOff)).toEqual(expect.objectContaining({ state: 'on', waits: null }));
    expect(addEntries(entry({}, [startWork, idleBuild]), 'loading')[0]).toEqual(expect.objectContaining({ state: 'checking', waits: null }));
  });

  /* The snapshot's start_sign_off says whether the Sign off that counts
     for Plan left the ticket due and it can still be created. */
  it("says that Build waits for the Linear ticket, not for Scope's hand-off, while the ticket is due after Scope's sign-off", () => {
    const next = (ticketDue: boolean, history: WorkItemEvent[], plan = idlePlan) => addEntries(entry({ flow_step: 'start_work',
      takes_linear_ticket: ticketDue, start_sign_off: { session_id: 'plan', linear_ticket_due: ticketDue } }, [plan]), history)[0];
    const due = planSignedOff({ continue_line: true, linear_ticket_due: true });
    expect(next(true, due)).toEqual(expect.objectContaining({ agent: 'build', state: 'off', waits: 'ticket' }));
    expect(next(true, due, agent('plan', ID, { name: 'Start work', flow_agent: 'start_work' })))
      .toEqual(expect.objectContaining({ state: 'off', waits: 'ticket' }));
    /* The same Plan with no ticket due, or whose ticket is recorded or can no longer be created, holds nothing. */
    expect(next(false, planSignedOff())).toEqual(expect.objectContaining({ state: 'on', waits: null }));
    expect(next(false, due)).toEqual(expect.objectContaining({ state: 'on', waits: null }));
    /* Before the Sign off that counts, Build waits for that. */
    expect(addEntries(entry({ flow_step: 'start_work' }, [idlePlan]), due)[0]).toEqual(expect.objectContaining({ state: 'off', waits: 'sign_off' }));
  });

  it("turns the next step on while Build's hand-off already proposes it, before the history loads", () => {
    const waiting = entry({}, [startWork, idleBuild], [handoff('review')]);
    expect(addEntries(waiting, 'loading')[0]).toEqual(expect.objectContaining({ kind: 'next', state: 'on' }));
    /* A hand-off that proposes another agent leaves it to the history. */
    expect(addEntries(entry({}, [startWork, idleBuild], [handoff('build')]), 'loading')[0])
      .toEqual(expect.objectContaining({ kind: 'next', state: 'checking' }));
  });

  it("keeps the next step off when the history didn't load, since the route opens Review's ask without Build's sign-off", () => {
    expect(addEntries(entry({}, [startWork, idleBuild]), 'failed')[0])
      .toEqual(expect.objectContaining({ kind: 'next', state: 'off', waits: 'check' }));
    expect(addEntries(entry({}, [startWork, workingBuild]), 'failed')[0])
      .toEqual(expect.objectContaining({ kind: 'next', state: 'off', waits: 'check' }));
  });

  it("is on exactly where the work item page offers the next step's Start", () => {
    /* The page offers it through its Start card (startCard), or through an
       open hand-off ask of the current agent that proposes it, whose own
       Start the page shows. */
    const pageOffers = (source: ReturnType<typeof entry>, history: WorkItemEvent[]) =>
      startCard(source, history)?.kind === 'next' || source.asks.some(row => row.state === 'open' && row.handoff
        && row.session_id === 'build' && row.kind === 'next_agent' && row.proposal?.flow_agent === 'review');
    const prDue = [event('ask.opened', { ask_id: 'so-3', kind: 'sign_off' }),
      event('ask.answered', { ask_id: 'so-3', decision: 'sign_off', continue_line: true })];
    const started = [...signedOff, event('ask.opened', { ask_id: 'go-2', kind: 'next_agent' }),
      event('ask.answered', { ask_id: 'go-2', decision: 'start', pick: { flow_agent: 'review' } })];
    const endedBuild = agent('build', ID, { group: 'ended', state: 'interrupted' });
    const waitingBuild = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' });
    const states: [string, ReturnType<typeof entry>, WorkItemEvent[]][] = [
      ['working, not signed off', entry({}, [startWork, workingBuild]), []],
      ['waiting on the user, not signed off', entry({}, [startWork, waitingBuild]), []],
      ['idle, not signed off', entry({}, [startWork, idleBuild]), []],
      ['signed off, still running', entry({}, [startWork, workingBuild]), signedOff],
      ['signed off, draft PR due', entry({}, [startWork, idleBuild]), prDue],
      ['idle and signed off', entry({}, [startWork, idleBuild]), signedOff],
      ['done', entry({}, [startWork, doneBuild]), []],
      ['"Review is next" open', entry({}, [startWork, idleBuild], [handoff('review')]), signedOff],
      ['Review\'s Start given, launch pending', entry({}, [startWork, idleBuild]), started],
      ['ended without a hand-off', entry({}, [startWork, endedBuild]), []],
      ['Scope signed off, Linear ticket due', entry({ flow_step: 'start_work', takes_linear_ticket: true,
        start_sign_off: { session_id: 'plan', linear_ticket_due: true } }, [idlePlan]), planSignedOff({ linear_ticket_due: true })],
      ['Scope signed off, Linear ticket recorded', entry({ flow_step: 'start_work',
        start_sign_off: { session_id: 'plan', linear_ticket_due: false } }, [idlePlan]), planSignedOff({ linear_ticket_due: true })],
      ['Scope not signed off', entry({ flow_step: 'start_work' }, [idlePlan]), planSignedOff({ linear_ticket_due: true })],
    ];
    for (const [name, source, history] of states) {
      const next = addEntries(source, history).find(item => item.kind === 'next');
      expect([name, next?.state === 'on']).toEqual([name, pageOffers(source, history)]);
    }
  });

  it('ends the current agent first while it has not ended, and not once it has', () => {
    const again = (sessions: InboxAgent[]) => addEntries(entry({}, sessions), []).find(item => item.kind === 'again');
    expect(again([startWork, workingBuild])).toEqual(expect.objectContaining({ ends: expect.objectContaining({ session_id: 'build' }) }));
    expect(again([startWork, idleBuild])).toEqual(expect.objectContaining({ ends: expect.objectContaining({ session_id: 'build' }) }));
    expect(again([startWork, doneBuild])).toEqual(expect.objectContaining({ ends: null }));
  });

  it("offers only a run again on its flow's last step, and Answer after a general work item's Scope", () => {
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

describe("the next step after a Scope whose Sign off the snapshot counts", () => {
  /* Plan 2 runs again on Plan 1's signed draft and opens no sign-off of its
     own, so its history holds none (carried_start_draft in cowork-server's
     cowork/factory/handoffs.py). */
  const firstPlan = agent('plan-1', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
  const secondPlan = agent('plan-2', ID, { name: 'Start work', flow_agent: 'start_work', group: 'idle', state: 'idle' });
  const rerun = (ticketDue: boolean) => entry({ flow_step: 'start_work', takes_linear_ticket: ticketDue,
    start_sign_off: { session_id: 'plan-2', linear_ticket_due: ticketDue } }, [firstPlan, secondPlan]);

  it("says Build waits for the Linear ticket, not for a sign-off, and turns on once the ticket can't be created", () => {
    expect(addEntries(rerun(true), planSignedOff({ linear_ticket_due: true }))[0])
      .toEqual(expect.objectContaining({ agent: 'build', state: 'off', waits: 'ticket' }));
    expect(addEntries(rerun(false), planSignedOff({ linear_ticket_due: true }))[0])
      .toEqual(expect.objectContaining({ agent: 'build', state: 'on', waits: null }));
  });

  /* Plan ended with its ticket due, so its ended card offers Run again alone;
     once the ticket can't be created, the route settles that card through
     its own Start. */
  it("turns on beside an ended Scope's card that proposes nothing once the ticket can no longer be created", () => {
    const donePlan = agent('plan', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
    const card = ask('ended-plan', { kind: 'next_agent', session_id: 'plan', work_item_id: ID, proposal: null,
      handoff: { kind: 'ended', flow_agent: 'start_work', report_written: true, redo_of: null } } as Partial<FactoryAsk>);
    const history = [...planSignedOff({ linear_ticket_due: true }), { ...event('ask.opened', { ask_id: 'ended-plan', kind: 'next_agent',
      handoff: { kind: 'ended', flow_agent: 'start_work', report_written: true, redo_of: null } }), session_id: 'plan' }];
    const ended = (ticketDue: boolean) => entry({ flow_step: 'start_work', takes_linear_ticket: ticketDue,
      start_sign_off: { session_id: 'plan', linear_ticket_due: ticketDue } }, [donePlan], [card]);
    expect(addEntries(ended(false), history)[0]).toEqual(expect.objectContaining({ agent: 'build', state: 'on', waits: null }));
    expect(addEntries(ended(true), history)[0]).toEqual(expect.objectContaining({ agent: 'build', state: 'off', waits: 'ticket' }));
  });
});
