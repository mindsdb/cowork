/*
 * The rules a Codex tab's worktree holds, so Codex asks before an agent
 * pushes or writes to GitHub through git or gh, in every mode, whatever the
 * user's own rules allow. Codex loads rules only from each config layer's
 * `rules` folder (no `-c` override reaches them), and a trusted repository's
 * `.codex/rules` is one such layer, which a worktree of that repository
 * shares.
 *
 * - `.codex/rules/.gitignore`, written first when the folder has none:
 *   `/cowork.rules`, `/.gitignore` and the hidden names replaceFileBeside()
 *   writes each of them under before its rename, so a temp file a crash
 *   leaves stays out of `git status`. It is never an ignore line in
 *   `.git/info/exclude`, which a linked worktree shares with the user's own
 *   checkout. A `.gitignore` the repository already keeps there is left as
 *   it is.
 * - `.codex/rules/cowork.rules`: one `prefix_rule(..., decision="prompt")`
 *   per codexPromptRules() entry. It is written only once
 *   `git check-ignore` says Git ignores it, so no commit carries it: a
 *   repository `.gitignore` there that doesn't cover it, or a `cowork.rules`
 *   the repository tracks, fails the write. Codex applies the strictest
 *   decision when several rules match, so a user's own `allow` rule can't
 *   undo these.
 *
 * Codex matches a rule's words against the command's from the first, with
 * alternatives at each place and no wildcard, so the rules spell out the
 * forms an agent types:
 * - git's pushes (`push`, `send-pack`, `http-push`, `subtree push`) after
 *   up to two of git's options before the subcommand: one that takes no
 *   value (GIT_PLAIN_OPTIONS), or `-C`, `--git-dir` or `--work-tree` naming
 *   the worktree, `.`, an `--add-dir` folder or one of their `.git`;
 * - gh's groups where every command asks (GH_ASK_GROUPS) and gh's writes
 *   (GH_WRITE_COMMANDS), bare or with `-R`/`--repo` naming a GitHub remote
 *   of the worktree's repository before the group or between its words;
 * - each of those after a bare wrapper (COMMAND_WRAPPERS), and gh's after
 *   `env GH_REPO=<that remote>`;
 * - `git` and `gh` by name and by their path in each folder of the tab's
 *   PATH, matched as written. A `host_executable()` entry would instead
 *   narrow Codex's own resolution of an absolute path to the paths it
 *   lists, and replace any the user's rules define.
 *
 * Still unmatched, so they run with no ask unless the sandbox stops them: a
 * value the launch doesn't know (`git -c k=v push`, `git -C <other folder>
 * push`, `--namespace`, `--config-env`, `--exec-path=`,
 * `gh -R <other repository> pr merge`), three or more options before the
 * subcommand, a wrapper's own options (`env A=b`, `nice -n 5`,
 * `sudo -u x`), a variable set before the command (`GH_REPO=o/r gh ...`),
 * a nested shell (`sh -c 'git push'`), a git or gh alias, a gh extension,
 * and git or gh at a path outside PATH, which matches only where Codex
 * resolves a path to its program's name, as
 * `codex execpolicy check --resolve-host-executables` does. Under
 * `workspace-write` with Codex's default `network_access = false` the
 * sandbox keeps those off the network, unless a user rule allows a broader
 * prefix such as `["gh"]`, whose `allow` then runs them. Under
 * `danger-full-access`, or with network access on, they run.
 *
 * The files go only into a Cowork worktree: a folder the sidecar made whose
 * `.git` is a linked worktree's pointer file. A Project's own folder, the
 * user's checkout or a private folder gets nothing. No link is followed: a
 * `.codex` or `rules` that is a link, or a file that is one, fails the write.
 */

import { execFile } from 'node:child_process';
import { lstat, mkdir } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { envKey } from '../coding-resume';
import { GH_ASK_GROUPS, GH_WRITE_COMMANDS } from './ask-rules';
import { replaceFileBeside } from './session-files';

export const CODEX_RULES_FILE = 'cowork.rules';
/* The rules, this file, and the hidden temp name replaceFileBeside() gives
   each of them (`.<name>.<16 hex digits>.tmp`). */
export const CODEX_RULES_IGNORE = '/cowork.rules\n/.gitignore\n/.cowork.rules.*.tmp\n/..gitignore.*.tmp\n';

const JUSTIFICATION = 'Cowork asks before an agent pushes or writes to GitHub.';
const FILE_MODE = 0o644;
const GIT_TIMEOUT_MS = 5_000;
const GIT_OUTPUT_BYTES = 256 * 1024;

/* git's options before the subcommand that take no value and still run it,
   from git 2.54's `git help git`. */
export const GIT_PLAIN_OPTIONS: readonly string[] = [
  '-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks',
  '--no-advice', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
];
/* git's options before the subcommand that name a folder, as two words. */
export const GIT_FOLDER_OPTIONS: readonly string[] = ['-C', '--git-dir', '--work-tree'];
/* Commands that run the command after them as it is. */
export const COMMAND_WRAPPERS: readonly string[] = ['env', 'command', 'nice', 'nohup', 'sudo', 'xargs', 'time', 'exec'];

/* One place in a rule's pattern: a word, or words any one of which
   matches there. */
export type CodexRuleWord = string | readonly string[];

/* A `prefix_rule(pattern=..., decision="prompt")`: Codex asks before a
   command whose first words match the pattern's places, one by one. */
export interface CodexPromptRule {
  readonly pattern: readonly CodexRuleWord[];
}

/* What a launch knows that the rules name. */
export interface CodexRulesLaunch {
  /* Codex's working folder: the agent's worktree. */
  readonly worktree: string;
  /* The folders the agent gets with --add-dir. */
  readonly extraDirs: readonly string[];
  /* The absolute folders of the tab environment's PATH. */
  readonly pathDirs: readonly string[];
  /* `owner/repo` of each GitHub remote of the worktree's repository. */
  readonly repositories: readonly string[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/* Codex can't parse a file holding a lone surrogate (a code point in
   Unicode's Cs category), so a value with one is left out: no command an
   agent types holds it. */
function wellFormed(values: readonly string[]): string[] {
  return unique(values.filter((value) => value !== '' && !/\p{Cs}/u.test(value)));
}

/* A program as an agent types it: its name, or its path in a PATH folder. */
function program(name: string, pathDirs: readonly string[]): string[] {
  return unique([name, ...pathDirs.map((dir) => join(dir, name))]);
}

/* Each way to write none, one or two of git's options before the
   subcommand, as places in a pattern. */
function gitOptionPlaces(launch: CodexRulesLaunch): CodexRuleWord[][] {
  const folders = wellFormed([launch.worktree, '.', ...launch.extraDirs]);
  const values = unique([...folders, ...folders.map((folder) => join(folder, '.git'))]);
  const joined = ['--git-dir', '--work-tree'].flatMap((option) => values.map((value) => `${option}=${value}`));
  const options: CodexRuleWord[][] = [[[...GIT_PLAIN_OPTIONS, ...joined]], [GIT_FOLDER_OPTIONS, values]];
  return [[], ...options, ...options.flatMap((first) => options.map((second) => [...first, ...second]))];
}

function gitRules(launch: CodexRulesLaunch): CodexRuleWord[][] {
  const git = program('git', launch.pathDirs);
  return gitOptionPlaces(launch).flatMap((options) => [
    [git, ...options, ['push', 'send-pack', 'http-push']],
    [git, ...options, 'subtree', 'push'],
  ]);
}

/* What follows `gh` in a write: the groups where every command asks, then
   the writes grouped by the words before the last one, each group with its
   last words as alternatives, in GH_WRITE_COMMANDS' order. */
function ghWriteTails(): CodexRuleWord[][] {
  const groups = new Map<string, { prefix: readonly string[]; last: string[] }>();
  for (const words of GH_WRITE_COMMANDS) {
    const prefix = words.slice(0, -1);
    const key = prefix.join(' ');
    const group = groups.get(key) ?? { prefix, last: [] };
    group.last.push(words[words.length - 1]);
    groups.set(key, group);
  }
  return [[[...GH_ASK_GROUPS]], ...[...groups.values()].map((group) => [...group.prefix, group.last])];
}

/* A tail with gh's repository flag naming one of `repositories` before each
   of its places, as two words (`-R o/r`) or one (`-Ro/r`, `--repo=o/r`). */
function withRepositoryFlag(tail: readonly CodexRuleWord[], repositories: readonly string[]): CodexRuleWord[][] {
  if (repositories.length === 0) return [];
  const flags: CodexRuleWord[][] = [
    [['-R', '--repo'], repositories],
    [repositories.flatMap((repository) => [`-R${repository}`, `--repo=${repository}`])],
  ];
  const placed: CodexRuleWord[][] = [];
  for (let at = 0; at < tail.length; at++) {
    for (const flag of flags) placed.push([...tail.slice(0, at), ...flag, ...tail.slice(at)]);
  }
  return placed;
}

/* The rules cowork.rules holds for a launch, in the file's order. */
export function codexPromptRules(launch: CodexRulesLaunch): CodexPromptRule[] {
  const pathDirs = wellFormed(launch.pathDirs);
  const repositories = wellFormed(launch.repositories);
  const gh = program('gh', pathDirs);
  const tails = ghWriteTails();
  const direct = [
    ...gitRules({ ...launch, pathDirs }),
    ...tails.flatMap((tail) => [[gh, ...tail], ...withRepositoryFlag(tail, repositories).map((placed) => [gh, ...placed])]),
  ];
  const ghRepo = repositories.map((repository) => `GH_REPO=${repository}`);
  return [
    ...direct,
    ...direct.map((pattern) => [COMMAND_WRAPPERS, ...pattern]),
    ...(ghRepo.length === 0 ? [] : tails.map((tail) => ['env', ghRepo, gh, ...tail])),
  ].map((pattern) => ({ pattern }));
}

/* A Starlark string literal. Codex reads JSON's escapes (`\"`, `\\`,
   `\n`, `\u0001`) as Starlark does, and every value here is well formed. */
function starlarkString(value: string): string {
  return JSON.stringify(value);
}

function word(value: CodexRuleWord): string {
  return typeof value === 'string' ? starlarkString(value) : `[${value.map(starlarkString).join(', ')}]`;
}

export function buildCodexRules(launch: CodexRulesLaunch): string {
  return [
    '# Written by Cowork for this worktree. Cowork rewrites it at each launch.',
    ...codexPromptRules(launch).map((rule) =>
      `prefix_rule(pattern=[${rule.pattern.map(word).join(', ')}], decision="prompt", justification=${starlarkString(JUSTIFICATION)})`),
    '',
  ].join('\n');
}

/* `owner/repo` from a remote's URL (`https://host/o/r.git`,
   `git@host:o/r.git`, `ssh://git@host/o/r`), or null for a local path or
   a URL with no such pair. */
export function remoteRepository(url: string): string | null {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(url)?.[1] ?? /^[^/:]+@[^/:]+:(.+)$/.exec(url)?.[1];
  if (path === undefined) return null;
  const words = path.replace(/\/+$/, '').replace(/\.git$/, '').split('/');
  if (words.length < 2) return null;
  const pair = words.slice(-2);
  return pair.every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..') ? pair.join('/') : null;
}

/* Why a write refused, closed so desktop main can log it. */
export type CodexRulesRefusal = 'not_a_directory' | 'not_ignored' | 'git_failed' | 'write_failed';

export type CodexRulesWrite =
  | { readonly ok: true; readonly written: boolean }
  /* `error` is what failed, for the log's type and frames, or null. */
  | { readonly ok: false; readonly cause: CodexRulesRefusal; readonly error: unknown };

/* What writeCodexRules() needs from the launch. */
export interface CodexRulesRequest {
  /* The tab's working folder. */
  readonly folder: string;
  /* Whether the sidecar made the folder (the row names a worktree). */
  readonly sidecarMade: boolean;
  /* The folders the agent gets with --add-dir. */
  readonly extraDirs: readonly string[];
  /* The tab's environment: the PATH the rules name, and git's. */
  readonly env: Readonly<Record<string, string>>;
}

class NotADirectory extends Error {}
class GitFailed extends Error {}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? 'error';
}

/* A real directory at `path`, made if missing; a link or a file throws. */
async function directory(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
  if (!(await lstat(path)).isDirectory()) throw new NotADirectory('Not a directory');
}

async function isLinkedWorktree(folder: string): Promise<boolean> {
  try {
    return (await lstat(join(folder, '.git'))).isFile();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/* git in `folder` with the tab's environment, as mainCheckoutRoot() in
   launch-wiring.ts runs it: its exit code and output, or GitFailed when it
   didn't run, timed out or wrote too much. */
function git(folder: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-optional-locks', '-C', folder, ...args], { env, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout) => {
        if (!error) return resolve({ code: 0, stdout });
        if (typeof error.code === 'number' && !error.killed) return resolve({ code: error.code, stdout });
        return reject(new GitFailed('git did not run'));
      });
  });
}

/* Whether Git ignores the rules file in `folder` and doesn't track it:
   `git check-ignore` exits 0 for an ignored path and 1 for one it doesn't
   ignore or tracks. */
async function rulesIgnored(folder: string, env: Readonly<Record<string, string>>): Promise<boolean> {
  const { code } = await git(folder, ['check-ignore', '-q', '--', `.codex/rules/${CODEX_RULES_FILE}`], env);
  if (code === 0 || code === 1) return code === 0;
  throw new GitFailed(`git check-ignore exited ${code}`);
}

/* `owner/repo` of each remote of `folder`'s repository, as written and in
   lower case, since gh reads either. */
async function remoteRepositories(folder: string, env: Readonly<Record<string, string>>): Promise<string[]> {
  const { code, stdout } = await git(folder, ['remote', '-v'], env);
  if (code !== 0) throw new GitFailed(`git remote exited ${code}`);
  const found = stdout.split('\n').flatMap((line) => {
    const repository = remoteRepository(line.split('\t')[1]?.replace(/ \((?:fetch|push)\)$/, '') ?? '');
    return repository === null ? [] : [repository, repository.toLowerCase()];
  });
  return unique(found);
}

function pathDirs(env: Readonly<Record<string, string>>): string[] {
  const key = envKey(env, 'PATH');
  return (key ? env[key] : '').split(delimiter).filter((dir) => isAbsolute(dir));
}

/* Writes the ignore and then the rules into the request's folder when it
   is a Cowork worktree. */
export async function writeCodexRules(request: CodexRulesRequest): Promise<CodexRulesWrite> {
  const { folder, env } = request;
  try {
    if (!request.sidecarMade || !(await isLinkedWorktree(folder))) return { ok: true, written: false };
    const rules = join(folder, '.codex', 'rules');
    await directory(join(folder, '.codex'));
    await directory(rules);
    const ignore = join(rules, '.gitignore');
    const existing = await lstat(ignore).catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    });
    if (existing === null) await replaceFileBeside(ignore, CODEX_RULES_IGNORE, FILE_MODE);
    if (!(await rulesIgnored(folder, env))) return { ok: false, cause: 'not_ignored', error: null };
    const launch: CodexRulesLaunch = {
      worktree: folder, extraDirs: request.extraDirs, pathDirs: pathDirs(env), repositories: await remoteRepositories(folder, env),
    };
    await replaceFileBeside(join(rules, CODEX_RULES_FILE), buildCodexRules(launch), FILE_MODE);
    return { ok: true, written: true };
  } catch (error) {
    if (error instanceof NotADirectory) return { ok: false, cause: 'not_a_directory', error };
    if (error instanceof GitFailed) return { ok: false, cause: 'git_failed', error };
    return { ok: false, cause: 'write_failed', error };
  }
}
