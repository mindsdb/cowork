// The Library page in Edit marks itself data-keeps-click-focus, so a mouse
// click on Versions or Show diff leaves focus inside the page and Cmd-S still
// reaches it. App's blur after a mouse click carries that exception as the
// one condition in that effect. A change that drops it leaves every Library
// test green, since those tests mount clickFocus.ts's copy of the effect,
// so a source guard holds the line,
// in the spirit of App.homePrefill.test.js.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KEEPS_CLICK_FOCUS } from './lib/clickFocus';

const APP = readFileSync(resolve(__dirname, 'App.jsx'), 'utf-8');

/* The mouseup handler of App's blur effect, or '' when its anchors are gone. */
const blurHandler = () => {
  const start = APP.indexOf('const onMouseUp = (e) => {');
  const end = start < 0 ? -1 : APP.indexOf("document.addEventListener('mouseup', onMouseUp, true);", start);
  return end > start ? APP.slice(start, end) : '';
};

describe("App's blur after a mouse click", () => {
  it('finds the handler that blurs the clicked button, so the check below is not vacuous', () => {
    expect(blurHandler()).toContain('btn.blur()');
  });

  it('leaves focus on a button inside an element that carries KEEPS_CLICK_FOCUS', () => {
    const condition = blurHandler().split('\n').find((line) => line.trim().startsWith('if (btn &&'));
    expect(condition).toContain(`&& !btn.closest('[${KEEPS_CLICK_FOCUS}]')`);
  });
});
