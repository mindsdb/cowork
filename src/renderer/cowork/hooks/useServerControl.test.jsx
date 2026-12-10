import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const STATE = { running: false, starting: false, restarting: false, stopping: false };

const hostMock = vi.hoisted(() => {
  const push = { listener: null, unsubscribe: null };
  return {
    push,
    host: {
      isWeb: false,
      serverInfo: vi.fn(async () => ({ running: true, starting: false, restarting: false, stopping: false })),
      serverStart: vi.fn(async () => ({ running: true })),
      serverStop: vi.fn(async () => ({ running: false })),
      onServerState: vi.fn((cb) => {
        push.listener = cb;
        push.unsubscribe = vi.fn(() => { push.listener = null; });
        return push.unsubscribe;
      }),
    },
  };
});
vi.mock('../../platform/host', () => ({ host: hostMock.host }));

import { useServerControl } from './useServerControl';

const mount = async (refreshDataRef = { current: vi.fn() }) => {
  let hook;
  await act(async () => { hook = renderHook(() => useServerControl({ refreshDataRef })); });
  return { ...hook, refreshDataRef };
};

// Main sends the sidecar's state over the push the hook subscribed to.
const push = (state) => act(() => { hostMock.push.listener({ ...STATE, ...state }); });

beforeEach(() => {
  hostMock.host.isWeb = false;
  hostMock.host.serverInfo.mockReset().mockResolvedValue({ ...STATE, running: true });
  hostMock.host.serverStart.mockReset().mockResolvedValue({ running: true });
  hostMock.host.serverStop.mockReset().mockResolvedValue({ running: false });
  hostMock.host.onServerState.mockClear();
  hostMock.push.listener = null;
  hostMock.push.unsubscribe = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useServerControl', () => {
  it('seeds serverOnline from host.isWeb and polls to running on desktop', async () => {
    const { result } = await mount();
    expect(hostMock.host.serverInfo).toHaveBeenCalled();
    expect(result.current.serverOnline).toBe(true);
    expect(result.current.serverBusy).toBe(false);
  });

  it('does not poll or subscribe in the web shell (seeded online)', async () => {
    hostMock.host.isWeb = true;
    const { result } = await mount();
    expect(hostMock.host.serverInfo).not.toHaveBeenCalled();
    expect(hostMock.host.onServerState).not.toHaveBeenCalled();
    expect(result.current.serverOnline).toBe(true);
  });

  it('handleServerStart flips online and re-fetches ~400ms later', async () => {
    vi.useFakeTimers();
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE });
    const refreshDataRef = { current: vi.fn() };
    let hook;
    act(() => { hook = renderHook(() => useServerControl({ refreshDataRef })); });

    await act(async () => { await hook.result.current.handleServerStart(); });
    expect(hostMock.host.serverStart).toHaveBeenCalled();
    expect(hook.result.current.serverOnline).toBe(true);

    expect(refreshDataRef.current).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(400); });
    expect(refreshDataRef.current).toHaveBeenCalledTimes(1);
  });

  /* A person's Start gives main's restart supervisor its whole budget again;
     a start without it waits for a pending restart and does nothing after a
     give-up. */
  it('handleServerStart asks main for a start by a person', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE });
    const { result } = await mount();
    await act(async () => { await result.current.handleServerStart(); });
    expect(hostMock.host.serverStart).toHaveBeenCalledWith({ byPerson: true });
  });

  it('handleServerStop sets stopping and flips offline', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE });
    const { result } = await mount();
    await act(async () => { await result.current.handleServerStop(); });
    expect(hostMock.host.serverStop).toHaveBeenCalled();
    expect(result.current.serverBusyKind).toBe('stopping');
    expect(result.current.serverOnline).toBe(false);
  });

  describe('main pushes the sidecar state', () => {
    it('subscribes on desktop and unsubscribes on unmount', async () => {
      const { unmount } = await mount();
      expect(hostMock.host.onServerState).toHaveBeenCalledOnce();
      const unsubscribe = hostMock.push.unsubscribe;
      expect(unsubscribe).not.toHaveBeenCalled();
      unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it('a restart reads as offline and starting, and keeps the restart flag', async () => {
      const { result } = await mount();
      push({ restarting: true });
      expect(result.current.serverOnline).toBe(false);
      expect(result.current.serverBusy).toBe(true);
      expect(result.current.serverBusyKind).toBe('starting');
      expect(result.current.serverRestarting).toBe(true);
    });

    it('a running push reads as online and not busy', async () => {
      hostMock.host.serverInfo.mockResolvedValue({ ...STATE, starting: true });
      const { result } = await mount();
      expect(result.current.serverBusy).toBe(true);

      push({ running: true });
      expect(result.current.serverOnline).toBe(true);
      expect(result.current.serverBusy).toBe(false);
      expect(result.current.serverRestarting).toBe(false);
    });

    it('a stopping push reads as busy stopping', async () => {
      const { result } = await mount();
      push({ stopping: true });
      expect(result.current.serverOnline).toBe(false);
      expect(result.current.serverBusy).toBe(true);
      expect(result.current.serverBusyKind).toBe('stopping');
      expect(result.current.serverRestarting).toBe(false);
    });

    it('a crash after the seed settled still reaches the hook', async () => {
      const { result } = await mount();
      expect(result.current.serverOnline).toBe(true);
      push({ restarting: true });
      expect(result.current.serverOnline).toBe(false);
      push({ running: true });
      expect(result.current.serverOnline).toBe(true);
      expect(result.current.serverBusy).toBe(false);
    });
  });

  it('keeps a state pushed while the seed answer was on its way', async () => {
    let answer;
    hostMock.host.serverInfo.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let hook;
    act(() => { hook = renderHook(() => useServerControl({ refreshDataRef: { current: vi.fn() } })); });

    // The sidecar crashes after main read it as running for the seed.
    push({ restarting: true });
    await act(async () => { answer({ ...STATE, running: true }); });

    expect(hook.result.current.serverOnline).toBe(false);
    expect(hook.result.current.serverRestarting).toBe(true);
    expect(hook.result.current.serverBusy).toBe(true);
  });

  it('a seed that finds main restarting starts busy', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE, restarting: true });
    const { result, unmount } = await mount();
    expect(result.current.serverOnline).toBe(false);
    expect(result.current.serverBusy).toBe(true);
    expect(result.current.serverBusyKind).toBe('starting');
    expect(result.current.serverRestarting).toBe(true);
    unmount();
  });

  /* The person's button keeps its busy state until main answers the call, so a
     state change on the way does not flip it back early. */
  it('a push during a local Start does not clear busy, and the answer does', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE });
    let answer;
    hostMock.host.serverStart.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { result } = await mount();

    let start;
    act(() => { start = result.current.handleServerStart(); });
    expect(result.current.serverBusy).toBe(true);
    expect(result.current.serverBusyKind).toBe('starting');

    push({});
    expect(result.current.serverBusy).toBe(true);
    expect(result.current.serverBusyKind).toBe('starting');

    push({ running: true });
    expect(result.current.serverOnline).toBe(true);
    expect(result.current.serverBusy).toBe(true);

    await act(async () => { answer({ running: true }); await start; });
    expect(result.current.serverBusy).toBe(false);
    expect(result.current.serverOnline).toBe(true);
  });

  /* A sidecar that crashes during the credential hand-over still answers a
     start that worked; main has already pushed the restart, which wins. */
  it('a crash pushed during a local Start wins over the start answer', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE });
    let answer;
    hostMock.host.serverStart.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { result } = await mount();

    let start;
    act(() => { start = result.current.handleServerStart(); });
    push({ starting: true });
    push({ restarting: true });

    await act(async () => { answer({ running: true }); await start; });
    expect(result.current.serverOnline).toBe(false);
    expect(result.current.serverBusy).toBe(true);
    expect(result.current.serverBusyKind).toBe('starting');
    expect(result.current.serverRestarting).toBe(true);
  });

  it('a person can stop a restart, and the stop owns the busy state', async () => {
    hostMock.host.serverInfo.mockResolvedValue({ ...STATE, restarting: true });
    let answer;
    hostMock.host.serverStop.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { result } = await mount();
    expect(result.current.serverRestarting).toBe(true);

    let stop;
    act(() => { stop = result.current.handleServerStop(); });
    expect(result.current.serverBusyKind).toBe('stopping');
    expect(result.current.serverRestarting).toBe(false);

    push({});
    expect(result.current.serverBusy).toBe(true);

    await act(async () => { answer({ running: false }); await stop; });
    expect(result.current.serverBusy).toBe(false);
    expect(result.current.serverOnline).toBe(false);
  });
});
