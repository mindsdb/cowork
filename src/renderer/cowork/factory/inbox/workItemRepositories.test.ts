import { beforeEach, expect, it, vi } from 'vitest';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { canTakeOffRepository, forgetRepositoryRemovals, takeOffRepository } from './workItemRepositories';

vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));

const repository = (id: string, base: string, branched = false): WorkItemRepository => ({
  resource_id: id, repo: `mindsdb/${id}`, base_branch: base, branch_created_at: branched ? '2026-12-01T16:00:00Z' : null, tier_key: null,
});
const work = (repositories: WorkItemRepository[] | null, workKind: 'feature' | 'pr_fix' = 'feature') => ({ id: 'wi-1', work_kind: workKind, repositories });

beforeEach(() => {
  forgetRepositoryRemovals();
  vi.mocked(patchWorkItem).mockReset().mockResolvedValue({} as never);
});

it('saves the rest in their order, each with its base branch', async () => {
  await takeOffRepository(work([repository('r1', 'main', true), repository('r2', 'staging'), repository('r3', 'dev')]), 'r2');
  expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith('wi-1', { repositories: [
    { resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r3', base_branch: 'dev' },
  ] });
});

it.each([
  ['the last repository', work([repository('r1', 'main')]), 'r1'],
  ['a repository with its branch', work([repository('r1', 'main', true), repository('r2', 'main')]), 'r1'],
  ['Fix my PR’s repository', work([repository('r1', 'main'), repository('r2', 'main')], 'pr_fix'), 'r1'],
  ['a repository the work item lacks', work([repository('r1', 'main'), repository('r2', 'main')]), 'r9'],
  ['any while the repositories are unread', work(null), 'r1'],
])('keeps %s', async (_case, item, id) => {
  expect(canTakeOffRepository(item, id, true)).toBe(false);
  await takeOffRepository(item, id);
  expect(patchWorkItem).not.toHaveBeenCalled();
});

it('offers a removal after a branch exists only where the sidecar takes it', () => {
  const branched = work([repository('r1', 'main', true), repository('r2', 'main')]);
  expect([canTakeOffRepository(branched, 'r2', true), canTakeOffRepository(branched, 'r2', false)]).toEqual([true, false]);
  const unbranched = work([repository('r1', 'main'), repository('r2', 'main')]);
  expect([canTakeOffRepository(unbranched, 'r2', true), canTakeOffRepository(unbranched, 'r2', false)]).toEqual([true, true]);
});

it('passes on why the save was refused', async () => {
  vi.mocked(patchWorkItem).mockRejectedValue(new Error('repositories_fixed'));
  await expect(takeOffRepository(work([repository('r1', 'main'), repository('r2', 'main')]), 'r1')).rejects.toThrow('repositories_fixed');
});
