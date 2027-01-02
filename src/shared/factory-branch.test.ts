import { describe, expect, it } from 'vitest';
import { FLOW_AGENTS, WORK_KINDS } from './factory-contract';
import { BRANCH_PHASES, branchRefusalHoldsStart, makesBranch, NO_REPOSITORY_REASONS, parseBranchRunAnswer, type BranchRefusal } from './factory-branch';

describe('makesBranch', () => {
  it.each(WORK_KINDS)('takes a branch for Build and Debug on %s', kind => {
    expect(makesBranch('build', kind)).toBe(true);
    expect(makesBranch('debug', kind)).toBe(true);
  });

  it("takes the PR's branch for Review on Fix my PR alone", () => {
    for (const kind of WORK_KINDS) expect(makesBranch('review', kind)).toBe(kind === 'pr_fix');
    expect(makesBranch('review', null)).toBe(false);
    expect(makesBranch('review', undefined)).toBe(false);
  });

  it('takes none for an agent that writes no branch, whatever the kind', () => {
    for (const agent of FLOW_AGENTS.filter(agent => !['build', 'debug', 'review'].includes(agent))) {
      for (const kind of [...WORK_KINDS, null]) expect(makesBranch(agent, kind)).toBe(false);
    }
  });
});

describe('branchRefusalHoldsStart', () => {
  it.each(['branch_taken', 'branch_checked_out', 'branch_diverged', 'repository_missing'] as const)('holds Start on %s', error => {
    expect(branchRefusalHoldsStart({ error, repositories: [] })).toBe(true);
  });

  it.each(NO_REPOSITORY_REASONS)('holds Start on %s', error => {
    expect(branchRefusalHoldsStart({ error })).toBe(true);
  });

  it.each([{ error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'x' }] }, { error: 'unavailable' }] as BranchRefusal[])(
    'leaves Start on for %j', refusal => {
      expect(branchRefusalHoldsStart(refusal)).toBe(false);
    });
});

describe('parseBranchRunAnswer', () => {
  const run = { id: 3, ask_id: 'ask-1', running: false, repositories: BRANCH_PHASES.map((phase, index) => (
    { resource_id: `res_${index}`, repo: 'alpha-api', phase })) };

  it('reads a run with every phase, and a work item with no run', () => {
    expect(parseBranchRunAnswer({ run })).toEqual({ run });
    expect(parseBranchRunAnswer({ run: null })).toEqual({ run: null });
  });

  it.each([
    null, [], {}, { run: 'none' }, { run: [] }, { run: { ...run, id: '3' } }, { run: { ...run, id: 3.5 } }, { run: { ...run, ask_id: null } },
    { run: { ...run, running: 'true' } }, { run: { ...run, repositories: {} } }, { run: { ...run, repositories: [null] } },
    { run: { ...run, repositories: [{ resource_id: 'res_1', repo: 'alpha-api', phase: 'cloning' }] } },
    { run: { ...run, repositories: [{ resource_id: 'res_1', repo: null, phase: 'done' }] } },
    { run: { ...run, repositories: [{ resource_id: 1, repo: 'alpha-api', phase: 'done' }] } },
  ])('reads %j as no answer', value => {
    expect(parseBranchRunAnswer(value)).toBeNull();
  });
});
