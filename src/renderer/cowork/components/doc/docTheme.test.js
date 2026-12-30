// The doc theme validator and the appearance panel's rules, against the fixture
// shared with cowork-server.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_THEMES, CUSTOM_NAME, FONTS, NAME_MAX, PAGE_WIDTH_MAX, PAGE_WIDTH_MIN, RESERVED_NAME_KEYS, SAVED_THEMES_LIMIT,
  TAB_POSITIONS, WIDTH_PRESETS, changedTheme, cleanThemeName, cssHex, lowContrast, nameKey, nameProblem, savedTheme, selectedTileKey, sourceTheme,
  validateTheme,
} from './docTheme';

const FIXTURE_BYTES = readFileSync(resolve(__dirname, '../../__fixtures__/doc-themes/doc_themes.json'));
const shared = JSON.parse(FIXTURE_BYTES);
// The same digest is pinned in cowork-server's tests/test_docs_theme.py.
const FIXTURE_SHA256 = 'c38ec2034c68a53a880e6fe70c115dc6509692e4998b1aede6f9f7da813c3d9d';

const DARK = { name: 'Dark', font: 'inter', text: '#e6e6e6', background: '#1e1f22', pageWidth: 760, tabs: 'left' };
const BEL = String.fromCharCode(7);
const TAB = String.fromCharCode(9);
const autoColours = () => vi.fn(() => ({ text: '#0e0f10', background: '#ffffff' }));

describe('the shared fixture', () => {
  it('runs the pinned copy', () => {
    // A change to the fixture stops here until its digest is pinned in both repos.
    expect(createHash('sha256').update(FIXTURE_BYTES).digest('hex')).toBe(FIXTURE_SHA256);
  });

  it('holds the built-ins, values and limits this module hard-codes', () => {
    expect(BUILTIN_THEMES).toEqual(shared.builtins);
    expect(FONTS).toEqual(shared.fonts);
    expect(TAB_POSITIONS).toEqual(shared.tabs);
    expect({ min: PAGE_WIDTH_MIN, max: PAGE_WIDTH_MAX, full: 0 }).toEqual(shared.pageWidth);
    expect(WIDTH_PRESETS).toEqual(shared.widthPresets);
    expect(NAME_MAX).toBe(shared.name.maxLength);
    expect(SAVED_THEMES_LIMIT).toBe(shared.savedThemesLimit);
    expect([...BUILTIN_THEMES.map((t) => t.name), CUSTOM_NAME]).toEqual(shared.name.reserved);
    expect([...RESERVED_NAME_KEYS]).toEqual(shared.name.reserved.map(nameKey));
  });

  it.each(shared.nameKey.cases)('keys the name %j as %j', (name, key) => {
    expect(nameKey(name)).toBe(key);
  });
});

describe('cleanThemeName', () => {
  it('removes U+0000-U+001F and U+007F-U+009F, as the server\'s pattern does, then trims', () => {
    for (let code = 0; code < 0x100; code += 1) {
      const ch = String.fromCharCode(code);
      const removed = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
      expect([code, cleanThemeName(`a${ch}b`)]).toEqual([code, removed ? 'ab' : `a${ch}b`]);
    }
    expect(cleanThemeName(` ${TAB}Ocean${BEL} `)).toBe('Ocean');
    expect(cleanThemeName(` ${BEL} Ocean`)).toBe('Ocean');
  });
});

describe('validateTheme', () => {
  it('rebuilds a theme from its known keys, lower-cases its colours and cleans its name', () => {
    expect(validateTheme({ ...DARK, name: `  Dark${BEL} `, text: '#E6E6E6', extra: 'x' })).toEqual({ theme: DARK });
  });

  it('takes Auto colours, a full-width page and both ends of the width range', () => {
    for (const pageWidth of [0, 480, 1600]) {
      const value = { ...DARK, text: null, background: null, pageWidth };
      expect(validateTheme(value)).toEqual({ theme: value });
    }
  });

  it.each([
    ['a missing name', { name: undefined }],
    ['a name of control characters and spaces', { name: ` ${BEL}${TAB} ` }],
    ['a name over 40 characters', { name: 'x'.repeat(41) }],
    ['an unknown font', { font: 'serif' }],
    ['a short hex colour', { text: '#fff' }],
    ['a named colour', { background: 'red' }],
    ['one colour Auto and the other set', { text: null }],
    ['a missing colour', { background: undefined }],
    ['a boolean page width', { pageWidth: true }],
    ['a fractional page width', { pageWidth: 760.5 }],
    ['a page width as text', { pageWidth: '760' }],
    ['a page width under the range', { pageWidth: 479 }],
    ['a page width over the range', { pageWidth: 1601 }],
    ['an unknown tab position', { tabs: 'bottom' }],
  ])('refuses %s', (_, patch) => {
    expect(validateTheme({ ...DARK, ...patch })).toEqual({ error: expect.any(String) });
  });

  it('counts a name in characters, as Python does, and refuses anything but an object', () => {
    expect(validateTheme({ ...DARK, name: '🌙'.repeat(40) }).theme?.name).toBe('🌙'.repeat(40));
    for (const value of [null, 'Dark', [DARK]]) expect(validateTheme(value)).toEqual({ error: expect.any(String) });
  });
});

describe('saved themes and their names', () => {
  it('keeps a valid row with its id, and drops the rest', () => {
    expect(savedTheme({ id: 'th_1', ...DARK, name: 'Night', createdAt: 'x' })).toEqual([{ id: 'th_1', ...DARK, name: 'Night' }]);
    expect(savedTheme({ ...DARK })).toEqual([]);
    expect(savedTheme({ id: 'th_2', ...DARK, font: 'serif' })).toEqual([]);
  });

  it('says why a name cannot be saved', () => {
    const saved = [{ id: 'th_1', ...DARK, name: 'Ocean' }];
    expect(nameProblem('   ', saved)).toBe('empty');
    expect(nameProblem(' dark ', saved)).toBe('reserved');
    expect(nameProblem('custom', saved)).toBe('reserved');
    expect(nameProblem('OCEAN', saved)).toBe('taken');
    expect(nameProblem('Night', saved)).toBeNull();
  });
});

describe('sourceTheme', () => {
  const ocean = { id: 'th_1', ...DARK, name: 'Ocean' };

  it('is the saved theme with the name, whatever the values', () => {
    expect(sourceTheme({ ...DARK, name: 'ocean', font: 'mono' }, [ocean])).toBe(ocean);
  });

  it('is none for no theme, a changed built-in one or a name not saved', () => {
    for (const theme of [undefined, { ...DARK, name: CUSTOM_NAME }, { ...DARK, name: 'Sea' }]) {
      expect(sourceTheme(theme, [ocean])).toBeNull();
    }
  });
});

describe('the selected tile', () => {
  const tiles = [
    ...BUILTIN_THEMES.map((theme) => ({ key: `builtin:${theme.name}`, theme, builtin: true })),
    { key: 'th_1', id: 'th_1', theme: { ...DARK, name: 'Ocean', pageWidth: 1000 } },
  ];

  it('is Default for a doc without a theme', () => {
    expect(selectedTileKey(undefined, tiles)).toBe('builtin:Default');
  });

  it('is the tile alike in name and every value', () => {
    expect(selectedTileKey(DARK, tiles)).toBe('builtin:Dark');
    expect(selectedTileKey({ ...DARK, name: 'Ocean', pageWidth: 1000 }, tiles)).toBe('th_1');
  });

  it('is none for a theme that differs in its name or any value', () => {
    expect(selectedTileKey({ ...DARK, name: CUSTOM_NAME }, tiles)).toBeNull();
    expect(selectedTileKey({ ...DARK, tabs: 'top' }, tiles)).toBeNull();
  });
});

describe('changedTheme', () => {
  it('names a built-in theme that leaves its tile Custom', () => {
    expect(changedTheme(DARK, { font: 'mono' }, { builtin: true, auto: autoColours() }))
      .toEqual({ ...DARK, font: 'mono', name: CUSTOM_NAME });
  });

  it('keeps the name of any other theme', () => {
    expect(changedTheme({ ...DARK, name: 'Sea' }, { pageWidth: 0 }, { builtin: false, auto: autoColours() }))
      .toEqual({ ...DARK, name: 'Sea', pageWidth: 0 });
  });

  it('starts from Default for a doc without a theme, and leaves Auto colours alone', () => {
    const auto = autoColours();
    expect(changedTheme(undefined, { tabs: 'top' }, { builtin: true, auto }))
      .toEqual({ ...BUILTIN_THEMES[0], name: CUSTOM_NAME, tabs: 'top' });
    expect(auto).not.toHaveBeenCalled();
  });

  it('fills the other colour from the page when one leaves Auto', () => {
    expect(changedTheme(undefined, { background: '#222222' }, { builtin: true, auto: autoColours() }))
      .toEqual({ ...BUILTIN_THEMES[0], name: CUSTOM_NAME, text: '#0e0f10', background: '#222222' });
    expect(changedTheme(undefined, { text: '#ABCDEF' }, { builtin: true, auto: autoColours() }))
      .toEqual({ ...BUILTIN_THEMES[0], name: CUSTOM_NAME, text: '#abcdef', background: '#ffffff' });
  });

  it('is null for a value that is not valid', () => {
    expect(changedTheme(DARK, { pageWidth: 100 }, { builtin: true, auto: autoColours() })).toBeNull();
  });
});

describe('contrast and colours', () => {
  it('flags text below 4.5:1 on its background, never Auto colours', () => {
    expect(lowContrast({ ...DARK, text: '#777777', background: '#808080' })).toBe(true);
    expect(lowContrast(DARK)).toBe(false);
    expect(lowContrast(BUILTIN_THEMES[0])).toBe(false);
    expect(lowContrast(undefined)).toBe(false);
  });

  it.each([
    ['#0E0F10', '#0e0f10'],
    [' #abc ', '#aabbcc'],
    ['rgb(34, 211, 238)', '#22d3ee'],
    ['rgba(255,255,255,0.5)', '#ffffff'],
    ['', null],
    ['var(--ink)', null],
  ])('reads the CSS colour %j as %j', (css, hex) => {
    expect(cssHex(css)).toBe(hex);
  });
});
