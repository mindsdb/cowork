import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BranchPhase, BranchRun } from '../../../../shared/factory-branch';
import { readBranchRun } from './branchRun';
import { BRANCH_RUN_POLL_MS, useBranchProgress, type FollowedStart } from './useBranchProgress';

vi.mock('./branchRun', () => ({ readBranchRun: vi.fn() }));

const read = vi.mocked(readBranchRun);
const run = (phase: BranchPhase, id = 7): BranchRun => ({ id, ask_id: 'next', running: true, repositories: [{ resource_id: 'r1', repo: 'app', phase }] });
const START: FollowedStart = { id: 's1', ask_id: 'next', asked: true };
const show = (start: FollowedStart | null = START) => renderHook(({ start }) => useBranchProgress('wi-1', start), { initialProps: { start } });
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const hide = (hidden: boolean) => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(run('checking'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('reads the run at once, then half a second after each answer', async () => {
  const { result } = show();
  await tick();
  expect(result.current?.step).toBe('checking');
  read.mockResolvedValue(run('fetching'));
  await tick(BRANCH_RUN_POLL_MS - 1);
  expect(read).toHaveBeenCalledOnce();
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current?.step).toBe('fetching');
});

it('sends no read while one is on its way', async () => {
  let answer!: (value: BranchRun) => void;
  read.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  show();
  await tick(BRANCH_RUN_POLL_MS * 4);
  expect(read).toHaveBeenCalledOnce();
  await act(async () => answer(run('checking')));
  await tick(BRANCH_RUN_POLL_MS);
  expect(read).toHaveBeenCalledTimes(2);
});

it('reads nothing with no start to follow, and stops with the start and at an unmount', async () => {
  const { result, rerender, unmount } = show(null);
  await tick(BRANCH_RUN_POLL_MS * 2);
  expect(read).not.toHaveBeenCalled();
  rerender({ start: START });
  await tick();
  rerender({ start: null });
  await tick(BRANCH_RUN_POLL_MS * 2);
  expect(read).toHaveBeenCalledOnce();
  expect(result.current).toBeNull();
  rerender({ start: { ...START, id: 's2' } });
  await tick();
  unmount();
  expect(read.mock.calls.at(-1)?.[1].aborted).toBe(true);
  await tick(BRANCH_RUN_POLL_MS * 2);
  expect(read).toHaveBeenCalledTimes(2);
});

it('waits while the window is hidden, and reads as it shows again', async () => {
  const { result } = show();
  await tick();
  act(() => hide(true));
  await tick(BRANCH_RUN_POLL_MS * 4);
  expect(read).toHaveBeenCalledOnce();
  expect(result.current?.step).toBe('checking');
  read.mockResolvedValue(run('making'));
  act(() => hide(false));
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current?.step).toBe('making');
});

it('takes nothing from a read that the window hid under, since a later one may answer first', async () => {
  let late!: (value: BranchRun) => void;
  read.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
  const { result } = show();
  act(() => hide(true));
  read.mockResolvedValue(run('making', 8));
  act(() => hide(false));
  await tick();
  expect(result.current).toMatchObject({ run_id: 8, step: 'making' });
  await act(async () => late(run('checking', 7)));
  expect(result.current).toMatchObject({ run_id: 8, step: 'making' });
});

it('keeps the last lines when a read fails, and tries again', async () => {
  const { result } = show();
  await tick();
  const last = result.current;
  read.mockRejectedValueOnce(new Error('500'));
  await tick(BRANCH_RUN_POLL_MS);
  expect(result.current).toBe(last);
  read.mockResolvedValue(run('making'));
  await tick(BRANCH_RUN_POLL_MS);
  expect(result.current?.step).toBe('making');
});

it("shows no line of the ask's last run, which it read before the start asked the sidecar", async () => {
  read.mockResolvedValue(run('failed', 6));
  const { result, rerender } = show({ ...START, asked: false });
  await tick();
  rerender({ start: START });
  await tick(BRANCH_RUN_POLL_MS);
  expect(result.current).toBeNull();
  read.mockResolvedValue(run('checking'));
  await tick(BRANCH_RUN_POLL_MS);
  expect(result.current?.run_id).toBe(7);
});
