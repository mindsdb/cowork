import { LIBRARY_LINEAR_PATH } from '../../../../shared/factory-contract';
import type { LinearTarget, PageSyncState, UploadPreview } from '../../../../shared/library-linear';
import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { refusalDetail } from './pages';

/* How long the reason for a failed action on a sync stays at least, so the read that follows the action doesn't take
   it away. */
export const ACTION_FAILURE_MS = 10_000;

export function usePageLinearSupported(enabled: boolean) {
  const { result } = useFactoryVersion({ enabled });
  return servesFactoryApiMarker(result, 'library-linear-upload');
}

/** A request the sidecar refused, by its code and the Library path of the image at fault. */
export class UploadRefusal extends Error {
  constructor(readonly code: string, readonly image: string | null = null) { super(code); }
}

/* A 409 answers its code alone, or an image's code with the image's path. */
export function refusalFrom(detail: unknown, status: number): UploadRefusal {
  if (typeof detail === 'string') return new UploadRefusal(detail);
  if (typeof detail !== 'object' || detail === null || !('error' in detail) || typeof detail.error !== 'string') {
    return new UploadRefusal(String(status));
  }
  return new UploadRefusal(detail.error, 'image' in detail && typeof detail.image === 'string' ? detail.image : null);
}

/* A retry and a conflict's answer send the page and its images before they answer. */
const TRANSFER_TIMEOUT_MS = 10 * 60_000;

async function request<T>(id: string, suffix: string, signal?: AbortSignal, write?: object, wait = write ? 60_000 : 15_000): Promise<T> {
  const url = factoryRouteUrl(LIBRARY_LINEAR_PATH.replace('{page_id}', encodeURIComponent(id)) + suffix);
  const timeout = AbortSignal.timeout(wait);
  const response = await authFetch(url.toString(), {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(write && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(write) }),
  });
  if (!response.ok) throw refusalFrom(await refusalDetail(response), response.status);
  return response.json();
}

export const pageLinearApi = {
  status: (id: string, signal: AbortSignal) => request<PageSyncState>(id, '', signal),
  targets: (id: string, q: string, signal: AbortSignal) =>
    request<{ targets: LinearTarget[] }>(id, '/targets?' + new URLSearchParams({ q }), signal),
  preview: (id: string, { kind, ref }: LinearTarget, signal: AbortSignal) =>
    request<UploadPreview>(id, '/preview', signal, { kind, ref }),
  confirm: (preview: UploadPreview) => request<PageSyncState>(preview.page_id, '/confirm', undefined, { preview }),
  retry: (id: string) => request<PageSyncState>(id, '/retry', undefined, {}, TRANSFER_TIMEOUT_MS),
  stop: (id: string) => request<PageSyncState>(id, '/stop', undefined, {}),
  resolve: (state: PageSyncState, action: 'apply' | 'discard') =>
    request<PageSyncState>(state.page_id, '/resolve', undefined, {
      action, destination: state.destination, conflict_version: state.conflict_version, common_version: state.common_version,
    }, TRANSFER_TIMEOUT_MS),
};

/** What the window says about a failure: a factoryLibrary string, and the image it names. */
export interface UploadProblem {
  key: string;
  image: string | null;
}

const READ_ERROR = 'linearUpload.readError';
/* Every other code, and a request that got no answer, reads READ_ERROR. */
const DIALOG_STRINGS: Partial<Record<string, string>> = {
  findings_document: 'linearUpload.findings',
  missing_connection: 'linearUpload.connection',
  linear_connection_missing: 'linearUpload.connection',
  linear_connection_unusable: 'linearUpload.connection',
  connection_ambiguous: 'linearUpload.connectionAmbiguous',
  team_missing: 'linearUpload.teamMissing',
  team_unknown: 'linearUpload.teamUnknown',
  image_unavailable: 'linearUpload.imageMissing',
  unsupported_image: 'linearUpload.imageUnsupported',
  image_upload_failed: 'linearUpload.imageFailed',
  document_unavailable: 'linearUpload.documentGone',
  page_file_missing: 'linearUpload.fileMissing',
  page_file_not_text: 'linearUpload.fileUnreadable',
  page_file_unreadable: 'linearUpload.fileUnreadable',
  page_file_link: 'linearUpload.fileUnreadable',
  page_file_read_only: 'linearUpload.fileUnreadable',
  page_file_too_large: 'linearUpload.pageTooLarge',
  too_large: 'linearUpload.pageTooLarge',
  empty_document: 'linearUpload.emptyPage',
  disk_full: 'linearUpload.diskFull',
  already_linked: 'linearUpload.alreadyLinked',
  preview_changed: 'linearUpload.changed',
  destination_changed: 'linearUpload.changed',
  out_of_scope: 'linearUpload.outOfScope',
};
/* The open page shows no preview, so a change there names the document or the account instead. */
const READER_STRINGS: typeof DIALOG_STRINGS = {
  ...DIALOG_STRINGS,
  already_linked: 'findingsSync.stale',
  preview_changed: 'findingsSync.stale',
  conflict_changed: 'findingsSync.stale',
  destination_changed: 'linearUpload.destinationChanged',
  out_of_scope: 'linearUpload.destinationChanged',
  team_unknown: 'linearUpload.destinationChanged',
};

export function uploadProblem(error: unknown, place: 'dialog' | 'reader'): UploadProblem {
  if (!(error instanceof UploadRefusal)) return { key: READ_ERROR, image: null };
  const strings = place === 'dialog' ? DIALOG_STRINGS : READER_STRINGS;
  return { key: strings[error.code] ?? READ_ERROR, image: error.image };
}

/** The values of a problem's string, which has one wording for a known image and one without its name. */
export function problemValues({ image }: UploadProblem) {
  return { named: image ? 'yes' : 'no', image: image ?? '' };
}
