import { describe, expect, it } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxWorkItem } from './inboxModel';
import { goPending, isOpenItem, showsDraftFrame, signedOff, signOffAgent, startCard } from './workItemControlView';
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
    expect(view).toEqual({ current: expect.objectContaining({ session_id: 'build' }), next: 'review', signedOff: true, pr: 812 });
  });

  it('offers the next agent once the current one is done, signed off or not', () => {
    expect(startCard(entry({}, [startWork, doneBuild]), [])).toEqual(expect.objectContaining({ next: 'review', signedOff: false, pr: null }));
    expect(startCard(entry({ work_kind: 'general', flow_step: 'start_work' }, [startWork]), []))
      .toEqual(expect.objectContaining({ next: 'answer' }));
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
      expect(startCard(entry({}, [startWork, stopped]), signed)).toEqual(expect.objectContaining({ next: 'review', signedOff: true }));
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
    expect(startCard(entry({}, [startWork, idleBuild]), [...signed, ...go, reopened, notNow])).toEqual(expect.objectContaining({ next: 'review' }));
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
