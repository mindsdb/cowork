// What a cloud section says instead of its list when the cloud can't show
// one (ENG-4938). Only the cloud section: local work on the same page keeps
// working, and the cloud refusing the session is never the app-wide
// "session expired".
//   signedOut   → a sign-in prompt
//   unreachable → "Can't reach MindsHub cloud right now", with Try again
//   unavailable / unknown / ready → nothing (no cloud here, or nothing to say)
import { Alert, Button } from '../ui';
import { CLOUD_STATE } from '../../lib/cloudErrors';
import { refreshCloud, signInToCloud } from '../../lib/cloudAvailability';
import { useTranslation } from '../../../lib/i18n';

export default function CloudSectionNotice({ state, className, onRetry }) {
  const { t } = useTranslation('app');
  if (state === CLOUD_STATE.SIGNED_OUT) {
    return (
      <Alert
        variant="info"
        className={className}
        title={t('cloud.signInTitle')}
        actions={<Button size="sm" onClick={() => { void signInToCloud(); }}>{t('cloud.signIn')}</Button>}
      >
        {t('cloud.signInBody')}
      </Alert>
    );
  }
  if (state === CLOUD_STATE.UNREACHABLE) {
    return (
      <Alert
        variant="warning"
        className={className}
        title={t('cloud.unreachableTitle')}
        actions={(
          <Button size="sm" onClick={() => { void refreshCloud().then(() => onRetry?.()); }}>
            {t('cloud.retry')}
          </Button>
        )}
      >
        {t('cloud.unreachableBody')}
      </Alert>
    );
  }
  return null;
}
