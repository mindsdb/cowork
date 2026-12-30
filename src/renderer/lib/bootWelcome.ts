// When the launch screen (WelcomeLoading) shows and how long it stays.
//
// A launch that routes on within SHOW_AFTER_MS never paints the screen at all,
// so a fast start goes straight to the app. Once the screen has painted it stays
// at least MIN_SHOWN_MS, so it can't blink in and straight back out, then fades
// for FADE_MS. Every time is on one clock, ms since the page loaded
// (performance.now()), so the web sign-in gate and App's own screen, which are
// separate mounts, agree on whether it is showing.

export const SHOW_AFTER_MS = 400;
const MIN_SHOWN_MS = 500;
export const FADE_MS = 200;

/** How long a screen mounted at `now` waits before it fades in. */
export function launchShowDelay(now: number): number {
  return Math.max(0, SHOW_AFTER_MS - now);
}

/** Before routing on at `now`: how long to hold, and whether to fade out. */
export function launchHold(now: number): { holdMs: number; fade: boolean } {
  if (now < SHOW_AFTER_MS) return { holdMs: 0, fade: false };
  return { holdMs: Math.max(0, SHOW_AFTER_MS + MIN_SHOWN_MS - now), fade: true };
}
