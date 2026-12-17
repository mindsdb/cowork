// Canonical responsive breakpoints — the single source of truth for the
// app's layout-mode switches. `useBreakpoint` (hooks/useBreakpoint.js)
// reads these in JS, and the CSS side documents the same values (see the
// "Responsive scale" comment in styles/globals.css) so a resize crosses
// one boundary in both systems at the same width. Before this module the
// JS switched at 640/900 while the CSS switched at 700/760/820/1050/…,
// which is why the tablet band felt half-transformed.
//
//   phone    width <  640      → MobileShell (bespoke mobile chrome)
//   tablet   640 ≤ width < 900  → docked slim icon-rail sidebar
//   desktop  width ≥  900      → full docked sidebar
//
// Boundaries name the max width of the band below them, so
// `width < PHONE_MAX` reads as "phone". CSS max-width rules use the `.98`
// convention (e.g. 639.98) to avoid a double-match at the exact pixel.
export const PHONE_MAX = 640;
export const TABLET_MAX = 900;

/* The shared browser's pane takes a grid column beside the chat from this
   width up, and floats over it below. components/browser/browser-panel.css
   switches at BROWSER_PANE_INLINE_MIN_CSS. */
export const BROWSER_PANE_INLINE_MIN = 1160;
export const BROWSER_PANE_INLINE_MIN_CSS = BROWSER_PANE_INLINE_MIN - 0.02; // 1159.98
