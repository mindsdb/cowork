/* The Work items list's time column and the work item page's title row.
   happy-dom does no layout, so lock the source invariants: a row with Reopen
   and a to-do's "added" time take the room their words need while every other
   row keeps the 112px column, and a long title wraps while the buttons drop
   to their own line in a narrow page. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
function readCss(path: string): string {
  return readFileSync(join(__dirname, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/* The declarations of the one rule that starts a line with exactly `<selector> {`, by property. */
function declarations(css: string, selector: string): Map<string, string> {
  const rules = [...css.matchAll(new RegExp(`(?:^|\\n) *${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
  expect(rules.length, `${selector} not found once`).toBe(1);
  return new Map(rules[0][1].split(';').map(part => part.split(':').map(piece => piece.trim()))
    .filter(pair => pair.length === 2 && pair[0]).map(([property, value]) => [property, value] as [string, string]));
}

const parts = readCss('../parts/parts.css');
const list = readCss('WorkItemsList.css');
const page = readCss('work-item-page.css');
const controls = readCss('work-item-controls.css');
const todo = readCss('todo-page.css');

describe("the Work items list's time column", () => {
  const GROWS = '.factory-work-row .factory-row__time:has(.factory-work-took, .factory-time--words, .btn)';
  const TOOK = '.factory-work-row .factory-row__time:has(.factory-work-took)';

  it('keeps 112px on every other row, so their columns stay in line', () => {
    const column = declarations(parts, '.factory-row__time');
    expect([column.get('flex'), column.get('width')]).toEqual(['none', '112px']);
    /* No rule of the list's sets the column's width but the one for the rows that grow. */
    expect(list.match(/[^\n]*\.factory-row__time[^\n]*\{/g)).toEqual([GROWS + ' {', TOOK + ' {']);
  });

  it("grows past 112px for a row with Reopen and a to-do's added time, up to 55% of the row", () => {
    const grows = declarations(list, GROWS);
    expect([grows.get('width'), grows.get('min-width'), grows.get('max-width')]).toEqual(['auto', '112px', '55%']);
    /* The column's own flex: none holds, so the title gives the room, not the time. */
    expect(grows.has('flex')).toBe(false);
  });

  it('lets a measured Done row alone share its room, in a rule that comes after the one for every row that grows', () => {
    const took = declarations(list, TOOK);
    expect([took.get('flex'), took.get('min-width')]).toEqual(['0 1 auto', '0']);
    expect(list.indexOf(TOOK)).toBeGreaterThan(list.indexOf(GROWS));
  });

  it('cuts the words with an ellipsis before Reopen', () => {
    const time = declarations(list, '.factory-work-row-time > .factory-time');
    expect([time.get('min-width'), time.get('overflow'), time.get('text-overflow')]).toEqual(['0', 'hidden', 'ellipsis']);
    expect(declarations(list, '.factory-work-row-time > .btn').get('flex')).toBe('none');
  });
});

describe("the work item page's title row", () => {
  it('wraps a long title, a word with no break included, and cuts none of it', () => {
    const heading = declarations(page, '.factory-wi-title__heading');
    expect([heading.get('min-width'), heading.get('overflow-wrap')]).toEqual(['0', 'anywhere']);
    for (const property of ['white-space', 'text-overflow', 'overflow', 'max-height', '-webkit-line-clamp']) expect(heading.has(property)).toBe(false);
    const name = declarations(page, '.factory-wi-title__name');
    expect([name.get('white-space'), name.get('max-width')]).toEqual(['normal', '100%']);
    expect(name.has('text-overflow')).toBe(false);
    /* The to-do's page sizes the same heading, and holds it to no line either. */
    expect(declarations(todo, '.factory-todo .factory-wi-title__heading').has('white-space')).toBe(false);
  });

  it('keeps one row on a wide page, and drops the buttons to their own line, at its end, on one under 900px', () => {
    expect(declarations(page.slice(0, page.indexOf('@container factory-wi (')), '.factory-wi-title').has('flex-wrap')).toBe(false);
    const start = page.indexOf('@container factory-wi (width < 900px) {\n  .factory-wi-title {');
    expect(start).toBeGreaterThan(page.indexOf('\n.factory-wi-title {'));
    expect(declarations(page.slice(start, page.indexOf('\n}', start)), '.factory-wi-title').get('flex-wrap')).toBe('wrap');
    expect(declarations(page, '.factory-wi').get('container')).toBe('factory-wi / inline-size');
    const actions = declarations(controls, '.factory-wi-title__actions');
    expect([actions.get('flex'), actions.get('margin-inline-start')]).toEqual(['none', 'auto']);
  });
});
