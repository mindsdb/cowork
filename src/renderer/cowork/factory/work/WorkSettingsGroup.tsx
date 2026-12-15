import { useId, useState } from 'react';
import { isOneOf, WORK_ITEM_MODES, type FactoryWorkSettings } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { Section, SettingsGroup } from '../../views/settings/settingsLayout';
import { readWorkSettings, saveWorkSettings, useWorkSettings } from './workSettings';

/* The setting whose save failed, whose row says so. */
type SettingName = keyof FactoryWorkSettings;

/*
 * Settings › Factory › Work › How work runs, a plain card: "Suggest each
 * agent's picks" and "Mode for new work items". Each change saves both
 * settings at once and shows what the sidecar stored. One save runs at a
 * time, with both controls off until it answers, since each save carries
 * both settings. A sidecar that predates the route shows no rows.
 */
export function WorkSettingsGroup() {
  const { t } = useTranslation('settings');
  const { state, retry } = useWorkSettings();
  if (state.status === 'failed') {
    return <p role="alert" className="font-body text-sm text-ink-3 m-0 mb-3.5">
      {t('factoryWork.howWorkRuns.readFailed')}{' '}
      <Button type="button" variant="subtle" size="xs" onClick={retry}>{t('factoryWork.howWorkRuns.retry')}</Button>
    </p>;
  }
  if (state.status !== 'ready') return null;
  return <WorkSettingsRows stored={state.settings} />;
}

/* The settings the sidecar holds now, or null when the read fails. */
async function storedNow(): Promise<FactoryWorkSettings | null> {
  try {
    const read = await readWorkSettings();
    return read.kind === 'settings' ? read.settings : null;
  } catch {
    return null;
  }
}

function WorkSettingsRows({ stored }: { stored: FactoryWorkSettings }) {
  const { t } = useTranslation('settings');
  const { t: inbox } = useTranslation('factoryInbox');
  const titleId = useId();
  const suggestId = useId();
  const [shown, setShown] = useState(stored);
  const [failed, setFailed] = useState<SettingName | null>(null);
  /* A save runs, and both controls are off until it answers. */
  const [saving, setSaving] = useState(false);

  async function change(name: SettingName, next: FactoryWorkSettings) {
    setSaving(true);
    const before = shown;
    setShown(next);
    setFailed(null);
    const answer = await saveWorkSettings(next);
    if (answer === null) {
      /* The save may have stored its settings, or another window's may have
         changed, so the rows show what the sidecar holds now, or what it
         last answered when that read fails too. */
      setShown(await storedNow() ?? before);
      setFailed(name);
    } else {
      setShown(answer);
    }
    setSaving(false);
  }

  const saveFailed = (name: SettingName) => failed === name
    ? <span role="alert" className="text-danger">{t('factoryWork.howWorkRuns.saveFailed')}</span> : undefined;
  return <section aria-labelledby={titleId}>
    <SettingsGroup plain title={<span id={titleId}>{t('factoryWork.howWorkRuns.title')}</span>}>
      <Section plain title={t('factoryWork.howWorkRuns.suggestPicks.label')}
        subtitle={<span id={suggestId}>{t('factoryWork.howWorkRuns.suggestPicks.description')}</span>}
        notice={saveFailed('suggest_picks')}>
        <Switch size="sm" checked={shown.suggest_picks} disabled={saving} onCheckedChange={next => { void change('suggest_picks', { ...shown, suggest_picks: next }); }}
          aria-label={t('factoryWork.howWorkRuns.suggestPicks.label')} aria-describedby={suggestId} />
      </Section>
      <Section plain title={t('factoryWork.howWorkRuns.mode.label')}
        subtitle={t('factoryWork.howWorkRuns.mode.description')}
        notice={saveFailed('new_work_item_mode')}>
        <ToggleGroup value={shown.new_work_item_mode} disabled={saving} aria-label={t('factoryWork.howWorkRuns.mode.label')}
          onValueChange={value => {
            if (isOneOf(WORK_ITEM_MODES, value)) void change('new_work_item_mode', { ...shown, new_work_item_mode: value });
          }}
          options={WORK_ITEM_MODES.map(mode => ({ value: mode, label: inbox('modes.' + mode) }))} />
      </Section>
    </SettingsGroup>
  </section>;
}
