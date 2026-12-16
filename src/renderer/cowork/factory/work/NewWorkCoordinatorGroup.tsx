import { useId, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import { Section, SettingsGroup } from '../../views/settings/settingsLayout';
import { saveNewWorkCoordinator, useNewWorkCoordinator } from './newWorkCoordinator';

/*
 * Settings › Factory › Work › New work. "Use a coordinator for new work"
 * saves on each flip and shows what the sidecar stored. A sidecar that
 * predates the route shows no row.
 */
export function NewWorkCoordinatorGroup() {
  const { t } = useTranslation('settings');
  const { state, retry } = useNewWorkCoordinator();
  if (state.status === 'failed') {
    return <p role="alert" className="font-body text-sm text-ink-3 m-0 mb-3.5">
      {t('factoryWork.newWork.coordinator.readFailed')}{' '}
      <Button type="button" variant="subtle" size="xs" onClick={retry}>{t('factoryWork.newWork.coordinator.retry')}</Button>
    </p>;
  }
  if (state.status !== 'ready') return null;
  return <NewWorkCoordinatorRow stored={state.useCoordinator} />;
}

function NewWorkCoordinatorRow({ stored }: { stored: boolean }) {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const descriptionId = useId();
  const [checked, setChecked] = useState(stored);
  const [saveFailed, setSaveFailed] = useState(false);
  /* The last flip wins: an answer to an earlier flip changes nothing. */
  const flips = useRef(0);

  async function flip(next: boolean) {
    const flipNumber = ++flips.current;
    const before = checked;
    setChecked(next);
    setSaveFailed(false);
    const answer = await saveNewWorkCoordinator(next);
    if (flipNumber !== flips.current) return;
    if (answer === null) {
      setChecked(before);
      setSaveFailed(true);
    } else {
      setChecked(answer);
    }
  }

  return <section aria-labelledby={titleId}>
    <SettingsGroup title={<span id={titleId}>{t('factoryWork.newWork.title')}</span>}>
      <Section title={t('factoryWork.newWork.coordinator.label')}
        subtitle={<span id={descriptionId}>{t('factoryWork.newWork.coordinator.description')}</span>}
        notice={saveFailed ? <span role="alert" className="text-danger">{t('factoryWork.newWork.coordinator.saveFailed')}</span> : undefined}>
        <Switch checked={checked} onCheckedChange={next => { void flip(next); }}
          aria-label={t('factoryWork.newWork.coordinator.label')} aria-describedby={descriptionId} />
      </Section>
    </SettingsGroup>
  </section>;
}
