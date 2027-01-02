/* The Work items list's time column and the work item page's title row.
   happy-dom does no layout, so lock the source invariants: a row with Reopen
   and a to-do's "added" time take the room their words need while every other
   row keeps the 112px column, a long title wraps while the buttons drop
   to their own line in a narrow page, and a coordinator request's held line
   takes a cell of the request's row. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORK_KINDS } from '../../../../shared/factory-contract';
import { badgeVariants } from '../../components/ui/Badge';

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
const askCards = readCss('../asks/ask-cards.css');

describe("the side bar's agent rows", () => {
  it('uses only variables a style sheet defines', () => {
    const defined = new Set([...readCss('../../styles/globals.css').matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name));
    const used = [...readCss('side-bar-agents.css').matchAll(/var\((--[\w-]+)/g)].map(([, name]) => name);
    expect(used.filter(name => !defined.has(name))).toEqual([]);
  });
});

describe("the Work items list's time column", () => {
  const GROWS = '.factory-work-row .factory-row__time:has(.factory-work-took, .factory-time--words, .btn)';
  const TOOK = '.factory-work-row .factory-row__time:has(.factory-work-took)';
  const BESIDE_A_BUTTON = '.factory-work-row:has(.factory-row__action > .btn) .factory-row__time';

  it('keeps 112px on every other row, so their columns stay in line', () => {
    const column = declarations(parts, '.factory-row__time');
    expect([column.get('flex'), column.get('width')]).toEqual(['none', '112px']);
    /* No rule of the list's sets the column's width but the one for the rows that grow: the last only hides it. */
    expect(list.match(/[^\n]*\.factory-row__time[^\n]*\{/g)?.map(rule => rule.trim())).toEqual([GROWS + ' {', TOOK + ' {', BESIDE_A_BUTTON + ' {']);
    expect([...declarations(list, BESIDE_A_BUTTON)]).toEqual([['display', 'none']]);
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

describe("the filter menu's popover", () => {
  const px = (value: string | undefined) => Number(/^(\d+(?:\.\d+)?)px$/.exec(value ?? '')?.[1] ?? NaN);

  /* Every popover of the filter menu shares the cap: FilterMenu's own and
     the Start card's + Add list (start-card-repositories.css sets only its
     width). A shorter list keeps its height, so only a longer one grows. */
  it("holds the Kind menu's search field and every kind with no scroll, General last", () => {
    const popup = declarations(parts, '.factory-filter-popup');
    const cap = /^min\((\d+)px, var\(--available-height, (\d+)px\)\)$/.exec(popup.get('max-height') ?? '');
    expect(cap).not.toBeNull();
    expect(cap?.[1]).toBe(cap?.[2]);
    const box = declarations(parts, '.factory-popup');
    const [search, menu, options, row] = ['.factory-filter-menu__search', '.factory-filter-menu', '.factory-filter-menu__options',
      '.factory-filter-menu__row'].map(selector => declarations(parts, selector));
    expect([box.get('box-sizing'), box.get('border'), search.get('margin')]).toEqual(['border-box', '1px solid var(--line-2)', '2px 2px 6px']);
    /* The Kind menu offers every work kind (workItemFilters' KIND_VALUES), General last. */
    expect(WORK_KINDS).toHaveLength(13);
    expect(WORK_KINDS.at(-1)).toBe('general');
    const kinds = WORK_KINDS.length;
    const height = 2 * px(box.get('padding')) + 2 + px(search.get('height')) + 2 + 6 + px(menu.get('gap'))
      + kinds * px(row.get('height')) + (kinds - 1) * px(options.get('gap'));
    expect(height).toBe(429);
    expect(Number(cap?.[1])).toBeGreaterThanOrEqual(height);
  });
});

describe("the work item page's title row", () => {
  it('wraps a long title, a word with no break included, onto two lines at most and ends it in an ellipsis', () => {
    const heading = declarations(page, '.factory-wi-title__heading');
    expect([heading.get('min-width'), heading.get('overflow-wrap')]).toEqual(['0', 'anywhere']);
    for (const property of ['white-space', 'text-overflow', 'max-height', '-webkit-line-clamp']) expect(heading.has(property)).toBe(false);
    const name = declarations(page, '.factory-wi-title__name');
    expect([name.get('white-space'), name.get('max-width'), name.get('overflow')]).toEqual(['normal', '100%', 'hidden']);
    expect([name.get('display'), name.get('-webkit-box-orient'), name.get('-webkit-line-clamp')]).toEqual(['-webkit-box', 'vertical', '2']);
  });

  /* With a title on two lines, the ticket, the state and the buttons stay on
     its first line: the row tops its parts, and each part after the title
     sits 5px under the row's top, as WI-A4-Working sets them. */
  it("keeps the ticket, the state and the buttons on the title's first line", () => {
    const row = declarations(page.slice(0, page.indexOf('@container factory-wi (')), '.factory-wi-title');
    expect(row.get('align-items')).toBe('flex-start');
    const parts = declarations(page, '.factory-wi-title > :is(.factory-wi-title__meta, .factory-wi-title__state, .factory-wi-title__actions)');
    expect(parts.get('margin-top')).toBe('5px');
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

describe("the work item page's branch chip", () => {
  /* A long branch keeps one line in its chip, at most 360px and never wider
     than the row, and ends in an ellipsis. The rule names the row too, so
     it outranks the flex-none of Badge's chip shape. */
  it('cuts a long branch name on one line with an ellipsis', () => {
    expect(badgeVariants({ shape: 'chip' }).split(' ')).toContain('flex-none');
    const chip = declarations(page, '.factory-wi-chips > .factory-wi-chips__branch');
    expect([chip.get('flex'), chip.get('min-width'), chip.get('max-width')]).toEqual(['0 1 auto', '0', 'min(100%, 360px)']);
    const code = declarations(page, '.factory-wi-chips__branch code');
    expect([code.get('min-width'), code.get('overflow'), code.get('text-overflow'), code.get('white-space')])
      .toEqual(['0', 'hidden', 'ellipsis', 'nowrap']);
  });
});

describe("a coordinator request's row", () => {
  const SUPPLEMENT = '.factory-request-row .factory-ask-row > .factory-ask-row__supplement';
  const NARROW = '@container factory-request-row (max-width: 760px) {';
  const wide = list.slice(0, list.indexOf(NARROW));
  const narrow = list.slice(list.indexOf(NARROW));

  /* The request's AskRow lays its parts into the row's columns as a subgrid,
     and the grid puts a part with no cell in the first free one, the name's,
     where the held line would draw over the request's name. With the note's
     cell it sits on the second line, between what it asks and the buttons,
     where a note is. */
  it("gives a held permission's line the note's cell, beside what it asks", () => {
    expect(list).toContain(NARROW);
    const row = declarations(wide, '.factory-request-row .factory-ask-row');
    expect([row.get('display'), row.get('grid-template-columns')]).toEqual(['grid', 'subgrid']);
    const note = declarations(wide, `.factory-request-row .factory-ask-row > :is(.factory-ask-row__description, .factory-ask-row__note, .factory-ask-row__state, .factory-ask-row__off,
  .factory-ask__auto-tag, .factory-ask__plan-input-state)`);
    const held = declarations(wide, SUPPLEMENT);
    expect([held.get('grid-column'), held.get('grid-row')]).toEqual([note.get('grid-column'), note.get('grid-row')]);
    expect([held.get('grid-column'), held.get('grid-row'), held.get('margin-inline-start')]).toEqual(['3', '2', '10px']);
    /* The rows of open asks indent the line under a row's kind, and the cell needs none. */
    const line = declarations(wide, '.factory-request-row .factory-ask-row__held');
    expect([line.get('padding-inline-start'), line.get('line-height')]).toEqual(['0', 'inherit']);
    /* No other rule places the supplement in a grid: the card's own gives it
       only a flex line, and the list's two rules for the supplement itself
       are this one and the narrow pane's. */
    expect([...askCards.matchAll(/[^{}]*\.factory-ask-row__supplement[^{]*\{[^}]*\}/g)].filter(([rule]) => /grid-(?:column|row|area)/.test(rule))).toEqual([]);
    expect(list.match(/[^\n]*\.factory-ask-row__supplement \{/g)).toEqual([SUPPLEMENT + ' {', '  ' + SUPPLEMENT + ' {']);
  });

  /* "Work item change" is the longest kind a request's row names. */
  it("shows the request's kind whole, and leaves what it asks the part that gives way", () => {
    const kind = declarations(wide, '.factory-request-row .factory-ask-row__kind');
    expect([kind.get('width'), kind.has('max-width')]).toEqual(['auto', false]);
    /* The kind's column fits it, and what it asks takes the rest, down to
       8rem, ending in … past four lines. */
    expect(declarations(list, '.factory-request-row').get('grid-template-columns')).toContain('[kind] auto [text] minmax(8rem, 1fr)');
    const text = declarations(wide, '.factory-request-row .factory-ask-row__text');
    expect([text.get('overflow'), text.get('-webkit-line-clamp')]).toEqual(['hidden', '4']);
    /* No other rule caps it: the card's own rule sets a width the list's
       replaces and no cap, the narrow pane's sets only its margin, and each
       cap in the card's sheet needs an attribute a request's AskRow never
       sets (CoordinatorRequestRow passes no reason, tag, plan row, Send back or queue). */
    expect(declarations(askCards, '.factory-ask-row__kind').has('max-width')).toBe(false);
    expect([...declarations(narrow, '.factory-request-row .factory-ask-row__kind').keys()]).toEqual(['margin']);
    const caps = [...askCards.matchAll(/([^{}\n]*\.factory-ask-row__kind[^{}\n]*) \{[^}]*\bmax-width:/g)].map(rule => rule[1].trim());
    expect(caps.length).toBeGreaterThan(0);
    for (const selector of caps) expect(selector).toMatch(/\[data-(?:plan-row|tagged|has-reason|sent-back|queue)\]/);
    expect(list.match(/[^\n]*\.factory-ask-row__kind[^\n]*\{[^}]*max-width/g)).toBeNull();
  });

  /* In a row of open asks each of a path's two parts is a box of its own in
     the line's row, which keeps the path on one line (ask-cards.css). A
     request's line wraps, so its path's parts run inline in it, and the
     tail's end padding is plain padding, where a row of open asks draws it
     as a spacer. Measured in headless Chromium, every box and text run of a
     request row is where it was with the path's parts as plain spans, at
     226 to 1000 px. */
  it("runs a path's two parts inline in the request's line, which wraps", () => {
    expect(declarations(askCards, '.factory-ask-row__text code.factory-ask-path').get('display')).toBe('contents');
    expect([declarations(askCards, '.factory-ask-path__head').get('display'), declarations(askCards, '.factory-ask-path__tail').get('display')]).toEqual(['grid', 'flex']);
    expect(declarations(list, '.factory-request-row :is(.factory-ask-path__head, .factory-ask-path__tail)').get('display')).toBe('inline');
    expect(declarations(askCards, '.factory-ask-path__tail::after').get('width')).toBe('4px');
    expect(declarations(list, '.factory-request-row .factory-ask-path__tail').get('padding-inline-end')).toBe('4px');
    expect(declarations(list, '.factory-request-row .factory-ask-path__tail::after').get('content')).toBe('none');
    const line = declarations(wide, '.factory-request-row .factory-ask-row__text');
    expect([line.get('display'), line.get('white-space'), line.get('overflow-wrap')]).toEqual(['-webkit-box', 'normal', 'anywhere']);
  });

  /* Under 760 px the request's AskRow is a wrapping flex row. The card's own
     rule gives the supplement a whole line, and the AskRow draws the buttons
     before it, so the held line would sit under the buttons. Here it takes a
     note's place instead: it follows what it asks, which stops at its own
     length, on the same line when both fit, and the row places the buttons
     after it. */
  it('puts the held line after what it asks and before the buttons in a narrow pane', () => {
    const TEXT = '.factory-request-row .factory-ask-row__text:has(~ .factory-ask-row__supplement)';
    const CONTROLS = '.factory-request-row .factory-ask-row:has(> .factory-ask-row__supplement) > .factory-ask-row__controls';
    const row = declarations(narrow, '.factory-request-row .factory-ask-row');
    expect([row.get('display'), row.get('flex-wrap')]).toEqual(['flex', 'wrap']);
    expect(declarations(askCards, '.factory-ask-row__supplement').get('flex')).toBe('0 0 100%');
    /* The line takes the room what it asks leaves, as a note does there. */
    const note = declarations(narrow, `.factory-request-row .factory-ask-row > :is(.factory-ask-row__description, .factory-ask-row__note, .factory-ask-row__state, .factory-ask-row__off,
    .factory-ask__auto-tag, .factory-ask__plan-input-state)`);
    const held = declarations(narrow, SUPPLEMENT);
    expect([held.get('flex'), held.get('margin')]).toEqual(['1 1 auto', '0']);
    expect([held.get('flex'), held.get('margin')]).toEqual([note.get('flex'), note.get('margin')]);
    /* What it asks stops at its own length beside the line, as the rows of open asks stop it beside a note. */
    expect(declarations(narrow, TEXT).get('max-width')).toBe('max-content');
    expect(declarations(askCards, ':where(.factory-ask-rows) .factory-ask-row__text:has(~ :is(.factory-ask__auto-tag, .factory-ask-row__note))').get('max-width')).toBe('max-content');
    /* Only a row with the line moves its buttons, in the one rule of the sheet that sets an order. */
    expect(declarations(narrow, CONTROLS).get('order')).toBe('1');
    expect(list.match(/[^\n]*[\s{;]order:/g)).toHaveLength(1);
    /* The narrow pane names the supplement in these three rules alone. */
    expect(narrow.match(/[^\n]*\.factory-ask-row__supplement[^\n]*\{/g)).toEqual([TEXT, SUPPLEMENT, CONTROLS].map(rule => '  ' + rule + ' {'));
    expect(wide.match(/[^\n]*\.factory-ask-row__supplement[^\n]*\{/g)).toEqual([SUPPLEMENT + ' {']);
  });
});

describe("a work item row's chips in a narrow list", () => {
  /* Each chip that hides leaves the title its room, and the mode outlasts the kind. */
  it('hides the due day, the step, the kind and the PR in turn, and keeps the mode as an icon', () => {
    const widths = [...list.matchAll(/@container \(max-width: (\d+)px\) \{\s*\.factory-work-row (\S+) \{ display: none; \}/g)]
      .map(([, width, part]) => [part, Number(width)]);
    expect(widths).toEqual([['.factory-row__due', 990], ['.factory-work-step', 850], ['.factory-kind-chip', 730], ['.factory-work-pr', 610]]);
    expect(list).not.toMatch(/\.factory-mode-chip \{/);
    const words = declarations(list, '.factory-work-row :is(.factory-mode-chip__name, .factory-coordinator-chip__name, .factory-new-line)');
    expect([words.get('position'), words.get('clip-path')]).toEqual(['absolute', 'inset(50%)']);
  });
});
