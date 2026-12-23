/* The agent page's and the work item page's open asks show as rows (AskRow).
   happy-dom does no layout, so lock the source invariants: four rows show
   and a fifth scrolls, the scrollbar then always shows, a row keeps one line,
   the agent's info line keeps one line with ⓘ at its end, and a draft PR
   card above the rows keeps the board's line height, scrolls a long body in
   its own box and keeps its buttons on the bottom edge of the box that
   scrolls it. A hand-off's text on its card keeps the card's width and
   scrolls in its own box, so the card's buttons stay in view with no fill,
   with the card's own gap under the box and a fade at each edge that cuts
   it, and a next-agent card's fold of it takes no width from its words and
   leaves the tray its cap. A permission's lasting choice is as tall as the
   card's small buttons and grows when it wraps. A Linear card keeps its
   buttons on that edge as a draft PR card does, and breaks a word longer
   than its line. A History row keeps a failure reason's line breaks and
   shows four lines of it. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
function readCss(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/* The declarations of every rule that starts a line with exactly `<selector> {`, by property. */
function declarations(css: string, selector: string): Map<string, string> {
  const rules = [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
  expect(rules.length, `${selector} not found`).toBeGreaterThan(0);
  return new Map(rules.flatMap(rule => rule[1].split(';')).map(part => part.split(':').map(piece => piece.trim()))
    .filter(pair => pair.length === 2 && pair[0]).map(([property, value]) => [property, value] as [string, string]));
}

const asks = readCss('src/renderer/cowork/factory/asks/ask-cards.css');
const agentPage = readCss('src/renderer/cowork/factory/agent/agent-page.css');
const appStyles = readCss('src/renderer/styles.css');
const startBox = readCss('src/renderer/cowork/factory/start/start-box.css');

describe('the rows of open asks', () => {
  it("draws the picks in the action row of Details, in a plan's Effort row and in a sign-off's picks popover as bordered pills, as on the card", () => {
    /* The rule's selector list ends with its combobox line, which also names the meta pills above it. */
    const picks = ':is(.factory-start__picks, .factory-ask-details__actions, .factory-ask__plan-picks, .factory-ask__next-picks-popup)';
    const pill = declarations(startBox, `${picks} [role="combobox"]`);
    expect(pill.get('border')).toBe('1px solid var(--line-2)');
    expect(pill.get('height')).toBe('30px');
    expect(pill.get('min-width')).toBe('0');
    expect(startBox).toContain(`${picks} .meta-pill,\n${picks} [role="combobox"] {`);
  });

  /* Details' foot wraps by group, as WI-HandOff-FixRow draws it: the picks
     wrap inside their own flex box, and the buttons group (a fix, Not now,
     Start) keeps to the right of its line, so Start ends the foot's last
     line and no button starts a line at the left. */
  it("wraps Details' foot by group: the picks at the left, and the fix, Not now and Start together at the right", () => {
    const group = declarations(startBox, '.factory-ask-details__actions .factory-start__agent-picks');
    expect(group.get('gap')).toBe('8px');
    expect(startBox).toMatch(/\.factory-ask-details__actions \.factory-start__agent-picks,\n[^{]*\{[^}]*display: flex;[^}]*flex: 1 1 auto;[^}]*flex-wrap: wrap;[^}]*min-width: 0;/);
    const buttons = declarations(asks, '.factory-ask-details__buttons');
    expect(buttons.get('display')).toBe('flex');
    expect(buttons.get('flex-wrap')).toBe('wrap');
    expect(buttons.get('justify-content')).toBe('flex-end');
    expect(buttons.get('margin-left')).toBe('auto');
    expect(buttons.get('gap')).toBe('8px');
    expect(asks).not.toContain('.factory-ask-details__actions .factory-start__spacer');
  });

  /* A sign-off's hand-off, as the hand-off board (3c) draws it: the way
     back as quiet text in --ink-2, a rule, then the picks pill and the
     primary joined in one accent box with a 45% accent rule between them.
     At its narrowest (the visual fixtures' 300 px hand-off row) the row's
     controls wrap inside the row, the way forward wraps under the pair with
     its rule hidden, and the pill's words end in an ellipsis down to its
     minimum while the primary keeps its width, so it stays inside the row. */
  it("draws a sign-off's hand-off as the board's joined control, and keeps it inside the row at its narrowest", () => {
    const controls = declarations(asks, ':where(.factory-ask-rows) .factory-ask-row__controls');
    expect(controls.get('flex-wrap')).toBe('wrap');
    expect(controls.get('max-width')).toBe('100%');
    const handOff = declarations(asks, '.factory-ask__handoff');
    expect(handOff.get('min-width')).toBe('0');
    expect(handOff.get('max-width')).toBe('100%');
    expect(handOff.get('flex-wrap')).toBe('wrap');
    expect(declarations(asks, '.factory-ask__way-back').get('min-width')).toBe('0');
    expect(declarations(asks, '.factory-ask__way-back').get('white-space')).toBe('nowrap');
    expect(declarations(asks, '.factory-ask__handoff[data-wrapped] .factory-ask__handoff-rule').get('visibility')).toBe('hidden');
    expect(declarations(asks, '.factory-ask__way-back .btn.subtle').get('color')).toBe('var(--ink-2)');
    const rule = declarations(asks, '.factory-ask__handoff-rule');
    expect([rule.get('width'), rule.get('height'), rule.get('background')]).toEqual(['1px', '18px', 'var(--line-2)']);
    const forward = declarations(asks, '.factory-ask__way-forward');
    expect([forward.get('flex'), forward.get('min-width')]).toEqual(['0 1 auto', '0']);
    const primary = declarations(asks, '.factory-ask__way-forward > .btn.primary');
    expect(primary.get('flex')).toBe('none');
    expect(primary.get('border-left-color')).toBe('color-mix(in srgb, var(--accent) 45%, transparent)');
    expect([primary.get('border-top-left-radius'), primary.get('border-bottom-left-radius')]).toEqual(['0', '0']);
    const pill = declarations(asks, '.factory-ask__way-forward > button.meta-pill.factory-ask__next-picks');
    expect([pill.get('flex'), pill.get('min-width'), pill.get('overflow')]).toEqual(['0 1 auto', '116px', 'hidden']);
    expect([pill.get('border'), pill.get('border-right'), pill.get('height')]).toEqual(['1px solid var(--accent)', '0', '28px']);
    const text = declarations(asks, '.factory-ask__next-picks-text');
    expect([text.get('min-width'), text.get('overflow'), text.get('text-overflow'), text.get('white-space')])
      .toEqual(['0', 'hidden', 'ellipsis', 'nowrap']);
  });

  /* WI-Pick-A-Revise: Revise plan, pressed while its note is open, fills
     with the raised surface, #1A2640 in Normal Dark. */
  it('fills a pressed Revise plan with the raised surface, over every other rule for the quiet button', () => {
    const PRESSED = '.factory-ask__way-back .btn.subtle.factory-ask__revise[data-popup-open]';
    expect(declarations(asks, PRESSED).get('background')).toBe('var(--surface-3)');
    /* The way back's own rules for the quiet button set no fill, no other
       rule here fills Revise, and the app's .btn.subtle:hover and :active
       (0,3,0) lose to the pressed rule's 0,5,0. */
    expect(declarations(asks, '.factory-ask__way-back .btn.subtle').has('background')).toBe(false);
    expect(declarations(asks, '.factory-ask__way-back .btn.subtle:hover').has('background')).toBe(false);
    /* The note's own parts (.factory-ask__revise-popup, -input) are other elements. */
    expect([...asks.matchAll(/([^{}\n]*\.factory-ask__revise(?![\w-])[^{}\n]*) \{[^}]*\bbackground/g)].map(rule => rule[1].trim())).toEqual([PRESSED]);
    const buttons = readCss('src/renderer/cowork/styles/globals.css');
    expect(declarations(buttons, '.btn.subtle:hover').get('background')).toBe('var(--ghost-hover)');
    expect(buttons).not.toMatch(/\.btn[^{]*\[data-popup-open\][^{]*\{[^}]*background/);
  });

  it('shows four 44 px rows and scrolls a fifth', () => {
    const list = declarations(asks, '.factory-ask-rows__list');
    expect(list.get('--factory-ask-row-height')).toBe('44px');
    /* Four rows, the three 1 px lines between them, and the list's 1 px
       top and bottom border inside its border-box height. */
    expect(list.get('border')).toBe('1px solid var(--line)');
    expect(list.get('max-height')).toBe('calc(4 * var(--factory-ask-row-height) + 5px)');
    expect(list.get('overflow-y')).toBe('auto');
    const row = declarations(asks, '.factory-ask-row');
    expect(row.get('min-height')).toBe('var(--factory-ask-row-height, 44px)');
    expect(row.get('box-sizing')).toBe('border-box');
    expect(declarations(asks, '.factory-ask-rows__list > * + *').get('border-top')).toBe('1px solid var(--surface-3)');
  });

  it("draws a sign-off's and a Send back's kind in the waiting text color, and every other kind muted", () => {
    expect(declarations(asks, '.factory-ask-row__kind').get('color')).toBe('var(--ink-3)');
    expect(declarations(asks, '.factory-ask-row[data-factory-ask-kind="sign_off"]:not([data-tone="error"]) .factory-ask-row__kind').get('color'))
      .toBe('var(--warning-text)');
    expect(declarations(asks, '.factory-ask-row[data-sent-back]:not([data-tone="error"]) .factory-ask-row__kind').get('color'))
      .toBe('var(--warning-text)');
    /* No other rule colors the kind, so nothing else can win over these. */
    expect([...asks.matchAll(/\n([^\n{]*\.factory-ask-row__kind[^\n{]*) \{[^}]*\bcolor:/g)].map(rule => rule[1])).toEqual([
      '.factory-ask-row__kind',
      '.factory-ask-row[data-factory-ask-kind="sign_off"]:not([data-tone="error"]) .factory-ask-row__kind',
      '.factory-ask-row[data-sent-back]:not([data-tone="error"]) .factory-ask-row__kind',
    ]);
  });

  /* WI-SentBack-Strip: the icon and "Sent back" span the words' and the
     buttons' lines and center on both, the buttons start at the words' left
     edge, and any other part takes a line of its own under them. */
  it("lays a Send back's redo out on two columns in the work item page's strip, and in no other list", () => {
    const row = '.factory-wi__strip .factory-ask-row[data-sent-back]';
    const grid = declarations(asks, row);
    expect([grid.get('display'), grid.get('grid-template-columns'), grid.get('align-items')])
      .toEqual(['grid', 'auto auto minmax(0, 1fr)', 'center']);
    expect([grid.get('gap'), grid.get('padding')]).toEqual(['10px', '14px 16px']);
    const parts = declarations(asks, row + ' > *');
    expect([parts.get('grid-column'), parts.get('justify-self')]).toEqual(['3', 'start']);
    expect(declarations(asks, row + ' > .factory-ask-row__icon').get('grid-area')).toBe('1 / 1 / 3 / 2');
    const kind = declarations(asks, row + ' > .factory-ask-row__kind');
    expect([kind.get('grid-area'), kind.get('width'), kind.get('min-width'), kind.get('max-width'), kind.get('margin-inline-end')])
      .toEqual(['1 / 2 / 3 / 3', 'auto', '0', '84px', '4px']);
    const text = declarations(asks, row + ' > .factory-ask-row__text');
    expect([text.get('grid-row'), text.get('max-width'), text.get('white-space'), text.get('line-height')])
      .toEqual(['1', '100%', 'normal', '1.5']);
    const controls = declarations(asks, row + ' > .factory-ask-row__controls');
    expect([controls.get('grid-row'), controls.get('gap')]).toEqual(['2', '6px']);
    /* Outside the strip the mark sets only the kind's color. */
    const elsewhere = [...asks.matchAll(/\n([^\n{]*\.factory-ask-row\[data-sent-back\][^\n{]*) \{/g)].map(rule => rule[1])
      .filter(selector => !selector.startsWith('.factory-wi__strip '));
    expect(elsewhere).toEqual(['.factory-ask-row[data-sent-back]:not([data-tone="error"]) .factory-ask-row__kind']);
  });

  it('draws the count in amber over the dark theme rule for b', () => {
    expect(declarations(asks, '.factory-ask-rows .factory-ask-rows__head b').get('color')).toBe('var(--warning-text)');
  });

  /* The app's thin standard scrollbar on every element turns Chromium's
     WebKit scrollbar styles off, and macOS then hides the bar until a
     scroll. The list sets the standard properties back to auto, so its own
     WebKit bar draws and stays. */
  it('keeps its scrollbar showing once the rows scroll', () => {
    expect(declarations(appStyles, '*').get('scrollbar-width')).toBe('thin');
    const list = declarations(asks, '.factory-ask-rows__list');
    expect(list.get('scrollbar-width')).toBe('auto');
    expect(list.get('scrollbar-color')).toBe('auto');
    expect(declarations(asks, '.factory-ask-rows__list::-webkit-scrollbar').get('width')).toBe('8px');
    expect(declarations(asks, '.factory-ask-rows__list::-webkit-scrollbar-thumb').get('background')).toBe('var(--ink-4)');
  });

  it("keeps a row's line on one line, ending with … when it is longer", () => {
    const text = declarations(asks, '.factory-ask-row__text');
    expect(text.get('flex')).toBe('1 1 auto');
    expect(text.get('min-width')).toBe('0');
    expect(text.get('overflow')).toBe('hidden');
    expect(text.get('white-space')).toBe('nowrap');
    expect(text.get('text-overflow')).toBe('ellipsis');
  });

  const PATH_LINE = '.factory-ask-row__text:where(:has(> .factory-ask-path))';

  /* A permission's path keeps the part that tells its row from its agent's
     other asks (pathParts): the head gives way first, with …. At its least,
     the head holds a character and its …, measured in headless Chromium, so
     a cut path never reads as a path from the root. */
  it("cuts a path's head before its tail", () => {
    const line = declarations(asks, PATH_LINE);
    expect([line.get('display'), line.get('white-space')]).toEqual(['flex', 'pre']);
    /* The parts lie in the line's own row: the code's box draws nothing. */
    expect(declarations(asks, '.factory-ask-row__text code.factory-ask-path').get('display')).toBe('contents');
    /* The head starts at its least width and takes the line's spare room up
       to its whole length. A grid's least width is its box's min-width,
       since the box hides what overflows it, so the line's least width holds
       the head's floor, where a block's would hold the whole head. */
    const head = declarations(asks, '.factory-ask-path__head');
    expect([head.get('display'), head.get('flex'), head.get('max-width')]).toEqual(['grid', '1 0 min-content', 'max-content']);
    expect(declarations(asks, '.factory-ask-path__head > span').get('min-width')).toBe('calc(2ch + 4px)');
    const words = declarations(asks, '.factory-ask-path > span > span');
    expect([words.get('overflow'), words.get('text-overflow')]).toEqual(['hidden', 'ellipsis']);
  });

  /* A tail wider than its row ends in … at the row's edge, where the line's
     edge cut it with none. The tail is the one part of the line that
     shrinks, so it stays whole wherever the line has room for its words,
     the head's floor and the tail: measured in headless Chromium at every
     width from 226 to 1000 px, no tail that showed whole with the tail as
     a column of the path's grid is cut. The words after the path take the
     line's spare room before the head does, and its end padding goes before
     the tail's own words do. */
  it("ends a tail wider than its row in …, after the words that follow the path and the tail's end padding", () => {
    const tail = declarations(asks, '.factory-ask-path__tail');
    /* A row's least width for its own box is its content's, which min-width: 0 lifts. */
    expect([tail.get('display'), tail.get('min-width'), tail.has('flex'), tail.has('padding-inline-end')]).toEqual(['flex', '0', false, false]);
    /* The spacer counts 4px in the tail's own length and starts with none. */
    const spacer = declarations(asks, '.factory-ask-path__tail::after');
    expect([spacer.get('content'), spacer.get('flex'), spacer.get('width'), spacer.get('max-width')]).toEqual(["''", '1 0 0', '4px', '4px']);
    const after = declarations(asks, '.factory-ask-after-path');
    expect([after.get('flex'), after.get('max-width'), after.get('overflow')]).toEqual(['99999 0 0', 'max-content', 'hidden']);
    /* Nothing but the tail shrinks: the head and the words after the path
       only grow, so neither takes a share of what the tail gives up. */
    for (const rule of [declarations(asks, '.factory-ask-path__head'), after]) expect(rule.get('flex')).toMatch(/^\d+ 0 /);
    /* No other rule names a part. */
    expect(asks.match(/[^\n]*\.factory-ask-(?:after-)?path(?:__\w+)?[^\n{]*\{/g)!.filter(rule => !rule.includes('.factory-ask-row__text')))
      .toEqual(['.factory-ask-path > span {', '.factory-ask-path > span > span {', '.factory-ask-path__head {', '.factory-ask-path__head > span {',
        '.factory-ask-path__tail {', '.factory-ask-path__tail::after {', '.factory-ask-path__tail:only-child {', '.factory-ask-after-path {']);
  });

  /* A bare file name has no head (pathParts), so its tail draws the box's
     start too, with the padding and corners the head draws there. */
  it("draws both sides of the code's box on a path that is a tail alone", () => {
    const head = declarations(asks, '.factory-ask-path__head');
    const headWords = declarations(asks, '.factory-ask-path__head > span');
    const tail = declarations(asks, '.factory-ask-path__tail');
    const lone = declarations(asks, '.factory-ask-path__tail:only-child');
    expect([headWords.get('padding-inline-start'), head.get('border-radius')]).toEqual(['4px', '4px 0 0 4px']);
    expect([declarations(asks, '.factory-ask-path__tail::after').get('width'), tail.get('border-radius'), tail.has('padding-inline-start')]).toEqual(['4px', '0 4px 4px 0', false]);
    expect([lone.get('padding-inline-start'), lone.get('border-radius')]).toEqual([headWords.get('padding-inline-start'), '4px']);
    expect(declarations(asks, '.factory-ask-path > span').get('background')).toBe('var(--surface-2)');
  });

  /* A row moves a part that has no room beside the others to a line of its
     own. A path's line asks its row for its least width: its words, the
     head's floor and the whole tail. So the buttons take their own line, and
     then the line takes its own, while the tail is still whole. With the
     80 px every other line asks for, the buttons stay beside the line in a
     list too narrow for both, and the line's edge cuts the tail. A tagged
     row's 72 px and the 8rem beside a state cut it the same way in a narrow
     pane. */
  it("moves the buttons to their own line before it cuts a path's tail", () => {
    const rows = ':where(.factory-ask-rows) ';
    expect(declarations(asks, rows + PATH_LINE).get('flex-basis')).toBe('min-content');
    /* A basis and no floor: a tail longer than the row ends at the row's
       edge, where a floor would scroll the list sideways. */
    expect(declarations(asks, '.factory-ask-row__text').get('min-width')).toBe('0');
    expect(declarations(asks, PATH_LINE).has('min-width')).toBe(false);
    /* Every rule that sets what a row's line asks its row for, in the
       sheet's order. One that names a length has its like for a path's line
       after it, which weighs the same and so wins: :where adds no weight.
       A plan's row needs none: only a permission's line draws a path. */
    const bases = [...asks.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .flatMap(([, selectors, body]) => selectors.split(',\n').map(selector => ({
        selector: selector.trim(), basis: /(?:^|[;\s])flex(?:-basis)?: (?:\d+ \d+ )?([^;]+)/.exec(body)?.[1],
      })))
      .filter(rule => rule.basis && rule.selector.includes('.factory-ask-row__text'))
      .map(rule => [rule.selector, rule.basis]);
    const tagged = '.factory-ask-row[data-tagged] ';
    const taggedPlan = '.factory-ask-row[data-tagged][data-plan-row] ';
    const state = '.factory-ask-row:has(> .factory-ask-row__state) ';
    expect(bases).toEqual([
      ['.factory-ask-row__text', 'auto'],
      [state + '.factory-ask-row__text', '8rem'],
      [rows + '.factory-ask-row__text', '80px'],
      [tagged + '.factory-ask-row__text', '72px'],
      [taggedPlan + '.factory-ask-row__text', '3.5rem'],
      ['.factory-ask-row[data-plan-row]:not([data-tagged]) .factory-ask-row__text', 'auto'],
      [rows + PATH_LINE, 'min-content'],
      [tagged + PATH_LINE, 'min-content'],
      [state + PATH_LINE, 'min-content'],
    ]);
    const place = (selector: string) => bases.findIndex(([other]) => other === selector);
    for (const [selector, basis] of bases) {
      /* A plan's line draws no path. */
      if (!/^\d/.test(basis!) || /\[data-plan-row\]/.test(selector!)) continue;
      const like = selector!.replace(/\.factory-ask-row__text$/, PATH_LINE);
      expect(place(like), like).toBeGreaterThan(place(selector!));
    }
    /* The narrow pane's two sit in its query, as the rules they follow do. */
    const narrow = inContainer('factory-ask-rows (max-width: 639px)', [tagged, state].map(row => row + PATH_LINE).join(',\n'));
    expect(narrow.get('flex-basis')).toBe('min-content');
  });

  it("gives a held row's note the width of the row, under its line", () => {
    expect(declarations(asks, '.factory-ask-row[data-has-supplement]').get('flex-wrap')).toBe('wrap');
    expect(declarations(asks, '.factory-ask-row__supplement').get('flex')).toBe('0 0 100%');
    const held = declarations(asks, '.factory-ask-row__held');
    expect(held.has('white-space')).toBe(false);
    expect([held.get('font-size'), held.get('color')]).toEqual(['12px', 'var(--ink-3)']);
  });

  /* A Codex tab's sandbox line beside the buttons runs up to 67 characters in
     German. A note with no width of its own grows only into the room the
     line leaves, up to its own length, so the command the row's Allow once
     allows keeps its whole width, and the note ends with … when cut. Its
     indent takes the row's gap before it, which its negative margin gives
     back, so a note with no room costs the line no pixel either. Measured
     in headless Chromium with Inter, at 405 to 1100 px in English, German
     and pt-BR, a row cuts its line no more with the note than without it. */
  it("gives way before the row's line with a note beside its buttons, ending with … when cut", () => {
    const note = declarations(asks, '.factory-ask-row__note');
    expect(note.get('flex')).toBe('999 1 0');
    expect(note.get('min-width')).toBe('0');
    expect(note.get('max-width')).toBe('max-content');
    const gap = declarations(asks, '.factory-ask-row').get('gap');
    expect(gap).toBe('10px');
    expect(note.get('margin-inline-start')).toBe('-' + gap);
    expect(note.get('text-indent')).toBe(gap);
    expect(note.get('overflow')).toBe('hidden');
    expect(note.get('white-space')).toBe('nowrap');
    expect(note.get('text-overflow')).toBe('ellipsis');
    /* The size and color of the row's state note, which it shows in place of. */
    const state = declarations(asks, '.factory-ask-row__off, .factory-ask-row__state');
    expect(note.get('font-size')).toBe(state.get('font-size'));
    expect(note.get('color')).toBe(declarations(asks, '.factory-ask-row__state').get('color'));
  });
});

/* The declarations of `selector` inside the `@container` block that opens with `query`. */
function inContainer(query: string, selector: string): Map<string, string> {
  const blocks = asks.split('@container ').slice(1).filter(block => block.startsWith(query + ' {'))
    .map(block => block.slice(0, block.indexOf('\n}')).replace(/\n +/g, '\n'));
  expect(blocks.length, `${query} not found`).toBeGreaterThan(0);
  return declarations(blocks.join('\n'), selector);
}

describe("a repeated agent's group", () => {
  /* A grid column with no cap grows to its widest row, and the rows' box
     then scrolls sideways. */
  it("caps its column at the list's width, and stretches its row across it", () => {
    const group = declarations(asks, '.factory-asks__repeated');
    expect(group.get('grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(group.has('justify-items')).toBe(false);
    /* No other rule sets the group's columns or lines its children up at the start. */
    expect([...asks.matchAll(/[^}]*\.factory-asks__repeated[^{]*\{[^}]*\}/g)]
      .filter(([rule]) => /grid-template|justify-(?:items|self)|width: max-content/.test(rule))).toHaveLength(1);
  });

  it('puts the two buttons at the right of the heading, and wraps them under it when the pane is narrow', () => {
    const head = declarations(asks, '.factory-asks__repeated-head');
    expect([head.get('display'), head.get('flex-wrap')]).toEqual(['flex', 'wrap']);
    const title = declarations(asks, '.factory-asks__repeated-title');
    expect([title.get('flex'), title.get('min-width'), title.get('overflow-wrap')]).toEqual(['1 1 14rem', '0', 'anywhere']);
    expect(declarations(asks, '.factory-asks__agent-actions').get('margin-left')).toBe('auto');
    /* The stop's result adds no width, so it never moves the buttons. */
    const result = declarations(asks, '.factory-asks__stop-result');
    expect([result.get('width'), result.get('min-width')]).toEqual(['0', '100%']);
  });

  it("moves a row's buttons under its line in a narrow pane when the row says its state", () => {
    const row = '.factory-ask-row:has(> .factory-ask-row__state)';
    expect(inContainer('factory-ask-rows (max-width: 639px)', row).get('flex-wrap')).toBe('wrap');
    expect(inContainer('factory-ask-rows (max-width: 639px)', row + ' .factory-ask-row__text').get('flex-basis')).toBe('8rem');
    expect(inContainer('factory-ask-rows (max-width: 639px)', row + ' .factory-ask-row__controls').get('flex-wrap')).toBe('wrap');
  });
});

describe('a refused answer under its row', () => {
  it("draws the board's red line inside the rows' sides", () => {
    const line = declarations(asks, '.factory-ask-refused');
    expect([line.get('padding'), line.get('border'), line.get('border-radius'), line.get('background'), line.get('color')])
      .toEqual(['8px 10px', '1px solid rgb(239 68 68 / 0.3)', '8px', 'rgb(239 68 68 / 0.08)', 'var(--danger-text)']);
    const text = declarations(asks, '.factory-ask-refused > span');
    expect([text.get('min-width'), text.get('overflow-wrap')]).toEqual(['0', 'anywhere']);
    expect(declarations(asks, '.factory-ask-rows__list .factory-ask-refused').get('margin')).toBe('0 12px 10px');
  });
});

describe('the notes between the tabs and the panel of Details', () => {
  it("take the panel's own margin, and no room when there are none", () => {
    const [top, sides] = declarations(asks, '.factory-ask-details__panel').get('padding')!.split(' ');
    const notes = declarations(asks, '.factory-ask-details__notes');
    expect(notes.get('padding')).toBe(`${top} ${sides} 0`);
    expect(notes.get('grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(declarations(asks, '.factory-ask-details__notes:empty').get('display')).toBe('none');
  });
});

describe("History's rows", () => {
  it('share one set of columns, with a time that fits its text, a capped answer and a least width for the question', () => {
    const list = declarations(asks, '.factory-answers__list');
    expect(list.get('display')).toBe('grid');
    expect(list.get('grid-template-columns'))
      .toBe('fit-content(160px) var(--factory-answer-kind) minmax(9rem, 1fr) fit-content(280px) minmax(64px, auto)');
    /* The kind's column fits "Reaches other people", about 130px, whole. */
    expect(list.get('--factory-answer-kind')).toBe('fit-content(150px)');
    const row = declarations(asks, '.factory-answer');
    expect([row.get('grid-column'), row.get('grid-template-columns')]).toEqual(['1 / -1', 'subgrid']);
    /* A work item's History widens the kind alone, and no rule gives a row columns of its own. */
    expect(declarations(asks, '.factory-answers--agents .factory-answers__list').get('--factory-answer-kind')).toBe('132px');
    expect(asks).not.toMatch(/\.factory-answer \{[^}]*grid-template-columns: (?!subgrid)/);
  });

  /* A track's cap holds only over an item that may shrink. */
  it('cuts a time or an answer past its cap with an ellipsis', () => {
    for (const part of ['.factory-answer__time', '.factory-answer__chip']) {
      const rule = declarations(asks, part);
      expect([rule.get('overflow'), rule.get('text-overflow'), rule.get('white-space')], part).toEqual(['hidden', 'ellipsis', 'nowrap']);
    }
  });

  /* Why an allowed draft PR didn't finish can hold Git's own lines. */
  it("keeps a failure reason's line breaks and wraps a long word, clamped to four lines in the row and in full in Details", () => {
    const row = declarations(asks, '.factory-answer__note--reason');
    expect([row.get('white-space'), row.get('overflow-wrap'), row.get('-webkit-line-clamp'), row.get('overflow')])
      .toEqual(['pre-line', 'anywhere', '4', 'hidden']);
    expect([row.get('display'), row.get('-webkit-box-orient')]).toEqual(['-webkit-box', 'vertical']);
    const details = declarations(asks, '.factory-ask__pr-failure');
    expect([details.get('white-space'), details.get('overflow-wrap'), details.get('-webkit-line-clamp')]).toEqual(['pre-line', 'anywhere', undefined]);
  });

  it('gives the question a line of its own in a narrow pane', () => {
    const query = 'factory-answers (max-width: 639px)';
    expect(declarations(asks, '.factory-answers').get('container')).toBe('factory-answers / inline-size');
    expect(inContainer(query, '.factory-answers__list').get('grid-template-columns')).toBe('fit-content(160px) minmax(0, 1fr) fit-content(45%)');
    const asked = inContainer(query, '.factory-answer__asked');
    expect([asked.get('grid-column'), asked.get('grid-row')]).toEqual(['1 / 3', '2']);
  });
});

describe("the agent's info line", () => {
  it('stays on one line, ends with … when longer, and keeps ⓘ at its end', () => {
    const line = declarations(agentPage, '.factory-agent__line');
    expect(line.get('display')).toBe('flex');
    expect(line.get('white-space')).toBe('nowrap');
    const text = declarations(agentPage, '.factory-agent__line-text');
    expect(text.get('min-width')).toBe('0');
    expect(text.get('overflow')).toBe('hidden');
    expect(text.get('text-overflow')).toBe('ellipsis');
    const about = declarations(agentPage, '.factory-agent__about');
    expect(about.get('flex')).toBe('none');
    /* The 28px button takes 5px above and below the 18px line, so the line keeps its height. */
    expect(about.get('margin')).toBe('-5px -6px');
  });
});

describe('a draft PR card above the rows', () => {
  it("draws its text and its question at the board's line height", () => {
    expect(asks).toContain('.factory-ask--draft-pr,\n.factory-ask--draft-pr .code-decision-tray__question {');
    expect(declarations(asks, '.factory-ask--draft-pr .code-decision-tray__question').get('line-height')).toBe('1.5');
  });

  /* Deny and Allow once sit centered beside the text, so a body with no
     height of its own would push them out of view. */
  it('scrolls a long body in its own box, with its own line breaks', () => {
    const body = declarations(asks, '.factory-ask__pr-body');
    expect(body.get('max-height')).toBe('18rem');
    expect(body.get('overflow-y')).toBe('auto');
    expect(body.get('overscroll-behavior')).toBe('contain');
    expect(body.get('white-space')).toBe('pre-wrap');
    /* Every Factory card's tray zeroes its paragraphs' margins, so the gap's rule must be more specific. */
    expect(declarations(asks, '.factory-ask .code-decision-tray p').get('margin')).toBe('0');
    expect(declarations(asks, '.factory-ask--draft-pr .factory-ask__pr-body > p + p').get('margin-top')).toBe('10px');
  });

  /* A narrow card wraps Deny and Allow once under the whole text, which can
     put them below the agent tab's cards box. Neither the card nor its tray
     may scroll, so the buttons stick to the edge of the box that does. */
  it('keeps Deny and Allow once on the bottom edge of the box that scrolls the card', () => {
    expect(declarations(asks, '.factory-ask--draft-pr').get('overflow')).toBe('clip');
    const tray = declarations(asks, '.factory-ask--draft-pr > .code-decision-tray');
    expect(tray.get('max-height')).toBe('none');
    expect(tray.get('overflow')).toBe('visible');
    const sticky = '.factory-ask--draft-pr .code-decision-tray__actions:last-child';
    const actions = declarations(asks, sticky);
    expect(actions.get('position')).toBe('sticky');
    expect(actions.get('bottom')).toBe('0');
    expect(actions.get('background')).toBe('color-mix(in srgb, var(--warning) 6%, var(--surface))');
    /* Wrapped onto a line of their own, the buttons' fill spans the card; beside the text, the text takes the free space. */
    expect(actions.get('flex-grow')).toBe('1');
    expect(declarations(asks, '.factory-ask--draft-pr > .code-decision-tray > .factory-ask__body').get('flex-grow')).toBe('1000');
    /* It has the specificity of every Factory card's static rule, so it wins only by coming after it. */
    const everyCard = '.factory-ask .code-decision-tray__actions:last-child';
    expect(declarations(asks, everyCard).get('position')).toBe('static');
    expect(asks.indexOf(`\n${sticky} {`)).toBeGreaterThan(asks.indexOf(`\n${everyCard} {`));
  });

  it('draws the title a step above the body in the light theme', () => {
    expect(declarations(asks, 'body:not([data-theme="dark"]) .factory-ask__pr-title').get('color')).toBe('var(--ink)');
  });
});

describe('a Linear card above the rows', () => {
  it('keeps its buttons on the bottom edge of the box that scrolls the card, as a draft PR card does', () => {
    expect(asks).toContain('.factory-ask--linear,\n.factory-ask--draft-pr { overflow: clip; }');
    expect(asks).toContain('.factory-ask--linear .code-decision-tray__actions:last-child,\n.factory-ask--draft-pr .code-decision-tray__actions:last-child {');
    const tray = declarations(asks, '.factory-ask--linear > .code-decision-tray');
    expect(tray.get('max-height')).toBe('none');
    expect(tray.get('overflow')).toBe('visible');
  });

  /* Details draws the same preview without the card's class, so these rules name the preview alone. */
  it('breaks a word longer than the line, and takes no width from its words', () => {
    expect(declarations(asks, '.factory-ask__linear-preview').get('overflow-wrap')).toBe('anywhere');
    expect(declarations(asks, '.factory-ask__linear-frame').get('min-width')).toBe('0');
  });

  it('scrolls the preview in its own box, whose frame draws its focus ring', () => {
    const preview = declarations(asks, '.factory-ask--linear .factory-ask__linear-preview');
    expect(preview.get('overflow')).toBe('auto');
    expect(preview.get('overscroll-behavior')).toBe('contain');
    expect(asks).toContain('.factory-ask__linear-frame:has(> .factory-ask__linear-preview:focus-visible),\n.factory-ask__summary-frame');
  });
});

/* The tray of a card whose sign-off box sits right in its body, under the
   question, and not a fold's box, which sits under the Start box. */
const SIGN_OFF_TRAY = '.factory-ask:has(> .code-decision-tray > .factory-ask__body > .factory-ask__summary-frame) > .code-decision-tray';

describe("a hand-off's text on its card", () => {
  /* The text is a grid item of the card's body, and a grid item is never
     narrower than its longest code line or address unless its least width
     is zero. In a browser the card grows past its list without the rule. */
  it('takes no width from a long line, so the card keeps its width', () => {
    expect(declarations(asks, '.factory-ask__summary').get('min-width')).toBe('0');
  });

  /* The card's buttons share its tray with the text. Text that scrolled with
     the tray would take them out of view, or pass under them once they stuck
     to the tray's edge, where they would need a fill. No fill matches the
     card's: its tint lets the window show through. */
  it('scrolls a long text in its own box, so the buttons stay in view with no fill of their own', () => {
    const text = declarations(asks, '.factory-ask__summary');
    expect(text.get('max-height')).toBe('max(6rem, 48vh - 8rem)');
    expect(text.get('overflow-y')).toBe('auto');
    expect(text.get('overscroll-behavior')).toBe('contain');
    /* What the Markdown positions, such as a link's words for a screen reader, scrolls with the text. */
    expect(text.get('position')).toBe('relative');
    /* The margin takes the padding back at the top and the sides, so the text keeps its place and a focus ring its room. */
    expect([text.get('margin'), text.get('padding')]).toEqual(['-2px -4px 0', '2px 4px']);
    /* Only that box scrolls: the tray drops the Code tray's cap, which would scroll the buttons away. */
    const tray = declarations(asks, SIGN_OFF_TRAY);
    expect(tray.get('max-height')).toBe('none');
    expect(tray.get('overflow')).toBe('visible');
    /* The buttons keep every Factory card's rule, in the flow with no fill, and no rule of this card's changes them. */
    const buttons = declarations(asks, '.factory-ask .code-decision-tray__actions:last-child');
    expect([buttons.get('position'), buttons.get('background')]).toEqual(['static', 'none']);
    expect(asks).not.toContain('.factory-ask__summary) .code-decision-tray__actions');
  });

  /* A line the box's bottom edge cuts reads as cut only with the card's own
     gap under it. A bottom margin of -2px left 4px between the cut line and
     the next block, such as "No report written", at 372 px. */
  it("leaves the body's 6px gap between the box's bottom edge and the next block", () => {
    const [top, sides, bottom] = declarations(asks, '.factory-ask__summary').get('margin')!.split(' ');
    expect([top, sides, bottom]).toEqual(['-2px', '-4px', '0']);
    expect(declarations(asks, '.factory-ask__body').get('gap')).toBe('6px');
    /* The box is also Details' text, whose rules set no margin that could win over the box's own. */
    expect(declarations(asks, '.factory-ask-details__text').has('margin')).toBe(false);
    expect(asks).not.toMatch(/(?:^|\n)\.factory-ask-details__text \{[^}]*margin/);
    /* The next block starts at its own top: the rest takes no margin. */
    expect(declarations(asks, '.factory-ask__rest').has('margin')).toBe(false);
  });

  /* The fold's box matches any rule that names the box, so a tray rule
     that named the box anywhere in the card dropped the cap under an open
     fold, and the picks, the checks and Not now went past the workspace's
     edge. The fold's box sits under the Start box, deeper in the card. */
  it("drops the tray's cap only for the box under a sign-off's question, not for an open fold's", () => {
    expect(asks).not.toMatch(/\.factory-ask:has\(\.factory-ask__summary/);
    expect(declarations(asks, SIGN_OFF_TRAY).get('max-height')).toBe('none');
  });

  /* An overlay scrollbar shows nothing until a scroll, so each edge with
     more text past it fades, as the plan's does, and the frame draws the
     ring of the box the keyboard focused to scroll. */
  it('fades each edge that cuts the text, and draws the focus ring on its frame', () => {
    for (const edge of ['is-cut-end', 'is-cut-start', 'is-cut-start.is-cut-end']) {
      expect(declarations(asks, `:is(.factory-ask__plan, .factory-ask__summary, .factory-ask__linear-preview).${edge}`).get('mask-image')).toMatch(/^linear-gradient\(/);
    }
    expect(declarations(asks, '.factory-ask__summary-frame').get('min-width')).toBe('0');
    expect(declarations(asks, '.factory-ask__summary-frame:has(> .factory-ask__summary:focus-visible)').get('outline')).toBe('2px solid var(--accent)');
    expect(declarations(asks, ':is(.factory-ask__plan, .factory-ask__summary, .factory-ask__linear-preview):focus-visible').get('outline')).toBe('none');
  });

  /* Every Factory card's tray zeroes its paragraphs' margins, which left
     two paragraphs of one list item touching on the card but not in Details. */
  it("gives a list item's or a quote's paragraphs the gap Details gives them", () => {
    expect(declarations(asks, '.factory-ask .factory-ask__summary :is(li, blockquote) p').get('margin'))
      .toBe(declarations(asks, '.factory-ask-details__text p').get('margin'));
    expect(declarations(asks, '.factory-ask .code-decision-tray p').get('margin')).toBe('0');
  });

  /* A card that proposes its next agent folds the summary under its Start
     box, and the open fold draws the text in the box above. */
  it("folds a next-agent card's summary in a block that takes no width from it, with a toggle that keeps its own width", () => {
    const fold = declarations(asks, '.factory-ask__fold');
    expect([fold.get('display'), fold.get('min-width'), fold.get('gap')]).toEqual(['grid', '0', '6px']);
    const toggle = declarations(asks, '.factory-ask__fold-toggle');
    expect([toggle.get('justify-self'), toggle.get('background'), toggle.get('border')]).toEqual(['start', 'none', '0']);
    expect(declarations(asks, '.factory-ask__fold-toggle:focus-visible').get('outline')).toBe('2px solid var(--accent)');
    expect(declarations(asks, '.factory-ask__fold-toggle[aria-expanded="false"] .factory-ask__fold-chevron').get('transform')).toBe('rotate(-90deg)');
  });
});

describe("a row with its agent's reason", () => {
  it('keeps the icon, the kind, the line and the buttons on one line, and the reason in one line under the line and the buttons', () => {
    const row = declarations(asks, '.factory-ask-row[data-has-reason]');
    expect(row.get('display')).toBe('grid');
    expect(row.get('grid-template-columns')).toBe('auto auto minmax(0, 1fr) auto');
    const kind = declarations(asks, '.factory-ask-row[data-has-reason] > .factory-ask-row__kind');
    expect([kind.get('min-width'), kind.get('max-width')]).toEqual(['64px', '84px']);
    const reason = declarations(asks, '.factory-ask-row[data-has-reason] > .factory-ask-row__reason');
    expect(reason.get('grid-area')).toBe('2 / 3 / 3 / 5');
    expect([reason.get('color'), reason.get('font-size')]).toEqual(['var(--ink-3)', '12px']);
    expect([reason.get('white-space'), reason.get('overflow'), reason.get('text-overflow')]).toEqual(['nowrap', 'hidden', 'ellipsis']);
    expect(declarations(asks, '.factory-ask-row[data-has-reason] > .factory-ask-row__controls').get('flex-wrap')).toBe('nowrap');
  });
});

describe("a permission's lasting choices", () => {
  it("sit in the board's box, with its gaps and its command text", () => {
    expect(declarations(asks, '.factory-ask--permission > .code-decision-tray').get('padding')).toBe('10px 12px');
    expect(declarations(asks, '.factory-ask--permission :is(.factory-ask__body, .factory-ask__rest)').get('gap')).toBe('8px');
    expect(declarations(asks, '.factory-ask--permission .code-decision-tray__question code').get('font-size')).toBe('12.5px');
    expect(declarations(asks, '.factory-ask--permission .factory-ask__permission-choices legend').get('margin-bottom')).toBe('8px');
  });

  it("are as tall as the card's small buttons, and grow with 3px above and below a choice that wraps", () => {
    const buttons = readCss('src/renderer/cowork/styles/globals.css');
    const choice = declarations(asks, '.factory-ask__permission-choice .btn');
    expect(choice.get('min-height')).toBe(declarations(buttons, '.btn.sm').get('height'));
    expect(choice.get('padding-block')).toBe('3px');
    expect(choice.has('height')).toBe(false);
    expect(declarations(asks, '.factory-ask__choices .btn').get('height')).toBe('auto');
  });

  it('draw their code at 11.5px under a quiet line that keeps its contrast in the light theme', () => {
    const code = declarations(asks, '.factory-ask__permission-choice .btn code');
    expect([code.get('font-family'), code.get('font-size')]).toEqual(['var(--font-mono)', '11.5px']);
    expect(declarations(asks, '.factory-ask .factory-ask__permission-scope').get('color')).toBe('var(--ink-3)');
    expect(declarations(asks, 'body:not([data-theme="dark"]) .factory-ask .factory-ask__permission-scope').get('color')).toBe('var(--ink-2)');
  });
});
