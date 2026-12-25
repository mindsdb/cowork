import { describe, expect, it } from 'vitest';
import type { BrowserWindow } from 'electron';

import { fromMainWindowTopFrame } from './sender-frame';

function windowWith(mainFrame: object, destroyed = false): BrowserWindow {
  return { isDestroyed: () => destroyed, webContents: { mainFrame } } as unknown as BrowserWindow;
}

describe('fromMainWindowTopFrame', () => {
  const top = { name: 'top' };

  it('accepts the main window top frame', () => {
    expect(fromMainWindowTopFrame({ senderFrame: top } as never, windowWith(top))).toBe(true);
  });

  it('refuses a subframe', () => {
    expect(fromMainWindowTopFrame({ senderFrame: { name: 'child' } } as never, windowWith(top))).toBe(false);
  });

  it('refuses a sender whose frame is gone', () => {
    expect(fromMainWindowTopFrame({ senderFrame: null } as never, windowWith(top))).toBe(false);
  });

  it('refuses with no window or a destroyed one', () => {
    expect(fromMainWindowTopFrame({ senderFrame: top } as never, null)).toBe(false);
    expect(fromMainWindowTopFrame({ senderFrame: top } as never, windowWith(top, true))).toBe(false);
  });

  it('refuses another window top frame', () => {
    expect(fromMainWindowTopFrame({ senderFrame: { name: 'other-top' } } as never, windowWith(top))).toBe(false);
  });
});
