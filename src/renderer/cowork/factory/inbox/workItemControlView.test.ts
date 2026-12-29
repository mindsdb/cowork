import { describe, expect, it } from 'vitest';
import type { FlowAgent, WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxWorkItem } from './inboxModel';
import {
  closeCard, continueAsk, continueLine, externalWriteDue, endedWithoutHandoff, goPending, handOffSignedOff, showsDraftFrame, signedOff, signedOffAt,
  signOffAgent, startCard, waitsForTicket, type ContinueAgent, type HandOffAgent,
} from './workItemControlView';
import type { FactoryAsk } from '../asks/types';

const ID = workItemUuid(12);

function entry(fields: Partial<InboxWorkItem>, sessions: InboxAgent[], openAsks: FactoryAsk[] = []) {
  return buildEntries(snapshot({
    work_items: [workItem(12, { session_ids: sessions.map(row => row.session_id), ...fields })], sessions, open_asks: openAsks,
  }))[0];
}

const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
const idleBuild = agent('build', ID, { group: 'idle', state: 'idle' });
const doneBuild = agent('build', ID, { group: 'ended', state: 'done' });

let seq = 0;
function event(kind: string, sessionId: string, data: Record<string, unknown>): WorkItemEvent {
  seq += 1;
  return { seq, kind, at: minutesAgo(60 - seq), session_id: sessionId, work_item_id: ID, harness: 'claude_code', source: 'window', data };
}
/* A sign-off ask of `sessionId`, answered `decision`. `continueLine` marks
   the answer as the sidecar marks a Sign off whose agent's own work goes on
   after it, such as a writer's draft PR (`continue_line` on the
   ask.answered event, which carries it only when set). */
function signOff(sessionId: string, askId: string, decision: string, continueLine = false): WorkItemEvent[] {
  return [event('ask.opened', sessionId, { ask_id: askId, kind: 'sign_off' }),
    event('ask.answered', sessionId, { ask_id: askId, decision, ...(continueLine ? { continue_line: true } : {}) })];
}
/* Plan, signed off with the work item's Linear ticket due, as `_decide` in
   cowork-server's handoff_answers.py marks the answer. It marks
   `continue_line` too for a harness whose Sign off line Cowork types, and
   not for an Anton agent's. */
const idlePlan = agent('plan', ID, { name: 'Start work', flow_agent: 'start_work', group: 'idle', state: 'idle' });
function ticketSignOff(continueLine = true): WorkItemEvent[] {
  return [event('ask.opened', 'plan', { ask_id: 'sign-plan', kind: 'sign_off' }),
    event('ask.answered', 'plan', { ask_id: 'sign-plan', decision: 'sign_off', linear_ticket_due: true,
      ...(continueLine ? { continue_line: true } : {}) })];
}
/* A newer sign-off ask of `sessionId` that closed with no answer, as when
   its agent was interrupted and the ask was withdrawn, or that still waits. */
function unanswered(sessionId: string, askId: string, closed: 'ask.withdrawn' | 'ask.expired' | null): WorkItemEvent[] {
  const opened = event('ask.opened', sessionId, { ask_id: askId, kind: 'sign_off' });
  return closed === null ? [opened] : [opened, event(closed, sessionId, { ask_id: askId, ...(closed === 'ask.withdrawn' ? { reason: 'interrupted' } : {}) })];
}
/* A next-agent ask of Build's `sessionId` opened, with the hand-off its
   ask.opened carries (handoffs._open in cowork-server), then answered. A
   Start that recorded a go carries its pick, as
   go_records.record_go_in_transaction settles it; an ended card's Start and
   Run again carry none. */
const PICK = { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false, mode: 'manual' };
function nextAsk(sessionId: string, askId: string, decision: string | null, pick: unknown = decision === 'start' ? PICK : null): WorkItemEvent[] {
  const opened = event('ask.opened', sessionId, { ask_id: askId, kind: 'next_agent',
    handoff: { kind: 'next', flow_agent: 'build', report_written: true, redo_of: null } });
  return decision === null ? [opened] : [opened, event('ask.answered', sessionId, { ask_id: askId, decision, pick })];
}
function launching(sessionId: string, flowAgent: string): WorkItemEvent {
  return event('session.launching', sessionId, { name: flowAgent, flow_agent: flowAgent, mode: 'manual' });
}
/* A hand-off ask of `sessionId`, as cowork-server's handoffs._open writes its
   ask.opened event: the card of an agent that ended without a hand-off
   (`ended`), or a next-agent ask, which names the session a run again redoes
   (`redo_of`). Answered `decision`, or still open with null. */
function handoffAsk(sessionId: string, askId: string, flowAgent: string, handoff: 'ended' | 'next', redoOf: string | null,
  decision: string | null): WorkItemEvent[] {
  const opened = event('ask.opened', sessionId, { ask_id: askId, kind: 'next_agent', session_id: sessionId, work_item_id: ID,
    summary: '', handoff: { kind: handoff, flow_agent: flowAgent, report_written: false, redo_of: redoOf } });
  return decision === null ? [opened] : [opened, event('ask.answered', sessionId, { ask_id: askId, decision, pick: null })];
}
/* `sessionId`'s launch, its end, and the card the sidecar opened for an end
   with no hand-off (agent_ended in cowork-server's handoffs.py), answered
   `decision` or still open. */
function endedWithNoHandoff(sessionId: string, flowAgent: string, decision: string | null, askId = 'ended-' + sessionId): WorkItemEvent[] {
  return [launching(sessionId, flowAgent), event('session.ended', sessionId, { reason: 'prompt_input_exit' }),
    ...handoffAsk(sessionId, askId, flowAgent, 'ended', null, decision)];
}

describe('signedOff', () => {
  it("reads the answer to the agent's newest sign-off ask, and no other agent's or ask's", () => {
    expect(signedOff(signOff('build', 'so-1', 'sign_off'), 'build')).toBe(true);
    expect(signedOff([...signOff('build', 'so-1', 'sign_off'), ...signOff('build', 'so-2', 'send_back')], 'build')).toBe(false);
    expect(signedOff([...signOff('build', 'so-1', 'send_back'), ...signOff('build', 'so-2', 'sign_off')], 'build')).toBe(true);
    expect(signedOff(signOff('review', 'so-3', 'sign_off'), 'build')).toBe(false);
    expect(signedOff([event('ask.opened', 'build', { ask_id: 'next-1', kind: 'next_agent' }),
      event('ask.answered', 'build', { ask_id: 'next-1', decision: 'sign_off' })], 'build')).toBe(false);
    expect(signedOff([], 'build')).toBe(false);
  });

  /* latest_sign_off in cowork-server reads the newest sign-off ask alone, for
     a second sign-off (signed_off) and for Plan's next agent
     (sign_off_required). */
  it('reads a newer sign-off ask that waits or closed with no answer as not signed off', () => {
    const first = signOff('build', 'so-1', 'sign_off', true);
    expect(signedOff([...first, ...unanswered('build', 'so-2', null)], 'build')).toBe(false);
    expect(signedOff([...first, ...unanswered('build', 'so-2', 'ask.withdrawn')], 'build')).toBe(false);
    expect(signedOff([...first, ...unanswered('build', 'so-2', 'ask.expired')], 'build')).toBe(false);
    expect(signedOff([...first, ...unanswered('build', 'so-2', 'ask.withdrawn'), ...signOff('build', 'so-3', 'sign_off')], 'build')).toBe(true);
  });
});

describe('externalWriteDue', () => {
  /* Build's Sign off opened no next-agent ask and marked continue_line, as
     when its draft PR is due (handoffs.sign_off_successor in cowork-server). */
  const signed = signOff('build', 'so-1', 'sign_off', true);
  const build: HandOffAgent = { session_id: 'build', flow_agent: 'build' };
  const due = (events: WorkItemEvent[], writer: HandOffAgent = build) => externalWriteDue(workItem(12), events, writer);

  it("holds from the agent's Sign off until a next-agent or final ask of the agent opens", () => {
    expect(due(signed)).toBe('draft_pr');
    /* Build hands off itself once its PR is open, whatever the user answers then. */
    expect(due([...signed, ...handoffAsk('build', 'next-1', 'build', 'next', null, null)])).toBeNull();
    expect(due([...signed, ...handoffAsk('build', 'next-1', 'build', 'next', null, 'not_now')])).toBeNull();
    const final = event('ask.opened', 'build', { ask_id: 'final-1', kind: 'next_agent', session_id: 'build',
      handoff: { kind: 'final', flow_agent: 'build', report_written: true, redo_of: null } });
    expect(due([...signed, final])).toBeNull();
    /* A run again's next-agent ask hands off too (hand_off_due_after_sign_off counts every next ask). */
    expect(due([...signed, ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')])).toBeNull();
  });

  /* linear_ticket_pending in cowork-server reads the Sign off that counts
     for Plan and the work item alone, so a run again that the user answered
     Not now leaves the ticket due. The snapshot's start_sign_off carries
     that verdict, for a Plan's own Sign off and for one an earlier Plan left
     a Plan that runs again. */
  const plan: HandOffAgent = { session_id: 'plan', flow_agent: 'start_work' };
  const planning = (linearTicketDue: boolean, sessionId = 'plan') => workItem(12, { flow_step: 'start_work',
    start_sign_off: { session_id: sessionId, linear_ticket_due: linearTicketDue } });

  it("names Scope's Linear ticket while the Sign off that counts for it left the ticket due, whatever Scope opened since", () => {
    expect(externalWriteDue(planning(true), [], plan)).toBe('ticket');
    expect(externalWriteDue(planning(true), handoffAsk('plan', 'again-1', 'start_work', 'next', 'plan', 'not_now'), plan)).toBe('ticket');
  });

  /* A recorded ticket, a kind that creates none or a Project with no Linear
     team leaves no ticket pending. The continue_line on Plan's answer was
     for the ticket alone, so it leaves no draft PR due either. */
  it("names nothing for Scope once its Linear ticket can no longer be created, before its Sign off, or for another Scope's session", () => {
    expect(externalWriteDue(planning(false), ticketSignOff(), plan)).toBeNull();
    expect(externalWriteDue(planning(false), ticketSignOff(false), plan)).toBeNull();
    expect(externalWriteDue(workItem(12, { flow_step: 'start_work' }), ticketSignOff(), plan)).toBeNull();
    expect(externalWriteDue(planning(true, 'plan-0'), ticketSignOff(), plan)).toBeNull();
  });

  it("names a writer's draft PR from its own history, whatever the snapshot says of Scope", () => {
    expect(externalWriteDue(planning(true, 'build'), signed, build)).toBe('draft_pr');
    expect(externalWriteDue(planning(false, 'build'), [], build)).toBeNull();
  });

  it('holds for no answer but a Sign off the sidecar marked continue_line, and for no other agent', () => {
    expect(due([])).toBeNull();
    expect(due(signOff('build', 'so-1', 'send_back'))).toBeNull();
    expect(due([...signed, ...signOff('build', 'so-2', 'send_back')])).toBeNull();
    expect(due(signed, { session_id: 'review', flow_agent: 'review' })).toBeNull();
    /* A Sign off that offered the next agent marks nothing, as an Anton writer's does. */
    expect(due(signOff('build', 'so-1', 'sign_off'))).toBeNull();
  });

  /* The writer opened sign-off B after the user signed A off, and B was
     withdrawn when the writer was interrupted: hand_off_due_after_sign_off
     reads B alone, so the route accepts Review. */
  it('holds for no newer sign-off ask that waits or closed with no answer', () => {
    expect(due([...signed, ...unanswered('build', 'so-2', 'ask.withdrawn')])).toBeNull();
    expect(due([...signed, ...unanswered('build', 'so-2', 'ask.expired')])).toBeNull();
    expect(due([...signed, ...unanswered('build', 'so-2', null)])).toBeNull();
  });

  it("reads only hand-offs of the agent's own that opened after its newest sign-off ask", () => {
    /* A hand-off before the sign-off, another agent's, an ended card's, or a
       next-agent ask with no hand-off, such as a coordinator's proposal,
       hands nothing on after it. */
    const before = handoffAsk('build', 'next-0', 'build', 'next', null, 'not_now');
    expect(due([...before, ...signOff('build', 'so-1', 'sign_off', true)])).toBe('draft_pr');
    expect(due([...signed, ...handoffAsk('review', 'next-1', 'review', 'next', null, null)])).toBe('draft_pr');
    expect(due([...signed, ...handoffAsk('build', 'ended-1', 'build', 'ended', null, 'not_now')])).toBe('draft_pr');
    expect(due([...signed, event('ask.opened', 'build', { ask_id: 'p-1', kind: 'next_agent' })])).toBe('draft_pr');
    /* A Sign off after a hand-off counts from its own sign-off ask. */
    const again = [...signed, ...handoffAsk('build', 'next-1', 'build', 'next', 'build', 'not_now'), ...signOff('build', 'so-2', 'sign_off', true)];
    expect(due(again)).toBe('draft_pr');
  });
});

/* The next-agent route reads Plan's Sign off from the Sign off that counts
   for it (approved_start_draft in cowork-server), which the snapshot
   carries, and every other agent's from its own newest sign-off ask. */
describe('handOffSignedOff', () => {
  const plan: HandOffAgent = { session_id: 'plan', flow_agent: 'start_work' };

  it("reads Scope's Sign off from the snapshot alone, for the session it names", () => {
    const counted = workItem(12, { flow_step: 'start_work', start_sign_off: { session_id: 'plan', linear_ticket_due: false } });
    expect(handOffSignedOff(counted, [], plan)).toBe(true);
    expect(handOffSignedOff(counted, [], { ...plan, session_id: 'plan-2' })).toBe(false);
    /* An answer the route doesn't count, such as Autopilot's on a draft, leaves Plan unsigned. */
    expect(handOffSignedOff(workItem(12, { flow_step: 'start_work' }), ticketSignOff(), plan)).toBe(false);
  });

  it("reads any other agent's Sign off from its own history", () => {
    const build: HandOffAgent = { session_id: 'build', flow_agent: 'build' };
    expect(handOffSignedOff(workItem(12), signOff('build', 'so-1', 'sign_off'), build)).toBe(true);
    expect(handOffSignedOff(workItem(12, { start_sign_off: { session_id: 'build', linear_ticket_due: false } }), [], build)).toBe(false);
  });
});

describe('goPending', () => {
  it("holds from a Start that recorded a go until another session launches", () => {
    const go = nextAsk('build', 'next-1', 'start');
    expect(goPending(go, 'build')).toBe(true);
    expect(goPending([...go, launching('review', 'review')], 'build')).toBe(false);
    /* The agent's own launch event, such as a relaunch on its conversation, uses no go. */
    expect(goPending([...go, launching('build', 'build')], 'build')).toBe(true);
    expect(goPending(go, 'review')).toBe(false);
  });

  it('holds for no other answer, an ended card\'s own Start, or an ask a failed launch opened again', () => {
    expect(goPending(nextAsk('build', 'next-1', 'not_now'), 'build')).toBe(false);
    expect(goPending(nextAsk('build', 'ended-1', 'start', null), 'build')).toBe(false);
    expect(goPending(nextAsk('build', 'next-1', null), 'build')).toBe(false);
    const reopened = [...nextAsk('build', 'next-1', 'start'), event('ask.opened', 'build', { ask_id: 'next-1', kind: 'next_agent' })];
    expect(goPending(reopened, 'build')).toBe(false);
    expect(goPending([...reopened, event('ask.answered', 'build', { ask_id: 'next-1', decision: 'not_now', pick: null })], 'build')).toBe(false);
    expect(goPending([...reopened, event('ask.answered', 'build', { ask_id: 'next-1', decision: 'start', pick: PICK })], 'build')).toBe(true);
    expect(goPending([...nextAsk('build', 'next-1', 'start'), event('ask.withdrawn', 'build', { ask_id: 'next-1', reason: 'gone' })], 'build'))
      .toBe(false);
    /* A sign-off answered after the go leaves it waiting. */
    expect(goPending([...nextAsk('build', 'next-1', 'start'), ...signOff('build', 'so-1', 'sign_off')], 'build')).toBe(true);
  });
});

describe('startCard', () => {
  const pr: InboxWorkItem['prs'][number] = {
    repo: 'northwind/app', number: 812, branch: 'b', session_id: 'build', linked_by: 'branch', merge_after: [], state: 'draft', ci: 'passing',
  };
  /* Build's Sign off, then the hand-off after it: Review's next-agent ask,
     which the user answered Not now. */
  const handedOn = [...signOff('build', 'so-1', 'sign_off'), ...handoffAsk('build', 'next-1', 'build', 'next', null, 'not_now')];

  it('offers the next agent once the current one is signed off and idle, with its PR', () => {
    const view = startCard(entry({ prs: [pr] }, [startWork, idleBuild]), handedOn);
    expect(view).toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'build' }), start: 'review', signedOff: true, pr: 812 });
  });

  it('binds a denial only to the current idle writer without another hand-off', () => {
    const denial = { ask_id: 'push', opened_seq: 95, session_id: 'build' };
    const item = { denied_draft_pr: denial };
    const signed = signOff('build', 'so-1', 'sign_off', true);
    const debug = agent('debug', ID, { flow_agent: 'debug', state: 'idle', group: 'idle' });
    const debugDenial = { ...denial, session_id: 'debug' };
    expect(startCard(entry({ flow_step: 'debug', work_kind: 'debug', denied_draft_pr: debugDenial }, [debug]), []))
      .toMatchObject({ kind: 'denied', writer: 'debug', start: 'review', denial: debugDenial });
    expect(startCard(entry({ ...item, prs: [pr] }, [idleBuild]), signed))
      .toMatchObject({ kind: 'denied', writer: 'build', start: 'review', denial });
    expect(startCard(entry({ denied_draft_pr: debugDenial }, [idleBuild]), signed)).toBeNull();
    expect(startCard(entry(item, [agent('build', ID)]), signed)).toBeNull();
    expect(startCard(entry({ ...item, handoff_under_way: true }, [idleBuild]), signed)).toBeNull();
    expect(startCard(entry({ ...item, state: 'done' }, [idleBuild]), signed)).toBeNull();
    const other = ask('next', { kind: 'next_agent', work_item_id: ID, session_id: 'build',
      handoff: { kind: 'next', flow_agent: 'build', note: null, report_written: true } });
    expect(startCard(entry(item, [idleBuild], [other]), signed)).toBeNull();
    const reviewer = agent('review', ID, { flow_agent: 'review', state: 'idle', group: 'idle' });
    expect(startCard(entry({ flow_step: 'review', denied_draft_pr: { ...denial, session_id: 'review' } }, [reviewer]), [])).toBeNull();
  });

  /* Build's Sign off left its draft PR due, so the route refuses Review as
     draft_pr_due until Build hands off itself. */
  it("offers nothing while the current agent's draft PR is due after its Sign off, and the next agent once it handed off", () => {
    const signed = signOff('build', 'so-1', 'sign_off', true);
    expect(startCard(entry({ prs: [pr] }, [startWork, idleBuild]), signed)).toBeNull();
    expect(startCard(entry({}, [startWork, doneBuild]), signed)).toBeNull();
    for (const state of ['stopped', 'failed', 'interrupted'] as const) {
      expect(startCard(entry({}, [startWork, agent('build', ID, { group: 'stopped', state })]), signed)).toBeNull();
    }
    const handedOff = [...signed, ...handoffAsk('build', 'next-1', 'build', 'next', null, 'not_now')];
    expect(startCard(entry({ prs: [pr] }, [startWork, idleBuild]), handedOff))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: true, pr: 812 }));
  });

  /* The user signed sign-off A off, Build opened sign-off B, and B was
     withdrawn when Build was interrupted. The sidecar reads B alone: no draft
     PR is due, so the route accepts Review, and Build isn't signed off, so a
     sign-off by hand may open again. */
  it("offers the next agent once a done agent's newest sign-off ask closed with no answer after an older Sign off", () => {
    const history = [...signOff('build', 'so-1', 'sign_off', true), ...unanswered('build', 'so-2', 'ask.withdrawn')];
    expect(startCard(entry({}, [startWork, doneBuild]), history))
      .toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'build' }), start: 'review', signedOff: false, pr: null });
    /* An interrupted Build that isn't signed off waits, as one never signed off does. */
    expect(startCard(entry({}, [startWork, agent('build', ID, { group: 'stopped', state: 'interrupted' })]), history)).toBeNull();
  });

  /* Build ended before it opened its PR, and its ended card closed with
     nothing handed off: the route still refuses Review as draft_pr_due, and
     runs Build again. */
  it('starts the current agent again once it ended without a hand-off while its draft PR is due', () => {
    const history = [launching('build', 'build'), ...signOff('build', 'so-1', 'sign_off', true),
      event('session.ended', 'build', { reason: 'prompt_input_exit' }), ...handoffAsk('build', 'ended-1', 'build', 'ended', null, null),
      event('ask.withdrawn', 'build', { ask_id: 'ended-1', reason: 'gone' })];
    expect(startCard(entry({}, [startWork, doneBuild]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'build' }), start: 'build' });
  });

  /* The route refuses Build as linear_ticket_due until the ticket is recorded. */
  it("offers nothing while Scope's Linear ticket is due after its Sign off, whether Scope is idle, stopped or done", () => {
    const planning = (state: 'idle' | 'stopped' | 'done') => entry({ flow_step: 'start_work', takes_linear_ticket: true,
      start_sign_off: { session_id: 'plan', linear_ticket_due: true } }, [{ ...idlePlan, state, group: state === 'done' ? 'ended' : state }]);
    for (const state of ['idle', 'stopped', 'done'] as const) expect(startCard(planning(state), ticketSignOff())).toBeNull();
  });

  /* Plan can end before Linear answers, so no hand-off opens once the ticket
     is recorded: the recorded source alone has to bring Start Build back. */
  it('offers Build once the Linear ticket is recorded on the work item, though Scope ended before that', () => {
    const recorded: InboxWorkItem['sources'] = [{ provider: 'linear', ref: 'ENG-12', url: 'https://linear.app/example/issue/ENG-12' }];
    const donePlan: InboxAgent = { ...idlePlan, state: 'done', group: 'ended' };
    for (const plan of [idlePlan, donePlan]) {
      expect(startCard(entry({ flow_step: 'start_work', sources: recorded, takes_linear_ticket: false,
        start_sign_off: { session_id: 'plan', linear_ticket_due: false } }, [plan]), ticketSignOff()))
        .toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'plan' }), start: 'build', signedOff: true, pr: null });
    }
  });

  it("offers Build once the work item can't take a Linear ticket any more, as after its Project's team was removed", () => {
    const item = { flow_step: 'start_work' as const, sources: [] };
    expect(startCard(entry({ ...item, takes_linear_ticket: true, start_sign_off: { session_id: 'plan', linear_ticket_due: true } }, [idlePlan]),
      ticketSignOff())).toBeNull();
    expect(startCard(entry({ ...item, takes_linear_ticket: false, start_sign_off: { session_id: 'plan', linear_ticket_due: false } }, [idlePlan]),
      ticketSignOff()))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'build', signedOff: true }));
  });

  it('starts Scope again once it ended without a hand-off while its Linear ticket is due', () => {
    const history = [launching('plan', 'start_work'), ...ticketSignOff(), event('session.ended', 'plan', { reason: 'prompt_input_exit' }),
      ...handoffAsk('plan', 'ended-1', 'start_work', 'ended', null, null), event('ask.withdrawn', 'plan', { ask_id: 'ended-1', reason: 'gone' })];
    const donePlan: InboxAgent = { ...idlePlan, state: 'done', group: 'ended' };
    expect(startCard(entry({ flow_step: 'start_work', takes_linear_ticket: true, start_sign_off: { session_id: 'plan', linear_ticket_due: true } },
      [donePlan]), history)).toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'plan' }), start: 'start_work' });
  });

  it('offers the next agent once the current one is done, signed off or not', () => {
    expect(startCard(entry({}, [startWork, doneBuild]), [])).toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: false, pr: null }));
    expect(startCard(entry({ work_kind: 'general', flow_step: 'start_work' }, [startWork]), []))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'answer' }));
  });

  it('offers nothing while the current agent works, waits, or sits idle unsigned', () => {
    const signed = signOff('build', 'so-1', 'sign_off');
    expect(startCard(entry({}, [startWork, agent('build', ID)]), signed)).toBeNull();
    expect(startCard(entry({}, [startWork, agent('build', ID, { group: 'needs_you', state: 'needs_you' })]), signed)).toBeNull();
    expect(startCard(entry({}, [startWork, idleBuild]), [])).toBeNull();
    expect(startCard(entry({}, [startWork, idleBuild]), signOff('build', 'so-1', 'send_back'))).toBeNull();
  });

  it('offers the next agent once a signed-off current agent stopped, failed or was interrupted, and not before it is signed off', () => {
    for (const state of ['stopped', 'failed', 'interrupted'] as const) {
      const stopped = agent('build', ID, { group: 'stopped', state });
      expect(startCard(entry({}, [startWork, stopped]), handedOn)).toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: true }));
      expect(startCard(entry({}, [startWork, stopped]), [])).toBeNull();
    }
  });

  /* The user answered Start on Review's ask: the sidecar refuses a second
     Start as go_pending until Review's launch uses the go, and the page shows
     that go's saved Start row meanwhile. */
  it('offers nothing while a Start the user gave waits for its launch, and offers it again once that launch failed and Not now answered', () => {
    const signed = signOff('build', 'so-1', 'sign_off');
    const go = nextAsk('build', 'next-1', 'start');
    expect(startCard(entry({}, [startWork, idleBuild]), [...signed, ...go])).toBeNull();
    expect(startCard(entry({}, [startWork, doneBuild]), go)).toBeNull();
    const reopened = event('ask.opened', 'build', { ask_id: 'next-1', kind: 'next_agent' });
    const notNow = event('ask.answered', 'build', { ask_id: 'next-1', decision: 'not_now', pick: null });
    expect(startCard(entry({}, [startWork, idleBuild]), [...signed, ...go, reopened, notNow])).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
  });

  /* An ended card's Run again opens Build's next ask with redo_of, and the
     user's Start on it records a go: Build runs again, so Review waits. */
  it("offers nothing after an ended card's Run again and the Start that follows it, until the new Build joins", () => {
    const history = [...nextAsk('build', 'ended-1', 'rerun', null), ...nextAsk('build', 'next-2', 'start')];
    expect(startCard(entry({}, [startWork, doneBuild]), history)).toBeNull();
    const again = agent('build-2', ID, { group: 'working', state: 'starting' });
    expect(startCard(entry({}, [startWork, doneBuild, again]), [...history, launching('build-2', 'build')])).toBeNull();
  });

  it('offers nothing once the next agent joined, or while a hand-off ask of the current agent waits', () => {
    const review = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'working', state: 'starting' });
    expect(startCard(entry({}, [startWork, doneBuild, review]), [])).toBeNull();
    const next = ask('next-1', { kind: 'next_agent', session_id: 'build', work_item_id: ID, opened_seq: 9,
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, note: null } });
    expect(startCard(entry({}, [startWork, doneBuild], [next]), [])).toBeNull();
    /* Another agent's question leaves the card. */
    const question = ask('q-1', { kind: 'question', session_id: 'anton', work_item_id: ID });
    expect(startCard(entry({}, [startWork, doneBuild], [question]), [])).not.toBeNull();
  });

  it("offers nothing after the flow's last agent, or with no current agent", () => {
    const review = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'ended', state: 'done' });
    expect(startCard(entry({ flow_step: 'review' }, [startWork, doneBuild, review]), [])).toBeNull();
    expect(startCard(entry({}, [startWork]), [])).toBeNull();
  });

  it.each(['done', 'dropped', 'combined', 'draft'] as const)('offers nothing on a %s work item', state => {
    expect(startCard(entry({ state }, [startWork, doneBuild]), signOff('build', 'so-1', 'sign_off'))).toBeNull();
    expect(startCard(entry({ state }, [startWork, doneBuild]), endedWithNoHandoff('build', 'build', 'rerun'))).toBeNull();
  });
});

describe('waitsForTicket', () => {
  const planning = (openAsks: FactoryAsk[] = [], plan: InboxAgent = idlePlan, fields: Partial<InboxWorkItem> = {}) =>
    entry({ flow_step: 'start_work', takes_linear_ticket: true, start_sign_off: { session_id: 'plan', linear_ticket_due: true }, ...fields },
      [plan], openAsks);
  const ticketAsk = (fields: Partial<FactoryAsk> = {}) => ask('ticket-1', { kind: 'reaches_people', session_id: 'plan', work_item_id: ID,
    linear_write: { kind: 'ticket', team: 'ENG', priority: 2, title: 'Fix the flaky login test', description: 'CI fails.' }, ...fields });

  it('names the agent after a signed-off Scope whose Linear ticket is due, idle or ended', () => {
    expect(waitsForTicket(planning(), ticketSignOff())).toBe('build');
    expect(waitsForTicket(planning([], { ...idlePlan, state: 'done', group: 'ended' }), ticketSignOff())).toBe('build');
    expect(waitsForTicket(planning([], idlePlan, { work_kind: 'debug' }), ticketSignOff())).toBe('debug');
    /* A Not now on the card closes it and leaves the ticket due. */
    expect(waitsForTicket(planning([ticketAsk({ state: 'answered', decision: 'not_now' })]), ticketSignOff())).toBe('build');
  });

  it('names none while the open ticket card says it, Scope still runs, or a Start the user gave waits for its launch', () => {
    expect(waitsForTicket(planning([ticketAsk()]), ticketSignOff())).toBeNull();
    expect(waitsForTicket(planning([], { ...idlePlan, state: 'working', group: 'working' }), ticketSignOff())).toBeNull();
    expect(waitsForTicket(planning(), [...ticketSignOff(), ...nextAsk('plan', 'again-1', 'start')])).toBeNull();
  });

  it('names none before the Sign off, for a draft PR, or once the ticket can no longer be created', () => {
    expect(waitsForTicket(planning([], idlePlan, { start_sign_off: null }), ticketSignOff())).toBeNull();
    expect(waitsForTicket(planning([], idlePlan, { start_sign_off: { session_id: 'plan', linear_ticket_due: false } }), ticketSignOff())).toBeNull();
    expect(waitsForTicket(entry({ takes_linear_ticket: true }, [startWork, idleBuild]), signOff('build', 'so-1', 'sign_off', true))).toBeNull();
    expect(waitsForTicket(planning([], idlePlan, { takes_linear_ticket: false, start_sign_off: { session_id: 'plan', linear_ticket_due: false } }),
      ticketSignOff())).toBeNull();
    for (const state of ['done', 'dropped', 'combined'] as const) expect(waitsForTicket(planning([], idlePlan, { state }), ticketSignOff())).toBeNull();
  });
});

describe('endedWithoutHandoff', () => {
  it("reads the sidecar's ended card after the session's latest launch, and no hand-off since but a run again's", () => {
    expect(endedWithoutHandoff(endedWithNoHandoff('build', 'build', null), 'build')).toBe(true);
    expect(endedWithoutHandoff(endedWithNoHandoff('build', 'build', 'rerun'), 'build')).toBe(true);
    const rerun = [...endedWithNoHandoff('build', 'build', 'rerun'), ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')];
    expect(endedWithoutHandoff(rerun, 'build')).toBe(true);
    /* The card's Start opened the next agent's ask, which hands off, whatever its answer. */
    const onward = [...endedWithNoHandoff('build', 'build', 'start'), ...handoffAsk('build', 'next-3', 'build', 'next', null, 'not_now')];
    expect(endedWithoutHandoff(onward, 'build')).toBe(false);
  });

  it("reads no end without a hand-off for another session, a card before the latest launch, or an end with no card", () => {
    expect(endedWithoutHandoff(endedWithNoHandoff('build', 'build', null), 'review')).toBe(false);
    expect(endedWithoutHandoff([...endedWithNoHandoff('build', 'build', 'rerun'), launching('build', 'build')], 'build')).toBe(false);
    expect(endedWithoutHandoff([launching('build', 'build'), event('session.ended', 'build', { reason: 'prompt_input_exit' })], 'build'))
      .toBe(false);
    /* A next-agent ask with no hand-off, such as a coordinator's proposal, names no end. */
    expect(endedWithoutHandoff([launching('build', 'build'), event('ask.opened', 'build', { ask_id: 'p-1', kind: 'next_agent' })], 'build'))
      .toBe(false);
  });
});

describe("the Start card's run again", () => {
  const doneReview = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'ended', state: 'done' });
  const reviewing = (sessions: InboxAgent[], openAsks: FactoryAsk[] = []) => entry({ flow_step: 'review' }, sessions, openAsks);
  const endedCard = (sessionId: string, flowAgent: FlowAgent) => ask('ended-' + sessionId, { kind: 'next_agent', session_id: sessionId,
    work_item_id: ID, opened_seq: 40, summary: 'Review ended without a hand-off.',
    handoff: { kind: 'ended', flow_agent: flowAgent, report_written: false, note: null } });

  it('starts the last agent again once it ended without a hand-off and its card closed with nothing handed off', () => {
    const history = [...endedWithNoHandoff('review', 'review', 'rerun'), ...handoffAsk('review', 'next-2', 'review', 'next', 'review', 'not_now')];
    expect(startCard(reviewing([startWork, doneBuild, doneReview]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'review' }), start: 'review' });
    const withdrawn = [...endedWithNoHandoff('review', 'review', null), event('ask.withdrawn', 'review', { ask_id: 'ended-review', reason: 'gone' })];
    expect(startCard(reviewing([startWork, doneBuild, doneReview]), withdrawn)).toEqual(expect.objectContaining({ kind: 'again', start: 'review' }));
  });

  /* The ended card offered Rerun and Start Review. Once it closed with
     nothing handed off, the page keeps the agent after it, which the route
     accepts, so Review stays reachable without running Build again. */
  it('offers Review once Build is done, though Build ended without a hand-off and its card closed with nothing handed off', () => {
    const history = [...endedWithNoHandoff('build', 'build', 'rerun'), ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')];
    expect(startCard(entry({}, [startWork, doneBuild]), history))
      .toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'build' }), start: 'review', signedOff: false, pr: null });
    const onward = [...endedWithNoHandoff('build', 'build', 'start'), ...handoffAsk('build', 'next-3', 'build', 'next', null, 'not_now')];
    expect(startCard(entry({}, [startWork, doneBuild]), onward)).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
  });

  it('starts an agent again that ended without a hand-off when it is neither done nor signed off', () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped' });
    /* The sign-off comes first: a draft PR due counts the hand-offs after it. */
    const signed = signOff('build', 'so-1', 'sign_off');
    const history = [...endedWithNoHandoff('build', 'build', 'rerun'), ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')];
    expect(startCard(entry({}, [startWork, stopped]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'build' }), start: 'build' });
    expect(startCard(entry({}, [startWork, stopped]), [...signed, ...history]))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: true }));
  });

  /* Plan's ended card offers Run again alone until the user signs its
     draft off (agent_ended in cowork-server's handoffs.py), and the route
     refuses Build as sign_off_required, so the page offers Plan again. */
  it("starts Scope again once it ended without a hand-off before its draft was signed off, and offers Build once it was", () => {
    const starting = (sessions: InboxAgent[], signed = false) => entry({ flow_step: 'start_work',
      start_sign_off: signed ? { session_id: 'start', linear_ticket_due: false } : null }, sessions);
    const history = [...endedWithNoHandoff('start', 'start_work', 'rerun'),
      ...handoffAsk('start', 'next-2', 'start_work', 'next', 'start', 'not_now')];
    expect(startCard(starting([startWork]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'start' }), start: 'start_work' });
    expect(startCard(starting([startWork], true), [...signOff('start', 'so-1', 'sign_off'), ...history]))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'build', signedOff: true }));
    /* With no end without a hand-off, a done Plan offers Build as before. */
    expect(startCard(starting([startWork]), [])).toEqual(expect.objectContaining({ kind: 'next', start: 'build', signedOff: false }));
  });

  /* The ended card offers Run again, and the next agent when one follows, so
     it stays the page's one Start while it is open. */
  it('offers nothing while the ended card is open, or while the run again it opened waits', () => {
    expect(startCard(reviewing([startWork, doneBuild, doneReview], [endedCard('review', 'review')]),
      endedWithNoHandoff('review', 'review', null))).toBeNull();
    const rerun = handoffAsk('review', 'next-2', 'review', 'next', 'review', null);
    const waiting = ask('next-2', { kind: 'next_agent', session_id: 'review', work_item_id: ID, opened_seq: 41,
      handoff: { kind: 'next', flow_agent: 'review', report_written: false, note: null, redo_of: 'review' } });
    expect(startCard(reviewing([startWork, doneBuild, doneReview], [waiting]), [...endedWithNoHandoff('review', 'review', 'rerun'), ...rerun]))
      .toBeNull();
    /* The user's Start on the run again recorded a go: Review waits for its launch. */
    const go = [...endedWithNoHandoff('review', 'review', 'rerun'), rerun[0],
      event('ask.answered', 'review', { ask_id: 'next-2', decision: 'start', pick: PICK })];
    expect(startCard(reviewing([startWork, doneBuild, doneReview]), go)).toBeNull();
  });

  it('offers nothing while the agent runs again, or once a newer agent of the step joined', () => {
    const history = endedWithNoHandoff('review', 'review', 'rerun');
    expect(startCard(reviewing([startWork, doneBuild, agent('review', ID, { name: 'Review', flow_agent: 'review' })]), history)).toBeNull();
    const again = agent('review-2', ID, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle' });
    expect(startCard(reviewing([startWork, doneBuild, doneReview, again]), history)).toBeNull();
  });

  it("starts Scope again on a work item with no kind, which has no agent after it", () => {
    const kindless = (sessions: InboxAgent[]) => entry({ work_kind: null, flow_step: 'start_work' }, sessions);
    expect(startCard(kindless([startWork]), [...endedWithNoHandoff('start', 'start_work', 'rerun'),
      ...handoffAsk('start', 'next-2', 'start_work', 'next', 'start', 'not_now')]))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'start' }), start: 'start_work' });
    expect(startCard(kindless([startWork]), [])).toBeNull();
    expect(startCard(kindless([startWork]), signOff('start', 'so-1', 'sign_off'))).toBeNull();
  });
});

/* A skill's own stop, which the agent reports with a summary and the user
   approves with Continue. The route refuses the agent after it as
   skill_stop_due until then. */
describe('the Start card while a declared stop waits for the user', () => {
  const steps = [{ id: 'plan', label: null, kind: 'stop' }, { id: 'risks', label: 'Risks', kind: 'stop' }, { id: 'code', label: null, kind: 'work' },
    { id: 'demo', label: 'Demo', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' }] as const;
  const declaring = { ...doneBuild, stage_steps: steps };
  const card = (build: InboxAgent, events: WorkItemEvent[], openAsks: FactoryAsk[] = []) => startCard(entry({}, [startWork, build], openAsks), events);
  const stopAsk = (step: string, askId: string) => event('ask.opened', 'build', { ask_id: askId, kind: 'skill_stop', skill_step_id: step });
  const approved = (step: string) => [stopAsk(step, 'stop-' + step),
    event('ask.answered', 'build', { ask_id: 'stop-' + step, decision: 'continue_step' })];
  const again = { kind: 'again', current: expect.objectContaining({ session_id: 'build' }), start: 'build', stepDue: true };

  it('runs a done agent again, not the agent after it, until the user approved each stop, reported or not', () => {
    expect(card(declaring, [])).toEqual(again);
    expect(card(declaring, approved('risks'))).toEqual(again);
    expect(card(declaring, [...approved('risks'), ...approved('demo')])).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
  });

  /* Closing the work item withdraws the stop and ends the agent with no ended
     card, and reopening it brings the done agent back. */
  it('runs the agent again on a reopened work item whose close withdrew the stop', () => {
    const history = [...approved('risks'), stopAsk('demo', 'stop-demo'), event('ask.withdrawn', 'build', { ask_id: 'stop-demo', reason: 'closed' })];
    expect(card(declaring, history)).toEqual(again);
  });

  it('counts a stop approved in the attempt that the agent continues', () => {
    expect(card({ ...declaring, approved_stops: ['risks'] }, [])).toEqual(again);
    expect(card({ ...declaring, approved_stops: ['risks', 'demo'] }, [])).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
  });

  it('names the step on an agent that ended without a hand-off, once its ended card closed', () => {
    const history = [...endedWithNoHandoff('build', 'build', 'rerun'), ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')];
    expect(card(declaring, history)).toEqual(again);
    expect(card(declaring, [...history, ...approved('risks'), ...approved('demo')])).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
  });

  /* A Plan that runs again goes on with an earlier Plan's signed draft and
     keeps the approvals given on the way there. A stop that it reported again,
     or that nobody approved, waits for the user. */
  it('offers Build beside a Scope that goes on with a signed draft once each stop is approved and none is open', () => {
    const plan = { ...idlePlan, stage_steps: [{ id: 'ux', label: 'Design', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' }] as const };
    const planning = (firstPlan: string[], openAsks: FactoryAsk[] = []) => startCard(entry({ flow_step: 'start_work',
      start_sign_off: { session_id: 'plan', linear_ticket_due: false } },
    [{ ...plan, session_id: 'first-plan', group: 'ended', state: 'done', approved_stops: firstPlan }, plan], openAsks), []);
    expect(planning(['ux'])).toEqual(expect.objectContaining({ kind: 'next', start: 'build', signedOff: true }));
    expect(planning(['ux'], [ask('stop-ux', { kind: 'skill_stop', skill_step_id: 'ux', session_id: 'plan', work_item_id: ID })])).toBeNull();
    expect(planning([])).toBeNull();
  });

  it("offers the next agent as before when the skill declares work steps alone, or the stops are Factory's own", () => {
    for (const stage_steps of [undefined, [steps[0], { id: 'risks', label: 'Risks', kind: 'work' }, steps[4]] as const]) {
      expect(card({ ...doneBuild, stage_steps }, [])).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
    }
  });
});

describe('closeCard', () => {
  const idleReview = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle' });
  const doneReview = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'ended', state: 'done' });
  const workingReview = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'working', state: 'working' });
  const reviewing = (sessions: InboxAgent[], openAsks: FactoryAsk[] = [], fields: Partial<InboxWorkItem> = {}) =>
    entry({ flow_step: 'review', ...fields }, sessions, openAsks);
  const signedReview = signOff('review', 'so-r', 'sign_off');
  /* Review's closing note, which the sidecar opens and withdraws as it
     records the flow's end. */
  const finalNote = () => [event('ask.opened', 'review', { ask_id: 'final-r', kind: 'next_agent', session_id: 'review',
    handoff: { kind: 'final', flow_agent: 'review', report_written: true, redo_of: null } }),
  event('ask.withdrawn', 'review', { ask_id: 'final-r', reason: 'final' })];

  it("shows once the flow's last agent is signed off and doesn't run, beside a done Build and Scope", () => {
    expect(closeCard(reviewing([startWork, doneBuild, idleReview]), signedReview))
      .toEqual({ current: expect.objectContaining({ session_id: 'review' }), signedOff: true });
    const stopped = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'stopped', state: 'stopped' });
    expect(closeCard(reviewing([startWork, doneBuild, stopped]), signedReview)).toEqual(expect.objectContaining({ signedOff: true }));
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), signedReview)).toEqual(expect.objectContaining({ signedOff: true }));
  });

  it("shows once the flow's last agent ended with its hand-off, signed off or not, on every kind's last agent", () => {
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), finalNote()))
      .toEqual({ current: expect.objectContaining({ session_id: 'review' }), signedOff: false });
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), [])).toEqual(expect.objectContaining({ signedOff: false }));
    const answer = agent('answer', ID, { name: 'Answer', flow_agent: 'answer', group: 'ended', state: 'done' });
    expect(closeCard(entry({ work_kind: 'general', flow_step: 'answer' }, [startWork, answer]), []))
      .toEqual({ current: expect.objectContaining({ session_id: 'answer' }), signedOff: false });
  });

  it('shows nothing while the last agent runs, or sits idle unsigned', () => {
    expect(closeCard(reviewing([startWork, doneBuild, workingReview]), signedReview)).toBeNull();
    const waiting = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'needs_you', state: 'needs_you' });
    expect(closeCard(reviewing([startWork, doneBuild, waiting]), signedReview)).toBeNull();
    expect(closeCard(reviewing([startWork, doneBuild, idleReview]), [])).toBeNull();
    expect(closeCard(reviewing([startWork, doneBuild, idleReview]), [...signedReview, ...unanswered('review', 'so-r2', null)])).toBeNull();
  });

  it('shows nothing while a hand-off or next-agent ask of the work item waits, or a Start waits for its launch', () => {
    const card = ask('ended-review', { kind: 'next_agent', session_id: 'review', work_item_id: ID, opened_seq: 40,
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false, note: null } });
    expect(closeCard(reviewing([startWork, doneBuild, idleReview], [card]), [...signedReview, ...endedWithNoHandoff('review', 'review', null)]))
      .toBeNull();
    const rerun = ask('next-2', { kind: 'next_agent', session_id: 'review', work_item_id: ID, opened_seq: 41 });
    expect(closeCard(reviewing([startWork, doneBuild, doneReview], [rerun]), signedReview)).toBeNull();
    /* A done Review's sign-off, which waits on the user. */
    const signing = ask('so-r3', { kind: 'sign_off', session_id: 'review', work_item_id: ID, opened_seq: 42,
      handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true, note: null } });
    expect(closeCard(reviewing([startWork, doneBuild, doneReview], [signing]), finalNote())).toBeNull();
    const go =[...signedReview, ...endedWithNoHandoff('review', 'review', 'rerun'),
      ...handoffAsk('review', 'next-3', 'review', 'next', 'review', null),
      event('ask.answered', 'review', { ask_id: 'next-3', decision: 'start', pick: PICK })];
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), go)).toBeNull();
    /* Another agent's question leaves the card. */
    const question = ask('q-1', { kind: 'question', session_id: 'anton', work_item_id: ID });
    expect(closeCard(reviewing([startWork, doneBuild, idleReview], [question]), signedReview)).not.toBeNull();
  });

  it("shows nothing before the flow's last agent, where the Start card offers the next one", () => {
    const history = signOff('build', 'so-1', 'sign_off');
    expect(closeCard(entry({}, [startWork, idleBuild]), history)).toBeNull();
    expect(startCard(entry({}, [startWork, idleBuild]), history)).toEqual(expect.objectContaining({ kind: 'next', start: 'review' }));
    expect(closeCard(entry({}, [startWork, doneBuild]), [])).toBeNull();
  });

  it("leaves a last agent that ended without a hand-off unsigned to the Start card's run again, and takes its place once signed off", () => {
    const history = [...endedWithNoHandoff('review', 'review', 'rerun'), ...handoffAsk('review', 'next-2', 'review', 'next', 'review', 'not_now')];
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), history)).toBeNull();
    expect(startCard(reviewing([startWork, doneBuild, doneReview]), history)).toEqual(expect.objectContaining({ kind: 'again', start: 'review' }));
    expect(closeCard(reviewing([startWork, doneBuild, doneReview]), [...signedReview, ...history]))
      .toEqual(expect.objectContaining({ signedOff: true }));
    expect(startCard(reviewing([startWork, doneBuild, doneReview]), [...signedReview, ...history])).toBeNull();
  });

  it("shows nothing while the last agent's draft PR is due after its Sign off, and shows once it handed off", () => {
    const due = signOff('review', 'so-r', 'sign_off', true);
    expect(closeCard(reviewing([startWork, doneBuild, idleReview]), due)).toBeNull();
    expect(closeCard(reviewing([startWork, doneBuild, idleReview]), [...due, ...finalNote()])).toEqual(expect.objectContaining({ signedOff: true }));
  });

  it('shows nothing on a work item with no kind, where Scope picks the kind as it hands off', () => {
    expect(closeCard(entry({ work_kind: null, flow_step: 'start_work',
      start_sign_off: { session_id: 'start', linear_ticket_due: false } }, [startWork]), [])).toBeNull();
  });

  it.each(['done', 'dropped', 'combined', 'draft'] as const)('shows nothing on a %s work item', state => {
    expect(closeCard(reviewing([startWork, doneBuild, idleReview], [], { state }), signedReview)).toBeNull();
    expect(closeCard(reviewing([startWork, doneBuild, doneReview], [], { state }), finalNote())).toBeNull();
  });
});

describe('signOffAgent', () => {
  it("names the current agent while it runs, the newest of its step", () => {
    const old = agent('build-1', ID, { group: 'ended', state: 'done' });
    const running = agent('build-2', ID, { group: 'needs_you', state: 'needs_you' });
    expect(signOffAgent(entry({}, [startWork, old, running]), [])?.session_id).toBe('build-2');
    expect(signOffAgent(entry({}, [startWork, agent('build', ID)]), [])?.session_id).toBe('build');
  });

  it('names none once the user signed the running agent off, since the gate refuses a second sign-off', () => {
    const running = agent('build', ID);
    expect(signOffAgent(entry({}, [startWork, running]), signOff('build', 'so-1', 'sign_off'))).toBeNull();
    expect(signOffAgent(entry({}, [startWork, running]), signOff('build', 'so-1', 'send_back'))?.session_id).toBe('build');
    expect(signOffAgent(entry({}, [startWork, running]), signOff('review', 'so-2', 'sign_off'))?.session_id).toBe('build');
    /* A newer sign-off ask that closed with no answer leaves Build not signed off, and the gate opens one again. */
    const withdrawn = [...signOff('build', 'so-1', 'sign_off', true), ...unanswered('build', 'so-3', 'ask.withdrawn')];
    expect(signOffAgent(entry({}, [startWork, running]), withdrawn)?.session_id).toBe('build');
  });

  it('names none for an idle or ended current agent, or on a step with no sign-off', () => {
    expect(signOffAgent(entry({}, [startWork, idleBuild]), [])).toBeNull();
    expect(signOffAgent(entry({}, [startWork, doneBuild]), [])).toBeNull();
    const answer = agent('anton', ID, { name: 'Answer', flow_agent: 'answer' });
    expect(signOffAgent(entry({ work_kind: 'general', flow_step: 'answer' }, [startWork, answer]), [])).toBeNull();
  });

  it("names Scope only while it has Cowork's tools", () => {
    const withTools = agent('start', ID, { name: 'Start work', flow_agent: 'start_work' });
    expect(signOffAgent(entry({ flow_step: 'start_work' }, [withTools]), [])?.session_id).toBe('start');
    expect(signOffAgent(entry({ flow_step: 'start_work' }, [{ ...withTools, tools_cause: 'sideload_flags' }]), [])).toBeNull();
    const build = agent('build', ID, { tools_cause: 'sideload_flags' });
    expect(signOffAgent(entry({}, [startWork, build]), [])?.session_id).toBe('build');
  });

  it.each(['done', 'dropped', 'combined', 'draft'] as const)('names none on a %s work item', state => {
    expect(signOffAgent(entry({ state }, [startWork, agent('build', ID)]), [])).toBeNull();
  });
});

describe('showsDraftFrame', () => {
  it('shows the frame on a Draft work item no agent has joined', () => {
    expect(showsDraftFrame(entry({ state: 'draft' }, []))).toBe(true);
    /* A first start that failed to launch, or a change of kind, opens its ask again, whose row has its own Start. */
    const first = ask('first-1', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, summary: 'Start Start work?' });
    expect(showsDraftFrame(entry({ state: 'draft' }, [], [first]))).toBe(false);
    expect(showsDraftFrame(entry({ state: 'draft' }, [], [{ ...first, state: 'answered' }]))).toBe(true);
    expect(showsDraftFrame(entry({ state: 'draft' }, [], [ask('q-1', { kind: 'question', work_item_id: ID })]))).toBe(true);
    expect(showsDraftFrame(entry({ state: 'draft' }, [agent('start', ID, { flow_agent: 'start_work', state: 'starting' })]))).toBe(false);
    expect(showsDraftFrame(entry({ state: 'in_progress' }, []))).toBe(false);
    expect(showsDraftFrame(entry({ state: 'draft', item_type: 'todo' }, []))).toBe(false);
    for (const state of ['done', 'dropped', 'combined'] as const) expect(showsDraftFrame(entry({ state }, []))).toBe(false);
  });
});

describe("a signed-off agent's time and its Continue", () => {
  const review: ContinueAgent = { session_id: 'review', harness: 'claude_code', state: 'idle' };

  it('gives the time of the answer that signed the agent off, and null while it is not signed off', () => {
    const events = signOff('review', 'so-1', 'sign_off');
    expect(signedOffAt(events, 'review')).toBe(events[1].at);
    expect(signedOffAt([...events, ...unanswered('review', 'so-2', null)], 'review')).toBeNull();
    expect(signedOffAt(signOff('review', 'so-3', 'send_back'), 'review')).toBeNull();
  });

  it('offers Continue on the answered ask to an idle agent at its signed-off step whose work goes on, on every harness with a sender', () => {
    expect(continueAsk(signOff('review', 'so-1', 'sign_off', true), review, 'sign_off', [], false)).toBe('so-1');
    expect(continueAsk(signOff('review', 'so-1', 'sign_off', true), { ...review, harness: 'codex_tab' }, 'sign_off', [], false)).toBe('so-1');
    expect(continueAsk(signOff('review', 'so-1', 'sign_off', true), { ...review, harness: 'codex_engine' }, 'sign_off', [], false)).toBe('so-1');
    expect(continueAsk(signOff('build', 'so-2', 'sign_off', true), { ...review, session_id: 'build' }, 'sign_off', [], false)).toBe('so-2');
  });

  /* Plan's Sign off with its Linear ticket due moves it to Create the ticket
     in the same write, so a line that never reached it is due there. */
  it.each(['claude_code', 'codex_tab', 'codex_engine'] as const)('offers it to an idle %s Scope at Create the ticket while its ticket is due', harness => {
    const plan: ContinueAgent = { session_id: 'plan', harness, state: 'idle' };
    expect(continueAsk(ticketSignOff(), plan, 'create_ticket', [], true)).toBe('sign-plan');
    /* The snapshot can bring the answer before the step. */
    expect(continueAsk(ticketSignOff(), plan, 'sign_off', [], true)).toBe('sign-plan');
  });

  it('never offers it to a Scope whose Linear ticket can no longer be created, or at Create the ticket with no ticket due', () => {
    const plan: ContinueAgent = { session_id: 'plan', harness: 'claude_code', state: 'idle' };
    expect(continueAsk(ticketSignOff(), plan, 'create_ticket', [], false)).toBeNull();
    expect(continueAsk(ticketSignOff(), plan, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(ticketSignOff(), plan, 'ask_for_reviews', [], true)).toBeNull();
    expect(continueAsk(signOff('plan', 'so-1', 'sign_off', true), plan, 'create_ticket', [], true)).toBeNull();
  });

  /* Only the sidecar's `continue_line` says the agent's own work goes on
     after its Sign off, Review's and PR review's included. */
  it('offers it to no agent whose answer the sidecar did not mark continue_line', () => {
    expect(continueAsk(signOff('review', 'so-1', 'sign_off'), review, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(signOff('pr', 'so-2', 'sign_off'), { ...review, session_id: 'pr' }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(signOff('build', 'so-3', 'sign_off'), { ...review, session_id: 'build' }, 'sign_off', [], false)).toBeNull();
  });

  it('never offers it before the sign-off, while a sign-off ask waits, or after a Send back', () => {
    expect(continueAsk([], review, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(unanswered('review', 'so-1', null), review, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(signOff('review', 'so-2', 'send_back'), review, 'sign_off', [], false)).toBeNull();
    const events = signOff('review', 'so-3', 'sign_off', true);
    const waiting = ask('so-4', { kind: 'sign_off', session_id: 'review', work_item_id: ID });
    expect(continueAsk(events, review, 'sign_off', [waiting], false)).toBeNull();
    expect(continueAsk(events, review, 'sign_off', [{ ...waiting, state: 'answered' }], false)).toBe('so-3');
    expect(continueAsk(events, review, 'sign_off', [{ ...waiting, session_id: 'other' }], false)).toBe('so-3');
  });

  it('never offers it to a working, waiting or stopped agent, one past its Sign-off step, or an Anton agent', () => {
    const events = signOff('review', 'so-1', 'sign_off', true);
    expect(continueAsk(events, { ...review, state: 'working' }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(events, { ...review, state: 'needs_you' }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(events, { ...review, state: 'stopped' }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(events, { ...review, state: null }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(events, review, 'ask_for_reviews', [], false)).toBeNull();
    expect(continueAsk(events, review, null, [], false)).toBeNull();
    expect(continueAsk(events, { ...review, harness: 'anton' }, 'sign_off', [], false)).toBeNull();
    expect(continueAsk(events, { ...review, harness: null }, 'sign_off', [], false)).toBeNull();
  });
});

/* A Codex tab writer's plan, answered with `decision`, which the sidecar
   marks `continue_line` (`_decide` in cowork-server's handoff_answers.py). */
function planAnswer(sessionId: string, askId: string, decision: string | null, continueLine = true): WorkItemEvent[] {
  const opened = event('ask.opened', sessionId, { ask_id: askId, kind: 'plan_review' });
  return decision === null ? [opened]
    : [opened, event('ask.answered', sessionId, { ask_id: askId, decision, ...(continueLine ? { continue_line: true } : {}) })];
}

describe("the line of a Codex tab writer's plan, which Continue sends", () => {
  const build: ContinueAgent = { session_id: 'build', harness: 'codex_tab', state: 'idle' };

  it('names the answered plan and its line, Approve build plan’s or Keep planning’s, at any step', () => {
    const approved = planAnswer('build', 'plan-1', 'approve_review_edits');
    expect(continueLine(approved, build, 'plan', [], false)).toEqual({ askId: 'plan-1', line: 'plan_approved', at: approved[1].at });
    const sentBack = planAnswer('build', 'plan-1', 'send_back');
    expect(continueLine(sentBack, build, null, [], false)).toEqual({ askId: 'plan-1', line: 'keep_planning', at: sentBack[1].at });
  });

  it('continues an answered skill stop in the same stage, then retires it when another gate opens', () => {
    const earlier = planAnswer('build', 'plan-1', 'approve_review_edits');
    const stop = event('ask.opened', 'build', { ask_id: 'design', kind: 'skill_stop', skill_step_id: 'design' });
    const answer = event('ask.answered', 'build', { ask_id: 'design', decision: 'continue_step', continue_line: true });
    expect(continueLine([...earlier, stop], build, 'design', [], false)).toBeNull();
    expect(continueLine([...earlier, stop, answer], build, 'design', [], false)).toEqual({ askId: 'design', line: 'skill_stop', at: answer.at });
    expect(continueLine([...earlier, stop, answer], build, 'code', [], false)).toBeNull();
    expect(continueLine([...earlier, stop, answer, ...planAnswer('build', 'plan-2', null)], build, 'design', [], false)).toBeNull();
    const handoff = event('ask.opened', 'build', { ask_id: 'handoff', kind: 'sign_off' });
    expect(continueLine([...earlier, stop, answer, handoff], build, 'design', [], false)).toBeNull();
  });

  it('names the Sign off’s line first while the agent stands at its Sign-off step', () => {
    const events = [...planAnswer('build', 'plan-1', 'approve_review_edits'), ...signOff('build', 'so-1', 'sign_off', true)];
    expect(continueLine(events, build, 'sign_off', [], false)).toEqual({ askId: 'so-1', line: 'sign_off', at: events[3].at });
    expect(continueLine(events, build, 'build', [], false)?.askId).toBe('plan-1');
  });

  it('names none for an answer with no line, a newer plan, an open plan, or an agent that isn’t idle', () => {
    expect(continueLine(planAnswer('build', 'plan-1', 'approve_review_edits', false), build, 'plan', [], false)).toBeNull();
    const events = planAnswer('build', 'plan-1', 'approve_review_edits');
    expect(continueLine([...events, ...planAnswer('build', 'plan-2', null)], build, 'plan', [], false)).toBeNull();
    const waiting = ask('plan-3', { kind: 'plan_review', session_id: 'build', work_item_id: ID });
    expect(continueLine(events, build, 'plan', [waiting], false)).toBeNull();
    expect(continueLine(events, build, 'plan', [{ ...waiting, session_id: 'other' }], false)?.askId).toBe('plan-1');
    expect(continueLine(events, { ...build, state: 'working' }, 'plan', [], false)).toBeNull();
    expect(continueLine(events, { ...build, harness: 'anton' }, 'plan', [], false)).toBeNull();
    expect(continueLine(events, { ...build, session_id: 'other' }, 'plan', [], false)).toBeNull();
  });
});

/* Plan 1 signed off with the ticket due, then ended, and the user ran Plan
   again from its ended card. Plan 2 goes on with Plan 1's signed draft and
   opens no sign-off of its own (carried_start_draft in cowork-server's
   cowork/factory/handoffs.py), so only the snapshot's start_sign_off says
   that it is signed off and whether Build waits for the ticket. */
describe('a Scope that runs again on the draft signed before it', () => {
  const firstPlan = agent('plan-1', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
  const secondPlan = agent('plan-2', ID, { name: 'Start work', flow_agent: 'start_work', group: 'idle', state: 'idle' });
  const history = (): WorkItemEvent[] => [launching('plan-1', 'start_work'),
    event('ask.opened', 'plan-1', { ask_id: 'sign-1', kind: 'sign_off' }),
    event('ask.answered', 'plan-1', { ask_id: 'sign-1', decision: 'sign_off', linear_ticket_due: true, continue_line: true }),
    event('session.ended', 'plan-1', { reason: 'prompt_input_exit' }), ...handoffAsk('plan-1', 'ended-1', 'start_work', 'ended', null, 'rerun'),
    ...handoffAsk('plan-1', 'again-1', 'start_work', 'next', 'plan-1', null),
    event('ask.answered', 'plan-1', { ask_id: 'again-1', decision: 'start', pick: PICK }), launching('plan-2', 'start_work')];
  const rerun = (ticketDue: boolean, plan: InboxAgent = secondPlan) => entry({ flow_step: 'start_work', takes_linear_ticket: ticketDue,
    start_sign_off: { session_id: 'plan-2', linear_ticket_due: ticketDue } }, [firstPlan, plan]);

  it('names Build as waiting for the ticket after a Not now, and offers no Start', () => {
    expect(waitsForTicket(rerun(true), history())).toBe('build');
    expect(startCard(rerun(true), history())).toBeNull();
  });

  /* A launch that started no agent, such as a Codex tab's trust step, ends
     with no ended card, and the route still refuses Build. */
  it('offers no Start Build for a run again that ended with no ended card while the ticket is due', () => {
    const ended: InboxAgent = { ...secondPlan, group: 'ended', state: 'done' };
    const events = [...history(), event('session.ended', 'plan-2', { reason: 'prompt_input_exit' })];
    expect(startCard(rerun(true, ended), events)).toBeNull();
    expect(waitsForTicket(rerun(true, ended), events)).toBe('build');
  });

  it("offers Build once the ticket can no longer be created, since the route counts the earlier Scope's Sign off", () => {
    expect(startCard(rerun(false), history()))
      .toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'plan-2' }), start: 'build', signedOff: true, pr: null });
    expect(waitsForTicket(rerun(false), history())).toBeNull();
  });

  /* The snapshot names the session its Sign off counts for, so a newer
     Plan that the sidecar doesn't count as current yet reads as unsigned. */
  it('counts no Sign off the snapshot names for another session', () => {
    const other = entry({ flow_step: 'start_work', takes_linear_ticket: true,
      start_sign_off: { session_id: 'plan-1', linear_ticket_due: true } }, [firstPlan, secondPlan]);
    expect(waitsForTicket(other, history())).toBeNull();
    expect(startCard(other, history())).toBeNull();
  });
});

/* Plan ended while its signed ticket was due, so its ended card offers Run
   again alone (open_ended_card in cowork-server's handoffs.py). Once the
   Project's team or connection is gone, the route settles that card through
   its own Start when the page posts Build (_settle_ended_card). */
describe("an ended Scope's card once its ticket can no longer be created", () => {
  const donePlan = agent('plan', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
  const card = ask('ended-plan', { kind: 'next_agent', session_id: 'plan', work_item_id: ID, opened_seq: 40, proposal: null,
    summary: 'Scope ended without a hand-off.', handoff: { kind: 'ended', flow_agent: 'start_work', report_written: true, note: null } });
  const history = () => [launching('plan', 'start_work'), ...ticketSignOff(), event('session.ended', 'plan', { reason: 'prompt_input_exit' }),
    ...handoffAsk('plan', 'ended-plan', 'start_work', 'ended', null, null)];
  const planning = (signOffFields: { linear_ticket_due: boolean } | null) => entry({ flow_step: 'start_work',
    takes_linear_ticket: signOffFields?.linear_ticket_due ?? false,
    start_sign_off: signOffFields && { session_id: 'plan', ...signOffFields } }, [donePlan], [card]);

  it('offers Start Build beside the card, which the route settles with its own Start', () => {
    expect(startCard(planning({ linear_ticket_due: false }), history()))
      .toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'plan' }), start: 'build', signedOff: true, pr: null });
  });

  it('leaves the card its Run again while the ticket is due or the draft is not signed off', () => {
    expect(startCard(planning({ linear_ticket_due: true }), history())).toBeNull();
    expect(waitsForTicket(planning({ linear_ticket_due: true }), history())).toBe('build');
    expect(startCard(planning(null), history())).toBeNull();
  });

  /* An ended card that proposes the agent after it offers that agent's
     Start itself, so the page keeps it as its one Start. */
  it('keeps the Start of an ended card that proposes the next agent', () => {
    const offering = { ...card, proposal: { harness: 'claude_code', effort: 'high', flow_agent: 'build', launch_mode: 'own_login', model: null,
      ultracode: false, start_line: 'Build it.', proposed_by_session_id: null, proposed_by_name: null } } as FactoryAsk;
    const source = entry({ flow_step: 'start_work', start_sign_off: { session_id: 'plan', linear_ticket_due: false } }, [donePlan], [offering]);
    expect(startCard(source, history())).toBeNull();
  });
});
