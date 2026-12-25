/*
 * Claude Code's memory folder as a folder row reads and writes it: the
 * user's default with no project, or one project's own. Settings ›
 * Standards and learning and Project settings share it.
 */
import { useCallback } from 'react';

import type { MemoryFolderRefusal } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { FolderSetting } from '../FolderSettingRow';
import { clearMemoryFolder, memoryFolderRefusal, readMemoryFolders, setMemoryFolder, type MemoryFolders } from './standardsApi';

/* What a row says when the sidecar refuses a folder. */
const REFUSALS: Readonly<Record<MemoryFolderRefusal, string>> = {
  invalid_argument: 'standards.folder.refused.invalid',
  memory_folder_private: 'standards.folder.refused.private',
  memory_folder_overlaps_code: 'standards.folder.refused.overlapsCode',
  memory_folder_overlaps_library: 'standards.folder.refused.overlapsLibrary',
};

/* The row's view: the folder this scope names, and the one its launches take. */
function asSetting(folders: MemoryFolders, projectId: string | null): FolderSetting {
  return { own: projectId === null ? folders.default : folders.project, effective: folders.effective };
}

export interface MemoryFolderAccess {
  read: (signal: AbortSignal) => Promise<FolderSetting>;
  /* Saves the folder picked, or with null clears this scope's own folder. */
  write: (folder: string | null) => Promise<FolderSetting>;
  /* What the row says for a folder the sidecar refused, or null for its own
     failure line. */
  refusal: (error: unknown) => string | null;
}

export function useMemoryFolder(projectId: string | null): MemoryFolderAccess {
  const { t } = useTranslation('factory');
  const read = useCallback(
    async (signal: AbortSignal) => asSetting(await readMemoryFolders(projectId, signal), projectId), [projectId]);
  const write = useCallback(async (folder: string | null) => asSetting(folder === null
    ? await clearMemoryFolder(projectId)
    : await setMemoryFolder({ path: folder, project_id: projectId }), projectId), [projectId]);
  const refusal = useCallback((error: unknown) => {
    const code = memoryFolderRefusal(error);
    return code === null ? null : t(REFUSALS[code]);
  }, [t]);
  return { read, write, refusal };
}
