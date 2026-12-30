import { afterEach, describe, expect, it, vi } from 'vitest';

import { popupPadding } from './popupPadding';

afterEach(() => { vi.unstubAllGlobals(); });
const overlay = (visible: boolean) => vi.stubGlobal('navigator', { windowControlsOverlay: { visible, getTitlebarAreaRect: () => ({ height: 64 }) } });

describe('popupPadding', () => {
  it('leaves the padding alone where no window buttons are drawn over the page', () => {
    expect([popupPadding(), popupPadding(12), popupPadding({ top: 3 })]).toEqual([5, 12, { top: 3 }]);
    overlay(false); // full screen
    expect(popupPadding(12)).toBe(12);
  });

  it('keeps a popup below the window buttons, and its other sides where they were', () => {
    overlay(true);
    expect(popupPadding()).toEqual({ top: 69, right: 5, bottom: 5, left: 5 });
    expect(popupPadding(0)).toEqual({ top: 64, right: 0, bottom: 0, left: 0 });
    expect(popupPadding({ left: 8 })).toEqual({ top: 64, left: 8 });
  });
});
