import { describe, expect, it } from 'vitest';
import { PLAN_LINES, planLines, stuckQuestion, stuckReason } from './stuck';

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

describe('the ladder lines', () => {
  it('varies the plan line, never the same twice in a row', () => {
    const next = planLines();
    const said = [next('Anton'), next('Anton'), next('Anton'), next('Anton')];
    said.slice(1).forEach((line, i) => expect(line).not.toBe(said[i]));
    expect(said[0]).toBe(PLAN_LINES[0].replace('{agent}', 'Anton'));
  });

  it('asks the person where it is and what it cannot do, specifically', () => {
    expect(stuckQuestion({ app: 'Zoom', window: 'Meetings', target: 'New Meeting' }))
      .toBe('I\'m in Zoom on Meetings, but I can\'t find "New Meeting". Where should I click, or should I try something else?');
    expect(stuckQuestion({ where: 'Zoom on the Meetings tab', plan: ['Click New Meeting'] }))
      .toBe('I\'m in Zoom on the Meetings tab, but I can\'t get "Click New Meeting" to work. Where should I click, or should I try something else?');
    expect(stuckQuestion({ objective: 'open the report' }))
      .toBe('I\'m not getting anywhere with "open the report". Where should I click, or should I try something else?');
  });
});
