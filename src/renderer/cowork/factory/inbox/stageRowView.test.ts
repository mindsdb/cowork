import { describe, expect, it } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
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
  it('has no row without an agent', () => {
    expect(stageRowView(entryOf(working), undefined, [])).toBeNull();
  });

  it('reads a running agent as working, with no steps', () => {
    const view = stageRowView(entryOf(working), working, []);
    expect(view).toMatchObject({ mode: 'working', step: 'code' });
    expect(marks(view)).toBeNull();
  });

  it("reads the agent's open question as asks, the current step as needs you, and prefers a question to a permission", () => {
    const waiting = agent('build', ID, { group: 'needs_you', state: 'needs_you', line_code: null });
    const permission = ask('a1', { kind: 'permission', session_id: 'build', work_item_id: ID });
    const question = ask('a2', { kind: 'question', session_id: 'build', work_item_id: ID, summary: 'Retry 3 or 5 times?' });
    const view = stageRowView({ ...entryOf(waiting), asks: [permission, question] }, waiting, []);
    expect(view).toMatchObject({ mode: 'asks', ask: { ask_id: 'a2' } });
    expect(marks(view)).toEqual(['plan:done', 'code:needs_you', 'sign_off:todo']);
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
    const view = stageRowView(entryOf(idle, { agent_step: 'sign_off' }), idle, events);
    expect(view?.mode).toBe('resting');
    expect(view && 'steps' in view && view.steps[2]).toEqual({ name: 'sign_off', mark: 'signed_off', at: events[1].at });
  });
});

describe('the steps', () => {
  it('counts the done run at the start of the line', () => {
    const steps = stageSteps(['reproduce', 'find_cause', 'plan_fix', 'fix', 'sign_off'], 'sign_off', null, true, 'current');
    expect(doneRun(steps)).toBe(4);
    expect(doneRun(stageSteps(['plan', 'code', 'sign_off'], 'plan', null, false, 'current'))).toBe(0);
  });
});
