import { describe, expect, it, vi } from 'vitest';
import {
  ATTENTION_KEEP_MS, ATTENTION_POLL_MS, attentionChanged, attentionEntry, attentionLine, createAttention, DEICTIC, pointedTargets, thinRead,
} from './computer-attention';

// The helper's `attention` (contract v1.9) on a form in a harness browser window.
const raw = (over: Record<string, unknown> = {}) => ({
  front: { app: 'Google Chrome', pid: 710, own: false },
  window: { title: 'harness form', id: 7 },
  space: 6,
  focused: { role: 'textfield', name: 'Company' },
  under_pointer: { role: 'textfield', name: 'Company', app: 'Google Chrome', pid: 710, window_id: 7 },
  pointer: { x: 100, y: 200 },
  clipboard_count: 41,
  ms: 4,
  ...over,
});

describe('one attention read', () => {
  it('keeps the front window, the focused element and its selection, what is under the pointer, the clipboard count', () => {
    expect(attentionEntry(raw({ focused: { role: 'textfield', name: 'Company', selection: 'Acme' } }), 5)).toEqual({
      t: 5, app: 'Google Chrome', pid: 710, window: 'harness form', window_id: 7, space: 6,
      focused: { role: 'textfield', name: 'Company', selection: 'Acme' },
      under: { role: 'textfield', name: 'Company', app: 'Google Chrome', window_id: 7 },
      pointer: { x: 100, y: 200 }, clipboard_count: 41, ms: 4,
    });
  });

  it("never a secure field, never Cowork's own window as where they look; a helper without it gives the window list", () => {
    expect(attentionEntry(raw({ focused: { role: 'textfield', name: 'Password', secure: true } }), 0).focused).toBeNull();
    expect(attentionEntry(raw({ front: { app: 'Cowork', pid: 1, own: true } }), 0).app).toBe('');
    const fromWindows = attentionEntry({ frontmost: { app: 'Terminal', pid: 3, own: false }, pointer: { x: 1, y: 2 }, windows: [] }, 0);
    expect(fromWindows).toMatchObject({ app: 'Terminal', focused: null, under: null, pointer: { x: 1, y: 2 } });
    expect(thinRead(fromWindows)).toBe(true);
    expect(attentionEntry(null, 0).app).toBe('');
  });

  it('a change is focus, selection, window, desktop, what is under the pointer or the clipboard count; not the pointer alone', () => {
    const a = attentionEntry(raw(), 0);
    expect(attentionChanged(a, attentionEntry(raw({ pointer: { x: 5, y: 5 } }), 1))).toBe(false);
    expect(attentionChanged(a, attentionEntry(raw({ clipboard_count: 42 }), 1))).toBe(true);
    expect(attentionChanged(a, attentionEntry(raw({ under_pointer: { role: 'textfield', name: 'Email', app: 'Google Chrome' } }), 1))).toBe(true);
    expect(attentionChanged(undefined, a)).toBe(true);
  });

  it('points with "this", "here", "that", "it", "where I\'m pointing"; not "the terminal"', () => {
    for (const w of ['copy this', 'type Lighthouse here', 'paste it into that', "type it where I'm pointing"]) expect(DEICTIC.test(w)).toBe(true);
    expect(DEICTIC.test('go to my terminal and type ls')).toBe(false);
  });
});

describe('show, then let go: the targets shown in order, with the words around them', () => {
  it('"this is the name… and this is the email… now fill them from the terminal"', () => {
    const at = (t: number, name: string) => attentionEntry(raw({ under_pointer: { role: 'textfield', name, app: 'Google Chrome' }, focused: null }), t);
    const timeline = [at(0, 'Name'), at(1500, 'Email')];
    const words = [
      { t: 200, text: 'this is the name' },
      { t: 1600, text: 'this is the name and this is the email' },
      { t: 3000, text: 'this is the name and this is the email now fill them from the terminal' },
    ];
    const pointed = pointedTargets(timeline, words);
    expect(pointed.map((p) => [p.name, p.words])).toEqual([
      ['Name', 'this is the name'],
      ['Email', 'and this is the email now fill them from the terminal'],
    ]);
    const line = attentionLine({ at: timeline[0], last: timeline[1], timeline, pointed, deictic: false, thin: false });
    expect(line).toContain('Shown in order: 1. the textfield "Name" (saying "this is the name"); 2. the textfield "Email"');
  });

  it('a selection is a target too, and the line says only its length', () => {
    const sel = attentionEntry(raw({ focused: { role: 'textfield', name: 'Notes', selection: 'secret plan' } }), 0);
    const pointed = pointedTargets([sel]);
    expect(pointed.map((p) => p.kind)).toEqual(['pointed', 'selected']);
    const line = attentionLine({ at: sel, last: sel, timeline: [sel], pointed, deictic: true, thin: false });
    expect(line).toContain('text selected (11 characters, the input "selection")');
    expect(line).not.toContain('secret plan');
  });
});

describe('createAttention', () => {
  function setup(reads: unknown[]) {
    let t = 1000;
    const timers: { fn: () => void; at: number }[] = [];
    const read = vi.fn(async () => { t += 3; return reads.length > 1 ? reads.shift() : reads[0]; });
    const frame = vi.fn(async () => ({ image: 'QUJD', width: 768, height: 480 }));
    const trace = vi.fn();
    const attention = createAttention({
      read, now: () => t, frame, trace,
      setTimer: (fn, ms) => { const timer = { fn, at: t + ms }; timers.push(timer); return timer; },
      clearTimer: (id) => { const i = timers.indexOf(id as never); if (i >= 0) timers.splice(i, 1); },
    });
    const tick = async (n = 1) => {
      for (let i = 0; i < n; i += 1) {
        const next = timers.shift();
        if (!next) return;
        t = Math.max(t, next.at);
        next.fn();
        await new Promise((r) => { setTimeout(r, 0); });
      }
    };
    return { attention, read, frame, trace, tick, advance: (ms: number) => { t += ms; } };
  }

  it('a snapshot at speech start, a timeline of what changed while they spoke, taken once with the cost of each read', async () => {
    const { attention, tick, trace } = setup([raw(), raw(), raw({ under_pointer: { role: 'textfield', name: 'Email', app: 'Google Chrome' } }), raw()]);
    await attention.start();
    await tick(3);
    attention.stop();
    const took = attention.take('type Lighthouse here');
    expect(took?.timeline.map((e) => e.under?.name)).toEqual(['Company', 'Email', 'Company']);
    expect(took?.deictic).toBe(true);
    // A good read: no frame.
    expect(took?.frame).toBeUndefined();
    expect(trace).toHaveBeenCalledWith('attention_take', expect.objectContaining({ entries: 3, deictic: true, frame_sent: false, capture_ms: 3, captures: 4 }));
    expect(attention.take('again')).toBeNull();
  });

  it('the frame goes only when the words point and the read says too little', async () => {
    const empty = { front: { app: 'Preview', pid: 9, own: false }, window: { title: 'scan', id: 3 }, clipboard_count: 1 };
    const a = setup([empty]);
    await a.attention.start();
    await new Promise((r) => { setTimeout(r, 0); });
    expect(a.frame).toHaveBeenCalledWith('Preview');
    expect(a.attention.take('what is this')?.frame).toEqual({ image: 'QUJD', width: 768, height: 480 });
    const b = setup([empty]);
    await b.attention.start();
    await new Promise((r) => { setTimeout(r, 0); });
    expect(b.attention.take('open my terminal')?.frame).toBeUndefined();
  });

  it('small talk: nothing takes it, and it is gone after 30 s or at the next speech start', async () => {
    const { attention, advance } = setup([raw()]);
    await attention.start();
    advance(ATTENTION_KEEP_MS + 1);
    expect(attention.take('copy this')).toBeNull();
    await attention.start();
    advance(20_000);
    await attention.start();
    expect(attention.take('copy this')?.timeline).toHaveLength(1);
  });

  it('speech that starts again within a few seconds goes on the same timeline (shown in parts)', async () => {
    const { attention, tick, advance } = setup([raw(), raw({ under_pointer: { role: 'textfield', name: 'Email', app: 'Google Chrome' } })]);
    await attention.start();
    attention.stop();
    advance(2000);
    await attention.start();
    advance(ATTENTION_POLL_MS);
    await tick(1);
    expect(attention.take('fill them')?.pointed.map((p) => p.name)).toEqual(['Company', 'Email']);
  });
});

describe('the contract fixture', () => {
  it('reads attention.json (v1.9)', async () => {
    const sample = (await import('./__fixtures__/computer-contract/attention.json')).default;
    expect(attentionEntry(sample, 1)).toMatchObject({
      app: 'Google Chrome', window_id: 104, space: 3, clipboard_count: 41,
      focused: { name: 'Company', selection: 'Acme Inc' }, under: { name: 'Email', window_id: 104 },
    });
  });
});
