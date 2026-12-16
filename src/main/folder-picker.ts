import path from 'node:path';
import { CODE_FOLDER_PICK_TEXT_MAX, type CodeFolderPickOptions } from '../shared/code-folder-pick';

/* The folders a developer keeps checkouts in, tried in order under home. */
const CHECKOUT_FOLDERS = ['Projects', 'Developer', 'code', 'src'];

function isAtOrAbove(folder: string, home: string): boolean {
  const relative = path.relative(folder, home);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export interface FolderPickerStart {
  /* The folder picked last in this run, if any. */
  lastPicked: string | null;
  /* The last pick was a parent folder that a new folder went inside. */
  lastPickWasParent: boolean;
  home: string;
  documents: string;
  exists: (folder: string) => boolean;
}

/* Since Electron 43 a dialog without `defaultPath` opens in Downloads and the
   OS no longer remembers the last folder, so main tracks it for this run. The
   dialog never opens on home or above it, where a quick confirm would add the
   whole home folder. After a pick of a folder that still exists, it opens
   beside that folder, or on it when beside it is home. After a parent pick,
   such as the folder a clone went into, it opens on that folder itself, where
   the new checkout now sits. Otherwise it opens on the first checkout folder
   under home that exists, then Documents. */
export function folderPickerDefaultPath({ lastPicked, lastPickWasParent, home, documents, exists }: FolderPickerStart): string {
  if (lastPicked && exists(lastPicked)) {
    if (lastPickWasParent && !isAtOrAbove(lastPicked, home)) return lastPicked;
    const parent = path.dirname(lastPicked);
    if (!isAtOrAbove(parent, home)) return parent;
    if (!isAtOrAbove(lastPicked, home)) return lastPicked;
  }
  return CHECKOUT_FOLDERS.map((name) => path.join(home, name)).find(exists) ?? documents;
}

function pickText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= CODE_FOLDER_PICK_TEXT_MAX ? value : undefined;
}

/* The renderer's options for the folder dialog, keeping only the values main
   accepts. */
export function folderPickOptions(value: unknown): CodeFolderPickOptions {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  const projectId = raw.repositoryImportProjectId;
  return {
    title: pickText(raw.title),
    buttonLabel: pickText(raw.buttonLabel),
    message: pickText(raw.message),
    parent: typeof raw.parent === 'boolean' ? raw.parent : undefined,
    repositoryImportProjectId: typeof projectId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(projectId)
      ? projectId.toLowerCase() : undefined,
  };
}
