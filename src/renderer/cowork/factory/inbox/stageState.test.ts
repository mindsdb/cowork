import { describe, expect, it } from 'vitest';
import type { AskProposal, FactoryAsk } from '../asks/types';
import type { WorkItemPart } from '../workItems';
import { agent, ask, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry, type InboxWorkItem } from './inboxModel';
import { stageRowView } from './stageRowView';
import { agentWork, stageState, stageWordKey, stepAnswered, stopApproved, waitsForReply, wasSentBack, workDot, workTone } from './stageState';

const ID = workItemUuid(12);

function entryOf(item: Partial<InboxWorkItem>, agents: InboxAgent[] = [], asks: FactoryAsk[] = []): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { work_kind: 'feature', flow_step: 'build', agent_step: 'code', session_ids: agents.map(row => row.session_id), ...item })],
    sessions: agents, open_asks: asks,
  }))[0];
}

const REDO: AskProposal = { harness: 'claude_code', effort: 'high', flow_agent: 'build', launch_mode: 'own_login', model: null,
  ultracode: false, start_line: 'Build it again.', proposed_by_session_id: null, proposed_by_name: null };

const FLOW = ['start_work', 'build', 'review'] as const;
const states = (entry: InboxEntry) => FLOW.map(stage => stageState(entry, stage));

const plan = agent('plan', ID, { flow_agent: 'start_work', group: 'idle', state: 'idle' });
const build = (fields: Partial<InboxAgent> = {}) => agent('build', ID, fields);
const idleBuild = build({ group: 'idle', state: 'idle' });
const REPLY = { question: 'Fix it here too?', cut: false, turn_index: 3, since: '2026-12-04T11:26:00Z' };
const own = (kind: FactoryAsk['kind'], fields: Partial<FactoryAsk> = {}) => ask('a1', { kind, session_id: 'build', work_item_id: ID, ...fields });
const nextReview = own('next_agent', { handoff: { kind: 'next', flow_agent: 'build', report_written: true } });

describe('a stage', () => {
  it('reads Plan and Build done once Build is signed off, before Review starts, with both agents Idle', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, idleBuild], [nextReview]))).toEqual(['done', 'done', 'not_started']);
  });

  it('reads finishing while the signed-off agent still runs its turn, such as to open its draft PR', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, build()]))[1]).toBe('finishing');
  });

  it('reads finishing while text is on its way to the signed-off agent', () => {
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, { ...idleBuild, text_on_its_way: true }]))[1]).toBe('finishing');
  });

  it.each<[string, Partial<InboxAgent>]>([
    ['a background task it left running', { state: 'waiting_outside', line_code: 'background_tasks', background_tasks: 1 }],
    ['a wakeup it set', { pending_wakeups: 1 }],
    ['its usage limit', { state: 'limit_reached' }],
  ])('reads finishing while the signed-off agent waits on %s, and done after it', (_what, waits) => {
    const signed = { done_stage_session: 'build' };
    expect(states(entryOf(signed, [plan, { ...idleBuild, ...waits }]))).toEqual(['done', 'finishing', 'not_started']);
    expect(states(entryOf(signed, [plan, idleBuild]))).toEqual(['done', 'done', 'not_started']);
  });

  it('reads done once its agent is signed off, whatever another agent of the stage does', () => {
    const earlier = agent('build-0', ID, { group: 'working', state: 'working' });
    expect(states(entryOf({ done_stage_session: 'build' }, [plan, earlier, idleBuild]))[1]).toBe('done');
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
    ['is between turns', { group: 'idle', state: 'idle' }, [], 'idle'],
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

  it.each(['ended', 'stopped', 'idle'] as const)("reads sent back where Build's work went back from Review, with Build's agent %s", group => {
    const sent = build({ group, state: group === 'ended' ? 'done' : group });
    const review = agent('review', ID, { flow_agent: 'review', group: 'ended', state: 'done' });
    const redo = ask('a1', { kind: 'next_agent', session_id: 'review', work_item_id: ID, proposal: REDO,
      handoff: { kind: 'next', flow_agent: 'review', report_written: true, sent_back: 'waits' } });
    const entry = entryOf({ flow_step: 'review', agent_step: 'sign_off' }, [plan, sent, review], [redo]);
    expect(states(entry)).toEqual(['done', 'sent_back', 'stopped']);
    expect([agentWork(sent, entry, [redo]), wasSentBack(sent, entry, [redo]), wasSentBack(review, entry, [redo])]).toEqual(['stopped', true, false]);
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
  const item = (fields: Partial<InboxWorkItem> = {}, agents: InboxAgent[] = [plan, idleBuild]) => entryOf(fields, agents);

  it.each<[string, Partial<InboxAgent>, string]>([
    ['writes its note', { state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }, 'working'],
    ['stops immediately', { group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume' }, 'stopped'],
    ['finishes its note', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' }, 'stopped'],
    ['stops without a note', { group: 'stopped', state: 'stopped', line_code: 'stopped_no_note', action_code: 'resume' }, 'stopped'],
  ])('shows its own state when it %s while its stage and Inbox still ask for sign-off', (_when, fields, work) => {
    for (const harness of ['claude_code', 'codex_tab'] as const) {
      const signer = build({ ...fields, harness });
      const signOff = own('sign_off', { harness, source: 'mcp', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
      const entry = entryOf({ agent_step: 'sign_off' }, [plan, signer], [signOff]);
      expect(agentWork(signer, entry, entry.asks)).toBe(work);
      expect(entry.standing).toBe('needs_you');
      expect(stageRowView(entry, signer, [])).toMatchObject({ mode: 'handoff', state: 'needs_you', ask: signOff });
    }
  });

  it('keeps other asks visible beside a sign-off, even once the agent wrote its note', () => {
    const pausing = build({ state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' });
    const paused = build({ group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    for (const kind of ['permission', 'question', 'skill_stop'] as const) {
      const entry = entryOf({}, [plan, paused], [own('sign_off'), own(kind, { ask_id: 'a2' })]);
      expect(agentWork(paused, entry, entry.asks)).toBe('needs_you');
      expect(agentWork(pausing, null, entry.asks)).toBe('needs_you');
    }
  });

  it('reads Idle with a cut-off request, which no agent waits on, and so do its stage and its work item', () => {
    const kept = own('kept_ask');
    const entry = entryOf({}, [plan, idleBuild], [kept]);
    expect([agentWork(idleBuild, entry, [kept]), stageState(entry, 'build'), entry.standing]).toEqual(['idle', 'idle', 'idle']);
    expect(entry.cutOff).toEqual([kept]);
  });

  it('that waits for a reply reads Idle, while its stage and its work item need the user for that reply', () => {
    const waits = { ...idleBuild, reply_wait: REPLY };
    const entry = entryOf({}, [plan, waits]);
    expect(agentWork(waits, entry, [])).toBe('idle');
    const state = stageState(entry, 'build');
    expect([state, entry.standing]).toEqual(['needs_you', 'needs_you']);
    expect(stageWordKey(state, waitsForReply(entry, 'build', state))).toBe('row.waitingForReply');
    expect(stageRowView(entry, waits, [])).toMatchObject({ mode: 'reply', state: 'needs_you', reply: true });
    /* A cut-off request beside it hides nothing, and a live ask says more than the reply. */
    expect(stageRowView(entryOf({}, [plan, waits], [own('kept_ask')]), waits, [])).toMatchObject({ mode: 'reply' });
    const asked = entryOf({}, [plan, waits], [own('question')]);
    expect(stageRowView(asked, waits, [])).toMatchObject({ mode: 'asks', reply: false });
    expect(stageWordKey('needs_you', waitsForReply(asked, 'build', 'needs_you'))).toBe(stageWordKey('needs_you', false));
  });

  it.each<[Partial<InboxAgent>]>([
    [{ group: 'working', state: 'working', line_code: 'working' }],
    [{ harness: 'codex_engine', group: 'stopped', state: 'stopped', line_code: 'stopped' }],
    [{ harness: 'anton', group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }],
    [{ harness: 'codex_tab', group: 'stopped', state: 'stopped', line_code: 'not_back', action_code: 'resume' }],
    [{ group: 'needs_you', state: 'needs_you', line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now' }],
  ])('keeps the sign-off visible outside a hosted pause or stop (%o)', fields => {
    const signer = build(fields);
    const entry = entryOf({}, [plan, signer], [own('sign_off')]);
    expect(agentWork(signer, entry, entry.asks)).toBe('needs_you');
  });

  it('reads Done while idle once its stage is, and Idle before that', () => {
    expect(agentWork(plan, item(), [])).toBe('done');
    expect(agentWork(idleBuild, item({ done_stage_session: 'build' }), [])).toBe('done');
    expect(agentWork(idleBuild, item(), [])).toBe('idle');
  });

  it.each<[string, Partial<InboxWorkItem>]>([
    ['while the newest one works', {}],
    ['once the newest one is signed off', { done_stage_session: 'build-2' }],
    ['once the work item moved past the stage', { flow_step: 'review', agent_step: 'provisional' }],
    ['once the work item is done', { state: 'done' }],
  ])("reads an earlier attempt Idle while it is, and Stopped once it ended, %s", (_when, fields) => {
    const newest = agent('build-2', ID, { group: 'ended', state: 'done' });
    for (const [earlier, work] of [[idleBuild, 'idle'], [build({ group: 'ended', state: 'done' }), 'stopped']] as const) {
      expect(agentWork(earlier, item(fields, [plan, earlier, newest]), [])).toBe(work);
    }
    expect(agentWork(newest, item(fields, [plan, idleBuild, newest]), [])).toBe(Object.keys(fields).length ? 'done' : 'stopped');
  });

  it('reads Done once it ended only when its stage is done', () => {
    const ended = build({ group: 'ended', state: 'done' });
    const read = (fields: Partial<InboxWorkItem>, asks: FactoryAsk[] = []) => agentWork(ended, item(fields, [plan, ended]), asks);
    expect(read({ done_stage_session: 'build' })).toBe('done');
    expect(read({})).toBe('stopped');
    expect(read({}, [own('next_agent', { handoff: { kind: 'ended', flow_agent: 'build', report_written: false } })])).toBe('stopped');
  });

  it.each<[string, Partial<InboxAgent>, string]>([
    ['a Stop ended', { state: 'stopped', line_code: 'stopped' }, 'done'],
    ['wrote its note', { state: 'stopped', line_code: 'stopped_wrote_note' }, 'stopped'],
    ['was interrupted', { state: 'interrupted', line_code: 'interrupted' }, 'stopped'],
  ])('that %s reads %o as %s once its stage is signed off, and Stopped before that', (_how, fields, signedOff) => {
    const rested = build({ group: 'stopped', ...fields });
    expect(agentWork(rested, item({ done_stage_session: 'build' }, [plan, rested]), [])).toBe(signedOff);
    expect(agentWork(rested, item({}, [plan, rested]), [])).toBe('stopped');
  });

  it.each<[string, Partial<InboxAgent>]>([
    ['its own wakeup', { pending_wakeups: 1 }], ['text on its way to it', { text_on_its_way: true }],
  ])('reads Working while it waits for %s, as its stage does', (_what, fields) => {
    const waits = build({ group: 'idle', state: 'idle', ...fields });
    const entry = entryOf({}, [plan, waits]);
    expect([agentWork(waits, entry, []), stageState(entry, 'build'), entry.standing]).toEqual(['working', 'working', 'in_progress']);
  });

  it('keeps the work item In progress while it waits outside Cowork, since it reads Working', () => {
    const outside = build({ group: 'idle', state: 'waiting_outside' });
    const entry = entryOf({}, [plan, outside]);
    expect([agentWork(outside, entry, []), entry.standing]).toEqual(['working', 'in_progress']);
  });

  it.each<[string, Partial<InboxAgent>, FactoryAsk]>([
    ['the unsigned work of an agent that ended', { group: 'ended', state: 'done' }, own('sign_off')],
    ['a question on a page of an agent at rest', { group: 'idle', state: 'idle' }, own('question', { page_id: 'p1' })],
  ])('and its stage both read Needs you for %s', (_what, fields, open) => {
    const asker = build(fields);
    const entry = entryOf({}, [plan, asker], [open]);
    expect([agentWork(asker, entry, [open]), stageState(entry, 'build')]).toEqual(['needs_you', 'needs_you']);
  });

  it('and its stage both read Working while it works on past a question on its page', () => {
    const open = own('question', { page_id: 'p1' });
    const entry = entryOf({}, [plan, build()], [open]);
    expect([agentWork(build(), entry, [open]), stageState(entry, 'build')]).toEqual(['working', 'working']);
  });

  it('reads Needs you while its own ask holds it, not for a next agent it offers', () => {
    expect(agentWork(idleBuild, item(), [own('sign_off')])).toBe('needs_you');
    expect(agentWork(idleBuild, item({ done_stage_session: 'build' }), [nextReview])).toBe('done');
  });

  it("reads a part's agent by its part, not by the stage", () => {
    const part = { label: 'a', behavior: 'b', repository_ids: [], low_hours: 1, high_hours: 2, session_id: 'build-a', branch: null,
      ticket_ref: null, state: 'running', agent_step: null, failure: null } satisfies WorkItemPart;
    const worker = agent('build-a', ID, { part_label: 'a', group: 'idle', state: 'idle' });
    expect(agentWork(worker, item({ parts: [part] }), [])).toBe('idle');
    expect(agentWork(worker, item({ parts: [{ ...part, state: 'done' }] }), [])).toBe('done');
  });

  it("reads Working while the user's answer is on its way to it, and only on the current stage", () => {
    expect(agentWork(idleBuild, item({ handoff_under_way: true }), [])).toBe('working');
    expect(agentWork(plan, item({ handoff_under_way: true }), [])).toBe('done');
    expect(agentWork(build({ group: 'stopped', state: 'stopped' }), item({ handoff_under_way: true }), [])).toBe('stopped');
    const newest = agent('build-2', ID, { group: 'idle', state: 'idle' });
    const both = item({ handoff_under_way: true }, [plan, idleBuild, newest]);
    expect([agentWork(idleBuild, both, []), agentWork(newest, both, [])]).toEqual(['idle', 'working']);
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
