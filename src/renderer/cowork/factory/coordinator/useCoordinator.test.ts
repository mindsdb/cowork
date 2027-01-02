import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryCoordinator } from '../../../../shared/factory-contract';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import { readCoordinator } from './coordinatorApi';
import { useCoordinator } from './useCoordinator';

vi.mock('./coordinatorApi', () => ({ readCoordinator: vi.fn() }));
vi.mock('../inbox/useFactoryInbox', () => ({ useFactoryInbox: vi.fn() }));

const none = (project_id: string): FactoryCoordinator => ({
  project_id, name: project_id + ' coordinator', coordinator: null, replies: [], started: [],
});
beforeEach(() => {
  vi.resetAllMocks();
});

it('reads once on opening, with no stream of its own, and again on each reload only', async () => {
  vi.mocked(readCoordinator).mockResolvedValue(none('p1'));
  const hook = renderHook(() => useCoordinator('store', 'p1'));
  await waitFor(() => expect(hook.result.current.load.status).toBe('loaded'));
  hook.rerender();
  expect(readCoordinator).toHaveBeenCalledOnce();
  await act(async () => hook.result.current.reload());
  expect(readCoordinator).toHaveBeenCalledTimes(2);
  expect(useFactoryInbox).not.toHaveBeenCalled();
});

it('keeps what it loaded when a read again fails', async () => {
  vi.mocked(readCoordinator).mockResolvedValueOnce(none('p1')).mockRejectedValue(new Error('500'));
  const hook = renderHook(() => useCoordinator('store', 'p1'));
  await waitFor(() => expect(hook.result.current.load.status).toBe('loaded'));
  await act(async () => hook.result.current.reload());
  expect(readCoordinator).toHaveBeenCalledTimes(2);
  expect(hook.result.current.load).toEqual({ status: 'loaded', coordinator: none('p1') });
});

it("starts from loading for a new project and never shows the last project's coordinator", async () => {
  vi.mocked(readCoordinator).mockResolvedValueOnce(none('p1')).mockReturnValue(new Promise(() => {}));
  const hook = renderHook(({ project }) => useCoordinator('store', project), { initialProps: { project: 'p1' } });
  await waitFor(() => expect(hook.result.current.load.status).toBe('loaded'));
  hook.rerender({ project: 'p2' });
  expect(hook.result.current.load).toEqual({ status: 'loading' });
  expect(readCoordinator).toHaveBeenLastCalledWith('p2', expect.any(AbortSignal));
});
