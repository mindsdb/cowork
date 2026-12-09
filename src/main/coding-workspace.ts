/*
 * A saved Claude Code task's folder in its project. Earlier builds gave each
 * task its own git worktree under `<project>/.claude-mindshub/tasks/<taskId>/`,
 * on the branch `claude/<taskId>`, and kept Claude Code's config for the
 * project in `<project>/.claude-mindshub/config/`. Cowork creates none of these
 * any more, and writes nothing into the project. This module finds a task's
 * worktree for a relaunch (coding-terminal.ts), lists the work a delete would
 * lose, tells what appeared since the user confirmed that list, and removes the
 * worktree and its branch once the task is deleted. It also names the
 * repository a project folder belongs to, so the removals of two projects in
 * one repository can run one at a time.
 *
 * Every path under `.claude-mindshub` is checked one name at a time, and a link
 * anywhere on the way is refused: a repository can commit `.claude-mindshub`
 * as a link, for example to `..`, and every path built under it would then land
 * outside the project.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { sanitizedParentEnv } from './agent-env';

export const MINDSHUB_DIRNAME = '.claude-mindshub';
const TASKS_SUBDIR = 'tasks';
const LEGACY_CONFIG_SUBDIR = 'config';

/* The links earlier builds put at the root of each worktree, back to the
   project's own folders of the same name. Git lists them as untracked, since a
   `.gitignore` entry ending in "/" matches only a directory, never a link. */
const SHARED_LINKS = ['.anton', 'skills'];

const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const UNHELD_COMMITS_SHOWN = 20;

/* Why Cowork won't use a task folder. The renderer translates each one by
   this code, with the path or task id its sentence names. */
export type TaskFolderRefusal = 'link' | 'missingProject' | 'notAFolder' | 'badTaskId' | 'badProjectPath';

/* A task folder Cowork won't use: a link on the way, a missing project, a
   project path that isn't a full path, or a task id that isn't a plain folder
   name. Its message is the English sentence, and `path` is the path or task
   id that sentence names. */
export class TaskFolderRefused extends Error {
  constructor(readonly code: TaskFolderRefusal, readonly path: string, message: string) {
    super(message);
    this.name = 'TaskFolderRefused';
  }
}

/* A task folder git doesn't treat as a worktree. Inside it, git answers for
   the repository around it, whose .gitignore hides the folder, so its
   "nothing changed" would say nothing about the files a delete removes. Its
   message is the English sentence, and `path` is the folder. */
export class TaskFolderNotAWorktree extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
    this.name = 'TaskFolderNotAWorktree';
  }
}

export type TaskRemovalStep = 'worktree' | 'branch';

/* What the renderer translates a stopped removal by. 'gitFailed' carries
   git's own message as `detail`, 'branchHasUnheldCommits' says the branch
   stayed because it holds `count` commits that no other branch holds, and
   'notAWorktree' names the folder as `path`. A failure with no code carries
   the file system's message as `detail`. */
export interface TaskRemovalDetails {
  readonly code?: 'gitFailed' | 'branchHasUnheldCommits' | 'notAWorktree';
  readonly count?: number;
  readonly detail?: string;
  readonly path?: string;
}

/* A removal that stopped at `step`. At 'worktree', the worktree folder may
   still be there and the branch is; at 'branch', only the branch is left.
   Its message is git's or the file system's own, or the English sentence for
   a branch kept for its commits. */
export class TaskRemovalFailed extends Error {
  constructor(readonly step: TaskRemovalStep, message: string, readonly extra: TaskRemovalDetails = {}) {
    super(message);
    this.name = 'TaskRemovalFailed';
  }
}

export interface TaskRemovalOptions {
  /* Keep claude/<taskId> when it holds a commit that no other local or
     remote-tracking branch holds. A delete the user confirmed under a failed
     check asks for this, since that check named no commit. */
  readonly keepUnheldBranch: boolean;
  /* The ids of the other tasks deleted together with this one. Their
     branches go too, so they don't count as holding a commit. */
  readonly alsoDeleting?: readonly string[];
}

export type TaskFolder =
  /* The task's worktree, under the project's real path. */
  | { readonly kind: 'worktree'; readonly projectPath: string; readonly path: string }
  /* No worktree: the task runs in the project folder itself. */
  | { readonly kind: 'none'; readonly projectPath: string };

export interface UnheldCommit {
  /* Git's short sha, which is the start of the full one. */
  readonly sha: string;
  readonly subject: string;
}

export interface TaskWork {
  /* The worktree folder a delete removes, or null when the task has none. */
  readonly worktree: string | null;
  /* `claude/<taskId>` when that branch exists, which a delete also removes. */
  readonly branch: string | null;
  /* Every path in the worktree that `git status` reports, relative to it. */
  readonly uncommitted: readonly string[];
  /* Every ignored file and folder in the worktree. `git status` leaves them
     out of `uncommitted`, and a delete removes them all the same. A folder
     git ignores as a whole, such as `node_modules/`, is one entry. */
  readonly ignored: readonly string[];
  /* The newest UNHELD_COMMITS_SHOWN of the commits on the task's worktree or
     branch that no other local or remote-tracking branch holds, for the
     prompt to show. unheldCommitCount counts them all. */
  readonly unheldCommits: readonly UnheldCommit[];
  readonly unheldCommitCount: number;
  /* Every one of those commits' full shas, newest first, so a later check
     can tell which commits the user didn't confirm. */
  readonly unheldShas: readonly string[];
  /* The worktree's HEAD and the branch's tip that the commits were counted
     from. */
  readonly head: string | null;
  readonly branchTip: string | null;
}

const NO_WORK: TaskWork = {
  worktree: null,
  branch: null,
  uncommitted: [],
  ignored: [],
  unheldCommits: [],
  unheldCommitCount: 0,
  unheldShas: [],
  head: null,
  branchTip: null,
};

export function taskBranchName(taskId: string): string {
  return `claude/${taskId}`;
}

/* The branches that don't count as holding a commit: the task's own, and
   those of the other tasks deleted with it. An id that isn't a plain task id
   is left out, since a glob character in it would exclude other branches
   too. */
function branchesGoing(taskId: string, alsoDeleting: readonly string[]): string[] {
  return [taskId, ...alsoDeleting.filter((id) => TASK_ID.test(id))].map(taskBranchName);
}

interface GitOptions {
  /* Git's own English messages whatever the user's locale, for a caller that
     matches them. */
  readonly englishMessages?: boolean;
}

/* A git call that failed. `exitCode` is git's exit status, or Node's error
   code, such as 'ENOENT', when git couldn't start. Its message is git's own,
   or Node's when git printed nothing. */
class GitFailed extends Error {
  constructor(readonly exitCode: number | string | null, readonly stderr: string, message: string) {
    super(message);
    this.name = 'GitFailed';
  }
}

/* The repository's hooks run with this environment, and the agent can write
   them, so it leaves out this app's and its server's COWORK_* and MINDSHUB_*
   variables (sanitizedParentEnv in agent-env.ts). --no-optional-locks keeps a
   check from writing the index back: `git status` would otherwise take
   index.lock while the task's agent may be using it, and fire the
   repository's post-index-change hook before the user confirmed anything. */
function git(args: string[], cwd: string, options: GitOptions = {}): Promise<{ stdout: string; stderr: string }> {
  const platformArgs = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  const env = options.englishMessages ? { ...sanitizedParentEnv(), LC_ALL: 'C', LANGUAGE: 'C' } : sanitizedParentEnv();
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', ...platformArgs, ...args], { cwd, env, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new GitFailed(err.code ?? null, stderr, stderr.trim() || err.message));
      else resolve({ stdout, stderr });
    });
  });
}

/* Git's own message for a failed call, or the error's. */
function failureText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).trim();
}

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/* Walks `names` below `root` one at a time. Returns the full path when every
   name exists, or null at the first missing one, and refuses a link anywhere
   on the way. `root` is a real path, so the result stays under it. */
export function pathWithoutLinks(root: string, names: readonly string[]): string | null {
  let current = root;
  for (const name of names) {
    current = path.join(current, name);
    const stat = lstatIfPresent(current);
    if (!stat) return null;
    if (stat.isSymbolicLink()) {
      throw new TaskFolderRefused('link', current, `Cowork won't use ${current}, because it is a link.`);
    }
  }
  return current;
}

/* The project's real path, spelled as the disk spells it, letter case
   included, so it matches what git and Claude Code report for the same
   folder. A relative path would resolve against this app's own working
   directory, so it is refused before anything resolves it. */
export function realProjectPath(projectPath: string): string {
  if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath)) {
    throw new TaskFolderRefused('badProjectPath', String(projectPath), `Cowork can't use "${projectPath}" as a project folder, because it isn't a full path.`);
  }
  let real: string;
  try {
    real = fs.realpathSync.native(projectPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new TaskFolderRefused('missingProject', projectPath, `The project folder ${projectPath} doesn't exist.`);
    }
    throw err;
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new TaskFolderRefused('notAFolder', projectPath, `The project folder ${projectPath} isn't a folder.`);
  }
  return real;
}

function checkTaskId(taskId: string): void {
  if (!TASK_ID.test(taskId)) {
    throw new TaskFolderRefused('badTaskId', taskId, `Cowork can't use the task id "${taskId}" as a folder name.`);
  }
}

/* The task's worktree under the project, if an earlier build made one. */
export function taskFolder(projectPath: string, taskId: string): TaskFolder {
  checkTaskId(taskId);
  const project = realProjectPath(projectPath);
  const worktree = pathWithoutLinks(project, [MINDSHUB_DIRNAME, TASKS_SUBDIR, taskId]);
  if (!worktree) return { kind: 'none', projectPath: project };
  if (!fs.lstatSync(worktree).isDirectory()) {
    throw new TaskFolderRefused('notAFolder', worktree, `Cowork won't use ${worktree}, because it isn't a folder.`);
  }
  return { kind: 'worktree', projectPath: project, path: worktree };
}

/* Where the task's worktree sits, or sat before a delete removed it: the
   real path a relaunch in that worktree runs in. */
export function taskWorktreePath(projectPath: string, taskId: string): string {
  checkTaskId(taskId);
  return path.join(realProjectPath(projectPath), MINDSHUB_DIRNAME, TASKS_SUBDIR, taskId);
}

/* `<project>/.claude-mindshub/config`, where earlier builds pointed Claude
   Code's config, or null when it isn't there. `projectPath` is a real path. */
export function legacyConfigDir(projectPath: string): string | null {
  return pathWithoutLinks(projectPath, [MINDSHUB_DIRNAME, LEGACY_CONFIG_SUBDIR]);
}

/* The match below reads git's English message, which a localized git would
   translate, so this probe alone runs in the C locale. */
async function inGitRepository(dir: string): Promise<boolean> {
  try {
    await git(['rev-parse', '--git-dir'], dir, { englishMessages: true });
    return true;
  } catch (err) {
    if (err instanceof GitFailed && /not a git repository/i.test(err.stderr)) return false;
    throw err;
  }
}

/* The real path of the work tree `dir` belongs to, spelled as the disk spells
   it, or null outside any repository. */
async function worktreeRoot(dir: string): Promise<string | null> {
  if (!(await inGitRepository(dir))) return null;
  const { stdout } = await git(['rev-parse', '--show-toplevel'], dir);
  return fs.realpathSync.native(stdout.trim());
}

/* The real path of the git directory that all work trees of the project's
   repository share, spelled as the disk spells it. The main work tree, each
   linked worktree and every folder inside them give the same key, since they
   share one set of branches, so a caller can run the removals of two projects
   in one repository one at a time. The project's real path is the key when it
   isn't in a repository or git fails, and the path as given when it isn't a
   full path to a folder. */
export async function repositoryKey(projectPath: string): Promise<string> {
  let project: string;
  try {
    project = realProjectPath(projectPath);
  } catch {
    return projectPath;
  }
  try {
    const { stdout } = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], project);
    return fs.realpathSync.native(stdout.trim());
  } catch {
    /* Git fails outside a repository. A git older than 2.31 doesn't know
       --path-format and prints it back on a line of its own, so its answer
       isn't one folder's path, and resolving it fails as well. */
    return project;
  }
}

/* The commit `ref` names, or null when it doesn't exist. */
async function commitAt(repoDir: string, ref: string): Promise<string | null> {
  try {
    const { stdout } = await git(['rev-parse', '--verify', '--quiet', ref], repoDir);
    return stdout.trim();
  } catch (err) {
    // --verify --quiet exits 1, with no message, when the ref doesn't exist.
    if (err instanceof GitFailed && err.exitCode === 1) return null;
    throw err;
  }
}

/* The full shas of the commits `tips` reach that no local branch outside
   `excluded` and no remote-tracking branch holds, newest first. --exclude
   applies to the --branches after it, and "--" keeps a file named like a
   revision from making the range ambiguous. */
async function unheldCommitShas(repoDir: string, tips: readonly string[], excluded: readonly string[]): Promise<string[]> {
  if (tips.length === 0) return [];
  const notHeld = ['--not', ...excluded.map((branch) => `--exclude=${branch}`), '--branches', '--remotes', '--'];
  const { stdout } = await git(['rev-list', ...tips, ...notHeld], repoDir);
  return stdout.split('\n').filter(Boolean);
}

/* Git's short sha and subject for each of `shas`, in the order given. */
async function describeCommits(repoDir: string, shas: readonly string[]): Promise<UnheldCommit[]> {
  if (shas.length === 0) return [];
  const { stdout } = await git(['log', '--no-walk=unsorted', '--format=%h%x09%s', ...shas, '--'], repoDir);
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
}

interface StatusEntry {
  /* The two status columns, such as " M", "R ", "??" or "!!". */
  readonly code: string;
  readonly path: string;
}

/* `git status --porcelain=v1 -z` entries: "XY path", and a rename or copy, in
   either column, carries its source as one more NUL-separated field. */
function parseStatus(stdout: string): StatusEntry[] {
  const fields = stdout.split('\0');
  const entries: StatusEntry[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    entries.push({ code, path: field.slice(3) });
    if (/[RC]/.test(code)) i += 1;
  }
  return entries;
}

/* A link at the worktree's root that reaches the same folder as the project's
   own entry of that name, so removing it loses nothing. Both sides resolve,
   which covers a project whose own `.anton` is itself a link. */
function isCoworkSharedLink(worktree: string, projectPath: string, relative: string): boolean {
  if (!SHARED_LINKS.includes(relative)) return false;
  const link = path.join(worktree, relative);
  if (!lstatIfPresent(link)?.isSymbolicLink()) return false;
  try {
    return fs.realpathSync.native(link) === fs.realpathSync.native(path.join(projectPath, relative));
  } catch {
    // A link whose target is gone is listed, which only asks the user more.
    return false;
  }
}

/* What deleting the task would lose: uncommitted changes and ignored files in
   its worktree, the worktree and branch themselves, and commits that only its
   worktree or branch hold. The branches of the tasks in `alsoDeleting` go in
   the same delete, so they don't count as holding a commit. Throws when git
   can't answer, so a caller never reads a failed check as "nothing to
   lose". */
export async function inspectTaskWork(projectPath: string, taskId: string, alsoDeleting: readonly string[] = []): Promise<TaskWork> {
  const folder = taskFolder(projectPath, taskId);
  const repoDir = folder.kind === 'worktree' ? folder.path : folder.projectPath;
  if (folder.kind === 'worktree') {
    if ((await worktreeRoot(folder.path)) !== folder.path) {
      throw new TaskFolderNotAWorktree(folder.path, `Git doesn't treat ${folder.path} as a worktree, so deleting the task removes that folder and everything in it.`);
    }
  } else if (!(await inGitRepository(repoDir))) {
    return NO_WORK;
  }

  let uncommitted: string[] = [];
  let ignored: string[] = [];
  let head: string | null = null;
  if (folder.kind === 'worktree') {
    const isUsersOwn = (entry: string) => !isCoworkSharedLink(folder.path, folder.projectPath, entry);
    const { stdout: changes } = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], folder.path);
    uncommitted = parseStatus(changes)
      .map((entry) => entry.path)
      .filter(isUsersOwn);
    /* A listing of its own, since --untracked-files=normal shows a folder git
       ignores as a whole as one entry, where the one above lists every
       untracked file on its own. */
    const { stdout: withIgnored } = await git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal'], folder.path);
    ignored = parseStatus(withIgnored)
      .filter((entry) => entry.code === '!!')
      .map((entry) => entry.path)
      .filter(isUsersOwn);
    head = await commitAt(folder.path, 'HEAD');
  }
  const branch = taskBranchName(taskId);
  const branchTip = await commitAt(repoDir, `refs/heads/${branch}`);
  /* The tips are the commits found above, so the commits match head and
     branchTip. */
  const tips = [head, branchTip].filter((tip): tip is string => tip !== null);
  const unheldShas = await unheldCommitShas(repoDir, tips, branchesGoing(taskId, alsoDeleting));
  return {
    worktree: folder.kind === 'worktree' ? folder.path : null,
    branch: branchTip ? branch : null,
    uncommitted,
    ignored,
    unheldCommits: await describeCommits(repoDir, unheldShas.slice(0, UNHELD_COMMITS_SHOWN)),
    unheldCommitCount: unheldShas.length,
    unheldShas,
    head,
    branchTip,
  };
}

function entriesNotIn(entries: readonly string[], confirmed: readonly string[]): string[] {
  const seen = new Set(confirmed);
  return entries.filter((entry) => !seen.has(entry));
}

/* What `now` holds that the user didn't confirm in `confirmed`, or null when
   nothing is new: a path, an ignored entry or an unheld commit that the
   confirmed lists didn't name. A HEAD or branch tip that moved is not new
   work by itself. A commit the agent made after the check is new only while
   no other branch holds it, and a commit that another branch stopped holding
   is new though neither moved. Work that went away is never new. */
export function newWorkSince(confirmed: TaskWork, now: TaskWork): TaskWork | null {
  const uncommitted = entriesNotIn(now.uncommitted, confirmed.uncommitted);
  const ignored = entriesNotIn(now.ignored, confirmed.ignored);
  const unheldShas = entriesNotIn(now.unheldShas, confirmed.unheldShas);
  if (uncommitted.length === 0 && ignored.length === 0 && unheldShas.length === 0) return null;
  return {
    worktree: now.worktree,
    branch: now.branch,
    uncommitted,
    ignored,
    unheldCommits: now.unheldCommits.filter((commit) => unheldShas.some((sha) => sha.startsWith(commit.sha))),
    unheldCommitCount: unheldShas.length,
    unheldShas,
    head: now.head,
    branchTip: now.branchTip,
  };
}

/* A failed check carries a code for the renderer to translate, with the
   folder it names as `path`, and git's or the file system's own message as
   `detail`. `reason` is the English text. */
export type TaskWorkCheck =
  | { readonly ok: true; readonly work: TaskWork }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly code?: TaskFolderRefusal | 'notAWorktree' | 'gitFailed';
      readonly path?: string;
      readonly detail?: string;
    };

/* inspectTaskWork for the delete prompt, which names a failed check instead
   of reading it as nothing to lose. */
export async function checkTaskWork(projectPath: string, taskId: string, alsoDeleting: readonly string[] = []): Promise<TaskWorkCheck> {
  try {
    return { ok: true, work: await inspectTaskWork(projectPath, taskId, alsoDeleting) };
  } catch (err) {
    if (err instanceof TaskFolderRefused) return { ok: false, reason: err.message, code: err.code, path: err.path };
    if (err instanceof TaskFolderNotAWorktree) return { ok: false, reason: err.message, code: 'notAWorktree', path: err.path };
    if (err instanceof GitFailed) return { ok: false, reason: err.message, code: 'gitFailed', detail: err.message };
    return { ok: false, reason: failureText(err), detail: failureText(err) };
  }
}

/* Runs one step of a removal and names that step when it fails, with git's
   or the file system's message as the detail. A refused folder, and a
   removal that already names its step, pass through as they are. */
async function removalStep<T>(step: TaskRemovalStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof TaskFolderRefused || err instanceof TaskRemovalFailed) throw err;
    if (err instanceof TaskFolderNotAWorktree) throw new TaskRemovalFailed(step, err.message, { code: 'notAWorktree', path: err.path });
    if (err instanceof GitFailed) throw new TaskRemovalFailed(step, err.message, { code: 'gitFailed', detail: err.message });
    throw new TaskRemovalFailed(step, failureText(err), { detail: failureText(err) });
  }
}

/* Deletes claude/<taskId> when it exists. With keepUnheldBranch, a branch
   holding a commit that no other local or remote-tracking branch holds stays,
   and the removal says how many such commits it holds. */
async function deleteTaskBranch(repoDir: string, taskId: string, options: TaskRemovalOptions): Promise<void> {
  const branch = taskBranchName(taskId);
  const tip = await commitAt(repoDir, `refs/heads/${branch}`);
  if (tip === null) return;
  if (options.keepUnheldBranch) {
    const count = (await unheldCommitShas(repoDir, [tip], branchesGoing(taskId, options.alsoDeleting ?? []))).length;
    if (count > 0) {
      const commits = count === 1 ? 'a commit' : `${count} commits`;
      throw new TaskRemovalFailed('branch', `Cowork kept the branch ${branch}, because it holds ${commits} that no other branch holds.`, {
        code: 'branchHasUnheldCommits',
        count,
      });
    }
  }
  await git(['branch', '-D', branch], repoDir);
}

/* Removes the task's worktree and its branch. Run only after the task's
   conversation is deleted and the user confirmed what inspectTaskWork listed,
   or confirmed under a failed check, which asks to keep a branch holding
   commits no other branch holds (`keepUnheldBranch`). Throws
   TaskFolderRefused for a folder Cowork won't use, and TaskRemovalFailed
   naming the step that failed for anything else. */
export async function removeTaskWorktree(projectPath: string, taskId: string, options: TaskRemovalOptions): Promise<void> {
  const folder = await removalStep('worktree', async () => taskFolder(projectPath, taskId));
  const repoDir = folder.projectPath;
  if (folder.kind === 'none') {
    /* No folder to remove. When git can't answer here, there is no branch it
       could delete either, so nothing is left to do. */
    const inRepository = await inGitRepository(repoDir).catch(() => false);
    if (inRepository) await removalStep('branch', () => deleteTaskBranch(repoDir, taskId, options));
    return;
  }

  const inRepository = await removalStep('worktree', () => inGitRepository(repoDir));
  await removalStep('worktree', async () => {
    try {
      if (!inRepository) throw new Error('not a git repository');
      await git(['worktree', 'remove', '--force', folder.path], repoDir);
    } catch {
      /* Git doesn't know the worktree, for example after its .git file went.
         taskFolder checked every name below the project's real path, so this
         removes only the task's own folder. */
      fs.rmSync(folder.path, { recursive: true, force: true });
      if (inRepository) await git(['worktree', 'prune'], repoDir);
    }
  });
  if (inRepository) await removalStep('branch', () => deleteTaskBranch(repoDir, taskId, options));
}
