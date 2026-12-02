import { execFile, execFileSync } from 'child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateWorkspaceError, ensureTaskWorktree } from './coding-workspace';
import { PRIVATE_MODES_MARKER, PrivateFolderError, isAcceptedOwner, readLinkOwners, readOwnTextFileSync, readWindowsOwners, restrictHomeOutsideProfile, sddlIsOwnerOnly, volumeKeepsAccessLists } from './private-files';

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

function grantsUsersRead(file: string): boolean {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$acl = Get-Acl -LiteralPath $env:COWORK_TEST_ACL_PATH',
    '$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])',
    '$broad = $rules | Where-Object { $_.IdentityReference.Value -eq "S-1-5-32-545" -and $_.AccessControlType -eq "Allow" -and ($_.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) }',
    '[bool]$broad',
  ].join('; ');
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const result = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    env: { ...windowsPowerShellEnv(), COWORK_TEST_ACL_PATH: file }, encoding: 'utf8',
  }).trim();
  if (result !== 'True' && result !== 'False') throw new Error(`Unexpected Windows ACL result: ${result}`);
  return result === 'True';
}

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

/* A folder below config whose full path passes Windows' 260 characters, as
 * Claude Code's project folders, named after the task worktree's path, do. */
function longFolderBelowConfig(repo: string): string {
  const deep = path.join(repo, '.claude-mindshub', 'config', 'projects', 'p'.repeat(120), 's'.repeat(120));
  fs.mkdirSync(deep, { recursive: true });
  expect(deep.length).toBeGreaterThan(260);
  return deep;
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

/* Adds `entry`, in SDDL, to the end of `folder`'s own list, as an account with
 * the right to change the folder's list could. icacls can't write an entry
 * with a condition, but its `/restore` sets one from SDDL. */
function addToList(folder: string, entry: string): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-acl-test-'));
  try {
    const saved = path.join(dir, 'acl');
    execFileSync(ICACLS, [folder, '/save', saved, '/L', '/Q']);
    const [name, sddl] = fs.readFileSync(saved).toString('utf16le').split('\r\n');
    fs.writeFileSync(saved, Buffer.from(`${name}\r\n${sddl}${entry}\r\n`, 'utf16le'));
    execFileSync(ICACLS, [path.dirname(folder), '/restore', saved, '/L', '/Q']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* A class that sets an entry's list as given, through SetFileSecurityW, which
 * stores a list with its `ID` marks and its protection as they are written
 * and passes nothing down to the entries below. icacls and Set-Acl go through
 * SetNamedSecurityInfo, which works out an entry's inherited entries again
 * from its folder's list. */
const LIST_AS_GIVEN_TYPE = [
  'using System;',
  'using System.ComponentModel;',
  'using System.Runtime.InteropServices;',
  'public static class CoworkTestListAsGiven {',
  '  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint revision, out IntPtr descriptor, IntPtr size);',
  '  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  static extern bool SetFileSecurityW(string path, uint information, IntPtr descriptor);',
  '  [DllImport("kernel32.dll")]',
  '  static extern IntPtr LocalFree(IntPtr memory);',
  '  public static void Set(string path, string sddl) {',
  '    IntPtr descriptor;',
  '    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out descriptor, IntPtr.Zero)) throw new Win32Exception();',
  '    try {',
  '      // DACL_SECURITY_INFORMATION',
  '      if (!SetFileSecurityW(path, 4, descriptor)) throw new Win32Exception();',
  '    } finally {',
  '      LocalFree(descriptor);',
  '    }',
  '  }',
  '}',
].join('\n');

/* Sets `entry`'s own list to `sddl` exactly as written, as an account with the
 * right to change the entry's list could, in Full Language mode. A path long
 * enough to need it gets `\\?\`. */
function setListAsGiven(entry: string, sddl: string): void {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -TypeDefinition $env:COWORK_TEST_TYPE',
    '[CoworkTestListAsGiven]::Set($env:COWORK_TEST_ACL_PATH, $env:COWORK_TEST_SDDL)',
  ].join('; ');
  execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    env: { ...windowsPowerShellEnv(), COWORK_TEST_TYPE: LIST_AS_GIVEN_TYPE, COWORK_TEST_ACL_PATH: path.toNamespacedPath(entry), COWORK_TEST_SDDL: sddl },
  });
}

/* `entry`'s security descriptor as Get-Acl's Sddl writes it, read by `\\?\`,
 * which reaches a path past 260 characters, in Full Language mode. */
function descriptorOf(entry: string): string {
  const command = ["$ErrorActionPreference = 'Stop'", '(Get-Acl -LiteralPath $env:COWORK_TEST_ACL_PATH).Sddl'].join('; ');
  return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    env: { ...windowsPowerShellEnv(), COWORK_TEST_ACL_PATH: path.toNamespacedPath(entry) }, encoding: 'utf8',
  }).trim();
}

/* An allow entry for LOCAL SERVICE marked inherited, as `icacls /save` writes it. */
const INHERITED_GRANT_TO_ANOTHER_ACCOUNT = /\(A;[A-Z]*ID[A-Z]*;[A-Za-z0-9]+;;;(LS|S-1-5-19)\)/;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MOUNTVOL = path.win32.join(SYSTEM32, 'mountvol.exe');
const CMD = path.win32.join(SYSTEM32, 'cmd.exe');

/* `\\?\Volume{GUID}\`, the name Windows gives the volume that holds `entry`. */
function volumeNameOf(entry: string): string {
  const real = fs.realpathSync.native(entry);
  return execFileSync(MOUNTVOL, [path.win32.parse(real).root, '/L'], { encoding: 'utf8' }).trim();
}

/* A junction at `link` that leads to `target` by its volume name,
 * `\??\Volume{GUID}\...`, as any account can make one without a privilege.
 * Node's lstat follows such a junction as a folder, as it follows every
 * junction that doesn't lead to a drive letter path, and Get-Acl reads the
 * owner of `target`. */
function junctionByVolumeName(link: string, target: string): void {
  const real = fs.realpathSync.native(target);
  execFileSync(CMD, ['/c', 'mklink', '/J', link, `${volumeNameOf(real)}${real.slice(path.win32.parse(real).root.length)}`]);
  const seen = fs.lstatSync(link);
  expect([seen.isSymbolicLink(), seen.isDirectory()]).toEqual([false, true]);
}

/* A junction at `link` that leads by its volume name to a folder in the temp
 * folder that isn't there, which it returns. Node's lstat follows the junction
 * and finds nothing, while mkdir finds its name taken, and the account that
 * made it could make that folder later. */
function junctionByVolumeNameToNothing(link: string): string {
  const missing = path.join(fs.realpathSync.native(os.tmpdir()), `cowork-missing-target-${process.pid}-${Date.now()}`);
  execFileSync(CMD, ['/c', 'mklink', '/J', link, `${volumeNameOf(os.tmpdir())}${missing.slice(path.win32.parse(missing).root.length)}`]);
  expect(fs.readdirSync(path.dirname(link))).toContain(path.basename(link));
  return missing;
}

/* Removes the junction itself, never what it leads to. */
function removeJunction(link: string): void {
  try {
    fs.rmdirSync(link);
  } catch { /* never made */ }
}

/* A new folder on a volume other than the one that holds `than`, or null when
 * there is none. GitHub's Windows runners keep their work on D:. */
function folderOnAnotherVolume(than: string): string | null {
  const volume = volumeNameOf(than);
  for (const candidate of [process.env.RUNNER_TEMP, process.cwd()]) {
    if (candidate !== undefined && fs.existsSync(candidate) && volumeNameOf(candidate) !== volume) {
      return fs.mkdtempSync(path.join(candidate, 'cowork-other-volume-'));
    }
  }
  return null;
}

const LINK_REFUSAL = (entry: string) =>
  new PrivateWorkspaceError(`The project’s ${entry} is a link, and Cowork keeps its private files only in a real folder. Remove the link so Cowork can make a private folder there.`);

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

  /* The question Cowork asks only after an access-list step fails needs
   * Add-Type, so under Constrained Language mode it refuses, naming that case. */
  it('refuses to ask whether a volume keeps access lists, naming Constrained Language mode, where Full Language mode reads that NTFS keeps them', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-volume-'));
    try {
      expect(await volumeKeepsAccessLists(dir)).toBe(true);
      constrained.on = true;
      await expect(volumeKeepsAccessLists(dir)).rejects.toMatchObject({ refusal: 'constrained-language', entry: dir });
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

  it('protects a new project checkout and repairs restored inheritance on reconnect', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-project-acl-'));
    try {
      execFileSync(ICACLS, [repo, '/grant', '*S-1-5-32-545:(OI)(CI)R']);
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
      fs.writeFileSync(path.join(repo, 'example.txt'), 'example');
      execFileSync('git', ['add', 'example.txt'], { cwd: repo });
      execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'fixture'], { cwd: repo });
      expect(grantsUsersRead(path.join(repo, 'example.txt'))).toBe(true);

      const container = path.join(repo, '.claude-mindshub');
      const task = await ensureTaskWorktree(repo, 'example');
      const file = path.join(task.path, 'example.txt');
      expect(grantsUsersRead(container)).toBe(false);
      expect(grantsUsersRead(file)).toBe(false);

      execFileSync(ICACLS, [container, '/reset']);
      expect(grantsUsersRead(container)).toBe(true);
      expect(grantsUsersRead(file)).toBe(true);
      expect((await ensureTaskWorktree(repo, 'example')).isNew).toBe(false);
      expect(grantsUsersRead(container)).toBe(false);
      expect(grantsUsersRead(file)).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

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

  /* The token load runs before the boot step that walks a home outside the
   * profile, and the boot goes on past its wait for the list, so until the
   * walk a file there is read only once its own owner read accepts it. */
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

  /* The list Cowork applies must read back as owner-only, or every task start
   * would apply it again and rewrite every checkout below. It names the user,
   * whose SID comes from whoami, which reads the token it inherits. */
  it('applies a list that reads back as owner-only and names the user', async () => {
    const repo = makeRepo();
    try {
      await ensureTaskWorktree(repo, 'example');

      const container = path.join(repo, '.claude-mindshub');
      const { user } = await readWindowsOwners([container]);
      const sddl = listOf(container);
      // SDDL can write the user as an alias, such as LA for a runner's built-in Administrator.
      expect(sddlIsOwnerOnly(sddl, user)).toBe(true);
      expect(sddl).not.toContain(';;;OW)');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* Any account that held WRITE_DAC on `.claude-mindshub` before it was
   * private, such as one whose parent folder grants it full control, could
   * add a grant of its own, and OWNER RIGHTS gives whoever owns the folder
   * full control. Each is added after the first task recorded its finished
   * apply, so only the check of the list itself makes the next task apply it
   * again. That apply replaces the folder's list whole: the grant goes, and
   * the folder's own deny entry stays, since it only takes rights away. */
  it.each([
    ['OWNER RIGHTS', (container: string) => execFileSync(ICACLS, [container, '/grant', '*S-1-3-4:(OI)(CI)F']), /;;;(OW|S-1-3-4)\)/],
    ['LOCAL SERVICE', (container: string) => execFileSync(ICACLS, [container, '/grant', `${ANOTHER_ACCOUNT}:(OI)(CI)R`]), GRANTED_TO_ANOTHER_ACCOUNT],
    ['every account, by a condition', (container: string) => addToList(container, '(XA;OICI;FA;;;WD;(Member_of {SID(WD)}))'), /\(XA;/],
  ])('removes a grant to %s added to an owner-only .claude-mindshub at the next task, and keeps the folder’s deny entry', async (_case, addGrant, granted) => {
    const repo = makeRepo();
    try {
      await ensureTaskWorktree(repo, 'first');
      const container = path.join(repo, '.claude-mindshub');
      const { user } = await readWindowsOwners([container]);
      // NETWORK SERVICE may not write there.
      execFileSync(ICACLS, [container, '/deny', '*S-1-5-20:(OI)(CI)(W)']);
      addGrant(container);
      expect(listOf(container)).toMatch(granted);

      await ensureTaskWorktree(repo, 'second');

      const sddl = listOf(container);
      expect(sddl).not.toMatch(granted);
      expect(sddl).toMatch(/\(D;[A-Z]*;[A-Za-z0-9]+;;;(NS|S-1-5-20)\)/);
      expect(sddlIsOwnerOnly(sddl, user)).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* Under an older build, an account with full control of the project's
   * parent could change the lists below `.claude-mindshub` and add grants of
   * its own: on config, which every file Claude Code writes there inherits,
   * and on a file and a folder below it. The first task's owner-only list
   * replaces only `.claude-mindshub`'s own list, so the task removes each of
   * those grants from the entry it sits on, and Windows passes each new list
   * down. The file's deny entry stays. */
  it('removes the grants another account placed on config and on entries below it before the first task, and keeps an entry’s deny entry', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      const settings = path.join(config, 'settings.json');
      const project = path.join(config, 'projects', 'p');
      const session = path.join(project, 'session.jsonl');
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(settings, '{}');
      fs.writeFileSync(session, '{}');
      execFileSync(ICACLS, [config, '/grant', `${ANOTHER_ACCOUNT}:(OI)(CI)R`]);
      execFileSync(ICACLS, [settings, '/grant', `${ANOTHER_ACCOUNT}:F`]);
      execFileSync(ICACLS, [settings, '/deny', '*S-1-5-20:(W)']);
      execFileSync(ICACLS, [project, '/grant', `${ANOTHER_ACCOUNT}:(OI)(CI)F`]);
      for (const entry of [config, settings, project, session]) expect(listOf(entry)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);

      await ensureTaskWorktree(repo, 'example');

      for (const entry of [config, settings, project, session]) expect(listOf(entry)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(listOf(settings)).toMatch(/\(D;[A-Z]*;[A-Za-z0-9]+;;;(NS|S-1-5-20)\)/);
      expect(fs.readFileSync(settings, 'utf8')).toBe('{}');
      expect(fs.existsSync(path.join(config, '.hard-links-cut'))).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* NTFS keeps one list per file, not per name, so removing the grant from the
   * list at config's name would take it from the team's name too. config's
   * name gets its own copy instead, which CopyFile gives only what config
   * passes down, and the team's name keeps the file and its grant. */
  it('gives a file with a second name outside config its own copy when it removes a grant there, and the other name keeps the grant', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      fs.mkdirSync(config, { recursive: true });
      const shared = path.join(repo, 'notes.md');
      const notes = path.join(config, 'notes.md');
      fs.writeFileSync(shared, 'team notes\n');
      fs.linkSync(shared, notes);
      execFileSync(ICACLS, [shared, '/grant', `${ANOTHER_ACCOUNT}:R`]);
      expect(listOf(notes)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);

      await ensureTaskWorktree(repo, 'example');

      expect(listOf(notes)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(listOf(shared)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect([fs.lstatSync(notes).nlink, fs.lstatSync(shared).nlink]).toEqual([1, 1]);
      expect(fs.readFileSync(notes, 'utf8')).toBe('team notes\n');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* Windows refuses a rename over a read-only file, and CopyFile copies the
   * attribute, so config's name goes aside before its copy takes its place.
   * The team's name keeps the file, its read-only attribute and its grant. */
  it('gives a read-only file with a second name outside config its own copy, and the other name keeps its attribute and its grant', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      fs.mkdirSync(config, { recursive: true });
      const shared = path.join(repo, 'notes.md');
      const notes = path.join(config, 'notes.md');
      fs.writeFileSync(shared, 'team notes\n');
      fs.linkSync(shared, notes);
      execFileSync(ICACLS, [shared, '/grant', `${ANOTHER_ACCOUNT}:R`]);
      fs.chmodSync(shared, 0o444);
      const sharedList = listOf(shared);

      await ensureTaskWorktree(repo, 'example');

      expect(listOf(notes)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(listOf(shared)).toBe(sharedList);
      expect(fs.statSync(shared).mode & 0o222).toBe(0);
      expect([fs.lstatSync(notes).nlink, fs.lstatSync(shared).nlink]).toEqual([1, 1]);
      expect(fs.readFileSync(notes, 'utf8')).toBe('team notes\n');
      expect(fs.readdirSync(config).filter((name) => name.endsWith('.tmp') || name.endsWith('.old'))).toEqual([]);
    } finally {
      fs.chmodSync(path.join(repo, 'notes.md'), 0o666);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* Windows writes an entry's inherited entries only from its folder's list,
   * but the `ID` mark is a bit of the entry, and under an older build an
   * account with full control of config could write a grant of its own with
   * that mark set. On config's protected list, the owner-only list on
   * `.claude-mindshub` never reaches it. On a file below a folder whose own
   * protected list passes no such grant down, config's new list never
   * reaches it either. The first task removes both, and every file Claude
   * Code writes in config later inherits neither. */
  it('removes grants another account wrote marked inherited, on a protected config and on a file below a protected folder that doesn’t pass them down', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      const sealed = path.join(config, 'projects', 'p');
      const session = path.join(sealed, 'session.jsonl');
      fs.mkdirSync(sealed, { recursive: true });
      fs.writeFileSync(session, '{}');
      const { user } = await readWindowsOwners([config]);
      const own = `(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${user})`;
      setListAsGiven(config, `D:PAI(A;OICIID;FA;;;LS)${own}`);
      setListAsGiven(sealed, `D:PAI${own}`);
      setListAsGiven(session, `D:AI(A;ID;FA;;;LS)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${user})`);
      for (const entry of [config, session]) expect(listOf(entry)).toMatch(INHERITED_GRANT_TO_ANOTHER_ACCOUNT);
      expect(listOf(config)).toMatch(/^D:PAI/m);

      await ensureTaskWorktree(repo, 'example');

      for (const entry of [config, sealed, session]) expect(listOf(entry)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(listOf(config)).toMatch(/^D:PAI/m);
      expect(fs.readFileSync(session, 'utf8')).toBe('{}');
      expect(fs.existsSync(path.join(config, '.hard-links-cut'))).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* Claude Code runs the hooks a checkout's settings name, as the user, with
   * no prompt, so a grant another account placed there under an older build
   * goes before the task starts in that checkout again. */
  it('removes a grant to another account placed on a checkout’s Claude Code settings, and reuses the checkout', async () => {
    const repo = makeRepo();
    try {
      const task = await ensureTaskWorktree(repo, 'example');
      const settings = path.join(task.path, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      fs.writeFileSync(settings, '{}');
      execFileSync(ICACLS, [settings, '/grant', `${ANOTHER_ACCOUNT}:F`]);
      expect(listOf(settings)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);

      expect((await ensureTaskWorktree(repo, 'example')).isNew).toBe(false);

      expect(listOf(settings)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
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

  /* On a local volume a folder another account owns is refused without a
   * probe, since that account could make itself the probe's owner. Full
   * Language mode first reads that NTFS keeps access lists; Constrained
   * Language mode can't ask, and the foreign owner stands. */
  it('refuses a .claude-mindshub another account owns', async () => {
    const repo = makeRepo();
    try {
      const container = path.join(repo, '.claude-mindshub');
      fs.mkdirSync(container);
      execFileSync(ICACLS, [container, '/setowner', ANOTHER_ACCOUNT]);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(
        new PrivateWorkspaceError('The project’s .claude-mindshub belongs to another account on this computer, which could read what Cowork writes there. Remove it, or ask that account or an administrator to, so Cowork can make a private folder there.'),
      );
      expect(fs.readdirSync(container)).toEqual([]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses a config folder inside .claude-mindshub another account owns, naming it', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      fs.mkdirSync(config, { recursive: true });
      execFileSync(ICACLS, [config, '/setowner', ANOTHER_ACCOUNT]);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(/^The project’s \.claude-mindshub\\config belongs to another account/);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* The one-time check below config, run for real: a file another account
   * owns there keeps whatever the CLI writes into it. */
  it('refuses a file two levels below config another account owns, naming it', async () => {
    const repo = makeRepo();
    try {
      const session = path.join(repo, '.claude-mindshub', 'config', 'projects', 'p', 'session.jsonl');
      fs.mkdirSync(path.dirname(session), { recursive: true });
      fs.writeFileSync(session, '{}');
      execFileSync(ICACLS, [session, '/setowner', ANOTHER_ACCOUNT]);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(/^The project’s \.claude-mindshub\\config\\projects\\p\\session\.jsonl belongs to another account/);
      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* Inheritance can come back between tasks. While it is back, another
   * account can add an entry below config, so the task that has to apply the
   * list again checks below config again, whatever marker an earlier task
   * recorded. */
  it('checks below config again at a task that had to apply the list again, and refuses what another account added meanwhile', async () => {
    const repo = makeRepo();
    try {
      const container = path.join(repo, '.claude-mindshub');
      await ensureTaskWorktree(repo, 'first');
      expect(fs.existsSync(path.join(container, 'config', '.hard-links-cut'))).toBe(true);

      execFileSync(ICACLS, [container, '/reset']);
      const theirs = path.join(container, 'config', 'settings.local.json');
      fs.writeFileSync(theirs, '{}');
      execFileSync(ICACLS, [theirs, '/setowner', ANOTHER_ACCOUNT]);

      await expect(ensureTaskWorktree(repo, 'second')).rejects.toThrow(/^The project’s \.claude-mindshub\\config\\settings\.local\.json belongs to another account/);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* Node lists entries past 260 characters, and the owner read gets each one
   * with `\\?\`, which lifts Windows PowerShell 5.1's limit. */
  it('checks every entry below config whose path passes 260 characters, and records that it did', async () => {
    const repo = makeRepo();
    try {
      const deep = longFolderBelowConfig(repo);
      fs.writeFileSync(path.join(deep, 'session.jsonl'), '{}');

      await ensureTaskWorktree(repo, 'example');

      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut'))).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* A list that admits everyone (`D:NO_ACCESS_CONTROL`) becomes an empty list
   * that takes what its folder passes down, so the user keeps full control
   * through its folder's list and no other account keeps any. The file sits
   * below a folder whose own list is protected and passes down only SYSTEM,
   * Administrators and the user, so the owner-only list the task gives
   * `.claude-mindshub` never reaches it: only the check below config can
   * change its list. */
  it('gives a file below a protected folder in config that admits everyone the list its folder passes down, before the first task', async () => {
    const repo = makeRepo();
    try {
      const config = path.join(repo, '.claude-mindshub', 'config');
      const sealed = path.join(config, 'projects', 'p');
      const session = path.join(sealed, 'session.jsonl');
      fs.mkdirSync(sealed, { recursive: true });
      fs.writeFileSync(session, '{}');
      const { user } = await readWindowsOwners([config]);
      setListAsGiven(sealed, `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${user})`);
      setListAsGiven(session, 'D:NO_ACCESS_CONTROL');
      expect(listOf(session)).toMatch(/^D:NO_ACCESS_CONTROL/m);

      await ensureTaskWorktree(repo, 'example');

      const sddl = listOf(session);
      expect(sddl).not.toContain('NO_ACCESS_CONTROL');
      expect(sddl).toMatch(new RegExp(`\\(A;ID;FA;;;(${escaped(user)}|LA)\\)`));
      expect(sddl).not.toMatch(/\(A;[^()]*;;;(WD|S-1-1-0)\)/);
      expect(listOf(sealed)).toMatch(/^D:PAI/m);
      expect(fs.readFileSync(session, 'utf8')).toBe('{}');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* icacls gets `\\?\` on the file and on its folder, since both paths pass
   * the length Win32 takes without it. */
  it('removes a grant to another account placed on a file whose path passes 260 characters, before the first task', async () => {
    const repo = makeRepo();
    try {
      const deep = longFolderBelowConfig(repo);
      const session = path.join(deep, 'session.jsonl');
      fs.writeFileSync(session, '{}');
      const { user } = await readWindowsOwners([deep]);
      setListAsGiven(session, `D:AI(A;;FA;;;LS)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${user})`);
      expect(descriptorOf(session)).toMatch(GRANTED_TO_ANOTHER_ACCOUNT);

      await ensureTaskWorktree(repo, 'example');

      expect(descriptorOf(session)).not.toMatch(GRANTED_TO_ANOTHER_ACCOUNT);
      expect(fs.readFileSync(session, 'utf8')).toBe('{}');
      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut'))).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  it('refuses a file another account owns whose path passes 260 characters, naming it', async () => {
    const repo = makeRepo();
    try {
      const deep = longFolderBelowConfig(repo);
      // Given its owner at a short path, then moved: a move keeps the owner.
      const short = path.join(repo, '.claude-mindshub', 'config', 'theirs.jsonl');
      fs.writeFileSync(short, '{}');
      execFileSync(ICACLS, [short, '/setowner', ANOTHER_ACCOUNT]);
      const theirs = path.join(deep, 'theirs.jsonl');
      fs.renameSync(short, theirs);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(
        new RegExp(`^The project’s ${escaped(path.relative(repo, theirs))} belongs to another account`),
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  /* Any account that could write config while it was open could make such a
   * junction there, and retarget it later as its owner. Cowork finds it by the
   * reparse point config lists and by its real path, which is elsewhere. */
  it('refuses a junction below config that leads to a folder on the same volume by its volume name, naming it as a link', async () => {
    const repo = makeRepo();
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-junction-target-'));
    const junction = path.join(repo, '.claude-mindshub', 'config', 'projects');
    try {
      fs.writeFileSync(path.join(target, 'session.jsonl'), '{}');
      fs.mkdirSync(path.dirname(junction), { recursive: true });
      junctionByVolumeName(junction, target);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(LINK_REFUSAL('.claude-mindshub\\config\\projects'));
      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut'))).toBe(false);
    } finally {
      removeJunction(junction);
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  }, 60_000);

  /* lstat reads the other volume's serial number for it, so a walk that
   * dropped every entry on another volume unread would pass it. */
  it('refuses a junction below config that leads to a folder on another volume by its volume name, naming it as a link', async ({ skip }) => {
    const repo = makeRepo();
    const target = folderOnAnotherVolume(repo);
    const junction = path.join(repo, '.claude-mindshub', 'config', 'projects');
    try {
      if (target === null) {
        expect(process.env.GITHUB_ACTIONS, 'GitHub’s Windows runners have a second volume').not.toBe('true');
        return skip();
      }
      fs.mkdirSync(path.dirname(junction), { recursive: true });
      junctionByVolumeName(junction, target);
      expect(fs.statSync(junction).dev).not.toBe(fs.statSync(path.dirname(junction)).dev);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(LINK_REFUSAL('.claude-mindshub\\config\\projects'));
    } finally {
      removeJunction(junction);
      fs.rmSync(repo, { recursive: true, force: true });
      if (target !== null) fs.rmSync(target, { recursive: true, force: true });
    }
  }, 60_000);

  /* Nothing above config lists it, so only the owner read's LinkType can name
   * it, in both language modes. */
  it('refuses a config that is a junction to a folder by its volume name, naming it as a link', async () => {
    const repo = makeRepo();
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-junction-target-'));
    const junction = path.join(repo, '.claude-mindshub', 'config');
    try {
      fs.mkdirSync(path.dirname(junction), { recursive: true });
      junctionByVolumeName(junction, target);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(LINK_REFUSAL('.claude-mindshub\\config'));
      expect(fs.readdirSync(target)).toEqual([]);
    } finally {
      removeJunction(junction);
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  }, 60_000);

  /* Without its target, the junction reads as absent to lstat, so only the
   * name .claude-mindshub still lists shows it is there. */
  it('refuses a config that is a junction to a missing folder by its volume name, naming it as a link', async () => {
    const repo = makeRepo();
    const junction = path.join(repo, '.claude-mindshub', 'config');
    let missing: string | null = null;
    try {
      fs.mkdirSync(path.dirname(junction), { recursive: true });
      missing = junctionByVolumeNameToNothing(junction);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(LINK_REFUSAL('.claude-mindshub\\config'));
      expect(fs.existsSync(missing)).toBe(false);
    } finally {
      removeJunction(junction);
      fs.rmSync(repo, { recursive: true, force: true });
      if (missing !== null) fs.rmSync(missing, { recursive: true, force: true });
    }
  }, 60_000);

  /* Another account that could write config before it was private could
   * plant the check's marker beside its own entry, to skip the check. */
  it('refuses a marker below config another account owns, naming it', async () => {
    const repo = makeRepo();
    try {
      const marker = path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut');
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, `${JSON.stringify({ tightenedAt: '2026-11-27T12:00:00.000Z' })}\n`);
      execFileSync(ICACLS, [marker, '/setowner', ANOTHER_ACCOUNT]);

      await expect(ensureTaskWorktree(repo, 'example')).rejects.toThrow(/^The project’s \.claude-mindshub\\config\\\.hard-links-cut belongs to another account/);
      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'tasks', 'example'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);

  /* An entry whose list admits only its owner, another account, is refused by
   * name as that account's. The runner is elevated, and Get-Acl enables
   * SeBackupPrivilege, which an elevated administrator holds, for its read, so
   * Windows shows the owner whatever the entry's list says. A standard user
   * holds no such privilege, and there Windows refuses the read; the win32
   * case in coding-terminal.private-folder.test.ts pins that refusal, which
   * names the entry as possibly another account's. The first task applies the
   * list and records the check's marker; the entry is made after that, so no
   * list is applied over it, as an entry planted before the upgrade keeps its
   * own. */
  it('refuses an entry below config whose list admits only another account, naming it as that account’s', async () => {
    const repo = makeRepo();
    const denied = path.join(repo, '.claude-mindshub', 'config', 'settings.json');
    try {
      await ensureTaskWorktree(repo, 'first');
      fs.rmSync(path.join(repo, '.claude-mindshub', 'config', '.hard-links-cut'));
      fs.writeFileSync(denied, '{}');
      execFileSync(ICACLS, [denied, '/setowner', ANOTHER_ACCOUNT]);
      execFileSync(ICACLS, [denied, '/inheritance:r', '/grant:r', `${ANOTHER_ACCOUNT}:F`]);
      expect((await readWindowsOwners([denied])).owners).toEqual([{ kind: 'owner', sid: 'S-1-5-19' }]);

      await expect(ensureTaskWorktree(repo, 'second')).rejects.toThrow(/^The project’s \.claude-mindshub\\config\\settings\.json belongs to another account/);
      expect(fs.existsSync(path.join(repo, '.claude-mindshub', 'tasks', 'second'))).toBe(false);
    } finally {
      // The runner is elevated: it takes the entry back so the folder can be removed.
      try {
        execFileSync(path.win32.join(SYSTEM32, 'takeown.exe'), ['/f', denied]);
        execFileSync(ICACLS, [denied, '/reset']);
      } catch { /* the entry was never made */ }
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);
});
