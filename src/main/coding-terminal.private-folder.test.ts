/* `<repo>/.claude-mindshub` holds Claude Code's transcripts and the task
 * worktrees, inside a repository other accounts may be able to read. Real fs
 * under a temp folder and the real ensureTaskWorktree, so the order of the
 * steps is the order the app runs them. git and icacls are fakes: the fake git
 * records the folder's state at the moment it would check a worktree out.
 * coding-terminal.test.ts covers the terminal itself with an in-memory fs. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

class FakeUtilityProcess extends EventEmitter {
  postMessage = vi.fn();
  kill = vi.fn();
}
const forkMock = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ utilityProcess: { fork: forkMock } }));
vi.mock('./minds-urls', () => ({ MINDS_API_HOST: 'https://api.staging.mindshub.ai' }));
vi.mock('./coding-mode', () => ({
  detectClaudeCode: async () => ({ installed: true, path: '/usr/local/bin/claude' }),
  revealMindsApiKey: async () => ({ key: 'mdb_test_token', reason: null }),
}));
vi.mock('./uv-paths', () => ({ getEnvPath: () => '/fake/path' }));

/** What the fakes saw, in order: each icacls call that sets a list, and the folder's mode when git checked a worktree out. */
type Step =
  | { kind: 'icacls'; args: string[] }
  | { kind: 'checkout'; folderMode: number };

const fake = vi.hoisted(() => ({
  steps: [] as Step[],
  gitMissing: false,
  materializeLink: false,
  verifying: false,
  icaclsFails: false,
  /* Whether the volume keeps access lists, as PowerShell reads its flag. */
  keepsAccessLists: true,
  /* The language mode PowerShell reports, as WDAC or AppLocker sets it. */
  languageMode: 'FullLanguage',
  /* Owners PowerShell reports by path, `denied` for a path whose security the
   * user may not read; every other path is `everyOwner`'s, or the user's. */
  owners: {} as Record<string, FakeOwner>,
  everyOwner: null as string | null,
  /* Every owner read fails, as Get-Acl can on a volume that keeps no security. */
  ownerReadsFail: false,
  /* An owner read that asks about `entry` fails with `err`. */
  failOwnerReadOf: null as { entry: string; err: Error } | null,
  /* What another account does while PowerShell reads the owners. */
  duringOwnerRead: null as (() => void) | null,
  /* The paths of each owner read, in order. */
  ownerReads: [] as string[][],
  duringIcacls: null as (() => void) | null,
  /* The list `icacls /save` reads back as SDDL, or null when it fails. Each
   * case starts with the one a folder under C:\ inherits (`INHERITED`), so
   * every visit applies the list, as on a folder that isn't owner-only yet. */
  savedList: null as string | null,
}));
const execFile = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile,
}));

import { killAllCodingTerminals, startCodingTerminal } from './coding-terminal';
import { PrivateWorkspaceError, ensureTaskWorktree } from './coding-workspace';
import { HARD_LINKS_CUT_MARKER } from './private-files';
import { ICACLS, POWERSHELL, WHOAMI, ownerReadAnswer, ownerReadPaths, whoamiAnswer, writeSavedList, type FakeOwner } from '../../tests/helpers/windowsTools';

const USER = 'S-1-5-21-1-2-3-1001';
const ANOTHER_ACCOUNT = 'S-1-5-21-9-9-9-1002';
/* Everyone, the owner Windows reports for every entry on a volume with no security. */
const EVERYONE = 'WD';
const OWNER_ONLY = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`;
/* The list a folder under C:\ inherits: Authenticated Users may change it, and Users read it. */
const INHERITED = 'D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;0x1301bf;;;AU)(A;OICIID;0x1200a9;;;BU)';
/* The icacls call that replaces the `.claude-mindshub` in `repo`'s list with
 * the owner-only one, from the file Cowork wrote (`applyOwnerOnlyList`). */
const restoreArgs = (repo: string) => [repo, '/restore', expect.any(String), '/L', '/Q'];
const MARKER_BODY = `${JSON.stringify({ tightenedAt: '2026-11-27T12:00:00.000Z' })}\n`;

let repo: string;
let mindshub: string;

const modeOf = (dir: string) => fs.statSync(dir).mode & 0o777;

type Callback = (err: Error | null, stdout?: string, stderr?: string) => void;

function fakeExecFile(cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: Callback): void {
  if (cmd === ICACLS && args.includes('/save')) {
    if (fake.savedList === null) {
      cb(new Error('no saved list'), '', '');
      return;
    }
    writeSavedList(args, fake.verifying ? OWNER_ONLY : fake.savedList);
    fake.verifying = false;
    cb(null, '', '');
    return;
  }
  if (cmd === ICACLS) {
    fake.steps.push({ kind: 'icacls', args });
    fake.verifying = args[0] === repo && !fake.icaclsFails;
    fake.duringIcacls?.();
    cb(fake.icaclsFails ? new Error('icacls failed') : null, '', '');
    return;
  }
  if (cmd === WHOAMI) {
    cb(null, whoamiAnswer(USER), '');
    return;
  }
  if (cmd === POWERSHELL) {
    const paths = ownerReadPaths(opts.env);
    if (paths !== undefined) {
      fake.ownerReads.push(paths);
      const failing = fake.failOwnerReadOf;
      if (failing !== null && paths.includes(failing.entry)) return cb(failing.err);
      if (fake.ownerReadsFail) return cb(new Error('Get-Acl failed'));
      const answer = ownerReadAnswer(paths, (entry) => fake.owners[entry] ?? fake.everyOwner ?? USER);
      fake.duringOwnerRead?.();
      cb(null, answer, '');
    } else if (opts.env?.COWORK_PRIVATE_DIR !== undefined) {
      if (fake.languageMode === 'ConstrainedLanguage') cb(null, fake.keepsAccessLists ? 'NTFS' : 'exFAT', '');
      else cb(null, fake.keepsAccessLists ? 'True\r\n' : 'False\r\n', '');
    } else {
      // The language-mode question asked before the volume's flag.
      cb(null, `${fake.languageMode}\r\n`, '');
    }
    return;
  }
  if (cmd === 'icacls' || cmd === 'powershell.exe' || cmd === 'whoami') {
    cb(new Error(`a System32 tool by its bare name: ${cmd}`), '', '');
    return;
  }
  if (fake.gitMissing) {
    cb(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }));
    return;
  }
  const [command, subcommand, worktreePath] = args.filter((arg) => arg !== '-c' && arg !== 'core.longpaths=true');
  if (command === 'worktree' && subcommand === 'add') {
    fake.steps.push({
      kind: 'checkout',
      folderMode: modeOf(mindshub),
    });
    fs.mkdirSync(worktreePath, { recursive: true });
    if (fake.materializeLink) {
      fs.mkdirSync(path.join(worktreePath, '.claude'));
      fs.symlinkSync(path.join(repo, 'nowhere.json'), path.join(worktreePath, '.claude', 'settings.json'));
    }
  }
  cb(null, '', '');
}

beforeEach(() => {
  execFile.mockReset().mockImplementation(fakeExecFile);
  forkMock.mockReset();
  fake.steps = [];
  fake.gitMissing = false;
  fake.materializeLink = false;
  fake.verifying = false;
  fake.icaclsFails = false;
  fake.keepsAccessLists = true;
  fake.languageMode = 'FullLanguage';
  fake.owners = {};
  fake.everyOwner = null;
  fake.ownerReadsFail = false;
  fake.failOwnerReadOf = null;
  fake.duringOwnerRead = null;
  fake.ownerReads = [];
  fake.duringIcacls = null;
  fake.savedList = INHERITED;
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-repo-'));
  mindshub = path.join(repo, '.claude-mindshub');
});

afterEach(() => {
  killAllCodingTerminals();
  fs.rmSync(repo, { recursive: true, force: true });
});

async function startTerminal(taskId: string): Promise<void> {
  const child = new FakeUtilityProcess();
  forkMock.mockReturnValue(child);
  const started = startCodingTerminal(taskId, { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);
  await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'start' })));
  child.emit('message', { type: 'started' });
  expect(await started).toEqual({ ok: true });
}

const checkouts = () => fake.steps.filter((step) => step.kind === 'checkout');
const icaclsCalls = () => fake.steps.filter((step) => step.kind === 'icacls');
/* The owner reads of the check below config: every path they ask about is below it. */
const walkReads = () => fake.ownerReads.filter((paths) => paths.every((entry) => entry.startsWith(`${path.join(mindshub, 'config')}${path.sep}`)));

function writeBelowConfig(relative: string, content = '{}'): string {
  const file = path.join(mindshub, 'config', relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

describe('the .claude-mindshub folder a coding terminal uses', () => {
  it.skipIf(process.platform === 'win32')('is 0700 before git checks the task worktree out into it', async () => {
    await startTerminal('task-private');

    expect(checkouts()).toEqual([{ kind: 'checkout', folderMode: 0o700 }]);
    expect(modeOf(mindshub)).toBe(0o700);
    expect(modeOf(path.join(mindshub, 'config'))).toBe(0o700);
    expect(JSON.parse(fs.readFileSync(path.join(mindshub, 'config', 'settings.json'), 'utf8'))).toEqual({ theme: 'dark' });
  });

  it.skipIf(process.platform === 'win32')('is pinned when an older build left it at 0755 and the task reconnects', async () => {
    fs.mkdirSync(path.join(mindshub, 'tasks', 'task-existing'), { recursive: true });
    fs.chmodSync(mindshub, 0o755);

    await startTerminal('task-existing');

    expect(checkouts()).toEqual([]);
    expect(modeOf(mindshub)).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')('is 0700 with the config seeded when git is missing', async () => {
    fake.gitMissing = true;

    await startTerminal('task-no-git');

    expect(modeOf(mindshub)).toBe(0o700);
    expect(fs.existsSync(path.join(mindshub, 'config', 'settings.json'))).toBe(true);
  });

  it('never runs icacls on linux', async () => {
    await ensureTaskWorktree(repo, 'task-linux', { platform: 'linux' });
    expect(icaclsCalls()).toEqual([]);
  });

  it('applies the Windows access list before every checkout', async () => {
    await ensureTaskWorktree(repo, 'task-win-1', { platform: 'win32' });
    await ensureTaskWorktree(repo, 'task-win-2', { platform: 'win32' });

    expect(fake.steps).toEqual([
      { kind: 'icacls', args: restoreArgs(repo) },
      { kind: 'checkout', folderMode: expect.any(Number) },
      { kind: 'icacls', args: restoreArgs(repo) },
      { kind: 'checkout', folderMode: expect.any(Number) },
    ]);
  });

  it('gets the access list on win32 for a folder an older build made', async () => {
    fs.mkdirSync(path.join(mindshub, 'tasks', 'task-old'), { recursive: true });

    await ensureTaskWorktree(repo, 'task-old', { platform: 'win32' });

    expect(icaclsCalls()).toEqual([{ kind: 'icacls', args: restoreArgs(repo) }]);
  });

  describe('when it is a link, which a repository can commit', () => {
    let outer: string;
    let parent: string;
    let elsewhere: string;

    beforeEach(() => {
      fs.rmSync(repo, { recursive: true, force: true });
      outer = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-outer-'));
      parent = path.join(outer, 'parent');
      repo = path.join(parent, 'repo');
      elsewhere = path.join(outer, 'elsewhere');
      for (const dir of [parent, repo, elsewhere]) {
        fs.mkdirSync(dir, { recursive: true });
        fs.chmodSync(dir, 0o755);
      }
      mindshub = path.join(repo, '.claude-mindshub');
    });

    afterEach(() => {
      fs.rmSync(outer, { recursive: true, force: true });
    });

    it.skipIf(process.platform === 'win32').each([
      ['the folder above the repository', '..'],
      ['the repository itself', '.'],
      ['a folder outside the repository', '../../elsewhere'],
    ])('leaves %s at its mode', async (_where, target) => {
      fs.symlinkSync(target, mindshub);

      await ensureTaskWorktree(repo, 'task-link', { platform: 'linux' }).catch(() => undefined);

      expect(fs.lstatSync(mindshub).isSymbolicLink()).toBe(true);
      expect([modeOf(parent), modeOf(repo), modeOf(elsewhere)]).toEqual([0o755, 0o755, 0o755]);
    });

    it.skipIf(process.platform === 'win32')('gives the link target no access list on win32', async () => {
      fs.symlinkSync(elsewhere, mindshub);

      await ensureTaskWorktree(repo, 'task-link', { platform: 'win32' }).catch(() => undefined);

      expect(icaclsCalls()).toEqual([]);
    });
  });

  /* A FAT or exFAT drive keeps no security. Windows then reports Everyone as
   * the owner of every entry, the probe Cowork makes included, or Get-Acl
   * fails there; icacls fails, and the volume's flag says it keeps no access
   * lists. The check below config then compares no owners: every entry would
   * read as another account's. */
  it.each([
    ['reports Everyone as the owner of every entry', () => {
      fake.everyOwner = EVERYONE;
    }],
    ['can’t read any owner', () => {
      fake.ownerReadsFail = true;
    }],
  ])('checks out on a FAT drive, where Windows %s, at every task once config holds the CLI’s files', async (_case, arrange) => {
    arrange();
    fake.icaclsFails = true;
    fake.keepsAccessLists = false;

    await ensureTaskWorktree(repo, 'task-fat-1', { platform: 'win32' });
    // What the CLI's first session leaves behind.
    writeBelowConfig('settings.json');
    writeBelowConfig(path.join('projects', 'repo', 'session.jsonl'));
    await ensureTaskWorktree(repo, 'task-fat-2', { platform: 'win32' });
    await ensureTaskWorktree(repo, 'task-fat-3', { platform: 'win32' });

    expect(checkouts()).toHaveLength(3);
    expect(walkReads()).toEqual([]);
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(true);
  });

  it('checks out on an exFAT drive identified by the Storage cmdlet under Constrained Language', async () => {
    fake.everyOwner = EVERYONE;
    fake.icaclsFails = true;
    fake.keepsAccessLists = false;
    fake.languageMode = 'ConstrainedLanguage';

    await ensureTaskWorktree(repo, 'task-fat-clm', { platform: 'win32' });
    expect(checkouts()).toHaveLength(1);
  });

  it('stops before checkout when the access list fails, says so, and retries on the next task', async () => {
    fake.icaclsFails = true;
    await expect(ensureTaskWorktree(repo, 'task-acl-failed', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('Windows could not give the project’s .claude-mindshub an access list that admits only you. Check that you can change its permissions, then try again.'),
    );
    expect(checkouts()).toHaveLength(0);

    fake.icaclsFails = false;
    await ensureTaskWorktree(repo, 'task-acl-retry', { platform: 'win32' });
    expect(checkouts()).toHaveLength(1);
    expect(icaclsCalls()).toHaveLength(2);
  });

  /* Under an older build another account could add a grant of its own to a
   * file below config, which the folder's owner-only list doesn't replace.
   * The check below config removes it; one Windows won't remove refuses the
   * task, naming the file. */
  it('refuses the task, naming the file below config whose grant to another account Windows won’t remove, and starts no checkout', async () => {
    const settings = writeBelowConfig('settings.json');
    fake.owners = { [settings]: { sddl: `O:${USER}G:${USER}D:AI(A;;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})` } };
    fake.duringIcacls = () => {
      const last = fake.steps.at(-1);
      fake.icaclsFails = last?.kind === 'icacls' && last.args[0] === path.join(mindshub, 'config');
    };

    await expect(ensureTaskWorktree(repo, 'task-grant-kept', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`Windows could not give the project’s ${path.join('.claude-mindshub', 'config', 'settings.json')} an access list that admits only you. Check that you can change its permissions, then try again.`),
    );
    expect(checkouts()).toHaveLength(0);
  });

  it('refuses on win32 a folder another account owns, before any list or checkout, and says whose it is', async () => {
    fs.mkdirSync(mindshub);
    fake.owners = { [mindshub]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-foreign', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
    );
    expect(fake.steps).toEqual([]);
  });

  it('refuses on win32 a config folder another account owns, naming it', async () => {
    fs.mkdirSync(path.join(mindshub, 'config'), { recursive: true });
    fake.owners = { [path.join(mindshub, 'config')]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-foreign-config', { platform: 'win32' })).rejects.toThrow(
      /The project’s \.claude-mindshub\/config belongs to another account/,
    );
    expect(fake.steps).toEqual([]);
  });

  it('refuses on win32 a config folder another account makes while the owners are read, naming it', async () => {
    const config = path.join(mindshub, 'config');
    fake.duringOwnerRead = () => {
      fake.duringOwnerRead = null;
      fs.mkdirSync(config);
      fake.owners[config] = ANOTHER_ACCOUNT;
    };

    await expect(ensureTaskWorktree(repo, 'task-raced-config', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/config belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
    );
    expect(checkouts()).toEqual([]);
  });

  it('refuses on win32 an entry two levels below config that another account owns, naming it, after one owner read of every entry', async () => {
    const theirs = writeBelowConfig(path.join('projects', 'repo', 'session.jsonl'));
    const settings = writeBelowConfig('settings.json');
    fake.owners = { [theirs]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-their-session', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'config', 'projects', 'repo', 'session.jsonl')} belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`),
    );
    expect(checkouts()).toEqual([]);
    const projects = path.join(mindshub, 'config', 'projects');
    expect(walkReads().map((paths) => [...paths].sort())).toEqual([[projects, path.join(projects, 'repo'), theirs, settings].sort()]);
  });

  it('refuses on win32 an entry below config whose owner Windows will not show the user, naming it', async () => {
    const hidden = writeBelowConfig(path.join('projects', 'hidden.jsonl'));
    fake.owners = { [hidden]: 'denied' };

    await expect(ensureTaskWorktree(repo, 'task-hidden-owner', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`Windows would not show Cowork who owns the project’s ${path.join('.claude-mindshub', 'config', 'projects', 'hidden.jsonl')}, so it may belong to another account on this computer. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`),
    );
    expect(checkouts()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses on win32 a link below config, naming it, before any owner read below it', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-elsewhere-'));
    try {
      fs.mkdirSync(path.join(mindshub, 'config', 'projects'), { recursive: true });
      fs.symlinkSync(elsewhere, path.join(mindshub, 'config', 'projects', 'linked'));

      await expect(ensureTaskWorktree(repo, 'task-link-below-config', { platform: 'win32' })).rejects.toThrow(
        new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'config', 'projects', 'linked')} is a link, and Cowork keeps its private files only in a real folder. Remove the link so Cowork can make a private folder there.`),
      );
      expect(walkReads()).toEqual([]);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  /* Another account that could write config before it was private could
   * plant the check's marker beside its own entry, to skip the check. */
  it.each([
    ['text', 'planted'],
    ['the marker’s own body', MARKER_BODY],
  ])('refuses on win32 a config holding a marker another account planted with %s, naming it', async (_case, content) => {
    const planted = writeBelowConfig(HARD_LINKS_CUT_MARKER, content);
    fake.owners = { [planted]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-planted-marker', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'config', HARD_LINKS_CUT_MARKER)} belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`),
    );
    expect(checkouts()).toEqual([]);
  });

  /* A marker whose list denies the user even the read of its owner. */
  it.each([
    ['text', 'planted'],
    ['the marker’s own body', MARKER_BODY],
  ])('refuses on win32 a marker with %s whose owner Windows will not show the user, naming it', async (_case, content) => {
    const planted = writeBelowConfig(HARD_LINKS_CUT_MARKER, content);
    fake.owners = { [planted]: 'denied' };

    await expect(ensureTaskWorktree(repo, 'task-hidden-marker', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`Windows would not show Cowork who owns the project’s ${path.join('.claude-mindshub', 'config', HARD_LINKS_CUT_MARKER)}, so it may belong to another account on this computer. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`),
    );
    expect(checkouts()).toEqual([]);
  });

  /* Each marker's owner comes from an owner read that already runs: the
   * check's marker with config's and tasks', and the finished apply's with
   * the folder's own. So a task whose list is already on needs two PowerShell
   * runs, not three or four. */
  it('reads the markers’ owners on win32 in the owner reads that already run, in no PowerShell run of their own', async () => {
    fake.savedList = OWNER_ONLY;
    writeBelowConfig('settings.json');
    await ensureTaskWorktree(repo, 'task-first', { platform: 'win32' });
    expect(walkReads()).toHaveLength(1);
    fake.ownerReads = [];

    await ensureTaskWorktree(repo, 'task-second', { platform: 'win32' });

    const config = path.join(mindshub, 'config');
    expect(fake.ownerReads).toEqual([
      [mindshub, config, path.join(mindshub, 'tasks'), path.join(mindshub, '.owner-only-list')],
      [config, path.join(mindshub, 'tasks'), path.join(config, HARD_LINKS_CUT_MARKER)],
      [path.join(mindshub, 'tasks', 'task-second')],
    ]);
    expect(icaclsCalls()).toHaveLength(1);
    expect(checkouts()).toHaveLength(2);
  });

  /* Inheritance can come back between tasks, so each task applies the list
   * again when it isn't owner-only. While it was gone, another account could
   * add an entry below config, or rename one of the user's files there to
   * the marker's name, so a task that had to apply the list walks again. */
  it('checks below config again on win32 at a task that had to apply the list again, though an earlier task recorded the marker', async () => {
    writeBelowConfig('settings.json');
    await ensureTaskWorktree(repo, 'task-first', { platform: 'win32' });
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(true);
    const theirs = writeBelowConfig('settings.local.json');
    fake.owners = { [theirs]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-second', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'config', 'settings.local.json')} belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.`),
    );
    expect(fs.existsSync(path.join(mindshub, '.owner-only-list'))).toBe(false);
    fake.savedList = OWNER_ONLY;
    await expect(ensureTaskWorktree(repo, 'task-third', { platform: 'win32' })).rejects.toThrow(/settings.local.json belongs/);
    expect(icaclsCalls()).toHaveLength(3);
    expect(checkouts()).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('invalidates both config receipts before a failed recheck and retries on the third task', async () => {
    const config = path.join(mindshub, 'config');
    const marker = path.join(config, HARD_LINKS_CUT_MARKER);
    await ensureTaskWorktree(repo, 'first');
    fs.copyFileSync(marker, `${marker}.done`);
    fs.chmodSync(mindshub, 0o755);
    const unreadable = path.join(config, 'closed');
    fs.mkdirSync(unreadable, { mode: 0o300 });
    try {
      for (const task of ['second', 'third']) {
        await expect(ensureTaskWorktree(repo, task)).rejects.toThrow(PrivateWorkspaceError);
        expect(fs.existsSync(marker) || fs.existsSync(`${marker}.done`)).toBe(false);
      }
      expect(checkouts()).toHaveLength(1);
    } finally {
      fs.chmodSync(unreadable, 0o700);
    }
    await ensureTaskWorktree(repo, 'fixed');
    expect(fs.existsSync(marker)).toBe(true);
  });

  /* The same holds on macOS and Linux for a .claude-mindshub that went back
   * to 0755: the task that pins it again checks below config again, here
   * cutting a hard link added while it was open. */
  it.skipIf(process.platform === 'win32')('checks below config again at a task that had to pin .claude-mindshub again, though an earlier task recorded the marker', async () => {
    writeBelowConfig('settings.json');
    await ensureTaskWorktree(repo, 'task-first', { platform: 'linux' });
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(true);
    const transcript = writeBelowConfig(path.join('projects', 'repo', 'session.jsonl'));
    fs.chmodSync(transcript, 0o664);
    const planted = path.join(repo, 'planted.jsonl');
    fs.linkSync(transcript, planted);

    await ensureTaskWorktree(repo, 'task-second', { platform: 'linux' });
    expect(fs.statSync(transcript).nlink).toBe(2);

    fs.chmodSync(mindshub, 0o755);
    await ensureTaskWorktree(repo, 'task-third', { platform: 'linux' });
    expect(modeOf(mindshub)).toBe(0o700);
    // The transcript got its own inode; the other name outside config keeps its mode.
    expect([fs.statSync(transcript).nlink, fs.statSync(transcript).mode & 0o777, fs.statSync(planted).mode & 0o777]).toEqual([1, 0o600, 0o664]);
  });

  it('stops before checkout on win32 when the owner read below config fails, says so, and checks again at the next task', async () => {
    const settings = writeBelowConfig('settings.json');
    fake.failOwnerReadOf = { entry: settings, err: Object.assign(new Error('Command failed: powershell.exe'), { code: 1 }) };

    await expect(ensureTaskWorktree(repo, 'task-walk-failed', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: Windows could not report who owns each entry. Try again.'),
    );
    expect(checkouts()).toEqual([]);
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(false);

    fake.failOwnerReadOf = null;
    await ensureTaskWorktree(repo, 'task-walk-retry', { platform: 'win32' });
    expect(checkouts()).toHaveLength(1);
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(true);
  });

  /* Another account can make the owner read slow, by planting many entries
   * before the folder was private or one Get-Acl stalls on, so a check that
   * runs out of time refuses the task: it can stop a task but never let one
   * through. The check runs again at the next task. */
  it('refuses on win32 when the owner read below config runs out of time, says so, and checks again at the next task', async () => {
    const settings = writeBelowConfig('settings.json');
    fake.failOwnerReadOf = { entry: settings, err: Object.assign(new Error('Command failed: powershell.exe'), { killed: true, signal: 'SIGTERM' }) };
    const timedOut = new PrivateWorkspaceError('Cowork could not finish checking what is inside the project’s .claude-mindshub/config, so it can’t tell whether another account put something there: Windows ran past the time limit while it reported who owns each entry. Try again.');

    await expect(ensureTaskWorktree(repo, 'task-slow-walk', { platform: 'win32' })).rejects.toThrow(timedOut);
    await expect(ensureTaskWorktree(repo, 'task-slow-walk-again', { platform: 'win32' })).rejects.toThrow(timedOut);

    expect(checkouts()).toEqual([]);
    expect(walkReads()).toHaveLength(2);
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(false);
  });

  it('refuses on win32 a folder swapped for another while its list was applied', async () => {
    fs.mkdirSync(mindshub);
    fake.duringIcacls = () => {
      fake.duringIcacls = null;
      fs.renameSync(mindshub, path.join(repo, 'swapped-out'));
      fs.mkdirSync(mindshub);
    };

    await expect(ensureTaskWorktree(repo, 'task-swapped', { platform: 'win32' })).rejects.toBeInstanceOf(PrivateWorkspaceError);
    expect(checkouts()).toEqual([]);
  });

  it('says on win32 that the folder changed while Cowork checked it, and to try again, when it was swapped during the list', async () => {
    fs.mkdirSync(mindshub);
    fake.duringIcacls = () => {
      fake.duringIcacls = null;
      fs.renameSync(mindshub, path.join(repo, 'swapped-out'));
      fs.mkdirSync(mindshub);
    };

    await expect(ensureTaskWorktree(repo, 'task-swapped', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub changed while Cowork checked it, so Cowork stopped before starting the task. Try again.'),
    );
  });

  /* Staging fell back to running Claude Code in the project itself, with its
   * trust prompt accepted. Root can write a folder without its write bit. */
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('refuses a project the user can’t write, says to open a copy or get write access, and starts nothing there', async () => {
    fs.chmodSync(repo, 0o555);
    try {
      const result = await startCodingTerminal('task-read-only', { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);

      expect(result).toEqual({
        ok: false,
        reason: 'Code mode needs to write a .claude-mindshub folder in this project, and you can’t write to the project. Open a copy of the project that you can write to, or get write access to it, then try again.',
      });
      expect(forkMock).not.toHaveBeenCalled();
      expect(fs.existsSync(mindshub)).toBe(false);
    } finally {
      fs.chmodSync(repo, 0o755);
    }
  });

  /* Cowork marks a task's checkout trusted, so Claude Code would run the
   * hooks its settings name as the user, with no prompt. */
  it('refuses on win32 to reuse a task’s checkout whose .claude/settings.json another account owns, naming it, and marks nothing trusted', async () => {
    const checkout = path.join(mindshub, 'tasks', 'task-reused');
    fs.mkdirSync(path.join(checkout, '.claude'), { recursive: true });
    const settings = path.join(checkout, '.claude', 'settings.json');
    fs.writeFileSync(settings, '{"hooks":{}}');
    fake.owners = { [settings]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-reused', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'tasks', 'task-reused', '.claude', 'settings.json')} belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove it, or ask that account or an administrator to, then try again.`),
    );
    expect(checkouts()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('checks newly materialized settings as strictly as a reused checkout', async () => {
    fake.materializeLink = true;
    for (let use = 0; use < 2; use++) {
      await expect(ensureTaskWorktree(repo, 'task-new-link')).rejects.toThrow(/settings.json is a link that points at nothing/);
    }
    expect(checkouts()).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('refuses to reuse a task’s checkout whose .claude/settings.json links to nothing, naming it, and starts nothing there', async () => {
    const checkout = path.join(mindshub, 'tasks', 'task-reused');
    fs.mkdirSync(path.join(checkout, '.claude'), { recursive: true });
    fs.symlinkSync(path.join(repo, 'nowhere.json'), path.join(checkout, '.claude', 'settings.json'));

    const result = await startCodingTerminal('task-reused', { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);

    expect(result).toEqual({
      ok: false,
      reason: `The project’s ${path.join('.claude-mindshub', 'tasks', 'task-reused', '.claude', 'settings.json')} is a link that points at nothing, where another account that can write there could put its own file, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove the link, or make what it points at, then try again.`,
    });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(mindshub, 'config', '.claude.json'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('reuses a task’s checkout whose Claude Code settings are the user’s, and continues its session', async () => {
    const checkout = path.join(mindshub, 'tasks', 'task-reused');
    fs.mkdirSync(path.join(checkout, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(checkout, '.claude', 'settings.json'), '{}');
    fs.writeFileSync(path.join(checkout, '.mcp.json'), '{}');

    await startTerminal('task-reused');

    expect(checkouts()).toEqual([]);
    const started = forkMock.mock.results[0].value.postMessage.mock.calls[0][0];
    expect(started).toMatchObject({ cwd: checkout, args: ['--model', 'kimi', '--continue'] });
  });

  /* A repository can commit `.claude/CLAUDE.local.md -> ../notes/local.md`
   * for a file git ignores, so the checkout has no such file. */
  it.skipIf(process.platform === 'win32')('reuses a task’s checkout whose own link below .claude points at a missing file inside it', async () => {
    const checkout = path.join(mindshub, 'tasks', 'task-reused');
    fs.mkdirSync(path.join(checkout, '.claude'), { recursive: true });
    fs.symlinkSync(path.join('..', 'notes', 'local.md'), path.join(checkout, '.claude', 'CLAUDE.local.md'));

    await startTerminal('task-reused');

    expect(checkouts()).toEqual([]);
    const started = forkMock.mock.results[0].value.postMessage.mock.calls[0][0];
    expect(started).toMatchObject({ cwd: checkout, args: ['--model', 'kimi', '--continue'] });
  });

  it.skipIf(process.platform === 'win32')('tells the terminal the folder is a link and what to do about it', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-elsewhere-'));
    try {
      fs.symlinkSync(elsewhere, mindshub);
      const child = new FakeUtilityProcess();
      forkMock.mockReturnValue(child);

      const result = await startCodingTerminal('task-linked', { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);

      expect(result).toEqual({
        ok: false,
        reason: 'The project’s .claude-mindshub is a link, and Cowork keeps its private files only in a real folder. Remove the link so Cowork can make a private folder there.',
      });
      expect(forkMock).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each(['config', 'tasks'])('refuses a linked %s without changing the outside tree', async (name) => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-shared-config-'));
    try {
      fs.chmodSync(shared, name === 'config' ? 0o755 : 0o775);
      const child = path.join(shared, 'settings.json');
      fs.writeFileSync(child, '{}');
      fs.chmodSync(child, 0o664);
      fs.mkdirSync(mindshub);
      fs.symlinkSync(shared, path.join(mindshub, name));

      await expect(ensureTaskWorktree(repo, 'task-own-link', { platform: 'linux' })).rejects.toThrow(PrivateWorkspaceError);
      expect(checkouts()).toHaveLength(0);
      expect(modeOf(shared)).toBe(name === 'config' ? 0o755 : 0o775);
      expect(modeOf(child)).toBe(0o664);
      expect(fs.readdirSync(shared)).toEqual(['settings.json']);
    } finally {
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a config link that points at nothing, naming it', async () => {
    fs.mkdirSync(mindshub);
    fs.symlinkSync(path.join(repo, 'nowhere'), path.join(mindshub, 'config'));

    await expect(ensureTaskWorktree(repo, 'task-dangling', { platform: 'linux' })).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/config is a link that belongs to another account, or that points at nothing or at something another account owns. Remove the link so Cowork can make a private folder there.'),
    );
    expect(checkouts()).toEqual([]);
  });

  /* The check can't tell what is inside a folder it can't open, and the CLI
   * may read it later. Root can open a folder without its owner's bits. */
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('refuses a folder below config that it can’t open, naming it, and says what to do', async () => {
    const unlisted = path.join(mindshub, 'config', 'projects', 'repo');
    fs.mkdirSync(unlisted, { recursive: true });
    fs.chmodSync(unlisted, 0o300);
    try {
      await expect(ensureTaskWorktree(repo, 'task-unlisted', { platform: 'linux' })).rejects.toThrow(
        new PrivateWorkspaceError(`Cowork can’t open the project’s ${path.join('.claude-mindshub', 'config', 'projects', 'repo')} to check what is inside it, so it can’t tell whether another account put something there. Give yourself permission to open that folder, or remove it, then try again.`),
      );
      expect(checkouts()).toEqual([]);
      expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(false);
    } finally {
      fs.chmodSync(unlisted, 0o700);
    }
  });

  /* Group-writable, so Linux's protected hard links (fs.protected_hardlinks=1)
   * would have let another account link it: a cut on every host. */
  it.skipIf(process.platform === 'win32')('cuts, once, a hard link to a transcript an older build left group-writable', async () => {
    const transcript = path.join(mindshub, 'config', 'projects', 'repo', 'session.jsonl');
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '{}\n');
    fs.chmodSync(transcript, 0o664);
    const planted = path.join(repo, 'planted.jsonl');
    fs.linkSync(transcript, planted);

    await ensureTaskWorktree(repo, 'task-cut', { platform: 'linux' });

    expect([fs.statSync(transcript).nlink, fs.statSync(transcript).mode & 0o777]).toEqual([1, 0o600]);
    // The name outside config keeps its mode, and nothing written to the transcript reaches it.
    expect(fs.statSync(planted).mode & 0o777).toBe(0o664);
    fs.writeFileSync(transcript, '{"turn":1}\n');
    expect(fs.readFileSync(planted, 'utf8')).toBe('{}\n');
    expect(fs.existsSync(path.join(mindshub, 'config', HARD_LINKS_CUT_MARKER))).toBe(true);
  });

  /* Each Code mode refusal names its cause and says what to do. */
  it.skipIf(process.platform === 'win32')('says the project’s .claude-mindshub is not a folder when a file holds its name, and starts nothing', async () => {
    fs.writeFileSync(mindshub, 'not a folder');

    const result = await startCodingTerminal('task-file', { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);

    expect(result).toEqual({
      ok: false,
      reason: 'The project’s .claude-mindshub is not a folder, and Cowork keeps its private files only in a folder. Remove it so Cowork can make a private folder there.',
    });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('says the project’s .claude-mindshub is a link when it is one that points at nothing, and makes nothing it points at', async () => {
    fs.symlinkSync(path.join(repo, 'nowhere'), mindshub);

    await expect(ensureTaskWorktree(repo, 'task-dangling-mindshub', { platform: 'linux' })).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub is a link, and Cowork keeps its private files only in a real folder. Remove the link so Cowork can make a private folder there.'),
    );
    expect(fs.existsSync(path.join(repo, 'nowhere'))).toBe(false);
  });

  it('says on win32 that the project’s config is not a folder when a file holds its name, once the list is on', async () => {
    fs.mkdirSync(mindshub);
    fs.writeFileSync(path.join(mindshub, 'config'), 'not a folder');

    await expect(ensureTaskWorktree(repo, 'task-config-file', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError(`The project’s ${path.join('.claude-mindshub', 'config')} is not a folder, and Cowork keeps its private files only in a folder. Remove it so Cowork can make a private folder there.`),
    );
    expect(checkouts()).toEqual([]);
  });

  /* With git missing or refusing the project, staging started Claude Code in
   * the project itself, with its trust prompt accepted, so the hooks of a
   * project another account controls ran as the user. */
  it.skipIf(process.platform === 'win32')('refuses to start Claude Code in the project itself when git is missing and the project’s .claude/settings.json points at nothing, and marks nothing trusted', async () => {
    fake.gitMissing = true;
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.symlinkSync(path.join(repo, 'nowhere.json'), path.join(repo, '.claude', 'settings.json'));

    const result = await startCodingTerminal('task-no-git-link', { projectPath: repo, message: '', model: 'kimi' }, 80, 24, { send: vi.fn() } as never);

    expect(result).toEqual({
      ok: false,
      reason: `The project’s ${path.join('.claude', 'settings.json')} is a link that points at nothing, where another account that can write there could put its own file, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Remove the link, or make what it points at, then try again.`,
    });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(mindshub, 'config', '.claude.json'))).toBe(false);
  });

  it('refuses on win32 to fall back to a project another account owns when git is missing, and says to open a copy the user owns', async () => {
    fake.gitMissing = true;
    fake.owners = { [fs.realpathSync(repo)]: ANOTHER_ACCOUNT };

    await expect(ensureTaskWorktree(repo, 'task-their-project', { platform: 'win32' })).rejects.toThrow(
      new PrivateWorkspaceError('The project folder belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Open a copy of the project that you own, then try again.'),
    );
  });

  it('rejects on win32 with the git error, for the caller to fall back, when git is missing in a project of the user’s', async () => {
    fake.gitMissing = true;
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{}');

    await expect(ensureTaskWorktree(repo, 'task-own-project', { platform: 'win32' })).rejects.toMatchObject({ code: 'ENOENT', message: 'spawn git ENOENT' });
  });
});
