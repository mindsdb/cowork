/* Claude Code folder trust for a Claude Code tab.
 *
 * The person answers once, per repository and per extra folder of a Project,
 * whether Claude Code agents may work there (cowork-server's
 * cowork/factory/claude_trust.py keeps the answers). Before a Claude Code tab
 * starts, the launcher leaves each declined folder off its --add-dir list
 * (claudeAddDirs), and records Claude Code's own lasting trust for each
 * folder answered yes (trustRoot, then recordClaudeTrust).
 *
 * Claude Code 2.1.351 asks "Adding a new directory" for each --add-dir folder
 * its trust doesn't cover, and that answer holds for one session only. The
 * only lasting record it reads is `projects["<root>"].hasTrustDialogAccepted`
 * in the config file its CLAUDE_CONFIG_DIR names, where <root> is the main
 * checkout's root for a folder in a repository, which covers every worktree
 * of it, and the folder itself outside any repository. It never records the
 * home folder's trust. A parent folder's trust stops at each repository
 * nested in it, so trust is never written for one.
 *
 * Claude Code saves that file under a `proper-lockfile` lock, the folder
 * `<file>.lock`, writes a `<file>.tmp.<pid>.<hex>` file and renames it into
 * place, and merges each save onto a fresh read of the file. The writer here
 * takes the same lock, so a running session's next save keeps its key.
 */
import { randomBytes } from 'crypto';
import { mkdir, open, rename, rmdir, stat, unlink } from 'fs/promises';
import { basename, dirname, isAbsolute } from 'path';
import { diagnostic } from '../../shared/diagnostics';
import {
  CLAUDE_TRUST_TARGET_MAX_CHARS, CLAUDE_TRUST_WAIT_FOLDERS_MAX, NO_CLAUDE_TRUST, type ClaudeTrust, type ClaudeTrustWaitFolder,
} from '../../shared/factory-contract';
import type { ClaudeTrustReading, ClaudeTrustRootRefusal } from '../../shared/factory-launch';
import { ConfigReader, diskConfigFiles, isObject, type ConfigFiles } from './permission-keys';
import type { PreparedWorktree } from './worktrees';

const LOGGER = 'main.factory.claude_trust';
/* The longest the writer waits on a lock another writer holds. */
export const TRUST_LOCK_WAIT_MS = 5_000;
const TRUST_LOCK_POLL_MS = 100;

const TRUST_LISTS = ['trusted_resources', 'declined_resources', 'trusted_folders', 'declined_folders'] as const;

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0');
}

/* A go check's or a relaunch's `claude_trust`: no answers when the sidecar
   sends none, and null, which refuses the whole answer, when it is out of
   shape. */
export function parseClaudeTrust(value: unknown): ClaudeTrust | null {
  if (value === undefined) return NO_CLAUDE_TRUST;
  if (!isObject(value)) return null;
  const parsed: Record<string, string[]> = {};
  for (const name of TRUST_LISTS) {
    const list = value[name] ?? [];
    const valid = name.endsWith('_folders') ? isAbsolutePath : (entry: unknown) => typeof entry === 'string' && entry !== '';
    if (!Array.isArray(list) || !list.every(valid)) return null;
    parsed[name] = [...list] as string[];
  }
  return parsed as unknown as ClaudeTrust;
}

export interface ClaudeAddDirs {
  /* The other folders the tab gets with --add-dir, in their order. */
  readonly others: readonly PreparedWorktree[];
  readonly extraFolders: readonly string[];
}

/* The --add-dir input of a Claude Code tab: `others`, the prepared worktrees
   after the working one, minus each whose repository the person declined,
   and `extraFolders` minus each the person declined. The working folder is
   never dropped: Claude Code asks for it in the tab, for that session. */
export function claudeAddDirs(input: ClaudeAddDirs & { readonly trust: ClaudeTrust }): ClaudeAddDirs {
  const declinedResources = new Set(input.trust.declined_resources);
  const declinedFolders = new Set(input.trust.declined_folders);
  return {
    others: input.others.filter((entry) => entry.resourceId === null || !declinedResources.has(entry.resourceId)),
    extraFolders: input.extraFolders.filter((folder) => !declinedFolders.has(folder)),
  };
}

/* What git says of a folder: not in any repository, or in one, with the
   folder's own checkout root (`topLevel`) and the repository's shared git
   folder (`commonDir`). null when git couldn't say, as when it is missing,
   timed out, or refused the folder for another reason. */
export type GitRoots =
  | { readonly kind: 'not_repository' }
  | { readonly kind: 'repository'; readonly topLevel: string; readonly commonDir: string };

/* The root Claude Code keys a folder's trust on, or why there is none.
   `repository` says whether the root is a repository's main checkout, whose
   trust Claude Code reads only from its own entry. A folder inside a
   repository names, as `inside`, the checkout's folder it sits inside, as git
   names it (GitRoots.topLevel), and as `repositoryRoot` that repository's
   main checkout, null for one with no checkout root. */
export type TrustRoot =
  | { readonly root: string; readonly repository: boolean }
  | { readonly refused: Exclude<ClaudeTrustRootRefusal, 'inside_repository'> }
  | { readonly refused: 'inside_repository'; readonly inside: string; readonly repositoryRoot: string | null };

export interface TrustRootDeps {
  gitRoots(folder: string): Promise<GitRoots | null>;
  realpath(path: string): Promise<string>;
  readonly home: string;
}

/* The folder's realpath, or null when it isn't there. Any other failure
   throws: a folder that couldn't be read is not a folder that is gone. */
async function realOrMissing(folder: string, deps: TrustRootDeps): Promise<string | null> {
  try {
    return await deps.realpath(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/* The folder Claude Code keys `folder`'s trust on: the main checkout's root
   for a checkout's root, which covers every worktree of that repository, and
   the folder itself outside any repository. Every path compares by realpath,
   as Claude Code files the key. */
export async function trustRoot(folder: string, deps: TrustRootDeps): Promise<TrustRoot> {
  if (!isAbsolutePath(folder)) return { refused: 'not_allowed' };
  const roots = await deps.gitRoots(folder);
  if (roots === null) return { refused: 'git_unknown' };
  const real = await realOrMissing(folder, deps);
  if (real === null) return { refused: 'missing' };
  let root: string;
  if (roots.kind === 'not_repository') {
    root = real;
  } else {
    const commonDir = await deps.realpath(roots.commonDir);
    const checkout = basename(commonDir) === '.git' ? dirname(commonDir) : null;
    if (await deps.realpath(roots.topLevel) !== real) return { refused: 'inside_repository', inside: roots.topLevel, repositoryRoot: checkout };
    if (checkout === null) return { refused: 'no_checkout_root' };
    root = checkout;
  }
  if (root === await deps.realpath(deps.home) || dirname(root) === root) return { refused: 'not_allowed' };
  return { root, repository: roots.kind === 'repository' };
}

/* The folders a tab's yes answers name: each prepared worktree, the working
   one included, whose repository the person trusted, and each extra folder
   the person trusted that the tab gets. */
export function trustedFolders(input: {
  readonly worktrees: readonly LaunchWorktree[];
  readonly extraFolders: readonly string[];
  readonly trust: ClaudeTrust;
}): string[] {
  const resources = new Set(input.trust.trusted_resources);
  const folders = new Set(input.trust.trusted_folders);
  return [
    ...input.worktrees.filter((entry) => entry.resourceId !== null && resources.has(entry.resourceId)).map((entry) => entry.path),
    ...input.extraFolders.filter((folder) => folders.has(folder)),
  ];
}

/* What a write of trust did. `recorded` and `already` both leave every root
   trusted. A skipped write changed nothing on disk. */
export type TrustWrite =
  | { readonly kind: 'recorded'; readonly roots: readonly string[] }
  | { readonly kind: 'already' }
  /* The config file isn't there, as for a profile Claude Code never started
     in. Claude Code makes the file at its first start. */
  | { readonly kind: 'skipped'; readonly reason: 'missing' }
  /* The file couldn't be read, is no JSON object, or is reached through a
     link. Nothing is written over a file that couldn't be read. */
  | { readonly kind: 'skipped'; readonly reason: 'unreadable' }
  /* Another writer held the lock past TRUST_LOCK_WAIT_MS. */
  | { readonly kind: 'skipped'; readonly reason: 'lock_busy' }
  /* The write or the rename failed. The file is as it was. */
  | { readonly kind: 'skipped'; readonly reason: 'write_failed' }
  /* Windows, where the spelling of Claude Code's project keys is unverified,
     so no key is written that Claude Code might never read. */
  | { readonly kind: 'skipped'; readonly reason: 'platform' }
  /* The write landed, and a read after it found a root untrusted, as when
     another writer replaced the file in between. */
  | { readonly kind: 'readback_failed' };

export interface TrustWriteDeps {
  readonly platform: NodeJS.Platform;
  readonly files: ConfigFiles;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly lock: (path: string) => Promise<void>;
  readonly unlock: (path: string) => Promise<void>;
  readonly writeNew: (path: string, text: string, mode: number) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
  readonly mode: (path: string) => Promise<number>;
}

async function writeNewFile(path: string, text: string, mode: number): Promise<void> {
  const handle = await open(path, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export const diskTrustWrites: TrustWriteDeps = {
  platform: process.platform,
  files: diskConfigFiles,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  lock: async (path) => { await mkdir(path); },
  unlock: (path) => rmdir(path),
  writeNew: writeNewFile,
  rename,
  remove: unlink,
  mode: async (path) => (await stat(path)).mode & 0o777,
};

type ProjectsRead =
  | { readonly kind: 'read'; readonly config: Record<string, unknown>; readonly projects: Record<string, unknown> }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' };

/* The config's `projects`, read as Claude Code reads the file, through the
   same no-links reader the launch's other config reads use. */
async function readProjects(configFile: string, files: ConfigFiles): Promise<ProjectsRead> {
  const read = await new ConfigReader(files).object(configFile);
  if (read === null) return { kind: 'unreadable' };
  if (read.kind === 'missing') return { kind: 'missing' };
  const projects = read.value.projects ?? {};
  if (!isObject(projects)) return { kind: 'unreadable' };
  return { kind: 'read', config: read.value, projects };
}

/* Whether `key`'s own entry holds an accepted trust dialog. */
function ownEntryTrusted(projects: Record<string, unknown>, key: string): boolean {
  const entry = Object.hasOwn(projects, key) ? projects[key] : undefined;
  return isObject(entry) && entry.hasTrustDialogAccepted === true;
}

/* Whether Claude Code trusts `found`'s root, as Claude Code 2.1.352 reads it:
   a repository's main checkout only by its own entry, so a trusted folder
   above a repository doesn't cover it; a folder outside any repository by its
   own entry or that of a folder above it. */
function rootTrusted(projects: Record<string, unknown>, found: { readonly root: string; readonly repository: boolean }): boolean {
  if (found.repository) return ownEntryTrusted(projects, found.root);
  for (let folder = found.root; ; folder = dirname(folder)) {
    if (ownEntryTrusted(projects, folder)) return true;
    if (dirname(folder) === folder) return false;
  }
}

/* Whether each key's own entry is trusted in `configFile`: null when the
   file couldn't be read, and every key untrusted when the file isn't there. */
export async function readTrusted(configFile: string, roots: readonly string[], files: ConfigFiles = diskConfigFiles): Promise<boolean[] | null> {
  const read = await readProjects(configFile, files);
  if (read.kind === 'unreadable') return null;
  return roots.map((root) => read.kind === 'read' && ownEntryTrusted(read.projects, root));
}

/* Takes Claude Code's own lock on `configFile`, waiting at most
   TRUST_LOCK_WAIT_MS. It never removes a lock another writer holds, however
   old: Claude Code's lock library reads a removed lock as compromised. */
async function takeLock(lockPath: string, deps: TrustWriteDeps): Promise<boolean> {
  const until = deps.now() + TRUST_LOCK_WAIT_MS;
  for (;;) {
    try {
      await deps.lock(lockPath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || deps.now() >= until) return false;
    }
    await deps.sleep(TRUST_LOCK_POLL_MS);
  }
}

/* Whether Cowork records Claude Code's lasting trust on `platform`: not on
   Windows, where the spelling of Claude Code's project keys is unverified. */
export function recordsClaudeTrustOn(platform: NodeJS.Platform): boolean {
  return platform !== 'win32';
}

/* Sets `projects[root].hasTrustDialogAccepted` to true in `configFile` for
   each of `roots`, and changes nothing else in the file. It reads the file
   again under Claude Code's lock, writes a new file beside it with the same
   mode and renames it into place, then reads the keys back. */
export async function recordClaudeTrust(
  configFile: string, roots: readonly string[], deps: TrustWriteDeps = diskTrustWrites,
): Promise<TrustWrite> {
  if (!recordsClaudeTrustOn(deps.platform)) return { kind: 'skipped', reason: 'platform' };
  const before = await readProjects(configFile, deps.files);
  if (before.kind !== 'read') return { kind: 'skipped', reason: before.kind };
  const missing = [...new Set(roots)].filter((root) => !ownEntryTrusted(before.projects, root));
  if (missing.length === 0) return { kind: 'already' };
  const lockPath = `${configFile}.lock`;
  if (!await takeLock(lockPath, deps)) return { kind: 'skipped', reason: 'lock_busy' };
  try {
    const read = await readProjects(configFile, deps.files);
    if (read.kind !== 'read') return { kind: 'skipped', reason: read.kind };
    const { config, projects } = read;
    for (const root of missing) {
      const entry = Object.hasOwn(projects, root) ? projects[root] : undefined;
      if (entry !== undefined && !isObject(entry)) return { kind: 'skipped', reason: 'unreadable' };
      if (isObject(entry)) entry.hasTrustDialogAccepted = true;
      else projects[root] = { hasTrustDialogAccepted: true };
    }
    config.projects = projects;
    const temporary = `${configFile}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
    try {
      await deps.writeNew(temporary, JSON.stringify(config, null, 2), await deps.mode(configFile));
      await deps.rename(temporary, configFile);
    } catch (error) {
      await deps.remove(temporary).catch(() => {});
      diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_write_failed', error);
      return { kind: 'skipped', reason: 'write_failed' };
    }
  } finally {
    await deps.unlock(lockPath).catch((error: unknown) => {
      diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_unlock_failed', error);
    });
  }
  const after = await readTrusted(configFile, missing, deps.files);
  if (after === null || after.includes(false)) return { kind: 'readback_failed' };
  return { kind: 'recorded', roots: missing };
}

/* Whether Claude Code already trusts each of `folders`, in the order sent,
   as the config file `configFile` records it. null when that file couldn't
   be read. A folder inside a repository whose main checkout Claude Code
   trusts is trusted, as Claude Code starts with no prompt for it. Any other
   folder with no root Claude Code keys trust on says why. */
export async function readClaudeTrustFolders(
  folders: readonly string[], configFile: string, deps: TrustRootDeps & { readonly files?: ConfigFiles },
): Promise<ClaudeTrustReading[] | null> {
  const found = await Promise.all(folders.map((folder) => trustRoot(folder, deps)));
  const read = await readProjects(configFile, deps.files ?? diskConfigFiles);
  if (read.kind === 'unreadable') return null;
  const projects = read.kind === 'read' ? read.projects : {};
  return found.map((entry): ClaudeTrustReading => {
    if ('root' in entry) return { kind: rootTrusted(projects, entry) ? 'trusted' : 'not_trusted' };
    if (entry.refused !== 'inside_repository') return { kind: 'no_root', refused: entry.refused };
    if (entry.repositoryRoot !== null && ownEntryTrusted(projects, entry.repositoryRoot)) return { kind: 'trusted' };
    return { kind: 'no_root', refused: 'inside_repository', inside: entry.inside };
  });
}

/* One of a launch's worktrees: its path and the Project's resource it is a
   worktree of, null when desktop main doesn't know one, as for the
   Project's own folder or a private folder. */
export type LaunchWorktree = Pick<PreparedWorktree, 'path' | 'resourceId'>;

export interface TrustWaitInput {
  /* The working folder, then the other worktrees the launch passes with
     --add-dir, in their order. */
  readonly worktrees: readonly [LaunchWorktree, ...LaunchWorktree[]];
  /* The Project's extra folders the launch passes with --add-dir after the
     worktrees, in their order. */
  readonly extraFolders: readonly string[];
  /* The launch answer's library_folders: an extra folder among them is the
     Project's own Library folder. */
  readonly libraryFolders: readonly string[];
}

/* The folders of a launch in Claude Code's order: the working folder, then
   each --add-dir folder as the launch passes them. */
export function trustWaitOrder(input: TrustWaitInput): string[] {
  return [...input.worktrees.map((entry) => entry.path), ...input.extraFolders];
}

function lastPart(folder: string): string {
  return basename(folder) || folder;
}

/* The folders a Claude Code launch will still ask to trust, in Claude Code's
   order (trustWaitOrder), from `readings`, Claude Code's trust of each of
   those folders read after Cowork's own trust write. A folder whose root
   Claude Code trusts is left out. A worktree names its resource as its
   target, and an extra folder its path; a worktree desktop main knows no
   resource of names its path, which no answer reaches. The Project's trust
   question answers a folder with a root and a target, the working folder
   too, whose repository the person may have declined. A folder with no root
   gets no lasting trust, so only the tab answers it, and one inside a
   repository names that checkout's folder as `inside`. On `platform`, where
   Cowork records no lasting trust (recordsClaudeTrustOn), the question
   answers no folder: a Save there would start the agent again into the same
   prompt. Each name is the folder's last part: a launch holds no resource's
   name. null when a folder with no target is longer than a target may be,
   so no list goes rather than one the sidecar refuses. */
export function trustWaitFolders(
  input: TrustWaitInput & { readonly readings: readonly ClaudeTrustReading[]; readonly platform: NodeJS.Platform },
): ClaudeTrustWaitFolder[] | null {
  const order = trustWaitOrder(input);
  if (input.readings.length !== order.length) throw new Error('One trust reading is due for each folder of the launch');
  const libraryFolders = new Set(input.libraryFolders);
  const records = recordsClaudeTrustOn(input.platform);
  const waiting: ClaudeTrustWaitFolder[] = [];
  for (const [at, folder] of order.entries()) {
    const reading = input.readings[at];
    if (reading.kind === 'trusted') continue;
    const worktree = at < input.worktrees.length ? input.worktrees[at] : null;
    const target = worktree === null ? folder : worktree.resourceId;
    if (target === null && folder.length > CLAUDE_TRUST_TARGET_MAX_CHARS) return null;
    waiting.push({
      kind: worktree === null ? 'extra_folder' : 'repository',
      target: target ?? folder,
      name: lastPart(folder),
      folder,
      library: libraryFolders.has(folder),
      working: at === 0,
      answerable: records && reading.kind === 'not_trusted' && target !== null,
      ...(reading.kind === 'no_root' && reading.refused === 'inside_repository' ? { inside: reading.inside } : {}),
    });
  }
  return waiting.slice(0, CLAUDE_TRUST_WAIT_FOLDERS_MAX);
}
