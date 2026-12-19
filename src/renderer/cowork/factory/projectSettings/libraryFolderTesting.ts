import {
  LIBRARY_FOLDER_FILE_LIMIT, LIBRARY_FOLDER_WALK_ENTRY_LIMIT, type ProjectLibraryFolder,
} from '../../../../shared/factory-contract';

/* A project's Library folder setting with no folder saved and no run yet, at
   the sidecar's limits, as tests and visual fixtures answer the setting's GET. */
export function unsavedLibraryFolder(projectId: string, changes: Partial<ProjectLibraryFolder> = {}): ProjectLibraryFolder {
  return {
    project_id: projectId, folder: null, saved_at: null, listed_at: null, over_limit_at: null, over_limit: null,
    file_limit: LIBRARY_FOLDER_FILE_LIMIT, entry_limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT, project_page_files: [], run: null,
    ...changes,
  };
}
