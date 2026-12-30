import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { resetBrowserPaneShareForTests, setBrowserPaneShare, useBrowserPaneShare } from './browserPaneWidth';
import { useNativeOverlayOpen } from './nativeOverlay';

const STORAGE_NAME = 'anton.browserPane.share';

beforeEach(() => {
  window.localStorage.clear();
  resetBrowserPaneShareForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the browser pane width', () => {
  it('starts at half the chat area', () => {
    const { result } = renderHook(() => useBrowserPaneShare());
    expect(result.current.share).toBe(0.5);
  });

  it('reads the stored width, clamped to the divider bounds', () => {
    window.localStorage.setItem(STORAGE_NAME, '0.64');
    expect(renderHook(() => useBrowserPaneShare()).result.current.share).toBe(0.64);
    resetBrowserPaneShareForTests();
    window.localStorage.setItem(STORAGE_NAME, '0.95');
    expect(renderHook(() => useBrowserPaneShare()).result.current.share).toBe(0.78);
    resetBrowserPaneShareForTests();
    window.localStorage.setItem(STORAGE_NAME, 'wide');
    expect(renderHook(() => useBrowserPaneShare()).result.current.share).toBe(0.5);
  });

  it('clamps and stores each change', () => {
    const { result } = renderHook(() => useBrowserPaneShare());
    act(() => result.current.setShare(0.1));
    expect(result.current.share).toBe(0.32);
    expect(window.localStorage.getItem(STORAGE_NAME)).toBe('0.32');
  });

  it('works without storage, for this run only', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = renderHook(() => useBrowserPaneShare());
    expect(result.current.share).toBe(0.5);
    act(() => result.current.setShare(0.6));
    expect(result.current.share).toBe(0.6);
  });

  it('gives every user of the hook the same width', () => {
    const a = renderHook(() => useBrowserPaneShare());
    const b = renderHook(() => useBrowserPaneShare());
    act(() => setBrowserPaneShare(0.7));
    expect(a.result.current.share).toBe(0.7);
    expect(b.result.current.share).toBe(0.7);
  });

  it('parks the native view while the caller drags, and only that caller drags', () => {
    const a = renderHook(() => ({ pane: useBrowserPaneShare(), overlay: useNativeOverlayOpen() }));
    const b = renderHook(() => useBrowserPaneShare());
    act(() => a.result.current.pane.setResizing(true));
    expect(a.result.current.overlay).toBe(true);
    expect(b.result.current.resizing).toBe(false);
    act(() => a.result.current.pane.setResizing(false));
    expect(a.result.current.overlay).toBe(false);
  });
});
