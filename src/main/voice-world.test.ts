import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorld, worldWindows } from './voice-world';

const attention = (over: Record<string, unknown> = {}) => ({
  front: { app: 'Google Chrome', pid: 710, own: false },
  window: { title: 'Signup form', id: 104 },
  focused: { role: 'textfield', name: 'Company', selection: 'Acme Inc', range: [0, 8] },
  under_pointer: { role: 'textfield', name: 'Email', app: 'Google Chrome', pid: 710, window_id: 104 },
  pointer: { x: 640, y: 410 },
  space: 3,
  clipboard_count: 41,
  ...over,
});
const windowsRead = (extra: Record<string, unknown>[] = []) => ({
  everywhere: [
    { id: 104, pid: 710, app: 'Google Chrome', title: 'Signup form', desktop: 1, on_screen: true, x: 0, y: 0, width: 800, height: 600 },
    { id: 205, pid: 811, app: 'Terminal', title: 'zsh', desktop: null, on_screen: false, x: 0, y: 0, width: 600, height: 400 },
    ...extra,
  ],
  desktops: { current: 1, list: [{ id: 3, number: 1, display: 0, index: 1, full_screen: false }] },
});

describe('worldWindows', () => {
  it('flags minimized windows, own windows and cowork widgets', () => {
    const got = worldWindows(windowsRead([{ id: 300, pid: 1, app: 'MindsHub Cowork', title: '', desktop: 1, on_screen: true, own: true }]), new Set([300]));
    expect(got.find((w) => w.id === 205)).toMatchObject({ minimized: true, desktop: null });
    expect(got.find((w) => w.id === 104)).toMatchObject({ minimized: false, desktop: 1, bounds: { w: 800, h: 600 } });
    expect(got.find((w) => w.id === 300)).toMatchObject({ own: true, cowork_widget: true });
  });
  it('reads nothing from an answer without windows', () => {
    expect(worldWindows(null)).toEqual([]);
    expect(worldWindows({ everywhere: [{ title: 'no id' }] })).toEqual([]);
  });
});

describe('createWorld', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function make(reads: { attention?: () => Promise<Record<string, unknown>> } = {}) {
    const deps = {
      attention: vi.fn(reads.attention ?? (async () => attention())),
      windows: vi.fn(async () => windowsRead()),
      observe: vi.fn(async () => ({ elements: { table_id: 't9', items: [{ n: 1, role: 'button', label: 'Send' }] } })),
      now: () => Date.now(),
      setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
    return { deps, world: createWorld(deps) };
  }

  it('senses at 5 Hz, reads windows and elements on a front change, and keeps no selection text', async () => {
    const { deps, world } = make();
    world.start();
    await vi.advanceTimersByTimeAsync(1_000);
    world.stop();
    expect(deps.attention.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(deps.observe).toHaveBeenCalledTimes(1);
    const s = world.snapshot();
    expect(s.front).toMatchObject({ app: 'Google Chrome', window_id: 104 });
    expect(s.focused).toEqual({ role: 'textfield', name: 'Company', selection_chars: 8 });
    expect(JSON.stringify(s)).not.toContain('Acme Inc');
    expect(s.elements?.table_id).toBe('t9');
    expect(s.windows).toHaveLength(2);
  });

  it('bumps the version only when the world changes', async () => {
    let space = 3;
    const { world } = make({ attention: async () => attention({ space }) });
    world.start();
    await vi.advanceTimersByTimeAsync(600);
    const v = world.version();
    await vi.advanceTimersByTimeAsync(600);
    expect(world.version()).toBe(v);
    const seen: number[] = [];
    world.onChange((s) => seen.push(s.v));
    space = 4;
    await vi.advanceTimersByTimeAsync(400);
    world.stop();
    expect(world.version()).toBeGreaterThan(v);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('reads the window list every second when idle, more often while acting, and keeps the last picture on a failed read', async () => {
    let fail = false;
    const { deps, world } = make({ attention: async () => { if (fail) throw new Error('helper gone'); return attention(); } });
    world.start();
    await vi.advanceTimersByTimeAsync(3_000);
    const idle = deps.windows.mock.calls.length;
    world.setActing(true);
    await vi.advanceTimersByTimeAsync(3_000);
    const acting = deps.windows.mock.calls.length - idle;
    expect(acting).toBeGreaterThan(idle);
    fail = true;
    const before = world.snapshot();
    await vi.advanceTimersByTimeAsync(600);
    world.stop();
    expect(world.snapshot().front).toEqual(before.front);
    expect(world.stats().failed).toBeGreaterThan(0);
  });

  it('never overlaps reads', async () => {
    let inFlight = 0;
    let most = 0;
    const { world } = make({ attention: async () => { inFlight += 1; most = Math.max(most, inFlight); await new Promise((r) => { setTimeout(r, 450); }); inFlight -= 1; return attention(); } });
    world.start();
    await vi.advanceTimersByTimeAsync(2_000);
    world.stop();
    expect(most).toBe(1);
  });

  it('reads again after an action when invalidated', async () => {
    const { deps, world } = make();
    world.start();
    await vi.advanceTimersByTimeAsync(400);
    const n = deps.observe.mock.calls.length;
    world.invalidate();
    await vi.advanceTimersByTimeAsync(400);
    world.stop();
    expect(deps.observe.mock.calls.length).toBe(n + 1);
  });
});
