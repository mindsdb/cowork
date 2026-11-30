/*
 * A saved Claude Code task's folder in its project. Earlier builds gave each
 * task its own git worktree under `<project>/.claude-mindshub/tasks/<taskId>/`,
 * on the branch `claude/<taskId>`, and kept Claude Code's config for the
 * project in `<project>/.claude-mindshub/config/`. Cowork creates none of these
 * any more, and writes nothing into the project. This module finds a task's
 * worktree for a relaunch (coding-terminal.ts), lists the work a delete would
 * lose, and removes the worktree and its branch once the task is deleted.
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

/* A task folder Cowork won't use: a link on the way, a missing project, or a
   task id that isn't a plain folder name. Its message names the path. */
export class TaskFolderRefused extends Error {}

export type TaskFolder =
  /* The task's worktree, under the project's real path. */
  | { readonly kind: 'worktree'; readonly projectPath: string; readonly path: string }
  /* No worktree: the task runs in the project folder itself. */
  | { readonly kind: 'none'; readonly projectPath: string };

export interface UnheldCommit {
  readonly sha: string;
  readonly subject: string;
}

export interface TaskWork {
  /* Paths in the worktree that `git status` reports, relative to it. */
  readonly uncommitted: readonly string[];
  /* Commits on the task's worktree or branch that no other local or
     remote-tracking branch contains, newest first, at most UNHELD_COMMITS_SHOWN. */
  readonly unheldCommits: readonly UnheldCommit[];
  readonly unheldCommitCount: number;
}

export function taskBranchName(taskId: string): string {
  return `claude/${taskId}`;
}

/* The repository's hooks run with this environment, and the agent can write
   them, so it leaves out this app's and its server's COWORK_* and MINDSHUB_*
   variables (sanitizedParentEnv in agent-env.ts). */
function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  const platformArgs = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  return new Promise((resolve, reject) => {
    execFile('git', [...platformArgs, ...args], { cwd, env: sanitizedParentEnv(), maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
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
      throw new TaskFolderRefused(`Cowork won't use ${current}, because it is a link.`);
    }
  }
  return current;
}

export function realProjectPath(projectPath: string): string {
  let real: string;
  try {
    real = fs.realpathSync(projectPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      throw new TaskFolderRefused(`The project folder ${projectPath} doesn't exist.`);
    }
    throw err;
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new TaskFolderRefused(`The project folder ${projectPath} isn't a folder.`);
  }
  return real;
}

/* The task's worktree under the project, if an earlier build made one. */
export function taskFolder(projectPath: string, taskId: string): TaskFolder {
  if (!TASK_ID.test(taskId)) {
    throw new TaskFolderRefused(`Cowork can't use the task id "${taskId}" as a folder name.`);
  }
  const project = realProjectPath(projectPath);
  const worktree = pathWithoutLinks(project, [MINDSHUB_DIRNAME, TASKS_SUBDIR, taskId]);
  if (!worktree) return { kind: 'none', projectPath: project };
  if (!fs.lstatSync(worktree).isDirectory()) {
    throw new TaskFolderRefused(`Cowork won't use ${worktree}, because it isn't a folder.`);
  }
  return { kind: 'worktree', projectPath: project, path: worktree };
}

/* `<project>/.claude-mindshub/config`, where earlier builds pointed Claude
   Code's config, or null when it isn't there. `projectPath` is a real path. */
export function legacyConfigDir(projectPath: string): string | null {
  return pathWithoutLinks(projectPath, [MINDSHUB_DIRNAME, LEGACY_CONFIG_SUBDIR]);
}

async function inGitRepository(dir: string): Promise<boolean> {
  try {
    await git(['rev-parse', '--git-dir'], dir);
    return true;
  } catch (err: any) {
    if (/not a git repository/i.test(String(err?.stderr ?? ''))) return false;
    throw err;
  }
}

/* The real path of the work tree `dir` belongs to, or null outside any repository. */
async function worktreeRoot(dir: string): Promise<string | null> {
  if (!(await inGitRepository(dir))) return null;
  const { stdout } = await git(['rev-parse', '--show-toplevel'], dir);
  return fs.realpathSync(stdout.trim());
}

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  try {
    await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], repoDir);
    return true;
  } catch (err: any) {
    // show-ref exits 1, with no message, when the ref doesn't exist.
    if (err?.code === 1) return false;
    throw err;
  }
}

/* `git status --porcelain=v1 -z` entries: "XY path", and a rename or copy
   carries its source as one more NUL-separated field. */
function parseStatus(stdout: string): string[] {
  const fields = stdout.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i += 1;
  }
  return paths;
}

function isCoworkSharedLink(worktree: string, projectPath: string, relative: string): boolean {
  if (!SHARED_LINKS.includes(relative)) return false;
  const link = path.join(worktree, relative);
  if (!lstatIfPresent(link)?.isSymbolicLink()) return false;
  try {
    return fs.realpathSync(link) === path.join(projectPath, relative);
  } catch {
    // A link whose target is gone is listed, which only asks the user more.
    return false;
  }
}

/* What deleting the task would lose: uncommitted changes in its worktree, and
   commits that only its worktree or branch hold. Throws when git can't answer,
   so a caller never reads a failed check as "nothing to lose". */
export async function inspectTaskWork(projectPath: string, taskId: string): Promise<TaskWork> {
  const folder = taskFolder(projectPath, taskId);
  const repoDir = folder.kind === 'worktree' ? folder.path : folder.projectPath;
  if (folder.kind === 'worktree') {
    /* Inside a folder git no longer treats as a worktree, git answers for the
       repository around it, whose .gitignore hides the folder, so its
       "nothing changed" would say nothing about the files the delete removes. */
    if ((await worktreeRoot(folder.path)) !== folder.path) {
      throw new Error(`Git doesn't treat ${folder.path} as a worktree, so deleting the task removes that folder and everything in it.`);
    }
  } else if (!(await inGitRepository(repoDir))) {
    return { uncommitted: [], unheldCommits: [], unheldCommitCount: 0 };
  }

  let uncommitted: string[] = [];
  const tips: string[] = [];
  if (folder.kind === 'worktree') {
    const { stdout } = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], folder.path);
    uncommitted = parseStatus(stdout).filter((entry) => !isCoworkSharedLink(folder.path, folder.projectPath, entry));
    tips.push('HEAD');
  }
  const branch = taskBranchName(taskId);
  if (await branchExists(repoDir, branch)) tips.push(`refs/heads/${branch}`);
  if (tips.length === 0) return { uncommitted, unheldCommits: [], unheldCommitCount: 0 };

  /* --exclude applies to the --branches after it, so every branch but the
     task's own counts as holding a commit, and so does every remote one. */
  const range = [...tips, '--not', `--exclude=${branch}`, '--branches', '--remotes'];
  const { stdout: count } = await git(['rev-list', '--count', ...range], repoDir);
  const { stdout: log } = await git(['log', `--max-count=${UNHELD_COMMITS_SHOWN}`, '--format=%h%x09%s', ...range], repoDir);
  const unheldCommits = log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
  const unheldCommitCount = Number.parseInt(count.trim(), 10);
  if (Number.isNaN(unheldCommitCount)) throw new Error(`git rev-list --count printed "${count.trim()}"`);
  return { uncommitted, unheldCommits, unheldCommitCount };
}

export type TaskWorkCheck =
  | { readonly ok: true; readonly work: TaskWork }
  | { readonly ok: false; readonly reason: string };

/* inspectTaskWork for the delete prompt, which names a failed check instead
   of reading it as nothing to lose. */
export async function checkTaskWork(projectPath: string, taskId: string): Promise<TaskWorkCheck> {
  try {
    return { ok: true, work: await inspectTaskWork(projectPath, taskId) };
  } catch (err: any) {
    return { ok: false, reason: String(err?.stderr || err?.message || err).trim() };
  }
}

/* Removes the task's worktree and its branch. Run only after the task's
   conversation is deleted and the user confirmed what inspectTaskWork listed. */
export async function removeTaskWorktree(projectPath: string, taskId: string): Promise<void> {
  const folder = taskFolder(projectPath, taskId);
  const repoDir = folder.projectPath;
  const inRepository = await inGitRepository(repoDir);
  if (folder.kind === 'worktree') {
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
  }
  const branch = taskBranchName(taskId);
  if (inRepository && (await branchExists(repoDir, branch))) {
    await git(['branch', '-D', branch], repoDir);
  }
}
