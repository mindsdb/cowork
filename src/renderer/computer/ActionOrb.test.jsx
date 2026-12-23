import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { AIM_FIRST_MS, AIM_REST_MS } from '../../shared/voice-aim';
import { ActionOrb, MERGE_MS, useActionOrb } from './ActionOrb';

// The owner's design: the bear orb stays home; a smaller orb flies out to each voice step, shows it, and merges back.
describe('the action orb', () => {
  let frames;
  let clock;
  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    clock = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  // Runs the frames up to `ms` from now.
  const run = (ms) => act(() => {
    const until = clock + ms;
    while (clock < until) { clock = Math.min(until, clock + 16); const due = frames.splice(0); due.forEach((f) => f(clock)); }
  });
  const home = { x: 500, y: 400 };
  const motion = () => false;

  it("flies out to a step's target over main's time, shows the step on landing, then rests and merges home", () => {
    const hook = renderHook(() => useActionOrb(home, motion));
    expect(hook.result.current.orb).toBeNull();
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'click', label: 'Send', ms: 550, x: 100, y: 120 }));
    run(200);
    expect(hook.result.current.orb).toMatchObject({ stage: 'aim', flying: true });
    run(400);
    expect(hook.result.current.orb).toMatchObject({ stage: 'click', x: 100, y: 120, flying: false });
    // With no point: the stage where it is.
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'think', label: '', ms: 0 }));
    expect(hook.result.current.orb.stage).toBe('think');
    act(() => hook.result.current.end('done'));
    expect(hook.result.current.orb.stage).toBe('done');
    act(() => { vi.advanceTimersByTime(AIM_REST_MS); });
    run(AIM_FIRST_MS + 50);
    expect(hook.result.current.orb).toBeNull();
    expect(hook.result.current.merging).toBe(true);
    act(() => { vi.advanceTimersByTime(MERGE_MS); });
    expect(hook.result.current.merging).toBe(false);
  });

  it('a stop hides it at once; an end with no orb out does nothing', () => {
    const hook = renderHook(() => useActionOrb(home, motion));
    act(() => hook.result.current.end('done'));
    expect(hook.result.current.orb).toBeNull();
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'type', label: '', ms: 300, x: 10, y: 10 }));
    run(400);
    act(() => hook.result.current.end('stopped'));
    expect(hook.result.current.orb).toBeNull();
    expect(hook.result.current.merging).toBe(false);
  });

  it("Anton's preview flies it to the target with its label, and back home", () => {
    const hook = renderHook(() => useActionOrb(home, motion));
    act(() => hook.result.current.preview({ x: 200, y: 100, label: 'Weekly numbers' }));
    run(1500);
    expect(hook.result.current.orb).toMatchObject({ x: 200, y: 100, label: 'Weekly numbers' });
    act(() => hook.result.current.preview(null));
    run(AIM_FIRST_MS + 50);
    expect(hook.result.current.orb).toBeNull();
  });

  it('reduced motion: it jumps, and no ripple when it goes home', () => {
    const hook = renderHook(() => useActionOrb(home, () => true));
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'click', label: '', ms: 550, x: 100, y: 120 }));
    run(16);
    expect(hook.result.current.orb).toMatchObject({ stage: 'click', x: 100, y: 120 });
    act(() => hook.result.current.preview(null));
    run(16);
    expect(hook.result.current.orb).toBeNull();
    expect(hook.result.current.merging).toBe(false);
  });

  it('thinks beside the bear orb while it is home, and goes back in when the thinking is over; out, it thinks where it is', () => {
    const hook = renderHook(() => useActionOrb(home, motion));
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'think', label: '', ms: 0 }));
    run(300);
    expect(hook.result.current.orb).toMatchObject({ stage: 'think', x: home.x - 38, y: home.y - 30 });
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'clear', label: '', ms: 0 }));
    expect(hook.result.current.orb).toBeNull();
    expect(hook.result.current.merging).toBe(true);
    // Out at a target: the thinking shows there, and clearing it leaves the orb there.
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'click', label: '', ms: 300, x: 50, y: 60 }));
    run(400);
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'think', label: '', ms: 0 }));
    expect(hook.result.current.orb).toMatchObject({ stage: 'think', x: 50, y: 60 });
    act(() => hook.result.current.aim({ kind: 'aim', stage: 'clear', label: '', ms: 0 }));
    expect(hook.result.current.orb).toMatchObject({ stage: 'aim', x: 50, y: 60 });
  });

  it('draws the stage as data-action, the scroll direction, and the label', () => {
    const { container, rerender } = render(<ActionOrb orb={null} />);
    expect(container.firstChild).toBeNull();
    rerender(<ActionOrb orb={{ x: 5, y: 6, stage: 'scroll', dir: 'up', label: 'List' }} />);
    const el = container.querySelector('.cw-action');
    expect(el.getAttribute('data-action')).toBe('scroll');
    expect(el.getAttribute('data-dir')).toBe('up');
    expect(el.style.left).toBe('5px');
    expect(container.querySelector('.cw-action-label').textContent).toBe('List');
  });

  it('every stage has its look, and all of them hold still under reduced motion', () => {
    const css = readFileSync(path.join(__dirname, 'computer-widget.css'), 'utf-8');
    for (const stage of ['click', 'double', 'type', 'scroll', 'drag', 'look', 'think', 'ask', 'done', 'stuck']) {
      expect(css).toMatch(new RegExp(`\\.cw-action\\[data-action="${stage}"\\]`));
    }
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.cw-action \.cw-action-orb, \.cw-action \.cw-action-fill, \.cw-action \.cw-action-orb::after \{ animation: none; transform: none; \}/);
    expect(css).toMatch(/\.cw-action \{[^}]*pointer-events: none/);
  });
});
