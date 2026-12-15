// A chart's data as a table TableBlock can edit, and TableBlock's ops turned
// back into edits of where the data lives: the chart's own numbers, or the
// doc's table it draws from.
import { chartData, toNumber } from './docModel';

// The doc format's limit (the server refuses a chart with more).
export const MAX_SERIES = 8;

const LABELS = 'x';
const columnId = (i) => `y${i}`;
const rowId = (i) => `r${i}`;
const indexOf = (id) => Number(id.slice(1));
const cellText = (v) => (v == null ? '' : String(v));

/** The key of a cell of the chart's own data, for the text typed in it (`typed` below). */
export const cellKey = (row, col) => `${row}:${col}`;

/**
 * The chart's own data as a table. Its rows and columns have no ids of their
 * own, so their places stand in. `typed` holds the text the person typed per
 * cell: "1,500" stays as typed while it still reads as the stored number,
 * instead of turning into "1500" under the caret. Its labels and numbers are
 * plain text, where a doc table's cells are inline Markdown (`plain`).
 */
export function tableOfOwnData(block, { labelName, typed = {} }) {
  const series = block.series || [];
  return {
    id: block.id,
    type: 'table',
    columns: [
      { id: LABELS, name: labelName, kind: 'text', plain: true },
      ...series.map((s, i) => ({ id: columnId(i), name: s.name, kind: 'number', plain: true })),
    ],
    rows: (block.x || []).map((label, r) => ({
      id: rowId(r),
      cells: Object.fromEntries([[LABELS, label], ...series.map((s, i) => {
        const text = typed[cellKey(rowId(r), columnId(i))];
        const value = s.values[r] ?? null;
        return [columnId(i), text != null && toNumber(text) === value ? text : cellText(value)];
      })]),
    })),
  };
}

function newSeriesName(series) {
  const taken = new Set(series.map((s) => s.name));
  let n = series.length + 1;
  while (taken.has(`Series ${n}`)) n += 1;
  return `Series ${n}`;
}

const withAt = (list, at, item) => list.map((v, i) => (i === at ? item : v));
const insertAt = (list, at, items) => [...list.slice(0, at), ...items, ...list.slice(at)];
// An op's index counts from 1; none is the end (docModel's opIndex).
const placeOf = (index, length) => (index > 0 ? Math.min(length, index - 1) : length);

/**
 * `{ x, series }` after one of TableBlock's ops on the chart's own data, or
 * null when the op can't apply: text that isn't a number, a row or series no
 * longer there, the last series, one too many.
 */
export function editOwnData({ x, series }, op) {
  switch (op.op) {
    case 'update_cell': {
      const r = indexOf(op.row);
      if (r >= x.length) return null;
      if (op.col === LABELS) return { x: withAt(x, r, op.value), series };
      const i = indexOf(op.col);
      const value = op.value.trim() ? toNumber(op.value) : null;
      if (!series[i] || (value == null && op.value.trim())) return null;
      return { x, series: withAt(series, i, { ...series[i], values: withAt(series[i].values, r, value) }) };
    }
    case 'add_rows': {
      const at = placeOf(op.index, x.length);
      return {
        x: insertAt(x, at, op.rows.map(() => '')),
        series: series.map((s) => ({ ...s, values: insertAt(s.values, at, op.rows.map(() => null)) })),
      };
    }
    case 'delete_rows': {
      const gone = new Set(op.rows.map(indexOf));
      const keep = (_, r) => !gone.has(r);
      return { x: x.filter(keep), series: series.map((s) => ({ ...s, values: s.values.filter(keep) })) };
    }
    case 'add_column': {
      if (series.length >= MAX_SERIES) return null;
      // The labels take the first place among the columns.
      const at = Math.max(0, placeOf(op.index, series.length + 1) - 1);
      return { x, series: insertAt(series, at, [{ name: newSeriesName(series), values: x.map(() => null) }]) };
    }
    case 'delete_column': {
      const i = indexOf(op.col);
      if (op.col === LABELS || !series[i] || series.length === 1) return null;
      return { x, series: series.filter((_, n) => n !== i) };
    }
    case 'update_column': {
      const i = indexOf(op.col);
      if (op.col === LABELS || !series[i] || !op.name) return null;
      return { x, series: withAt(series, i, { ...series[i], name: op.name }) };
    }
    default:
      return null;
  }
}

/** The doc's table narrowed to the columns the chart draws; its ids are the table's own. */
export function tableOfSource(block, tab) {
  const { table, columns } = chartData(block, tab);
  return table && columns ? { ...table, columns } : null;
}
