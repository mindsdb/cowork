import { describe, expect, it } from 'vitest';
import type { WorkItemPart } from '../workItems';
import { agent, ask, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, countUpdates, withLatestProgress, type InboxSnapshot } from './inboxModel';

function part(label: string, state: WorkItemPart['state']): WorkItemPart {
  return {
    label, behavior: 'Behavior ' + label, repository_ids: [], low_hours: 1, high_hours: 2, session_id: null,
    branch: null, ticket_ref: null, state, agent_step: null, failure: null,
  };
}

function progress(state: InboxSnapshot) {
  return buildEntries(state)[0].progress;
}

const states = (state: InboxSnapshot) => progress(state).segments.map(segment => segment.state);
const agents = (state: InboxSnapshot) => progress(state).segments.map(segment => segment.agent);

describe('the bar', () => {
  it('shows a day-one work item on Plan with the first of three segments working', () => {
    const day1 = snapshot({
      work_items: [workItem(12, { flow_step: 'start_work', agent_step: null, session_ids: ['s1'] })],
      sessions: [agent('s1', workItemUuid(12), { name: 'Start work', flow_agent: 'start_work' })],
    });
    expect(agents(day1)).toEqual(['start_work', 'build', 'review']);
    expect(states(day1)).toEqual(['working', 'not_started', 'not_started']);
    expect(progress(day1)).toMatchObject({ agent: 'start_work', step: null, parts: null });
  });

  it("reads Plan done and Build waiting on the user while Build's plan waits", () => {
    const plan = snapshot({
      work_items: [workItem(12, { flow_step: 'build', agent_step: 'plan', session_ids: ['s1', 'b1'] })],
      sessions: [
        agent('s1', workItemUuid(12), { name: 'Start work', flow_agent: 'start_work', state: 'done', group: 'ended' }),
        agent('b1', workItemUuid(12), { state: 'idle', group: 'idle' }),
      ],
      open_asks: [ask('plan', { kind: 'plan_review', session_id: 'b1' })],
    });
    expect(states(plan)).toEqual(['done', 'needs_you', 'not_started']);
    expect(progress(plan)).toMatchObject({ agent: 'build', step: 'plan' });
  });

  it("names no step once the user's sign-off finished it, while the agent asks to push", () => {
    const push = snapshot({
      work_items: [workItem(12, { flow_step: 'build', agent_step: 'sign_off', done_stage_session: 'b1', session_ids: ['b1'] })],
      sessions: [agent('b1', workItemUuid(12), { state: 'needs_you', group: 'needs_you' })],
      open_asks: [ask('push', { kind: 'permission', session_id: 'b1' })],
    });
    expect(states(push)).toEqual(['done', 'needs_you', 'not_started']);
    expect(progress(push)).toMatchObject({ agent: 'build', step: null });
  });

  it('reads finishing while the signed-off agent still runs its turn', () => {
    const turn = snapshot({
      work_items: [workItem(12, { flow_step: 'build', agent_step: 'code', done_stage_session: 'b1', session_ids: ['b1'] })],
      sessions: [agent('b1', workItemUuid(12))],
    });
    expect(states(turn)).toEqual(['done', 'finishing', 'not_started']);
  });

  it('reads needs you while the current agent waits on a prompt in its terminal, with no ask', () => {
    const trust = snapshot({
      work_items: [workItem(1, { session_ids: ['b1'] })],
      sessions: [agent('b1', workItemUuid(1), { state: 'waiting_on_trust', group: 'needs_you' })],
    });
    expect(states(trust)).toEqual(['done', 'needs_you', 'not_started']);
  });

  it('draws three segments for a Feature, two for a General, one for a PR review, and Debug in the middle for a Debug', () => {
    const kinds = snapshot({
      work_items: [
        workItem(1, { work_kind: 'feature', flow_step: 'start_work' }),
        workItem(2, { work_kind: 'general', flow_step: 'answer' }),
        workItem(3, { work_kind: 'pr_review', flow_step: 'pr_review' }),
        workItem(4, { work_kind: 'debug', flow_step: 'debug' }),
      ],
    });
    const [feature, general, review, debug] = buildEntries(kinds).map(entry => entry.progress.segments.map(s => s.agent));
    expect(feature).toEqual(['start_work', 'build', 'review']);
    expect(general).toEqual(['start_work', 'answer']);
    expect(review).toEqual(['pr_review']);
    expect(debug).toEqual(['start_work', 'debug', 'review']);
  });

  it('reads all three done once Review is signed off', () => {
    const done = snapshot({
      work_items: [workItem(1, { flow_step: 'review', agent_step: 'sign_off', session_ids: ['r1'], done_stage_session: 'r1' })],
      sessions: [agent('r1', workItemUuid(1), { name: 'Review', flow_agent: 'review', state: 'done', group: 'ended' })],
    });
    expect(states(done)).toEqual(['done', 'done', 'done']);
  });

  it('reads all done on a done work item whose agents the snapshot no longer lists', () => {
    const closed = snapshot({ work_items: [workItem(1, { state: 'done', flow_step: 'review', agent_step: 'done' })] });
    expect(states(closed)).toEqual(['done', 'done', 'done']);
  });

  it('reads a stopped current agent as stopped', () => {
    const idle = snapshot({
      work_items: [workItem(1, { work_kind: 'debug', flow_step: 'debug', agent_step: 'find_cause', session_ids: ['d1'] })],
      sessions: [agent('d1', workItemUuid(1), { name: 'Debug', flow_agent: 'debug', state: 'stopped', group: 'stopped' })],
    });
    expect(states(idle)).toEqual(['done', 'stopped', 'not_started']);
  });

  it("reads the newest agent of a step, so a rerun that runs isn't done", () => {
    const rerun = snapshot({
      work_items: [workItem(1, { session_ids: ['b1', 'b2'] })],
      sessions: [
        agent('b1', workItemUuid(1), { state: 'done', group: 'ended' }),
        agent('b2', workItemUuid(1), { state: 'idle', group: 'idle' }),
      ],
    });
    expect(states(rerun)).toEqual(['done', 'idle', 'not_started']);
  });

  it('draws Plan alone for a work item started with no kind, in its current state', () => {
    const noKind = snapshot({
      work_items: [
        workItem(1, { work_kind: null, flow_step: 'start_work', agent_step: null, session_ids: ['s1'] }),
        workItem(2, { work_kind: null, flow_step: 'start_work', agent_step: null, session_ids: ['s2'] }),
      ],
      sessions: [
        agent('s1', workItemUuid(1), { name: 'Start work', flow_agent: 'start_work' }),
        agent('s2', workItemUuid(2), { name: 'Start work', flow_agent: 'start_work', state: 'needs_you', group: 'needs_you' }),
      ],
    });
    const progressOf = (n: number) => buildEntries(noKind).find(entry => entry.item.id === workItemUuid(n))!.progress;
    const [running, waiting] = [progressOf(1), progressOf(2)];
    expect(running).toMatchObject({ segments: [{ agent: 'start_work', state: 'working' }], agent: 'start_work' });
    expect(waiting.segments).toEqual([{ agent: 'start_work', state: 'needs_you' }]);
  });

  it('shows no bar for a to-do, a draft that has not started, a work item with no kind, or a step outside its kind', () => {
    const none = snapshot({
      work_items: [
        workItem(1, { item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, work_kind: null }),
        workItem(2, { state: 'draft', flow_step: 'start_work', agent_step: null }),
        workItem(3, { work_kind: null }),
        workItem(4, { work_kind: 'general', flow_step: 'build' }),
        workItem(5, { state: 'draft', work_kind: null, flow_step: 'start_work', agent_step: null }),
      ],
    });
    expect(buildEntries(none).map(entry => entry.progress.segments)).toEqual([[], [], [], [], []]);
  });
});

describe('the label', () => {
  it("names a draft's first agent from its kind, though the sidecar creates every draft on Plan", () => {
    const drafts = snapshot({
      work_items: [
        workItem(1, { state: 'draft', work_kind: 'pr_review', flow_step: 'start_work', agent_step: null }),
        workItem(2, { state: 'draft', work_kind: 'feature', flow_step: 'start_work', agent_step: null }),
        workItem(3, { state: 'draft', work_kind: null, flow_step: 'start_work', agent_step: null }),
        workItem(4, { item_type: 'todo', state: 'draft', work_kind: 'pr_review', flow_step: null, agent_step: null }),
      ],
    });
    expect(buildEntries(drafts).map(entry => entry.progress.agent)).toEqual(['pr_review', 'start_work', 'start_work', null]);
  });

  it("names the work item's flow step once its first agent starts", () => {
    const started = snapshot({ work_items: [workItem(1, { work_kind: 'pr_review', flow_step: 'pr_review', agent_step: 'review' })] });
    expect(progress(started)).toMatchObject({ agent: 'pr_review', step: 'review' });
  });
});

describe('the parts count', () => {
  it('counts done and merged parts over every part, a dropped one included, while Build runs them', () => {
    const running = snapshot({ work_items: [workItem(1, { agent_step: 'code', parts: [part('a', 'done'), part('b', 'running')] })] });
    expect(progress(running).parts).toEqual({ done: 1, failed: 0, total: 2 });
    const dropped = snapshot({ work_items: [workItem(1, { agent_step: 'code', parts: [part('a', 'merged'), part('b', 'dropped')] })] });
    expect(progress(dropped).parts).toEqual({ done: 1, failed: 0, total: 2 });
  });

  it('counts a failed part', () => {
    const failed = snapshot({ work_items: [workItem(1, { agent_step: 'code', parts: [part('a', 'done'), part('b', 'failed')] })] });
    expect(progress(failed).parts).toEqual({ done: 1, failed: 1, total: 2 });
  });

  it('shows no count with no parts, or once Review has the work item', () => {
    expect(progress(snapshot({ work_items: [workItem(1, { agent_step: 'code' })] })).parts).toBeNull();
    const review = snapshot({ work_items: [workItem(1, { flow_step: 'review', parts: [part('a', 'merged')] })] });
    expect(progress(review).parts).toBeNull();
  });
});

describe('a held list', () => {
  const at = (step: string, extra: Partial<InboxSnapshot> = {}) => snapshot({
    work_items: [workItem(1, { agent_step: step, session_ids: ['b1'] }), workItem(2, { session_ids: ['b2'] })],
    sessions: [agent('b1', workItemUuid(1)), agent('b2', workItemUuid(2))],
    ...extra,
  });

  it("takes each held row's progress from the latest snapshot and counts no update for it", () => {
    const held = buildEntries(at('plan'));
    const latest = buildEntries(at('code'));
    expect(countUpdates(held, latest)).toBe(0);
    const shown = withLatestProgress(held, latest);
    expect(shown.map(entry => entry.item.id)).toEqual([workItemUuid(1), workItemUuid(2)]);
    expect(shown[0].progress.step).toBe('code');
    expect(shown[0].item.agent_step).toBe('plan');
  });

  it('still counts a change that moves a row, and keeps the held row where it was', () => {
    const held = buildEntries(at('plan'));
    const latest = buildEntries(at('plan', { open_asks: [ask('q', { kind: 'question', session_id: 'b1' })] }));
    expect(countUpdates(held, latest)).toBe(1);
    const [first] = withLatestProgress(held, latest);
    expect(first.standing).toBe('in_progress');
    expect(first.progress.segments[1].state).toBe('needs_you');
  });
});
