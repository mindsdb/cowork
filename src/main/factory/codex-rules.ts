/*
 * The rules a Codex tab's worktree holds, so Codex asks before `git push`
 * and each gh write in every mode, whatever the user's own rules allow.
 * Codex loads rules only from each config layer's `rules` folder (no `-c`
 * override reaches them), and a trusted repository's `.codex/rules` is one
 * such layer, which a worktree of that repository shares.
 *
 * - `.codex/rules/cowork.rules`: one `prefix_rule(..., decision="prompt")`
 *   for `git push`, one for the gh groups where every command asks
 *   (GH_ASK_GROUPS), and one per gh group agents read for its writes
 *   (GH_WRITE_COMMANDS). Codex applies the strictest decision when several
 *   rules match, so a user's own `allow` rule can't undo these.
 * - `.codex/rules/.gitignore`: `/cowork.rules` and `/.gitignore`, so
 *   `git status` stays clean and no commit carries either file. It is never
 *   an ignore line in `.git/info/exclude`, which a linked worktree shares
 *   with the user's own checkout; a `.gitignore` the repository already
 *   keeps there is left as it is.
 *
 * Codex matches a rule against the command's words from the first, so a
 * flag before the subcommand (`gh -R owner/repo pr merge`, `git -C dir push`)
 * or a path to the program (`/usr/bin/git push`) isn't matched: Codex 0.174.0
 * has no wildcard. The sandbox's network rule still stops those under
 * `workspace-write`.
 *
 * The files go only into a Cowork worktree: a folder the sidecar made whose
 * `.git` is a linked worktree's pointer file. A Project's own folder, the
 * user's checkout or a private folder gets nothing. No link is followed: a
 * `.codex` or `rules` that is a link, or a file that is one, fails the write.
 */

import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { GH_ASK_GROUPS, GH_WRITE_COMMANDS } from './ask-rules';

export const CODEX_RULES_FILE = 'cowork.rules';
export const CODEX_RULES_IGNORE = '/cowork.rules\n/.gitignore\n';

const JUSTIFICATION = 'Cowork asks before an agent pushes or writes to GitHub.';

function starlarkString(value: string): string {
  if (!/^[A-Za-z0-9 ._:/@-]*$/.test(value)) throw new Error('A rule word must be plain text');
  return `"${value}"`;
}

function word(value: string | readonly string[]): string {
  return typeof value === 'string' ? starlarkString(value) : `[${value.map(starlarkString).join(', ')}]`;
}

function promptRule(pattern: readonly (string | readonly string[])[]): string {
  return `prefix_rule(pattern=[${pattern.map(word).join(', ')}], decision="prompt", justification=${starlarkString(JUSTIFICATION)})`;
}

/* gh's writes grouped by the words before the last one, each group one
   rule with the last words as alternatives, in GH_WRITE_COMMANDS' order. */
function ghWriteRules(): string[] {
  const groups = new Map<string, { prefix: readonly string[]; last: string[] }>();
  for (const words of GH_WRITE_COMMANDS) {
    const prefix = words.slice(0, -1);
    const key = prefix.join(' ');
    const group = groups.get(key) ?? { prefix, last: [] };
    group.last.push(words[words.length - 1]);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => promptRule(['gh', ...group.prefix, group.last]));
}

export function buildCodexRules(): string {
  return [
    '# Written by Cowork for this worktree. Cowork rewrites it at each launch.',
    promptRule(['git', 'push']),
    promptRule(['gh', [...GH_ASK_GROUPS]]),
    ...ghWriteRules(),
    '',
  ].join('\n');
}

export type CodexRulesWrite =
  | { readonly ok: true; readonly written: boolean }
  | { readonly ok: false; readonly detail: string };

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
  if (!(await lstat(path)).isDirectory()) throw new Error(`Not a directory: ${path}`);
}

/* Writes `content` to a new file beside `path` with an exclusive create that
   follows no link, and renames it over `path`. */
async function replaceFile(path: string, content: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o644);
  try {
    await handle.writeFile(content, 'utf8');
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function isLinkedWorktree(folder: string): Promise<boolean> {
  try {
    return (await lstat(join(folder, '.git'))).isFile();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/* Writes the rules and their ignore into `folder` when it is a Cowork
   worktree (`sidecarMade`: the sidecar gave it a worktree id). */
export async function writeCodexRules(folder: string, sidecarMade: boolean): Promise<CodexRulesWrite> {
  try {
    if (!sidecarMade || !(await isLinkedWorktree(folder))) return { ok: true, written: false };
    const rules = join(folder, '.codex', 'rules');
    await directory(join(folder, '.codex'));
    await directory(rules);
    await replaceFile(join(rules, CODEX_RULES_FILE), buildCodexRules());
    const ignore = join(rules, '.gitignore');
    const existing = await lstat(ignore).catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    });
    if (existing === null) await replaceFile(ignore, CODEX_RULES_IGNORE);
    return { ok: true, written: true };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : errorCode(error) };
  }
}
