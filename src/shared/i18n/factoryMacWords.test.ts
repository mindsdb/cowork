import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES, type SupportedLocale } from './locales';

/* Factory runs on Linux and Windows too, so a string they can show names no
   part of a Mac: it says "this computer", and a key hint comes in as an
   argument (shortcutLabel.ts). A string only a Mac shows is listed below. */

const LOCALES = join(process.cwd(), 'src', 'shared', 'i18n', 'locales');
const FACTORY_NAMESPACES = readdirSync(join(LOCALES, 'en')).filter(file => file.startsWith('factory')).map(file => file.replace('.json', ''));

/* The strings the app shows on a Mac alone, each behind a platform check. */
const MAC_ONLY: ReadonlySet<string> = new Set([
  'factory:notifications.settings.introMac',
  'factory:notifications.settings.dock',
  'factory:notifications.systemSettings',
  'factory:startBox.unsupportedIntelMac',
  'factory:userTerminal.settings.screenReaderHelpMac',
  'factoryLibrary:fileCard.showInFinder',
]);

/* Apple's names, which every language can keep in English. `\b` counts Han,
   kana and Hangul as no part of a word, so このMac and 이 Mac에서 match. */
const MAC_WORDS: readonly RegExp[] = [
  /\bMacs?\b/, /\bMacBooks?\b/, /\bmac ?OS\b/i, /\bFinder\b/, /\bDock\b/, /\bVoiceOver\b/, /\bApple\b/, /\bSystem Settings\b/, /[⌘⌥⌃⇧]/,
];

/* What macOS itself calls System Settings, the Dock, the Finder and VoiceOver
   in each language that translates them. */
const TRANSLATED_MAC_WORDS: Readonly<Record<SupportedLocale, readonly RegExp[]>> = {
  en: [],
  es: [/(Configuración|Ajustes) del Sistema/],
  'pt-BR': [/Ajustes do Sistema/],
  de: [/Systemeinstellungen/],
  fr: [/Réglages Système/i],
  it: [/Impostazioni di Sistema/],
  ja: [/システム設定/, /ファインダー/, /マック/],
  ko: [/시스템 설정/, /파인더/, /맥(북|에서|의|용| )/],
  'zh-CN': [/系统设置/, /程序坞/, /访达/, /旁白/, /苹果/],
};

const EVERY_NAMESPACE = readdirSync(join(LOCALES, 'en')).filter(file => file.endsWith('.json')).map(file => file.replace('.json', ''));

function messages(locale: SupportedLocale, namespaces: readonly string[] = FACTORY_NAMESPACES): [key: string, text: string][] {
  const found: [string, string][] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === 'string') found.push([key, value]);
    else for (const [name, child] of Object.entries(value as Record<string, unknown>)) walk(child, key.endsWith(':') ? key + name : key + '.' + name);
  };
  for (const namespace of namespaces) walk(JSON.parse(readFileSync(join(LOCALES, locale, namespace + '.json'), 'utf8')), namespace + ':');
  return found;
}

function namesMac(locale: SupportedLocale, text: string): boolean {
  return [...MAC_WORDS, ...TRANSLATED_MAC_WORDS[locale]].some(word => word.test(text));
}

/* A Mac's key glyphs in any of Cowork's strings, except where the string
   itself is about macOS. */
describe('key hints in every Cowork string', () => {
  it.each(SUPPORTED_LOCALES)('hold no Mac key glyph in %s', locale => {
    const held = messages(locale, EVERY_NAMESPACE).filter(([, text]) => /[⌘⌥⌃⇧]/.test(text) && !/macOS/.test(text));
    expect(held.map(([key, text]) => key + ': ' + text)).toEqual([]);
  });
});

describe('Factory strings that Linux and Windows can show', () => {
  it.each(SUPPORTED_LOCALES)('name no part of a Mac in %s', locale => {
    const all = messages(locale);
    expect(all.length).toBeGreaterThan(1000);
    expect(all.filter(([key, text]) => !MAC_ONLY.has(key) && namesMac(locale, text)).map(([key, text]) => key + ': ' + text)).toEqual([]);
  });

  it('keeps no key in the macOS list that is gone or names no part of a Mac', () => {
    const named = new Set(messages('en').filter(([, text]) => namesMac('en', text)).map(([key]) => key));
    expect([...MAC_ONLY].filter(key => !named.has(key))).toEqual([]);
  });

  it.each([
    ['en', 'Records are still on this Mac.'], ['en', 'Pick one of your Macs'], ['de', 'Systemeinstellungen › Mitteilungen öffnen'],
    ['ja', 'このMacでは開始できません。'], ['ja', 'Dockアイコン'], ['ko', '이 Mac에서는 시작이 꺼져 있습니다.'], ['ko', 'Finder에서 보기'],
    ['zh-CN', '程序坞图标'], ['fr', 'Nouveau terminal (⌘T)'],
  ] as const)('catches a Mac word in %s: %s', (locale, text) => expect(namesMac(locale, text)).toBe(true));

  it.each([
    ['en', 'Machine setup'], ['de', 'Rückgängig machen'], ['ko', '이 컴퓨터의 프로그램'], ['ko', '맥락을 확인하세요'],
  ] as const)('leaves other words alone in %s: %s', (locale, text) => expect(namesMac(locale, text)).toBe(false));
});
