import { describe, expect, it } from 'vitest';
import { WORK_KINDS } from '../../../shared/factory-contract';
import { claudeRecommendation } from '../../../shared/factory-permission';
import { writesCode } from '../../../shared/factory-worktree';
import { flowFor } from './flow';

describe('flowFor', () => {
  it.each([
    ['pr_fix', ['review']],
    ['pr_review', ['pr_review']],
    ['general', ['start_work', 'answer']],
    ['debug', ['start_work', 'debug', 'review']],
    ['feature', ['start_work', 'build', 'review']],
    [null, ['start_work']],
  ] as const)('runs %s as %j', (kind, agents) => {
    expect(flowFor(kind)).toEqual(agents);
  });

  it('gives every kind at least one agent', () => {
    for (const kind of WORK_KINDS) expect(flowFor(kind).length).toBeGreaterThan(0);
  });

  /* Fix my PR's one agent writes code, so it gets the writers' permission:
     plan first, then accept edits after the user's go on its plan. */
  it("gives Fix my PR's agent the writers' permission", () => {
    const [agent] = flowFor('pr_fix');
    expect(writesCode(agent)).toBe(true);
    expect(claudeRecommendation(agent)).toEqual({ harness: 'claude_code', start: 'plan', afterPlanGo: 'default' });
    expect(claudeRecommendation(agent)).toEqual(claudeRecommendation('build'));
  });
});
