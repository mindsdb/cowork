/* Claude Code folder trust for a Claude Code tab.
 *
 * The person answers once, per repository and per extra folder of a Project,
 * whether Claude Code agents may work there (cowork-server's
 * cowork/factory/claude_trust.py keeps the answers). Before a Claude Code tab
 * starts, the launcher leaves each declined folder off its --add-dir list
 * (claudeAddDirs), and records Claude Code's own lasting trust for each
 * folder answered yes (trustRoot, then recordClaudeTrust).
 *
 * Claude Code asks "Adding a new directory" for each --add-dir folder its
 * trust doesn't cover, and that answer holds for one session only. Its
 * permissions docs (code.claude.com/docs/en/permissions.md, "What runs before
 * you trust a folder") name the lasting record and how to set it by hand:
 * `projects["<path>"].hasTrustDialogAccepted` set to true in ~/.claude.json,
 * where <path> is the repository root, or the folder itself outside a
 * repository. Claude Code reads it from the global config file its
 * environment names (claudeConfigLocations), and for a folder in a
 * repository the root is the main checkout's, which covers every worktree of
 * it. It never records the home folder's trust. A parent folder's trust stops
 * at each repository nested in it, so trust is never written for one. Claude
 * Code's other ways to record trust don't reach these folders: the SDK's
 * `workspace_trust` initialize field covers only an SDK session's own working
 * folder, and `--trust-workspace` only a self-hosted runner's sessions, while
 * each folder here is an --add-dir folder of an interactive session.
 *
 * Claude Code saves that file under a `proper-lockfile` lock, the folder
 * `<file>.lock`, writes a `<file>.tmp.<pid>.<hex>` file and renames it into
 * place, and merges each save onto a fresh read of the file. The writer here
 * takes the same lock, so a running session's next save keeps its key.
 */
import { randomBytes } from 'crypto';
import { link, mkdir, open, rename, rmdir, stat, unlink } from 'fs/promises';
import { basename, dirname, isAbsolute, join } from 'path';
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

function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0');
}

function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/* One of `claude_trust`'s lists: empty when the sidecar leaves it out, and
   null when it is out of shape. */
function parseList(value: unknown, valid: (entry: unknown) => entry is string): string[] | null {
  const list = value ?? [];
  return Array.isArray(list) && list.every(valid) ? [...list] : null;
}

/* A go check's or a relaunch's `claude_trust`: no answers when the sidecar
   sends none, and null, which refuses the whole answer, when it is out of
   shape. */
export function parseClaudeTrust(value: unknown): ClaudeTrust | null {
  if (value === undefined) return NO_CLAUDE_TRUST;
  if (!isObject(value)) return null;
  const trustedResources = parseList(value.trusted_resources, isResourceId);
  const declinedResources = parseList(value.declined_resources, isResourceId);
  const trustedFolders = parseList(value.trusted_folders, isAbsolutePath);
  const declinedFolders = parseList(value.declined_folders, isAbsolutePath);
  const declinedCheckouts = parseList(value.declined_checkouts, isAbsolutePath);
  if (trustedResources === null || declinedResources === null || trustedFolders === null || declinedFolders === null
    || declinedCheckouts === null) return null;
  return {
    trusted_resources: trustedResources,
    declined_resources: declinedResources,
    trusted_folders: trustedFolders,
    declined_folders: declinedFolders,
    ...(declinedCheckouts.length > 0 && { declined_checkouts: declinedCheckouts }),
  };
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
   folder's own checkout root (`topLevel`), the repository's shared git
   folder (`commonDir`), the checkout's own git folder (`gitDir`: the shared
   one for a main checkout, `<commonDir>/worktrees/<name>` for a linked
   worktree), and `backLink`, the `.git` file that git's record of a linked
   worktree names (the `gitdir` file in its gitDir, resolved against gitDir),
   null when the gitDir is the shared one or holds no such file. null when
   git couldn't say, as when it is missing, timed out, or refused the folder
   for another reason. */
export type GitRoots =
  | { readonly kind: 'not_repository' }
  | {
    readonly kind: 'repository';
    readonly topLevel: string;
    readonly commonDir: string;
    readonly gitDir: string;
    readonly backLink: string | null;
  };

/* The root Claude Code keys a folder's trust on, or why there is none.
   `repository` says whether the root is a repository's main checkout, whose
   trust Claude Code reads only from its own entry, and `linkedWorktree`
   whether the folder is a linked worktree, whose root is its main checkout,
   a folder other than itself. A folder inside a repository names, as
   `inside`, the checkout's folder it sits inside, as git names it
   (GitRoots.topLevel), and as `repositoryRoot` that repository's main
   checkout, null for one with no checkout root. */
export type TrustRoot =
  | { readonly root: string; readonly repository: boolean; readonly linkedWorktree: boolean }
  | { readonly refused: Exclude<ClaudeTrustRootRefusal, 'inside_repository'> }
  | { readonly refused: 'inside_repository'; readonly inside: string; readonly repositoryRoot: string | null };

export interface TrustRootDeps {
  gitRoots(folder: string): Promise<GitRoots | null>;
  /* The realpath every path compares and keys by. Claude Code resolves a
     folder to the disk's own spelling, so the native realpath
     (fs.promises.realpath) is the one that matches its keys, and a folder
     spelled in another case on a case-insensitive disk still reads as the
     checkout's root. */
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

/* How a checkout ties to the repository whose shared git folder git names,
   by realpath: `main` when the checkout's git folder is the shared one and
   the checkout is that folder's parent, `linked` when its git folder is one
   of the repository's linked worktree records and that record names the
   checkout's own `.git` back, as git checks a worktree. null otherwise, as
   for a `.git` file that points at another repository's git folder. */
async function checkoutTie(
  roots: Extract<GitRoots, { kind: 'repository' }>, real: { readonly topLevel: string; readonly commonDir: string }, deps: TrustRootDeps,
): Promise<'main' | 'linked' | null> {
  const gitDir = await realOrMissing(roots.gitDir, deps);
  if (gitDir === real.commonDir) return dirname(real.commonDir) === real.topLevel ? 'main' : null;
  if (gitDir === null || dirname(gitDir) !== join(real.commonDir, 'worktrees') || roots.backLink === null) return null;
  return await realOrMissing(roots.backLink, deps) === join(real.topLevel, '.git') ? 'linked' : null;
}

/* The folder Claude Code keys `folder`'s trust on: the main checkout's root
   for a checkout's root, which covers every worktree of that repository, and
   the folder itself outside any repository. A checkout whose own git folder
   is its repository's shared git folder but sits apart from it, as a
   submodule's checkout or a repository made with --separate-git-dir, keys on
   its own root, as Claude Code keys it; a bare repository, whose git folder
   is the folder itself, has none. A checkout git ties to a repository
   neither as its main checkout nor as a linked worktree git registered is
   refused, so no `.git` file can name a repository the person never added.
   Every path compares by realpath, as Claude Code files the key. */
export async function trustRoot(folder: string, deps: TrustRootDeps): Promise<TrustRoot> {
  if (!isAbsolutePath(folder)) return { refused: 'not_allowed' };
  const roots = await deps.gitRoots(folder);
  if (roots === null) return { refused: 'git_unknown' };
  const real = await realOrMissing(folder, deps);
  if (real === null) return { refused: 'missing' };
  let root: string;
  let linkedWorktree = false;
  if (roots.kind === 'not_repository') {
    root = real;
  } else {
    const commonDir = await deps.realpath(roots.commonDir);
    const topLevel = await deps.realpath(roots.topLevel);
    const checkout = basename(commonDir) === '.git' ? dirname(commonDir) : null;
    if (checkout !== null) {
      const tie = await checkoutTie(roots, { topLevel, commonDir }, deps);
      if (tie === null) return { refused: 'foreign_git_dir' };
      linkedWorktree = tie === 'linked';
    }
    if (topLevel !== real) return { refused: 'inside_repository', inside: roots.topLevel, repositoryRoot: checkout };
    if (checkout !== null) root = checkout;
    else if (topLevel !== commonDir && await realOrMissing(roots.gitDir, deps) === commonDir) root = topLevel;
    else return { refused: 'no_checkout_root' };
  }
  if (root === await deps.realpath(deps.home) || dirname(root) === root) return { refused: 'not_allowed' };
  return { root, repository: roots.kind === 'repository', linkedWorktree };
}

/* trustRoot's answer for one folder, or the error its read threw. */
export type FoundRoot = TrustRoot | { readonly unreadable: unknown };

/* trustRoot for each of `folders`, by folder: once for each folder however
   often the list names it, and all at once. A read that throws is kept as
   that folder's `unreadable`, so one folder's failure leaves the others'
   answers. */
export async function findTrustRoots(folders: readonly string[], deps: TrustRootDeps): Promise<ReadonlyMap<string, FoundRoot>> {
  const distinct = [...new Set(folders)];
  const found = await Promise.all(distinct.map((folder) => trustRoot(folder, deps).catch((error: unknown): FoundRoot => ({ unreadable: error }))));
  return new Map(distinct.map((folder, at) => [folder, found[at]]));
}

/* The root a folder's answer keys on for a write, or null when it has none:
   its own root, or for a folder inside a repository that repository's main
   checkout. */
function keyedRoot(found: FoundRoot | undefined): string | null {
  if (found === undefined || 'unreadable' in found) return null;
  if ('root' in found) return found.root;
  return found.refused === 'inside_repository' ? found.repositoryRoot : null;
}

/* Why a folder the person trusted gets no lasting trust at a launch:
   trustRoot's refusals; `worktree_of_declined_repository`, a linked worktree
   whose main checkout is a repository the person declined, since its trust
   would trust that repository, and the decline wins; and `unreadable`, a
   read of the folder that failed, with its error. */
export type TrustedRootRefusal = ClaudeTrustRootRefusal | 'worktree_of_declined_repository' | 'unreadable';

export interface TrustedRoots {
  /* The roots to record, each once, in the order the folders name them. */
  readonly roots: readonly string[];
  /* Each trusted folder that gets no root, and why. */
  readonly refused: readonly { readonly refused: TrustedRootRefusal; readonly error?: unknown }[];
}

/* The roots a launch records trust for, from `found` (findTrustRoots):
   each of `folders`' (trustedFolders) root, minus each linked worktree whose
   main checkout is the root of one of `declinedRepositories`, the folders,
   each a worktree or a checkout, of the repositories the person declined,
   whose answers `found` holds too. */
export function trustedRoots(
  folders: readonly string[], declinedRepositories: readonly string[], found: ReadonlyMap<string, FoundRoot>,
): TrustedRoots {
  const declinedRoots = new Set(declinedRepositories.map((folder) => keyedRoot(found.get(folder))).filter((root) => root !== null));
  const roots = new Set<string>();
  const refused: { refused: TrustedRootRefusal; error?: unknown }[] = [];
  for (const folder of folders) {
    const entry = found.get(folder);
    if (entry === undefined) throw new Error('One trust root is due for each trusted folder');
    if ('unreadable' in entry) refused.push({ refused: 'unreadable', error: entry.unreadable });
    else if (!('root' in entry)) refused.push({ refused: entry.refused });
    else if (entry.linkedWorktree && declinedRoots.has(entry.root)) refused.push({ refused: 'worktree_of_declined_repository' });
    else roots.add(entry.root);
  }
  return { roots: [...roots], refused };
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
     in, and the write wasn't asked to make it. Claude Code makes the file at
     its first start. */
  | { readonly kind: 'skipped'; readonly reason: 'missing' }
  /* The file couldn't be read, is no JSON object, or is reached through a
     link. Nothing is written over a file that couldn't be read. */
  | { readonly kind: 'skipped'; readonly reason: 'unreadable' }
  /* Another writer held the lock past TRUST_LOCK_WAIT_MS. */
  | { readonly kind: 'skipped'; readonly reason: 'lock_busy' }
  /* The lock couldn't be made for another reason than another writer
     holding it, as a config folder that is read-only or denies access. */
  | { readonly kind: 'skipped'; readonly reason: 'lock_failed' }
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
  /* Gives `from`'s file the new name `to` too, and fails when `to` is
     there, so a file made this way never replaces one. */
  readonly link: (from: string, to: string) => Promise<void>;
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
  link,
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
   TRUST_LOCK_WAIT_MS while another writer holds it (`busy` after that). Any
   other failure to make the lock answers `failed` at once. It never removes
   a lock another writer holds, however old: Claude Code's lock library reads
   a removed lock as compromised. */
async function takeLock(lockPath: string, deps: TrustWriteDeps): Promise<'taken' | 'busy' | 'failed'> {
  const until = deps.now() + TRUST_LOCK_WAIT_MS;
  for (;;) {
    try {
      await deps.lock(lockPath);
      return 'taken';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_lock_failed', error);
        return 'failed';
      }
      if (deps.now() >= until) return 'busy';
    }
    await deps.sleep(TRUST_LOCK_POLL_MS);
  }
}

/* A new config file holding only Claude Code's trust of each of `roots`,
   made beside `configFile` and given its name with a link, so it never
   replaces a file another writer made meanwhile. Its mode is 0600, as
   Claude Code keeps the file. */
async function createConfig(configFile: string, roots: readonly string[], deps: TrustWriteDeps): Promise<boolean> {
  const projects = Object.fromEntries(roots.map((root) => [root, { hasTrustDialogAccepted: true }]));
  const temporary = `${configFile}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    await deps.writeNew(temporary, JSON.stringify({ projects }, null, 2), 0o600);
    await deps.link(temporary, configFile);
    return true;
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_write_failed', error);
    return false;
  } finally {
    await deps.remove(temporary).catch(() => {});
  }
}

/* Whether Cowork records Claude Code's lasting trust on `platform`: not on
   Windows, where the spelling of Claude Code's project keys is unverified. */
export function recordsClaudeTrustOn(platform: NodeJS.Platform): boolean {
  return platform !== 'win32';
}

export interface TrustWriteOptions {
  /* Make the config file, holding only `projects`, when it isn't there: for
     a config folder only Cowork's tabs use, whose first Claude Code start
     would otherwise find no trust. */
  readonly createMissing?: boolean;
}

/* Sets `projects[root].hasTrustDialogAccepted` to true in `configFile` for
   each of `roots`, and changes nothing else in the file. It reads the file
   again under Claude Code's lock, writes a new file beside it with the same
   mode and renames it into place, then reads the keys back. A missing file
   is made under the lock only with `createMissing`. */
export async function recordClaudeTrust(
  configFile: string, roots: readonly string[], deps: TrustWriteDeps = diskTrustWrites, options: TrustWriteOptions = {},
): Promise<TrustWrite> {
  if (!recordsClaudeTrustOn(deps.platform)) return { kind: 'skipped', reason: 'platform' };
  const create = options.createMissing === true;
  const before = await readProjects(configFile, deps.files);
  if (before.kind === 'unreadable' || (before.kind === 'missing' && !create)) return { kind: 'skipped', reason: before.kind };
  const missing = [...new Set(roots)].filter((root) => before.kind === 'missing' || !ownEntryTrusted(before.projects, root));
  if (missing.length === 0) return { kind: 'already' };
  const lockPath = `${configFile}.lock`;
  const lock = await takeLock(lockPath, deps);
  if (lock !== 'taken') return { kind: 'skipped', reason: lock === 'busy' ? 'lock_busy' : 'lock_failed' };
  try {
    const read = await readProjects(configFile, deps.files);
    if (read.kind === 'missing' && create) {
      if (!await createConfig(configFile, missing, deps)) return { kind: 'skipped', reason: 'write_failed' };
    } else {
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
   as the config file `configFile` records it, from their trustRoot answers
   in `found` (findTrustRoots). null when that file couldn't be read. A
   folder whose root is a repository's main checkout at another path, as a
   linked worktree's, or a checkout reached through a link or spelled in
   another case, names that checkout as `root`, the repository its trust
   covers. A folder outside any repository names no root: its root is the
   same folder with its links resolved. A folder inside a repository whose
   main checkout Claude Code trusts is trusted, as Claude Code starts with
   no prompt for it. Any other folder with no root Claude Code keys trust on
   says why. It throws the first folder's read error that `found` kept. */
export async function claudeTrustReadings(
  folders: readonly string[], found: ReadonlyMap<string, FoundRoot>, configFile: string, files: ConfigFiles = diskConfigFiles,
): Promise<ClaudeTrustReading[] | null> {
  const entries = folders.map((folder) => {
    const entry = found.get(folder);
    if (entry === undefined) throw new Error('One trust root is due for each folder read');
    if ('unreadable' in entry) throw entry.unreadable;
    return entry;
  });
  const read = await readProjects(configFile, files);
  if (read.kind === 'unreadable') return null;
  const projects = read.kind === 'read' ? read.projects : {};
  return entries.map((entry, at): ClaudeTrustReading => {
    if ('root' in entry) {
      const kind = rootTrusted(projects, entry) ? 'trusted' : 'not_trusted';
      return entry.repository && entry.root !== folders[at] ? { kind, root: entry.root } : { kind };
    }
    if (entry.refused !== 'inside_repository') return { kind: 'no_root', refused: entry.refused };
    if (entry.repositoryRoot !== null && ownEntryTrusted(projects, entry.repositoryRoot)) return { kind: 'trusted' };
    return { kind: 'no_root', refused: 'inside_repository', inside: entry.inside };
  });
}

/* claudeTrustReadings of `folders`, each read once, all at once. */
export async function readClaudeTrustFolders(
  folders: readonly string[], configFile: string, deps: TrustRootDeps & { readonly files?: ConfigFiles },
): Promise<ClaudeTrustReading[] | null> {
  return claudeTrustReadings(folders, await findTrustRoots(folders, deps), configFile, deps.files);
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
   question answers a folder with a root and a target the person hasn't
   declined (`trust`, the launch answer's claude_trust): a declined folder
   the launch still passes is the working one, which Claude Code asks about
   in the tab, and a Save there would start the agent again into the same
   prompt. A folder with no root gets no lasting trust, so only the tab
   answers it, and one inside a repository names that checkout's folder as
   `inside`. On `platform`, where Cowork records no lasting trust
   (recordsClaudeTrustOn), the question answers no folder, for the same
   reason. Each name is the folder's last part: a launch holds no resource's
   name. null when a folder whose target is its path is longer than a target
   may be, so no list goes rather than one the sidecar refuses. */
export function trustWaitFolders(
  input: TrustWaitInput & {
    readonly readings: readonly ClaudeTrustReading[];
    readonly platform: NodeJS.Platform;
    /* The launch answer's claude_trust, no answers when absent. */
    readonly trust?: ClaudeTrust;
  },
): ClaudeTrustWaitFolder[] | null {
  const order = trustWaitOrder(input);
  if (input.readings.length !== order.length) throw new Error('One trust reading is due for each folder of the launch');
  const libraryFolders = new Set(input.libraryFolders);
  const trust = input.trust ?? NO_CLAUDE_TRUST;
  const declinedResources = new Set(trust.declined_resources);
  const declinedFolders = new Set(trust.declined_folders);
  const records = recordsClaudeTrustOn(input.platform);
  const waiting: ClaudeTrustWaitFolder[] = [];
  for (const [at, folder] of order.entries()) {
    const reading = input.readings[at];
    if (reading.kind === 'trusted') continue;
    const worktree = at < input.worktrees.length ? input.worktrees[at] : null;
    const target = worktree === null ? folder : worktree.resourceId;
    if ((worktree === null || target === null) && folder.length > CLAUDE_TRUST_TARGET_MAX_CHARS) return null;
    const declined = worktree === null ? declinedFolders.has(folder) : target !== null && declinedResources.has(target);
    waiting.push({
      kind: worktree === null ? 'extra_folder' : 'repository',
      target: target ?? folder,
      name: lastPart(folder),
      folder,
      library: libraryFolders.has(folder),
      working: at === 0,
      answerable: records && reading.kind === 'not_trusted' && target !== null && !declined,
      ...(reading.kind === 'no_root' && reading.refused === 'inside_repository' ? { inside: reading.inside } : {}),
    });
  }
  return waiting.slice(0, CLAUDE_TRUST_WAIT_FOLDERS_MAX);
}
