// The teach evals are T1, T3 and T5 (tests/voice-computer/offline/teach.test.ts); these pin the rules.
import { describe, expect, it } from 'vitest';
import type { AttentionEntry } from './computer-attention';
import { anchorsFrom, demonstration, personFilled, repeatDemonstration, stepFromInput } from './voice-teach';

const entry = (t: number, over: Partial<AttentionEntry> = {}): AttentionEntry => ({ t, app: 'Google Chrome', pid: 1, window: 'Page', window_id: 9, space: 2, focused: null, under: null, pointer: null, clipboard_count: 5, ms: 3, ...over });
const chart = { role: 'image', name: 'Revenue', app: 'Google Chrome', window_id: 9, bounds: { x: 100, y: 100, width: 200, height: 100 } };

describe('anchorsFrom', () => {
  it('anchors what was shown as the words began, named, with a crop, never the selection text', () => {
    const timeline = [entry(0, { under: chart, url: 'https://example.com/chart' }), entry(250, { under: chart }), entry(900, { under: { ...chart, name: 'Other' } })];
    const [a] = anchorsFrom(timeline, [{ t: 200, text: 'This is the revenue chart.' }]);
    expect(a).toMatchObject({ name: 'revenue chart', element: { role: 'image', label: 'Revenue' }, desktop: 2, crop: { x: 84, y: 84, width: 232, height: 132 } });
    const sel = anchorsFrom([entry(0, { focused: { role: 'table', name: 'Q3', selection: 'secret cells' } }), entry(250, { focused: { role: 'table', name: 'Q3', selection: 'secret cells' } })], [{ t: 300, text: 'Look at these.' }]);
    expect(sel[0].selection).toEqual({ kind: 'cells', chars: 12 });
    expect(JSON.stringify(sel)).not.toContain('secret');
    expect(anchorsFrom(timeline, [{ t: 200, text: 'Thanks a lot.' }])).toEqual([]);
  });
});

describe('demonstration', () => {
  it('keeps steps in order, aligned to their words, with no typed text and the clipboard as a count', () => {
    const timeline = [entry(0), entry(250, { under: { role: 'textfield', name: 'Name', app: 'Google Chrome', window_id: 9 } }), entry(500, { focused: { role: 'textfield', name: 'Name' } }), entry(750, { focused: { role: 'textfield', name: 'Name' }, clipboard_count: 6 })];
    const steps = demonstration([{ t: 0, text: 'I put the name in.' }], timeline, [{ t: 450, kind: 'click', element: { role: 'textfield', label: 'Name' } }, { t: 600, kind: 'type', text: 'Dana' }, { t: 700, kind: 'key', keys: ['cmd', 'c'] }, { t: 710, kind: 'key', keys: ['a'] }]);
    expect(steps.map((s) => s.kind)).toEqual(['say', 'click', 'focus', 'key', 'clipboard']);
    expect(steps[1]).toMatchObject({ said: 0, aligned_ms: 450 });
    expect(JSON.stringify(steps)).not.toContain('Dana');
    expect(stepFromInput({ t: 1, kind: 'type', text: 'x' })).toBeNull();
    expect(stepFromInput({ t: 1, kind: 'scroll', direction: 'down' })).toEqual({ t: 1, kind: 'scroll', direction: 'down' });
  });
  it("knows the fields the person filled, and repeats what they showed for the next ones", () => {
    const steps = demonstration([{ t: 0, text: 'See this row' }], [entry(0), entry(250, { focused: { role: 'row', name: 'row 1', selection: 'x' } })], [{ t: 900, kind: 'click', element: { role: 'textfield', label: 'record 1' } }]);
    expect([...personFilled(steps, [{ label: 'record 1', value: 'done' }, { label: 'record 2', value: '' }])]).toEqual(['record 1']);
    expect(personFilled(null, [{ label: 'a', value: 'b' }]).size).toBe(0);
    expect(repeatDemonstration(steps, 2).map((a) => `${a.kind}${a.target ? `:${a.target.label}` : ''}`)).toEqual([
      'element.press:row 2', 'clip.copy', 'element.focus:record 2', 'clip.paste', 'element.press:row 3', 'clip.copy', 'element.focus:record 3', 'clip.paste',
    ]);
    expect(repeatDemonstration([], 2)).toEqual([]);
  });
});
