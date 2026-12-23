import { describe, expect, it } from 'vitest';
import { FLOW_AGENTS } from '../../../shared/factory-contract';
import { shownStep, stepsFor } from './agentSteps';

describe("each flow agent's steps", () => {
  it.each([
    ['start_work', null, ['draft', 'ticket_draft', 'sign_off', 'create_ticket']],
    ['start_work', 'general', ['draft', 'ticket_draft', 'sign_off']],
    ['build', 'feature', ['plan', 'code', 'sign_off']],
    ['review', 'feature', ['fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']],
    ['review', 'debug', ['verify', 'fix_plan', 'push_fixes', 'sign_off', 'ask_for_reviews']],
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

describe('a stored picks step', () => {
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
});
