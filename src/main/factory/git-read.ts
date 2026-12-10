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

/* The path of `file` when the sidecar's .worktreeinclude copy takes it from
   the repository of `checkout` into a work item's new worktree, else null,
   by the rule of _included_files() in cowork-server's
   cowork/factory/worktrees.py and its two Git calls: an untracked file of
   the repository that the include file's patterns match and that Git
   ignores. The sidecar runs that rule at the repository's top level (its
   repository_root, from `git rev-parse --show-toplevel`), so a checkout in
   a subfolder reads the top level's include file and file too. The copy
   skips a name the base commit has, so a reader asks only for a file the
   base ref lacks. No include file answers null; a failed Git call or a stat
   that fails for any reason but a missing path throws. */
export async function includedByCheckout(checkout: string, file: string, env: Readonly<Record<string, string>>): Promise<string | null> {
  const top = await runGit(checkout, ['rev-parse', '--show-toplevel'], 64 * 1024, env);
  if (top.code !== 0) throw new Error(`git rev-parse exited ${top.code}`);
  const root = top.stdout.toString('utf8').trim();
  const include = join(root, INCLUDE_FILE);
  try {
    /* Python's Path.is_file(), as the sidecar checks it: a link to a file counts. */
    if (!(await stat(include)).isFile()) return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return null;
    throw error;
  }
  const listed = await runGit(root, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${include}`, '--', file], 1024 * 1024, env);
  if (listed.code !== 0) throw new Error(`git ls-files exited ${listed.code}`);
  const candidates = listed.stdout.toString('utf8').split('\0').filter((name) => name !== '');
  if (!candidates.includes(file)) return null;
  const ignored = await runGit(root, ['check-ignore', '-z', '--stdin'], 1024 * 1024, env, candidates.join('\0') + '\0');
  /* 0: some names are ignored. 1: none is. Anything else is Git's own failure. */
  if (ignored.code !== 0 && ignored.code !== 1) throw new Error(`git check-ignore exited ${ignored.code}`);
  return ignored.stdout.toString('utf8').split('\0').includes(file) ? join(root, file) : null;
}
