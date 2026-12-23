import { describe, expect, it } from 'vitest';
import type { FactoryAsk } from '../asks/types';
import type { WorkItemPart } from '../workItems';
import { agent, ask, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry, type InboxWorkItem } from './inboxModel';
import { agentWork, stageState, stepAnswered, stopApproved, workDot, workTone } from './stageState';

const ID = workItemUuid(12);

function entryOf(item: Partial<InboxWorkItem>, agents: InboxAgent[] = [], asks: FactoryAsk[] = []): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { work_kind: 'feature', flow_step: 'build', agent_step: 'code', session_ids: agents.map(row => row.session_id), ...item })],
    sessions: agents, open_asks: asks,
  }))[0];
}

const FLOW = ['start_work', 'build', 'review'] as const;
const states = (entry: InboxEntry) => FLOW.map(stage => stageState(entry, stage));

const plan = agent('plan', ID, { flow_agent: 'start_work', group: 'idle', state: 'idle' });
const build = (fields: Partial<InboxAgent> = {}) => agent('build', ID, fields);
const idleBuild = build({ group: 'idle', state: 'idle' });
const own = (kind: FactoryAsk['kind'], fields: Partial<FactoryAsk> = {}) => ask('a1', { kind, session_id: 'build', work_item_id: ID, ...fields });
const nextReview = own('next_agent', { handoff: { kind: 'next', flow_agent: 'build', report_written: true } });

describe('a stage', () => {
  it('reads Plan and Build done once Build is signed off, before Review starts, with both agents Idle', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, idleBuild], [nextReview]))).toEqual(['done', 'done', 'not_started']);
  });

  it('reads done while the signed-off agent still opens its draft PR', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, build()]))[1]).toBe('done');
  });

  it('reads needs you when the signed-off agent asks something', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, build()], [own('permission')]))[1]).toBe('needs_you');
  });

  it.each<[string, Partial<InboxAgent>, FactoryAsk[], string]>([
    ['works', {}, [], 'working'],
    ['waits outside Cowork', { group: 'idle', state: 'waiting_outside' }, [], 'working'],
    ['is at its usage limit', { group: 'working', state: 'limit_reached' }, [], 'working'],
    ['waits at a prompt in its terminal', { group: 'needs_you', state: 'waiting_on_trust' }, [], 'needs_you'],
    ['sits idle under its sign-off', { group: 'idle', state: 'idle' }, [own('sign_off')], 'needs_you'],
    ['sits idle at a stop its skill declares', { group: 'idle', state: 'idle' }, [own('skill_stop', { skill_step_id: 'ux' })], 'needs_you'],
    ['ended its turn partway', { group: 'idle', state: 'idle' }, [], 'stopped'],
    ['stopped', { group: 'stopped', state: 'stopped' }, [], 'stopped'],
    ['failed and is filed as ended', { group: 'ended', state: 'failed' }, [], 'stopped'],
    ['failed', { group: 'stopped', state: 'failed' }, [], 'stopped'],
    ['ended without a hand-off', { group: 'ended', state: 'done' },
      [own('next_agent', { handoff: { kind: 'ended', flow_agent: 'build', report_written: false } })], 'stopped'],
    ['was sent back, with its redo waiting on Start', { group: 'stopped', state: 'stopped' },
      [own('next_agent', { handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' } })], 'sent_back'],
  ])('that is not signed off and whose agent %s', (_what, fields, asks, state) => {
    expect(states(entryOf({}, [plan, build(fields)], asks))).toEqual(['done', state, 'not_started']);
  });

  it('reads working while its hand-off is under way', () => {
    expect(states(entryOf({ handoff_under_way: true }, [plan, idleBuild]))[1]).toBe('working');
  });

  it('reads done for every stage of a closed work item, whatever its agents do', () => {
    expect(states(entryOf({ state: 'done' }, [plan, idleBuild]))).toEqual(['done', 'done', 'done']);
  });
});

describe('the step the work item still names', () => {
  const steps: InboxAgent['stage_steps'] = [
    { id: 'code', label: null, kind: 'work' }, { id: 'ux', label: 'Design', kind: 'stop' }, { id: 'risks', label: 'Risks', kind: 'work' },
    { id: 'sign_off', label: null, kind: 'stop' },
  ];
  const at = (step: string, item: Partial<InboxWorkItem>, fields: Partial<InboxAgent>, asks: FactoryAsk[] = []) =>
    stepAnswered(entryOf({ agent_step: step, ...item }, [plan, build({ stage_steps: steps, ...fields })], asks));
  const idle = { group: 'idle', state: 'idle' } as const;

  it("is behind a signed-off stage's Sign-off, even while its agent asks to push", () => {
    expect(at('sign_off', { done_stage_session: 'build' }, {}, [own('permission')])).toBe(true);
    expect(at('sign_off', {}, idle, [own('sign_off')])).toBe(false);
  });

  it('is behind a declared stop only once the user approved it, whatever its agent does', () => {
    expect(at('ux', {}, idle, [own('skill_stop', { skill_step_id: 'ux' })])).toBe(false);
    for (const fields of [idle, {}, { group: 'stopped', state: 'stopped' }, { group: 'ended', state: 'done' }] as const) {
      expect(at('ux', {}, { ...fields, approved_stops: ['ux'] })).toBe(true);
      /* An agent that the user stopped and resumed there runs with no open ask. */
      expect(at('ux', {}, fields)).toBe(false);
    }
    expect(at('risks', {}, { approved_stops: ['ux'] })).toBe(false);
  });

  it('is behind a declared stop the user approved while its agent waits on another ask', () => {
    const asking = { group: 'needs_you', state: 'needs_you' } as const;
    expect(at('ux', {}, { ...asking, approved_stops: ['ux'] }, [own('permission')])).toBe(true);
    expect(at('ux', {}, asking, [own('permission'), own('skill_stop', { skill_step_id: 'ux' })])).toBe(false);
  });
});

describe('a stop with its history read', () => {
  const row = build({ stage_steps: [{ id: 'ux', label: 'Design', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' }] });

  it('is approved only when the history says so, whatever its agent does', () => {
    expect(stopApproved(row, 'ux', new Map())).toBe(false);
    expect(stopApproved(row, 'ux', new Map([['ux', null]]))).toBe(true);
    expect(stopApproved({ ...row, group: 'ended', state: 'done' }, 'ux', new Map([['ux', null]]))).toBe(true);
  });

  it("never covers one of Factory's own stops", () => {
    expect(stopApproved(row, 'sign_off', new Map([['sign_off', null]]))).toBe(false);
    expect(stopApproved({ ...row, approved_stops: ['sign_off'] }, 'sign_off')).toBe(false);
  });
});

describe('an agent', () => {
  const item = (fields: Partial<InboxWorkItem> = {}) => entryOf(fields, [plan, idleBuild]).item;

  it('reads Done while idle once its stage is, and Stopped before that', () => {
    expect(agentWork(plan, item(), [])).toBe('done');
    expect(agentWork(idleBuild, item({ done_stage_session: 'build' }), [])).toBe('done');
    expect(agentWork(idleBuild, item(), [])).toBe('stopped');
  });

  it("reads an earlier attempt of the current stage Stopped when the newest one was signed off", () => {
    expect(agentWork(idleBuild, item({ done_stage_session: 'build-2' }), [])).toBe('stopped');
  });

  it('reads Done once it ended, and Stopped when it ended without a hand-off', () => {
    const ended = build({ group: 'ended', state: 'done' });
    expect(agentWork(ended, item(), [])).toBe('done');
    expect(agentWork(ended, item(), [own('next_agent', { handoff: { kind: 'ended', flow_agent: 'build', report_written: false } })])).toBe('stopped');
  });

  it('reads Needs you while its own ask holds it, not for a next agent it offers or an ask left by one that ended', () => {
    expect(agentWork(idleBuild, item(), [own('sign_off')])).toBe('needs_you');
    expect(agentWork(idleBuild, item({ done_stage_session: 'build' }), [nextReview])).toBe('done');
    expect(agentWork(build({ group: 'ended', state: 'done' }), item(), [own('sign_off')])).toBe('done');
  });

  it("reads a part's agent by its part, not by the stage", () => {
    const part = { label: 'a', behavior: 'b', repository_ids: [], low_hours: 1, high_hours: 2, session_id: 'build-a', branch: null,
      ticket_ref: null, state: 'running', agent_step: null, failure: null } satisfies WorkItemPart;
    const worker = agent('build-a', ID, { part_label: 'a', group: 'idle', state: 'idle' });
    expect(agentWork(worker, item({ parts: [part] }), [])).toBe('stopped');
    expect(agentWork(worker, item({ parts: [{ ...part, state: 'done' }] }), [])).toBe('done');
  });

  it("reads Working while the user's answer is on its way to it, and only on the current stage", () => {
    expect(agentWork(idleBuild, item({ handoff_under_way: true }), [])).toBe('working');
    expect(agentWork(plan, item({ handoff_under_way: true }), [])).toBe('done');
    expect(agentWork(build({ group: 'stopped', state: 'stopped' }), item({ handoff_under_way: true }), [])).toBe('stopped');
  });

  it('keeps Idle for the coordinator, which runs no stage', () => {
    expect(agentWork(agent('c', null, { flow_agent: 'coordinator', group: 'idle', state: 'idle' }), null, [])).toBe('idle');
  });

  it("keeps a failed agent's red dot and tone under the word Stopped", () => {
    const failed = build({ group: 'stopped', state: 'failed' });
    expect(agentWork(failed, item(), [])).toBe('stopped');
    expect([workDot('stopped', failed), workTone('stopped', failed)]).toEqual(['failed', 'danger']);
    expect([workDot('stopped'), workTone('stopped')]).toEqual(['stopped', 'muted']);
  });
});
