import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { refreshHostedChecks, setHostedChecks, useHostedPreflight } from './useHostedPreflight';
import { setFactoryServiceAnswering } from '../account/useFactoryAccount';
import { START_READS_DEADLINE_MS } from './readInTime';

const launch = vi.hoisted(() => ({
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(),
  projectChecks: vi.fn<(context: LaunchCheckContext) => Promise<readonly LaunchCheck[]>>(),
}));
vi.mock('../../../platform/host', () => ({ factoryLaunch: launch }));

const SIDELOAD: LaunchCheck = { code: 'sideload_no_worktree', level: 'warning' };
const EFFORT: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
const NO_REPO = { projectId: 'no-repo', flowAgent: 'start_work' } as const;
const REPO = { projectId: 'repo', flowAgent: 'start_work' } as const;

/* The project without a repository warns that its agent starts without
   Cowork's skills and tools; the one with a repository doesn't. */
function answerByProject(context: LaunchCheckContext): Promise<readonly LaunchCheck[]> {
  return Promise.resolve(context.projectId === 'no-repo' ? [SIDELOAD] : []);
}

beforeEach(() => {
  launch.preflight.mockReset().mockResolvedValue([EFFORT]);
  launch.projectChecks.mockReset().mockImplementation(answerByProject);
});

it("shows the shared checks, then the project's own, and only the shared ones for a card with no project", async () => {
  const withProject = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  await waitFor(() => expect(withProject.result.current).toEqual([EFFORT, SIDELOAD]));
  expect(launch.preflight).toHaveBeenCalledExactlyOnceWith();
  expect(launch.projectChecks).toHaveBeenCalledExactlyOnceWith(NO_REPO);
  withProject.unmount();
  /* The shared checks go once no card took them back. */
  await act(async () => { await Promise.resolve(); });

  launch.preflight.mockClear();
  launch.projectChecks.mockClear();
  const noProject = renderHook(() => useHostedPreflight(true));
  await waitFor(() => expect(noProject.result.current).toEqual([EFFORT]));
  expect(launch.preflight).toHaveBeenCalledOnce();
  expect(launch.projectChecks).not.toHaveBeenCalled();
});

it('shows nothing until both reads answered', async () => {
  let answer!: (checks: readonly LaunchCheck[]) => void;
  launch.projectChecks.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const card = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  await waitFor(() => expect(launch.preflight).toHaveBeenCalled());
  expect(card.result.current).toBeNull();
  await act(async () => answer([SIDELOAD]));
  expect(card.result.current).toEqual([EFFORT, SIDELOAD]);
});

it('reads the shared checks once for every card, keeps each project its own, and reads once for cards of the same project', async () => {
  const bare = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  const other = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, REPO));
  const sameAsBare = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  await waitFor(() => expect(bare.result.current).toEqual([EFFORT, SIDELOAD]));
  await waitFor(() => expect(other.result.current).toEqual([EFFORT]));
  expect(sameAsBare.result.current).toBe(bare.result.current);
  expect(launch.preflight).toHaveBeenCalledOnce();
  expect(launch.projectChecks.mock.calls).toEqual([[NO_REPO], [REPO]]);

  /* A launch's refusal replaces the shared checks on every card and the
     project checks on its own project's cards. */
  act(() => setHostedChecks('claude_code', [SIDELOAD], undefined, REPO));
  expect(other.result.current).toEqual([SIDELOAD]);
  expect(bare.result.current).toEqual([SIDELOAD]);
});

it('keeps apart the checks of two agents on one project', async () => {
  launch.projectChecks.mockImplementation(async context => (context.flowAgent === 'build' ? [] : [SIDELOAD]));
  const starter = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  const writer = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, { projectId: 'no-repo', flowAgent: 'build' }));
  await waitFor(() => expect(starter.result.current).toEqual([EFFORT, SIDELOAD]));
  await waitFor(() => expect(writer.result.current).toEqual([EFFORT]));
});

it('reads one project again on its Retry, and every read once on window focus', async () => {
  const bare = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  const other = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, REPO));
  await waitFor(() => expect(other.result.current).toEqual([EFFORT]));
  expect(bare.result.current).toEqual([EFFORT, SIDELOAD]);
  launch.preflight.mockClear();
  launch.projectChecks.mockClear();

  await act(async () => refreshHostedChecks(REPO));
  await waitFor(() => expect(other.result.current).toEqual([EFFORT]));
  expect(launch.preflight).toHaveBeenCalledOnce();
  expect(launch.projectChecks.mock.calls).toEqual([[REPO]]);

  launch.preflight.mockClear();
  launch.projectChecks.mockClear();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(launch.preflight).toHaveBeenCalledOnce();
  expect(launch.projectChecks.mock.calls).toEqual([[NO_REPO], [REPO]]);
});

it('keeps the shared checks for a card that moves to another project or agent, and reads only its new project', async () => {
  const card = renderHook(({ context }) => useHostedPreflight(true, 'claude_code', undefined, context), { initialProps: { context: REPO as LaunchCheckContext } });
  await waitFor(() => expect(card.result.current).toEqual([EFFORT]));
  let pending!: (checks: readonly LaunchCheck[]) => void;
  launch.projectChecks.mockImplementationOnce(() => new Promise(resolve => { pending = resolve; }));
  card.rerender({ context: NO_REPO });
  await act(async () => { await Promise.resolve(); });
  await act(async () => pending([SIDELOAD]));
  expect(card.result.current).toEqual([EFFORT, SIDELOAD]);
  card.rerender({ context: { projectId: 'no-repo', flowAgent: 'build' } });
  await waitFor(() => expect(launch.projectChecks).toHaveBeenLastCalledWith({ projectId: 'no-repo', flowAgent: 'build' }));
  expect(launch.preflight).toHaveBeenCalledOnce();
});

it("reads again for a card that moved to another project, and drops the old project's answer", async () => {
  let answer!: (checks: readonly LaunchCheck[]) => void;
  launch.projectChecks.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const card = renderHook(({ projectId }) => useHostedPreflight(true, 'claude_code', undefined, { projectId, flowAgent: 'start_work' }), { initialProps: { projectId: 'no-repo' } });
  card.rerender({ projectId: 'repo' });
  await waitFor(() => expect(card.result.current).toEqual([EFFORT]));
  expect(launch.projectChecks).toHaveBeenLastCalledWith(REPO);
  await act(async () => answer([SIDELOAD]));
  expect(card.result.current).toEqual([EFFORT]);
});

it('waits for the sidecar when a read fails', async () => {
  launch.preflight.mockRejectedValueOnce(new Error('gone'));
  const card = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, REPO));
  await waitFor(() => expect(card.result.current).toEqual([{ code: 'sidecar_waiting', level: 'wait' }]));
});

it('waits for the sidecar when a read never answers, and reads again on Retry', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  launch.preflight.mockReturnValueOnce(new Promise(() => {}));
  const card = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, REPO));
  await act(() => vi.advanceTimersByTimeAsync(START_READS_DEADLINE_MS - 1));
  expect(card.result.current).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(card.result.current).toEqual([{ code: 'sidecar_waiting', level: 'wait' }]);
  await act(async () => refreshHostedChecks(REPO));
  expect(card.result.current).toEqual([EFFORT]);
});

/* A sign-in restarts Cowork's service onto the account, and a read
   meanwhile waits on the service. Only the window's focus read again before. */
it("reads every check again once Cowork's service answers after a gap", async () => {
  launch.preflight.mockRejectedValueOnce(new Error('restarting'));
  const card = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
  await waitFor(() => expect(card.result.current).toEqual([{ code: 'sidecar_waiting', level: 'wait' }, SIDELOAD]));
  act(() => setFactoryServiceAnswering(false));
  expect(launch.preflight).toHaveBeenCalledOnce();
  act(() => setFactoryServiceAnswering(true));
  await waitFor(() => expect(card.result.current).toEqual([EFFORT, SIDELOAD]));
  expect(launch.preflight).toHaveBeenCalledTimes(2);
  expect(launch.projectChecks).toHaveBeenCalledTimes(2);
});

it('runs no project checks on a shell from before them', async () => {
  const saved = launch.projectChecks;
  Reflect.deleteProperty(launch, 'projectChecks');
  try {
    const card = renderHook(() => useHostedPreflight(true, 'claude_code', undefined, NO_REPO));
    await waitFor(() => expect(card.result.current).toEqual([EFFORT]));
  } finally {
    launch.projectChecks = saved;
  }
});

it('reads nothing while disabled', () => {
  const card = renderHook(() => useHostedPreflight(false, 'claude_code', undefined, NO_REPO));
  expect(card.result.current).toBeNull();
  expect(launch.preflight).not.toHaveBeenCalled();
  expect(launch.projectChecks).not.toHaveBeenCalled();
});
