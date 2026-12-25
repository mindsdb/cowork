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

  it('gathers twelve dashes that come in spread out, one after another over 1.1 s; then the ring; nothing when idle', () => {
    const { container, rerender } = render(<OrbBootRing stage="none" still={false} />);
    expect(container.querySelector('svg')).toBeNull();
    rerender(<OrbBootRing stage="gathering" still={false} />);
    expect(container.querySelector('svg').getAttribute('data-stage')).toBe('gathering');
    const dashes = [...container.querySelectorAll('.cw-boot-dash')];
    expect(dashes).toHaveLength(12);
    const delay = (i) => parseInt(dashes[i].style.getPropertyValue('--d'), 10);
    // The first two are opposite each other; the last comes by 1.1 s.
    const byDelay = dashes.map((_, i) => i).sort((a, b) => delay(a) - delay(b));
    expect(Math.abs(byDelay[0] - byDelay[1])).toBe(6);
    expect(Math.max(...dashes.map((_, i) => delay(i)))).toBeLessThanOrEqual(1100);
    expect(container.querySelector('.cw-boot-ring')).not.toBeNull();
    // The fuse alone, and the end: no dashes.
    rerender(<OrbBootRing stage="quick" still={false} />);
    expect(container.querySelectorAll('.cw-boot-dash')).toHaveLength(0);
  });

  it('the CSS: no border, ring or shadow with no call; the boot, the fuse and the end; fades under reduced motion', () => {
    const css = readFileSync(path.join(__dirname, 'computer-widget.css'), 'utf-8');
    expect(css).toMatch(/\.cw-orb\[data-call="off"\] \{ border-color: transparent; box-shadow: none; \}/);
    expect(css).toMatch(/\.cw-orb\[data-call="off"\] \.cw-ring \{ display: none; \}/);
    expect(css).toMatch(/\.cw-boot--gathering \.cw-boot-dashes \{ animation: cw-boot-orbit 1800ms/);
    expect(css).toMatch(/\.cw-boot--gathering \.cw-boot-dash \{ opacity: 0;[^}]*animation: cw-boot-dash 460ms ease-out var\(--d/);
    expect(css).toMatch(/@keyframes cw-boot-orbit \{\s*0% \{ transform: rotate\(-110deg\) scale\(1\.15\)/);
    // Only the dashes while they gather: the orb's own border waits for the fuse.
    expect(css).toMatch(/\.cw-orb\[data-boot="gathering"\] \{ border-color: transparent; \}/);
    expect(css).toMatch(/@keyframes cw-boot-fuse-in \{[\s\S]*scale\(1\.04\)/);
    expect(css).toMatch(/\.cw-boot--quick \.cw-boot-ring \{ animation: cw-boot-fuse 200ms/);
    expect(css).toMatch(/\.cw-boot--ending \.cw-boot-ring \{ animation: cw-boot-end 420ms/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.cw-boot \.cw-boot-ring \{ animation: cw-boot-fade 150ms/);
  });
});
