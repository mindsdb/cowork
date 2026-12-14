// The agent page's and the work item page's open asks show as rows (AskRow).
// happy-dom does no layout, so lock the source invariants: four rows show
// and a fifth scrolls, the scrollbar then always shows, a row keeps one line,
// and the agent's info line keeps one line with ⓘ at its end.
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
  it('draws the picks in the action row of Details as bordered pills, as on the card', () => {
    /* The rule's selector list ends with its combobox line, which also names the meta pills above it. */
    const pill = declarations(startBox, ':is(.factory-start__picks, .factory-ask-details__actions) [role="combobox"]');
    expect(pill.get('border')).toBe('1px solid var(--line-2)');
    expect(pill.get('height')).toBe('30px');
    expect(startBox).toContain(':is(.factory-start__picks, .factory-ask-details__actions) .meta-pill,');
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

describe("the agent's info line", () => {
  it('stays on one line, ends with … when longer, and keeps ⓘ at its end', () => {
    const line = declarations(agentPage, '.factory-agent__line');
    expect(line.get('display')).toBe('flex');
    expect(line.get('white-space')).toBe('nowrap');
    const text = declarations(agentPage, '.factory-agent__line-text');
    expect(text.get('min-width')).toBe('0');
    expect(text.get('overflow')).toBe('hidden');
    expect(text.get('text-overflow')).toBe('ellipsis');
    expect(declarations(agentPage, '.factory-agent__about').get('flex')).toBe('none');
  });
});
