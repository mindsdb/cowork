import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSidebarNav, SIDEBAR_COLLAPSED_KEY } from './useSidebarNav';

const render = (props) =>
  renderHook((p) => useSidebarNav(p), {
    initialProps: { isNarrow: false, ...props },
  });

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('useSidebarNav', () => {
  it('defaults collapsed=false, popout closed', () => {
    const { result } = render();
    expect(result.current.sidebarCollapsed).toBe(false);
    expect(result.current.navPopoutOpen).toBe(false);
  });

  it('remembers the collapsed choice across mounts (ENG-4923)', () => {
    const first = render();
    act(() => first.result.current.setSidebarCollapsed(true));
    expect(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1');
    first.unmount();
    expect(render().result.current.sidebarCollapsed).toBe(true);
  });

  it('starts expanded when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(render().result.current.sidebarCollapsed).toBe(false);
  });

  it('sidebarPopout is true in the narrow band', () => {
    const { result } = render({ isNarrow: true });
    expect(result.current.sidebarPopout).toBe(true);
  });

  it('the desktop app keeps the sidebar docked in the narrow band', () => {
    const { result } = render({ isNarrow: true, alwaysDocked: true });
    expect(result.current.sidebarPopout).toBe(false);
  });

  it('sidebarPopout stays false on a wide desktop', () => {
    const { result } = render({ isNarrow: false });
    expect(result.current.sidebarPopout).toBe(false);
  });

  it('Escape closes the popout only while it is open', () => {
    const { result } = render();
    act(() => result.current.setNavPopoutOpen(true));
    expect(result.current.navPopoutOpen).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(result.current.navPopoutOpen).toBe(false);
  });

  it('does not listen for Escape when the popout is closed', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    render();
    expect(addSpy.mock.calls.some(([type]) => type === 'keydown')).toBe(false);
  });
});

// ENG-5349: a new person's first visit starts on the rail, saved as their choice.
describe('useSidebarNav on a first visit', () => {
  it('starts collapsed and keeps it after the first task, until they open it', () => {
    const { result, rerender } = render({ firstRun: true });
    expect(result.current.sidebarCollapsed).toBe(true);
    expect(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1');
    rerender({ isNarrow: false, firstRun: false });
    expect(result.current.sidebarCollapsed).toBe(true);
    act(() => result.current.setSidebarCollapsed((c) => !c));
    expect(result.current.sidebarCollapsed).toBe(false);
  });

  it('keeps a choice the person already made', () => {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '0');
    expect(render({ firstRun: true }).result.current.sidebarCollapsed).toBe(false);
  });
});
