import { execFile, execFileSync } from 'child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRIVATE_MODES_MARKER, PrivateFolderError, isAcceptedOwner, readLinkOwners, readOwnTextFileSync, readWindowsOwners, restrictHomeOutsideProfile, volumeKeepsAccessLists } from './private-files';

/* Constrained Language mode, the mode WDAC and AppLocker run PowerShell in.
 * While `constrained.on`, every Windows PowerShell run the app makes switches
 * its session to that mode first, then parses and runs the script it was
 * given through Invoke-Expression, so the script is parsed in that mode as
 * well as run. That is each asynchronous run, and the synchronous owner read
 * (`readOwnFileSync`), which hands its paths over in a file; this file's own
 * synchronous PowerShell checks run in Full Language mode. */
const constrained = vi.hoisted(() => ({ on: false }));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const wrapper = [
    "$ErrorActionPreference = 'Stop'",
    "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'",
    'Invoke-Expression $env:COWORK_TEST_SCRIPT',
  ].join('\n');
  const inConstrainedMode = (args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    const at = args.indexOf('-EncodedCommand');
    const script = Buffer.from(args[at + 1], 'base64').toString('utf16le');
    const wrapped = [...args.slice(0, at + 1), Buffer.from(wrapper, 'utf16le').toString('base64'), ...args.slice(at + 2)];
    return { args: wrapped, options: { ...options, env: { ...(options.env ?? process.env), COWORK_TEST_SCRIPT: script } } };
  };
  const execFile = ((file: string, args: string[], options: { env?: NodeJS.ProcessEnv }, callback: () => void) => {
    if (!constrained.on || !file.toLowerCase().endsWith('\\powershell.exe')) return actual.execFile(file, args, options, callback);
    const run = inConstrainedMode(args, options);
    return actual.execFile(file, run.args, run.options, callback);
  }) as unknown as typeof actual.execFile;
  const execFileSync = ((file: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    if (!constrained.on || !file.toLowerCase().endsWith('\\powershell.exe') || options?.env?.COWORK_PRIVATE_PATHS_FILE === undefined) return actual.execFileSync(file, args, options);
    const run = inConstrainedMode(args, options);
    return actual.execFileSync(file, run.args, run.options);
  }) as unknown as typeof actual.execFileSync;
  return { ...actual, execFile, execFileSync, default: { ...actual, execFile, execFileSync } };
});

/* System32 tools by their full paths, as the app runs them. */
const SYSTEM32 = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const ICACLS = path.win32.join(SYSTEM32, 'icacls.exe');
const POWERSHELL = path.win32.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/* LOCAL SERVICE: an account other than the user, Administrators and SYSTEM.
 * The runner is elevated, so icacls can hand a folder to it. */
const ANOTHER_ACCOUNT = '*S-1-5-19';

/* An allow entry for LOCAL SERVICE, of its own or inherited, as `icacls
 * /save` writes it. */
const GRANTED_TO_ANOTHER_ACCOUNT = /\(A;[^()]*;;;(LS|S-1-5-19)\)/;

/* Windows PowerShell ships with the OS. Let it initialize its own module
 * paths when the test runner was started by PowerShell 7. */
const windowsPowerShellEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'));

/* A script run the way the app runs one, so under the Constrained Language
 * mode shim while it is on. */
function powershell(script: string): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { env: windowsPowerShellEnv() }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

function makeRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-project-acl-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'example.txt'), 'example');
  execFileSync('git', ['add', 'example.txt'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'fixture'], { cwd: repo });
  return repo;
}

/* `folder`'s own list, as `icacls /save` writes it: the folder's name, then
 * its list in SDDL. */
function listOf(folder: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-acl-test-'));
  try {
    const saved = path.join(dir, 'acl');
    execFileSync(ICACLS, [folder, '/save', saved, '/L', '/Q']);
    return fs.readFileSync(saved).toString('utf16le');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const onWindows = process.platform === 'win32';

describe.skipIf(!onWindows)('the Constrained Language mode these tests put PowerShell in', () => {
  afterEach(() => {
    constrained.on = false;
  });

  it('is in force, and refuses the forms Cowork’s scripts no longer use', async () => {
    constrained.on = true;

    expect((await powershell('$ExecutionContext.SessionState.LanguageMode')).trim()).toBe('ConstrainedLanguage');
    await expect(powershell('[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value')).rejects.toThrow();
    await expect(powershell("Add-Type -TypeDefinition 'public static class CoworkLanguageProbe {}'")).rejects.toThrow();
  }, 60_000);

  /* The owner read runs on every task, so it must answer the same in both modes. */
  it('reads the same user and owners as Full Language mode', async () => {
    const repo = makeRepo();
    try {
      const theirs = path.join(repo, 'theirs.txt');
      fs.writeFileSync(theirs, 'x');
      execFileSync(ICACLS, [theirs, '/setowner', ANOTHER_ACCOUNT]);
      const paths = [repo, path.join(repo, 'example.txt'), theirs];

      const full = await readWindowsOwners(paths);
      constrained.on = true;
      const constrainedRead = await readWindowsOwners(paths);

      expect(constrainedRead).toEqual(full);
      expect(full.owners[2]).toEqual({ kind: 'owner', sid: 'S-1-5-19' });
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* The probe Cowork makes in a folder whose owner it refuses stays open with
   * share mode 0 (libuv's UV_FS_O_EXLOCK, 0x10000000 on Windows) while its
   * owner is read, so the account that owns the folder can't swap it. Get-Acl
   * opens a file only to read its security, which share mode 0 still allows.
   * After the read, Cowork checks that the path still names the held file by
   * its lstat and its descriptor's fstat, which share mode 0 allows too. */
  it('reads the owner of a file held with share mode 0, which can’t be renamed or deleted meanwhile, the same in both modes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-held-'));
    const held = path.join(dir, 'probe');
    const fd = fs.openSync(held, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | 0x10000000, 0o600);
    try {
      expect(() => fs.renameSync(held, path.join(dir, 'moved'))).toThrow();
      expect(() => fs.unlinkSync(held)).toThrow();
      const named = fs.lstatSync(held, { bigint: true });
      const opened = fs.fstatSync(fd, { bigint: true });
      expect(named.isFile()).toBe(true);
      expect({ dev: named.dev, ino: named.ino }).toEqual({ dev: opened.dev, ino: opened.ino });

      const full = await readWindowsOwners([held]);
      constrained.on = true;
      const constrainedRead = await readWindowsOwners([held]);

      // A new file's owner is the runner's default owner, as a probe's is.
      const [owner] = full.owners;
      expect(owner.kind === 'owner' && isAcceptedOwner(owner.sid, full.user)).toBe(true);
      expect(constrainedRead).toEqual(full);
    } finally {
      fs.closeSync(fd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // Constrained Language can query Win32_Directory without the Storage module.
  it('reports persistent NTFS access lists in both Full and Constrained Language modes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-volume-'));
    try {
      expect(await volumeKeepsAccessLists(dir)).toBe(true);
      constrained.on = true;
      expect(await volumeKeepsAccessLists(dir)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

/* Each case runs in Full Language mode and in Constrained Language mode, and
 * expects the same answer in both. */
describe.skipIf(!onWindows).each([
  ['Full Language mode', false],
  ['Constrained Language mode', true],
])('a task’s .claude-mindshub, with PowerShell in %s', (_mode, constrainedLanguage) => {
  beforeEach(() => {
    constrained.on = constrainedLanguage;
  });
  afterEach(() => {
    constrained.on = false;
  });

  /* A home a link moves out of the profile, onto another drive, kept the
   * drive's inherited list under an older build, so another account could put
   * a file of its own there. Once the home's owner-only list is on, the walk
   * of the whole home refuses the home, naming that file, and leaves it. */
  it('refuses a home outside the profile that holds a file another account owns two levels down, naming it, and leaves it where it is', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const theirs = path.join(home, 'accounts', 'b', '.env');
      fs.mkdirSync(path.dirname(theirs), { recursive: true });
      fs.writeFileSync(theirs, 'PLANTED_BY=another-account\n');
      const mine = path.join(home, 'state.json');
      fs.writeFileSync(mine, '{}');
      execFileSync(ICACLS, [theirs, '/setowner', ANOTHER_ACCOUNT]);

      await expect(restrictHomeOutsideProfile(home, { profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', path.join(fs.realpathSync.native(home), 'accounts', 'b', '.env')));

      expect(fs.readFileSync(theirs, 'utf8')).toBe('PLANTED_BY=another-account\n');
      expect((await readWindowsOwners([theirs])).owners).toEqual([{ kind: 'owner', sid: 'S-1-5-19' }]);
      expect(readOwnTextFileSync(theirs)).toBeNull();
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);

  /* Get-Acl reads what a junction leads to, so the walk reads each junction's
   * own owner through WMI (`readLinkOwners`). The user's own junctions stay:
   * cowork-server's skill junctions and a package manager's junctions in a Code
   * workspace. The walk also removes the tool environment, here one whose own
   * list lets Users change it, and the UI cache, without following a junction
   * there out of the home. */
  it('keeps the user’s own junctions in a home outside the profile, records its marker, and removes its exposed tool environment and its UI cache without following a junction', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-outside-'));
    try {
      const skill = path.join(home, 'skills', 'summarize');
      fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, 'SKILL.md'), '# summarize');
      const skillLink = path.join(home, 'projects', 'p', 'skills', 'summarize');
      fs.mkdirSync(path.dirname(skillLink), { recursive: true });
      fs.symlinkSync(skill, skillLink, 'junction');
      fs.writeFileSync(path.join(outside, 'keep.txt'), 'KEEP');
      const streams = path.join(home, 'streams');
      fs.symlinkSync(outside, streams, 'junction');
      const tool = path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py');
      fs.mkdirSync(path.dirname(tool), { recursive: true });
      fs.writeFileSync(tool, 'import os');
      fs.symlinkSync(outside, path.join(home, 'uv', 'tools', 'linked'), 'junction');
      execFileSync(ICACLS, [path.join(home, 'uv'), '/grant', '*S-1-5-32-545:(OI)(CI)M', '/Q']);
      const bundle = path.join(home, 'ui-cache', 'current', 'index.html');
      fs.mkdirSync(path.dirname(bundle), { recursive: true });
      fs.writeFileSync(bundle, '<html></html>');

      await restrictHomeOutsideProfile(home, { profile });

      expect(fs.readFileSync(path.join(skillLink, 'SKILL.md'), 'utf8')).toBe('# summarize');
      expect(fs.readFileSync(path.join(streams, 'keep.txt'), 'utf8')).toBe('KEEP');
      expect([fs.existsSync(path.join(home, 'uv')), fs.existsSync(path.join(home, 'ui-cache'))]).toEqual([false, false]);
      expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('KEEP');
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }, 60_000);

  /* Proven exposure: a uv whose entries the user owns and whose lists admit
   * no other account stays, and the installer has nothing to rebuild. */
  it('keeps a tool environment no other account can write in a home outside the profile, and records its marker', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const tool = path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py');
      fs.mkdirSync(path.dirname(tool), { recursive: true });
      fs.writeFileSync(tool, 'import os');

      await restrictHomeOutsideProfile(home, { profile });

      expect(fs.readFileSync(tool, 'utf8')).toBe('import os');
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);

  /* A pnpm workspace in a Code checkout nests its junctions past Windows' 260
   * characters. The link owner read hands WMI each such path without `\\?\`,
   * and must read the junction's own owner there too, or the user's own
   * junction would read as unreached and the home be refused. */
  it('keeps the user’s own junction whose path passes 260 characters in a home outside the profile, and records its marker', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const store = path.join(home, 'coding', 'task-1', 'repo', 'node_modules', '.pnpm');
      const target = path.join(store, 'left-pad@1.3.0', 'node_modules', 'left-pad');
      fs.mkdirSync(target, { recursive: true });
      const deep = path.join(store, 'p'.repeat(100), 'q'.repeat(100), 'node_modules', 'left-pad');
      fs.mkdirSync(path.dirname(deep), { recursive: true });
      fs.symlinkSync(target, deep, 'junction');
      expect(deep.length).toBeGreaterThan(260);

      await restrictHomeOutsideProfile(home, { profile });

      expect(fs.lstatSync(deep).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 120_000);

  /* A home on a network share reaches Windows as `\\?\UNC\server\share\...`,
   * which the link owner read hands WMI as `\\server\share\...`. The runner
   * is an administrator, so the computer's own administrative share reaches a
   * folder on its drive. A junction can't be made through a share, so it is
   * made through the folder's local path. A runner that serves no such share
   * skips the case, so a red step names the walk, not the runner. */
  it('keeps the user’s own junction in a home on a network share, read through the share, and records its marker', async (ctx) => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-share-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const target = path.join(local, 'coding', 'task-1', 'repo', 'node_modules', '.pnpm', 'left-pad');
      fs.mkdirSync(target, { recursive: true });
      const junction = path.join(path.dirname(path.dirname(target)), 'left-pad');
      fs.symlinkSync(target, junction, 'junction');
      const { root } = path.win32.parse(local);
      const shared = path.win32.join(`\\\\localhost\\${root[0]}$`, local.slice(root.length));
      ctx.skip(!fs.existsSync(path.win32.join(shared, 'coding')), `this runner serves no administrative share at ${shared}`);

      await restrictHomeOutsideProfile(shared, { profile });

      expect(fs.lstatSync(junction).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(local, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(local, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 120_000);

  /* The link owner read runs one WMI query per junction, and its time limit
   * grows with their count (`ownerReadLimits`); a workspace holds thousands.
   * It runs in Constrained Language mode alone, the stricter of the two, so
   * the job stays well inside its time limit. */
  it.runIf(constrainedLanguage)('reads the owners of a workspace’s two thousand junctions within the owner read’s limit, and records its marker', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const modules = path.join(home, 'coding', 'task-1', 'repo', 'node_modules');
      const target = path.join(modules, '.pnpm', 'shared');
      fs.mkdirSync(target, { recursive: true });
      for (let index = 0; index < 2000; index += 1) fs.symlinkSync(target, path.join(modules, `dep-${index}`), 'junction');

      await restrictHomeOutsideProfile(home, { profile });

      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 600_000);

  /* Both directions pin that the read never follows the junction: a read of
   * what it leads to would accept the first and refuse the second. */
  it('reads a junction’s own owner, not what it leads to, so it refuses a junction another account owns that leads to the user’s folder, and keeps the user’s own that leads to another account’s', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-mine-'));
    const theirs = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-theirs-'));
    try {
      execFileSync(ICACLS, [theirs, '/setowner', ANOTHER_ACCOUNT]);
      const theirJunction = path.join(home, 'files');
      fs.symlinkSync(mine, theirJunction, 'junction');
      execFileSync(ICACLS, [theirJunction, '/setowner', ANOTHER_ACCOUNT, '/L']);
      const myJunction = path.join(home, 'projects', 'p', 'skills', 'team');
      fs.mkdirSync(path.dirname(myJunction), { recursive: true });
      fs.symlinkSync(theirs, myJunction, 'junction');

      const owners = await readLinkOwners([theirJunction, myJunction]);
      expect(owners.owners[0]).toEqual({ kind: 'owner', sid: 'S-1-5-19' });
      // The runner is elevated, so what it makes may be owned by Administrators rather than by its own SID.
      expect(owners.owners[1].kind === 'owner' && isAcceptedOwner(owners.owners[1].sid, owners.user)).toBe(true);
      constrained.on = true;
      expect((await readLinkOwners([theirJunction, myJunction])).owners).toEqual(owners.owners);
      constrained.on = false;

      await expect(restrictHomeOutsideProfile(home, { profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', path.join(fs.realpathSync.native(home), 'files')));

      expect([theirJunction, myJunction].map((link) => fs.lstatSync(link).isSymbolicLink())).toEqual([true, true]);
    } finally {
      constrained.on = false;
      for (const dir of [home, profile, mine, theirs]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // A direct read before the home walk must check the file's own owner.
  it('reads as none a file another account owns in a home outside the profile before any walk, and the user’s own file as it is', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-unwalked-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const theirs = path.join(home, 'refresh-token.dat');
      fs.writeFileSync(theirs, 'PLANTED_BY=another-account');
      execFileSync(ICACLS, [theirs, '/setowner', ANOTHER_ACCOUNT]);
      const mine = path.join(home, 'state.json');
      fs.writeFileSync(mine, '{}');

      expect(readOwnTextFileSync(theirs, { profile })).toBeNull();
      expect(readOwnTextFileSync(mine, { profile })).toBe('{}');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);

  /* A home a link moves out of the profile kept the drive's inherited list
   * under an older build, so another account could add a grant of its own to
   * a file there, which the home's own list doesn't replace. */
  it('removes a grant to another account placed on a file in a home outside the profile, and records its marker', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-home-outside-'));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-other-profile-'));
    try {
      const env = path.join(home, '.env');
      fs.writeFileSync(env, 'ANTON_MINDS_URL=prod\n');
      execFileSync(ICACLS, [env, '/grant', `${ANOTHER_ACCOUNT}:R`]);
      expect(listOf(env)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);

      await restrictHomeOutsideProfile(home, { profile });

      expect(listOf(env)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(fs.readFileSync(env, 'utf8')).toBe('ANTON_MINDS_URL=prod\n');
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);
});
