import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLAUDE_TRUST_TARGET_MAX_CHARS, CLAUDE_TRUST_WAIT_FOLDERS_MAX, NO_CLAUDE_TRUST, type ClaudeTrust,
} from '../../shared/factory-contract';
import type { ClaudeTrustReading } from '../../shared/factory-launch';
import {
  claudeAddDirs, diskTrustWrites, parseClaudeTrust, readClaudeTrustFolders, recordClaudeTrust, trustedFolders, trustRoot, trustWaitFolders,
  trustWaitOrder, TRUST_LOCK_WAIT_MS, type GitRoots, type TrustRootDeps, type TrustWaitInput, type TrustWriteDeps,
} from './claude-trust';
import type { PreparedWorktree } from './worktrees';

const worktree = (worktreeId: string, resourceId: string | null, path: string): PreparedWorktree => (
  { worktreeId, resourceId, path, commit: 'abc1234', sourceDirty: false, reused: false }
);
const trust = (overrides: Partial<ClaudeTrust>): ClaudeTrust => ({ ...NO_CLAUDE_TRUST, ...overrides });

describe('parseClaudeTrust', () => {
  it("reads an answer without the field as no answers, and a list left out as empty", () => {
    expect(parseClaudeTrust(undefined)).toEqual(NO_CLAUDE_TRUST);
    expect(parseClaudeTrust({ trusted_resources: ['repo-a'] })).toEqual(trust({ trusted_resources: ['repo-a'] }));
  });

  it('takes each list as sent', () => {
    const sent = { trusted_resources: ['a'], declined_resources: ['b'], trusted_folders: ['/x'], declined_folders: ['/y'] };
    expect(parseClaudeTrust(sent)).toEqual(sent);
  });

  it('refuses a field out of shape, a relative or NUL folder, and an empty resource id', () => {
    for (const bad of [null, [], 'x', { trusted_folders: ['x'] }, { declined_folders: ['/a\0b'] }, { trusted_resources: [''] },
      { declined_resources: [1] }, { trusted_folders: '/x' }]) {
      expect(parseClaudeTrust(bad)).toBeNull();
    }
  });
});

describe('claudeAddDirs', () => {
  const others = [worktree('wt_2', 'res_2', '/w/2'), worktree('wt_3', 'res_3', '/w/3'), worktree('wt_4', null, '/w/4')];

  it("drops each declined repository's worktree and each declined extra folder, keeping the order", () => {
    expect(claudeAddDirs({ others, extraFolders: ['/n', '/p', '/q'], trust: trust({ declined_resources: ['res_2'], declined_folders: ['/p'] }) }))
      .toEqual({ others: [others[1], others[2]], extraFolders: ['/n', '/q'] });
  });

  it('drops nothing on no answers or on yes answers', () => {
    for (const answers of [NO_CLAUDE_TRUST, trust({ trusted_resources: ['res_2', 'res_3'], trusted_folders: ['/n'] })]) {
      expect(claudeAddDirs({ others, extraFolders: ['/n'], trust: answers })).toEqual({ others, extraFolders: ['/n'] });
    }
  });
});

describe('trustedFolders', () => {
  it('names each worktree whose repository the person trusted, the working one included, then each trusted extra folder', () => {
    const worktrees = [worktree('wt_1', 'res_1', '/w/1'), worktree('wt_2', 'res_2', '/w/2'), worktree('wt_3', null, '/w/3')];
    expect(trustedFolders({ worktrees, extraFolders: ['/n', '/p'], trust: trust({ trusted_resources: ['res_1'], trusted_folders: ['/p'], declined_resources: ['res_2'] }) }))
      .toEqual(['/w/1', '/p']);
    expect(trustedFolders({ worktrees, extraFolders: ['/n'], trust: NO_CLAUDE_TRUST })).toEqual([]);
  });
});

describe('trustRoot', () => {
  const deps = (roots: Record<string, GitRoots | null>, links: Record<string, string> = {}): TrustRootDeps => ({
    gitRoots: vi.fn(async (folder: string) => (folder in roots ? roots[folder] : { kind: 'not_repository' as const })),
    realpath: vi.fn(async (path: string) => links[path] ?? path),
    home: '/Users/me',
  });

  it("keys a main checkout's root and each of its linked worktrees on the main checkout's root", async () => {
    const roots = {
      '/Users/me/src/repo': { kind: 'repository', topLevel: '/Users/me/src/repo', commonDir: '/Users/me/src/repo/.git' },
      '/Users/me/.cowork/worktrees/wt_1': { kind: 'repository', topLevel: '/Users/me/.cowork/worktrees/wt_1', commonDir: '/Users/me/src/repo/.git' },
    } as const;
    for (const folder of Object.keys(roots)) expect(await trustRoot(folder, deps(roots))).toEqual({ root: '/Users/me/src/repo', repository: true });
  });

  it('keys a folder in no repository on its realpath', async () => {
    expect(await trustRoot('/Users/me/notes', deps({}, { '/Users/me/notes': '/Volumes/data/notes' }))).toEqual({ root: '/Volumes/data/notes', repository: false });
  });

  it('keys a checkout reached through a link by realpath', async () => {
    const roots = { '/Users/me/link': { kind: 'repository', topLevel: '/Volumes/src/repo', commonDir: '/Volumes/src/repo/.git' } } as const;
    expect(await trustRoot('/Users/me/link', deps(roots, { '/Users/me/link': '/Volumes/src/repo' }))).toEqual({ root: '/Volumes/src/repo', repository: true });
  });

  it('refuses a folder inside a repository that is not a checkout root, since Claude Code would trust the whole repository', async () => {
    const roots = { '/Users/me/src/repo/docs': { kind: 'repository', topLevel: '/Users/me/src/repo', commonDir: '/Users/me/src/repo/.git' } } as const;
    expect(await trustRoot('/Users/me/src/repo/docs', deps(roots))).toEqual({
      refused: 'inside_repository', inside: '/Users/me/src/repo', repositoryRoot: '/Users/me/src/repo',
    });
    const bare = { '/Users/me/src/repo.git/hooks': { kind: 'repository', topLevel: '/Users/me/src/repo.git', commonDir: '/Users/me/src/repo.git' } } as const;
    expect(await trustRoot('/Users/me/src/repo.git/hooks', deps(bare))).toEqual({
      refused: 'inside_repository', inside: '/Users/me/src/repo.git', repositoryRoot: null,
    });
  });

  it('refuses a bare repository, which has no checkout root', async () => {
    const roots = { '/Users/me/src/repo.git': { kind: 'repository', topLevel: '/Users/me/src/repo.git', commonDir: '/Users/me/src/repo.git' } } as const;
    expect(await trustRoot('/Users/me/src/repo.git', deps(roots))).toEqual({ refused: 'no_checkout_root' });
  });

  it("refuses the home folder, a home folder's repository, the filesystem root, and a relative or NUL path", async () => {
    expect(await trustRoot('/Users/me', deps({}))).toEqual({ refused: 'not_allowed' });
    const homeRepo = { '/Users/me': { kind: 'repository', topLevel: '/Users/me', commonDir: '/Users/me/.git' } } as const;
    expect(await trustRoot('/Users/me', deps(homeRepo))).toEqual({ refused: 'not_allowed' });
    expect(await trustRoot('/', deps({}))).toEqual({ refused: 'not_allowed' });
    expect(await trustRoot('/Users/me/link-home', deps({}, { '/Users/me/link-home': '/Users/me' }))).toEqual({ refused: 'not_allowed' });
    for (const folder of ['notes', '/Users/me/a\0b']) expect(await trustRoot(folder, deps({}))).toEqual({ refused: 'not_allowed' });
  });

  it("refuses a folder git can't place", async () => {
    expect(await trustRoot('/Users/me/src/repo', deps({ '/Users/me/src/repo': null }))).toEqual({ refused: 'git_unknown' });
  });

  it("answers missing for a folder that isn't there, and throws on a read that failed", async () => {
    const failing = (code: string): TrustRootDeps => ({
      gitRoots: async () => ({ kind: 'not_repository' }),
      realpath: async () => { throw Object.assign(new Error(code), { code }); },
      home: '/Users/me',
    });
    for (const code of ['ENOENT', 'ENOTDIR']) expect(await trustRoot('/Users/me/gone', failing(code))).toEqual({ refused: 'missing' });
    await expect(trustRoot('/Users/me/gone', failing('EIO'))).rejects.toThrow('EIO');
  });
});

describe('recordClaudeTrust', () => {
  let dir: string;
  let file: string;
  const ROOT = '/Users/me/src/repo';

  /* A config like the user's own: 30 top-level keys and 20 project entries,
     written as Claude Code writes it, with two spaces and no final newline. */
  function plantedConfig(): Record<string, unknown> {
    const config: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) config[`key${i}`] = i % 3 === 0 ? { nested: [i, `v${i}`, null, true] } : `value ${i} é ✓`;
    const projects: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      projects[`/Users/me/src/p${i}`] = { allowedTools: [], hasTrustDialogAccepted: i % 2 === 0, mcpServers: { [`s${i}`]: { command: 'x' } } };
    }
    projects[ROOT] = { allowedTools: ['Bash'], hasTrustDialogAccepted: false, lastCost: 1.25 };
    config.projects = projects;
    return config;
  }

  async function plant(config: unknown = plantedConfig(), mode = 0o600): Promise<string> {
    const text = JSON.stringify(config, null, 2);
    await writeFile(file, text, { mode });
    await chmod(file, mode);
    return text;
  }

  const fast = (overrides: Partial<TrustWriteDeps> = {}): TrustWriteDeps => {
    let clock = 0;
    return { ...diskTrustWrites, platform: 'darwin', now: () => clock, sleep: async (ms) => { clock += ms; }, ...overrides };
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'claude-trust-'));
    file = join(dir, '.claude.json');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('sets only hasTrustDialogAccepted for each root, keeping every other key, the format and the mode', async () => {
    await plant();
    const before = plantedConfig();
    const fresh = '/Users/me/notes';
    expect(await recordClaudeTrust(file, [ROOT, fresh, ROOT], fast())).toEqual({ kind: 'recorded', roots: [ROOT, fresh] });
    const text = await readFile(file, 'utf8');
    const after = JSON.parse(text) as Record<string, Record<string, unknown>>;
    const expected = structuredClone(before) as Record<string, Record<string, unknown>>;
    (expected.projects[ROOT] as Record<string, unknown>).hasTrustDialogAccepted = true;
    expected.projects[fresh] = { hasTrustDialogAccepted: true };
    expect(after).toEqual(expected);
    expect(text).toBe(JSON.stringify(expected, null, 2));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['.claude.json']);
  });

  it('adds projects to a config that has none', async () => {
    await plant({ numStartups: 3 });
    expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'recorded', roots: [ROOT] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ numStartups: 3, projects: { [ROOT]: { hasTrustDialogAccepted: true } } });
  });

  it('writes nothing when every root is trusted already', async () => {
    const config = plantedConfig();
    (config.projects as Record<string, Record<string, unknown>>)[ROOT].hasTrustDialogAccepted = true;
    const text = await plant(config);
    const lock = vi.fn(diskTrustWrites.lock);
    expect(await recordClaudeTrust(file, [ROOT], fast({ lock }))).toEqual({ kind: 'already' });
    expect(await readFile(file, 'utf8')).toBe(text);
    expect(lock).not.toHaveBeenCalled();
  });

  it('records a repository under a folder trusted earlier, since Claude Code reads a repository only by its own entry', async () => {
    await plant({ projects: { '/Users/me/src': { hasTrustDialogAccepted: true } } });
    expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'recorded', roots: [ROOT] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ projects: {
      '/Users/me/src': { hasTrustDialogAccepted: true }, [ROOT]: { hasTrustDialogAccepted: true },
    } });
  });

  it("waits on Claude Code's lock, never takes it from its holder, and writes nothing when it stays held", async () => {
    const text = await plant();
    await mkdir(`${file}.lock`);
    expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'skipped', reason: 'lock_busy' });
    expect(await readFile(file, 'utf8')).toBe(text);
    expect((await stat(`${file}.lock`)).isDirectory()).toBe(true);
  });

  it('writes once the lock is let go within the wait, and lets go of its own lock', async () => {
    await plant();
    await mkdir(`${file}.lock`);
    let clock = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      if (clock >= TRUST_LOCK_WAIT_MS / 2) await rm(`${file}.lock`, { recursive: true, force: true });
    };
    expect(await recordClaudeTrust(file, [ROOT], fast({ now: () => clock, sleep }))).toEqual({ kind: 'recorded', roots: [ROOT] });
    await expect(stat(`${file}.lock`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps a key another writer saved between the first read and the lock', async () => {
    await plant();
    const lock = async (path: string) => {
      const config = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      await writeFile(file, JSON.stringify({ ...config, savedMeanwhile: 1 }, null, 2));
      await diskTrustWrites.lock(path);
    };
    expect(await recordClaudeTrust(file, [ROOT], fast({ lock }))).toEqual({ kind: 'recorded', roots: [ROOT] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ savedMeanwhile: 1, projects: { [ROOT]: { hasTrustDialogAccepted: true } } });
  });

  it("writes nothing when the read fails, as on EMFILE, and leaves the file as it was", async () => {
    const text = await plant();
    const rename = vi.fn(diskTrustWrites.rename);
    const files = { readText: async () => { throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }); } };
    expect(await recordClaudeTrust(file, [ROOT], fast({ files, rename }))).toEqual({ kind: 'skipped', reason: 'unreadable' });
    expect(rename).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe(text);
  });

  it('writes nothing when the read under the lock fails, and lets go of the lock', async () => {
    const text = await plant();
    let reads = 0;
    const files = {
      readText: async (path: string, maxBytes: number) => {
        reads += 1;
        if (reads === 2) throw Object.assign(new Error('EIO'), { code: 'EIO' });
        return diskTrustWrites.files.readText(path, maxBytes);
      },
    };
    expect(await recordClaudeTrust(file, [ROOT], fast({ files }))).toEqual({ kind: 'skipped', reason: 'unreadable' });
    expect(await readFile(file, 'utf8')).toBe(text);
    await expect(stat(`${file}.lock`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('makes no file when there is none: Claude Code makes it at its first start', async () => {
    expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'skipped', reason: 'missing' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('writes nothing through a link, nor over a file that is no JSON object or whose entry is no object', async () => {
    const target = join(dir, 'real.json');
    await writeFile(target, JSON.stringify(plantedConfig(), null, 2));
    await symlink(target, file);
    const linked = await readFile(target, 'utf8');
    expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'skipped', reason: 'unreadable' });
    expect(await readFile(target, 'utf8')).toBe(linked);
    await rm(file);
    for (const config of ['[]', '{"projects":[]}', `{"projects":{"${ROOT}":"x"}}`, '{not json']) {
      await writeFile(file, config);
      expect(await recordClaudeTrust(file, [ROOT], fast())).toEqual({ kind: 'skipped', reason: 'unreadable' });
      expect(await readFile(file, 'utf8')).toBe(config);
    }
  });

  it('removes its own file and leaves the config as it was when the rename fails', async () => {
    const text = await plant();
    const rename = async () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await recordClaudeTrust(file, [ROOT], fast({ rename }))).toEqual({ kind: 'skipped', reason: 'write_failed' });
    expect(await readFile(file, 'utf8')).toBe(text);
    expect(await readdir(dir)).toEqual(['.claude.json']);
  });

  it('answers readback_failed when another writer replaces the file right after the rename', async () => {
    const text = await plant();
    const rename = async (from: string, to: string) => {
      await diskTrustWrites.rename(from, to);
      await writeFile(file, text);
    };
    expect(await recordClaudeTrust(file, [ROOT], fast({ rename }))).toEqual({ kind: 'readback_failed' });
  });

  it('writes nothing on Windows', async () => {
    const text = await plant();
    expect(await recordClaudeTrust(file, [ROOT], fast({ platform: 'win32' }))).toEqual({ kind: 'skipped', reason: 'platform' });
    expect(await readFile(file, 'utf8')).toBe(text);
  });
});

describe('readClaudeTrustFolders', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'claude-trust-read-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("answers each folder in order: trusted, not trusted, or why it has no root, and null when the config can't be read", async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: { '/Users/me/src/repo': { hasTrustDialogAccepted: true }, '/Users/me/notes': {} } }));
    const deps: TrustRootDeps = {
      gitRoots: async (folder) => (folder === '/Users/me/wt'
        ? { kind: 'repository', topLevel: '/Users/me/wt', commonDir: '/Users/me/src/repo/.git' }
        : { kind: 'not_repository' }),
      realpath: async (path) => path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/wt', '/Users/me/notes', '/Users/me'], file, deps)).toEqual([
      { kind: 'trusted' }, { kind: 'not_trusted' }, { kind: 'no_root', refused: 'not_allowed' },
    ]);
    expect(await readClaudeTrustFolders(['/Users/me/wt'], join(dir, 'none.json'), deps)).toEqual([{ kind: 'not_trusted' }]);
    /* As Claude Code 2.1.352 reads trust: a trusted folder above a folder in
       no repository covers it, but not a repository under it, which Claude
       Code still asks about; an untrusted entry above, or a trusted sibling,
       covers nothing. */
    await writeFile(file, JSON.stringify({ projects: {
      '/Users/me/src': { hasTrustDialogAccepted: true }, '/Users/me/other': { hasTrustDialogAccepted: false },
      '/Users/me/notes-old': { hasTrustDialogAccepted: true },
    } }));
    expect(await readClaudeTrustFolders(['/Users/me/wt', '/Users/me/src/plain', '/Users/me/other/x', '/Users/me/notes'], file, deps))
      .toEqual([{ kind: 'not_trusted' }, { kind: 'trusted' }, { kind: 'not_trusted' }, { kind: 'not_trusted' }]);
    await writeFile(file, '{not json');
    expect(await readClaudeTrustFolders(['/Users/me/wt'], file, deps)).toBeNull();
  });

  it('names the checkout a folder inside a repository sits inside, as git names it', async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: {} }));
    const deps: TrustRootDeps = {
      gitRoots: async () => ({ kind: 'repository', topLevel: '/Users/me/code/cowork', commonDir: '/Users/me/code/cowork/.git' }),
      realpath: async (path) => path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/code/cowork/docs'], file, deps)).toEqual([
      { kind: 'no_root', refused: 'inside_repository', inside: '/Users/me/code/cowork' },
    ]);
  });

  it("reads a folder inside a repository as trusted when Claude Code trusts the repository's main checkout, which covers it", async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: { '/Users/me/code/cowork': { hasTrustDialogAccepted: true } } }));
    const deps: TrustRootDeps = {
      gitRoots: async () => ({ kind: 'repository', topLevel: '/Users/me/wt/cowork', commonDir: '/Users/me/code/cowork/.git' }),
      realpath: async (path) => path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/wt/cowork/docs'], file, deps)).toEqual([{ kind: 'trusted' }]);
  });
});

describe('trustWaitFolders', () => {
  const TRUSTED: ClaudeTrustReading = { kind: 'trusted' };
  const NOT_TRUSTED: ClaudeTrustReading = { kind: 'not_trusted' };
  const launch: TrustWaitInput = {
    worktrees: [{ path: '/w/app', resourceId: 'res_1' }, { path: '/w/api', resourceId: 'res_2' }, { path: '/w/web', resourceId: 'res_3' }],
    extraFolders: ['/Users/me/notes', '/Users/me/Library Pages'],
    libraryFolders: ['/Users/me/Library Pages', '/Users/me/other-project-pages'],
  };

  it("names the working folder first, then each --add-dir folder in the launch's order, and only the working folder as working", () => {
    expect(trustWaitOrder(launch)).toEqual(['/w/app', '/w/api', '/w/web', '/Users/me/notes', '/Users/me/Library Pages']);
    const named = trustWaitFolders({ ...launch, platform: 'darwin', readings: Array(5).fill(NOT_TRUSTED) });
    expect(named?.map((entry) => [entry.folder, entry.working])).toEqual([
      ['/w/app', true], ['/w/api', false], ['/w/web', false], ['/Users/me/notes', false], ['/Users/me/Library Pages', false],
    ]);
  });

  it('leaves out each folder whose root Claude Code trusts after the write', () => {
    const named = trustWaitFolders({ ...launch, platform: 'darwin', readings: [TRUSTED, NOT_TRUSTED, TRUSTED, TRUSTED, NOT_TRUSTED] });
    expect(named?.map((entry) => entry.folder)).toEqual(['/w/api', '/Users/me/Library Pages']);
  });

  it("names a worktree by its resource and an extra folder by its path, each with its last part, and marks the Project's Library folder", () => {
    expect(trustWaitFolders({ ...launch, platform: 'darwin', readings: [TRUSTED, NOT_TRUSTED, TRUSTED, NOT_TRUSTED, NOT_TRUSTED] })).toEqual([
      { kind: 'repository', target: 'res_2', name: 'api', folder: '/w/api', library: false, working: false, answerable: true },
      { kind: 'extra_folder', target: '/Users/me/notes', name: 'notes', folder: '/Users/me/notes', library: false, working: false, answerable: true },
      {
        kind: 'extra_folder', target: '/Users/me/Library Pages', name: 'Library Pages', folder: '/Users/me/Library Pages',
        library: true, working: false, answerable: true,
      },
    ]);
  });

  it('names a working folder the person declined as one the Project answers: Claude Code asks for it in the tab', () => {
    const [working] = trustWaitFolders({ ...launch, platform: 'darwin', readings: [NOT_TRUSTED, TRUSTED, TRUSTED, TRUSTED, TRUSTED] }) ?? [];
    expect(working).toEqual({ kind: 'repository', target: 'res_1', name: 'app', folder: '/w/app', library: false, working: true, answerable: true });
  });

  it('names a folder inside a repository, or any folder with no root, as one only the tab answers', () => {
    const inside: ClaudeTrustReading = { kind: 'no_root', refused: 'inside_repository', inside: '/Users/me/src/api' };
    const home: ClaudeTrustReading = { kind: 'no_root', refused: 'not_allowed' };
    const named = trustWaitFolders({ ...launch, platform: 'darwin', readings: [TRUSTED, inside, TRUSTED, home, TRUSTED] });
    expect(named?.map((entry) => [entry.folder, entry.answerable])).toEqual([['/w/api', false], ['/Users/me/notes', false]]);
    /* Only the folder inside a repository names the checkout it sits inside. */
    expect(named?.map((entry) => entry.inside)).toEqual(['/Users/me/src/api', undefined]);
    expect(named?.[1]).not.toHaveProperty('inside');
  });

  it('answers no folder on Windows, where Cowork records no lasting trust, so Answer never starts the agent into the same prompt', () => {
    const readings = Array(5).fill(NOT_TRUSTED);
    expect(trustWaitFolders({ ...launch, platform: 'darwin', readings })?.map((entry) => entry.answerable)).toEqual(Array(5).fill(true));
    expect(trustWaitFolders({ ...launch, platform: 'linux', readings })?.map((entry) => entry.answerable)).toEqual(Array(5).fill(true));
    expect(trustWaitFolders({ ...launch, platform: 'win32', readings })?.map((entry) => entry.answerable)).toEqual(Array(5).fill(false));
  });

  it('names a worktree of no known resource by its path, as one only the tab answers, and sends no list when that path is past a target', () => {
    const own = { ...launch, worktrees: [{ path: '/Users/me/project', resourceId: null }] as const, extraFolders: [] };
    expect(trustWaitFolders({ ...own, platform: 'darwin', readings: [NOT_TRUSTED] })).toEqual([
      { kind: 'repository', target: '/Users/me/project', name: 'project', folder: '/Users/me/project', library: false, working: true, answerable: false },
    ]);
    const long = '/' + 'a'.repeat(CLAUDE_TRUST_TARGET_MAX_CHARS);
    expect(trustWaitFolders({ ...own, platform: 'darwin', worktrees: [{ path: long, resourceId: null }], readings: [NOT_TRUSTED] })).toBeNull();
    expect(trustWaitFolders({ ...own, platform: 'darwin', worktrees: [{ path: long, resourceId: 'res_9' }], readings: [NOT_TRUSTED] })).toHaveLength(1);
  });

  it('names at most CLAUDE_TRUST_WAIT_FOLDERS_MAX folders, the first ones', () => {
    const extraFolders = Array.from({ length: CLAUDE_TRUST_WAIT_FOLDERS_MAX + 4 }, (_, at) => `/Users/me/f${at}`);
    const named = trustWaitFolders({ ...launch, platform: 'darwin', extraFolders, readings: Array(3 + extraFolders.length).fill(NOT_TRUSTED) });
    expect(CLAUDE_TRUST_WAIT_FOLDERS_MAX).toBe(81);
    expect(named).toHaveLength(CLAUDE_TRUST_WAIT_FOLDERS_MAX);
    expect(named?.at(-1)?.folder).toBe(`/Users/me/f${CLAUDE_TRUST_WAIT_FOLDERS_MAX - 4}`);
  });

  it('throws on readings that are not one per folder', () => {
    expect(() => trustWaitFolders({ ...launch, platform: 'darwin', readings: [NOT_TRUSTED] })).toThrow();
    expect(() => trustWaitFolders({ ...launch, platform: 'darwin', readings: Array(6).fill(NOT_TRUSTED) })).toThrow();
  });
});
