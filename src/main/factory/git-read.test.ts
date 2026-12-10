import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { includedByCheckout, readGitBlob } from './git-read';

const GIT_ENV = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-read-')));
const plain = path.join(root, 'plain');
fs.mkdirSync(plain);
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'ignore' });

afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('readGitBlob', () => {
  const repo = path.join(root, 'shared');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"dontAsk"}}');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{"permissions":{}}');
  git(repo, 'commit', '-q', '-am', 'checkout');
  const failure = (promise: Promise<string>) => promise.then(() => 'read', (error: NodeJS.ErrnoException) => error.code ?? 'failed');

  it('reads the file at the base ref, not the working tree’s', async () => {
    expect(await readGitBlob(repo, 'base', '.claude/settings.json', 1024, GIT_ENV)).toBe('{"permissions":{"defaultMode":"dontAsk"}}');
    const sha = execFileSync('git', ['-C', repo, 'rev-parse', 'base'], { env: GIT_ENV }).toString().trim();
    expect(await readGitBlob(repo, sha, '.claude/settings.json', 1024, GIT_ENV)).toBe('{"permissions":{"defaultMode":"dontAsk"}}');
  });

  it('fails with ENOENT for a path the ref’s commit doesn’t have, and EFBIG past the bound', async () => {
    expect(await failure(readGitBlob(repo, 'base', '.claude/settings.local.json', 1024, GIT_ENV))).toBe('ENOENT');
    expect(await failure(readGitBlob(repo, 'base', '.claude/settings.json', 8, GIT_ENV))).toBe('EFBIG');
  });

  it('fails with ENOREF for a ref that names no commit, never with ENOENT', async () => {
    expect(await failure(readGitBlob(repo, 'no-such-branch', '.claude/settings.json', 1024, GIT_ENV))).toBe('ENOREF');
    expect(await failure(readGitBlob(repo, 'refs/heads/no-such-branch', '.claude/settings.json', 1024, GIT_ENV))).toBe('ENOREF');
    expect(await failure(readGitBlob(repo, 'f'.repeat(40), '.claude/settings.json', 1024, GIT_ENV))).toBe('ENOREF');
  });

  it('fails with ENOREF for a base branch origin has that the checkout never fetched', async () => {
    const clone = path.join(root, 'clone-stale');
    execFileSync('git', ['clone', '-q', repo, clone], { env: GIT_ENV, stdio: 'ignore' });
    git(repo, 'branch', 'pushed-later');
    expect(await failure(readGitBlob(clone, 'pushed-later', '.claude/settings.json', 1024, GIT_ENV))).toBe('ENOREF');
  });

  it('reads a base branch that is only on origin, as the worktree manager resolves it, and a full ref as it is', async () => {
    const clone = path.join(root, 'clone');
    execFileSync('git', ['clone', '-q', repo, clone], { env: GIT_ENV, stdio: 'ignore' });
    expect(execFileSync('git', ['-C', clone, 'branch', '--list', 'base'], { env: GIT_ENV }).toString()).toBe('');
    expect(await readGitBlob(clone, 'base', '.claude/settings.json', 1024, GIT_ENV)).toBe('{"permissions":{"defaultMode":"dontAsk"}}');
    expect(await readGitBlob(clone, 'refs/remotes/origin/base', '.claude/settings.json', 1024, GIT_ENV))
      .toBe('{"permissions":{"defaultMode":"dontAsk"}}');
    expect(await readGitBlob(repo, 'refs/heads/base', '.claude/settings.json', 1024, GIT_ENV)).toBe('{"permissions":{"defaultMode":"dontAsk"}}');
  });

  it('reads a local branch before origin’s of the same name, as the worktree manager does', async () => {
    const clone = path.join(root, 'clone-ahead');
    execFileSync('git', ['clone', '-q', '-b', 'base', repo, clone], { env: GIT_ENV, stdio: 'ignore' });
    fs.writeFileSync(path.join(clone, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"plan"}}');
    git(clone, 'commit', '-q', '-am', 'local');
    expect(await readGitBlob(clone, 'base', '.claude/settings.json', 1024, GIT_ENV)).toBe('{"permissions":{"defaultMode":"plan"}}');
  });

  it('fails with no errno for a folder outside git, a folder at the path, or a git that can’t run', async () => {
    expect(await failure(readGitBlob(plain, 'base', '.claude/settings.json', 1024, { ...GIT_ENV, GIT_CEILING_DIRECTORIES: root }))).toBe('failed');
    expect(await failure(readGitBlob(repo, 'base', '.claude', 1024, GIT_ENV))).toBe('failed');
    expect(await failure(readGitBlob(repo, 'base', '.claude/settings.json', 1024, { ...GIT_ENV, PATH: '/nonexistent' }))).toBe('failed');
  });
});

/* The sidecar's rule is _included_files() in cowork-server's
   cowork/factory/worktrees.py: an untracked file the include file's patterns
   match and Git ignores. */
describe('includedByCheckout', () => {
  const FILE = '.codex/config.toml';
  let count = 0;
  /* Whether the copy takes FILE from `folder`'s repository. */
  const takes = async (folder: string) => (await includedByCheckout(folder, FILE, GIT_ENV)) !== null;

  /* A checkout with one commit, the files `files` names written after it, and nothing staged. */
  function checkout(files: Record<string, string>, tracked: Record<string, string> = {}): string {
    const folder = path.join(root, `include-${count++}`);
    fs.mkdirSync(folder);
    git(folder, 'init', '-q');
    for (const [name, text] of Object.entries(tracked)) {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), text);
      git(folder, 'add', '-f', name);
    }
    git(folder, 'commit', '-q', '--allow-empty', '-m', 'base');
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), text);
    }
    return folder;
  }

  it.each([
    ['the file itself', '.codex/config.toml\n'],
    ['its folder', '.codex/\n'],
    ['a pattern', '*.toml\n'],
  ])('takes an ignored file the include file lists by %s', async (_case, include) => {
    const folder = checkout({ '.gitignore': '.codex/\n', '.worktreeinclude': include, [FILE]: '' });
    expect(await includedByCheckout(folder, FILE, GIT_ENV)).toBe(path.join(fs.realpathSync(folder), FILE));
  });

  it('takes no ignored file the include file doesn’t list, and none with no include file', async () => {
    expect(await takes(checkout({ '.gitignore': '.codex/\n', '.worktreeinclude': '.env\n', [FILE]: '' }))).toBe(false);
    expect(await takes(checkout({ '.gitignore': '.codex/\n', [FILE]: '' }))).toBe(false);
  });

  it('takes no listed file Git doesn’t ignore, and none Git tracks', async () => {
    expect(await takes(checkout({ '.worktreeinclude': '.codex/\n', [FILE]: '' }))).toBe(false);
    expect(await takes(checkout({ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/\n' }, { [FILE]: '' }))).toBe(false);
  });

  it('takes no file an include file that is a folder would list, as Python’s is_file() refuses it', async () => {
    const folder = checkout({ '.gitignore': '.codex/\n', [FILE]: '', '.worktreeinclude/x': '' });
    expect(await takes(folder)).toBe(false);
  });

  it('reads a checkout in a subfolder by its repository’s top level, as the sidecar copies from there', async () => {
    const top = checkout({ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/\n', [FILE]: '', 'apps/web/readme': '' });
    expect(await includedByCheckout(path.join(top, 'apps/web'), FILE, GIT_ENV)).toBe(path.join(fs.realpathSync(top), FILE));
    const nested = checkout({ 'apps/web/.gitignore': '.codex/\n', 'apps/web/.worktreeinclude': '.codex/\n', 'apps/web/.codex/config.toml': '' });
    expect(await takes(path.join(nested, 'apps/web'))).toBe(false);
  });

  it('throws when Git can’t answer', async () => {
    fs.writeFileSync(path.join(plain, '.worktreeinclude'), '.codex/\n');
    await expect(includedByCheckout(plain, FILE, { ...GIT_ENV, GIT_CEILING_DIRECTORIES: root })).rejects.toThrow();
    const folder = checkout({ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/\n', [FILE]: '' });
    await expect(includedByCheckout(folder, FILE, { ...GIT_ENV, PATH: '/nonexistent' })).rejects.toThrow();
  });

  /* Checkouts whose answers differ between the rule's steps: listed and
     ignored, listed by a pattern beside another match, ignored but not
     listed, listed but not ignored, tracked, and listed then excluded. */
  const CASES: [Record<string, string>, Record<string, string>][] = [
    [{ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/\n', [FILE]: '' }, {}],
    [{ '.gitignore': '*.toml\n', '.worktreeinclude': '.codex/config.toml\n', [FILE]: '', 'other.toml': '' }, {}],
    [{ '.gitignore': '.codex/\n', '.worktreeinclude': '.env\n', [FILE]: '', '.env': '' }, {}],
    [{ '.worktreeinclude': '.codex/\n', [FILE]: '' }, {}],
    [{ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/\n' }, { [FILE]: '' }],
    [{ '.gitignore': '.codex/\n', '.worktreeinclude': '!.codex/config.toml\n.codex/\n', [FILE]: '' }, {}],
    [{ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/*\n!.codex/config.toml\n', [FILE]: '' }, {}],
    [{ '.gitignore': '.codex/\n', [FILE]: '', '.worktreeinclude/x': '' }, {}],
  ];

  it('answers as the sidecar’s two Git calls over the whole checkout do', async () => {
    for (const [files, tracked] of CASES) {
      const folder = checkout(files, tracked);
      let expected = false;
      if (fs.statSync(path.join(folder, '.worktreeinclude')).isFile()) {
        /* _included_files()'s calls, as it makes them, with no path named. */
        const listed = execFileSync('git', ['-C', folder, 'ls-files', '-z', '--others', '--ignored', `--exclude-from=${path.join(folder, '.worktreeinclude')}`],
          { env: GIT_ENV }).toString().split('\0').filter(Boolean);
        if (listed.length > 0) {
          try {
            expected = execFileSync('git', ['-C', folder, 'check-ignore', '-z', '--stdin'], { env: GIT_ENV, input: listed.join('\0') + '\0' })
              .toString().split('\0').includes(FILE);
          } catch (error) {
            if ((error as { status?: number }).status !== 1) throw error;
          }
        }
      }
      expect(await takes(folder)).toBe(expected);
    }
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('answers as the paired sidecar’s _included_files() does', async () => {
    const folders = CASES.map(([files, tracked]) => checkout(files, tracked));
    const lines = [
      'import json, sys',
      'from pathlib import Path',
      'from cowork.coding.workspace import GitRunner',
      'from cowork.factory.worktrees import _included_files',
      `print(json.dumps([${JSON.stringify(FILE)} in _included_files(GitRunner(), Path(folder)) for folder in json.loads(sys.argv[1])]))`,
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', lines.join('\n'), JSON.stringify(folders)],
      { encoding: 'utf8', timeout: 90_000, env: { ...process.env, ...GIT_ENV } });
    const sidecarAnswers = JSON.parse(output) as boolean[];
    expect(sidecarAnswers).toContain(true);
    expect(await Promise.all(folders.map(takes))).toEqual(sidecarAnswers);
  }, 90_000);
});
