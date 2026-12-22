import { LIBRARY_LINEAR_PATH } from '../../../../shared/factory-contract';
import type { LinearTarget, PageSyncState, UploadPreview } from '../../../../shared/library-linear';
import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { refusalDetail } from './pages';

export function usePageLinearSupported(enabled: boolean) {
  const { result } = useFactoryVersion({ enabled });
  return servesFactoryApiMarker(result, 'library-linear-upload');
}

export class UploadRefusal extends Error {}

async function request<T>(id: string, suffix: string, signal?: AbortSignal, write?: object): Promise<T> {
  const url = factoryRouteUrl(LIBRARY_LINEAR_PATH.replace('{page_id}', encodeURIComponent(id)) + suffix);
  const timeout = AbortSignal.timeout(write ? 60_000 : 15_000);
  const response = await authFetch(url.toString(), {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(write && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(write) }),
  });
  if (!response.ok) {
    const detail = await refusalDetail(response);
    throw new UploadRefusal(typeof detail === 'string' ? detail : String(response.status));
  }
  return response.json();
}

export const pageLinearApi = {
  status: (id: string, signal: AbortSignal) => request<PageSyncState>(id, '', signal),
  targets: (id: string, q: string, signal: AbortSignal) =>
    request<{ targets: LinearTarget[] }>(id, '/targets?' + new URLSearchParams({ q }), signal),
  preview: (id: string, { kind, ref }: LinearTarget, signal: AbortSignal) =>
    request<UploadPreview>(id, '/preview', signal, { kind, ref }),
  confirm: (preview: UploadPreview) => request<PageSyncState>(preview.page_id, '/confirm', undefined, { preview }),
  retry: (id: string) => request<PageSyncState>(id, '/retry', undefined, {}),
  resolve: (state: PageSyncState, action: 'apply' | 'discard') =>
    request<PageSyncState>(state.page_id, '/resolve', undefined, {
      action, destination: state.destination, conflict_version: state.conflict_version, common_version: state.common_version,
    }),
};

export function uploadErrorKey(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  if (code === 'findings_document') return 'linearUpload.findings';
  if (code.startsWith('linear_connection') || code === 'missing_connection') return 'linearUpload.connection';
  if (code.includes('image')) return 'linearUpload.imageFailed';
  if (code.includes('changed') || code.includes('stale')) return 'linearUpload.changed';
  return 'linearUpload.readError';
}
