import { normalizeLocale, type SupportedLocale } from '../../shared/i18n/locales';
import { sourceTranslator, type Translate } from '../../shared/i18n/translate';
import factoryen from '../../shared/i18n/locales/en/factory.json';
import factoryInboxen from '../../shared/i18n/locales/en/factoryInbox.json';
import factoryes from '../../shared/i18n/locales/es/factory.json';
import factoryInboxes from '../../shared/i18n/locales/es/factoryInbox.json';
import factoryptBR from '../../shared/i18n/locales/pt-BR/factory.json';
import factoryInboxptBR from '../../shared/i18n/locales/pt-BR/factoryInbox.json';
import factoryde from '../../shared/i18n/locales/de/factory.json';
import factoryInboxde from '../../shared/i18n/locales/de/factoryInbox.json';
import factoryfr from '../../shared/i18n/locales/fr/factory.json';
import factoryInboxfr from '../../shared/i18n/locales/fr/factoryInbox.json';
import factoryit from '../../shared/i18n/locales/it/factory.json';
import factoryInboxit from '../../shared/i18n/locales/it/factoryInbox.json';
import factoryja from '../../shared/i18n/locales/ja/factory.json';
import factoryInboxja from '../../shared/i18n/locales/ja/factoryInbox.json';
import factoryko from '../../shared/i18n/locales/ko/factory.json';
import factoryInboxko from '../../shared/i18n/locales/ko/factoryInbox.json';
import factoryzhCN from '../../shared/i18n/locales/zh-CN/factory.json';
import factoryInboxzhCN from '../../shared/i18n/locales/zh-CN/factoryInbox.json';

const catalogs = {
  'en': [factoryen, factoryInboxen],
  'es': [factoryes, factoryInboxes],
  'pt-BR': [factoryptBR, factoryInboxptBR],
  'de': [factoryde, factoryInboxde],
  'fr': [factoryfr, factoryInboxfr],
  'it': [factoryit, factoryInboxit],
  'ja': [factoryja, factoryInboxja],
  'ko': [factoryko, factoryInboxko],
  'zh-CN': [factoryzhCN, factoryInboxzhCN],
} as const;

export function notificationLanguage(locale: string): Translate {
  const language: SupportedLocale = normalizeLocale(locale) ?? 'en';
  const [factory, inbox] = catalogs[language].map(sourceTranslator);
  return (key, variables) => key.startsWith('factoryInbox:')
    ? inbox(key.slice('factoryInbox:'.length), variables)
    : factory(key, variables);
}
