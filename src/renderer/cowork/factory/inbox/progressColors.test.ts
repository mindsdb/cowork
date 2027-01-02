import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CUSTOM_THEME, applyCustomTheme } from '../../../lib/customTheme';

const styles = join(__dirname, '../../styles');
const read = (path: string) => readFileSync(path, 'utf8');

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  return css.slice(start, css.indexOf('\n}', start));
}

function token(css: string, name: string): string | null {
  return new RegExp(`\\s${name}:\\s*([^;]+);`).exec(css)?.[1].trim() ?? null;
}

/* Every block that sets the accent, with the token its done green reads. */
const THEMES = [
  ['globals.css', 'body, body[data-theme="light"], .doc-themed[data-scheme="light"]', '--ok'],
  ['globals.css', 'body[data-theme="dark"], .doc-themed[data-scheme="dark"]', '--ok'],
  ['skin-8bit.css', 'body[data-skin="8bit"][data-theme="dark"]', '--success'],
  ['skin-8bit.css', 'body[data-skin="8bit"][data-theme="light"]', '--success'],
] as const;

afterEach(() => applyCustomTheme(null));

describe("a running agent's color", () => {
  it.each(THEMES)('has its own token in %s %s, apart from the done green', (file, selector, done) => {
    const theme = block(read(join(styles, file)), selector);
    expect(token(theme, '--accent')).not.toBeNull();
    const running = token(theme, '--state-running');
    expect(running).not.toBeNull();
    expect(running).not.toBe(token(theme, done));
  });

  it("is a token an organization's custom style never writes", () => {
    applyCustomTheme({ ...DEFAULT_CUSTOM_THEME, accent: '#22c55e' }, 'dark');
    expect(document.body.style.getPropertyValue('--accent')).not.toBe('');
    expect(document.body.style.getPropertyValue('--state-running')).toBe('');
  });

  it('colors the working segment and the Working dot', () => {
    expect(read(join(__dirname, 'progress.css')))
      .toMatch(/i:is\(\[data-state="working"\], \[data-state="finishing"\]\) \{ background: var\(--state-running\);/);
    expect(read(join(__dirname, '../parts/parts.css')))
      .toMatch(/\.factory-dot\[data-state="working"\] \{ background: var\(--state-running\); \}/);
  });
});
