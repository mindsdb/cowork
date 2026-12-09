export type LibraryFileAction = 'open' | 'reveal';
export type LibraryFileProblem = 'fileMissing' | 'projectMissing' | 'projectsLoadFailed' | 'actionFailed';

/** Identity recorded by the sidecar at upload. File and directory IDs are decimal strings. */
export interface LibraryAttachment {
  name: string;
  device: string;
  inode: string;
  directory_device: string;
  directory_inode: string;
  sha256: string;
}
