import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { askToNotify, useAutoPauseNotifications } from './useAutoPauseNotifications';

const paused = { id: 's1', title: 'Weekly digest', enabled: false, state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z' };

describe('useAutoPauseNotifications', () => {
  let shown;
  let FakeNotification;

  beforeEach(() => {
    localStorage.clear();
    shown = [];
    FakeNotification = class {
      static permission = 'granted';
      static requestPermission = vi.fn(async () => FakeNotification.permission);
      constructor(title, options) {
        this.title = title;
        this.options = options;
        shown.push(this);
      }
      close() {}
    };
    vi.stubGlobal('Notification', FakeNotification);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('notifies once per pause, without the failure detail, and opens the schedule on click', async () => {
    const onOpen = vi.fn();
    const { rerender } = renderHook(({ list }) => useAutoPauseNotifications(list, onOpen), {
      initialProps: { list: [{ ...paused, lastError: 'token sk-123 rejected' }] },
    });
    await waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0].options.body).toContain('Weekly digest');
    expect(shown[0].options.body).not.toContain('sk-123');

    rerender({ list: [{ ...paused }] });
    await Promise.resolve();
    expect(shown).toHaveLength(1);

    shown[0].onclick();
    expect(onOpen).toHaveBeenCalledWith('s1');
  });

  it('never asks from the poll, and notifies a pause once the user allows it', async () => {
    FakeNotification.permission = 'default';
    const { rerender } = renderHook(({ list }) => useAutoPauseNotifications(list, vi.fn()), {
      initialProps: { list: [paused] },
    });
    await Promise.resolve();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(shown).toHaveLength(0);

    FakeNotification.permission = 'granted';
    rerender({ list: [{ ...paused }] });
    await waitFor(() => expect(shown).toHaveLength(1));
  });

  it('does not notify a denied pause later', async () => {
    FakeNotification.permission = 'denied';
    const { rerender } = renderHook(({ list }) => useAutoPauseNotifications(list, vi.fn()), {
      initialProps: { list: [paused] },
    });
    await Promise.resolve();
    expect(shown).toHaveLength(0);

    FakeNotification.permission = 'granted';
    rerender({ list: [{ ...paused }] });
    await Promise.resolve();
    expect(shown).toHaveLength(0);
  });

  it('does not notify a pause the user already reviewed', async () => {
    FakeNotification.permission = 'default';
    const { result, rerender } = renderHook(({ list }) => useAutoPauseNotifications(list, vi.fn()), {
      initialProps: { list: [paused] },
    });
    act(() => result.current.markReviewed(paused));
    FakeNotification.permission = 'granted';
    rerender({ list: [{ ...paused }] });
    await Promise.resolve();
    expect(shown).toHaveLength(0);
  });

  it('remembers across a restart what was notified and what was reviewed', async () => {
    const first = renderHook(() => useAutoPauseNotifications([paused], vi.fn()));
    await waitFor(() => expect(shown).toHaveLength(1));
    act(() => first.result.current.markReviewed(paused));
    first.unmount();

    const again = renderHook(() => useAutoPauseNotifications([paused], vi.fn()));
    await Promise.resolve();
    expect(shown).toHaveLength(1);

    const later = { ...paused, autoPausedAt: '2026-10-21T09:00:00Z' };
    again.rerender();
    renderHook(() => useAutoPauseNotifications([later], vi.fn()));
    await waitFor(() => expect(shown).toHaveLength(2));
  });
});

describe('askToNotify', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks only while the user has not answered', () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    askToNotify();
    expect(requestPermission).toHaveBeenCalledTimes(1);

    for (const permission of ['granted', 'denied']) {
      vi.stubGlobal('Notification', { permission, requestPermission });
      askToNotify();
    }
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a notification API', () => {
    vi.stubGlobal('Notification', undefined);
    expect(() => askToNotify()).not.toThrow();
  });
});
