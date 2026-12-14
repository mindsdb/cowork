import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

// The poll only runs on the platform build; this file needs it on.
vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: true }));
const apiMock = vi.hoisted(() => ({ fetchHubUsage: vi.fn(async () => ({ reachable: false })) }));
vi.mock('../api', () => apiMock);
const visibility = vi.hoisted(() => ({ visible: true, listeners: new Set() }));
vi.mock('../code/useAppVisible', () => ({
  isAppVisible: () => visibility.visible,
  subscribeAppVisibility: (listener) => {
    visibility.listeners.add(listener);
    return () => { visibility.listeners.delete(listener); };
  },
}));

import { useHubUsage } from './useHubUsage';

afterEach(() => {
  visibility.visible = true;
  visibility.listeners.clear();
  apiMock.fetchHubUsage.mockClear();
  vi.useRealTimers();
});

describe('useHubUsage poll', () => {
  // On macOS Electron the document still reads visible while the window is
  // minimized, so the gate has to be the app-level visibility signal.
  it('skips the poll while the app window is hidden', async () => {
    vi.useFakeTimers();
    renderHook(() => useHubUsage({ sub: 'user-1' }, { pollMs: 1_000 }));
    await act(async () => { await Promise.resolve(); });
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(1);

    visibility.visible = false;
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(1);

    visibility.visible = true;
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(2);
  });

  // ENG-2952: a failed poll may hold the last good read through a blip, but
  // never long enough to show an old figure as current.
  it('holds the last good read through one failed poll, then goes dark', async () => {
    vi.useFakeTimers();
    const good = { reachable: true, included_percent_remaining: 42 };
    apiMock.fetchHubUsage.mockResolvedValueOnce(good);
    const { result } = renderHook(() => useHubUsage({ sub: 'user-1' }, { pollMs: 1_000 }));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.usage).toEqual(good);

    // One failed poll is a blip: the read is kept.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(result.current.usage).toEqual(good);

    // The second, two intervals on, means it can no longer be vouched for.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(result.current.usage).toEqual({ reachable: false });

    // A good read brings the figure back.
    apiMock.fetchHubUsage.mockResolvedValueOnce(good);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(result.current.usage).toEqual(good);
  });

  it('drops a held read that aged while the window was hidden', async () => {
    vi.useFakeTimers();
    const good = { reachable: true, included_percent_remaining: 42 };
    apiMock.fetchHubUsage.mockResolvedValueOnce(good);
    const { result } = renderHook(() => useHubUsage({ sub: 'user-1' }, { pollMs: 1_000 }));
    await act(async () => { await Promise.resolve(); });

    visibility.visible = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(result.current.usage).toEqual(good);

    // Back in view, the first read fails: the held value is long past due.
    visibility.visible = true;
    await act(async () => { visibility.listeners.forEach((listener) => listener()); });
    expect(result.current.usage).toEqual({ reachable: false });
  });

  it("never holds another account's read through a failed first read", async () => {
    const good = { reachable: true, included_percent_remaining: 42 };
    apiMock.fetchHubUsage.mockResolvedValueOnce(good);
    const { result, rerender } = renderHook(
      ({ sub }) => useHubUsage({ sub }, { pollMs: 0 }),
      { initialProps: { sub: 'user-1' } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(result.current.usage).toEqual(good);

    rerender({ sub: 'user-2' });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.usage).toEqual({ reachable: false });
  });

  // ENG-4333 switches org in place, keeping `sub`: the old org's read must not linger.
  it("drops the previous org's read on an in-place org switch and reads again", async () => {
    const orgA = { reachable: true, included_percent_remaining: 42 };
    apiMock.fetchHubUsage.mockResolvedValueOnce(orgA);
    const { result, rerender } = renderHook(
      ({ orgId }) => useHubUsage({ sub: 'user-1', orgId }, { pollMs: 0 }),
      { initialProps: { orgId: 'org-a' } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(result.current.usage).toEqual(orgA);

    rerender({ orgId: 'org-b' });
    expect(result.current.usage).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(2);
    expect(result.current.usage).toEqual({ reachable: false });
  });

  it("never shows a read for the previous org that answers after the switch", async () => {
    let answerOrgA;
    apiMock.fetchHubUsage.mockImplementationOnce(() => new Promise((resolve) => { answerOrgA = resolve; }));
    apiMock.fetchHubUsage.mockImplementationOnce(() => new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ orgId }) => useHubUsage({ sub: 'user-1', orgId }, { pollMs: 0 }),
      { initialProps: { orgId: 'org-a' } },
    );
    rerender({ orgId: 'org-b' });
    await act(async () => { answerOrgA({ reachable: true, included_percent_remaining: 42 }); });
    expect(result.current.usage).toBeNull();
  });

  // The window signal only starts once something subscribes, and outside
  // Code Mode this hook is the only subscriber.
  it('subscribes to app visibility and refreshes on restore', async () => {
    const { unmount } = renderHook(() => useHubUsage({ sub: 'user-1' }, { pollMs: 0 }));
    await act(async () => { await Promise.resolve(); });
    expect(visibility.listeners.size).toBe(1);
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(1);

    await act(async () => { visibility.listeners.forEach((listener) => listener()); });
    expect(apiMock.fetchHubUsage).toHaveBeenCalledTimes(2);

    unmount();
    expect(visibility.listeners.size).toBe(0);
  });
});
