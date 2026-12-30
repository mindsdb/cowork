import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRecreationPlan } from './useRecreationPlan';

const { recoveryOptions } = vi.hoisted(() => ({ recoveryOptions: vi.fn() }));
vi.mock('./api', () => ({ codingApi: { recoveryOptions } }));
vi.mock('./useAppVisible', () => ({ useAppVisible: () => true }));

const empty = { run_id: 'run', options: [] };
const portable = { run_id: 'run', options: [{ mode: 'recreate' }] };

describe('useRecreationPlan', () => {
  afterEach(() => {
    recoveryOptions.mockReset();
    vi.useRealTimers();
  });

  it.each([false, true])('retains the last answer on a transient failure and retries (had a destination: %s)', async hadDestination => {
    vi.useFakeTimers();
    recoveryOptions.mockResolvedValueOnce(hadDestination ? portable : empty)
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce(hadDestination ? empty : portable);
    const { result } = renderHook(() => useRecreationPlan('task'));
    await act(async () => {});
    expect(result.current).toEqual(hadDestination ? portable : null);

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current).toEqual(hadDestination ? portable : null);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current).toEqual(hadDestination ? null : portable);
  });

  it('keeps a late answer from a previously selected task out of the current task', async () => {
    let resolvePrevious!: (value: typeof portable) => void;
    recoveryOptions.mockReturnValueOnce(new Promise(resolve => { resolvePrevious = resolve; }))
      .mockRejectedValueOnce(new Error('503'));
    const { result, rerender } = renderHook(({ id }) => useRecreationPlan(id), { initialProps: { id: 'previous' } });
    rerender({ id: 'current' });
    await act(async () => {});
    expect(result.current).toBe('error');
    await act(async () => { resolvePrevious(portable); });
    expect(result.current).toBe('error');
  });
});
