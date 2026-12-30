// Option layouts an ask_user card can draw instead of its plain list
// (ENG-6108), read from the option values alone: the question protocol is
// unchanged, and a client that doesn't know these shapes shows the list.
//
// The row form: a `select: "many"` card whose every value is named by row,
// `row:value` (`length:30`, `look:brand`, `shape:16:9`, `sound:music`). Each
// row is one line of one-tap choices: one choice per row, except the rows in
// MULTI_ROWS, and the first option of each row starts picked. A row whose
// values start `more:` (`more:music:generated`) is secondary: it waits behind
// "More options". The answer is the picked values, as the agent wrote them.
//
// The voice card: every value is `voice:<id>`. It draws each voice with a ▶
// that plays the option's `preview` (a file in the conversation's project,
// when the server passes one), and the first voice starts picked.

const ROW_VALUE = /^(more:)?([a-z][a-z0-9_-]{0,31}):(.+)$/;
const VOICE_VALUE = /^voice:(.+)$/;

/** Rows that take several choices; every other row takes one. */
export const MULTI_ROWS = new Set(['shape', 'sound']);

/** Rows the card names in every language; any other row shows its own name. */
export const KNOWN_ROWS = new Set(['length', 'look', 'shape', 'sound', 'music', 'voice', 'pace', 'language', 'quality']);

/** `{ secondary, row, value }` for a value named by row, or null. */
export function parseRowValue(value) {
  const match = ROW_VALUE.exec(typeof value === 'string' ? value : '');
  if (!match) return null;
  return { secondary: !!match[1], row: match[2], value: match[3] };
}

/**
 * The rows of a card that draws as the row form, in the order they first
 * appear, or null when it draws as a list: not `select: "many"`, an option
 * not named by row, or a single unknown row (which may just be a value with
 * a colon in it).
 * Each row: `{ name, secondary, multi, options }`.
 */
export function rowForm(card) {
  const options = Array.isArray(card?.options) ? card.options : [];
  if (card?.select !== 'many' || options.length < 2) return null;
  const rows = [];
  const byName = new Map();
  for (const option of options) {
    const parsed = parseRowValue(option?.value);
    if (!parsed) return null;
    let row = byName.get(parsed.row);
    if (!row) {
      row = { name: parsed.row, secondary: parsed.secondary, multi: MULTI_ROWS.has(parsed.row), options: [] };
      byName.set(parsed.row, row);
      rows.push(row);
    }
    // A row is secondary only when all its values say so.
    if (!parsed.secondary) row.secondary = false;
    row.options.push(option);
  }
  if (rows.length === 1 && !KNOWN_ROWS.has(rows[0].name)) return null;
  // Every row secondary would hide the whole card: show them all.
  if (rows.every((row) => row.secondary)) rows.forEach((row) => { row.secondary = false; });
  return rows;
}

/** The values the row form starts with: each row's first option. */
export function initialRowPicks(rows) {
  return (rows || []).map((row) => row.options[0]?.value).filter(Boolean);
}

/**
 * `picked` with `value` of `row` chosen (or, in a row that takes several,
 * toggled). A row that takes several keeps at least one choice.
 */
export function pickInRow(picked, row, value) {
  const inRow = new Set(row.options.map((o) => o.value));
  if (!row.multi) return [...picked.filter((v) => !inRow.has(v)), value];
  const rowPicks = picked.filter((v) => inRow.has(v));
  if (rowPicks.includes(value)) {
    return rowPicks.length > 1 ? picked.filter((v) => v !== value) : picked;
  }
  return [...picked, value];
}

/** The picks in the order the card offered them, so the answer reads row by row. */
export function orderedPicks(card, picked) {
  const set = new Set(picked);
  return (card?.options || []).map((o) => o.value).filter((v) => set.has(v));
}

/**
 * The voices of a voice card, `{ id, value, label, detail, preview }` each,
 * or null when it is not one (an option that isn't `voice:<id>`).
 */
export function voiceCard(card) {
  const options = Array.isArray(card?.options) ? card.options : [];
  if (!options.length) return null;
  const voices = [];
  for (const option of options) {
    const match = VOICE_VALUE.exec(typeof option?.value === 'string' ? option.value : '');
    if (!match) return null;
    voices.push({
      id: match[1],
      value: option.value,
      label: option.label || match[1],
      detail: option.detail || '',
      preview: typeof option.preview === 'string' ? option.preview : '',
    });
  }
  return voices;
}
