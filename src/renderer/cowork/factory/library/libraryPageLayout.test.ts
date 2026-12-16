/* A Library page's title row and its Properties card. happy-dom does no
   layout, so lock the source invariants: the title wraps, the controls take
   a line of their own before they squeeze it, and the sentence about the
   writer's context wraps inside the card with its Retry whole, while a short
   value keeps its one line. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/library/library-page.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

/* The declarations of every rule that starts a line with exactly `<selector> {`, by property. */
function declarations(selector: string): Map<string, string> {
  const rules = [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
  expect(rules.length, `${selector} not found`).toBeGreaterThan(0);
  return new Map(rules.flatMap(rule => rule[1].split(';')).map(part => part.split(':').map(piece => piece.trim()))
    .filter(pair => pair.length === 2 && pair[0]).map(([property, value]) => [property, value] as [string, string]));
}

describe("a Library page's title row", () => {
  it('wraps a long title, breaking a word longer than the row', () => {
    const title = declarations('.library-page-title__name');
    expect(title.get('min-width')).toBe('0');
    expect(title.get('overflow-wrap')).toBe('anywhere');
    for (const property of ['white-space', 'overflow', 'text-overflow']) expect(title.has(property), property).toBe(false);
  });

  it('moves the controls to their own line once the title and the kind would get less than 360px', () => {
    expect(declarations('.library-page-title').get('flex-wrap')).toBe('wrap');
    const lead = declarations('.library-page-title__lead');
    expect([lead.get('flex'), lead.get('min-width')]).toEqual(['1 1 360px', '0']);
    const end = declarations('.library-page-title__end');
    expect([end.get('flex'), end.get('flex-wrap'), end.get('margin-left')]).toEqual(['0 1 auto', 'wrap', 'auto']);
  });
});

describe('the Properties card', () => {
  /* The rule for a small text after a value, such as the saver, keeps that
     text whole, so the sentence's rule must be more specific: two classes
     over one. */
  it("wraps the sentence about the writer's context inside the card", () => {
    expect(declarations('.library-props dd small').get('flex')).toBe('none');
    const sentence = declarations('.library-props dd .library-props__sentence');
    expect([sentence.get('flex'), sentence.get('min-width'), sentence.get('overflow-wrap')]).toEqual(['0 1 auto', '0', 'anywhere']);
    expect(sentence.has('white-space')).toBe(false);
  });

  it('keeps the Retry in the sentence whole on one line', () => {
    expect(declarations('.library-props__link').get('white-space')).toBe('nowrap');
    const retry = declarations('.library-props__sentence .library-props__link');
    expect(retry.get('overflow')).toBe('visible');
    expect(retry.has('white-space')).toBe(false);
  });

  it('keeps a short value on one line, ending with … when it is longer', () => {
    const text = declarations('.library-props__text');
    expect([text.get('white-space'), text.get('overflow'), text.get('text-overflow')]).toEqual(['nowrap', 'hidden', 'ellipsis']);
  });
});
