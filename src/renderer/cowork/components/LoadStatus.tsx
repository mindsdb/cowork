/*
 * `<LoadStatus>`: in place of a sharing surface until a read it needs has
 * answered, a spinner while it runs, or the failed read with its Retry. The
 * artifact Share dialog shows it for the sharing settings and the current
 * access; the Skills page for the sharing settings. `<RetryAlert>` is the
 * same notice for an answer that came back incomplete (MindsHub couldn't be
 * asked), shown beside the surface rather than in place of it.
 *
 *   <LoadStatus status={status} what="sharing settings" onRetry={retry} />
 */

import { Alert, Spinner } from './ui';
import { LOAD_STATUS, type LoadStatus as LoadStatusValue } from '../lib/sharingContract';
import { useTranslation } from '../../lib/i18n';

/** A notice with a Retry link at its end. `variant` is the Alert's. */
type RetryAlertProps = {
  message: React.ReactNode;
  onRetry?: () => void;
  variant?: React.ComponentProps<typeof Alert>['variant'];
  className?: string;
};

export function RetryAlert({ message, onRetry, variant = 'danger', className }: RetryAlertProps) {
  const { t } = useTranslation('shell');
  return (
    <Alert variant={variant} className={className}>
      <span className="flex items-center justify-between gap-3">
        <span>{message}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 bg-transparent border-0 cursor-pointer p-0 font-body text-sm font-medium text-accent"
          >{t('loadStatus.retry')}</button>
        )}
      </span>
    </Alert>
  );
}

type LoadStatusProps = { status: LoadStatusValue; what: string; onRetry?: () => void };

export function LoadStatus({ status, what, onRetry }: LoadStatusProps) {
  const { t } = useTranslation('shell');
  if (status === LOAD_STATUS.ERROR) {
    return <RetryAlert message={t('loadStatus.failed', { what })} onRetry={onRetry} />;
  }
  return (
    <div role="status" className="flex items-center gap-2 py-2 font-body text-sm text-ink-3">
      <Spinner style={{ color: 'currentColor' }} />
      {t('loadStatus.loading', { what })}
    </div>
  );
}
