import { describe, it, expect } from 'vitest';
import { SHOW_AFTER_MS, launchHold, launchShowDelay } from './bootWelcome';

describe('launchShowDelay', () => {
  it('waits out the rest of the show delay, then shows at once', () => {
    expect(launchShowDelay(0)).toBe(SHOW_AFTER_MS);
    expect(launchShowDelay(150)).toBe(SHOW_AFTER_MS - 150);
    expect(launchShowDelay(SHOW_AFTER_MS)).toBe(0);
    expect(launchShowDelay(5000)).toBe(0);
  });
});

describe('launchHold', () => {
  it('routes on at once when the screen never showed', () => {
    expect(launchHold(0)).toEqual({ holdMs: 0, fade: false });
    expect(launchHold(SHOW_AFTER_MS - 1)).toEqual({ holdMs: 0, fade: false });
  });

  it('keeps a screen that just appeared up long enough not to blink', () => {
    expect(launchHold(SHOW_AFTER_MS)).toEqual({ holdMs: 500, fade: true });
    expect(launchHold(SHOW_AFTER_MS + 200)).toEqual({ holdMs: 300, fade: true });
  });

  it('adds no hold to a slow launch, only the fade', () => {
    expect(launchHold(3000)).toEqual({ holdMs: 0, fade: true });
  });
});
