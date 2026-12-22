// The background evals are B1 and B3 (tests/voice-computer/offline/background.test.ts); these pin the rules.
import { describe, expect, it, vi } from 'vitest';
import { BACKGROUND_WORDS, connectorFirst, createScreenGate, takesScreen } from './voice-background';
import { helperCommands } from './voice-executor';
import { BG_REFUSED, createRuntime } from './voice-runtime';

describe('the background lane', () => {
  it('knows what takes the screen, and sets a field by Accessibility alone when asked to', () => {
    expect(takesScreen({ kind: 'read.window' })).toBe(false);
    expect(takesScreen({ kind: 'connector.call' })).toBe(false);
    expect(takesScreen({ kind: 'element.press' })).toBe(true);
    expect(takesScreen({ kind: 'element.set', args: { text: 'x' } })).toBe(true);
    expect(takesScreen({ kind: 'element.set', args: { text: 'x', background: true } })).toBe(false);
    expect(helperCommands({ id: 'a', lane: 'bg', kind: 'element.set', target: { element_id: 3 }, args: { text: 'Lighthouse', background: true } })).toEqual([{ op: 'el_set', n: 3, text: 'Lighthouse' }]);
  });
  it('sends connector work to Anton, not the screen', () => {
    expect(connectorFirst('summarize my inbox')).toBe(true);
    expect(connectorFirst("list who's in the design review")).toBe(true);
    expect(connectorFirst('open the invoice email')).toBe(false);
    expect(connectorFirst('send the form')).toBe(false);
    expect(BACKGROUND_WORDS.test('Without switching, put it there')).toBe(true);
    expect(BACKGROUND_WORDS.test('put it there')).toBe(false);
  });
  it('the runtime refuses an action on the bg lane that would take the screen', () => {
    const step = vi.fn(() => ({ done: true }));
    const rt = createRuntime({ now: () => 0, setTimer: () => 1, clearTimer: () => {}, worldVersion: () => 1, executor: () => ({ step }) });
    rt.start();
    rt.apply({ op: 'append', lane: 'bg', actions: [{ id: 'k', lane: 'bg', kind: 'key.press' }, { id: 'r', lane: 'bg', kind: 'read.window' }] });
    expect(rt.phase('k')).toBe('failed');
    expect(rt.events(0).find((e) => e.id === 'k')).toMatchObject({ type: 'failed', error: BG_REFUSED });
    expect(rt.queue('bg').pending).toEqual(['r']);
  });
  it('the screen gate asks once, when the person is idle; "not now" holds until they ask again', () => {
    let t = 0;
    const ask = vi.fn();
    const gate = createScreenGate({ now: () => t, ask });
    gate.input(0);
    t = 1500;
    expect(gate.tick()).toBe('waiting');
    t = 2100;
    expect(gate.tick()).toBe('asking');
    expect(gate.tick()).toBe('asking');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(gate.answer(false)).toBe('held');
    t = 9000;
    expect(gate.tick()).toBe('held');
    gate.again();
    expect(gate.tick()).toBe('asking');
    expect(gate.answer(true)).toBe('granted');
    expect(gate.asks()).toBe(1);
    expect(gate.idleFor()).toBe(9000);
  });
});
