/* A MindsHub model list that comes back empty at load is re-fetched until it
   arrives, so one slow listing never leaves a configured person on "Connect a
   provider" until they reload. Nobody configured never polls. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const visibility = vi.hoisted(() => ({ visible: true, listeners: new Set() }));
vi.mock('../code/useAppVisible', () => ({
  isAppVisible: () => visibility.visible,
  subscribeAppVisibility: (listener) => {
    visibility.listeners.add(listener);
    return () => { visibility.listeners.delete(listener); };
  },
}));

import {
  MODEL_LIST_RETRY_DELAYS_MS, MODEL_LIST_RETRY_EVERY_MS, mindsHubConfigured, useModelListRetry,
} from './useModelListRetry';

const setup = (waiting) => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const hook = renderHook((p) => useModelListRetry({ refresh, ...p }), { initialProps: { waiting } });
  return { refresh, ...hook };
};
const focus = () => window.dispatchEvent(new Event('focus'));
const setVisible = (visible) => {
  visibility.visible = visible;
  visibility.listeners.forEach((listener) => listener());
};

afterEach(() => {
  visibility.visible = true;
  visibility.listeners.clear();
  vi.useRealTimers();
});

describe('useModelListRetry', () => {
  it('retries after 2s, 5s, 10s and 20s, then every 30s, while the list is empty', () => {
    vi.useFakeTimers();
    const { refresh } = setup(true);
    expect(MODEL_LIST_RETRY_DELAYS_MS).toEqual([2_000, 5_000, 10_000, 20_000]);
    expect(MODEL_LIST_RETRY_EVERY_MS).toBe(30_000);

    vi.advanceTimersByTime(1_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(20_000);
    expect(refresh).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(30_000);
    expect(refresh).toHaveBeenCalledTimes(6);
  });

  it('stops as soon as the list arrives', () => {
    vi.useFakeTimers();
    const { refresh, rerender } = setup(true);
    vi.advanceTimersByTime(2_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    rerender({ waiting: false });
    vi.advanceTimersByTime(10 * 60_000);
    focus();
    setVisible(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('never retries while the list is there or nothing is configured', () => {
    vi.useFakeTimers();
    const { refresh } = setup(false);
    vi.advanceTimersByTime(10 * 60_000);
    focus();
    setVisible(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('retries at once when the window regains focus, and keeps one schedule', () => {
    vi.useFakeTimers();
    const { refresh } = setup(true);
    vi.advanceTimersByTime(1_000);
    focus();
    expect(refresh).toHaveBeenCalledTimes(1);

    // The 2s timer the focus replaced does not fire as well; the next wait is the backoff's second.
    vi.advanceTimersByTime(4_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('waits while the app is hidden and retries at once when it shows again', () => {
    vi.useFakeTimers();
    const { refresh } = setup(true);
    act(() => setVisible(false));
    vi.advanceTimersByTime(5 * 60_000);
    expect(refresh).not.toHaveBeenCalled();

    act(() => setVisible(true));
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('starts no timer while hidden from the start, and begins on the first show', () => {
    vi.useFakeTimers();
    visibility.visible = false;
    const { refresh } = setup(true);
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();
    act(() => setVisible(true));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps its schedule when the refresh callback changes, and calls the latest one', () => {
    vi.useFakeTimers();
    const { refresh, rerender } = setup(true);
    vi.advanceTimersByTime(1_500);
    const next = vi.fn().mockResolvedValue(undefined);
    rerender({ waiting: true, refresh: next });
    vi.advanceTimersByTime(500);
    expect(refresh).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('cancels its timer and listeners on unmount', () => {
    vi.useFakeTimers();
    const { refresh, unmount } = setup(true);
    unmount();
    vi.advanceTimersByTime(10 * 60_000);
    focus();
    expect(refresh).not.toHaveBeenCalled();
    expect(visibility.listeners.size).toBe(0);
  });
});

describe('mindsHubConfigured', () => {
  const READY_MINDS = { status: 'ok', config_ready: true, provider: 'minds_cloud' };

  it.each([
    ['counts the hosted web app, whatever /health said', { hostedMindsHub: true, health: { status: 'offline' } }, true],
    ['counts a server whose resolved planning provider is MindsHub and ready', { hostedMindsHub: false, health: READY_MINDS }, true],
    ['does not count a desktop with nobody signed in', { hostedMindsHub: false, health: { ...READY_MINDS, config_ready: false } }, false],
    ['does not count a server that resolves planning to another provider', { hostedMindsHub: false, health: { ...READY_MINDS, provider: 'anthropic' } }, false],
    ['does not count a server /health has not answered', { hostedMindsHub: false, health: { status: 'offline' } }, false],
  ])('%s', (_case, input, expected) => {
    expect(mindsHubConfigured({ platformUi: true, ...input })).toBe(expected);
  });

  it("never counts a build without the platform UI (the operator's picker)", () => {
    expect(mindsHubConfigured({ platformUi: false, hostedMindsHub: true, health: READY_MINDS })).toBe(false);
  });
});
