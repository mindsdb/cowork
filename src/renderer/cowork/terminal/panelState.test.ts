import { describe, expect, it, vi } from 'vitest';

import { TERMINAL_HEIGHT, terminalAvailable, terminalHeight } from './panelState';
import { resetTerminalPanel } from './panelStateForTests';

describe('terminalAvailable', () => {
  it.each([
    [true, {}, true],
    [true, null, false],
    [false, {}, false],
    [false, null, false],
  ])('answers %s with bridge %o as %s', (factoryAvailable, bridge, expected) => {
    expect(terminalAvailable(factoryAvailable, bridge)).toBe(expected);
  });

  it('treats a missing bridge as none', () => {
    expect(terminalAvailable(true, undefined)).toBe(false);
  });
});

describe('terminalHeight', () => {
  it('keeps a height inside the bounds, in whole pixels, saves it and tells its listeners once per change', () => {
    resetTerminalPanel({ shown: false });
    const listener = vi.fn();
    const stop = terminalHeight.subscribe(listener);
    try {
      terminalHeight.set(400.4);
      expect(terminalHeight.get()).toBe(400);
      expect(window.localStorage.getItem('cowork.userTerminal.height')).toBe('400');
      terminalHeight.set(400);
      expect(listener).toHaveBeenCalledOnce();
      terminalHeight.set(10);
      expect(terminalHeight.get()).toBe(TERMINAL_HEIGHT.min);
      terminalHeight.set(5000);
      expect(terminalHeight.get()).toBe(TERMINAL_HEIGHT.max);
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      resetTerminalPanel({ shown: false });
      window.localStorage.clear();
    }
  });

  it.each([
    ['400', 400],
    ['5000', TERMINAL_HEIGHT.max],
    ['abc', TERMINAL_HEIGHT.initial],
    [null, TERMINAL_HEIGHT.initial],
  ])('reads a saved height of %s as %i at load', async (saved, expected) => {
    try {
      if (saved !== null) window.localStorage.setItem('cowork.userTerminal.height', saved);
      vi.resetModules();
      const loaded = await import('./panelState');
      expect(loaded.terminalHeight.get()).toBe(expected);
    } finally {
      window.localStorage.clear();
    }
  });
});
