import { useId, useRef, useState } from 'react';
import { isOneOf, WORK_ITEM_MODES, type FactoryWorkSettings } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { Section, SettingsGroup } from '../../views/settings/settingsLayout';
import { saveWorkSettings, useWorkSettings } from './workSettings';

/* The setting whose save failed, whose row says so. */
type SettingName = keyof FactoryWorkSettings;

/*
 * Settings › Factory › Work › How work runs: "Suggest each agent's picks"
 * and "Mode for new work items". Each change saves both settings at once and
 * shows what the sidecar stored. A sidecar that predates the route shows no
 * rows.
 */
export function WorkSettingsGroup() {
  const { t } = useTranslation('settings');
  const { state, retry } = useWorkSettings();
  if (state.status === 'failed') {
    return <p role="alert" className="font-body text-sm text-ink-3 m-0">
      {t('factoryWork.howWorkRuns.readFailed')}{' '}
      <Button type="button" variant="subtle" size="xs" onClick={retry}>{t('factoryWork.howWorkRuns.retry')}</Button>
    </p>;
  }
  if (state.status !== 'ready') return null;
  return <WorkSettingsRows stored={state.settings} />;
}

function WorkSettingsRows({ stored }: { stored: FactoryWorkSettings }) {
  const { t } = useTranslation('settings');
  const { t: inbox } = useTranslation('factoryInbox');
  const titleId = useId();
  const suggestId = useId();
  const [shown, setShown] = useState(stored);
  const [failed, setFailed] = useState<SettingName | null>(null);
  /* The last change wins: an answer to an earlier change changes nothing. */
  const changes = useRef(0);

  async function change(name: SettingName, next: FactoryWorkSettings) {
    const changeNumber = ++changes.current;
    const before = shown;
    setShown(next);
    setFailed(null);
    const answer = await saveWorkSettings(next);
    if (changeNumber !== changes.current) return;
    if (answer === null) {
      setShown(before);
      setFailed(name);
    } else {
      setShown(answer);
    }
  }

  const saveFailed = (name: SettingName) => failed === name
    ? <span role="alert" className="text-danger">{t('factoryWork.howWorkRuns.saveFailed')}</span> : undefined;
  return <section aria-labelledby={titleId}>
    <SettingsGroup title={<span id={titleId}>{t('factoryWork.howWorkRuns.title')}</span>}>
      <Section title={t('factoryWork.howWorkRuns.suggestPicks.label')}
        subtitle={<span id={suggestId}>{t('factoryWork.howWorkRuns.suggestPicks.description')}</span>}
        notice={saveFailed('suggest_picks')}>
        <Switch checked={shown.suggest_picks} onCheckedChange={next => { void change('suggest_picks', { ...shown, suggest_picks: next }); }}
          aria-label={t('factoryWork.howWorkRuns.suggestPicks.label')} aria-describedby={suggestId} />
      </Section>
      <Section title={t('factoryWork.howWorkRuns.mode.label')}
        subtitle={t('factoryWork.howWorkRuns.mode.description')}
        notice={saveFailed('new_work_item_mode')}>
        <ToggleGroup value={shown.new_work_item_mode} aria-label={t('factoryWork.howWorkRuns.mode.label')}
          onValueChange={value => {
            if (isOneOf(WORK_ITEM_MODES, value)) void change('new_work_item_mode', { ...shown, new_work_item_mode: value });
          }}
          options={WORK_ITEM_MODES.map(mode => ({ value: mode, label: inbox('modes.' + mode) }))} />
      </Section>
    </SettingsGroup>
  </section>;
}
