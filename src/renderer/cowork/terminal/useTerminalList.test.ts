import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UserTerminalBridge, UserTerminalList } from '../../../shared/user-terminal';

vi.mock('../../platform/host', () => ({ userTerminal: null }));

import { useRestoredTerminalCount, useTerminalList } from './useTerminalList';

/* A bridge that answers only the count; `spies` checks what else it was asked. */
function countBridge(count: Promise<number | null>) {
  const spies = { restoredCount: vi.fn(() => count), list: vi.fn(), settings: vi.fn() };
  return { bridge: spies as unknown as UserTerminalBridge, spies };
}

describe('useRestoredTerminalCount', () => {
  it('reads null while the count loads, then the count, from one read that starts no shell', async () => {
    let resolve!: (count: number | null) => void;
    const { bridge, spies } = countBridge(new Promise((done) => { resolve = done; }));
    const { result, rerender } = renderHook(() => useRestoredTerminalCount(true, bridge));
    expect(result.current).toBeNull();
    await act(async () => resolve(2));
    expect(result.current).toBe(2);
    rerender();
    expect(spies.restoredCount).toHaveBeenCalledOnce();
    expect(spies.list).not.toHaveBeenCalled();
    expect(spies.settings).not.toHaveBeenCalled();
  });

  it('reads 0 on a run without terminal tabs, and when the count fails or is refused', async () => {
    expect(renderHook(() => useRestoredTerminalCount(true, null)).result.current).toBe(0);
    const refusedBridge = countBridge(Promise.resolve(null)).bridge;
    const refused = renderHook(() => useRestoredTerminalCount(true, refusedBridge));
    await waitFor(() => expect(refused.result.current).toBe(0));
    const failedBridge = countBridge(Promise.reject(new Error('EIO'))).bridge;
    const failed = renderHook(() => useRestoredTerminalCount(true, failedBridge));
    await waitFor(() => expect(failed.result.current).toBe(0));
  });

  it('reads 0 and asks main nothing while disabled, then reads the count once enabled', async () => {
    const { bridge, spies } = countBridge(Promise.resolve(2));
    const { result, rerender } = renderHook(({ enabled }) => useRestoredTerminalCount(enabled, bridge), { initialProps: { enabled: false } });
    expect(result.current).toBe(0);
    rerender({ enabled: false });
    expect(spies.restoredCount).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current).toBe(2));
    expect(spies.restoredCount).toHaveBeenCalledOnce();
  });
});

describe('useTerminalList', () => {
  it('reads nothing until enabled, and a pushed change wins over an older first read', async () => {
    let resolve!: (list: UserTerminalList | null) => void;
    const changed = new Set<(next: UserTerminalList) => void>();
    const bridge = {
      list: vi.fn(() => new Promise<UserTerminalList | null>((done) => { resolve = done; })),
      onChanged: (callback: (next: UserTerminalList) => void) => { changed.add(callback); return () => { changed.delete(callback); }; },
    } as unknown as UserTerminalBridge;
    const { result, rerender } = renderHook(({ enabled }) => useTerminalList(bridge, enabled), { initialProps: { enabled: false } });
    expect(bridge.list).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(bridge.list).toHaveBeenCalledOnce();
    act(() => { for (const listener of changed) listener({ home: '/Users/me', tabs: [] }); });
    await act(async () => resolve(null));
    expect(result.current).toMatchObject({ list: { home: '/Users/me', tabs: [] }, failed: false });
  });
});
