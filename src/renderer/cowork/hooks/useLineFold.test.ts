import { describe, expect, it } from 'vitest';
import { foldHeight, type LineBox } from './useLineFold';

const lines = (count: number, start = 100, step = 18, height = 15): LineBox[] =>
  Array.from({ length: count }, (_, index) => ({ top: start + index * step, bottom: start + index * step + height }));

describe('foldHeight', () => {
  it('cuts between the last line shown and the next one', () => {
    expect(foldHeight(lines(11), 100, 10)).toBe(9 * 18 + 15 + 1.5);
  });

  it('never folds text of the most lines or fewer', () => {
    expect(foldHeight(lines(10), 100, 10)).toBeNull();
    expect(foldHeight([], 100, 10)).toBeNull();
  });

  it('counts pieces of text on one line once, whatever their heights and order', () => {
    const mixed = lines(10).flatMap(line => [{ top: line.top + 2, bottom: line.bottom - 1 }, line]).reverse();
    expect(foldHeight(mixed, 100, 10)).toBeNull();
  });

  it('leaves out the gap above a heading that starts the hidden part', () => {
    const shown = lines(10);
    expect(foldHeight([...shown, { top: shown[9].bottom + 40, bottom: shown[9].bottom + 55 }], 100, 10)).toBe(9 * 18 + 15 + 3);
  });
});
