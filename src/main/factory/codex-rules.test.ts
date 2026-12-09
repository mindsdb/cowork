import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GH_ASK_GROUPS, GH_WRITE_COMMANDS } from './ask-rules';
import { buildCodexRules, CODEX_RULES_IGNORE, writeCodexRules } from './codex-rules';

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
  return stdout;
}

describe('the rules', () => {
  it('asks before git push, each gh group that always asks and each gh write', () => {
    const rules = buildCodexRules();
    expect(rules).toContain('prefix_rule(pattern=["git", "push"], decision="prompt"');
    for (const group of GH_ASK_GROUPS) expect(rules).toContain(`"${group}"`);
    for (const words of GH_WRITE_COMMANDS) expect(rules).toContain(`"${words.at(-1)}"`);
    expect(rules).not.toContain('decision="allow"');
  });
});

describe('writing the rules into a worktree', () => {
  let root: string;
  let repo: string;
  let worktree: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-rules-'));
    repo = join(root, 'repo');
    worktree = join(root, 'wt');
    await mkdir(repo);
    await git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'README.md'), 'hi\n');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'init');
    await git(repo, 'worktree', 'add', '-q', '--detach', worktree);
  }, 30_000);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes cowork.rules and its .gitignore, leaves git status clean and info/exclude alone', async () => {
    const exclude = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(await writeCodexRules(worktree, true)).toEqual({ ok: true, written: true });
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe(buildCodexRules());
    expect(await readFile(join(worktree, '.codex', 'rules', '.gitignore'), 'utf8')).toBe(CODEX_RULES_IGNORE);
    expect(await git(worktree, 'status', '--porcelain')).toBe('');
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toBe(exclude);
    expect(await git(repo, 'status', '--porcelain')).toBe('');
  });

  it('rewrites the rules at the next launch', async () => {
    await writeCodexRules(worktree, true);
    await writeFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'stale');
    expect((await writeCodexRules(worktree, true)).ok).toBe(true);
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe(buildCodexRules());
  });

  it('writes nothing into the user’s own checkout, whose .git is a folder', async () => {
    expect(await writeCodexRules(repo, true)).toEqual({ ok: true, written: false });
    await expect(lstat(join(repo, '.codex'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes nothing into a folder the sidecar didn’t make', async () => {
    expect(await writeCodexRules(worktree, false)).toEqual({ ok: true, written: false });
    await expect(lstat(join(worktree, '.codex'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes nothing into a folder with no repository', async () => {
    const plain = join(root, 'plain');
    await mkdir(plain);
    expect(await writeCodexRules(plain, true)).toEqual({ ok: true, written: false });
  });

  it('keeps a .gitignore the repository already has there', async () => {
    await mkdir(join(worktree, '.codex', 'rules'), { recursive: true });
    await writeFile(join(worktree, '.codex', 'rules', '.gitignore'), '*.local\n');
    expect((await writeCodexRules(worktree, true)).ok).toBe(true);
    expect(await readFile(join(worktree, '.codex', 'rules', '.gitignore'), 'utf8')).toBe('*.local\n');
  });

  it('refuses a .codex that is a link, and writes nothing through it', async () => {
    const elsewhere = join(root, 'elsewhere');
    await mkdir(elsewhere);
    await symlink(elsewhere, join(worktree, '.codex'));
    expect((await writeCodexRules(worktree, true)).ok).toBe(false);
    await expect(lstat(join(elsewhere, 'rules'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
