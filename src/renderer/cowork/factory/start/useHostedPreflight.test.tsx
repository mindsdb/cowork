import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { refreshHostedChecks, setHostedChecks, useHostedPreflight } from './useHostedPreflight';

const preflight = vi.hoisted(() => vi.fn<(context?: LaunchCheckContext) => Promise<readonly LaunchCheck[]>>());
vi.mock('../../../platform/host', () => ({ factoryLaunch: { preflight } }));

const SIDELOAD: LaunchCheck = { code: 'sideload_no_worktree', level: 'warning' };
const EFFORT: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };

/* The project without a repository warns that its agent starts without
   Cowork's skills and tools; the one with a repository doesn't. */
function answerByProject(context?: LaunchCheckContext): Promise<readonly LaunchCheck[]> {
  if (!context) return Promise.resolve([EFFORT]);
  return Promise.resolve(context.projectId === 'no-repo' ? [SIDELOAD] : []);
}

beforeEach(() => {
  preflight.mockReset().mockImplementation(answerByProject);
});

it('runs the checks with the project a card starts in, and with no argument for a card with no project', async () => {
  const withProject = renderHook(() => useHostedPreflight(true, { projectId: 'no-repo' }));
  await waitFor(() => expect(withProject.result.current).toEqual([SIDELOAD]));
  expect(preflight).toHaveBeenCalledExactlyOnceWith({ projectId: 'no-repo' });
  withProject.unmount();

  preflight.mockClear();
  const noProject = renderHook(() => useHostedPreflight(true));
  await waitFor(() => expect(noProject.result.current).toEqual([EFFORT]));
  expect(preflight.mock.calls).toEqual([[]]);
});

it('keeps each project its own checks, and reads once for cards of the same project', async () => {
  const bare = renderHook(() => useHostedPreflight(true, { projectId: 'no-repo' }));
  const other = renderHook(() => useHostedPreflight(true, { projectId: 'repo' }));
  const sameAsBare = renderHook(() => useHostedPreflight(true, { projectId: 'no-repo' }));
  await waitFor(() => expect(bare.result.current).toEqual([SIDELOAD]));
  await waitFor(() => expect(other.result.current).toEqual([]));
  expect(sameAsBare.result.current).toEqual([SIDELOAD]);
  expect(preflight.mock.calls).toEqual([[{ projectId: 'no-repo' }], [{ projectId: 'repo' }]]);

  /* A launch's refusal replaces only its own project's checks. */
  act(() => setHostedChecks([EFFORT], { projectId: 'repo' }));
  expect(other.result.current).toEqual([EFFORT]);
  expect(bare.result.current).toEqual([SIDELOAD]);
});

it('reads one project again on its Retry, and every project on window focus', async () => {
  const bare = renderHook(() => useHostedPreflight(true, { projectId: 'no-repo' }));
  const other = renderHook(() => useHostedPreflight(true, { projectId: 'repo' }));
  await waitFor(() => expect(other.result.current).toEqual([]));
  expect(bare.result.current).toEqual([SIDELOAD]);
  preflight.mockClear();

  await act(async () => refreshHostedChecks({ projectId: 'repo' }));
  await waitFor(() => expect(other.result.current).toEqual([]));
  expect(preflight.mock.calls).toEqual([[{ projectId: 'repo' }]]);

  preflight.mockClear();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(preflight.mock.calls).toEqual([[{ projectId: 'no-repo' }], [{ projectId: 'repo' }]]);
});

it("reads again for a card that moved to another project, and drops the old project's answer", async () => {
  let answer!: (checks: readonly LaunchCheck[]) => void;
  preflight.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const card = renderHook(({ projectId }) => useHostedPreflight(true, { projectId }), { initialProps: { projectId: 'no-repo' } });
  card.rerender({ projectId: 'repo' });
  await waitFor(() => expect(card.result.current).toEqual([]));
  expect(preflight).toHaveBeenLastCalledWith({ projectId: 'repo' });
  await act(async () => answer([SIDELOAD]));
  expect(card.result.current).toEqual([]);
});

it('reads nothing while disabled', () => {
  const card = renderHook(() => useHostedPreflight(false, { projectId: 'no-repo' }));
  expect(card.result.current).toBeNull();
  expect(preflight).not.toHaveBeenCalled();
});
