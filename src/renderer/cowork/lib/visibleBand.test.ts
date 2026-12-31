import { afterEach, describe, expect, it } from 'vitest';

import { visibleBand } from './visibleBand';

afterEach(() => { document.body.replaceChildren(); });

/* A box at `top` in the window, `height` tall inside its borders, since
   happy-dom lays nothing out. */
function box(overflowY: string, top: number, height: number, border = 0): HTMLElement {
  const element = document.createElement('div');
  element.style.overflowY = overflowY;
  element.getBoundingClientRect = () => new DOMRect(0, top, 100, height + 2 * border);
  Object.defineProperties(element, { clientTop: { value: border }, clientHeight: { value: height } });
  return element;
}

function nested(...boxes: HTMLElement[]): HTMLElement {
  boxes.reduce<HTMLElement>((parent, child) => { parent.append(child); return child; }, document.body);
  return boxes.at(-1)!;
}

describe('visibleBand', () => {
  it('is the box itself when it scrolls its own text, inside its border', () => {
    expect(visibleBand(nested(box('auto', 40, 300, 1)))).toEqual({ top: 41, bottom: 341 });
  });

  it('is what the column around it leaves of a box that scrolls with it', () => {
    expect(visibleBand(nested(box('auto', 310, 390), box('visible', -200, 2000)))).toEqual({ top: 310, bottom: 700 });
  });

  it.each(['auto', 'scroll', 'hidden', 'clip'])('takes the tightest edge of each %s box around it', overflow => {
    expect(visibleBand(nested(box(overflow, 100, 200), box('visible', 0, 900), box('auto', 50, 400)))).toEqual({ top: 100, bottom: 300 });
  });

  it('is empty, not upside down, for a box scrolled out of its column', () => {
    expect(visibleBand(nested(box('auto', 100, 200), box('auto', 500, 50)))).toEqual({ top: 500, bottom: 500 });
  });

  it('has no edges when nothing clips the box', () => {
    expect(visibleBand(nested(box('visible', 0, 900)))).toEqual({ top: -Infinity, bottom: Infinity });
  });
});
