/* A Library page's title row and its Properties card. happy-dom does no
   layout, so lock the source invariants: the title wraps, the controls take
   a line of their own before they squeeze it, and the sentence about the
   writer's context wraps inside the card with its Retry whole, while a short
   value keeps its one line. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
function source(file: string): string {
  return readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/library', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}
const css = source('library-page.css');
const trayCss = source('tray.css');

/* The declarations of every rule in `from` that starts a line with exactly `<selector> {`, by property. */
function declarations(selector: string, from = css): Map<string, string> {
  const rules = [...from.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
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

  /* Button's link draws the look, so the class adds layout alone. */
  it('keeps a link on one line, ending with … when it is longer, and gives it no look', () => {
    const link = declarations('.library-props__link');
    expect([link.get('white-space'), link.get('overflow'), link.get('text-overflow')]).toEqual(['nowrap', 'hidden', 'ellipsis']);
    for (const property of ['color', 'font', 'font-size', 'background', 'text-decoration']) expect(link.has(property), property).toBe(false);
  });

  /* Each thread's quote fills the card's width and wraps to two lines at
     most, then ends with … inside the card, as the reader board draws it. A
     grid item keeps its content's width unless it may shrink, so the item
     needs min-width 0 for the clamp to find the card's edge. */
  it('fits each thread link in Comments and notes to the card, two lines at most', () => {
    expect(declarations('.library-props__threads li').get('min-width')).toBe('0');
    const link = declarations('.library-props__threads .library-props__link');
    expect([link.get('width'), link.get('white-space'), link.get('-webkit-line-clamp'), link.get('overflow'), link.has('font-size')])
      .toEqual(['100%', 'normal', '2', 'hidden', false]);
  });

  it('keeps a short value on one line, ending with … when it is longer', () => {
    const text = declarations('.library-props__text');
    expect([text.get('white-space'), text.get('overflow'), text.get('text-overflow')]).toEqual(['nowrap', 'hidden', 'ellipsis']);
  });
});

describe("a margin thread's To row", () => {
  /* A long recipient name, such as build-ea665014, wraps beside the label;
     without this the flex row shrinks the label to one letter a line. */
  it('keeps the To label whole beside a long recipient name', () => {
    expect(declarations('.library-thread-to > span', trayCss).get('flex-shrink')).toBe('0');
  });
});
