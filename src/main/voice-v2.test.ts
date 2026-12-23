import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVoiceV2, V2_IDLE_MS, voiceV2Enabled } from './voice-v2';

const attention = (over: Record<string, unknown> = {}) => ({ front: { app: 'Google Chrome', pid: 710 }, window: { id: 11, title: 'Signup form' }, space: 3, ...over });
const windows = { everywhere: [{ id: 11, pid: 710, app: 'Google Chrome', title: 'Signup form', desktop: 1, on_screen: true }, { id: 12, pid: 710, app: 'Google Chrome', title: 'Other', desktop: 1, on_screen: true }], desktops: { current: 1, list: [] } };

describe('voice v2 in the call', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function make(att: () => Record<string, unknown> = () => attention()) {
    const act = vi.fn(async (input: unknown) => ({ results: ((input as { commands: unknown[] }).commands).map(() => ({ ok: true })) }));
    const ops = { attention: vi.fn(async () => att()), windows: vi.fn(async () => windows), act };
    const v2 = createVoiceV2({ ops: () => ops, now: () => Date.now() });
    return { v2, ops, act };
  }
  async function run<T>(p: Promise<T>): Promise<T> {
    let out: T | undefined;
    let done = false;
    void p.then((v) => { out = v; done = true; });
    for (let i = 0; i < 100 && !done; i += 1) await vi.advanceTimersByTimeAsync(50);
    return out as T;
  }

  it('is on by default, and off only when COWORK_VOICE_V2 says so', () => {
    expect(voiceV2Enabled({})).toBe(true);
    expect(voiceV2Enabled({ COWORK_VOICE_V2: '1' })).toBe(true);
    expect(voiceV2Enabled({ COWORK_VOICE_V2: '' })).toBe(true);
    for (const off of ['0', 'false', 'OFF', ' no ']) expect(voiceV2Enabled({ COWORK_VOICE_V2: off })).toBe(false);
  });

  it("runs an /act body's commands one at a time on the call's table, and answers as the helper does", async () => {
    const { v2, act } = make();
    const answer = await run(v2.act({ table_id: 't1', frame_seq: 4, commands: [{ op: 'el_focus', n: 2 }, { op: 'el_type', n: 2, text: 'hello' }] }));
    expect(answer).toEqual({ results: [{ ok: true }, { ok: true }] });
    expect(act.mock.calls.map((c) => c[0])).toEqual([
      { frame_seq: 4, table_id: 't1', commands: [{ op: 'el_focus', n: 2 }] },
      { frame_seq: 4, table_id: 't1', commands: [{ op: 'el_type', n: 2, text: 'hello' }] },
    ]);
    expect(v2.running()).toBe(true);
    await vi.advanceTimersByTimeAsync(V2_IDLE_MS + 100);
    expect(v2.running()).toBe(false);
  });

  it("passes back how each command landed (the helper's via, and whether it scrolled into view), nothing else of its answer", async () => {
    const { v2, act } = make();
    act.mockImplementationOnce(async () => ({ results: [{ ok: true, via: 'hid-events', scrolled: true, observed: null, at: 1 }] }) as never);
    act.mockImplementationOnce(async () => ({ results: [{ ok: true, observed: null }] }) as never);
    const answer = await run(v2.act({ table_id: 't1', commands: [{ op: 'el_press', n: 2 }, { op: 'el_focus', n: 3 }] }));
    expect(answer).toEqual({ results: [{ ok: true, via: 'hid-events', scrolled: true }, { ok: true }] });
  });

  it('never sends a step once another window came to the front: the window changed', async () => {
    let front = 11;
    const { v2, act } = make(() => attention({ window: { id: front, title: front === 11 ? 'Signup form' : 'Other' } }));
    await run(v2.act({ table_id: 't1', commands: [{ op: 'press', keys: ['return'] }] }));
    // The call reads window 11's table, then another window comes up before its step arrives.
    v2.noteElements({ table_id: 't2', items: [{ n: 4, role: 'button', name: 'Send' }] });
    act.mockClear();
    front = 12;
    await vi.advanceTimersByTimeAsync(400);
    const answer = await run(v2.act({ table_id: 't2', commands: [{ op: 'el_press', n: 4 }] })) as { results: { ok: boolean; error?: string }[]; v2?: { why: string } };
    expect(answer.v2?.why).toBe('another window came to the front');
    expect(answer.results[0].ok).toBe(false);
    expect(act).not.toHaveBeenCalled();
  });

  it('a spoken key (Escape, Ctrl+C, an arrow, Tab) goes to the terminal in front however its title spins, never stale', async () => {
    // A terminal running a CLI chat (made up): its title spins, and a read now and then misses its window id.
    let reads = 0;
    const spinning = () => {
      reads += 1;
      return attention({ front: { app: 'Terminal', pid: 4242 }, window: reads % 2 ? { id: 21, title: `demo — ${'⠋⠙⠹'[reads % 3]} thinking — 80×24` } : { title: 'demo — ⠸ working — 80×24' } });
    };
    const { v2, act } = make(spinning);
    for (const keys of [['escape'], ['ctrl', 'c'], ['up'], ['tab']]) {
      act.mockClear();
      const answer = await run(v2.act({ commands: [{ op: 'press', keys }], front: true })) as { results: { ok: boolean }[] };
      expect(answer.results[0].ok, keys.join('+')).toBe(true);
      expect(act).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300);
    }
  });

  it('a kill stops typing between chunks', async () => {
    const { v2, act } = make();
    act.mockImplementation(async (input: unknown) => { await new Promise((r) => { setTimeout(r, 300); }); return { results: ((input as { commands: unknown[] }).commands).map(() => ({ ok: true })) }; });
    const p = v2.act({ table_id: 't1', commands: [{ op: 'type', text: 'x'.repeat(200) }] });
    await vi.advanceTimersByTimeAsync(500);
    v2.kill();
    const answer = await run(p) as { results: { ok: boolean; error?: string }[] };
    expect(answer.results[0]).toEqual({ ok: false, error: 'stopped' });
    expect(act.mock.calls.length).toBeLessThan(9);
  });

  it('answers not ready without a helper', async () => {
    const v2 = createVoiceV2({ ops: () => null, now: () => Date.now() });
    expect(await v2.act({ commands: [{ op: 'press', keys: ['return'] }] })).toEqual({ results: [{ ok: false, error: 'not_ready' }] });
    expect(v2.kill()).toEqual({ ok: true });
  });
});
