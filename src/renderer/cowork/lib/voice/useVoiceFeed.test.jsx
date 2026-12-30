import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVoiceFeed } from './useVoiceFeed';

afterEach(() => { vi.useRealTimers(); });

describe('useVoiceFeed', () => {
  // Main's feed is read only once main's runtime is known to be here (host.onVoiceRuntime), which may be after the
  // window loads: the feed then starts, never stays off for the session.
  it('reads nothing until main\'s runtime is known, then polls the feed', async () => {
    vi.useFakeTimers();
    let known = null;
    const runtime = vi.fn((fn) => { known = fn; return () => { known = null; }; });
    let on = true;
    const ready = () => on;
    const cards = [{ card_id: 'c1', t: Date.now(), title: 'Open the report' }];
    const nav = vi.fn(async () => ({ cards }));
    const { result, unmount } = renderHook(() => useVoiceFeed({ nav, runtime, ready, pollMs: 1000 }));
    expect(nav).not.toHaveBeenCalled();
    await act(async () => { known(); });
    expect(nav).toHaveBeenCalledWith('feed', {});
    expect(result.current.cards).toEqual(cards);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(nav).toHaveBeenCalledTimes(2);
    // Computer control off: main isn't asked (it would refuse) until it's on again.
    on = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(nav).toHaveBeenCalledTimes(2);
    on = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(nav).toHaveBeenCalledTimes(3);
    unmount();
    expect(known).toBeNull();
  });

  it('on the web (no runtime ever) nothing is read', () => {
    const nav = vi.fn();
    renderHook(() => useVoiceFeed({ nav, runtime: () => () => {}, ready: () => true }));
    expect(nav).not.toHaveBeenCalled();
  });
});
