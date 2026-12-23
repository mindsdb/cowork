// In the narrow band the Display settings button floats in the top-right
// corner, where New task keeps its own actions (Use Case Gallery, Upgrade).
// The button takes the corner and the actions start past it. happy-dom does
// no layout, so this locks the two rules and that their numbers leave a gap.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/styles/globals.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const px = (selector, property) => {
  const at = css.indexOf(`${selector} {`);
  const body = at === -1 ? '' : css.slice(at, css.indexOf('}', at));
  const resolved = body.replace(/var\((--space-[\d-]+)\)/g, (value, token) =>
    css.match(new RegExp(`${token}:\\s*(\\d+px)`))?.[1] ?? value);
  const found = resolved.match(new RegExp(`[{;\\s]${property}:\\s*(\\d+)px`));
  return found ? Number(found[1]) : null;
};

describe('Display settings beside New task\'s actions at narrow widths', () => {
  const TOGGLE = 'body:has(.home-upgrade-actions) .floating-toggle-row--top-right';
  const ACTIONS = 'body:has(.floating-toggle-row--top-right) .home-upgrade-actions';

  it('starts the actions past the button, so neither covers the other', () => {
    const toggleRight = px(TOGGLE, 'right');
    const toggleWidth = px('.floating-toggle', 'width');
    expect(toggleRight).not.toBeNull();
    expect(toggleWidth).not.toBeNull();
    expect(px(ACTIONS, 'right')).toBeGreaterThan(toggleRight + toggleWidth);
  });
});
