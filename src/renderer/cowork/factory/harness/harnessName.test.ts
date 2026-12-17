import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../../shared/i18n/locales/en/factory.json';
import { harnessName } from './harnessName';
import { harnessNameEntry } from './harnessOptions';

/* The English catalog's own words, so the table below pins what a person reads. */
const menu: Record<string, string> = en.harnessMenu;
const t = (key: string, vars?: Record<string, unknown>) => {
  expect(vars).toEqual({ ns: 'factory' });
  const [group, entry] = key.split('.');
  expect(group).toBe('harnessMenu');
  return menu[entry];
};

describe('the one name of a harness', () => {
  it.each([
    ['claude_code', 'mindshub', 'Claude · MindsHub'],
    ['claude_code', 'own_login', 'Claude · your sign-in'],
    ['claude_code', null, 'Claude'],
    ['claude_code', undefined, 'Claude'],
    ['codex_engine', null, 'Codex · MindsHub'],
    ['codex_tab', null, 'Codex · your sign-in'],
    ['anton', null, 'Anton'],
  ] as const)('names %s on %s as the harness menu does', (harness, mode, name) => {
    expect(harnessName(t, harness, mode)).toBe(name);
  });

  it('never gives Claude Code a path nothing named', () => {
    expect(harnessNameEntry('claude_code', null)).toBe('claude');
    expect(harnessNameEntry('claude_code', undefined)).toBe('claude');
  });

  it('gives a launch path to Claude Code alone', () => {
    expect(harnessNameEntry('codex_engine', 'own_login')).toBe('codexMindsHub');
    expect(harnessNameEntry('codex_tab', 'mindshub')).toBe('codexOwn');
    expect(harnessNameEntry('anton', 'mindshub')).toBe('anton');
  });

  it('keeps the id of a harness this build does not name, and names no harness as null', () => {
    expect(harnessName(t, 'gemini_tab')).toBe('gemini_tab');
    expect(harnessName(t, null)).toBeNull();
    expect(harnessName(t, undefined)).toBeNull();
    expect(harnessName(t, '')).toBeNull();
  });
});

/* Every string a catalog holds, with its dotted key. */
function strings(value: unknown, key = ''): [string, string][] {
  if (typeof value === 'string') return [[key, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, child]) => strings(child, key ? key + '.' + name : name));
}

describe('the catalogs', () => {
  const locales = resolve(__dirname, '../../../../shared/i18n/locales');
  const PATHS = ['claudeOwn', 'claudeMindsHub', 'codexMindsHub', 'codexOwn'];

  /* A second key that holds a path's name is a second source, and the two
     drift: the Spanish coverage list once read "Claude · tu inicio de sesión"
     beside the menu's "Claude · tu cuenta". */
  it.each(readdirSync(locales))('hold each launch path’s name once in %s, under the harness menu', (locale) => {
    const folder = join(locales, locale);
    const factory = JSON.parse(readFileSync(join(folder, 'factory.json'), 'utf-8')) as { harnessMenu: Record<string, string> };
    const names = PATHS.map(path => factory.harnessMenu[path]);
    expect(new Set(names).size).toBe(PATHS.length);
    const copies = readdirSync(folder).filter(file => file.endsWith('.json')).flatMap(file =>
      strings(JSON.parse(readFileSync(join(folder, file), 'utf-8')))
        .filter(([key, text]) => names.includes(text) && !(file === 'factory.json' && key.startsWith('harnessMenu.')))
        .map(([key]) => file + ':' + key));
    expect(copies).toEqual([]);
  });
});
