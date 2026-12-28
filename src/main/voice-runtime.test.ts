// The runtime's full spec is the Q suite (tests/voice-computer/datasets/q-runtime.jsonl); these are its unit checks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type ActionRun, type RuntimeAction } from './voice-runtime';

const act = (id: string, over: Partial<RuntimeAction> = {}): RuntimeAction => ({ id, lane: 'fg', kind: 'key.press', ...over });

describe('createRuntime', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function make(run: (a: RuntimeAction) => ActionRun, extra: Partial<Parameters<typeof createRuntime>[0]> = {}) {
    let world = 1;
    const rt = createRuntime({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      worldVersion: () => world,
      executor: run,
      ...extra,
    });
    return { rt, bumpWorld: () => { world += 1; } };
  }
  const quick: (a: RuntimeAction) => ActionRun = () => ({ step: () => ({ done: true }) });

  it('runs an appended action to done and publishes its outcome and the queue', async () => {
    const { rt } = make(quick);
    rt.start();
    rt.apply({ op: 'append', actions: [act('a')] });
    await vi.advanceTimersByTimeAsync(10);
    expect(rt.phase('a')).toBe('done');
    expect(rt.events().map((e) => e.type)).toEqual(['started', 'done']);
    await vi.advanceTimersByTimeAsync(200);
    expect(rt.status('queue:fg')?.value).toEqual({ current: null, pending: [] });
    rt.stop();
  });

  it('makes a pending action obsolete when its precondition no longer holds', async () => {
    let planned = 1;
    const { rt, bumpWorld } = make(quick, { precondition: (_a, v) => v === planned });
    rt.start();
    bumpWorld();
    rt.apply({ op: 'append', actions: [act('a')] });
    await vi.advanceTimersByTimeAsync(10);
    expect(rt.phase('a')).toBe('obsolete');
    planned = 2;
    rt.apply({ op: 'append', actions: [act('b')] });
    await vi.advanceTimersByTimeAsync(10);
    expect(rt.phase('b')).toBe('done');
    rt.stop();
  });

  it('fails an action that times out, and one whose verify says no', async () => {
    const { rt } = make((a) => (a.id === 'slow' ? { step: () => ({}) } : { step: () => ({ done: true }), verify: async () => false }));
    rt.start();
    rt.apply({ op: 'append', actions: [act('slow', { timeout_ms: 300 }), act('bad')] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rt.events().filter((e) => e.type === 'failed').map((e) => [e.id, e.error])).toEqual([['slow', 'timeout'], ['bad', 'not as expected']]);
    rt.stop();
  });

  it('a failed prepare fails the action; the lane goes on', async () => {
    const { rt } = make((a) => ({ ...(a.id === 'a' ? { prepare: async () => { throw new Error('no such window'); } } : {}), step: () => ({ done: true }) }));
    rt.start();
    rt.apply({ op: 'append', actions: [act('a'), act('b')] });
    await vi.advanceTimersByTimeAsync(500);
    expect(rt.phase('a')).toBe('failed');
    expect(rt.phase('b')).toBe('done');
    rt.stop();
  });

  it('releases a drag when it is stopped', async () => {
    const release = vi.fn();
    const { rt } = make(() => ({ step: () => ({ progress: 0.5 }), release }));
    rt.start();
    rt.apply({ op: 'append', actions: [act('drag', { safe_points: 'release' })] });
    await vi.advanceTimersByTimeAsync(250);
    rt.apply({ op: 'kill' });
    await vi.advanceTimersByTimeAsync(450);
    expect(rt.phase('drag')).toBe('stopped');
    expect(release).toHaveBeenCalled();
    rt.stop();
  });

  it('bumps the epoch on replace, interrupt, clear and kill, not on append', () => {
    const { rt } = make(quick);
    rt.apply({ op: 'append', actions: [] });
    expect(rt.epoch()).toBe(0);
    for (const op of ['replace', 'interrupt', 'clear', 'kill'] as const) rt.apply({ op, lane: 'fg', actions: [] });
    expect(rt.epoch()).toBe(4);
  });

  it('a reader can keep old-epoch events when asked', async () => {
    const { rt } = make(quick);
    const all = rt.reader({ dropOldEpoch: false });
    const fresh = rt.reader();
    rt.start();
    rt.say('one');
    rt.apply({ op: 'clear', lane: 'fg' });
    await vi.advanceTimersByTimeAsync(10);
    expect(all.next().map((e) => e.text)).toEqual(['one']);
    expect(fresh.next()).toEqual([]);
    rt.stop();
  });
});
