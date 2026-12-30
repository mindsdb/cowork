import { useState } from 'react';
import { Section, SettingsGroup } from './settingsLayout';
import Button from '../../components/ui/Button';
import { Field, Input, Select } from '../../components/ui';
import { testWebSearch } from '../../api';
import { useTranslation } from '../../../lib/i18n';
import { llmViaMindsHub } from '../../lib/voice/voicePrefs';

/* Settings > Agent > Web search (ENG-6076), beside the decision model.

   For someone not on MindsHub (their own API keys, or a local model), the
   agent searches the web only through a search provider they add here:
   Exa, an Exa-compatible endpoint at their own URL, or Brave. The settings
   are cowork-server's (`web_search_provider`: none | exa | brave,
   `web_search_base_url` for an Exa-compatible endpoint, `web_search_api_key`
   stored as a secret and read back as '***' when set) and save with the form,
   like the decision model's. Test sends one search through the provider in
   the fields, or the stored one where they are unchanged.

   On MindsHub, web search is included: the group says so, folded, and the
   fields stay available underneath. Without MindsHub and without a provider,
   a line in this group says the agent can't search the web until one is
   added; nothing anywhere else in the app changes.

   A server that predates the settings lists no `web_search_provider` (every
   server that has it lists it, 'none' by default) and would refuse to save
   it, so the group shows nothing there; nor does a server that marks them
   unavailable (`available: false`: a hosted deployment whose turns run on
   pods, where they can't take effect). See webSearchSettingsShown.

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
const CHOICES = ['none', 'exa', 'exa-compatible', 'brave'];

/** What the picker shows for the saved settings. */
export function webSearchChoice(settings) {
  const provider = String(settings?.webSearchProvider || '').trim().toLowerCase();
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
  const provider = choice === 'none' ? 'none' : choice === 'brave' ? 'brave' : 'exa';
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
    setSetting('webSearchProvider', next === 'none' ? 'none' : next === 'brave' ? 'brave' : 'exa');
    // Only an Exa-compatible endpoint has a URL of its own.
    if (next !== 'exa-compatible') setSetting('webSearchBaseUrl', '');
  };

  const runTest = async () => {
    setTest({ busy: true, ok: null, note: '' });
    let answer;
    try {
      answer = await testWebSearch({ provider, baseUrl: choice === 'exa-compatible' ? url : '', apiKey: key });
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

  const options = CHOICES.map((value) => ({ value, label: t(`webSearch.providers.${value}`) }));
  const needsUrl = choice === 'exa-compatible';
  const canTest = choice !== 'none' && Boolean(key) && (!needsUrl || Boolean(url)) && !test.busy && !readOnly;

  return (
    <SettingsGroup title={t('webSearch.title')} collapsible defaultCollapsed={viaMindsHub && choice === 'none'}>
      {viaMindsHub && <p className="m-0 pb-2 text-sm text-ink-3" data-testid="web-search-included">{t('webSearch.includedWithMindsHub')}</p>}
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
          {choice !== 'none' && (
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
          {choice === 'none' && !viaMindsHub && (
            <p className="m-0 text-sm text-ink-3" data-testid="web-search-none">{t('webSearch.noneHint', { agent: agentLabel })}</p>
          )}
        </div>
      </Section>
    </SettingsGroup>
  );
}
