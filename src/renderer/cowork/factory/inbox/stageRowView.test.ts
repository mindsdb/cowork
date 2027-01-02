import { describe, expect, it } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, keptAsk, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry, type InboxWorkItem } from './inboxModel';
import { doneRun, stageRowView, stageSteps, type StageRowView } from './stageRowView';

const ID = workItemUuid(12);
const working = agent('build', ID, { line_code: null });

function entryOf(row: InboxAgent, item: Partial<InboxWorkItem> = {}): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { flow_step: 'build', agent_step: 'code', session_ids: [row.session_id], ...item })],
    sessions: [row],
  }))[0];
}

function event(seq: number, kind: string, data: Record<string, unknown>): WorkItemEvent {
  return { seq, kind, at: minutesAgo(10 - seq), session_id: 'build', work_item_id: ID, harness: 'claude_code', source: 'test', data };
}

const marks = (view: StageRowView | null) => (view && 'steps' in view ? view.steps.map(step => step.name + ':' + step.mark) : null);

describe('the stage row view', () => {
  it('finishes an answered skill stop before the next step report without signing off the stage', () => {
    const row = agent('build', ID, { group: 'idle', state: 'idle', stage_steps: [
      { id: 'plan', label: null, kind: 'stop' }, { id: 'ux', label: 'Design', kind: 'stop' },
      { id: 'code', label: null, kind: 'work' }, { id: 'sign_off', label: null, kind: 'stop' },
    ] });
    const opened = event(1, 'ask.opened', { kind: 'skill_stop', ask_id: 'q1', skill_step_id: 'ux' });
    const answered = event(2, 'ask.answered', { ask_id: 'q1', decision: 'continue_step' });
    const view = stageRowView(entryOf(row, { agent_step: 'ux' }), row, [opened, answered]);
    expect(marks(view)).toEqual(['plan:done', 'ux:done', 'code:todo', 'sign_off:todo']);
    expect(view && 'steps' in view && view.steps[1]).toEqual({ name: 'ux', label: 'Design', mark: 'done', at: answered.at });
  });

  describe('at a stop the skill declares', () => {
    const steps = [
      { id: 'plan', label: null, kind: 'stop' }, { id: 'ux', label: 'Design', kind: 'stop' }, { id: 'code', label: null, kind: 'work' },
      { id: 'risks', label: 'Risks', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' },
    ] as const;
    const builder = (fields: Partial<InboxAgent>) => agent('build', ID, { stage_steps: steps, line_code: null, ...fields });
    const opened = event(1, 'ask.opened', { kind: 'skill_stop', ask_id: 'q1', skill_step_id: 'ux' });
    const approved = event(2, 'ask.answered', { ask_id: 'q1', decision: 'continue_step' });
    const withdrawn = event(2, 'ask.withdrawn', { ask_id: 'q1' });
    const at = (step: string, row: InboxAgent, events: WorkItemEvent[], item: Partial<InboxWorkItem> = {}, asks: InboxEntry['asks'] = []) =>
      stageRowView({ ...entryOf(row, { agent_step: step, ...item }), asks }, row, events);
    const listed = (view: StageRowView | null) => (view?.mode === 'working' ? view.expandedSteps?.map(step => step.name + ':' + step.mark) : null);

    it('keeps the stop as the current step when the agent stops there and resumes, and names none once the user approves it', () => {
      const resumed = at('ux', builder({}), [opened, withdrawn]);
      expect(resumed).toMatchObject({ mode: 'working', step: 'ux' });
      expect(listed(resumed)).toEqual(['plan:done', 'ux:current', 'code:todo', 'risks:todo', 'sign_off:todo']);
      const goesOn = at('ux', builder({}), [opened, approved]);
      expect(goesOn).toMatchObject({ mode: 'working', step: null });
      expect(listed(goesOn)).toEqual(['plan:done', 'ux:done', 'code:todo', 'risks:todo', 'sign_off:todo']);
    });

    it('keeps the stop as the step an idle agent stopped at while the user has not approved it', () => {
      const view = at('ux', builder({ group: 'idle', state: 'idle' }), [opened, withdrawn]);
      expect(view).toMatchObject({ mode: 'resting', state: 'idle', step: 'ux' });
      expect(marks(view)).toEqual(['plan:done', 'ux:stopped', 'code:todo', 'risks:todo', 'sign_off:todo']);
    });

    it('waits at the second stop after the first was approved', () => {
      const second = event(3, 'ask.opened', { kind: 'skill_stop', ask_id: 'q2', skill_step_id: 'risks' });
      const view = at('risks', builder({}), [opened, approved, second, event(4, 'ask.withdrawn', { ask_id: 'q2' })]);
      expect(view).toMatchObject({ mode: 'working', step: 'risks' });
      expect(listed(view)).toEqual(['plan:done', 'ux:done', 'code:done', 'risks:current', 'sign_off:todo']);
    });

    it('names no step for an agent that ended after the approval, and the stop for one that ended before it', () => {
      const row = builder({ group: 'ended', state: 'done' });
      const card = ask('e1', { kind: 'next_agent', session_id: 'build', work_item_id: ID,
        handoff: { kind: 'ended', flow_agent: 'build', report_written: false } });
      const after = at('ux', row, [opened, approved], {}, [card]);
      expect(after).toMatchObject({ mode: 'ended', state: 'stopped', step: null });
      expect(marks(after)).toEqual(['plan:done', 'ux:done', 'code:todo', 'risks:todo', 'sign_off:todo']);
      const before = at('ux', row, [opened, withdrawn], {}, [card]);
      expect(before).toMatchObject({ mode: 'ended', state: 'stopped', step: 'ux' });
      expect(marks(before)).toEqual(['plan:done', 'ux:stopped', 'code:todo', 'risks:todo', 'sign_off:todo']);
    });

    it('never marks a stop done for a close the user made without approving it', () => {
      const row = builder({ group: 'ended', state: 'done', state_since: minutesAgo(1) });
      const closed = (step: string, events: WorkItemEvent[]) => at(step, row, events, { state: 'done' });
      expect(closed('ux', [opened, withdrawn])).toMatchObject({ mode: 'resting', state: 'done' });
      expect(marks(closed('ux', [opened, withdrawn]))).toEqual(['plan:done', 'ux:stopped', 'code:todo', 'risks:todo', 'sign_off:todo']);
      expect(marks(closed('ux', []))).toEqual(['plan:done', 'ux:stopped', 'code:todo', 'risks:todo', 'sign_off:todo']);
      /* The agent never reached the second stop. */
      expect(marks(closed('code', [opened, approved]))).toEqual(['plan:done', 'ux:done', 'code:stopped', 'risks:todo', 'sign_off:todo']);
      expect(marks(at('ux', row, [opened, withdrawn], { state: 'dropped' }))).toEqual(['plan:done', 'ux:stopped', 'code:todo', 'risks:todo', 'sign_off:todo']);
    });

    it('marks every step of a signed-off stage done, before its history loads too', () => {
      const row = builder({ group: 'idle', state: 'idle' });
      expect(marks(at('sign_off', row, [], { done_stage_session: 'build' }))).toEqual(['plan:done', 'ux:done', 'code:done', 'risks:done', 'sign_off:done']);
    });

    it('keeps a signed-off stage done while Plan runs again on the draft and has reported nothing', () => {
      const row = builder({ group: 'idle', state: 'idle' });
      const again = at('', row, [event(3, 'session.launching', {})], { agent_step: null, done_stage_session: 'build' });
      expect(marks(again)).toEqual(['plan:done', 'ux:done', 'code:done', 'risks:done', 'sign_off:done']);
    });

    it('checks a stop approved in the attempt this agent continues, until the agent asks for it again', () => {
      const row = builder({ approved_stops: ['ux'] });
      const launched = event(3, 'session.launching', {});
      const view = at('ux', row, [launched]);
      expect(view).toMatchObject({ mode: 'working', step: null });
      expect(listed(view)).toEqual(['plan:done', 'ux:done', 'code:todo', 'risks:todo', 'sign_off:todo']);
      const again = ask('q3', { kind: 'skill_stop', skill_step_id: 'ux', session_id: 'build', work_item_id: ID, opened_seq: 4 });
      const waits = at('ux', { ...row, group: 'needs_you', state: 'needs_you' }, [launched], {}, [again]);
      expect(waits).toMatchObject({ mode: 'asks', step: 'ux', ask: { ask_id: 'q3' } });
      expect(marks(waits)).toEqual(['plan:done', 'ux:needs_you', 'code:todo', 'risks:todo', 'sign_off:todo']);
    });
  });

  it('has no row without an agent', () => {
    expect(stageRowView(entryOf(working), undefined, [])).toBeNull();
  });

  it('reads a running agent as working, with no steps', () => {
    const view = stageRowView(entryOf(working), working, []);
    expect(view).toMatchObject({ mode: 'working', step: 'code' });
    expect(marks(view)).toBeNull();
  });

  it('reads a signed-off agent that still runs its turn as finishing, with Pause and every step behind it', () => {
    const steps = [{ id: 'ux', label: 'Design', kind: 'stop' }, { id: 'code', label: null, kind: 'work' }, { id: 'sign_off', label: null, kind: 'stop' }] as const;
    const signed = agent('build', ID, { line_code: null, stage_steps: steps });
    const view = stageRowView(entryOf(signed, { agent_step: 'code', done_stage_session: 'build' }), signed, []);
    expect(view).toMatchObject({ mode: 'working', state: 'finishing' });
    expect(view?.mode === 'working' && view.expandedSteps?.map(step => step.name + ':' + step.mark)).toEqual(['ux:done', 'code:done', 'sign_off:done']);
  });

  it('reads a signed-off agent that left a background task running as finishing, over its steps, all done', () => {
    const waiting = agent('build', ID, { group: 'idle', state: 'waiting_outside', line_code: 'background_tasks', background_tasks: 1 });
    const view = stageRowView(entryOf(waiting, { done_stage_session: 'build' }), waiting, []);
    expect(view).toMatchObject({ mode: 'resting', state: 'finishing' });
    expect(marks(view)).toEqual(['plan:done', 'code:done', 'sign_off:done']);
  });

  it("reads the agent's open question as asks, the current step as needs you, and prefers a question to a permission", () => {
    const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
    const permission = ask('a1', { kind: 'permission', session_id: 'build', work_item_id: ID });
    const question = ask('a2', { kind: 'question', session_id: 'build', work_item_id: ID, summary: 'Retry 3 or 5 times?' });
    const view = stageRowView({ ...entryOf(waiting), asks: [permission, question] }, waiting, []);
    expect(view).toMatchObject({ mode: 'asks', ask: { ask_id: 'a2' } });
    expect(marks(view)).toEqual(['plan:done', 'code:needs_you', 'sign_off:todo']);
  });

  it("reads the agent's open cut-off requests as asks, counting them, after any live ask", () => {
    const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
    const kept = ['k1', 'k2', 'k3'].map((id, index) => keptAsk(id, {}, { session_id: 'build', work_item_id: ID, opened_at: minutesAgo(9 - index) }));
    /* A closed one, one of another agent's and one of another project's
       stay out of the count. */
    const others = [
      keptAsk('k4', {}, { session_id: 'build', work_item_id: ID, state: 'withdrawn' }),
      keptAsk('k5', {}, { session_id: 'review', work_item_id: ID }),
      keptAsk('k6', {}, { session_id: 'build', work_item_id: ID, project_id: 'other' }),
    ];
    const entry = { ...entryOf(waiting), asks: [...kept, ...others] };
    const view = stageRowView(entry, waiting, []);
    expect(view).toMatchObject({ mode: 'asks', ask: { ask_id: 'k1' }, cutOff: 3 });
    expect(marks(view)).toEqual(['plan:done', 'code:needs_you', 'sign_off:todo']);
    /* A live permission of the agent's comes before them, with no count. */
    const permission = ask('p1', { kind: 'permission', session_id: 'build', work_item_id: ID, opened_at: minutesAgo(1) });
    expect(stageRowView({ ...entry, asks: [...kept, permission] }, waiting, [])).toMatchObject({ mode: 'asks', ask: { ask_id: 'p1' }, cutOff: 0 });
    /* A sign-off still makes the row a hand-off. */
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'build', work_item_id: ID });
    expect(stageRowView({ ...entry, asks: [...kept, signOff] }, waiting, [])?.mode).toBe('handoff');
  });

  it("leaves another agent's ask and a hand-off out of the asks line", () => {
    const other = ask('a1', { kind: 'question', session_id: 'review', work_item_id: ID });
    const view = stageRowView({ ...entryOf(working), asks: [other] }, working, []);
    expect(view?.mode).toBe('working');
  });

  it('reads a waiting sign-off ask as the hand-off, with the done steps then the waiting Sign-off step and none after', () => {
    const idle = agent('review', ID, { flow_agent: 'review', group: 'idle', state: 'idle' });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'review', work_item_id: ID });
    const entry = { ...entryOf(idle, { flow_step: 'review', agent_step: 'sign_off' }), asks: [signOff] };
    const view = stageRowView(entry, idle, []);
    expect(view).toMatchObject({ mode: 'handoff', ask: { ask_id: 's1' } });
    expect(marks(view)).toEqual(['fix_plan:done', 'push_fixes:done', 'sign_off:waiting']);
  });

  it('reads a stopped agent as stopped, its step marked stopped', () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    const view = stageRowView(entryOf(stopped), stopped, []);
    expect(view?.mode).toBe('stopped');
    expect(marks(view)).toEqual(['plan:done', 'code:stopped', 'sign_off:todo']);
  });

  it('reads a terminal prompt with no ask here as needs you', () => {
    const prompt = agent('build', ID, { group: 'needs_you', state: 'waiting_on_trust' });
    expect(stageRowView(entryOf(prompt), prompt, [])?.mode).toBe('needs_you');
  });

  it("marks the Sign-off step signed off from the work item's events, with its time", () => {
    const idle = agent('build', ID, { group: 'idle', state: 'idle' });
    const events = [
      event(1, 'ask.opened', { ask_id: 's1', kind: 'sign_off' }),
      event(2, 'ask.answered', { ask_id: 's1', decision: 'sign_off' }),
    ];
    const view = stageRowView(entryOf(idle, { agent_step: 'sign_off', done_stage_session: 'build' }), idle, events);
    expect(view).toMatchObject({ mode: 'resting', state: 'done' });
    expect(view && 'steps' in view && view.steps[2]).toEqual({ name: 'sign_off', mark: 'signed_off', at: events[1].at });
  });
});

describe('the steps', () => {
  it('counts the done run at the start of the line', () => {
    const steps = stageSteps(['reproduce', 'find_cause', 'plan_fix', 'fix', 'sign_off'], { current: 'sign_off', currentMark: 'current', waiting: true });
    expect(doneRun(steps)).toBe(4);
    expect(doneRun(stageSteps(['plan', 'code', 'sign_off'], { current: 'plan', currentMark: 'current' }))).toBe(0);
  });
});

/* A step report: the work item's step moves from `old` to `next`. */
function moved(seq: number, old: string | null, next: string, extra: Record<string, unknown> = {}): WorkItemEvent {
  return { ...event(seq, 'work_item.changed', { agent_step: { old, new: next }, ...extra }), session_id: null };
}

function launching(seq: number, sessionId: string): WorkItemEvent {
  return { ...event(seq, 'session.launching', {}), session_id: sessionId };
}

const times = (view: StageRowView | null) => (view && 'steps' in view ? view.steps.map(step => step.name + ':' + (step.at ?? '-')) : null);

describe("the steps' times", () => {
  it('gives each done step the time its agent moved on from it', () => {
    const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
    const question = ask('q1', { kind: 'question', session_id: 'build', work_item_id: ID });
    const events = [launching(1, 'build'), moved(2, null, 'plan'), moved(3, 'plan', 'code')];
    const view = stageRowView({ ...entryOf(waiting), asks: [question] }, waiting, events);
    expect(times(view)).toEqual([`plan:${events[2].at}`, 'code:-', 'sign_off:-']);
  });

  it("leaves out an earlier Build's step of the same name, and the stage's own hand-over", () => {
    const stopped = agent('build-2', ID, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    const events = [
      launching(1, 'build-1'), moved(2, 'plan', 'code'),
      moved(3, 'sign_off', 'plan', { flow_step: { old: 'review', new: 'build' } }),
      launching(4, 'build-2'),
    ];
    const view = stageRowView(entryOf(stopped, { agent_step: 'code', session_ids: ['build-2'] }), stopped, events);
    expect(marks(view)).toEqual(['plan:done', 'code:stopped', 'sign_off:todo']);
    expect(times(view)).toEqual(['plan:-', 'code:-', 'sign_off:-']);
  });

  it('reads the done steps of the hand-off line with their times', () => {
    const idle = agent('build', ID, { group: 'idle', state: 'idle' });
    const signOff = ask('s1', { kind: 'sign_off', session_id: 'build', work_item_id: ID });
    const events = [launching(1, 'build'), moved(2, 'plan', 'code'), moved(3, 'code', 'sign_off')];
    const view = stageRowView({ ...entryOf(idle, { agent_step: 'sign_off' }), asks: [signOff] }, idle, events);
    expect(times(view)).toEqual([`plan:${events[1].at}`, `code:${events[2].at}`, 'sign_off:-']);
  });

  it("marks every step of a signed-off Review done once its agent ended, at Review's old last step too", () => {
    const ended = agent('review', ID, { flow_agent: 'review', group: 'ended', state: 'done', state_since: minutesAgo(1) });
    const events = [
      launching(1, 'review'), moved(2, 'fix_plan', 'push_fixes'), moved(3, 'push_fixes', 'sign_off'),
      { ...event(4, 'ask.opened', { ask_id: 's1', kind: 'sign_off' }), session_id: 'review' },
      { ...event(5, 'ask.answered', { ask_id: 's1', decision: 'sign_off' }), session_id: 'review' },
      moved(6, 'sign_off', 'ask_for_reviews'),
    ];
    const view = stageRowView(entryOf(ended, { flow_step: 'review', agent_step: 'ask_for_reviews', done_stage_session: 'review' }), ended, events);
    expect(view).toMatchObject({ mode: 'resting', state: 'done' });
    expect(marks(view)).toEqual(['fix_plan:done', 'push_fixes:done', 'sign_off:signed_off']);
    expect(times(view)).toEqual([`fix_plan:${events[1].at}`, `push_fixes:${events[2].at}`, `sign_off:${events[4].at}`]);
    expect(view?.step).toBe('sign_off');
  });

  it("reads idle, at the step its agent is at, while that agent is between turns and its stage isn't signed off", () => {
    const idle = agent('build', ID, { group: 'idle', state: 'idle' });
    const view = stageRowView(entryOf(idle), idle, []);
    expect(view).toMatchObject({ mode: 'resting', state: 'idle' });
    expect(marks(view)).toEqual(['plan:done', 'code:stopped', 'sign_off:todo']);
  });

  it("marks every step done for a signed-off Build whose agent sits idle at an earlier step", () => {
    const idle = agent('build', ID, { group: 'idle', state: 'idle' });
    const view = stageRowView(entryOf(idle, { done_stage_session: 'build' }), idle, []);
    expect(view).toMatchObject({ mode: 'resting', state: 'done' });
    expect(marks(view)).toEqual(['plan:done', 'code:done', 'sign_off:done']);
  });
});

describe("a Send back's redo", () => {
  const redo = (session: string, sentBack: 'starts' | 'waits') => ask('r1', { kind: 'next_agent', session_id: session, work_item_id: ID,
    handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: sentBack } });

  it("reads a redo that waits on the user's Start as sent back, its current step stopped", () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    const view = stageRowView({ ...entryOf(stopped), asks: [redo('build', 'waits')] }, stopped, []);
    expect(view).toMatchObject({ mode: 'sent_back', step: 'code', ask: { ask_id: 'r1' } });
    expect(marks(view)).toEqual(['plan:done', 'code:stopped', 'sign_off:todo']);
  });

  it('leaves a redo that starts at once, a running agent and another agent\'s redo to their own modes', () => {
    const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume' });
    expect(stageRowView({ ...entryOf(stopped), asks: [redo('build', 'starts')] }, stopped, [])?.mode).toBe('stopped');
    expect(stageRowView({ ...entryOf(stopped), asks: [redo('plan', 'waits')] }, stopped, [])?.mode).toBe('stopped');
    expect(stageRowView({ ...entryOf(working), asks: [redo('build', 'waits')] }, working, [])?.mode).toBe('working');
  });
});

describe('an agent that ended without a hand-off', () => {
  it('reads its ended card as the ended mode, its current step stopped', () => {
    const ended = agent('review', ID, { flow_agent: 'review', group: 'ended', state: 'done' });
    const card = ask('e1', { kind: 'next_agent', session_id: 'review', work_item_id: ID,
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false } });
    const view = stageRowView({ ...entryOf(ended, { flow_step: 'review', agent_step: 'fix_plan' }), asks: [card] }, ended, []);
    expect(view).toMatchObject({ mode: 'ended', step: 'fix_plan', ask: { ask_id: 'e1' } });
    expect(marks(view)).toEqual(['fix_plan:stopped', 'push_fixes:todo', 'sign_off:todo']);
  });

  it("leaves another agent's ended card out", () => {
    const ended = agent('review', ID, { flow_agent: 'review', group: 'ended', state: 'done' });
    const card = ask('e1', { kind: 'next_agent', session_id: 'plan', work_item_id: ID,
      handoff: { kind: 'ended', flow_agent: 'start_work', report_written: false } });
    expect(stageRowView({ ...entryOf(ended, { flow_step: 'review', agent_step: 'fix_plan' }), asks: [card] }, ended, [])?.mode).toBe('resting');
  });
});
