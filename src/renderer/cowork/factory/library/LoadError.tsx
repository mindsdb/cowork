import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';

/* A Library read that failed, with Retry when the read can run again. */
export function LoadError({ retry, message, retryLabel, actionText }: { retry?: () => void; message?: string; retryLabel?: string; actionText?: string }) {
  const { t } = useTranslation('factoryLibrary');
  return <Alert role="alert" variant="danger"
    actions={retry && <Button size="sm" variant="subtle" aria-label={retryLabel} onClick={retry}>{actionText ?? t('retry')}</Button>}>
    {message ?? t('loadError')}
  </Alert>;
}
