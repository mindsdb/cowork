/*
 * What a standard's row, or its dialog, says after a save the sidecar
 * didn't take, or when the file on disk is over the bound.
 */
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import { StandardsRequestRefused, type StandardSaveResult } from './standardsApi';

/* too_large: the sidecar refused text over its bound, with the text's bytes
   and the bound. pending: an earlier change to the standard is still being
   published. failed: any other refusal or a lost request. over_cap: the file
   in Cowork's home is over the bound, so agents load the newest version
   within it. */
export type StandardNotice =
  | { readonly kind: 'too_large'; readonly bytes: number; readonly limit: number }
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'over_cap' };

/* The notice for a save's outcome, or null when it saved. */
export function saveNotice(result: StandardSaveResult): StandardNotice | null {
  return result.kind === 'too_large' ? { kind: 'too_large', bytes: result.bytes, limit: result.limit } : null;
}

/* The notice for a save or clear that threw. */
export function refusalNotice(error: unknown): StandardNotice {
  return error instanceof StandardsRequestRefused && error.detail === 'memory_publication_pending'
    ? { kind: 'pending' }
    : { kind: 'failed' };
}

export function StandardNoticeText({ notice, className }: { notice: StandardNotice; className?: string }) {
  const { t } = useTranslation('factory');
  const text = notice.kind === 'too_large'
    ? t('standards.tooLarge', { bytes: notice.bytes, limit: notice.limit })
    : t(notice.kind === 'pending' ? 'standards.pending' : notice.kind === 'over_cap' ? 'standards.overCap' : 'standards.failed');
  return (
    <Alert variant={notice.kind === 'over_cap' ? 'warning' : 'danger'} className={className}
      role={notice.kind === 'over_cap' ? 'status' : 'alert'}>
      {text}
    </Alert>
  );
}
