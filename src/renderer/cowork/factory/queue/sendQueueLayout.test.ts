// A queued item's row reuses the code composer's PromptQueue classes, whose
// words keep one line (code.css). In a narrow Terminal foot that one line
// widened the items' grid column past the bar, and the item's buttons sat off
// screen. happy-dom does no layout, so lock the source invariant: the queue's
// one column can't grow past the bar, its words wrap, and the code composer's
// own queue keeps its one line.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Strip comments so a prose mention of a property can't satisfy a match.
function readCss(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/* The declarations of the rule for exactly `<selector> {`, by property. */
function declarations(css: string, selector: string): Map<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} not found`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return new Map(body.split(';').map(part => part.split(':').map(piece => piece.trim())).filter(pair => pair.length === 2 && pair[0])
    .map(([property, value]) => [property, value] as [string, string]));
}

const queue = readCss('src/renderer/cowork/factory/queue/send-queue.css');
const code = readCss('src/renderer/cowork/code/code.css');

describe('a queued item’s row in a narrow bar', () => {
  it('keeps the items’ one column inside the bar', () => {
    const items = declarations(queue, '.factory-send-queue__items');
    expect(items.get('display')).toBe('grid');
    expect(items.get('grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(items.get('min-width')).toBe('0');
  });

  it('wraps the item’s words, up to three lines', () => {
    const words = declarations(queue, '.factory-send-queue .code-prompt-queue__item p');
    expect(words.get('white-space')).toBe('normal');
    expect(words.get('overflow-wrap')).toBe('anywhere');
    expect(words.get('display')).toBe('-webkit-box');
    expect(words.get('-webkit-box-orient')).toBe('vertical');
    expect(words.get('-webkit-line-clamp')).toBe('3');
  });

  /* Three wrapped items took about 438 px of Build's 401 px-wide Terminal
     foot and left the Terminal a few pixels. At the Terminal's foot, whose
     panel has a set height, the bar takes at most 40% of it, and its
     content scrolls inside it. The bar itself takes no cap: in the
     coordinator panel's footer, whose height follows its content, a
     percentage would shrink the bar and leave the footer's space empty. */
  it('caps the bar at the Terminal’s foot alone, and scrolls its content inside it', () => {
    const terminal = declarations(queue, '.factory-send-queue--terminal');
    expect(terminal.get('max-height')).toBe('40%');
    expect(terminal.get('overflow-y')).toBe('auto');
    expect(terminal.get('overscroll-behavior')).toBe('contain');
    const panel = declarations(queue, '.factory-send-queue--panel');
    expect(panel.get('max-height')).toBe('30vh');
    expect(panel.get('overflow-y')).toBe('auto');
    expect(declarations(queue, '.factory-send-queue').has('max-height')).toBe(false);
  });

  it('leaves the code composer’s own queue on one line', () => {
    const words = declarations(code, '.code-prompt-queue__item p');
    expect(words.get('white-space')).toBe('nowrap');
    expect(words.get('text-overflow')).toBe('ellipsis');
  });
});
