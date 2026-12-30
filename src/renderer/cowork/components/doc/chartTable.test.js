// A chart's data as an editable table, and the table's ops back into the chart.
import { describe, it, expect } from 'vitest';
import { editOwnData, MAX_SERIES, readNumber, tableOfOwnData } from './chartTable';

const data = { x: ['Q1', 'Q2'], series: [{ name: 'Plan', values: [10, null] }, { name: 'Fact', values: [1500, -2] }] };
const texts = (table) => table.rows.map((r) => table.columns.map((c) => r.cells[c.id]));

describe('tableOfOwnData', () => {
  it('lists the labels, then a number column per series', () => {
    const table = tableOfOwnData(data, 'Label');
    expect(table.columns.map((c) => [c.name, c.kind])).toEqual([['Label', 'text'], ['Plan', 'number'], ['Fact', 'number']]);
    expect(texts(table)).toEqual([['Q1', '10', '1500'], ['Q2', '', '-2']]);
  });

  it('offers only what the chart can take', () => {
    const tools = (n) => tableOfOwnData({ x: [], series: Array.from({ length: n }, () => ({ name: 'S', values: [] })) }, 'Label').columns.map((c) => c.tools);
    expect(tools(1)).toEqual([[], ['rename', 'insert']]);
    expect(tools(2)[2]).toEqual(['rename', 'insert', 'delete']);
    expect(tools(MAX_SERIES)[1]).toEqual(['rename', 'delete']);
  });
});

describe('readNumber', () => {
  it.each([
    ['1,500', 1500], ['$1.5K', 1500], ['-2', -2], ['.5', 0.5], ['-.5', -0.5], ['$.5', 0.5], ['12.', 12], ['1,5', 1.5], ['-12,25', -12.25],
    ['1 500', 1500], ['1\u00a0234\u202f567', 1234567], ['5e3', 5000], ['5e-7', 5e-7],
  ])('reads %s', (text, value) => { expect(readNumber(text)).toBe(value); });

  it.each(['', ' ', '.', '-', 'many', '1 apple', '12-15', '1,5,2', '1 2', '1.2.3', '1e999'])('does not read "%s"', (text) => {
    expect(readNumber(text)).toBeNull();
  });
});

describe('editOwnData', () => {
  const cell = (row, col, value) => editOwnData(data, { op: 'update_cell', row, col, value });

  it('sets a label and a number, and empties a number', () => {
    expect(cell('r1', 'x', 'Half *two*').x).toEqual(['Q1', 'Half *two*']);
    expect(cell('r1', 'y0', '$1.5K').series[0].values).toEqual([10, 1500]);
    expect(cell('r0', 'y0', ' ').series[0].values).toEqual([null, null]);
    expect(data.series[0].values).toEqual([10, null]);
  });

  it('refuses text that is not a number, and a cell that is gone', () => {
    expect(cell('r0', 'y0', 'a lot')).toBeNull();
    expect(cell('r2', 'y0', '1')).toBeNull();
    expect(cell('r0', 'y2', '1')).toBeNull();
  });

  it('adds and deletes rows in every series at once', () => {
    const added = editOwnData(data, { op: 'add_rows', rows: [{}], index: 2 });
    expect(added).toEqual({ x: ['Q1', '', 'Q2'], series: [{ name: 'Plan', values: [10, null, null] }, { name: 'Fact', values: [1500, null, -2] }] });
    expect(editOwnData(data, { op: 'add_rows', rows: [{}] }).x).toEqual(['Q1', 'Q2', '']);
    expect(editOwnData(data, { op: 'delete_rows', rows: ['r0'] })).toEqual({ x: ['Q2'], series: [{ name: 'Plan', values: [null] }, { name: 'Fact', values: [-2] }] });
  });

  it('adds, renames and deletes a series', () => {
    const names = (op) => editOwnData(data, op)?.series.map((s) => s.name);
    expect(names({ op: 'add_column' })).toEqual(['Plan', 'Fact', 'Series 3']);
    expect(names({ op: 'add_column', index: 2 })).toEqual(['Series 3', 'Plan', 'Fact']);
    expect(names({ op: 'add_column', index: 3 })).toEqual(['Plan', 'Series 3', 'Fact']);
    expect(names({ op: 'update_column', col: 'y1', name: 'Actual' })).toEqual(['Plan', 'Actual']);
    expect(names({ op: 'delete_column', col: 'y0' })).toEqual(['Fact']);
  });

  it('keeps between one and the most series a chart takes, and its labels', () => {
    const one = { x: ['Q1'], series: [{ name: 'A', values: [1] }] };
    expect(editOwnData(one, { op: 'delete_column', col: 'y0' })).toBeNull();
    expect(editOwnData(data, { op: 'delete_column', col: 'x' })).toBeNull();
    const full = { x: ['Q1'], series: Array.from({ length: MAX_SERIES }, (_, i) => ({ name: `S${i}`, values: [i] })) };
    expect(editOwnData(full, { op: 'add_column' })).toBeNull();
  });
});
