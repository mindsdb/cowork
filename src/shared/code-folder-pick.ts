/* What the renderer may ask of the native dialog that picks a code folder.
   Main keeps a text only when it is a string of at most
   CODE_FOLDER_PICK_TEXT_MAX characters, and `parent` only when it is a
   boolean, and ignores anything else (`folderPickOptions` in
   src/main/folder-picker.ts). */
export interface CodeFolderPickOptions {
  title?: string;
  buttonLabel?: string;
  /* Shown in the dialog on macOS only. */
  message?: string;
  /* The pick is a parent folder that a new folder goes inside, as a clone's is. */
  parent?: boolean;
}

export const CODE_FOLDER_PICK_TEXT_MAX = 200;
