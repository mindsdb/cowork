/*
 * What a standard's row, or its dialog, says after a save or import Cowork
 * didn't take, or when the file on disk isn't what agents load.
 */
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import { StandardsRequestRefused, standardsFolderUnusable, type StandardSaveResult } from './standardsApi';

/* too_large: the text is over the sidecar's bound, with the text's bytes and
   the bound. pending: an earlier change to the standard is still being
   published. folder_unusable: Cowork's standards folder is a link or not a
   folder. not_utf8: the file picked isn't UTF-8 text. empty_file: the file
   picked holds no text agents would load, so nothing changed. failed: any
   other refusal or a lost request. over_cap: the file in Cowork's standards
   folder is over the bound, so agents load the newest version within it.
   unreadable: that file is a link or not a regular file, so agents load the
   last version saved in Cowork. */
export type StandardNotice =
  | { readonly kind: 'too_large'; readonly bytes: number; readonly limit: number }
  | { readonly kind: 'pending' | 'folder_unusable' | 'not_utf8' | 'empty_file' | 'failed' | 'over_cap' | 'unreadable' };

const MESSAGES: Readonly<Record<Exclude<StandardNotice['kind'], 'too_large'>, string>> = {
  pending: 'standards.pending',
  folder_unusable: 'standards.folderUnusable',
  not_utf8: 'standards.notUtf8',
  empty_file: 'standards.emptyFile',
  failed: 'standards.failed',
  over_cap: 'standards.overCap',
  unreadable: 'standards.unreadable',
};

/* What the files on disk hold, or an import that changed nothing, rather
   than a failure: a warning read as status. */
const STATUS_KINDS: ReadonlySet<StandardNotice['kind']> = new Set(['over_cap', 'unreadable', 'empty_file']);

/* The notice for a save's outcome, or null when it saved. */
export function saveNotice(result: StandardSaveResult): StandardNotice | null {
  return result.kind === 'too_large' ? { kind: 'too_large', bytes: result.bytes, limit: result.limit } : null;
}

/* The notice for a save or clear that threw. */
export function refusalNotice(error: unknown): StandardNotice {
  if (standardsFolderUnusable(error)) return { kind: 'folder_unusable' };
  return error instanceof StandardsRequestRefused && error.detail === 'memory_publication_pending'
    ? { kind: 'pending' }
    : { kind: 'failed' };
}

export function StandardNoticeText({ notice, className }: { notice: StandardNotice; className?: string }) {
  const { t } = useTranslation('factory');
  const text = notice.kind === 'too_large'
    ? t('standards.tooLarge', { bytes: notice.bytes, limit: notice.limit })
    : t(MESSAGES[notice.kind]);
  const status = STATUS_KINDS.has(notice.kind);
  return (
    <Alert variant={status ? 'warning' : 'danger'} className={className} role={status ? 'status' : 'alert'}>
      {text}
    </Alert>
  );
}
