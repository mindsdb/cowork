import { describe, expect, it, vi } from 'vitest';

import { fitWindowButtons, windowFrame } from './title-bar';

function fakeWindow(zoom = 1) {
  const setTitleBarOverlay = vi.fn();
  return { window: { setTitleBarOverlay, webContents: { getZoomFactor: () => zoom } } as never, setTitleBarOverlay };
}

describe('windowFrame', () => {
  it('draws the buttons over the page on a Mac and on Linux, and keeps the native title bar on Windows', () => {
    expect(windowFrame('darwin')).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 26, y: 24 } });
    expect(windowFrame('linux')).toMatchObject({ titleBarStyle: 'hidden', titleBarOverlay: { height: 48 } });
    expect(windowFrame('win32')).toEqual({ titleBarStyle: 'default' });
  });
});

describe('fitWindowButtons', () => {
  it("takes the page's theme and its row height, in the window's unzoomed pixels", () => {
    const { window, setTitleBarOverlay } = fakeWindow(1.2);
    fitWindowButtons(window, { theme: 'light', height: 64 }, 'linux');
    expect(setTitleBarOverlay).toHaveBeenCalledWith({ color: '#FFFFFF00', symbolColor: '#2E3436', height: 77 });
    fitWindowButtons(window, { theme: 'dark', height: 48 }, 'linux');
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({ color: '#0A0A0F00', symbolColor: '#E8EAED', height: 58 });
  });

  it('ignores a row it does not know', () => {
    const { window, setTitleBarOverlay } = fakeWindow();
    for (const row of [null, 'dark', {}, { theme: 'blue', height: 64 }, { theme: 'dark', height: 4000 }, { theme: 'dark', height: 48.5 }, { theme: 'dark' }]) {
      fitWindowButtons(window, row, 'linux');
    }
    expect(setTitleBarOverlay).not.toHaveBeenCalled();
  });

  it('does nothing off Linux, where Electron has no such buttons or the native title bar stays', () => {
    const { window, setTitleBarOverlay } = fakeWindow();
    for (const platform of ['darwin', 'win32'] as const) fitWindowButtons(window, { theme: 'dark', height: 64 }, platform);
    expect(setTitleBarOverlay).not.toHaveBeenCalled();
  });
});
