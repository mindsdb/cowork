import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLAUDE_TRUST_TARGET_MAX_CHARS, CLAUDE_TRUST_WAIT_FOLDERS_MAX, NO_CLAUDE_TRUST, type ClaudeTrust,
} from '../../shared/factory-contract';
import type { ClaudeTrustReading } from '../../shared/factory-launch';
import {
  claudeAddDirs, claudeTrustReadings, diskTrustWrites, findTrustRoots, parseClaudeTrust, readClaudeTrustFolders, recordClaudeTrust, trustedFolders,
  trustedRoots, trustRoot, trustWaitFolders, trustWaitOrder, TRUST_LOCK_WAIT_MS, type GitRoots, type TrustRootDeps, type TrustWaitInput,
  type TrustWriteDeps,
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

  it('takes each list as sent, and leaves out declined_checkouts when it comes empty', () => {
    const sent = { trusted_resources: ['a'], declined_resources: ['b'], trusted_folders: ['/x'], declined_folders: ['/y'], declined_checkouts: ['/code/b'] };
    expect(parseClaudeTrust(sent)).toEqual(sent);
    expect(parseClaudeTrust({ ...sent, declined_checkouts: [] })).not.toHaveProperty('declined_checkouts');
  });

  it('refuses a field out of shape, a relative or NUL folder, and an empty resource id', () => {
    for (const bad of [null, [], 'x', { trusted_folders: ['x'] }, { declined_folders: ['/a\0b'] }, { trusted_resources: [''] },
      { declined_resources: [1] }, { trusted_folders: '/x' }, { declined_checkouts: ['b'] }, { declined_checkouts: '/b' }]) {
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

/* What git answers for a main checkout's folder, and for a linked worktree
   git registered, whose record names the worktree's .git back. */
const mainCheckout = (root: string, topLevel = root): GitRoots => (
  { kind: 'repository', topLevel, commonDir: `${root}/.git`, gitDir: `${root}/.git`, backLink: null }
);
const linkedWorktree = (worktreePath: string, root: string, topLevel = worktreePath): GitRoots => ({
  kind: 'repository', topLevel, commonDir: `${root}/.git`, gitDir: `${root}/.git/worktrees/${basename(worktreePath)}`, backLink: `${worktreePath}/.git`,
});

describe('trustRoot', () => {
  const deps = (roots: Record<string, GitRoots | null>, links: Record<string, string> = {}): TrustRootDeps => ({
    gitRoots: vi.fn(async (folder: string) => (folder in roots ? roots[folder] : { kind: 'not_repository' as const })),
    realpath: vi.fn(async (path: string) => links[path] ?? path),
    home: '/Users/me',
  });

  it("keys a main checkout's root and each of its linked worktrees on the main checkout's root", async () => {
    expect(await trustRoot('/Users/me/src/repo', deps({ '/Users/me/src/repo': mainCheckout('/Users/me/src/repo') })))
      .toEqual({ root: '/Users/me/src/repo', repository: true, linkedWorktree: false });
    const worktreeRoots = { '/Users/me/.cowork/worktrees/wt_1': linkedWorktree('/Users/me/.cowork/worktrees/wt_1', '/Users/me/src/repo') };
    expect(await trustRoot('/Users/me/.cowork/worktrees/wt_1', deps(worktreeRoots)))
      .toEqual({ root: '/Users/me/src/repo', repository: true, linkedWorktree: true });
  });

  it('keys a folder in no repository on its realpath', async () => {
    expect(await trustRoot('/Users/me/notes', deps({}, { '/Users/me/notes': '/Volumes/data/notes' })))
      .toEqual({ root: '/Volumes/data/notes', repository: false, linkedWorktree: false });
  });

  it('keys a checkout reached through a link by realpath', async () => {
    const roots = { '/Users/me/link': mainCheckout('/Volumes/src/repo') };
    expect(await trustRoot('/Users/me/link', deps(roots, { '/Users/me/link': '/Volumes/src/repo' })))
      .toEqual({ root: '/Volumes/src/repo', repository: true, linkedWorktree: false });
  });

  /* The realpath answers the disk's own spelling, as the native one does on
     a case-insensitive disk, so a folder spelled in another case still reads
     as the checkout's root and keys on the disk's spelling. */
  it("reads a checkout's root spelled in another case as that root, keyed on the disk's spelling", async () => {
    const roots = { '/Users/me/src/myrepo': mainCheckout('/Users/me/src/MyRepo') };
    expect(await trustRoot('/Users/me/src/myrepo', deps(roots, { '/Users/me/src/myrepo': '/Users/me/src/MyRepo' })))
      .toEqual({ root: '/Users/me/src/MyRepo', repository: true, linkedWorktree: false });
  });

  it('refuses a folder inside a repository that is not a checkout root, since Claude Code would trust the whole repository', async () => {
    const roots = { '/Users/me/src/repo/docs': mainCheckout('/Users/me/src/repo') };
    expect(await trustRoot('/Users/me/src/repo/docs', deps(roots))).toEqual({
      refused: 'inside_repository', inside: '/Users/me/src/repo', repositoryRoot: '/Users/me/src/repo',
    });
    const inWorktree = { '/Users/me/wt/docs': linkedWorktree('/Users/me/wt', '/Users/me/src/repo') };
    expect(await trustRoot('/Users/me/wt/docs', deps(inWorktree))).toEqual({
      refused: 'inside_repository', inside: '/Users/me/wt', repositoryRoot: '/Users/me/src/repo',
    });
    const bare = { '/Users/me/src/repo.git/hooks': {
      kind: 'repository', topLevel: '/Users/me/src/repo.git', commonDir: '/Users/me/src/repo.git', gitDir: '/Users/me/src/repo.git', backLink: null,
    } } as const;
    expect(await trustRoot('/Users/me/src/repo.git/hooks', deps(bare))).toEqual({
      refused: 'inside_repository', inside: '/Users/me/src/repo.git', repositoryRoot: null,
    });
  });

  it('refuses a bare repository, which has no checkout root', async () => {
    const roots = { '/Users/me/src/repo.git': {
      kind: 'repository', topLevel: '/Users/me/src/repo.git', commonDir: '/Users/me/src/repo.git', gitDir: '/Users/me/src/repo.git', backLink: null,
    } } as const;
    expect(await trustRoot('/Users/me/src/repo.git', deps(roots))).toEqual({ refused: 'no_checkout_root' });
  });

  /* Claude Code keys a submodule's checkout and a --separate-git-dir
     repository on their own work tree, never on the git folder's parent. */
  it('keys a checkout whose own git folder sits apart from it, as a submodule or a separate git folder, on its own root', async () => {
    const roots = {
      '/Users/me/src/app/vendor/lib': {
        kind: 'repository', topLevel: '/Users/me/src/app/vendor/lib', commonDir: '/Users/me/src/app/.git/modules/lib',
        gitDir: '/Users/me/src/app/.git/modules/lib', backLink: null,
      },
      '/Users/me/src/work': { kind: 'repository', topLevel: '/Users/me/src/work', commonDir: '/Users/me/git/work', gitDir: '/Users/me/git/work', backLink: null },
      '/Users/me/src/work-wt': {
        kind: 'repository', topLevel: '/Users/me/src/work-wt', commonDir: '/Users/me/git/work', gitDir: '/Users/me/git/work/worktrees/work-wt',
        backLink: '/Users/me/src/work-wt/.git',
      },
    } as const;
    expect(await trustRoot('/Users/me/src/app/vendor/lib', deps(roots))).toEqual({ root: '/Users/me/src/app/vendor/lib', repository: true, linkedWorktree: false });
    expect(await trustRoot('/Users/me/src/work', deps(roots))).toEqual({ root: '/Users/me/src/work', repository: true, linkedWorktree: false });
    /* A linked worktree of such a repository has no main checkout git can name. */
    expect(await trustRoot('/Users/me/src/work-wt', deps(roots))).toEqual({ refused: 'no_checkout_root' });
  });

  /* A .git file can name any repository's git folder, as a downloaded
     archive's can. Only git's own ties count: the checkout is the shared
     git folder's parent, or a linked worktree whose record names it back. */
  it("refuses a folder whose .git file points at another repository's git folder, or at a worktree record that doesn't name it", async () => {
    const victim = '/Users/me/src/secret';
    const forged = { kind: 'repository', topLevel: '/Users/me/Downloads/x', commonDir: `${victim}/.git`, gitDir: `${victim}/.git`, backLink: null } as const;
    expect(await trustRoot('/Users/me/Downloads/x', deps({ '/Users/me/Downloads/x': forged }))).toEqual({ refused: 'foreign_git_dir' });
    expect(await trustRoot('/Users/me/Downloads/x/docs', deps({ '/Users/me/Downloads/x/docs': forged }))).toEqual({ refused: 'foreign_git_dir' });
    const borrowed = { ...linkedWorktree('/Users/me/wt/feature', victim), topLevel: '/Users/me/Downloads/x' };
    expect(await trustRoot('/Users/me/Downloads/x', deps({ '/Users/me/Downloads/x': borrowed }))).toEqual({ refused: 'foreign_git_dir' });
    const unrecorded = { ...linkedWorktree('/Users/me/Downloads/x', victim), backLink: null };
    expect(await trustRoot('/Users/me/Downloads/x', deps({ '/Users/me/Downloads/x': unrecorded }))).toEqual({ refused: 'foreign_git_dir' });
    const outside = { ...linkedWorktree('/Users/me/Downloads/x', victim), gitDir: '/Users/me/elsewhere/worktrees/x' };
    expect(await trustRoot('/Users/me/Downloads/x', deps({ '/Users/me/Downloads/x': outside }))).toEqual({ refused: 'foreign_git_dir' });
  });

  it("refuses the home folder, a home folder's repository, the filesystem root, and a relative or NUL path", async () => {
    expect(await trustRoot('/Users/me', deps({}))).toEqual({ refused: 'not_allowed' });
    expect(await trustRoot('/Users/me', deps({ '/Users/me': mainCheckout('/Users/me') }))).toEqual({ refused: 'not_allowed' });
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

describe('findTrustRoots', () => {
  it('reads each folder once however often it is named, all at once, and keeps a failed read as that folder alone', async () => {
    let running = 0;
    let most = 0;
    const gitRoots = vi.fn(async (folder: string): Promise<GitRoots | null> => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (folder === '/Users/me/broken') throw new Error('EIO');
      return { kind: 'not_repository' };
    });
    const found = await findTrustRoots(['/Users/me/a', '/Users/me/b', '/Users/me/a', '/Users/me/broken'], {
      gitRoots, realpath: async (path) => path, home: '/Users/me',
    });
    expect(gitRoots).toHaveBeenCalledTimes(3);
    expect(most).toBe(3);
    expect(found.get('/Users/me/a')).toEqual({ root: '/Users/me/a', repository: false, linkedWorktree: false });
    expect(found.get('/Users/me/b')).toEqual({ root: '/Users/me/b', repository: false, linkedWorktree: false });
    expect(found.get('/Users/me/broken')).toEqual({ unreadable: new Error('EIO') });
  });
});

describe('trustedRoots', () => {
  const REPO = '/Users/me/src/repo';
  const roots: Record<string, GitRoots> = {
    '/w/declined': linkedWorktree('/w/declined', REPO),
    '/Users/me/wt/feature': linkedWorktree('/Users/me/wt/feature', REPO),
    '/w/other': linkedWorktree('/w/other', '/Users/me/src/other'),
    '/Users/me/src/repo/docs': mainCheckout(REPO),
  };
  const deps: TrustRootDeps = {
    gitRoots: async (folder) => roots[folder] ?? { kind: 'not_repository' },
    realpath: async (path) => path,
    home: '/Users/me',
  };

  it('records each root once, in order, and refuses a folder with no root with its reason', async () => {
    const folders = ['/w/other', '/Users/me/notes', '/w/other', '/Users/me/src/repo/docs', '/Users/me'];
    const found = await findTrustRoots(folders, deps);
    expect(trustedRoots(folders, [], found)).toEqual({
      roots: ['/Users/me/src/other', '/Users/me/notes'],
      refused: [{ refused: 'inside_repository' }, { refused: 'not_allowed' }],
    });
  });

  it("refuses a trusted linked worktree whose main checkout is a declined repository's, and writes the rest", async () => {
    const folders = ['/Users/me/wt/feature', '/w/other'];
    const found = await findTrustRoots([...folders, '/w/declined'], deps);
    expect(trustedRoots(folders, ['/w/declined'], found)).toEqual({
      roots: ['/Users/me/src/other'], refused: [{ refused: 'worktree_of_declined_repository' }],
    });
    /* A declined repository named by a folder inside its checkout keys on the same main checkout. */
    const inside = await findTrustRoots([...folders, '/Users/me/src/repo/docs'], deps);
    expect(trustedRoots(folders, ['/Users/me/src/repo/docs'], inside).roots).toEqual(['/Users/me/src/other']);
    expect(trustedRoots(folders, [], found).roots).toEqual([REPO, '/Users/me/src/other']);
  });

  it("refuses a folder whose read failed, with the read's error", async () => {
    const error = new Error('EIO');
    const found = new Map([['/Users/me/notes', { unreadable: error }]]);
    expect(trustedRoots(['/Users/me/notes'], [], found)).toEqual({ roots: [], refused: [{ refused: 'unreadable', error }] });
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

  it("answers lock_failed at once when the lock can't be made for another reason, as a read-only config folder", async () => {
    const text = await plant();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lock = vi.fn(async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); });
    const sleep = vi.fn(async () => {});
    expect(await recordClaudeTrust(file, [ROOT], fast({ lock, sleep }))).toEqual({ kind: 'skipped', reason: 'lock_failed' });
    expect(lock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe(text);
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

  /* Cowork's own config folder, which only its tabs use, has no file before
     its first Claude Code start, so that start would find no trust. */
  it('makes a missing file holding only the trust, mode 0600, under the lock, when asked to', async () => {
    const lock = vi.fn(diskTrustWrites.lock);
    expect(await recordClaudeTrust(file, [ROOT, '/Users/me/notes', ROOT], fast({ lock }), { createMissing: true }))
      .toEqual({ kind: 'recorded', roots: [ROOT, '/Users/me/notes'] });
    expect(lock).toHaveBeenCalledExactlyOnceWith(`${file}.lock`);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ projects: {
      [ROOT]: { hasTrustDialogAccepted: true }, '/Users/me/notes': { hasTrustDialogAccepted: true },
    } });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['.claude.json']);
  });

  it('never replaces a file another writer made while it waited, and merges into one made before the lock', async () => {
    const link = async () => { throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await recordClaudeTrust(file, [ROOT], fast({ link }), { createMissing: true })).toEqual({ kind: 'skipped', reason: 'write_failed' });
    expect(await readdir(dir)).toEqual([]);
    const lock = async (path: string) => {
      await writeFile(file, JSON.stringify({ hasCompletedOnboarding: true }, null, 2), { mode: 0o600 });
      await diskTrustWrites.lock(path);
    };
    expect(await recordClaudeTrust(file, [ROOT], fast({ lock }), { createMissing: true })).toEqual({ kind: 'recorded', roots: [ROOT] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ hasCompletedOnboarding: true, projects: { [ROOT]: { hasTrustDialogAccepted: true } } });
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
      gitRoots: async (folder) => (folder === '/Users/me/wt' ? linkedWorktree('/Users/me/wt', '/Users/me/src/repo') : { kind: 'not_repository' }),
      realpath: async (path) => path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/wt', '/Users/me/notes', '/Users/me'], file, deps)).toEqual([
      { kind: 'trusted', root: '/Users/me/src/repo' }, { kind: 'not_trusted' }, { kind: 'no_root', refused: 'not_allowed' },
    ]);
    expect(await readClaudeTrustFolders(['/Users/me/wt'], join(dir, 'none.json'), deps)).toEqual([{ kind: 'not_trusted', root: '/Users/me/src/repo' }]);
    /* As Claude Code 2.1.352 reads trust: a trusted folder above a folder in
       no repository covers it, but not a repository under it, which Claude
       Code still asks about; an untrusted entry above, or a trusted sibling,
       covers nothing. */
    await writeFile(file, JSON.stringify({ projects: {
      '/Users/me/src': { hasTrustDialogAccepted: true }, '/Users/me/other': { hasTrustDialogAccepted: false },
      '/Users/me/notes-old': { hasTrustDialogAccepted: true },
    } }));
    expect(await readClaudeTrustFolders(['/Users/me/wt', '/Users/me/src/plain', '/Users/me/other/x', '/Users/me/notes'], file, deps))
      .toEqual([{ kind: 'not_trusted', root: '/Users/me/src/repo' }, { kind: 'trusted' }, { kind: 'not_trusted' }, { kind: 'not_trusted' }]);
    await writeFile(file, '{not json');
    expect(await readClaudeTrustFolders(['/Users/me/wt'], file, deps)).toBeNull();
  });

  it('names the checkout a folder inside a repository sits inside, as git names it', async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: {} }));
    const deps: TrustRootDeps = {
      gitRoots: async () => mainCheckout('/Users/me/code/cowork'),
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
      gitRoots: async () => linkedWorktree('/Users/me/wt/cowork', '/Users/me/code/cowork'),
      realpath: async (path) => path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/wt/cowork/docs'], file, deps)).toEqual([{ kind: 'trusted' }]);
  });

  /* The question shows the main checkout a linked worktree's Trust records,
     since that is the repository its trust covers. A folder outside any
     repository is the folder its trust covers, whatever links it is reached
     through. */
  it("names a repository's checkout as the root only where it is another path than the folder read", async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: {} }));
    const links: Record<string, string> = { '/Users/me/link': '/Users/me/src/app', '/Users/me/notes-link': '/Volumes/data/notes' };
    const deps: TrustRootDeps = {
      gitRoots: async (folder) => {
        if (folder === '/Users/me/wt/feature') return linkedWorktree(folder, '/Users/me/src/app');
        return folder === '/Users/me/notes-link' ? { kind: 'not_repository' } : mainCheckout('/Users/me/src/app');
      },
      realpath: async (path) => links[path] ?? path,
      home: '/Users/me',
    };
    expect(await readClaudeTrustFolders(['/Users/me/wt/feature', '/Users/me/src/app', '/Users/me/link', '/Users/me/notes-link'], file, deps)).toEqual([
      { kind: 'not_trusted', root: '/Users/me/src/app' }, { kind: 'not_trusted' }, { kind: 'not_trusted', root: '/Users/me/src/app' }, { kind: 'not_trusted' },
    ]);
  });

  it("reads a forged .git file's folder as one with no root, never as the repository it names", async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: { '/Users/me/src/secret': { hasTrustDialogAccepted: true } } }));
    const forged = { kind: 'repository', topLevel: '/Users/me/x', commonDir: '/Users/me/src/secret/.git', gitDir: '/Users/me/src/secret/.git', backLink: null } as const;
    const deps: TrustRootDeps = { gitRoots: async () => forged, realpath: async (path) => path, home: '/Users/me' };
    expect(await readClaudeTrustFolders(['/Users/me/x', '/Users/me/x/docs'], file, deps)).toEqual([
      { kind: 'no_root', refused: 'foreign_git_dir' }, { kind: 'no_root', refused: 'foreign_git_dir' },
    ]);
  });

  it("reads from roots found once, and throws the first folder's read error", async () => {
    const file = join(dir, '.claude.json');
    await writeFile(file, JSON.stringify({ projects: { '/Users/me/notes': { hasTrustDialogAccepted: true } } }));
    const error = new Error('EIO');
    const found = new Map([
      ['/Users/me/notes', { root: '/Users/me/notes', repository: false, linkedWorktree: false }],
      ['/Users/me/broken', { unreadable: error }],
    ]);
    expect(await claudeTrustReadings(['/Users/me/notes', '/Users/me/notes'], found, file)).toEqual([{ kind: 'trusted' }, { kind: 'trusted' }]);
    await expect(claudeTrustReadings(['/Users/me/notes', '/Users/me/broken'], found, file)).rejects.toBe(error);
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

  /* A declined folder the launch still passes is the working one: Claude
     Code asks for it in the tab, and a Save from the question would start
     the agent again into the same prompt. */
  it('names a folder the person declined as one only the tab answers, and answers the same folders without that answer', () => {
    const declined = trust({ declined_resources: ['res_1'], declined_folders: ['/Users/me/notes'] });
    const readings = [NOT_TRUSTED, NOT_TRUSTED, TRUSTED, NOT_TRUSTED, TRUSTED];
    const named = trustWaitFolders({ ...launch, platform: 'darwin', readings, trust: declined });
    expect(named?.[0]).toEqual({ kind: 'repository', target: 'res_1', name: 'app', folder: '/w/app', library: false, working: true, answerable: false });
    expect(named?.map((entry) => [entry.folder, entry.answerable])).toEqual([['/w/app', false], ['/w/api', true], ['/Users/me/notes', false]]);
    expect(trustWaitFolders({ ...launch, platform: 'darwin', readings })?.map((entry) => entry.answerable)).toEqual([true, true, true]);
    const trustedOnly = trust({ trusted_resources: ['res_1'], trusted_folders: ['/Users/me/notes'] });
    expect(trustWaitFolders({ ...launch, platform: 'darwin', readings, trust: trustedOnly })?.map((entry) => entry.answerable)).toEqual([true, true, true]);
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

  it('names a Library folder as long as a target may be by its path, and sends no list for an extra folder past that', () => {
    const library = '/' + 'L'.repeat(CLAUDE_TRUST_TARGET_MAX_CHARS - 1);
    const withLibrary = { ...launch, extraFolders: [library], libraryFolders: [library] };
    expect(trustWaitFolders({ ...withLibrary, platform: 'linux', readings: [TRUSTED, TRUSTED, TRUSTED, NOT_TRUSTED] })).toEqual([
      { kind: 'extra_folder', target: library, name: library.slice(1), folder: library, library: true, working: false, answerable: true },
    ]);
    const past = `${library}x`;
    expect(trustWaitFolders({ ...launch, extraFolders: [past], platform: 'linux', readings: [TRUSTED, TRUSTED, TRUSTED, NOT_TRUSTED] })).toBeNull();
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
