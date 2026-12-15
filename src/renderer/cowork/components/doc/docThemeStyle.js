// How a doc's theme draws the page in the pane. DocPane's `.doc-themed`
// wrapper (the page and its tabs, not the header or the bars) carries the
// scheme, which picks globals.css's scheme palette, then the theme's own
// colour tokens over it, its font and its page width.
import { hexToRgb, relativeLuminance } from '../../../lib/customTheme';
import { BUILTIN_THEMES, cssHex } from './docTheme';

/**
 * Per token, the percent of the text colour mixed into the background (the
 * shared fixture's `tokens.mix`): 0 is the background itself, 100 the text.
 */
export const TOKEN_MIX = Object.freeze({
  '--surface': 0, '--surface-2': 4, '--surface-3': 8,
  '--ink': 100, '--ink-2': 85, '--ink-3': 62, '--ink-4': 45, '--ink-5': 30,
  '--line': 12, '--line-2': 18,
});

// The page's stacks (cowork-server render.py), so preview and page pick the same
// face; mono is the app's own token, since the app bundles JetBrains Mono.
export const FONT_STACKS = Object.freeze({
  inter: 'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
  nunito: 'Nunito,Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
  sans: 'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
  mono: 'var(--font-mono)',
});

/** 'dark' when the text is lighter than the background, else 'light'; null for Auto colours. */
export function themeScheme(theme) {
  if (!theme?.text || !theme?.background) return null;
  return relativeLuminance(hexToRgb(theme.text)) > relativeLuminance(hexToRgb(theme.background)) ? 'dark' : 'light';
}

/** The colour tokens a theme sets on the page; none for Auto colours. */
export function themeTokens(theme) {
  if (!theme?.text || !theme?.background) return {};
  const { text, background } = theme;
  const value = (pct) => (pct === 0 ? background : pct === 100 ? text : `color-mix(in srgb, ${text} ${pct}%, ${background})`);
  return Object.fromEntries(Object.entries(TOKEN_MIX).map(([name, pct]) => [name, value(pct)]));
}

/** The `.doc-themed` wrapper's props for `theme`; none for a doc without one. */
export function themedProps(theme) {
  if (!theme) return {};
  const scheme = themeScheme(theme);
  const font = FONT_STACKS[theme.font];
  const style = {
    ...themeTokens(theme),
    ...(scheme ? { colorScheme: scheme } : {}),
    '--font-body': font,
    '--font-display': font,
    // Not `none`: doc.css centres the page with calc() on this value.
    '--doc-page-max': theme.pageWidth === 0 ? '100%' : `${theme.pageWidth}px`,
  };
  return scheme ? { 'data-scheme': scheme, style } : { style };
}

// Every property themedProps can set, as CSS names, so a paint clears what the last one set.
const PAINTED = [...Object.keys(TOKEN_MIX), '--font-body', '--font-display', '--doc-page-max', 'color-scheme'];
const cssName = (key) => (key.startsWith('--') ? key : key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

/**
 * Draw `theme` on the wrapper `el` directly, as themedProps would: a colour
 * being dragged fires `input` per pixel, and a React render of the pane (and
 * every block in it) per event would make typing lag. Painting the doc's own
 * theme puts back what React set.
 */
export function paintTheme(el, theme) {
  if (!el) return;
  for (const name of PAINTED) el.style.removeProperty(name);
  const { 'data-scheme': scheme, style = {} } = themedProps(theme);
  for (const [key, value] of Object.entries(style)) el.style.setProperty(cssName(key), value);
  if (scheme) el.setAttribute('data-scheme', scheme);
  else el.removeAttribute('data-scheme');
}

/** The colours Auto shows on `el` now, as #rrggbb; the Light theme's where they cannot be read. */
export function resolveAutoColours(el) {
  const style = el && typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const light = BUILTIN_THEMES[1];
  return {
    text: cssHex(style?.getPropertyValue('--ink')) || light.text,
    background: cssHex(style?.getPropertyValue('--surface')) || light.background,
  };
}
