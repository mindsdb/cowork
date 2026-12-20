// A doc's appearance theme (`theme` in a cowork.doc/1 doc): its validator, the
// built-in themes and the rules the appearance panel follows. cowork-server's
// cowork/docs/theme.py validates the same way; __fixtures__/doc-themes pins
// what the two share.
import { contrastRatio } from '../../../lib/customTheme';

export const FONTS = ['inter', 'nunito', 'sans', 'mono'];
export const TAB_POSITIONS = ['left', 'right', 'top'];
export const PAGE_WIDTH_MIN = 480;
export const PAGE_WIDTH_MAX = 1600;
export const NAME_MAX = 40;
// The server refuses a save past this many (409 limit_reached); the panel only names it.
export const SAVED_THEMES_LIMIT = 50;
// A built-in theme that was changed is stored under this name, which no saved
// theme may take; the panel never shows it as text.
export const CUSTOM_NAME = 'Custom';
// 0 is the pane's full width.
export const WIDTH_PRESETS = Object.freeze({ narrow: 640, normal: 760, wide: 1000, full: 0 });
export const BUILTIN_THEMES = Object.freeze([
  Object.freeze({ name: 'Default', font: 'inter', text: null, background: null, pageWidth: 760, tabs: 'left' }),
  Object.freeze({ name: 'Light', font: 'inter', text: '#1f2328', background: '#ffffff', pageWidth: 760, tabs: 'left' }),
  Object.freeze({ name: 'Dark', font: 'inter', text: '#e6e6e6', background: '#1e1f22', pageWidth: 760, tabs: 'left' }),
]);
// A doc without a theme looks like this one.
export const DEFAULT_THEME = BUILTIN_THEMES[0];

const KEYS = ['name', 'font', 'text', 'background', 'pageWidth', 'tabs'];
const HEX = /^#[0-9A-Fa-f]{6}$/;
// Unicode's Cc is exactly U+0000-U+001F and U+007F-U+009F: the server's [\x00-\x1f\x7f-\x9f].
const CONTROL = /\p{Cc}/gu;
// WCAG AA for body text.
const MIN_CONTRAST = 4.5;

/**
 * The key saved theme names are compared by, for the Save hint. cowork-server
 * keys by `casefold()` and decides duplicates; the two agree on the fixture's
 * cases and differ only on letters such as ß.
 */
export const nameKey = (name) => String(name ?? '').trim().toLowerCase();

/** A theme name as the server stores it: control characters removed first, then trimmed. */
export const cleanThemeName = (value) => value.replace(CONTROL, '').trim();
export const RESERVED_NAME_KEYS = new Set([...BUILTIN_THEMES.map((t) => t.name), CUSTOM_NAME].map(nameKey));

// A colour as stored (lowercase #rrggbb), null for Auto, undefined for anything else.
const colour = (v) => (v === null ? null : typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);

/**
 * `{ theme }`: `value` rebuilt from the known keys alone, or `{ error }`. Every
 * value ends up in CSS, so nothing outside these shapes is accepted.
 */
export function validateTheme(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'a theme is an object' };
  const name = typeof value.name === 'string' ? cleanThemeName(value.name) : '';
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX) return { error: `name is 1 to ${NAME_MAX} characters` };
  if (!FONTS.includes(value.font)) return { error: `font is one of ${FONTS.join(', ')}` };
  const text = colour(value.text);
  const background = colour(value.background);
  if (text === undefined || background === undefined) return { error: 'text and background are #rrggbb or null' };
  // One colour from the app and one fixed could put dark text on a dark app surface.
  if ((text === null) !== (background === null)) return { error: 'text and background are both set or both null' };
  const width = value.pageWidth;
  if (!Number.isInteger(width) || (width !== 0 && (width < PAGE_WIDTH_MIN || width > PAGE_WIDTH_MAX))) {
    return { error: `pageWidth is 0 or ${PAGE_WIDTH_MIN} to ${PAGE_WIDTH_MAX}` };
  }
  if (!TAB_POSITIONS.includes(value.tabs)) return { error: `tabs is one of ${TAB_POSITIONS.join(', ')}` };
  return { theme: { name, font: value.font, text, background, pageWidth: width, tabs: value.tabs } };
}

/** The six values a theme is compared and sent by. */
export const themeParams = (theme) => Object.fromEntries(KEYS.map((k) => [k, theme[k]]));

export const sameTheme = (a, b) => !!a && !!b && KEYS.every((k) => a[k] === b[k]);

/** A saved theme row from the server as `[{ id, ...theme }]`, or `[]` for one that does not validate. */
export function savedTheme(row) {
  const { theme } = validateTheme(row);
  return theme && row.id != null ? [{ id: String(row.id), ...theme }] : [];
}

/**
 * The tile a doc's theme selects: the first alike in name and all five values,
 * Default for no theme. Built-in tiles come first and saved themes cannot be
 * named Default, so the Default tile is the one found.
 */
export const selectedTileKey = (theme, tiles) => tiles.find((t) => sameTheme(t.theme, theme || DEFAULT_THEME))?.key ?? null;

/**
 * The saved theme a doc's theme was made from: the one with its name, whatever
 * the values now. Null for a built-in theme, a changed built-in one, and a name
 * the person has not saved.
 */
export const sourceTheme = (theme, saved) => (theme && saved.find((s) => nameKey(s.name) === nameKey(theme.name))) || null;

/**
 * The doc's theme with `patch` applied: named Custom once it leaves a built-in
 * tile (`builtin`), else under the name it has, and with both colours set once one is (`auto()` gives the colours the page
 * shows now). Null when the result is not a valid theme.
 */
export function changedTheme(theme, patch, { builtin, auto }) {
  const base = theme || DEFAULT_THEME;
  const next = { ...themeParams(base), ...patch, name: builtin ? CUSTOM_NAME : base.name };
  if ((next.text === null) !== (next.background === null)) {
    const now = auto();
    if (next.text === null) next.text = now.text;
    if (next.background === null) next.background = now.background;
  }
  return validateTheme(next).theme || null;
}

/** Why the doc's theme cannot be saved under `name`: 'empty', 'reserved', 'taken', or null. */
export function nameProblem(name, saved) {
  const key = nameKey(name);
  if (!key) return 'empty';
  if (RESERVED_NAME_KEYS.has(key)) return 'reserved';
  if (saved.some((s) => nameKey(s.name) === key)) return 'taken';
  return null;
}

/** Whether a theme's text is hard to read on its background; Auto colours never are. */
export const lowContrast = (theme) => !!theme?.text && !!theme?.background
  && contrastRatio(theme.text, theme.background) < MIN_CONTRAST;

/** A computed CSS colour (#rgb, #rrggbb, rgb(), rgba()) as lowercase #rrggbb, or null. */
export function cssHex(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(v);
  if (!rgb) return null;
  return `#${rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}`;
}
