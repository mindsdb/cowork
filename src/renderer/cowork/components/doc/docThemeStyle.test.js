// How a doc theme draws the page: its scheme and colour tokens against the
// fixture shared with cowork-server, and the themed wrapper's props.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from './docTheme';
import { FONT_STACKS, TOKEN_MIX, paintTheme, resolveAutoColours, themeScheme, themeTokens, themedProps } from './docThemeStyle';

const shared = JSON.parse(readFileSync(resolve(__dirname, '../../__fixtures__/doc-themes/doc_themes.json'), 'utf8'));
const [DEFAULT, LIGHT, DARK] = BUILTIN_THEMES;

describe('a theme\'s scheme', () => {
  it('mixes the tokens the shared fixture names, by its percentages', () => {
    expect(TOKEN_MIX).toEqual(shared.tokens.mix);
  });

  it.each(shared.scheme.cases.map((c) => [c.text, c.background, c.scheme]))(
    'is, for %s text on %s, %s', (text, background, scheme) => {
      expect(themeScheme({ ...DARK, text, background })).toBe(scheme);
    },
  );
});

describe('the tokens a theme sets', () => {
  it.each([LIGHT, DARK])('are its colours and the mixes between them for $name', (theme) => {
    const tokens = themeTokens(theme);
    expect(tokens['--surface']).toBe(theme.background);
    expect(tokens['--ink']).toBe(theme.text);
    for (const [name, pct] of Object.entries(shared.tokens.mix)) {
      const want = pct === 0 ? theme.background : pct === 100 ? theme.text
        : `color-mix(in srgb, ${theme.text} ${pct}%, ${theme.background})`;
      expect([name, tokens[name]]).toEqual([name, want]);
    }
    expect(Object.keys(tokens)).toHaveLength(Object.keys(shared.tokens.mix).length);
  });

  it('are none for Auto colours', () => {
    expect(themeTokens(DEFAULT)).toEqual({});
  });
});

describe('the themed page\'s props', () => {
  it('are none for a doc without a theme', () => {
    expect(themedProps(undefined)).toEqual({});
  });

  it('carry the scheme, tokens, font and width of a theme with colours', () => {
    const props = themedProps({ ...DARK, font: 'mono', pageWidth: 1000 });
    expect(props['data-scheme']).toBe('dark');
    expect(props.style).toEqual({
      ...themeTokens(DARK),
      colorScheme: 'dark',
      '--font-body': 'var(--font-mono)',
      '--font-display': 'var(--font-mono)',
      '--doc-page-max': '1000px',
    });
  });

  it('use the page\'s font stacks', () => {
    expect(FONT_STACKS.inter).toBe('Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif');
    expect(FONT_STACKS.sans).toBe('system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif');
    expect(FONT_STACKS.mono).toBe('var(--font-mono)');
  });

  it('leave Auto colours to the app, and make 0 the full width', () => {
    const props = themedProps({ ...DEFAULT, font: 'sans', pageWidth: 0 });
    expect(props).not.toHaveProperty('data-scheme');
    expect(props.style).toEqual({ '--font-body': FONT_STACKS.sans, '--font-display': FONT_STACKS.sans, '--doc-page-max': '100%' });
  });
});

describe('paintTheme', () => {
  it('draws a theme on the wrapper directly, and paints another over it cleanly', () => {
    const el = document.createElement('div');
    paintTheme(el, { ...DARK, pageWidth: 0 });
    expect(el.getAttribute('data-scheme')).toBe('dark');
    expect(el.style.getPropertyValue('--ink')).toBe(DARK.text);
    expect(el.style.getPropertyValue('--doc-page-max')).toBe('100%');
    paintTheme(el, { ...DEFAULT, font: 'mono' });
    expect(el.hasAttribute('data-scheme')).toBe(false);
    expect(el.style.getPropertyValue('--ink')).toBe('');
    expect(el.style.getPropertyValue('--font-body')).toBe('var(--font-mono)');
    paintTheme(el, undefined);
    for (const name of ['--surface', '--ink', '--font-body', '--font-display', '--doc-page-max']) {
      expect(el.style.getPropertyValue(name)).toBe('');
    }
  });

  it('does nothing without an element', () => {
    expect(() => paintTheme(null, DARK)).not.toThrow();
  });
});

describe('Auto colours', () => {
  it('are the colours the page shows now', () => {
    const el = document.createElement('div');
    el.style.setProperty('--ink', '#0E0F10');
    el.style.setProperty('--surface', 'rgb(255, 255, 255)');
    document.body.appendChild(el);
    try {
      expect(resolveAutoColours(el)).toEqual({ text: '#0e0f10', background: '#ffffff' });
    } finally {
      el.remove();
    }
  });

  it('fall back to the Light theme\'s where nothing can be read', () => {
    expect(resolveAutoColours(null)).toEqual({ text: LIGHT.text, background: LIGHT.background });
  });
});
