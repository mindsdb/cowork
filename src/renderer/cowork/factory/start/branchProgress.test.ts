import { describe, expect, it } from 'vitest';
import type { BranchPhase, BranchRun } from '../../../../shared/factory-branch';
import { branchProgress, watchRun, type RunRead } from './branchProgress';

const REPOS = ['app', 'server', 'docs'];
const run = (phases: BranchPhase[], fields: Partial<BranchRun> = {}): BranchRun => ({
  id: 7, ask_id: 'next', running: true, repositories: phases.map((phase, index) => ({ resource_id: 'r' + index, repo: REPOS[index], phase })), ...fields,
});
const bars = (progress: ReturnType<typeof branchProgress>) => progress.repositories.map(({ bar }) => bar);

describe('the lines of a branch run', () => {
  it.each<[BranchPhase[], string, number, (number | null)[]]>([
    [['waiting', 'waiting', 'waiting'], 'checking', 3, [0, 0, 0]],
    [['checking', 'waiting', 'checking'], 'checking', 3, [0.25, 0, 0.25]],
    [['fetching', 'waiting', 'fetching'], 'fetching', 3, [0.5, 0.25, 0.5]],
    [['making', 'making', 'waiting'], 'making', 3, [0.75, 0.75, 0.5]],
    [['done', 'checking', 'waiting'], 'checking', 2, [1, 0.25, 0]],
    [['failed', 'waiting', 'failed'], 'checking', 3, [null, 0, null]],
  ])('draws %j as %s in %d', (phases, step, count, expected) => {
    const progress = branchProgress(run(phases), null);
    expect(progress).toMatchObject({ step, count });
    expect(bars(progress)).toEqual(expected);
  });

  it('keeps the step and each bar where the last step left them, while every repository waits', () => {
    const fetching = branchProgress(run(['fetching', 'fetching', 'fetching']), null);
    const between = branchProgress(run(['waiting', 'waiting', 'waiting']), fetching);
    expect(between.step).toBe('fetching');
    expect(bars(between)).toEqual([0.5, 0.5, 0.5]);
  });

  it('keeps the count of the last step once every repository is done', () => {
    const making = branchProgress(run(['done', 'making', 'making']), null);
    expect(branchProgress(run(['done', 'done', 'done']), making)).toMatchObject({ step: 'making', count: 2 });
  });

  it("takes nothing from another run's lines", () => {
    const making = branchProgress(run(['making', 'making', 'making'], { id: 6 }), null);
    expect(branchProgress(run(['checking', 'waiting', 'waiting']), making)).toMatchObject({ step: 'checking', repositories: [{ bar: 0.25 }, { bar: 0 }, { bar: 0 }] });
  });
});

describe("a start's own run", () => {
  const read = (fields: Partial<RunRead> = {}): RunRead => ({ start_id: 's1', ask_id: 'next', early: false, ...fields });
  const failed = run(['failed', 'waiting', 'waiting'], { id: 6, running: false });

  it('is newer than the last one before the start, and for its ask', () => {
    const before = watchRun(null, failed, read({ early: true }));
    expect(before).toEqual({ start_id: 's1', before: 6, progress: null });
    expect(watchRun(before, failed, read()).progress).toBeNull();
    expect(watchRun(before, run(['checking', 'waiting', 'waiting'], { ask_id: 'other' }), read()).progress).toBeNull();
    expect(watchRun(before, run(['checking', 'waiting', 'waiting']), read()).progress?.run_id).toBe(7);
  });

  it('is only one that still goes, where nothing was read before the start asked', () => {
    expect(watchRun(null, failed, read()).progress).toBeNull();
    expect(watchRun(null, run(['checking', 'waiting', 'waiting']), read()).progress?.run_id).toBe(7);
  });

  it('keeps its lines as it ends, and leaves them with the next start', () => {
    const going = watchRun(null, run(['making', 'waiting', 'waiting']), read());
    const ended = watchRun(going, run(['done', 'done', 'done'], { running: false }), read());
    expect(ended.progress?.repositories.map(({ phase }) => phase)).toEqual(['done', 'done', 'done']);
    expect(watchRun(ended, null, read()).progress).toBe(ended.progress);
    expect(watchRun(ended, null, read({ start_id: 's2' })).progress).toBeNull();
  });
});
