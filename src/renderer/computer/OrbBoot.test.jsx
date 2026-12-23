import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { BOOT_END_MS, BOOT_FADE_MS, BOOT_GATHER_MS, BOOT_MS, BOOT_QUICK_MS, OrbBootRing, useOrbBoot } from './OrbBoot';

// The owner's reference: the bear orb's ring boots as a call starts, and has no border at all with no call.
describe('the orb ring as a call starts and ends', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const still = () => false;

  it('boots once per start: dashes gather, fuse, settle; then nothing', () => {
    const hook = renderHook(({ on, live }) => useOrbBoot(on, live, still), { initialProps: { on: false, live: false } });
    expect(hook.result.current.stage).toBe('none');
    hook.rerender({ on: true, live: false });
    expect(hook.result.current.stage).toBe('gathering');
    act(() => { vi.advanceTimersByTime(BOOT_GATHER_MS); });
    // Live after the dashes gathered: the boot goes on as it was.
    hook.rerender({ on: true, live: true });
    expect(hook.result.current.stage).toBe('gathering');
    act(() => { vi.advanceTimersByTime(BOOT_MS - BOOT_GATHER_MS); });
    expect(hook.result.current.stage).toBe('none');
    // Still on: no second boot.
    hook.rerender({ on: true, live: true });
    expect(hook.result.current.stage).toBe('none');
  });

  it('live before the dashes gathered: the fuse alone, in 200 ms', () => {
    const hook = renderHook(({ on, live }) => useOrbBoot(on, live, still), { initialProps: { on: false, live: false } });
    hook.rerender({ on: true, live: false });
    act(() => { vi.advanceTimersByTime(300); });
    hook.rerender({ on: true, live: true });
    expect(hook.result.current.stage).toBe('quick');
    act(() => { vi.advanceTimersByTime(BOOT_QUICK_MS); });
    expect(hook.result.current.stage).toBe('none');
  });

  it('the call over: the ring shrinks to a dot; reduced motion fades each way in 150 ms', () => {
    const hook = renderHook(({ on, reduce }) => useOrbBoot(on, false, () => reduce), { initialProps: { on: true, reduce: false } });
    hook.rerender({ on: false, reduce: false });
    expect(hook.result.current.stage).toBe('ending');
    act(() => { vi.advanceTimersByTime(BOOT_END_MS); });
    expect(hook.result.current.stage).toBe('none');
    hook.rerender({ on: true, reduce: true });
    expect(hook.result.current).toEqual({ stage: 'gathering', still: true });
    act(() => { vi.advanceTimersByTime(BOOT_FADE_MS); });
    expect(hook.result.current.stage).toBe('none');
  });

  it('draws twelve dashes on one circle, nothing when idle', () => {
    const { container, rerender } = render(<OrbBootRing stage="none" still={false} />);
    expect(container.querySelector('svg')).toBeNull();
    rerender(<OrbBootRing stage="gathering" still={false} />);
    expect(container.querySelector('svg').getAttribute('data-stage')).toBe('gathering');
    expect(container.querySelector('circle').getAttribute('pathLength')).toBe('120');
  });

  it('the CSS: no border, ring or shadow with no call; the boot, the fuse and the end; fades under reduced motion', () => {
    const css = readFileSync(path.join(__dirname, 'computer-widget.css'), 'utf-8');
    expect(css).toMatch(/\.cw-orb\[data-call="off"\] \{ border-color: transparent; box-shadow: none; \}/);
    expect(css).toMatch(/\.cw-orb\[data-call="off"\] \.cw-ring \{ display: none; \}/);
    expect(css).toMatch(/\.cw-boot--gathering \.cw-boot-ring \{ animation: cw-boot-gather 1800ms/);
    expect(css).toMatch(/@keyframes cw-boot-gather \{[\s\S]*scale\(1\.04\)/);
    expect(css).toMatch(/\.cw-boot--quick \.cw-boot-ring \{ animation: cw-boot-fuse 200ms/);
    expect(css).toMatch(/\.cw-boot--ending \.cw-boot-ring \{ animation: cw-boot-end 420ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.cw-boot \.cw-boot-ring \{ animation: cw-boot-fade 150ms/);
  });
});
