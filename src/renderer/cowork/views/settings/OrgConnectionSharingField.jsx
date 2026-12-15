/**
 * Settings → Branding, for org admins: whether members may share their own
 * database connections. It saves at once, like a personal switch, because it
 * changes who can use connections now rather than how the app looks. Turning
 * it off stops every connection members shared, so the switch says how many
 * first. Nothing shows when the server answers no switch: the caller may not
 * change it, or connection sharing is off for this deployment.
 */
import { useEffect, useState } from 'react';
import { Alert } from '../../components/ui';
import { Switch } from '../../components/ui/Switch';
import { ConfirmModal } from '../../components/ConfirmModal';
import { Section, SettingsGroup } from './settingsLayout';
import { fetchOrgConnectionSharing, setOrgConnectionSharing } from '../../api';
import { useTranslation } from '../../../lib/i18n';

export default function OrgConnectionSharingField() {
  const { t } = useTranslation('settings');
  const [state, setState] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    fetchOrgConnectionSharing().then((next) => { if (live) setState(next); });
    return () => { live = false; };
  }, []);

  if (!state) return null;

  const save = async (enabled) => {
    setBusy(true);
    setError('');
    try {
      await setOrgConnectionSharing(enabled);
      // Turning it off stops what members shared; on, it starts again.
      setState({ ...state, membersCanShare: enabled });
      setConfirming(false);
    } catch (e) {
      setError(e?.message || t('connectionSharing.failed'));
    } finally {
      setBusy(false);
    }
  };

  const onCheckedChange = (enabled) => {
    if (!enabled && state.memberSharedConnections > 0) {
      setError('');
      setConfirming(true);
      return;
    }
    void save(enabled);
  };

  return (
    <SettingsGroup title={t('connectionSharing.groupTitle')}>
    <Section title={t('connectionSharing.title')} subtitle={t('connectionSharing.subtitle')}>
      <div className="flex flex-col gap-2">
        <Switch
          checked={state.membersCanShare}
          onCheckedChange={onCheckedChange}
          disabled={busy}
          aria-label={t('connectionSharing.title')}
        />
        {error && !confirming && <Alert variant="danger">{error}</Alert>}
      </div>
      <ConfirmModal
        open={confirming}
        title={t('connectionSharing.confirmTitle')}
        message={t('connectionSharing.confirmMessage', { count: state.memberSharedConnections })}
        confirmLabel={t('connectionSharing.confirmLabel')}
        destructive
        busy={busy}
        error={error}
        onConfirm={() => save(false)}
        onClose={() => { setConfirming(false); setError(''); }}
      />
    </Section>
    </SettingsGroup>
  );
}
