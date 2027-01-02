import { describe, expect, it } from 'vitest';
import { WORK_KINDS } from '../../../shared/factory-contract';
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

  /* Fix my PR's one agent writes code, as Build does. */
  it('gives Fix my PR an agent that writes code', () => {
    const [agent] = flowFor('pr_fix');
    expect(writesCode(agent)).toBe(true);
  });
});
