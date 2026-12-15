// A chart's data as a table TableBlock can edit, and TableBlock's ops turned
// back into edits of where the data lives: the chart's own numbers, or the
// doc's table it draws from.
import { normName, positionOf, toNumber } from './docModel';

// The doc format's limit (the server refuses a chart with more).
export const MAX_SERIES = 8;

const LABELS = 'x';
const columnId = (i) => `y${i}`;
const rowId = (i) => `r${i}`;
const indexOf = (id) => Number(id.slice(1));

/**
 * A number typed in the chart's own data, null for other text. It is stored as
 * a number, so this reads more than a doc table's cell may hold (toNumber):
 * ".5", "12.", "1 500", "1,5" and "5e-7".
 */
export function readNumber(text) {
  const s = text.trim().replace(/(\d)[\s\u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
  if (/^[+-]?\d+(\.\d+)?e[+-]?\d+$/i.test(s)) return toNumber(Number(s));
  return toNumber(s.replace(/^(\D*)\.(?=\d)/, '$10.').replace(/(\d)\.$/, '$1').replace(/^(\D*\d+),(\d{1,2})(?=\D*$)/, '$1.$2'));
}

/** One number however it is written: "1,500" and 1500. */
const sameNumber = (a, b) => readNumber(a) !== null && readNumber(a) === readNumber(b);

/**
 * The chart's own data as a table. Its rows and columns have no ids of their
 * own, so their places stand in. Its labels and numbers are plain text, where
 * a doc table's cells are inline Markdown.
 */
export function tableOfOwnData({ x, series }, labelName) {
  const tools = ['rename', ...(series.length < MAX_SERIES ? ['insert'] : []), ...(series.length > 1 ? ['delete'] : [])];
  return {
    type: 'table',
    columns: [
      { id: LABELS, name: labelName, kind: 'text', plain: true, tools: [] },
      ...series.map((s, i) => ({ id: columnId(i), name: s.name, kind: 'number', plain: true, same: sameNumber, tools })),
    ],
    rows: x.map((label, r) => ({
      id: rowId(r),
      cells: Object.fromEntries([[LABELS, label], ...series.map((s, i) => [columnId(i), String(s.values[r] ?? '')])]),
    })),
  };
}

/**
 * Whether an op gives a column the name another one has, the ones not shown
 * included. A chart finds its columns by name, so the two would become one.
 */
export const takesName = (table, op) => op.op === 'update_column' && op.name != null
  && table.columns.some((c) => c.id !== op.col && normName(c.name) === normName(op.name));

/** The doc's table narrowed to the columns the chart draws; its ids are the table's own. */
export const tableOfSource = (table, columns) => ({ ...table, columns: columns.map((c) => ({ ...c, tools: ['rename', 'sort'] })) });

function newSeriesName(series) {
  const taken = new Set(series.map((s) => s.name));
  let n = series.length + 1;
  while (taken.has(`Series ${n}`)) n += 1;
  return `Series ${n}`;
}

const withAt = (list, at, item) => list.map((v, i) => (i === at ? item : v));
const insertAt = (list, at, items) => [...list.slice(0, at), ...items, ...list.slice(at)];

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
      const value = readNumber(op.value);
      if (!series[i] || (value == null && op.value.trim())) return null;
      return { x, series: withAt(series, i, { ...series[i], values: withAt(series[i].values, r, value) }) };
    }
    case 'add_rows': {
      const at = positionOf(op.index, x.length);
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
      const at = Math.max(0, positionOf(op.index, series.length + 1) - 1);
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
