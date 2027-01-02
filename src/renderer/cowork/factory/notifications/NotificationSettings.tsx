import { useEffect, useId, useRef, useState } from 'react';
import type {
  FactoryNotificationBridge, FactoryNotificationPreferences, FactoryNotificationPreferenceState,
} from '../../../../shared/factory-notification-bridge';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import './NotificationSettings.css';

type Key = keyof FactoryNotificationPreferences;
type Bridge = Pick<FactoryNotificationBridge, 'readPreferences' | 'setPreference'>;
const kinds = ['asks', 'failures', 'notes', 'parts'] as const;

interface Props {
  bridge?: Bridge | null;
  accountKey?: string | null;
}

export function NotificationSettings({ bridge = host.factoryNotifications, accountKey }: Props) {
  return <PreferencePanel key={accountKey} bridge={bridge} />;
}

function PreferencePanel({ bridge }: { bridge: Bridge | null }) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const mac = host.isMac();
  const [state, setState] = useState<FactoryNotificationPreferenceState | null>(null);
  const [error, setError] = useState<'loadFailed' | 'saveFailed' | null>(null);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState<Key | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  /* Another bridge reads afresh. The reset follows the bridge during render,
     React's pattern for state that follows a prop. */
  const [readFrom, setReadFrom] = useState(bridge);
  if (readFrom !== bridge) {
    setReadFrom(bridge);
    setState(null);
    setSaving(null);
    setError(null);
  }
  const shownError = bridge ? error : 'loadFailed';

  useEffect(() => {
    /* The cleanup moves the shared counter on, so a read or save still in
       flight drops its answer. */
    const counter = generation;
    const request = ++counter.current;
    inFlight.current = false;
    if (bridge) {
      void bridge.readPreferences().then(next => {
        if (counter.current === request) setState(next);
      }, () => {
        if (counter.current === request) setError('loadFailed');
      });
    }
    return () => { counter.current++; };
  }, [bridge, retry]);

  function reload() {
    setState(null);
    setSaving(null);
    setError(null);
    setRetry(attempt => attempt + 1);
  }

  async function change(key: Key, enabled: boolean) {
    if (!state || !bridge || inFlight.current) return;
    const request = generation.current;
    inFlight.current = true;
    setError(null);
    setSaving(key);
    try {
      const next = await bridge.setPreference(state.scope, key, enabled);
      if (generation.current === request && next.scope === state.scope) setState(next);
    } catch {
      if (generation.current === request) setError('saveFailed');
    } finally {
      if (generation.current === request) {
        inFlight.current = false;
        setSaving(null);
      }
    }
  }

  function row(key: Key) {
    if (!state) return null;
    const label = t('notifications.settings.' + key);
    const helpId = titleId + '-' + key + '-help';
    return (
      <div key={key} className="flex items-center justify-between gap-5 border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
        <div>
          <div className="text-[13.5px] font-semibold text-ink">{label}</div>
          <p id={helpId} className="m-0 mt-0.5 text-sm text-ink-3">{t('notifications.settings.' + key + 'Help')}</p>
        </div>
        <Switch className="factory-notification-switch" checked={state.values[key]} aria-label={label} aria-describedby={helpId} disabled={saving !== null && saving !== key}
          onCheckedChange={enabled => { void change(key, enabled); }} />
      </div>
    );
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3.5">
      <div>
        <h2 id={titleId} className="font-body text-[22px] font-semibold text-ink m-0">{t('notifications.settings.title')}</h2>
        <p className="m-0 mt-1 text-[13px] text-ink-3">{t(mac ? 'notifications.settings.introMac' : 'notifications.settings.intro')}</p>
      </div>
      {shownError && <div role="alert" className="flex items-center gap-3 text-sm">
        {t('notifications.settings.' + shownError)}
        {shownError === 'loadFailed' && <Button onClick={reload}>{t('health.states.retry')}</Button>}
      </div>}
      {!state && !shownError && <p role="status" className="m-0 text-sm text-ink-3">{t('health.states.loading')}</p>}
      {state && <div aria-busy={saving !== null} className="flex flex-col gap-3.5">
        <div role="group" aria-labelledby={titleId + '-kinds'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
          <h3 id={titleId + '-kinds'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('notifications.settings.notifyWhen')}</h3>
          {kinds.map(row)}
        </div>
        {/* Only a Mac has a Dock icon to put the dot on. */}
        {mac && <div role="group" aria-labelledby={titleId + '-dock'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
          <h3 id={titleId + '-dock'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('notifications.settings.dock')}</h3>
          {row('badge')}
        </div>}
      </div>}
    </section>
  );
}
