import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FRAME_SHIFT_GUARD_MS, useFrameEventGate } from './frameEventGate';

function mountPanel() {
  const panel = document.createElement('div');
  panel.className = 'test-panel';
  panel.getBoundingClientRect = () => ({ left: 600, right: 900, top: 0, bottom: 700, width: 300, height: 700, x: 600, y: 0 });
  document.body.appendChild(panel);
  return panel;
}

describe('useFrameEventGate', () => {
  afterEach(() => {
    document.querySelectorAll('.test-panel').forEach((node) => node.remove());
    vi.useRealTimers();
  });

  it('drops a frame event while the pointer is over the panel', () => {
    mountPanel();
    const { result } = renderHook(() => useFrameEventGate({ panelSelector: '.test-panel' }));
    fireEvent.pointerMove(document.body, { clientX: 700, clientY: 100 });
    expect(result.current()).toBe(false);
  });

  it('lets one through when the pointer went over the preview', () => {
    mountPanel();
    const { result } = renderHook(() => useFrameEventGate({ panelSelector: '.test-panel' }));
    fireEvent.pointerMove(document.body, { clientX: 700, clientY: 100 });
    // Entering the iframe: only its pointerover reaches this document.
    fireEvent.pointerOver(document.body, { clientX: 300, clientY: 100 });
    expect(result.current()).toBe(true);
  });

  it('lets at most one through per interval', () => {
    vi.useFakeTimers();
    mountPanel();
    const { result } = renderHook(() => useFrameEventGate({ panelSelector: '.test-panel' }));
    fireEvent.pointerOver(document.body, { clientX: 300, clientY: 100 });
    expect(result.current()).toBe(true);
    expect(result.current()).toBe(false);
    vi.advanceTimersByTime(FRAME_SHIFT_GUARD_MS);
    expect(result.current()).toBe(true);
  });

  it('lets one through before any pointer movement and with no panel', () => {
    const { result } = renderHook(() => useFrameEventGate({ panelSelector: '.test-panel' }));
    expect(result.current()).toBe(true);
  });
});
