import { describe, expect, it } from 'vitest';
import type { FlowAgent, WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxWorkItem } from './inboxModel';
import { endedWithoutHandoff, goPending, isOpenItem, showsDraftFrame, signedOff, signOffAgent, startCard } from './workItemControlView';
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
function signOff(sessionId: string, askId: string, decision: string): WorkItemEvent[] {
  return [event('ask.opened', sessionId, { ask_id: askId, kind: 'sign_off' }), event('ask.answered', sessionId, { ask_id: askId, decision })];
}
/* A next-agent ask of `sessionId` opened, then answered. A Start that
   recorded a go carries its pick, as go_records.record_go_in_transaction
   settles it; an ended card's Start and Run again carry none. */
const PICK = { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high', ultracode: false, mode: 'manual' };
function nextAsk(sessionId: string, askId: string, decision: string | null, pick: unknown = decision === 'start' ? PICK : null): WorkItemEvent[] {
  const opened = event('ask.opened', sessionId, { ask_id: askId, kind: 'next_agent' });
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
  it("reads the agent's newest sign-off answer, and no other agent's or ask's", () => {
    expect(signedOff(signOff('build', 'so-1', 'sign_off'), 'build')).toBe(true);
    expect(signedOff([...signOff('build', 'so-1', 'sign_off'), ...signOff('build', 'so-2', 'send_back')], 'build')).toBe(false);
    expect(signedOff([...signOff('build', 'so-1', 'send_back'), ...signOff('build', 'so-2', 'sign_off')], 'build')).toBe(true);
    expect(signedOff(signOff('review', 'so-3', 'sign_off'), 'build')).toBe(false);
    expect(signedOff([event('ask.opened', 'build', { ask_id: 'next-1', kind: 'next_agent' }),
      event('ask.answered', 'build', { ask_id: 'next-1', decision: 'sign_off' })], 'build')).toBe(false);
    expect(signedOff([], 'build')).toBe(false);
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

  it('offers the next agent once the current one is signed off and idle, with its PR', () => {
    const view = startCard(entry({ prs: [pr] }, [startWork, idleBuild]), signOff('build', 'so-1', 'sign_off'));
    expect(view).toEqual({ kind: 'next', current: expect.objectContaining({ session_id: 'build' }), start: 'review', signedOff: true, pr: 812 });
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
    const signed = signOff('build', 'so-1', 'sign_off');
    for (const state of ['stopped', 'failed', 'interrupted'] as const) {
      const stopped = agent('build', ID, { group: 'stopped', state });
      expect(startCard(entry({}, [startWork, stopped]), signed)).toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: true }));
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
    const history = [...endedWithNoHandoff('build', 'build', 'rerun'), ...handoffAsk('build', 'next-2', 'build', 'next', 'build', 'not_now')];
    expect(startCard(entry({}, [startWork, stopped]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'build' }), start: 'build' });
    expect(startCard(entry({}, [startWork, stopped]), [...signOff('build', 'so-1', 'sign_off'), ...history]))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'review', signedOff: true }));
  });

  /* Start work's ended card offers Rerun alone until the user signs its
     draft off (agent_ended in cowork-server's handoffs.py), and the route
     refuses Build as sign_off_required, so the page offers Start work again. */
  it("starts Start work again once it ended without a hand-off before its draft was signed off, and offers Build once it was", () => {
    const starting = (sessions: InboxAgent[]) => entry({ flow_step: 'start_work' }, sessions);
    const history = [...endedWithNoHandoff('start', 'start_work', 'rerun'),
      ...handoffAsk('start', 'next-2', 'start_work', 'next', 'start', 'not_now')];
    expect(startCard(starting([startWork]), history))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'start' }), start: 'start_work' });
    expect(startCard(starting([startWork]), [...signOff('start', 'so-1', 'sign_off'), ...history]))
      .toEqual(expect.objectContaining({ kind: 'next', start: 'build', signedOff: true }));
    /* With no end without a hand-off, a done Start work offers Build as before. */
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

  it("starts Start work again on a work item with no kind, which has no agent after it", () => {
    const kindless = (sessions: InboxAgent[]) => entry({ work_kind: null, flow_step: 'start_work' }, sessions);
    expect(startCard(kindless([startWork]), [...endedWithNoHandoff('start', 'start_work', 'rerun'),
      ...handoffAsk('start', 'next-2', 'start_work', 'next', 'start', 'not_now')]))
      .toEqual({ kind: 'again', current: expect.objectContaining({ session_id: 'start' }), start: 'start_work' });
    expect(startCard(kindless([startWork]), [])).toBeNull();
    expect(startCard(kindless([startWork]), signOff('start', 'so-1', 'sign_off'))).toBeNull();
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
  });

  it('names none for an idle or ended current agent, or on a step with no sign-off', () => {
    expect(signOffAgent(entry({}, [startWork, idleBuild]), [])).toBeNull();
    expect(signOffAgent(entry({}, [startWork, doneBuild]), [])).toBeNull();
    const answer = agent('anton', ID, { name: 'Answer', flow_agent: 'answer' });
    expect(signOffAgent(entry({ work_kind: 'general', flow_step: 'answer' }, [startWork, answer]), [])).toBeNull();
  });

  it("names Start work only while it has Cowork's tools", () => {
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

describe('showsDraftFrame and isOpenItem', () => {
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

  it('counts a Draft and an item in progress as open', () => {
    expect(['draft', 'in_progress', 'done', 'dropped', 'combined'].map(state => isOpenItem({ state: state as InboxWorkItem['state'] })))
      .toEqual([true, true, false, false, false]);
  });
});
