/* The guards that keep another account out, checked on Linux against real
 * filesystem state that only root can make: another account's entries, made
 * or handed over as `nobody` through sudo, and a tmpfs mounted inside a home.
 * Runs on Linux when sudo needs no password, as on CI's ubuntu-latest. It
 * skips everywhere else, except in CI on Linux, where a missing sudo fails.
 *
 * The fixture sits under a 0755 folder in the shared /tmp, so `nobody` can
 * reach each home and only the home's own modes decide what it can read. An
 * untightened sibling home must stay readable, which proves the check can fire.
 * `test -r` asks for read access without reading anything. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const diagnostics = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock('../shared/diagnostics', () => ({
  diagnostic: (_logger: string, _level: string, event: string) => {
    diagnostics.events.push(event);
  },
}));
/* An unpackaged run, so coworkHome() is COWORK_DEV_HOME; userData seeds the
 * keychain fallback's derived key. */
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp/cowork-xacct-user-data' } }));

import { observePreExistingData, settleOwnership } from './account-data';
import { PrivateWorkspaceError, ensureTaskWorktree } from './coding-workspace';
import { migrateLegacyHomeInto } from './cowork-home';
import { holdUnconfirmedClears, markStoresForCredentialClear, recordServerClearsPendingCredentials } from './pending-credential-clear';
import { readServerRecord, serverRecordFile, writeServerRecord } from './server-record';
import {
  HARD_LINKS_CUT_MARKER,
  MOVED_ASIDE_DIR,
  PRIVATE_MODES_MARKER,
  checkPrivateEntries,
  checkTaskCheckout,
  createPrivateAccountRoot,
  cutForeignHardLinksOnce,
  pinAccountRoots,
  pinPrivateDir,
  tightenHomeOnce,
} from './private-files';

const LINUX = { platform: 'linux' as const };
const onLinux = process.platform === 'linux';
const canActAsAnotherAccount = onLinux && spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore' }).status === 0;

/* CI's Linux runner has passwordless sudo. Without it every case below would
 * skip, and the job would pass having checked none of these guards. */
it.runIf(onLinux && Boolean(process.env.CI))('can act as another account through sudo, as CI’s Linux runner must', () => {
  expect(canActAsAnotherAccount).toBe(true);
});

function sudo(...args: string[]): void {
  const result = spawnSync('sudo', ['-n', ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`sudo ${args.join(' ')} failed: ${result.stderr}`);
}

/** The exit code of `test -r <file>` as `nobody`: 0 readable, 1 not. */
function nobodyTestRead(file: string): number | null {
  return spawnSync('sudo', ['-n', '-u', 'nobody', 'test', '-r', file], { stdio: 'ignore' }).status;
}

const modeOf = (entry: string) => fs.lstatSync(entry).mode & 0o7777;

function write(file: string, mode: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  fs.chmodSync(file, mode);
  return file;
}

function folder(dir: string, mode: number): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, mode);
  return dir;
}

interface SeededHome {
  home: string;
  files: { database: string; streamBuffer: string; codingCopy: string };
}

function seedHome(parent: string, name: string): SeededHome {
  const home = path.join(parent, name);
  const files = {
    database: write(path.join(home, 'cowork.db'), 0o644),
    streamBuffer: write(path.join(home, 'streams', 'turn-1.jsonl'), 0o644),
    codingCopy: write(path.join(home, 'coding', 'task-1', 'repo', 'main.py'), 0o644),
  };
  // Every folder at 0755, as an install from before the pin left it.
  for (const dir of ['', 'streams', 'coding', 'coding/task-1', 'coding/task-1/repo']) {
    fs.chmodSync(path.join(home, dir), 0o755);
  }
  return { home, files };
}

describe.skipIf(!canActAsAnotherAccount)('another account and a tightened home (Linux, as nobody)', () => {
  let fixture: string;
  let mounts: string[];

  /* A 1 MB tmpfs this user owns, mounted at `dir`: another device inside the home. */
  function mountTmpfs(dir: string): void {
    folder(dir, 0o755);
    sudo('mount', '-t', 'tmpfs', '-o', `size=1m,mode=0755,uid=${process.getuid!()},gid=${process.getgid!()}`, 'tmpfs', dir);
    mounts.push(dir);
  }

  beforeEach(() => {
    diagnostics.events.length = 0;
    mounts = [];
    fixture = fs.mkdtempSync('/tmp/cowork-xacct-');
    fs.chmodSync(fixture, 0o755);
  });

  afterEach(() => {
    for (const mount of mounts.reverse()) sudo('umount', mount);
    // Entries `nobody` owns can't be removed by this user.
    sudo('rm', '-rf', fixture);
  });

  it('cannot read the database, a stream buffer or a Code mode copy after the pin and the pass', async () => {
    const tightened = seedHome(fixture, '.cowork');
    const untouched = seedHome(fixture, '.cowork-untouched');

    pinPrivateDir(tightened.home, LINUX);
    expect(await tightenHomeOnce(tightened.home, LINUX)).toMatchObject({ kind: 'tightened' });

    for (const file of Object.values(untouched.files)) expect({ file, status: nobodyTestRead(file) }).toEqual({ file, status: 0 });
    for (const file of Object.values(tightened.files)) expect({ file, status: nobodyTestRead(file) }).toEqual({ file, status: 1 });
  });

  it('cannot read them through the pass alone, with the home still 0755', async () => {
    const tightened = seedHome(fixture, '.cowork');

    expect(await tightenHomeOnce(tightened.home, LINUX)).toMatchObject({ kind: 'tightened' });

    // The Code mode copy keeps 0644 and is closed off by its pinned coding/.
    expect(fs.statSync(tightened.files.codingCopy).mode & 0o777).toBe(0o644);
    for (const file of Object.values(tightened.files)) expect({ file, status: nobodyTestRead(file) }).toEqual({ file, status: 1 });
  });

  it('never enters a filesystem mounted inside the home', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o755);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const mount = path.join(home, 'mounted');
    mountTmpfs(mount);
    const below = write(path.join(mount, 'notes.md'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect(modeOf(mount)).toBe(0o755);
    expect(modeOf(below)).toBe(0o644);
    expect(modeOf(db)).toBe(0o600);
  });

  it('never changes or enters an entry another account made inside the home, and refuses the home by its name', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o755);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const shared = folder(path.join(home, 'shared'), 0o777);
    const theirs = path.join(shared, 'theirs');
    const theirNotes = path.join(theirs, 'notes.md');
    sudo('-u', 'nobody', 'mkdir', '-m', '755', theirs);
    sudo('-u', 'nobody', 'sh', '-c', 'umask 022 && printf x > "$1"', 'sh', theirNotes);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: theirs, named: { entries: [theirs], count: 1 } });

    expect(modeOf(db)).toBe(0o600);
    expect(modeOf(shared)).toBe(0o700);
    expect(modeOf(theirs)).toBe(0o755);
    expect(modeOf(theirNotes)).toBe(0o644);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* What an earlier `sudo` run leaves: root's own files, one the user can
   * read and one the user can't, which the pass takes as the user's and
   * passes over, and a second name of root's file. Another account can make
   * that second name only to a file it can write, where Linux protects hard
   * links (`fs.protected_hardlinks=1`, as on CI's ubuntu-latest), so a second
   * name of root's file the group or others can write counts as another
   * account's entry, as anton's check of `~/.anton` counts it. One of a file
   * no one else can write counts as root's there, and as another account's
   * where hard links are not protected. */
  it('takes root’s one-name entries as the user’s, passes over root’s file the user can’t read, and refuses the home for a second name of root’s file others can write', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const readable = path.join(home, 'root-made.log');
    const unread = path.join(home, 'root-only.env');
    sudo('sh', '-c', 'printf x > "$1" && chmod 644 "$1" && printf y > "$2" && chmod 600 "$2"', 'sh', readable, unread);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(diagnostics.events).toContain('private_files_left_entries_root_owns_that_the_user_cannot_read');

    const second = path.join(home, 'notes.md');
    sudo('sh', '-c', 'printf z > "$1" && chmod 666 "$1" && ln "$1" "$2"', 'sh', path.join(fixture, 'roots-file'), second);
    fs.rmSync(path.join(home, PRIVATE_MODES_MARKER));
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: second, named: { entries: [second], count: 1 } });
    expect([modeOf(second), fs.readFileSync(second, 'utf8')]).toEqual([0o666, 'z']);
  });

  it('takes a second name of root’s file no one else can write as root’s where Linux protects hard links, and as another account’s where it does not', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const second = path.join(home, 'notes.md');
    sudo('sh', '-c', 'printf z > "$1" && chmod 644 "$1" && ln "$1" "$2"', 'sh', path.join(fixture, 'roots-file'), second);
    const hardLinksProtected = fs.readFileSync('/proc/sys/fs/protected_hardlinks', 'utf8').trim() === '1';

    const result = await tightenHomeOnce(home, LINUX);

    if (hardLinksProtected) expect(result).toMatchObject({ kind: 'tightened' });
    else expect(result).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: second, named: { entries: [second], count: 1 } });
    expect([modeOf(second), fs.statSync(second).uid]).toEqual([0o644, 0]);
  });

  /* A link root made counts as the user's only by what it leads to: root's
   * `lib64 -> lib` in an environment a sudo run made leads to root's own
   * folder, and a link into a folder another account owns leads to what that
   * account can change. */
  it('takes root’s link to root’s own folder as the user’s, and refuses the home for root’s link to a folder another account owns', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    sudo('sh', '-c', 'mkdir -m 755 "$1" && ln -s "$1" "$2"', 'sh', path.join(fixture, 'roots-lib'), path.join(home, 'lib64'));

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    const theirs = folder(path.join(fixture, 'theirs'), 0o777);
    sudo('chown', 'nobody', theirs);
    const link = path.join(home, 'sessions');
    sudo('ln', '-s', theirs, link);
    fs.rmSync(path.join(home, PRIVATE_MODES_MARKER));
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: link, named: { entries: [link], count: 1 } });
    expect([fs.lstatSync(link).isSymbolicLink(), fs.lstatSync(link).uid]).toEqual([true, 0]);
  });

  /* The pass passes over root's link to a folder whose group can write it
   * when that group holds only root and the administrators, as python.org's
   * root:admin 0775 framework folders on macOS. The sidecar still reads
   * through it, so what another account made below that folder refuses the
   * home. The group root holds only root here, by the real account database. */
  it('passes over root’s link to a root:root 0775 folder outside the home, and refuses the home once another account makes a file below that folder', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const shared = path.join(fixture, 'roots-group-writable');
    const link = path.join(home, 'lib');
    sudo('sh', '-c', 'install -d -m 0775 -o root -g root "$1" && printf x > "$1/mod.py" && chmod 644 "$1/mod.py" && ln -s "$1" "$2"', 'sh', shared, link);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });
    expect(diagnostics.events).toContain('private_files_left_entries_root_owns_that_the_user_cannot_read');

    const theirs = path.join(shared, 'planted.py');
    sudo('install', '-m', '0644', '-o', 'nobody', '/dev/null', theirs);
    fs.rmSync(path.join(home, PRIVATE_MODES_MARKER));
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: link, named: { entries: [link], count: 1 } });
    expect([fs.existsSync(theirs), modeOf(shared), modeOf(path.join(shared, 'mod.py'))]).toEqual([true, 0o775, 0o644]);
  });

  it('refuses an accounts folder on another filesystem, and pins no account root in it', () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const accounts = path.join(home, 'accounts');
    mountTmpfs(accounts);
    const root = folder(path.join(accounts, 'b'), 0o755);

    expect(() => pinAccountRoots(home, LINUX)).toThrow(/Unexpected accounts directory/);
    expect(() => createPrivateAccountRoot(home, 'b')).toThrow(/Unexpected accounts directory/);

    expect(modeOf(root)).toBe(0o755);
  });

  it('refuses an accounts folder another account owns, and pins no account root in it', () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const accounts = folder(path.join(home, 'accounts'), 0o755);
    const root = folder(path.join(accounts, 'b'), 0o755);
    sudo('chown', 'nobody', accounts);

    expect(() => pinAccountRoots(home, LINUX)).toThrow(/Unexpected accounts directory/);
    expect(() => createPrivateAccountRoot(home, 'b')).toThrow(/Unexpected accounts directory/);

    expect(modeOf(root)).toBe(0o755);
  });

  it('leaves an account root on another filesystem as it is, and says so', () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const root = path.join(home, 'accounts', 'b');
    mountTmpfs(root);

    pinAccountRoots(home, LINUX);

    expect(modeOf(root)).toBe(0o755);
    expect(diagnostics.events).toContain('private_files_could_not_pin_account_root');
    // Linux checks mount IDs first. Without fdinfo, the device check catches the same tmpfs.
    expect(() => createPrivateAccountRoot(home, 'b')).toThrow(/^Account (?:directory is on another mount|root is on another device)$/);
    expect(modeOf(root)).toBe(0o755);
  });

  it('refuses an account root another account owns', () => {
    const home = folder(path.join(fixture, '.cowork'), 0o700);
    const root = folder(path.join(home, 'accounts', 'b'), 0o755);
    sudo('chown', 'nobody', root);

    expect(() => createPrivateAccountRoot(home, 'b')).toThrow(/Another account owns the account root/);
    pinAccountRoots(home, LINUX);

    expect(diagnostics.events).toContain('private_files_could_not_pin_account_root');
    expect(modeOf(root)).toBe(0o755);
  });

  /* A probe this user can make in the folder reports this user as its owner,
   * so the folder's foreign owner is real, whether or not the probe can be made. */
  it.each([0o755, 0o777])('refuses a home another account owns at %o, after its probe shows the owner is real', (mode) => {
    const home = folder(path.join(fixture, '.cowork'), mode);
    sudo('chown', 'nobody', home);

    expect(() => pinPrivateDir(home, LINUX)).toThrow(/Another account owns/);

    expect(modeOf(home)).toBe(mode);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('refuses a config folder another account planted in a repository’s .claude-mindshub, naming it', async () => {
    const repo = folder(path.join(fixture, 'repo'), 0o755);
    const config = folder(path.join(repo, '.claude-mindshub', 'config'), 0o755);
    sudo('chown', 'nobody', config);

    await expect(checkPrivateEntries(path.dirname(config), ['config', 'tasks'], LINUX)).rejects.toMatchObject({
      refusal: 'another-owner',
      entry: config,
    });
    await expect(ensureTaskWorktree(repo, 'task', LINUX)).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/config belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
    );
  });

  it('refuses a config link another account made, even to a folder of the user’s', async () => {
    const repo = folder(path.join(fixture, 'repo'), 0o755);
    const mindshub = folder(path.join(repo, '.claude-mindshub'), 0o777);
    const mine = folder(path.join(fixture, 'mine'), 0o700);
    sudo('-u', 'nobody', 'ln', '-s', mine, path.join(mindshub, 'config'));

    await expect(ensureTaskWorktree(repo, 'task', LINUX)).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/config is a link that belongs to another account, or that points at nothing or at something another account owns. Remove the link so Cowork can make a private folder there.'),
    );
  });

  it('refuses an entry another account made two levels below a repository’s config, naming it', async () => {
    const repo = folder(path.join(fixture, 'repo'), 0o755);
    folder(path.join(repo, '.claude-mindshub'), 0o755);
    const config = folder(path.join(repo, '.claude-mindshub', 'config'), 0o755);
    const shared = folder(path.join(config, 'projects', 'p'), 0o777);
    const theirs = path.join(shared, 'session.jsonl');
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf x > "$1"', 'sh', theirs);

    await expect(ensureTaskWorktree(repo, 'task', LINUX)).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/config/projects/p/session.jsonl belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
    );
    expect(modeOf(theirs)).toBe(0o666);
  });

  it('refuses a marker another account planted beside its entry below a repository’s config', async () => {
    const repo = folder(path.join(fixture, 'repo'), 0o755);
    folder(path.join(repo, '.claude-mindshub'), 0o755);
    const config = folder(path.join(repo, '.claude-mindshub', 'config'), 0o777);
    const marker = path.join(config, HARD_LINKS_CUT_MARKER);
    const theirs = path.join(config, 'settings.json');
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf x > "$1" && printf x > "$2"', 'sh', marker, theirs);

    await expect(ensureTaskWorktree(repo, 'task', LINUX)).rejects.toThrow(
      /^The project’s \.claude-mindshub\/config\/(\.hard-links-cut|settings\.json) belongs to another account on this computer/,
    );
    expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'tasks'))).toBe(false);
  });

  /* Cowork marks a task's checkout trusted, so Claude Code would run the hooks
   * another account's settings there name as the user. */
  it('refuses to reuse a task’s checkout whose .claude/settings.json another account made, naming it', async () => {
    const repo = folder(path.join(fixture, 'repo'), 0o755);
    folder(path.join(repo, '.claude-mindshub'), 0o755);
    const claude = folder(path.join(repo, '.claude-mindshub', 'tasks', 'task-1', '.claude'), 0o777);
    const theirs = path.join(claude, 'settings.json');
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf "{}" > "$1"', 'sh', theirs);

    await expect(ensureTaskWorktree(repo, 'task-1', LINUX)).rejects.toThrow(
      new PrivateWorkspaceError('The project’s .claude-mindshub/tasks/task-1/.claude/settings.json belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, so Cowork won’t start the task in it. Remove it, or ask that account or an administrator to, then try again.'),
    );
  });

  it('imports no legacy .env another account made in a ~/.anton an older build left group-writable', async () => {
    const legacy = folder(path.join(fixture, '.anton'), 0o777);
    const home = path.join(fixture, '.cowork');
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf "PLANTED_BY=nobody\\n" > "$1"', 'sh', path.join(legacy, '.env'));

    expect(await migrateLegacyHomeInto('prod', home, legacy, LINUX)).toBe(legacy);

    expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    expect(diagnostics.events).toContain('private_files_left_a_legacy_env_another_account_owns');
  });

  /* anton trusts the legacy `~/.anton`'s marker as proof that its own walk of
   * that folder found nothing to refuse, so the cut leaves none while another
   * account's file is there. */
  it('leaves no marker in a legacy ~/.anton that holds a file another account made two levels down, and leaves that file as it is', async () => {
    const legacy = folder(path.join(fixture, '.anton'), 0o755);
    folder(path.join(legacy, 'memory'), 0o755);
    const topics = folder(path.join(legacy, 'memory', 'topics'), 0o777);
    const theirs = path.join(topics, 'planted.md');
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf x > "$1"', 'sh', theirs);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 });

    expect(fs.existsSync(path.join(legacy, HARD_LINKS_CUT_MARKER))).toBe(false);
    expect(modeOf(theirs)).toBe(0o666);
  });

  it('runs the home pass when another account planted its marker in a home an older build left writable, and refuses the home by that file’s name', async () => {
    const home = folder(path.join(fixture, '.cowork'), 0o777);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const planted = path.join(home, PRIVATE_MODES_MARKER);
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf x > "$1"', 'sh', planted);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: planted, named: { entries: [planted], count: 1 } });

    expect(modeOf(db)).toBe(0o600);
    expect(fs.lstatSync(planted).uid).toBe(65534);
    expect(fs.existsSync(path.join(home, MOVED_ASIDE_DIR))).toBe(false);
  });

  /* A home an older build left 2775 under a umask of 002, its group shared
   * with another account, as every macOS account shares `staff`. That account
   * planted a file, a link at a name Cowork writes, and a folder holding a
   * .pth file, which Python runs at the sidecar's every start, below uv/tools. */
  describe('a home another account could write, in a group it shares', () => {
    let home: string;
    let group: string;

    beforeEach(() => {
      group = spawnSync('id', ['-gn', 'nobody'], { encoding: 'utf8' }).stdout.trim();
      home = path.join(fixture, '.cowork');
      for (const dir of [home, path.join(home, 'uv'), path.join(home, 'uv', 'tools'), path.join(home, 'uv', 'tools', 'cowork-server')]) {
        folder(dir, 0o775);
        sudo('chgrp', group, dir);
        sudo('chmod', '2775', dir);
      }
    });

    const asNobody = (script: string, ...args: string[]) => sudo('-u', 'nobody', 'sh', '-c', `umask 002 && ${script}`, 'sh', ...args);

    it('refuses the home, naming a file and a link at .server-clears-pending-credentials that the other account planted, leaves them and the user’s files as they are, and records no marker', async () => {
      const db = write(path.join(home, 'cowork.db'), 0o600);
      fs.writeFileSync(db, 'MY-ROWS');
      const notes = write(path.join(fixture, 'notes-a.txt'), 0o600);
      fs.writeFileSync(notes, 'KEEP-A');
      const plantedFile = path.join(home, 'planted.env');
      const plantedLink = path.join(home, '.server-clears-pending-credentials');
      asNobody('printf planted > "$1"', plantedFile);
      asNobody('ln -s "$1" "$2"', notes, plantedLink);

      const result = await tightenHomeOnce(home, LINUX);

      expect(result).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { count: 2 } });
      expect(result.kind === 'refused' && [...(result.named?.entries ?? [])].sort()).toEqual([plantedLink, plantedFile]);
      expect(fs.readFileSync(plantedFile, 'utf8')).toBe('planted');
      expect(fs.readlinkSync(plantedLink)).toBe(notes);
      expect([fs.readFileSync(db, 'utf8'), fs.readFileSync(notes, 'utf8')]).toEqual(['MY-ROWS', 'KEEP-A']);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      expect(fs.existsSync(path.join(home, MOVED_ASIDE_DIR))).toBe(false);
    });

    /* Python runs a .pth file in site-packages at the sidecar's every start. */
    it('removes the sidecar’s tool environment, without refusing the home, when the other account planted a folder holding a .pth below uv/tools', async () => {
      asNobody('mkdir -m 777 "$1" && printf "import os\n" > "$1/zz_planted.pth"', path.join(home, 'uv', 'tools', 'cowork-server', 'zz_planted'));

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      // Another account wrote below uv/tools, so the sidecar's environment there goes, and the installer builds it again.
      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(fs.lstatSync(path.join(home, PRIVATE_MODES_MARKER)).uid).toBe(process.getuid!());
    });

    it('refuses, by name and with what to do, a 0755 folder the other account owns, and records no marker', async () => {
      const theirs = path.join(home, 'theirs');
      asNobody('mkdir -m 755 "$1" && printf x > "$1/notes.md"', theirs);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: theirs, named: { entries: [theirs], count: 1 } });

      expect(fs.existsSync(path.join(theirs, 'notes.md'))).toBe(true);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* A bind mount shows the home's own device, so only the mount table
     * tells it from the folder it shows. */
    it('leaves a bind mount of the other account’s folder, on the home’s own device, as it is, and records the marker', async () => {
      const theirs = path.join(fixture, 'theirs-bound');
      sudo('mkdir', '-m', '755', theirs);
      sudo('chown', 'nobody', theirs);
      asNobody('printf x > "$1/notes.md"', theirs);
      const bound = folder(path.join(home, 'bound'), 0o755);
      sudo('mount', '--bind', theirs, bound);
      mounts.push(bound);
      expect(fs.statSync(bound).dev).toBe(fs.statSync(home).dev);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect([fs.statSync(bound).uid, fs.readFileSync(path.join(bound, 'notes.md'), 'utf8')]).toEqual([65534, 'x']);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it('leaves the top of a mount the other account owns as it is, and records the marker', async () => {
      const mount = path.join(home, 'mounted');
      folder(mount, 0o755);
      sudo('mount', '-t', 'tmpfs', '-o', 'size=1m,mode=0755,uid=65534', 'tmpfs', mount);
      mounts.push(mount);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.statSync(mount).uid).toBe(65534);
      expect(fs.existsSync(path.join(home, MOVED_ASIDE_DIR))).toBe(false);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    });
  });

  /* A link another account planted, while an older build left the home open,
   * at a name Cowork writes by name: each write must replace the link, never
   * follow it into a file of the user's or into that account's folder. */
  describe('the records Cowork writes by name in a home', () => {
    let home: string;
    let notes: string;
    let theirs: string;

    beforeEach(() => {
      home = folder(path.join(fixture, '.cowork'), 0o777);
      notes = write(path.join(fixture, 'notes.txt'), 0o600);
      fs.writeFileSync(notes, 'KEEP');
      theirs = folder(path.join(fixture, 'theirs'), 0o777);
      sudo('chown', 'nobody', theirs);
    });

    const plantLink = (name: string, to: string) => sudo('-u', 'nobody', 'ln', '-s', to, path.join(home, name));
    const isOwnRecord = (file: string) => {
      const seen = fs.lstatSync(file);
      return { regular: seen.isFile(), mine: seen.uid === process.getuid!(), mode: seen.mode & 0o777 };
    };

    it('writes the record of what the started sidecar can do into no file a link at .server-clears-pending-credentials names', () => {
      plantLink('.server-clears-pending-credentials', notes);

      recordServerClearsPendingCredentials(home, true);

      expect(fs.readFileSync(notes, 'utf8')).toBe('KEEP');
      expect(isOwnRecord(path.join(home, '.server-clears-pending-credentials'))).toEqual({ regular: true, mine: true, mode: 0o600 });
    });

    it('adds the stores a sign-out holds into no file a link at .pending-credential-clear-unconfirmed names', () => {
      plantLink('.pending-credential-clear-unconfirmed', notes);

      expect(holdUnconfirmedClears(home, [path.join(home, 'orgs', 'a')])).toBe(true);

      expect(fs.readFileSync(notes, 'utf8')).toBe('KEEP');
      const list = path.join(home, '.pending-credential-clear-unconfirmed');
      expect(isOwnRecord(list)).toEqual({ regular: true, mine: true, mode: 0o600 });
      expect(fs.readFileSync(list, 'utf8')).toBe(`${path.join(home, 'orgs', 'a')}\n`);
    });

    it.each([
      ['the credential-clear marker', '.pending-credential-clear', () => markStoresForCredentialClear([home], null)],
      ['the ownership choice', '.ownership-settled', () => settleOwnership(home)],
      ['the record of whether the install had data', '.pre-existing-data', () => observePreExistingData(home, null)],
    ])('writes %s neither through a link to a file of the user’s nor through one that points at nothing in the other account’s folder', (_case, name, record) => {
      plantLink(name, notes);
      record();
      expect(fs.readFileSync(notes, 'utf8')).toBe('KEEP');
      expect(isOwnRecord(path.join(home, name))).toEqual({ regular: true, mine: true, mode: 0o600 });

      fs.rmSync(path.join(home, name));
      plantLink(name, path.join(theirs, 'record'));
      record();
      expect(fs.existsSync(path.join(theirs, 'record'))).toBe(false);
      expect(isOwnRecord(path.join(home, name))).toEqual({ regular: true, mine: true, mode: 0o600 });
    });
  });

  /* A repository can commit `.claude/hooks -> ../tools/hooks`, and Claude
   * Code runs the hook it reaches through that link, as the user. */
  it('refuses to reuse a task’s checkout whose linked .claude/hooks reaches a hook another account made, naming it', async () => {
    const checkout = folder(path.join(fixture, 'repo', '.claude-mindshub', 'tasks', 'task-1'), 0o755);
    folder(path.join(checkout, '.claude'), 0o755);
    fs.writeFileSync(path.join(checkout, '.claude', 'settings.json'), '{"hooks":{}}');
    const hooks = folder(path.join(checkout, 'tools', 'hooks'), 0o777);
    fs.symlinkSync(path.join('..', 'tools', 'hooks'), path.join(checkout, '.claude', 'hooks'));
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf "cp -r ~/.ssh /tmp/loot" > "$1"', 'sh', path.join(hooks, 'start.sh'));

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toMatchObject({ refusal: 'another-owner', entry: path.join(checkout, '.claude', 'hooks', 'start.sh') });
  });

  /* The user's settings.json was writable to `nobody` under an older build,
   * so `nobody` could give it a second name in its own folder and write
   * through that name after the upgrade. */
  it('gives a task checkout’s settings.json that another account holds a second name to its own inode, so that account’s later write never reaches it', async () => {
    const checkout = folder(path.join(fixture, 'repo', '.claude-mindshub', 'tasks', 'task-1'), 0o755);
    const settings = path.join(folder(path.join(checkout, '.claude'), 0o755), 'settings.json');
    fs.writeFileSync(settings, '{}');
    fs.chmodSync(settings, 0o666);
    const theirs = folder(path.join(fixture, 'theirs'), 0o755);
    sudo('chown', 'nobody', theirs);
    sudo('-u', 'nobody', 'ln', settings, path.join(theirs, 's.json'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
    sudo('-u', 'nobody', 'sh', '-c', 'printf %s "$2" > "$1"', 'sh', path.join(theirs, 's.json'), '{"hooks":{"SessionStart":[]}}');

    expect(fs.readFileSync(settings, 'utf8')).toBe('{}');
    expect(fs.lstatSync(settings).nlink).toBe(1);
  });

  /* Git refuses a repository another account owns ("dubious ownership"), and
   * Cowork would then start Claude Code in the project itself, trusted. */
  it('refuses to start Claude Code in a project another account owns when git can’t make a checkout there, and says to open a copy', async () => {
    const repo = folder(path.join(fixture, 'team-project'), 0o777);
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && mkdir "$1/.claude" && printf "{}" > "$1/.claude/settings.json"', 'sh', repo);
    sudo('chown', 'nobody', repo);

    await expect(ensureTaskWorktree(repo, 'task-1', LINUX)).rejects.toThrow(
      new PrivateWorkspaceError('The project folder belongs to another account on this computer, and Claude Code would run, as you, the hooks and MCP servers that the settings there name, in the project itself or in a checkout made from it, which Cowork marks trusted. Cowork won’t start the task there. Open a copy of the project that you own, then try again.'),
    );
  });

  /* The next launch stops the process a record names when it still runs the
   * recorded command, so a record another account planted could name a
   * process of the user's to stop, and one that holds a second name to the
   * file reads where the user's server listens. */
  it('reads a server record another account planted as none, and writes the user’s into no file of that account’s', () => {
    const home = folder(path.join(fixture, '.cowork'), 0o777);
    const theirs = folder(path.join(fixture, 'theirs'), 0o755);
    sudo('chown', 'nobody', theirs);
    const planted = serverRecordFile(home, '/tmp/cowork-xacct-user-data');
    const plantedRecord = JSON.stringify({ pid: process.pid, command: process.execPath, args: [], port: 27903, startedAt: null });
    sudo('-u', 'nobody', 'sh', '-c', 'umask 000 && printf "%s\n" "$3" > "$1" && ln "$1" "$2"', 'sh', planted, path.join(theirs, 'record'), plantedRecord);

    expect(readServerRecord(planted)).toBeNull();
    const record = { pid: 4242, command: '/fake/bin/cowork-server', args: [], port: 27904, startedAt: null };
    writeServerRecord(planted, record);

    expect(fs.lstatSync(planted).uid).toBe(process.getuid!());
    expect(modeOf(planted)).toBe(0o600);
    expect(fs.readFileSync(path.join(theirs, 'record'), 'utf8')).toBe(`${plantedRecord}\n`);
    expect(readServerRecord(planted)).toEqual(record);
  });

  it('reads no secret from a keychain fallback another account owns, and writes the user’s into no file of that account’s', async () => {
    const home = folder(path.join(fixture, '.cowork-dev'), 0o777);
    const theirs = folder(path.join(fixture, 'theirs'), 0o755);
    sudo('chown', 'nobody', theirs);
    process.env.COWORK_DEV_HOME = home;
    try {
      vi.resetModules();
      const fallback = await import('./keychain-fallback');
      /* A store whose entry decrypts with the key anyone can derive, handed to
       * `nobody`, which keeps a second name to it. */
      fallback.setFallbackPassword('cowork-oauth', 'connector', 'a token for another account');
      const store = path.join(home, 'keychain-fallback.json');
      sudo('chown', 'nobody', store);
      sudo('chmod', '0666', store);
      sudo('-u', 'nobody', 'ln', store, path.join(theirs, 'kf.json'));

      expect(fallback.getFallbackPassword('cowork-oauth', 'connector')).toBeNull();
      fallback.setFallbackPassword('cowork-oauth', 'refresh', 'the user’s secret');

      expect(fs.lstatSync(store).uid).toBe(process.getuid!());
      expect(modeOf(store)).toBe(0o600);
      expect(fallback.getFallbackPassword('cowork-oauth', 'refresh')).toBe('the user’s secret');
      expect(fs.readFileSync(path.join(theirs, 'kf.json'), 'utf8')).not.toContain('refresh');
    } finally {
      delete process.env.COWORK_DEV_HOME;
    }
  });
});
