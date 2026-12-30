import { useState } from 'react';
import { Section, SettingsGroup } from './settingsLayout';
import Button from '../../components/ui/Button';
import { Field, Input, Select } from '../../components/ui';
import { testWebSearch } from '../../api';
import { useTranslation } from '../../../lib/i18n';
import { llmViaMindsHub } from '../../lib/voice/voicePrefs';

/* Settings > Agent > Web search (ENG-6076), beside the decision model.

   Where the turn's web search runs. cowork-server's `web_search_provider`:
     mindshub  MindsHub's search (Exa), included, no key: the early search
               beside the route decision that shows sources and answers simple
               web questions in seconds
     none      no early search: turns run as before it, and the model keeps its
               own web search
     exa       the organization's own Exa key, or an Exa-compatible endpoint at
               `web_search_base_url` ("Exa-compatible (custom URL)" here)
     brave     the organization's own Brave key
   The server reads an unset choice as MindsHub when the models run on
   MindsHub, else none, and lists that. The key (`web_search_api_key`) is a
   secret read back as '***'. The fields save with the form, like the decision
   model's, and Test sends one search through the provider in the fields, or
   the stored one where they are unchanged. MindsHub is offered where the
   models run on MindsHub, or where it is already the choice.

   A server that predates the settings lists no `web_search_provider` and
   would refuse to save it, so the group shows nothing there; nor where a
   server marks the settings unavailable (`available: false`).
   See webSearchSettingsShown.

   The server clears the stored key when the provider or URL changes without
   a new one, so after such a change the key field reads empty, not saved.
   A save the server refuses over the URL (`urlError`, its message) shows
   under the URL field until the URL is edited. */

/** Whether Settings shows the group: the server has the settings, and hasn't
 *  marked them unavailable (null or missing reads as available). */
export function webSearchSettingsShown(settings) {
  if (settings?.webSearchProvider === undefined) return false;
  const unavailable = settings?.unavailableSettings || {};
  return !['webSearchProvider', 'webSearchBaseUrl', 'webSearchApiKey'].some((k) => unavailable[k]);
}

/* The picker's choices. 'exa-compatible' is the server's 'exa' at a custom URL. */
const CHOICES = ['mindshub', 'none', 'exa', 'exa-compatible', 'brave'];
/** The server's value for a choice. */
const providerFor = (choice) => (choice === 'exa-compatible' ? 'exa' : choice);

/** What the picker shows for the saved settings. */
export function webSearchChoice(settings) {
  const provider = String(settings?.webSearchProvider || '').trim().toLowerCase();
  if (provider === 'mindshub') return 'mindshub';
  if (provider === 'brave') return 'brave';
  if (provider === 'exa') return String(settings?.webSearchBaseUrl || '').trim() ? 'exa-compatible' : 'exa';
  return 'none';
}

export default function WebSearchSettingsGroup({ settings, setSetting, agentLabel = 'Anton', mindsConnected, readOnly = false, urlError = null }) {
  const { t } = useTranslation('settingsTools');
  const [test, setTest] = useState({ busy: false, ok: null, note: '' });
  const viaMindsHub = mindsConnected ?? llmViaMindsHub(settings);
  // Picking Exa-compatible shows the URL field before a URL is typed, which
  // is what the saved settings would otherwise read it from.
  const [picked, setPicked] = useState(() => webSearchChoice(settings));
  const saved = webSearchChoice(settings);
  const choice = picked === 'exa-compatible' && saved === 'exa' ? 'exa-compatible' : saved;
  const url = (settings.webSearchBaseUrl ?? '').trim();
  const storedKey = settings.webSearchApiKey ?? '';
  const provider = providerFor(choice);
  // MindsHub's search is included: no key, no URL.
  const ownProvider = choice === 'exa' || choice === 'exa-compatible' || choice === 'brave';
  // The provider and URL the saved key belongs to: taken again whenever the
  // key the server reports changes (a load, a save).
  const savedProvider = String(settings.webSearchProvider || 'none');
  const [keyFor, setKeyFor] = useState({ key: storedKey, provider: savedProvider, url });
  if (storedKey !== keyFor.key) setKeyFor({ key: storedKey, provider: savedProvider, url });
  // A saved key for another provider or URL is cleared on save: show none.
  const key = storedKey === '***' && (savedProvider !== keyFor.provider || url !== keyFor.url) ? '' : storedKey;

  const clearTest = () => setTest({ busy: false, ok: null, note: '' });
  const edit = (settingKey, value) => {
    clearTest();
    setSetting(settingKey, value);
  };
  const pick = (next) => {
    clearTest();
    setPicked(next);
    setSetting('webSearchProvider', providerFor(next));
    // Only an Exa-compatible endpoint has a URL of its own.
    if (next !== 'exa-compatible') setSetting('webSearchBaseUrl', '');
  };

  const runTest = async () => {
    setTest({ busy: true, ok: null, note: '' });
    let answer;
    try {
      answer = await testWebSearch({ provider, baseUrl: choice === 'exa-compatible' ? url : '', apiKey: ownProvider ? key : '' });
    } catch (err) {
      setTest({ busy: false, ok: false, note: t('webSearch.failed', { error: err?.message || '?' }) });
      return;
    }
    if (answer?.ok === true) {
      setTest({ busy: false, ok: true, note: t('webSearch.passed', { ms: answer.ms ?? 0 }) });
    } else {
      setTest({ busy: false, ok: false, note: t('webSearch.failed', { error: answer?.error || '?' }) });
    }
  };

  if (!webSearchSettingsShown(settings)) return null;

  const options = CHOICES
    .filter((value) => value !== 'mindshub' || viaMindsHub || choice === 'mindshub')
    .map((value) => ({ value, label: t(`webSearch.providers.${value}`) }));
  const needsUrl = choice === 'exa-compatible';
  const canTest = choice !== 'none' && (!ownProvider || Boolean(key)) && (!needsUrl || Boolean(url)) && !test.busy && !readOnly;

  return (
    <SettingsGroup title={t('webSearch.title')}>
      <Section title={t('webSearch.providerTitle')} subtitle={t('webSearch.subtitle', { agent: agentLabel })}>
        <div className="flex min-w-[240px] flex-col gap-3">
          <Field label={t('webSearch.provider')}>
            <Select
              value={choice}
              onValueChange={pick}
              options={options}
              disabled={readOnly}
              ariaLabel={t('webSearch.provider')}
            />
            <span className="mt-1 block text-sm text-ink-3" data-testid="web-search-explainer">{t('webSearch.explainer')}</span>
          </Field>
          {needsUrl && (
            <Field label={t('webSearch.url')}>
              <Input
                type="url"
                value={settings.webSearchBaseUrl ?? ''}
                onChange={(v) => edit('webSearchBaseUrl', v)}
                placeholder="https://search.example.com"
                disabled={readOnly}
                aria-label={t('webSearch.url')}
                aria-invalid={urlError && urlError.url === url ? true : undefined}
              />
              {urlError && urlError.url === url && (
                <span role="alert" data-testid="web-search-url-error" className="mt-1 block text-sm text-danger">{urlError.message}</span>
              )}
            </Field>
          )}
          {ownProvider && (
            <Field label={t('webSearch.key')}>
              {/* A saved key reads as '***': the field shows it as saved, and typing replaces it. */}
              <Input
                type="password"
                autoComplete="off"
                value={key === '***' ? '' : key}
                onChange={(v) => edit('webSearchApiKey', v)}
                placeholder={key === '***' ? t('webSearch.keySaved') : ''}
                disabled={readOnly}
                aria-label={t('webSearch.key')}
              />
            </Field>
          )}
          {choice !== 'none' && (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" disabled={!canTest} onClick={() => void runTest()}>
                {test.busy ? t('webSearch.testing') : t('webSearch.test')}
              </Button>
              {test.note && (
                <span role="status" data-testid="web-search-test-result" className={`text-sm ${test.ok === false ? 'text-danger' : 'text-ink-3'}`}>{test.note}</span>
              )}
            </div>
          )}
        </div>
      </Section>
    </SettingsGroup>
  );
}
