import { authFetch, BASE } from '../../api';
import { readRefusalBody } from '../../lib/httpRefusal';
import { record, text } from '../health/parseHelpers';

export interface FolderSetting {
  folder: string | null;
  default_folder: string | null;
}

function route(projectId?: string) {
  const project = projectId === undefined ? '' : '/projects/' + encodeURIComponent(projectId);
  return BASE + '/factory' + project + '/worktrees-folder';
}

async function setting(response: Response): Promise<FolderSetting> {
  const data = record(await response.json());
  return {
    folder: data.folder === null ? null : text(data.folder),
    default_folder: data.default_folder === null ? null : text(data.default_folder),
  };
}

export async function readWorktreesFolder(projectId: string | undefined, signal: AbortSignal) {
  const response = await authFetch(route(projectId), { signal });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(String(response.status));
  return setting(response);
}

export const folderChanges = new EventTarget();

export async function writeWorktreesFolder(projectId: string | undefined, folder: string | null, signal: AbortSignal) {
  const response = await authFetch(route(projectId), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder }), signal,
  });
  if (!response.ok) {
    const { code } = readRefusalBody(await response.text());
    throw new Error(code ?? String(response.status));
  }
  const stored = await setting(response);
  folderChanges.dispatchEvent(new CustomEvent('change', { detail: projectId ?? null }));
  return stored;
}
