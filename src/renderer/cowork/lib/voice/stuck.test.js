import { describe, expect, it } from 'vitest';
import { goalPlace, stuckQuestion, stuckReason } from './stuck';

const at = (screen, act = '', extra = {}) => ({ screen, window: 'W', focus: '', act, ...extra });

describe('stuckReason', () => {
  it('is unsure after two unsure steps in a row, and missing when the target is not in the table', () => {
    expect(stuckReason({ seen: [at('a')], unsure: 1 })).toBe('');
    expect(stuckReason({ seen: [at('a')], unsure: 2 })).toBe('unsure');
    expect(stuckReason({ seen: [at('a')], missing: true })).toBe('missing');
  });

  it('is a loop when a screen comes back, or the same action on the same control repeats, within 4 steps', () => {
    expect(stuckReason({ seen: [at('a', 'click c1'), at('b', 'click c2'), at('a', 'click c3')] })).toBe('loop');
    expect(stuckReason({ seen: [at('a', 'click c1'), at('b', 'click c2'), at('c', 'click c1')] })).toBe('loop');
    // Further back than 4 steps: not a loop.
    expect(stuckReason({ seen: [at('a', 'click c1'), at('b', 'click c2'), at('c', 'click c3'), at('d', 'click c4'), at('e', 'click c1')] })).toBe('');
    expect(stuckReason({ seen: [at('a', 'click c1'), at('b', 'type c2'), at('c', 'click c3')] })).toBe('');
  });

  it('is no progress after 4 steps with the window, the focus and the table unchanged', () => {
    const same = [at('a'), at('a'), at('a'), at('a')];
    expect(stuckReason({ seen: same })).toBe('no_progress');
    expect(stuckReason({ seen: same.slice(1) })).toBe('');
  });
});

describe('the stuck question', () => {
  it('asks the person where it is and what it cannot do, specifically', () => {
    expect(stuckQuestion({ app: 'Zoom', target: 'New Meeting' })).toBe('I can\'t get to "New Meeting" in Zoom. Can you point me to it?');
    expect(stuckQuestion({ app: 'Slack', tried: 'acme_daily_stats' })).toBe('I can\'t get to "acme_daily_stats" in Slack. Can you point me to it?');
    expect(stuckQuestion({ app: 'Slack' })).toBe('I\'m stuck in Slack. Where should I go?');
    expect(stuckQuestion()).toBe('I\'m stuck. Where should I go?');
    // One short sentence: never the objective, the window, a plan; a long name is cut.
    const long = stuckQuestion({ app: 'Slack', tried: 'x'.repeat(200), objective: 'SECRET objective', window: 'SECRET window', plan: ['SECRET plan'] });
    expect(long).not.toMatch(/SECRET/);
    expect(long.length).toBeLessThan(100);
  });
});

// ENG-5836, the owner's 17:03 call: "I can't get to "return" in Slack".
describe("the stuck question names the goal's place, never a key", () => {
  it('builds the place from the objective and puts it first', () => {
    expect(goalPlace({ inputs: { channel: 'daily stats' } })).toBe('the daily stats channel');
    expect(goalPlace({ inputs: { dm: 'Ana' } })).toBe('the Ana conversation');
    expect(goalPlace({ inputs: {} })).toBe('');
    expect(stuckQuestion({ app: 'Slack', tried: 'return', place: 'the daily stats channel' })).toBe("I can't get to the daily stats channel in Slack. Can you point me to it?");
  });
});
