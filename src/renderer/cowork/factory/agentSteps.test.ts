import { describe, expect, it } from 'vitest';
import { FLOW_AGENTS, type WorkItemEvent } from '../../../shared/factory-contract';
import { answeredSkillStops, shownStep, stepsFor } from './agentSteps';
import { ask, minutesAgo } from './inbox/inboxFixtures';

describe("each flow agent's steps", () => {
  it.each([
    ['start_work', null, ['draft', 'ticket_draft', 'sign_off', 'create_ticket']],
    ['start_work', 'general', ['draft', 'ticket_draft', 'sign_off']],
    ['build', 'feature', ['plan', 'code', 'sign_off']],
    ['review', 'feature', ['fix_plan', 'push_fixes', 'sign_off']],
    ['review', 'debug', ['verify', 'fix_plan', 'push_fixes', 'sign_off']],
    ['debug', 'debug', ['reproduce', 'find_cause', 'plan_fix', 'fix', 'sign_off']],
    ['answer', 'general', ['answer']],
    ['pr_review', 'pr_review', ['read_ask', 'review', 'reconcile', 'draft_comments', 'sign_off', 'post']],
  ] as const)('lists %s on a %s work item with no Picks step', (agent, kind, steps) => {
    expect(stepsFor(agent, kind)).toEqual(steps);
  });

  it('removes the ticket action if Plan picks General after its skill steps were pinned', () => {
    const pinned = [{ id: 'design', label: 'Design', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' },
      { id: 'create_ticket', label: null, kind: 'stop' }] as const;
    expect(stepsFor('start_work', 'general', pinned)).toEqual(['design', 'sign_off']);
    expect(stepsFor('start_work', 'feature', pinned)).toEqual(['design', 'sign_off', 'create_ticket']);
  });

  it('lists no Picks step for any agent', () => {
    for (const agent of FLOW_AGENTS) for (const kind of [null, 'general', 'debug'] as const) expect(stepsFor(agent, kind)).not.toContain('picks');
  });
});

describe('the stops the user approved', () => {
  const event = (seq: number, kind: string, data: Record<string, unknown>, session = 'plan-2'): WorkItemEvent => ({
    seq, kind, at: minutesAgo(20 - seq), session_id: session, work_item_id: null, harness: null, source: 'sidecar', data });
  const opened = (seq: number, step: string, session?: string) =>
    event(seq, 'ask.opened', { kind: 'skill_stop', ask_id: 'ask-' + seq, skill_step_id: step }, session);

  it('count one approved in the attempt this session continues, whose events name another session', () => {
    const history = [opened(1, 'design', 'plan-1'), event(2, 'ask.answered', { ask_id: 'ask-1', decision: 'continue_step' }, 'plan-1')];
    expect([...answeredSkillStops(history, 'plan-2')]).toEqual([]);
    expect([...answeredSkillStops(history, 'plan-2', [], ['design'])]).toEqual([['design', null]]);
  });

  it('hold on the snapshot’s word while the history still ends at the question', () => {
    expect([...answeredSkillStops([opened(3, 'design')], 'plan-2', [], ['design', 'risks'])]).toEqual([['design', null], ['risks', null]]);
    expect([...answeredSkillStops([opened(3, 'design')], 'plan-2')]).toEqual([]);
  });

  it('wait again while this session has the same stop open', () => {
    const open = ask('ask-3', { kind: 'skill_stop', skill_step_id: 'design', session_id: 'plan-2', opened_seq: 3 });
    expect([...answeredSkillStops([], 'plan-2', [open], ['design'])]).toEqual([]);
    expect([...answeredSkillStops([opened(3, 'design')], 'plan-2', [open], ['design'])]).toEqual([]);
    /* An ask whose place in the history is unknown still waits. */
    expect([...answeredSkillStops([], 'plan-2', [{ ...open, opened_seq: undefined }], ['design'])]).toEqual([]);
  });
});

describe('a stored step that no agent has now', () => {
  it.each([
    ['start_work', 'feature', 'draft'],
    ['start_work', 'general', 'draft'],
    ['build', 'feature', 'plan'],
    ['review', 'feature', 'fix_plan'],
    ['review', 'debug', 'verify'],
    ['debug', 'debug', 'reproduce'],
    ['answer', 'general', 'answer'],
    ['pr_review', 'pr_review', 'read_ask'],
  ] as const)("shows as %s's first step on a %s work item", (agent, kind, first) => {
    expect(shownStep(agent, kind, 'picks')).toBe(first);
  });

  it('shows as no step for an agent with no steps, or none named, and leaves every other step as stored', () => {
    expect(shownStep('coordinator', null, 'picks')).toBeNull();
    expect(shownStep(null, null, 'picks')).toBeNull();
    expect(shownStep('build', 'feature', 'code')).toBe('code');
    expect(shownStep('build', 'feature', null)).toBeNull();
  });

  it("shows Review's old last step as its Sign-off, where Review ends now", () => {
    expect(shownStep('review', 'feature', 'ask_for_reviews')).toBe('sign_off');
    const pinned = [['fix_plan', 'stop'], ['push_fixes', 'work'], ['sign_off', 'stop'], ['ask_for_reviews', 'stop']] as const;
    expect(stepsFor('review', 'feature', pinned.map(([id, kind]) => ({ id, label: null, kind })))).toEqual(['fix_plan', 'push_fixes', 'sign_off']);
  });
});
