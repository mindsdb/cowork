import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GH_ASK_GROUPS, GH_WRITE_COMMANDS } from './ask-rules';
import { findOnTabPath } from './claude-cli';
import {
  buildCodexRules, CODEX_RULES_IGNORE, codexPromptRules, remoteRepository, writeCodexRules,
  type CodexPromptRule, type CodexRulesLaunch,
} from './codex-rules';

const run = promisify(execFile);

/* Codex's rule matching, as `codex execpolicy check` 0.175.0 answers it:
   a rule matches a command whose first words equal its places one by one,
   a place with alternatives taking any of them, and the command may run on
   past the pattern. Every Cowork rule asks, so any match asks. */
function codexDecision(rules: readonly CodexPromptRule[], command: readonly string[]): 'prompt' | null {
  const matches = rules.some(({ pattern }) => pattern.length <= command.length && pattern.every((place, at) =>
    typeof place === 'string' ? place === command[at] : place.includes(command[at])));
  return matches ? 'prompt' : null;
}

/* A command of the both-ways set: whether it writes, whether the rules are
   known to miss it, and the decision Codex gave it against the rules the
   first Codex tab build wrote (`before`, with no per-launch words) and
   against buildCodexRules(launch) (`codex`), null for no matching rule. */
interface BothWaysRow {
  readonly command: readonly string[];
  readonly write: boolean;
  readonly known_miss: boolean;
  readonly before: 'prompt' | null;
  readonly codex: 'prompt' | null;
}

interface BothWays {
  readonly codex_version: string;
  readonly launch: CodexRulesLaunch;
  readonly rows: readonly BothWaysRow[];
}

/* Captured with `codex execpolicy check -r <file> -- <command>` for each
   row, on the Codex version the fixture names. */
const BOTH_WAYS = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'codex-rules-both-ways.json'), 'utf8')) as BothWays;

const codexPath = findOnTabPath('codex', { PATH: process.env.PATH ?? '' });

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
  return stdout;
}

describe('the rules, both ways', () => {
  const rules = codexPromptRules(BOTH_WAYS.launch);

  it('gives each command of the set the decision Codex gave it', () => {
    for (const row of BOTH_WAYS.rows) {
      expect({ command: row.command.join(' '), decision: codexDecision(rules, row.command) })
        .toEqual({ command: row.command.join(' '), decision: row.codex });
    }
  });

  it('asks for every write but the known misses, never for a read, and asks for everything the earlier rules asked for', () => {
    const writes = BOTH_WAYS.rows.filter((row) => row.write);
    const reads = BOTH_WAYS.rows.filter((row) => !row.write);
    for (const row of BOTH_WAYS.rows) {
      const expected = row.write && !row.known_miss ? 'prompt' : null;
      expect({ command: row.command.join(' '), decision: row.codex }).toEqual({ command: row.command.join(' '), decision: expected });
      if (row.before === 'prompt') expect({ command: row.command.join(' '), lost: row.codex !== 'prompt' }).toEqual({ command: row.command.join(' '), lost: false });
    }
    expect([writes.length, writes.filter((row) => row.before === 'prompt').length, writes.filter((row) => row.codex === 'prompt').length])
      .toEqual([89, 21, 76]);
    expect([reads.length, reads.filter((row) => row.before === 'prompt').length, reads.filter((row) => row.codex === 'prompt').length])
      .toEqual([39, 0, 0]);
  });

  it('asks for each gh group that always asks and each gh write, bare and with the repository flag before each word', () => {
    const [repository] = BOTH_WAYS.launch.repositories;
    for (const group of GH_ASK_GROUPS) {
      for (const command of [['gh', group], ['gh', '-R', repository, group], [`/usr/bin/gh`, `--repo=${repository}`, group, 'x']]) {
        expect({ command: command.join(' '), decision: codexDecision(rules, command) }).toEqual({ command: command.join(' '), decision: 'prompt' });
      }
    }
    for (const words of GH_WRITE_COMMANDS) {
      const forms = [['gh', ...words, '12'], ['env', 'gh', ...words], ['env', `GH_REPO=${repository}`, 'gh', ...words]];
      for (let at = 0; at < words.length; at++) {
        forms.push(['gh', ...words.slice(0, at), '-R', repository, ...words.slice(at)]);
        forms.push(['gh', ...words.slice(0, at), `-R${repository}`, ...words.slice(at)]);
      }
      for (const command of forms) {
        expect({ command: command.join(' '), decision: codexDecision(rules, command) }).toEqual({ command: command.join(' '), decision: 'prompt' });
      }
    }
  });

  it('names no repository flag when the worktree has no GitHub remote', () => {
    const bare = codexPromptRules({ ...BOTH_WAYS.launch, repositories: [] });
    expect(codexDecision(bare, ['gh', 'pr', 'merge', '1'])).toBe('prompt');
    expect(codexDecision(bare, ['gh', '-R', 'example-org/example-repo', 'pr', 'merge', '1'])).toBe(null);
    expect(bare.flatMap((rule) => rule.pattern.flat()).some((word) => word.startsWith('GH_REPO='))).toBe(false);
  });

  it('leaves out a value Codex couldn’t parse, and escapes every other one as a Starlark string', () => {
    const odd = '/Users/u/a "quoted"\\ folder\twith\nlines é';
    const launch = { ...BOTH_WAYS.launch, worktree: odd, pathDirs: ['/bin', '/lone\ud800surrogate'] };
    const words = codexPromptRules(launch).flatMap((rule) => rule.pattern.flat());
    expect(words.some((word) => word.includes('\ud800'))).toBe(false);
    expect(codexDecision(codexPromptRules(launch), ['git', '-C', odd, 'push'])).toBe('prompt');
    const text = buildCodexRules(launch);
    expect(text).toContain(JSON.stringify(odd));
    expect(text.split('\n')).toHaveLength(codexPromptRules(launch).length + 2);
  });
});

describe.skipIf(codexPath === null)('the rules, as Codex reads them', () => {
  let home: string;

  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'codex-rules-check-')); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  /* Codex's own rule check, in a Codex home of its own, so no user file
     takes part. */
  async function check(file: string, command: readonly string[]): Promise<'prompt' | null> {
    const { stdout } = await run(codexPath!, ['execpolicy', 'check', '-r', file, '--', ...command], {
      env: { HOME: home, CODEX_HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8',
    });
    return (JSON.parse(stdout) as { decision?: 'prompt' }).decision ?? null;
  }

  it('parses the generated file and gives each command of the set its recorded decision', async () => {
    const file = join(home, 'cowork.rules');
    await writeFile(file, buildCodexRules(BOTH_WAYS.launch));
    const decisions = await Promise.all(BOTH_WAYS.rows.map(async (row) => ({ command: row.command.join(' '), decision: await check(file, row.command) })));
    expect(decisions).toEqual(BOTH_WAYS.rows.map((row) => ({ command: row.command.join(' '), decision: row.codex })));
  }, 60_000);

  it('parses a file whose words need escapes', async () => {
    const odd = '/Users/u/a "quoted"\\ folder\twith\nlines é';
    const file = join(home, 'cowork.rules');
    await writeFile(file, buildCodexRules({ ...BOTH_WAYS.launch, worktree: odd, pathDirs: ['/bin', '/lone\ud800surrogate'] }));
    expect(await check(file, ['git', '-C', odd, 'push'])).toBe('prompt');
  }, 30_000);
});

describe('the remote a rule names', () => {
  it.each([
    ['https://github.com/Example-Org/example-repo.git', 'Example-Org/example-repo'],
    ['https://github.com/example-org/example-repo/', 'example-org/example-repo'],
    ['git@github.com:example-org/example.repo.git', 'example-org/example.repo'],
    ['ssh://git@github.example.test:2222/example-org/example-repo', 'example-org/example-repo'],
    ['https://user@ghe.example.test/group/example-org/example-repo', 'example-org/example-repo'],
    ['/srv/git/example-repo.git', null],
    ['../example-repo', null],
    ['file:///srv/git/example-repo.git', null],
    ['https://github.com/example-repo', null],
    ['https://github.com/example-org/repo name', null],
  ])('reads %s as %s', (url, expected) => {
    expect(remoteRepository(url)).toBe(expected);
  });
});

describe('writing the rules into a worktree', () => {
  let root: string;
  let repo: string;
  let worktree: string;
  let env: Record<string, string>;

  /* What a launch with no --add-dir in `env` writes, for the remotes given. */
  function expectedRules(repositories: readonly string[]): string {
    return buildCodexRules({ worktree, extraDirs: [], pathDirs: ['/usr/bin', '/bin'], repositories });
  }

  async function makeWorktree(setUp: () => Promise<void> = async () => {}): Promise<void> {
    await mkdir(repo);
    await git(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'README.md'), 'hi\n');
    await setUp();
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-q', '-m', 'init');
    await git(repo, 'worktree', 'add', '-q', '--detach', worktree);
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'codex-rules-'));
    repo = join(root, 'repo');
    worktree = join(root, 'wt');
    env = { PATH: '/usr/bin:/bin:relative/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  const request = (folder: string, sidecarMade = true) => ({ folder, sidecarMade, extraDirs: [], env });

  it('writes cowork.rules and its .gitignore, leaves git status clean and info/exclude alone', async () => {
    await makeWorktree();
    const exclude = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(await writeCodexRules(request(worktree))).toEqual({ ok: true, written: true });
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe(expectedRules([]));
    expect(await readFile(join(worktree, '.codex', 'rules', '.gitignore'), 'utf8')).toBe(CODEX_RULES_IGNORE);
    expect(await git(worktree, 'status', '--porcelain', '-uall')).toBe('');
    expect(await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8')).toBe(exclude);
    expect(await git(repo, 'status', '--porcelain')).toBe('');
  });

  it('names each GitHub remote, as written and in lower case, and each --add-dir folder', async () => {
    await makeWorktree(async () => {
      await git(repo, 'remote', 'add', 'origin', 'https://github.com/Example-Org/Example-Repo.git');
      await git(repo, 'remote', 'add', 'fork', 'git@github.com:someone/example-repo.git');
      await git(repo, 'remote', 'add', 'local', '/srv/git/example-repo.git');
    });
    const other = join(root, 'other');
    expect(await writeCodexRules({ ...request(worktree), extraDirs: [other] })).toEqual({ ok: true, written: true });
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe(buildCodexRules({
      worktree, extraDirs: [other], pathDirs: ['/usr/bin', '/bin'],
      repositories: ['someone/example-repo', 'Example-Org/Example-Repo', 'example-org/example-repo'],
    }));
  });

  it('rewrites the rules at the next launch', async () => {
    await makeWorktree();
    await writeCodexRules(request(worktree));
    await writeFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'stale');
    expect((await writeCodexRules(request(worktree))).ok).toBe(true);
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe(expectedRules([]));
  });

  it('writes nothing into the user’s own checkout, whose .git is a folder', async () => {
    await makeWorktree();
    expect(await writeCodexRules(request(repo))).toEqual({ ok: true, written: false });
    await expect(lstat(join(repo, '.codex'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes nothing into a folder the sidecar didn’t make', async () => {
    await makeWorktree();
    expect(await writeCodexRules(request(worktree, false))).toEqual({ ok: true, written: false });
    await expect(lstat(join(worktree, '.codex'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes nothing into a folder with no repository', async () => {
    const plain = join(root, 'plain');
    await mkdir(plain);
    expect(await writeCodexRules(request(plain))).toEqual({ ok: true, written: false });
  });

  it('keeps a .gitignore the repository tracks there when it ignores the rules', async () => {
    await makeWorktree(async () => {
      await mkdir(join(repo, '.codex', 'rules'), { recursive: true });
      await writeFile(join(repo, '.codex', 'rules', '.gitignore'), '*\n');
      await git(repo, 'add', '-f', '.codex/rules/.gitignore');
    });
    expect(await writeCodexRules(request(worktree))).toEqual({ ok: true, written: true });
    expect(await readFile(join(worktree, '.codex', 'rules', '.gitignore'), 'utf8')).toBe('*\n');
    expect(await git(worktree, 'status', '--porcelain', '-uall')).toBe('');
  });

  it('refuses, and writes no rules, when a .gitignore the repository tracks there doesn’t ignore them', async () => {
    await makeWorktree(async () => {
      await mkdir(join(repo, '.codex', 'rules'), { recursive: true });
      await writeFile(join(repo, '.codex', 'rules', '.gitignore'), '*.local\n');
    });
    expect(await writeCodexRules(request(worktree))).toEqual({ ok: false, cause: 'not_ignored', error: null });
    expect(await readFile(join(worktree, '.codex', 'rules', '.gitignore'), 'utf8')).toBe('*.local\n');
    await expect(lstat(join(worktree, '.codex', 'rules', 'cowork.rules'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(worktree, 'status', '--porcelain', '-uall')).toBe('');
  });

  it('refuses, and leaves the file as it is, when the repository tracks its own cowork.rules', async () => {
    await makeWorktree(async () => {
      await mkdir(join(repo, '.codex', 'rules'), { recursive: true });
      await writeFile(join(repo, '.codex', 'rules', '.gitignore'), '*\n');
      await writeFile(join(repo, '.codex', 'rules', 'cowork.rules'), '# the team’s\n');
      await git(repo, 'add', '-f', '.codex/rules');
    });
    expect(await writeCodexRules(request(worktree))).toMatchObject({ ok: false, cause: 'not_ignored' });
    expect(await readFile(join(worktree, '.codex', 'rules', 'cowork.rules'), 'utf8')).toBe('# the team’s\n');
    expect(await git(worktree, 'status', '--porcelain', '-uall')).toBe('');
  });

  it('refuses a .codex that is a link, and writes nothing through it', async () => {
    await makeWorktree();
    const elsewhere = join(root, 'elsewhere');
    await mkdir(elsewhere);
    await symlink(elsewhere, join(worktree, '.codex'));
    expect(await writeCodexRules(request(worktree))).toMatchObject({ ok: false, cause: 'not_a_directory' });
    await expect(lstat(join(elsewhere, 'rules'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses when git can’t run', async () => {
    await makeWorktree();
    expect(await writeCodexRules({ ...request(worktree), env: { ...env, PATH: '/nonexistent' } }))
      .toMatchObject({ ok: false, cause: 'git_failed' });
    await expect(lstat(join(worktree, '.codex', 'rules', 'cowork.rules'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([1, 2])('leaves nothing git status shows when write %i of the launch fails', async (failing) => {
    await makeWorktree();
    const probe = await open(join(root, 'probe'), 'w');
    const prototype = Object.getPrototypeOf(probe) as { writeFile: (...args: unknown[]) => Promise<void> };
    await probe.close();
    const original = prototype.writeFile;
    let writes = 0;
    vi.spyOn(prototype, 'writeFile').mockImplementation(function (this: unknown, ...args: unknown[]) {
      writes += 1;
      if (writes === failing) return Promise.reject(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
      return original.apply(this, args);
    });
    expect(await writeCodexRules(request(worktree))).toMatchObject({ ok: false, cause: 'write_failed' });
    expect(await git(worktree, 'status', '--porcelain', '-uall', '--ignored')).toBe(failing === 1 ? '' : '!! .codex/rules/.gitignore\n');
    expect((await readdir(join(worktree, '.codex', 'rules'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
