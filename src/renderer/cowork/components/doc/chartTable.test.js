// A chart's data as an editable table, and the table's ops back into the chart.
import { describe, it, expect } from 'vitest';
import { editOwnData, MAX_SERIES, tableOfOwnData, tableOfSource } from './chartTable';

const own = { id: 'b_c', type: 'chart', x: ['Q1', 'Q2'], series: [{ name: 'Plan', values: [10, null] }, { name: 'Fact', values: [1500, -2] }] };
const data = { x: own.x, series: own.series };
const texts = (table) => table.rows.map((r) => table.columns.map((c) => r.cells[c.id]));

describe('tableOfOwnData', () => {
  it('lists the labels, then a number column per series', () => {
    const table = tableOfOwnData(own, { labelName: 'Label' });
    expect(table.columns.map((c) => [c.name, c.kind])).toEqual([['Label', 'text'], ['Plan', 'number'], ['Fact', 'number']]);
    expect(texts(table)).toEqual([['Q1', '10', '1500'], ['Q2', '', '-2']]);
  });

  it('keeps a number as typed only while it reads as the stored one', () => {
    const shown = (text) => texts(tableOfOwnData(own, { labelName: 'Label', typed: { 'r0:y1': text } }))[0][2];
    expect(shown('1,500')).toBe('1,500');
    expect(shown('1500.0')).toBe('1500.0');
    expect(shown('1,600')).toBe('1500');
  });
});

describe('editOwnData', () => {
  const cell = (row, col, value) => editOwnData(data, { op: 'update_cell', row, col, value });

  it('sets a label and a number, and empties a number', () => {
    expect(cell('r1', 'x', 'Half *two*').x).toEqual(['Q1', 'Half *two*']);
    expect(cell('r1', 'y0', '$1.5K').series[0].values).toEqual([10, 1500]);
    expect(cell('r0', 'y0', ' ').series[0].values).toEqual([null, null]);
    expect(own.series[0].values).toEqual([10, null]);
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

describe('tableOfSource', () => {
  const table = {
    id: 'b_t', type: 'table', rows: [{ id: 'r_1', cells: { c_o: 'Ann', c_v: 'Acme', c_p: '12' } }],
    columns: [{ id: 'c_o', name: 'Owner', kind: 'text' }, { id: 'c_p', name: 'Price', kind: 'number' }, { id: 'c_v', name: 'Vendor', kind: 'text' }],
  };
  const chart = (source) => ({ id: 'b_c', type: 'chart', source: { table: 'b_t', ...source } });
  const tab = { blocks: [table] };

  it('shows only the columns the chart draws, the labels first, each once', () => {
    expect(tableOfSource(chart({ x: 'Vendor', y: ['price'] }), tab)).toEqual({ ...table, columns: [table.columns[2], table.columns[1]] });
    expect(tableOfSource(chart({ x: 'Price', y: ['Price'] }), tab).columns).toEqual([table.columns[1]]);
  });

  it('has nothing to show without the table or its label column', () => {
    expect(tableOfSource(chart({ x: 'Vendor', y: ['Price'] }), { blocks: [] })).toBeNull();
    expect(tableOfSource(chart({ x: 'Gone', y: ['Price'] }), tab)).toBeNull();
  });
});
