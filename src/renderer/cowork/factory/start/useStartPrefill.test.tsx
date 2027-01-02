/* A Start's picks after a Mode pick in its project (noteModePick) or a save
   of "Mode for new work items" in Settings (noteModeSetting): a Start box
   follows both and reads its opening again, since its Mode pill shows the
   mode the read answers. A reader that takes only the picks, such as a
   prepared work item's Start card or the coordinator's composer, keeps the
   opening it holds, with no read and no gap, so its Start stays on. A pick in
   another project changes nothing, and the setting counts for every one. */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemMode } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from './firstStart';

vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), readStartPrefill: vi.fn() }));

import { readStartPrefill } from './startRequest';
import { noteModePick, noteModeSetting, useStartPrefill } from './useStartPrefill';

const opening = (mode: WorkItemMode): ResolvedStartPrefill => ({
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode },
  prefill_source: 'user_default',
});

beforeEach(() => {
  vi.mocked(readStartPrefill).mockReset().mockResolvedValue(opening('manual'));
});

describe('the picks a Start reads, after a Mode pick in its project', () => {
  it('read again for a Start box, which follows the picks, and answer the new mode', async () => {
    const { result } = renderHook(() => useStartPrefill('p1', null, 'claude_code', { followsModePicks: true }));
    await waitFor(() => expect(result.current.opening?.prefill.mode).toBe('manual'));
    vi.mocked(readStartPrefill).mockResolvedValue(opening('auto'));
    act(() => noteModePick('p1'));
    await waitFor(() => expect(result.current.opening?.prefill.mode).toBe('auto'));
    expect(readStartPrefill).toHaveBeenCalledTimes(2);
  });

  it('stay as they are for a reader that takes only the picks, with no read and no gap', async () => {
    const { result } = renderHook(() => useStartPrefill('p1', null, 'claude_code'));
    await waitFor(() => expect(result.current.opening).not.toBeNull());
    const held = result.current.opening;
    act(() => noteModePick('p1'));
    expect(result.current.opening).toBe(held);
    await act(async () => {});
    expect(result.current.opening).toBe(held);
    expect(readStartPrefill).toHaveBeenCalledOnce();
  });

  it("stay as they are for a Start box of another project", async () => {
    const { result } = renderHook(() => useStartPrefill('p2', null, 'claude_code', { followsModePicks: true }));
    await waitFor(() => expect(result.current.opening).not.toBeNull());
    const held = result.current.opening;
    act(() => noteModePick('p1'));
    await act(async () => {});
    expect(result.current.opening).toBe(held);
    expect(readStartPrefill).toHaveBeenCalledOnce();
  });
});

describe('the picks a Start reads, after a save of the mode for new work items', () => {
  it.each(['p1', 'p2'])('read again for a Start box of any project, here %s, and answer the new mode', async project => {
    const { result } = renderHook(() => useStartPrefill(project, null, 'claude_code', { followsModePicks: true }));
    await waitFor(() => expect(result.current.opening?.prefill.mode).toBe('manual'));
    vi.mocked(readStartPrefill).mockResolvedValue(opening('auto'));
    act(() => noteModeSetting());
    await waitFor(() => expect(result.current.opening?.prefill.mode).toBe('auto'));
    expect(vi.mocked(readStartPrefill).mock.calls.map(([read]) => read)).toEqual([project, project]);
  });

  it('stay as they are for a reader that takes only the picks, with no read and no gap', async () => {
    const { result } = renderHook(() => useStartPrefill('p1', null, 'claude_code'));
    await waitFor(() => expect(result.current.opening).not.toBeNull());
    const held = result.current.opening;
    act(() => noteModeSetting());
    expect(result.current.opening).toBe(held);
    await act(async () => {});
    expect(result.current.opening).toBe(held);
    expect(readStartPrefill).toHaveBeenCalledOnce();
  });
});
