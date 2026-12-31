// Per-task git worktree isolation for Claude Code tasks (ENG-1656 follow-up).
// Projects aren't git repos by default — cowork-server never runs `git init`
// anywhere (they're plain managed folders under ~/.cowork/projects/<name>/).
// Worktrees require a real repo with at least one commit to branch from, so
// the first time a repo needs a task worktree, this bootstraps one: `git
// init -b main`, a .gitignore covering the tool-owned dirs that shouldn't be
// versioned, and an initial commit. From then on every Claude Code task in
// that repo gets its own worktree under `<repo>/.claude-mindshub/tasks/
// <taskId>/` — a real, independent checkout on its own branch, so two
// concurrent tasks can never step on each other's uncommitted edits.
//
// Deliberately NOT `<repo>/.claude/` — this app's own `.claude/` (used
// elsewhere in this very monorepo, e.g. a `worktrees/` dir of its own)
// is Claude Code's real per-project state directory; reusing that name
// for our own tool-owned folder would collide with it. Everything
// MindsHub/coding-mode-owned lives under the one `.claude-mindshub/`
// directory instead — the CLI's config dir (`.claude-mindshub/config/`,
// set as CLAUDE_CONFIG_DIR by coding-terminal.ts) and task worktrees
// (`.claude-mindshub/tasks/<taskId>/`) side by side.
//
// Deliberately keyed by `repoPath`, not "the project" — a project that later
// links external sub-repos can call ensureTaskWorktree/removeTaskWorktree
// once per sub-repo for the same taskId; nothing here assumes there's only
// one repo per project.
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import {
  ChangedWhileChecked,
  CheckIncomplete,
  PrivateFolderError,
  checkPrivateEntries,
  checkPrivateTreeOnce,
  checkTaskCheckout,
  pinPrivateDir,
  privateTreeMarkers,
  restrictToOwnerOnWindows,
  repairCommand,
  shownInOneLine,
  type OwnerVerdict,
  type PlatformOption,
} from './private-files';

import { sanitizedParentEnv } from './agent-env';

export const MINDSHUB_DIRNAME = '.claude-mindshub';
const TASKS_SUBDIR = 'tasks';
const CONFIG_SUBDIR = 'config';

/* What Cowork reads and writes inside `.claude-mindshub`: the CLI's config
 * (transcripts included) and the task worktrees. */
const MINDSHUB_ENTRIES = [CONFIG_SUBDIR, TASKS_SUBDIR];

// `.anton/` (project memory/artifacts) and `skills/` (symlinks into the global skills store) are both
// live, harness-shared state — never git-tracked, so `ensureSharedLinks`
// below can point each worktree back at the one real copy instead of a
// frozen snapshot from whenever the repo happened to be initialized.
const SHARED_DIRS = ['.anton', 'skills'];
const GITIGNORE_ENTRIES = ['.anton/', 'skills/', `${MINDSHUB_DIRNAME}/`];

// Windows caps paths at 260 characters unless Git opts in, and deep
// dependency trees in a task worktree routinely exceed that. Passed per
// command so the user's repo and global config are left untouched.
function platformConfigArgs(): string[] {
  return process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
}

/* The repository's hooks run with this environment, and the agent can write
   them, so it leaves out this app's and its server's COWORK_* and MINDSHUB_*
   variables (sanitizedParentEnv in agent-env.ts). */
function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', [...platformConfigArgs(), ...args], { cwd, env: sanitizedParentEnv() }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

async function isGitRepo(repoPath: string): Promise<boolean> {
  try {
    await git(['rev-parse', '--is-inside-work-tree'], repoPath);
    return true;
  } catch {
    return false;
  }
}

/** Add any missing entries to the repo's .gitignore, preserving whatever's
 *  already there (a project may already have its own real .gitignore). */
function ensureGitignoreEntries(repoPath: string): void {
  const gitignorePath = path.join(repoPath, '.gitignore');
  let existing = '';
  try {
    existing = fs.readFileSync(gitignorePath, 'utf8');
  } catch { /* no .gitignore yet */ }
  const lines = existing.split('\n').map((l) => l.trim());
  const have = new Set(lines.filter(Boolean));
  const missing = GITIGNORE_ENTRIES.filter((e) => !have.has(e));
  if (missing.length === 0) return;
  const next = existing.length && !existing.endsWith('\n') ? `${existing}\n` : existing;
  fs.writeFileSync(gitignorePath, `${next}${missing.join('\n')}\n`);
}

/* `beforeFirstCommit` runs before a project that is no repository yet gets its
 * first commit, which takes in every file the project holds, and so the
 * Claude Code settings the task's checkout is made from. */
async function ensureRepo(repoPath: string, beforeFirstCommit: () => Promise<void>): Promise<void> {
  if (await isGitRepo(repoPath)) {
    ensureGitignoreEntries(repoPath);
    return;
  }
  await beforeFirstCommit();
  await git(['init', '-b', 'main'], repoPath);
  ensureGitignoreEntries(repoPath);
  await git(['add', '-A'], repoPath);
  // --allow-empty: the whole repo may be covered by .gitignore (e.g. a
  // brand-new project with nothing in it yet) — HEAD still needs to exist
  // for `git worktree add -b` to have something to branch from.
  await git(['commit', '--allow-empty', '-m', 'Initial commit (auto-created for Claude Code task isolation)'], repoPath);
}

function tasksDir(repoPath: string): string {
  return path.join(repoPath, MINDSHUB_DIRNAME, TASKS_SUBDIR);
}

function taskWorktreePath(repoPath: string, taskId: string): string {
  return path.join(tasksDir(repoPath), taskId);
}

function taskBranchName(taskId: string): string {
  return `claude/${taskId}`;
}

/** Symlink `.anton/` and `skills/` from the worktree back to the real
 *  (project-level) directories, so a Claude Code task sees the exact same
 *  live project memory and skills Anton does — not a git snapshot
 *  frozen at whenever the repo was first initialized. Idempotent and
 *  best-effort: skips a dir that doesn't exist yet in the repo (e.g. no
 *  harness has ever run there) and leaves anything already at the link
 *  path alone rather than overwriting it. */
function ensureSharedLinks(repoPath: string, worktreePath: string): void {
  for (const dir of SHARED_DIRS) {
    const target = path.join(repoPath, dir);
    const linkPath = path.join(worktreePath, dir);
    if (!fs.existsSync(target)) continue;
    try {
      fs.lstatSync(linkPath);
      continue; // something's already there (a prior link, most likely)
    } catch { /* nothing at linkPath yet — fall through and create it */ }
    try {
      fs.symlinkSync(target, linkPath, 'dir');
    } catch { /* best-effort — worst case the task just doesn't see it */ }
  }
}

export interface TaskWorktree {
  path: string;
  /** false when this worktree already existed — the task is reconnecting
   *  after its process died, not starting for the first time. */
  isNew: boolean;
}

/** A Git failure permits running in the project. A privacy failure must
 * reach the terminal before it seeds config or launches Claude there. */
export class PrivateWorkspaceError extends Error {}

/* What the terminal shows when a check could not look at every entry: the
 * folder, what failed, and to try again. A check below config that only could
 * not write its marker is no such failure. Another account may have named
 * the entry that failed, so each entry shows in one line. */
function treeCheckMessage(repoPath: string, { folder, failure }: CheckIncomplete): string {
  const named = (entry: string) => shownInOneLine(path.relative(repoPath, entry) || entry);
  const checked = path.relative(repoPath, folder) === '' ? 'the project folder' : `the project’s ${named(folder)}`;
  const lead = `Cowork could not finish checking what is inside ${checked}, so it can’t tell whether another account put something there`;
  switch (failure.kind) {
    case 'owners':
      return failure.timedOut
        ? `${lead}: Windows ran past the time limit while it reported who owns each entry. Try again.`
        : `${lead}: Windows could not report who owns each entry. Try again.`;
    case 'entry': {
      const code = failure.code === null ? '' : ` (${failure.code})`;
      return `${lead}: it could not check ${named(failure.entry)}${code}. Try again, and if this keeps happening, check that you can open ${named(failure.entry)}.`;
    }
  }
}

/* Whether `err` says the user can't write the project: a read-only filesystem
 * anywhere, a check below config stopped by one, or a mkdir the project
 * refuses. Code mode writes its `.claude-mindshub` there before anything else. */
function cannotWriteProject(err: unknown): boolean {
  if (err instanceof CheckIncomplete) return err.failure.kind === 'entry' && err.failure.code === 'EROFS';
  const { code, syscall } = (err ?? {}) as NodeJS.ErrnoException;
  return code === 'EROFS' || ((code === 'EACCES' || code === 'EPERM') && syscall === 'mkdir');
}

/* What the terminal shows for a refusal that names no entry of its own: the
 * user can't write the project, the check could not finish, or an entry
 * changed while it was checked. A read-only project is named before an
 * unfinished check, since trying again can't help there. Null for any other
 * error. */
function causeMessage(repoPath: string, err: unknown): string | null {
  if (cannotWriteProject(err)) {
    return 'Code mode needs to write a .claude-mindshub folder in this project, and you can’t write to the project. Open a copy of the project that you can write to, or get write access to it, then try again.';
  }
  if (err instanceof CheckIncomplete) return treeCheckMessage(repoPath, err);
  if (err instanceof ChangedWhileChecked) {
    return `The project’s ${shownInOneLine(path.relative(repoPath, err.entry) || err.entry)} changed while Cowork checked it, so Cowork stopped before starting the task. Try again.`;
  }
  return null;
}

/* What the terminal shows, after a refusal for another account's FUSE mount,
 * where making the name not made yet at the path `missing` lets the check
 * go on (`PrivateFolderError.missing`): the project's `.claude-mindshub` by
 * that name, any other folder by its full path, and the command with the
 * path as one word for the shell. */
function makeItInstead(missing: string | undefined): string {
  if (missing === undefined) return '';
  const shown = shownInOneLine(missing);
  const what = path.basename(missing) === MINDSHUB_DIRNAME ? `the project’s ${MINDSHUB_DIRNAME}` : shown;
  return ` If ${what} isn’t there yet, make it${repairCommand('mkdir -m 700', missing)} and try again instead.`;
}

/* What the terminal shows when the folder can't be made private: which case it
 * is, the entry it names, and what to do about it. */
function privateWorkspaceMessage(repoPath: string, err: unknown): string {
  const cause = causeMessage(repoPath, err);
  if (cause !== null) return cause;
  if (!(err instanceof PrivateFolderError)) {
    return 'Cowork could not make the project’s .claude-mindshub folder private to you. Check that you can change that folder’s permissions, then try again.';
  }
  // A name another account chose can hold a newline, so each shows in one line, as PrivateFolderError's own message shows it.
  const entry = shownInOneLine(path.relative(repoPath, err.entry) || err.entry);
  switch (err.refusal) {
    case 'not-a-folder':
      return `The project’s ${entry} is not a folder, and Cowork keeps its private files only in a folder. Remove it so Cowork can make a private folder there.`;
    case 'link':
      return `The project’s ${entry} is a link, and Cowork keeps its private files only in a real folder. Remove the link so Cowork can make a private folder there.`;
    case 'foreign-link':
      return `The project’s ${entry} is a link that belongs to another account, or that points at nothing or at something another account owns. Remove the link so Cowork can make a private folder there.`;
    case 'dangling-link':
      return `The project’s ${entry} is a link that points at nothing, where another account could later put what it points at. Remove the link so Cowork can make a private folder there.`;
    // A delete can't clear the top of another account's FUSE mount (`NamedEntries.mounts`).
    case 'others-fuse-mount':
      return `Another account’s FUSE mount at ${shownInOneLine(err.entry)} sits at, above or inside the project’s ${MINDSHUB_DIRNAME}, or beside it in a folder whose listing doesn’t show Cowork that the way there doesn’t lead onto it, so that account’s program would answer what Cowork reads there and get what it writes. Neither a delete nor a chown changes a mount: unmount it${repairCommand('sudo umount', err.entry)}, or ask an administrator to, then try again.${makeItInstead(err.missing)}`;
    // On Linux, a check could not read the mount table, so it can't tell whether such a mount sits there (`MountTableUnread`).
    case 'mount-table-unread':
      return `Cowork could not read the mount table (/proc/self/mountinfo) to check that no other account’s FUSE mount sits at, above or inside the project’s ${MINDSHUB_DIRNAME}, so it won’t start the task. Try again.`;
    case 'another-owner':
      return `The project’s ${entry} belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`;
    case 'owner-unreadable':
      return `Windows would not show Cowork who owns the project’s ${entry}, so it may belong to another account on this computer. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`;
    case 'unlistable':
      return `Cowork can’t open the project’s ${entry} to check what is inside it, so it can’t tell whether another account put something there. Give yourself permission to open that folder, or remove it, then try again.`;
    case 'access-list':
      return `Windows could not give the project’s ${entry} an access list that admits only you. Check that you can change its permissions, then try again.`;
    case 'constrained-language':
      return `Windows reports Everyone as the owner of the project’s ${entry}, or could not give it an access list that admits only you, and PowerShell’s Constrained Language mode on this computer keeps Cowork from checking whether that drive keeps access lists at all, as FAT and exFAT drives don’t. Move the project to an NTFS drive, or check that you can change that folder’s permissions, then try again.`;
    case 'writable-outside-checkout':
      return `The project’s ${entry} is a link to a folder outside the task’s checkout that other accounts on this computer can write. Remove the link, or take group and other write access off that folder (chmod go-w), then try again.`;
    case 'shared-settings-file':
      return `The project’s ${entry} has multiple hard links. Use a private copy of this file, then try again.`;
    // Refusals of a Cowork home, which already say what to do.
    case 'external-link-unchecked':
    case 'another-owner-in-home':
    case 'cannot-remove-shared-folder':
    case 'tool-environment-unchecked':
      return `${err.message}.`;
  }
}

// Keep each project's pin, repair, walk and publication together. A later
// task must recheck even if its predecessor failed partway through.
const pendingChecks = new Map<string, Promise<{ ownershipRecorded: boolean }>>();

async function ensurePrivateMindshubDir(repoPath: string, options: PlatformOption): Promise<{ ownershipRecorded: boolean }> {
  const absolute = path.resolve(repoPath);
  const key = (options.platform ?? process.platform) === 'win32' ? absolute.toLowerCase() : absolute;
  const previous = pendingChecks.get(key);
  const check = () => checkMindshubDir(repoPath, options);
  const pending = previous ? previous.then(check, check) : check();
  pendingChecks.set(key, pending);
  try {
    return await pending;
  } finally {
    if (pendingChecks.get(key) === pending) pendingChecks.delete(key);
  }
}

/* Makes `.claude-mindshub` private and checks what is inside, and resolves to
 * whether its filesystem records owners (`PinnedFolder.ownershipRecorded`). */
async function checkMindshubDir(repoPath: string, options: PlatformOption): Promise<{ ownershipRecorded: boolean }> {
  const dir = path.join(repoPath, MINDSHUB_DIRNAME);
  const config = path.join(dir, CONFIG_SUBDIR);
  try {
    let { ownershipRecorded, closedThisRun } = pinPrivateDir(dir, { ...options, allowHomeLink: false });
    let recordChecked: (() => void) | undefined;
    let markerOwners: ReadonlyMap<string, OwnerVerdict> = new Map();
    if ((options.platform ?? process.platform) === 'win32') {
      const before = fs.lstatSync(dir, { bigint: true });
      /* The check's marker owners are read with config's and tasks', so the
       * check below needs no owner read of its own once its marker exists. */
      const listed = await restrictToOwnerOnWindows(dir, { ...options, entries: MINDSHUB_ENTRIES, alsoRead: privateTreeMarkers(config), verifyList: true, deferMarker: true });
      const after = fs.lstatSync(dir, { bigint: true });
      if (!after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) throw new ChangedWhileChecked(dir);
      ({ ownershipRecorded, closedThisRun } = listed);
      markerOwners = listed.ownersAfterList;
      recordChecked = listed.recordChecked;
    }
    await checkPrivateEntries(dir, MINDSHUB_ENTRIES, { ...options, ownershipRecorded });
    if ((options.platform ?? process.platform) !== 'win32') {
      for (const name of MINDSHUB_ENTRIES) {
        const entry = path.join(dir, name);
        if (fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) throw new PrivateFolderError('link', entry);
      }
      const pinned = pinPrivateDir(config, { ...options, allowHomeLink: false, config: true });
      closedThisRun ||= pinned.closedThisRun;
    }
    /* Runs again at the next task until it finishes. A check that can't
     * finish refuses the task, so another account can stop a task but never
     * let one through. One that checked every entry but could not write its
     * marker lets the task go on, and runs again at the next task. A task that
     * had to close the folder again, as the first task after the upgrade does
     * or one after inheritance or a mode came back, checks every entry again,
     * whatever marker an earlier task left. */
    const tree = await checkPrivateTreeOnce(config, { ...options, ownershipRecorded, closedThisRun, markerOwners });
    if (tree.kind === 'refused') throw new PrivateFolderError(tree.refusal, tree.entry, tree.named === undefined ? undefined : { named: tree.named });
    if (tree.kind === 'incomplete' && tree.failure.kind !== 'marker') throw new CheckIncomplete(config, tree.failure);
    if (tree.kind !== 'incomplete') recordChecked?.();
    return { ownershipRecorded };
  } catch (err) {
    diagnostic("main.coding-workspace", "WARNING", "coding_workspace_could_not_make_the_mindshub_folder_private", '[coding-workspace] could not make the .claude-mindshub folder private', err);
    throw new PrivateWorkspaceError(privateWorkspaceMessage(repoPath, err));
  }
}

/* The folder Cowork would start Claude Code in, marked trusted, when an entry
 * its Claude Code settings hang on is refused: an earlier task's checkout, or
 * the project itself when no checkout can be made. */
type TrustedFolder = 'checkout' | 'project';

const TRUSTED_FOLDER: Record<TrustedFolder, { why: string; unchecked: string }> = {
  checkout: {
    why: 'and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it',
    unchecked: `Cowork could not check the task’s checkout in the project’s ${path.join(MINDSHUB_DIRNAME, TASKS_SUBDIR)}, so it won’t start the task in it. Try again.`,
  },
  project: {
    why: 'and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there',
    unchecked: 'Cowork could not check the Claude Code settings in the project itself, which Claude Code would start in or the task’s checkout would be made from, so it won’t start the task. Try again.',
  },
};

/* What the terminal shows when Claude Code can't start, trusted, in `place`:
 * Claude Code would run what the refused entry says, as the user. */
function checkoutMessage(repoPath: string, err: unknown, place: TrustedFolder): string {
  const cause = causeMessage(repoPath, err);
  if (cause !== null) return cause;
  const { why, unchecked } = TRUSTED_FOLDER[place];
  if (!(err instanceof PrivateFolderError)) return unchecked;
  const relative = shownInOneLine(path.relative(repoPath, err.entry));
  const subject = relative === '' ? 'The project folder' : `The project’s ${relative}`;
  switch (err.refusal) {
    case 'link':
      return `${subject} is a link, ${why}. Remove the link, then try again.`;
    case 'foreign-link':
      return `${subject} is a link that belongs to another account, or that points at nothing or at something another account owns, ${why}. Remove the link, then try again.`;
    case 'dangling-link':
      return `${subject} is a link that points at nothing, where another account that can write there could put its own file, ${why}. Remove the link, or make what it points at, then try again.`;
    case 'another-owner':
      return relative === ''
        ? `${subject} belongs to another account on this computer, ${why}. Open a copy of the project that you own, then try again.`
        : `${subject} belongs to another account on this computer, ${why}. Remove it, or ask that account or an administrator to, then try again.`;
    case 'owner-unreadable':
      return `Windows would not show Cowork who owns ${relative === '' ? 'the project folder' : `the project’s ${relative}`}, so it may belong to another account on this computer, ${why}. Remove it, or ask that account or an administrator to, then try again.`;
    case 'unlistable':
      return `Cowork can’t open ${relative === '' ? 'the project folder' : `the project’s ${relative}`} to check what is inside it, ${why}. Give yourself permission to open that folder, or remove it, then try again.`;
    case 'not-a-folder':
      return `${subject} is not a folder, so Cowork can’t start the task in it. Remove it, then try again.`;
    case 'writable-outside-checkout':
      return `${subject} reaches, through a link, a folder outside the checkout that other accounts on this computer can write, ${why}. Remove the link, or take group and other write access off that folder (chmod go-w), then try again.`;
    default:
      return privateWorkspaceMessage(repoPath, err);
  }
}

/* An earlier task's checkout is used again only when it passes
 * `checkTaskCheckout`. */
async function reusableCheckout(repoPath: string, worktreePath: string, options: PlatformOption & { ownershipRecorded: boolean }): Promise<boolean> {
  try {
    return (await checkTaskCheckout(worktreePath, options)) === 'reusable';
  } catch (err) {
    diagnostic("main.coding-workspace", "WARNING", "coding_workspace_refused_a_task_checkout_from_an_earlier_task", '[coding-workspace] refused a task checkout an earlier task left', err);
    throw new PrivateWorkspaceError(checkoutMessage(repoPath, err, 'checkout'));
  }
}

/* When no checkout can be made, the caller starts Claude Code in the project
 * itself and marks it trusted, so the project must pass the rules an earlier
 * task's checkout passes (`checkTaskCheckout`): it is a folder the user owns,
 * and `.claude`, everything below it and `.mcp.json` are the user's. A link
 * there that points at nothing is refused too, and no folder's mode changes
 * (`TaskCheckoutOptions.projectItself`). It is checked by its real path, the
 * one the trust names. Otherwise this rejects with a `PrivateWorkspaceError`
 * that names the entry. */
async function refuseUntrustedProject(repoPath: string, options: PlatformOption & { ownershipRecorded: boolean }): Promise<void> {
  let real = repoPath;
  try {
    real = fs.realpathSync(repoPath);
    await checkTaskCheckout(real, { ...options, projectItself: true });
  } catch (err) {
    diagnostic("main.coding-workspace", "WARNING", "coding_workspace_refused_to_start_claude_code_in_the_project_itself", '[coding-workspace] refused to start Claude Code in the project itself, which it would mark trusted', err);
    throw new PrivateWorkspaceError(checkoutMessage(real, err, 'project'));
  }
}

/** Get (or lazily create) the worktree for a task in a given repo, inside a
 *  `.claude-mindshub` made owner-only first, before any git step can fail. An
 *  earlier task's worktree is reused only when it and the Claude Code
 *  settings in it are the user's (`checkTaskCheckout`); otherwise it rejects
 *  with a `PrivateWorkspaceError` that names the entry. A git failure rejects,
 *  and the caller falls back to running directly in `repoPath` (logged by the
 *  caller, not here), with the project marked trusted, so a git failure
 *  rejects with the git error only once the project passes the same rules
 *  (`refuseUntrustedProject`). So does a project that is no repository yet,
 *  before its first commit takes in the files another account may have put
 *  in it, which the new checkout would then hold as the user's. `platform` is
 *  a parameter only so tests can run the Windows access list on any machine. */
export async function ensureTaskWorktree(
  repoPath: string,
  taskId: string,
  options: PlatformOption = {},
): Promise<TaskWorktree> {
  const { ownershipRecorded } = await ensurePrivateMindshubDir(repoPath, options);
  const worktreePath = taskWorktreePath(repoPath, taskId);
  if (await reusableCheckout(repoPath, worktreePath, { ...options, ownershipRecorded })) {
    ensureSharedLinks(repoPath, worktreePath);
    return { path: worktreePath, isNew: false };
  }
  const projectFitsTrust = () => refuseUntrustedProject(repoPath, { ...options, ownershipRecorded });
  try {
    await ensureRepo(repoPath, projectFitsTrust);
    fs.mkdirSync(tasksDir(repoPath), { recursive: true, mode: 0o700 });
    await git(['worktree', 'add', worktreePath, '-b', taskBranchName(taskId), 'main'], repoPath);
  } catch (err) {
    if (!(err instanceof PrivateWorkspaceError)) await projectFitsTrust();
    throw err;
  }
  // A checkout can introduce tracked settings and links absent from the project.
  if (!(await reusableCheckout(repoPath, worktreePath, { ...options, ownershipRecorded }))) {
    throw new PrivateWorkspaceError(TRUSTED_FOLDER.checkout.unchecked);
  }
  ensureSharedLinks(repoPath, worktreePath);
  return { path: worktreePath, isNew: true };
}

/** Remove a task's worktree and its branch. Best-effort: if git doesn't
 *  know about the worktree (e.g. the repo was deleted/moved), falls back
 *  to a plain recursive delete so a stale directory doesn't linger. */
export async function removeTaskWorktree(repoPath: string, taskId: string): Promise<void> {
  const worktreePath = taskWorktreePath(repoPath, taskId);
  try {
    await git(['worktree', 'remove', worktreePath, '--force'], repoPath);
  } catch {
    try { fs.rmSync(worktreePath, { recursive: true, force: true }); } catch { /* already gone */ }
  }
  try {
    await git(['branch', '-D', taskBranchName(taskId)], repoPath);
  } catch { /* branch already gone, or repo itself is gone */ }
}
