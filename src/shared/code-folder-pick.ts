/* Options accepted by the native directory picker. */
export interface CodeFolderPickOptions {
  title?: string;
  buttonLabel?: string;
  /* Shown in the dialog on macOS only. */
  message?: string;
  /* The pick is a parent folder that a new folder goes inside, as a clone's is. */
  parent?: boolean;
  /* Request a grant for importing the selected folder into this Factory project. */
  repositoryImportProjectId?: string;
}

export interface CodeFolderPickResult {
  ok: boolean;
  path?: string;
  folderGrant?: string;
  cancelled?: boolean;
  reason?: string;
}

export const CODE_FOLDER_PICK_TEXT_MAX = 200;
