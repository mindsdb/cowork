/*
 * Git reads of a repository checkout that the reads before a go take, for
 * the worktree the go will make there: a file at the base ref
 * (readGitBlob()), and whether the sidecar's .worktreeinclude copy puts one
 * of the checkout's ignored files into that worktree (includedByCheckout()).
 * Each runs git in the checkout with the tab's environment, as
 * mainCheckoutRoot() in launch-wiring.ts does.
 */

import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export const GIT_TIMEOUT_MS = 5_000;

/* The file of the checkout that lists, as gitignore patterns, the ignored
   files the sidecar copies into a work item's new worktree (_INCLUDE_FILE in
   cowork-server's cowork/factory/worktrees.py). */
const INCLUDE_FILE = '.worktreeinclude';

interface GitRun {
  readonly code: number;
  readonly stdout: Buffer;
}

/* What the sidecar's .worktreeinclude copy does with one file of a
   checkout, by includedByCheckout(). */
export type IncludedFile =
  /* It copies the file, from `path` at the repository's top level. */
  | { readonly kind: 'copied'; readonly path: string }
  /* It leaves the file out: the checkout has no include file, or the file
     isn't an untracked one that the include file lists and Git ignores. */
  | { readonly kind: 'left_out' }
  /* Git ran and exited with its own failure. The sidecar's _copy_included()
     in cowork-server's cowork/factory/worktrees.py skips the whole copy with
     a note when one of its Git calls fails, and the same repository fails it
     the same way, so a reader takes no file from the copy and leaves the
     worktree's own to the read after the go. */
  | { readonly kind: 'git_failed' };

const LEFT_OUT: IncludedFile = { kind: 'left_out' };
const GIT_FAILED: IncludedFile = { kind: 'git_failed' };

/* `git -C <folder> <args>`, with `input` on its stdin. Any exit code is an
   answer. Output past `maxBuffer` fails with EFBIG. A git that didn't run or
   timed out fails with no errno code, so a reader counts it as unread, never
   as missing. */
function runGit(folder: string, args: readonly string[], maxBuffer: number, env: Readonly<Record<string, string>>, input?: string): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', folder, ...args], { env, timeout: GIT_TIMEOUT_MS, maxBuffer, encoding: 'buffer' }, (error, stdout) => {
      if (!error) return resolve({ code: 0, stdout });
      if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return reject(Object.assign(new Error('File too large'), { code: 'EFBIG' }));
      }
      return typeof error.code === 'number' ? resolve({ code: error.code, stdout }) : reject(new Error('git did not run'));
    });
    if (input === undefined) return;
    /* A git that exits before it reads its input fails the write with EPIPE;
       its exit, which the callback above takes, is the answer. */
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/* The refs a base ref may name, in the order the sidecar's worktree manager
   tries a branch name when it makes the agent's worktree (branch_revision()
   in cowork/coding/workspace.py): a local branch, a remote-tracking branch,
   then origin's branch, so a base branch that is only on origin reads as
   the worktree will hold it. A full ref or a commit names itself. */
function baseRefCandidates(ref: string): string[] {
  if (ref.startsWith('refs/') || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) return [ref];
  return ['refs/heads/', 'refs/remotes/', 'refs/remotes/origin/'].map((prefix) => prefix + ref);
}

/* The text of `file` at `ref` in the repository of `folder`, through `git
   cat-file`. The ref resolves to a commit first (baseRefCandidates()). A ref
   that names none fails with ENOREF, as a base branch nobody fetched yet
   does: the go's branch step fetches it, so a reader can leave the file to
   the read after the go. A commit with no such path fails with ENOENT,
   which a reader counts as a missing file; text past `maxBytes` fails with
   EFBIG; any other failure is git's own error, with no errno code. */
export async function readGitBlob(
  folder: string,
  ref: string,
  file: string,
  maxBytes: number,
  env: Readonly<Record<string, string>>,
): Promise<string> {
  /* rev-parse --verify --quiet exits 1, with no output, for a ref or a path
     that isn't there, and 128 when the folder isn't a repository. */
  let commit: string | null = null;
  for (const candidate of baseRefCandidates(ref)) {
    const resolved = await runGit(folder, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${candidate}^{commit}`], 1024, env);
    if (resolved.code === 0) {
      commit = resolved.stdout.toString('utf8').trim();
      break;
    }
    if (resolved.code !== 1) throw new Error(`git rev-parse exited ${resolved.code}`);
  }
  if (commit === null) throw Object.assign(new Error('The base ref names no commit'), { code: 'ENOREF' });
  const object = await runGit(folder, ['rev-parse', '--verify', '--quiet', `${commit}:${file}`], 1024, env);
  if (object.code === 1) throw Object.assign(new Error('Not in the base ref'), { code: 'ENOENT' });
  if (object.code !== 0) throw new Error(`git rev-parse exited ${object.code}`);
  const blob = await runGit(folder, ['cat-file', 'blob', object.stdout.toString('utf8').trim()], maxBytes, env);
  if (blob.code !== 0) throw new Error(`git cat-file exited ${blob.code}`);
  return blob.stdout.toString('utf8');
}

/* `git -C <folder> <args>` as runGit() runs it, or null when git exited
   with a code `accepted` doesn't hold. A git that didn't run, timed out or
   printed past `maxBuffer` fails as runGit() fails: the sidecar runs its own
   git, with its own environment and a 120 s timeout (GitRunner.run() in
   cowork-server's cowork/coding/workspace.py), so that git may still answer
   and copy the file. */
async function gitAnswer(
  folder: string, args: readonly string[], maxBuffer: number, env: Readonly<Record<string, string>>, accepted: readonly number[], input?: string,
): Promise<Buffer | null> {
  const run = await runGit(folder, args, maxBuffer, env, input);
  return accepted.includes(run.code) ? run.stdout : null;
}

/* What the sidecar's .worktreeinclude copy does with `file` of the
   repository of `checkout`, by the rule of _included_files() in
   cowork-server's cowork/factory/worktrees.py and its two Git calls: it
   copies an untracked file of the repository that the include file's
   patterns match and that Git ignores. The sidecar runs that rule at the
   repository's top level (its repository_root, from `git rev-parse
   --show-toplevel`), so a checkout in a subfolder reads the top level's
   include file and file too. The copy skips a name the base commit has, so
   a reader asks only for a file the base ref lacks. A Git call that exits
   with Git's own failure answers git_failed, as the sidecar's
   _copy_included() skips the copy then. A git that didn't run, timed out or
   printed too much throws, since the sidecar's git may still copy the file
   (gitAnswer()). A stat of the include file that fails for any reason but a
   missing path throws too. Python's Path.is_file() raises that error, on
   the sidecar's Python 3.12 and 3.13, and _copy_included() catches only
   Git's failures, so the sidecar's prepare of the worktree fails with it. */
export async function includedByCheckout(checkout: string, file: string, env: Readonly<Record<string, string>>): Promise<IncludedFile> {
  const top = await gitAnswer(checkout, ['rev-parse', '--show-toplevel'], 64 * 1024, env, [0]);
  if (top === null) return GIT_FAILED;
  const root = top.toString('utf8').trim();
  const include = join(root, INCLUDE_FILE);
  try {
    /* Python's Path.is_file(), as the sidecar checks it: a link to a file counts. */
    if (!(await stat(include)).isFile()) return LEFT_OUT;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return LEFT_OUT;
    throw error;
  }
  const listed = await gitAnswer(root, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${include}`, '--', file], 1024 * 1024, env, [0]);
  if (listed === null) return GIT_FAILED;
  const candidates = listed.toString('utf8').split('\0').filter((name) => name !== '');
  if (!candidates.includes(file)) return LEFT_OUT;
  /* 0: some names are ignored. 1: none is. Anything else is Git's own failure. */
  const ignored = await gitAnswer(root, ['check-ignore', '-z', '--stdin'], 1024 * 1024, env, [0, 1], candidates.join('\0') + '\0');
  if (ignored === null) return GIT_FAILED;
  return ignored.toString('utf8').split('\0').includes(file) ? { kind: 'copied', path: join(root, file) } : LEFT_OUT;
}
