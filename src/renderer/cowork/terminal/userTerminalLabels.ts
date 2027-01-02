import type { UserTerminalTab } from '../../../shared/user-terminal';
import { pathBasename as basename } from '../lib/pathBasename';

/* A shell's name from its path: /bin/zsh reads "zsh". */
export function shellName(shell: string): string {
  return basename(shell);
}

/* A folder's short name for a tab: "~" for the home folder, else its last part. */
export function folderName(folder: string, home: string): string {
  return folder === home ? '~' : basename(folder);
}

/* A folder's path as a shell prompt shows it, with the home folder as "~". */
export function displayFolder(folder: string, home: string): string {
  if (folder === home) return '~';
  return home && folder.startsWith(home + '/') ? '~' + folder.slice(home.length) : folder;
}

/* A tab's label: the user's name, else "shell · folder", such as "zsh · cowork". */
export function tabLabel(tab: Pick<UserTerminalTab, 'name' | 'shell' | 'folder'>, home: string): string {
  return tab.name ?? `${shellName(tab.shell)} · ${folderName(tab.folder, home)}`;
}

export interface FolderChoice {
  readonly folder: string;
  readonly label: string;
  /* "this project" for the current project, "~" for Home. */
  readonly hint: 'project' | 'home' | null;
}

/* A project as the Terminal reads it: only its folder and name. */
export interface ProjectFolder {
  readonly path?: string | null;
  readonly name?: string | null;
}

/* A folder's last two parts, such as "work/api", which tell apart two
   projects whose folders share a name. */
function parentAndName(folder: string): string {
  return folder.split('/').filter(Boolean).slice(-2).join('/');
}

/* Gives each project whose label another listed project shares the label
   `widen` makes from its folder. Home's empty label never counts. */
function relabelShared(choices: readonly FolderChoice[], widen: (folder: string) => string): FolderChoice[] {
  const named = new Map<string, number>();
  for (const choice of choices) {
    if (choice.hint !== 'home') named.set(choice.label, (named.get(choice.label) ?? 0) + 1);
  }
  return choices.map((choice) => (choice.hint !== 'home' && (named.get(choice.label) ?? 0) > 1
    ? { ...choice, label: widen(choice.folder) } : choice));
}

/* The folder menu's places: the current project, every other project with a
   folder, then Home, each folder once. The menu scrolls, so it lists them all.
   A project whose folder name another listed project shares reads with its
   parent folder, such as "work/api" beside "oss/api". Two projects that still
   read the same, such as "~/a/work/api" and "~/b/work/api", read their whole
   paths. */
export function folderChoices(project: ProjectFolder | null, projects: readonly ProjectFolder[], home: string): FolderChoice[] {
  const choices: FolderChoice[] = [];
  const seen = new Set<string>();
  const add = (folder: string | null | undefined, label: string, hint: FolderChoice['hint']) => {
    if (!folder || !folder.startsWith('/') || seen.has(folder)) return;
    seen.add(folder);
    choices.push({ folder, label, hint });
  };
  add(project?.path, project?.path ? basename(project.path) : '', 'project');
  for (const other of projects) {
    if (other.path && other.path !== home) add(other.path, basename(other.path), null);
  }
  add(home, '', 'home');
  return relabelShared(relabelShared(choices, parentAndName), (folder) => displayFolder(folder, home));
}
