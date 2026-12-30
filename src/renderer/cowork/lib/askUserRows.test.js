import { describe, it, expect } from 'vitest';
import { initialRowPicks, orderedPicks, parseRowValue, pickInRow, rowForm, voiceCard } from './askUserRows';

const card = (values, over = {}) => ({ select: 'many', options: values.map((value) => ({ value, label: value })), ...over });

describe('the row form (ENG-6108)', () => {
  it('reads a value named by row, a secondary one, and a value with colons of its own', () => {
    expect(parseRowValue('length:30')).toEqual({ secondary: false, row: 'length', value: '30' });
    expect(parseRowValue('shape:16:9')).toEqual({ secondary: false, row: 'shape', value: '16:9' });
    expect(parseRowValue('more:music:generated')).toEqual({ secondary: true, row: 'music', value: 'generated' });
    expect(parseRowValue('Postgres')).toBeNull();
    expect(parseRowValue('has space:x')).toBeNull();
  });

  it('groups the options by row in the order they come, and knows which take several', () => {
    const rows = rowForm(card(['length:30', 'length:15', 'shape:16:9', 'shape:1:1', 'more:music:generated', 'more:music:synth']));
    expect(rows.map((r) => [r.name, r.multi, r.secondary, r.options.length])).toEqual([
      ['length', false, false, 2], ['shape', true, false, 2], ['music', false, true, 2],
    ]);
    expect(initialRowPicks(rows)).toEqual(['length:30', 'shape:16:9', 'more:music:generated']);
  });

  it('is the list for a single-choice card, a value not named by row, or one unknown row', () => {
    expect(rowForm(card(['length:30', 'length:15'], { select: 'one' }))).toBeNull();
    expect(rowForm(card(['length:30', 'plain']))).toBeNull();
    expect(rowForm(card(['https://a.example', 'https://b.example']))).toBeNull();
    expect(rowForm(card(['length:30', 'length:15']))).not.toBeNull();
  });

  it('shows every row when all of them say they are secondary', () => {
    const rows = rowForm(card(['more:length:30', 'more:look:bold']));
    expect(rows.every((r) => !r.secondary)).toBe(true);
  });

  it('picks one per row, toggles in a row that takes several, and never empties it', () => {
    const [length, shape] = rowForm(card(['length:30', 'length:15', 'shape:16:9', 'shape:1:1']));
    let picks = ['length:30', 'shape:16:9'];
    picks = pickInRow(picks, length, 'length:15');
    expect(picks).toEqual(['shape:16:9', 'length:15']);
    picks = pickInRow(picks, shape, 'shape:1:1');
    expect(picks).toContain('shape:1:1');
    picks = pickInRow(picks, shape, 'shape:16:9');
    picks = pickInRow(picks, shape, 'shape:1:1');
    expect(picks.filter((v) => v.startsWith('shape:'))).toEqual(['shape:1:1']);
    expect(orderedPicks(card(['length:30', 'length:15', 'shape:16:9', 'shape:1:1']), picks)).toEqual(['length:15', 'shape:1:1']);
  });
});

describe('the voice card', () => {
  it('reads voices from voice:<id> values (anything else on an option is ignored)', () => {
    expect(voiceCard({ options: [{ value: 'voice:a', label: 'Ada', detail: 'warm', preview: 'v/a.mp3' }] }))
      .toEqual([{ id: 'a', value: 'voice:a', label: 'Ada', detail: 'warm' }]);
    expect(voiceCard({ options: [{ value: 'voice:a' }, { value: 'other' }] })).toBeNull();
    expect(voiceCard({ options: [] })).toBeNull();
  });
});
