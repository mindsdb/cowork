import { beforeEach, expect, it, vi } from 'vitest';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { canTakeOffRepository, forgetRepositoryRemovals, forgetSettledRepositories, repositoriesSaving, saveRepositories, takeOffRepository } from './workItemRepositories';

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

/* Each save names the whole list, so the later one starts from the earlier one's. */
it('takes a repository off the list that the row still saves, and adds none back', async () => {
  let finish!: () => void;
  vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({} as never); }));
  const item = work([repository('r1', 'main'), repository('r2', 'main'), repository('r3', 'main')]);
  const saved = saveRepositories('wi-1', [{ resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r2', base_branch: 'main' }]);
  expect(repositoriesSaving(item)).toBe(true);
  const removed = takeOffRepository(item, 'r1');
  await Promise.resolve();
  expect(patchWorkItem).toHaveBeenCalledOnce();
  finish();
  await Promise.all([saved, removed]);
  expect(vi.mocked(patchWorkItem).mock.calls[1]).toEqual(['wi-1', { repositories: [{ resource_id: 'r2', base_branch: 'main' }] }]);
});

it('counts the row’s list as on its way until the snapshot holds it, and no longer once it is refused', async () => {
  const [one, two] = [repository('r1', 'main'), repository('r2', 'main')];
  await saveRepositories('wi-1', [{ resource_id: 'r1', base_branch: 'main' }]);
  expect(repositoriesSaving(work([one, two]))).toBe(true);
  expect(repositoriesSaving(work([one]))).toBe(false);
  forgetSettledRepositories(work([one]));
  expect(repositoriesSaving(work([one, two]))).toBe(false);
  vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('repositories_fixed'));
  await expect(saveRepositories('wi-1', [{ resource_id: 'r2', base_branch: 'main' }])).rejects.toThrow('repositories_fixed');
  expect(repositoriesSaving(work([one, two]))).toBe(false);
});

it('passes on why the save was refused', async () => {
  vi.mocked(patchWorkItem).mockRejectedValue(new Error('repositories_fixed'));
  await expect(takeOffRepository(work([repository('r1', 'main'), repository('r2', 'main')]), 'r1')).rejects.toThrow('repositories_fixed');
});
